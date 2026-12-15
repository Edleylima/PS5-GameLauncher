// Official Steam trailers in their modern form (port of
// src-tauri/src/trailers.rs). Steam's appdetails now returns HLS/DASH
// manifests instead of direct mp4/webm for most games; the renderer plays
// the HLS fMP4 tracks through MediaSource, fetching through the app://
// protocol proxy because Steam's CDN sends no CORS headers. A downloaded
// trailer sits beside the game's artwork and plays offline.

const fs = require('fs');
const path = require('path');

const MAX_MANIFEST = 512 * 1024;
const MAX_SEGMENT = 16 * 1024 * 1024;
const MAX_TRAILER = 512 * 1024 * 1024;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) PS5GameLauncher/1.0';

/** Only Steam's own trailer CDN may be proxied or downloaded. */
function allowedUrl(url) {
  try {
    const u = new URL(String(url || ''));
    return (
      u.protocol === 'https:' &&
      (u.hostname === 'steamstatic.com' || u.hostname.endsWith('.steamstatic.com')) &&
      (u.pathname.includes('store_trailers/') || u.pathname.includes('steam/apps/')) &&
      /\.(m3u8|m4s|mp4|webm)$/i.test(u.pathname)
    );
  } catch {
    return false;
  }
}

const mimeOf = (url) => (/\.m3u8($|\?)/i.test(url) ? 'application/vnd.apple.mpegurl' : /\.webm($|\?)/i.test(url) ? 'video/webm' : 'video/mp4');

async function fetchBytes(url, max) {
  if (!allowedUrl(url)) throw new Error("That trailer address is not Steam's.");
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Steam answered ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new Error('That trailer piece is too large.');
  return buf;
}

async function proxy(url) {
  const max = mimeOf(url) === 'application/vnd.apple.mpegurl' ? MAX_MANIFEST : MAX_SEGMENT;
  return { bytes: await fetchBytes(url, max), mime: mimeOf(url) };
}

function resolve(base, reference) {
  reference = String(reference || '').trim();
  if (reference.startsWith('https://')) return reference;
  const clean = String(base).split(/[?#]/)[0];
  let dir = clean.slice(0, clean.lastIndexOf('/') + 1);
  while (reference.startsWith('../')) {
    reference = reference.slice(3);
    dir = dir.slice(0, dir.slice(0, -1).lastIndexOf('/') + 1);
  }
  return dir + reference.replace(/^\.\//, '');
}

function attr(line, name) {
  const m = new RegExp(`${name}=("[^"]*"|[^,]*)`).exec(line);
  return m ? m[1].replace(/^"|"$/g, '') : null;
}

function parseMaster(text, base) {
  const variants = [];
  let audioUri = null;
  let pending = null;
  for (const line of String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    if (line.startsWith('#EXT-X-MEDIA:') && line.includes('TYPE=AUDIO')) {
      const uri = attr(line, 'URI');
      if (uri) audioUri = resolve(base, uri);
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      pending = {
        bandwidth: Number(attr(line, 'BANDWIDTH')) || 0,
        height: Number(String(attr(line, 'RESOLUTION') || '').split('x')[1]) || 0,
        codecs: attr(line, 'CODECS') || '',
        uri: '',
      };
    } else if (!line.startsWith('#') && pending) {
      pending.uri = resolve(base, line);
      variants.push(pending);
      pending = null;
    }
  }
  return { variants, audioUri };
}

function pickVariant(master) {
  const under = master.variants.filter((v) => v.height > 0 && v.height <= 720).sort((a, b) => a.height - b.height);
  return under[under.length - 1] || [...master.variants].sort((a, b) => (a.height || Infinity) - (b.height || Infinity))[0] || null;
}

function parsePlaylist(text, base) {
  let initUri = null;
  const segments = [];
  let duration = 0;
  for (const line of String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    if (line.startsWith('#EXT-X-MAP:')) {
      const uri = attr(line, 'URI');
      if (uri) initUri = resolve(base, uri);
    } else if (line.startsWith('#EXTINF:')) {
      duration += Number(line.slice(8).split(',')[0]) || 0;
    } else if (!line.startsWith('#')) segments.push(resolve(base, line));
  }
  return { initUri, segments, duration };
}

const safeId = (id) => String(id).replace(/[^a-z0-9_-]/gi, '_');

function readMeta(artDir, gameId) {
  const dir = path.join(artDir, safeId(gameId));
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'trailer.json'), 'utf8'));
    const files = [meta.videoFile, meta.audioFile, meta.file].filter(Boolean);
    if (!files.length || !files.every((f) => fs.existsSync(path.join(dir, f)))) return null;
    return { ...meta, saved: true, size: files.reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0) };
  } catch {
    return null;
  }
}

async function remove(artDir, gameId) {
  const dir = path.join(artDir, safeId(gameId));
  for (const name of ['trailer.json', 'trailer-video.m4s', 'trailer-audio.m4s', 'trailer.mp4', 'trailer.webm',
    'trailer-video.m4s.part', 'trailer-audio.m4s.part', 'trailer.mp4.part', 'trailer.webm.part']) {
    await fs.promises.rm(path.join(dir, name), { force: true }).catch(() => {});
  }
  return { saved: false };
}

async function download(artDir, gameId, movie, send) {
  const dir = path.join(artDir, safeId(gameId));
  await fs.promises.mkdir(dir, { recursive: true });
  const meta = { name: (movie && movie.name) || 'Trailer', appid: (movie && movie.appid) || '', savedAt: Date.now() };
  const progress = (done, total) => send && send('trailer:progress', { gameId, done, total, percent: total ? Math.min(100, (done / total) * 100) : 0 });

  if (movie && allowedUrl(movie.hls)) {
    const master = parseMaster((await fetchBytes(movie.hls, MAX_MANIFEST)).toString('utf8'), movie.hls);
    const variant = pickVariant(master);
    if (!variant) throw new Error("Steam's trailer has no playable track.");
    const video = parsePlaylist((await fetchBytes(variant.uri, MAX_MANIFEST)).toString('utf8'), variant.uri);
    const audio = master.audioUri
      ? parsePlaylist((await fetchBytes(master.audioUri, MAX_MANIFEST)).toString('utf8'), master.audioUri)
      : null;
    if (!video.segments.length) throw new Error("Steam's trailer has no playable track.");
    const estimate = Math.round((variant.bandwidth * video.duration) / 8) + (audio ? Math.round(16000 * video.duration) : 0);
    let done = 0;
    const track = async (playlist, file) => {
      const part = path.join(dir, `${file}.part`);
      const out = fs.createWriteStream(part);
      try {
        for (const url of [playlist.initUri, ...playlist.segments].filter(Boolean)) {
          const bytes = await fetchBytes(url, MAX_SEGMENT);
          done += bytes.length;
          if (done > MAX_TRAILER) throw new Error('That trailer is too large to save.');
          await new Promise((res, rej) => out.write(bytes, (e) => (e ? rej(e) : res())));
          progress(done, estimate);
        }
      } finally {
        await new Promise((res) => out.end(res));
      }
      await fs.promises.rename(part, path.join(dir, file));
    };
    progress(0, estimate);
    await track(video, 'trailer-video.m4s');
    const codecs = variant.codecs.split(',').map((c) => c.trim());
    Object.assign(meta, { kind: 'hls', videoFile: 'trailer-video.m4s', videoCodec: codecs[0] || 'avc1.640029', duration: video.duration, height: variant.height });
    if (audio) {
      await track(audio, 'trailer-audio.m4s');
      Object.assign(meta, { audioFile: 'trailer-audio.m4s', audioCodec: codecs[1] || 'mp4a.40.2' });
    }
    await fs.promises.rm(path.join(dir, 'trailer.mp4'), { force: true }).catch(() => {});
    await fs.promises.rm(path.join(dir, 'trailer.webm'), { force: true }).catch(() => {});
  } else if (movie && allowedUrl(movie.mp4 || movie.webm)) {
    const url = movie.mp4 || movie.webm;
    const ext = /\.webm($|\?)/i.test(url) ? 'webm' : 'mp4';
    const bytes = await fetchBytes(url, MAX_TRAILER);
    progress(bytes.length, bytes.length);
    await fs.promises.writeFile(path.join(dir, `trailer.${ext}.part`), bytes);
    await fs.promises.rename(path.join(dir, `trailer.${ext}.part`), path.join(dir, `trailer.${ext}`));
    Object.assign(meta, { kind: 'file', file: `trailer.${ext}` });
    await fs.promises.rm(path.join(dir, 'trailer-video.m4s'), { force: true }).catch(() => {});
    await fs.promises.rm(path.join(dir, 'trailer-audio.m4s'), { force: true }).catch(() => {});
  } else {
    throw new Error('Steam has no trailer for this game.');
  }
  await fs.promises.writeFile(path.join(dir, 'trailer.json'), JSON.stringify(meta));
  return readMeta(artDir, gameId) || meta;
}

module.exports = { allowedUrl, proxy, parseMaster, pickVariant, parsePlaylist, readMeta, remove, download };
