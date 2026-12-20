// A game's official trailer, only on demand: nothing is fetched or decoded
// until Watch Video is pressed. Theme music pauses while it plays.
//
// Steam's appdetails used to return direct mp4/webm; today it returns
// HLS/DASH manifests (hls_h264 / dash_h264) and usually no direct file, so
// the old mp4/webm-only filter discarded every trailer. The HLS form is a
// master playlist over separate fMP4 video+audio tracks, played through
// MediaSource at 720p or lower. Steam's CDN sends no CORS headers, so
// manifests/chunks come through the backend app://trailer/ proxy
// (trailers.rs / main/trailers.js, Steam trailer addresses only).
// Epic/local copies match their Steam page by exact title. A downloaded
// trailer sits beside the artwork and plays offline.

import { h, escapeHtml, fmtBytes } from '../util.js';
import { icon } from '../icons.js';
import { api, state, isAppEntry, pushNotification, setSetting } from '../state.js';
import { mountOverlay, FocusList } from './overlay.js';
import { confirmDialog } from './dialogs.js';
import { themePause } from '../thememusic.js';
import { t, language } from '../i18n.js';
import { sfx } from '../sound.js';

const STEAM_LANG = { de: 'german', fr: 'french', es: 'spanish', pt: 'brazilian', ru: 'russian', vi: 'vietnamese', zh: 'schinese' };
export const steamLang = () => STEAM_LANG[language()] || 'english';
const https = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : null);

export function trailersEnabled() {
  return state.settings.gameTrailers !== false;
}

/** Trailer volume in percent, stepped by up/down on the pad (0–100). */
export function trailerVolumeStep(current, delta) {
  const now = Number.isFinite(Number(current)) ? Number(current) : 100;
  return Math.max(0, Math.min(100, Math.round(now + delta)));
}

export function playableMovies(movies) {
  return (Array.isArray(movies) ? movies : [])
    .map((m) => ({
      id: m.id, name: m.name || 'Trailer', thumbnail: https(m.thumbnail),
      mp4: https(m.mp4), webm: https(m.webm), hls: https(m.hls), dash: https(m.dash),
      highlight: m.highlight === true,
    }))
    .filter((m) => m.mp4 || m.webm || m.hls)
    .sort((a, b) => Number(b.highlight) - Number(a.highlight));
}

const EDITION_WORDS = new Set(['edition','premium','deluxe','collectors','standard','complete','ultimate','gold','goty','game','of','the','year','remastered','definitive','enhanced','anniversary','collection','bundle','pack','hd','pc']);

export function normalizeTitle(name) {
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').split(' ')
    .filter((w) => w && !EDITION_WORDS.has(w)).join(' ').trim();
}

/** Exact title once edition words drop: Minecraft never becomes Dungeons. */
export function pickSteamMatch(items, name) {
  const want = normalizeTitle(name);
  if (!want) return null;
  const exact = (Array.isArray(items) ? items : []).filter((it) => it && it.appid && normalizeTitle(it.name) === want);
  return exact.find((it) => (it.type || 0) === 0) || exact[0] || null;
}

const appIdCache = new Map();
export function resolveSteamAppId(game) {
  if (!game) return Promise.resolve(null);
  if (game.steamAppId) return Promise.resolve(String(game.steamAppId));
  if (!appIdCache.has(game.id)) {
    appIdCache.set(game.id, (async () => {
      try {
        const r = await api.storeSearch(game.name, steamLang());
        const hit = pickSteamMatch(r && r.items, game.name);
        return hit ? String(hit.appid) : null;
      } catch {
        appIdCache.delete(game.id);
        return null;
      }
    })());
  }
  return appIdCache.get(game.id);
}

/** Localized Steam details (pt-BR description), cached per game. */
const detailsCache = new Map();
export function localizedDetails(game) {
  if (!game || isAppEntry(game)) return Promise.resolve(null);
  const key = `${game.id}|${steamLang()}`;
  if (!detailsCache.has(key)) {
    detailsCache.set(key, (async () => {
      const appid = await resolveSteamAppId(game);
      if (!appid) return null;
      try {
        return await api.storeApp(appid, steamLang());
      } catch {
        detailsCache.delete(key);
        return null;
      }
    })());
  }
  return detailsCache.get(key);
}

export function resolveHlsUrl(base, reference) {
  reference = String(reference || '').trim();
  if (reference.startsWith('https://')) return reference;
  let dir = String(base).split(/[?#]/)[0];
  dir = dir.slice(0, dir.lastIndexOf('/') + 1);
  while (reference.startsWith('../')) {
    reference = reference.slice(3);
    dir = dir.slice(0, dir.slice(0, -1).lastIndexOf('/') + 1);
  }
  return dir + reference.replace(/^\.\//, '');
}

const hlsAttr = (line, name) => {
  const m = new RegExp(`${name}=("[^"]*"|[^,]*)`).exec(line);
  return m ? m[1].replace(/^"|"$/g, '') : null;
};

export function parseHlsMaster(text, base) {
  const variants = [];
  let audioUri = null;
  let pending = null;
  for (const line of String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    if (line.startsWith('#EXT-X-MEDIA:') && line.includes('TYPE=AUDIO')) {
      const uri = hlsAttr(line, 'URI');
      if (uri) audioUri = resolveHlsUrl(base, uri);
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      pending = {
        bandwidth: Number(hlsAttr(line, 'BANDWIDTH')) || 0,
        height: Number(String(hlsAttr(line, 'RESOLUTION') || '').split('x')[1]) || 0,
        codecs: hlsAttr(line, 'CODECS') || '', uri: '',
      };
    } else if (!line.startsWith('#') && pending) {
      pending.uri = resolveHlsUrl(base, line);
      variants.push(pending);
      pending = null;
    }
  }
  return { variants, audioUri };
}

export function pickHlsVariant(master) {
  const under = master.variants.filter((v) => v.height > 0 && v.height <= 720).sort((a, b) => a.height - b.height);
  return under[under.length - 1] || [...master.variants].sort((a, b) => (a.height || Infinity) - (b.height || Infinity))[0] || null;
}

export function parseHlsPlaylist(text, base) {
  let initUri = null;
  const segments = [];
  let duration = 0;
  for (const line of String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    if (line.startsWith('#EXT-X-MAP:')) {
      const uri = hlsAttr(line, 'URI');
      if (uri) initUri = resolveHlsUrl(base, uri);
    } else if (line.startsWith('#EXTINF:')) {
      duration += Number(line.slice(8).split(',')[0]) || 0;
    } else if (!line.startsWith('#')) segments.push(resolveHlsUrl(base, line));
  }
  return { initUri, segments, duration };
}

export function trailerProxyUrl(url) {
  const token = btoa(String(url)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return window.appUrl(`app://trailer/${token}`);
}

async function fetchBytes(url) {
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(String(r.status));
    return await r.arrayBuffer();
  } catch (e) {
    const alt = window.appFallbackUrl ? window.appFallbackUrl(url) : null;
    if (!alt || alt === url) throw e;
    const r = await fetch(alt);
    if (!r.ok) throw new Error(String(r.status));
    return await r.arrayBuffer();
  }
}

const fetchText = async (url) => new TextDecoder().decode(await fetchBytes(url));

export async function hlsPlan(hlsUrl) {
  const master = parseHlsMaster(await fetchText(trailerProxyUrl(hlsUrl)), hlsUrl);
  const variant = pickHlsVariant(master);
  if (!variant) throw new Error('no track');
  const video = parseHlsPlaylist(await fetchText(trailerProxyUrl(variant.uri)), variant.uri);
  const audio = master.audioUri ? parseHlsPlaylist(await fetchText(trailerProxyUrl(master.audioUri)), master.audioUri) : null;
  const codecs = variant.codecs.split(',').map((c) => c.trim());
  return {
    variant, video, audio,
    videoCodec: codecs[0] || 'avc1.640029',
    audioCodec: codecs[1] || 'mp4a.40.2',
    duration: video.duration,
    estimate: Math.round((variant.bandwidth * video.duration) / 8) + (audio ? Math.round(16000 * video.duration) : 0),
  };
}

export async function savedTrailer(game) {
  if (!game || isAppEntry(game) || !api.trailerState) return null;
  try {
    const meta = await api.trailerState(game.id);
    return meta && meta.saved ? meta : null;
  } catch {
    return null;
  }
}

function progressOverlay(game, estimate) {
  let closed = false;
  const bar = h('div', { class: 'gv-progress' }, h('i'));
  const line = h('div', { class: 'gv-time', text: estimate ? t('About {size}', { size: fmtBytes(estimate) }) : '' });
  const closeBtn = h('button', { class: 'gv-btn focused', html: `<span>${escapeHtml(t('Close'))}</span>` });
  const root = h('div', { class: 'overlay game-video-overlay' },
    h('div', { class: 'gv-head' }, h('div', { class: 'gv-game', text: game.name }), h('div', { class: 'gv-title', text: t('Downloading trailer…') })),
    h('div', { class: 'gv-body' }, bar, line, h('div', { class: 'gv-controls' }, closeBtn)));
  const ctl = mountOverlay(root, (action) => {
    if (action === 'back' || action === 'confirm') { closed = true; ctl.close(); }
    return true;
  }, { dimApp: true });
  closeBtn.onclick = () => { closed = true; ctl.close(); };
  const off = api.on ? api.on('trailer:progress', (p) => {
    if (closed || !p || p.gameId !== game.id) return;
    const pct = Math.max(0, Math.min(100, p.percent || 0));
    bar.firstChild.style.width = `${pct}%`;
    line.textContent = p.total ? `${Math.floor(pct)}% · ${fmtBytes(p.done || 0)} / ${fmtBytes(p.total)}` : fmtBytes(p.done || 0);
  }) : null;
  return { done() { if (off) off(); if (!closed) ctl.close(); } };
}

/** Options › Download Trailer: size first, then save beside the artwork.
 *  Closing the progress card does not cancel the backend download. */
export async function downloadTrailer(game) {
  if (!game || isAppEntry(game)) return;
  const appid = await resolveSteamAppId(game);
  let movies = [];
  if (appid) {
    try {
      const data = await api.storeApp(appid, steamLang());
      movies = playableMovies(data && data.movies).map((m) => ({ ...m, appid }));
    } catch {}
  }
  if (!movies.length) {
    pushNotification({ error: true, title: game.name, body: t('Steam has no trailer for this game.'), icon: 'info' });
    return;
  }
  const movie = movies[0];
  let estimate = 0;
  if (movie.hls) {
    try { estimate = (await hlsPlan(movie.hls)).estimate; } catch {}
  }
  const ok = await confirmDialog({
    title: 'Download Trailer?',
    message: estimate
      ? t('{name} · about {size}. It will be saved with the game and play without internet.', { name: movie.name, size: fmtBytes(estimate) })
      : t('{name}. It will be saved with the game and play without internet.', { name: movie.name }),
    confirmLabel: 'Download Trailer',
  });
  if (!ok) return;
  const ui = progressOverlay(game, estimate);
  try {
    const meta = await api.trailerDownload(game.id, movie);
    ui.done();
    pushNotification({ title: game.name, body: t('Trailer saved · {size}', { size: fmtBytes((meta && meta.size) || estimate) }), icon: 'download', gameId: game.id });
  } catch {
    ui.done();
    pushNotification({ error: true, title: game.name, body: t('The trailer could not be downloaded. Check the connection and try again.'), icon: 'info' });
  }
}

export async function deleteSavedTrailer(game) {
  if (!game || isAppEntry(game)) return;
  const ok = await confirmDialog({
    title: 'Delete Downloaded Trailer?',
    message: 'Watch Video will stream the trailer from Steam again.',
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.trailerRemove(game.id);
    pushNotification({ title: game.name, body: t('Downloaded trailer deleted.'), icon: 'check', gameId: game.id });
  } catch {}
}

const fmt = (sec) => {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
};

const artFileUrl = (game, file) =>
  window.appUrl(`app://art/${encodeURIComponent(String(game.id).replace(/[^a-z0-9_-]/gi, '_'))}/${encodeURIComponent(file)}`);

/** Feed fMP4 tracks through MediaSource, ~35 s buffered ahead at most. */
function playMse(video, tracks, duration, alive) {
  const ms = new MediaSource();
  const objectUrl = URL.createObjectURL(ms);
  video.src = objectUrl;
  let stopped = false;
  const stop = () => {
    stopped = true;
    try { URL.revokeObjectURL(objectUrl); } catch {}
  };
  ms.addEventListener('sourceopen', async () => {
    try {
      if (duration > 0) { try { ms.duration = duration; } catch {} }
      const buffers = tracks.map((track) => {
        const mime = `${track.kind}/mp4; codecs="${track.codec}"`;
        const sb = ms.addSourceBuffer(MediaSource.isTypeSupported(mime) ? mime : `${track.kind}/mp4`);
        sb.mode = 'segments';
        return { ...track, sb };
      });
      const append = (sb, bytes) => new Promise((resolve, reject) => {
        const done = () => { cleanup(); resolve(); };
        const fail = () => { cleanup(); reject(new Error('append')); };
        const cleanup = () => { sb.removeEventListener('updateend', done); sb.removeEventListener('error', fail); };
        sb.addEventListener('updateend', done);
        sb.addEventListener('error', fail);
        sb.appendBuffer(bytes);
      });
      let started = false;
      for (let i = 0; ; i++) {
        let any = false;
        for (const track of buffers) {
          if (stopped || !alive()) return;
          if (i >= track.parts.length) continue;
          any = true;
          while (!stopped && alive() && video.buffered.length && video.buffered.end(video.buffered.length - 1) - video.currentTime > 35) {
            await new Promise((r) => setTimeout(r, 400));
          }
          const bytes = await fetchBytes(track.parts[i]);
          if (stopped || !alive()) return;
          await append(track.sb, bytes);
        }
        if (!any) break;
        if (!started && i >= 1) { started = true; video.play().catch(() => {}); }
      }
      if (!started) video.play().catch(() => {});
      if (ms.readyState === 'open') { try { ms.endOfStream(); } catch {} }
    } catch {
      if (alive() && !stopped) video.dispatchEvent(new Event('error'));
    }
  }, { once: true });
  return stop;
}

export async function openGameVideo(game, preset = null) {
  if (!game || isAppEntry(game) || !trailersEnabled()) return;
  themePause(true);
  let closed = false;
  let ctl = null;
  let video = null;
  let stopMse = null;
  // Up/down are the trailer's volume (library and store share this screen);
  // left/right move between the buttons. The level is kept in Settings.
  let volume = trailerVolumeStep(state.settings.trailerVolume ?? 100, 0);
  let volumeEl = null;
  let volumeSave = 0;
  const paintVolume = () => {
    if (video) {
      video.volume = volume / 100;
      video.muted = volume === 0;
    }
    if (volumeEl) {
      volumeEl.querySelector('i').style.width = `${volume}%`;
      volumeEl.querySelector('span').textContent = `${t('Volume')} ${volume}%`;
    }
  };
  const adjustVolume = (delta) => {
    volume = trailerVolumeStep(volume, delta);
    paintVolume();
    clearTimeout(volumeSave);
    volumeSave = setTimeout(() => setSetting('trailerVolume', volume).catch(() => {}), 400);
  };
  const finish = () => {
    if (closed) return;
    closed = true;
    if (volumeSave) {
      clearTimeout(volumeSave);
      setSetting('trailerVolume', volume).catch(() => {});
    }
    if (stopMse) stopMse();
    if (video) { video.pause(); video.removeAttribute('src'); video.load(); video = null; }
    themePause(false);
    if (ctl) ctl.close();
  };
  const body = h('div', { class: 'gv-body' }, h('div', { class: 'gv-loading' }, h('div', { class: 'spinner' }), h('span', { text: t('Loading video…') })));
  const root = h('div', { class: 'overlay game-video-overlay' },
    h('div', { class: 'gv-head' }, h('div', { class: 'gv-game', text: game.name }), h('div', { class: 'gv-title', text: t('Watch Video') })), body);
  let nav = new FocusList([]);
  let actions = [];
  ctl = mountOverlay(root, (action) => {
    if (action === 'back') { sfx.back(); finish(); }
    else if (action === 'up') adjustVolume(10);
    else if (action === 'down') adjustVolume(-10);
    else if (action === 'left') nav.move(-1);
    else if (action === 'right') nav.move(1);
    else if (action === 'confirm') { const a = actions[nav.index]; if (a) a.run(); }
    else if (action === 'l1' || action === 'r1') {
      const a = actions.find((x) => x.id === (action === 'l1' ? 'prev' : 'next'));
      if (a) a.run();
    }
    return true;
  }, { dimApp: true, onClose: finish });

  const showMessage = (message) => {
    body.innerHTML = '';
    body.append(h('div', { class: 'gv-empty', html: `${icon('camera')}<p>${escapeHtml(message)}</p>` }));
    const closeBtn = h('button', { class: 'gv-btn focused', html: `<span>${escapeHtml(t('Close'))}</span>`, onclick: finish });
    body.append(h('div', { class: 'gv-controls' }, closeBtn));
    actions = [{ id: 'close', run: finish }];
    nav = new FocusList([closeBtn]);
  };

  let movies = [];
  const saved = preset ? null : await savedTrailer(game);
  if (closed) return;
  if (saved) {
    movies = [{ name: saved.name || t('Trailer'), saved, highlight: true }];
  } else if (preset && preset.movies) {
    movies = playableMovies(preset.movies);
  } else {
    const appid = preset && preset.appid ? String(preset.appid) : await resolveSteamAppId(game);
    if (closed) return;
    if (!appid) { showMessage(t('No trailer found for this game on Steam.')); return; }
    try {
      const data = await api.storeApp(appid, steamLang());
      movies = playableMovies(data && data.movies);
    } catch {
      if (!closed) showMessage(t('The video could not be loaded. Check the connection and try again.'));
      return;
    }
  }
  if (closed) return;
  if (!movies.length) { showMessage(t('Steam has no trailer for this game.')); return; }

  let index = 0;
  let generation = 0;
  const title = root.querySelector('.gv-title');
  const stage = h('div', { class: 'gv-stage' });
  const progress = h('div', { class: 'gv-progress' }, h('i'));
  const time = h('div', { class: 'gv-time', text: '0:00 / 0:00' });
  volumeEl = h('div', { class: 'gv-volume', html: `${icon('volume')}<span></span><div class="gv-volume-bar"><i></i></div>` });
  const meta = h('div', { class: 'gv-meta' }, time, volumeEl);
  const controls = h('div', { class: 'gv-controls' });
  body.innerHTML = '';
  body.append(stage, progress, meta, controls);
  paintVolume();

  const paint = async () => {
    const gen = ++generation;
    const alive = () => !closed && gen === generation;
    const m = movies[index];
    title.textContent = movies.length > 1 ? `${m.name} · ${index + 1} / ${movies.length}` : m.name;
    if (stopMse) { stopMse(); stopMse = null; }
    if (video) { video.pause(); video.remove(); }
    video = h('video', { class: 'gv-video', poster: m.thumbnail || '', preload: 'auto', playsinline: true });
    video.addEventListener('timeupdate', () => {
      const d = video.duration || 0;
      progress.firstChild.style.width = d ? `${Math.min(100, (video.currentTime / d) * 100)}%` : '0%';
      time.textContent = `${fmt(video.currentTime)} / ${fmt(d)}`;
    });
    video.addEventListener('loadedmetadata', () => { time.textContent = `${fmt(video.currentTime)} / ${fmt(video.duration)}`; });
    video.addEventListener('play', renderControls);
    video.addEventListener('pause', renderControls);
    video.addEventListener('ended', renderControls);
    video.addEventListener('error', () => { if (alive()) showMessage(t('The video could not be played.')); }, { once: true });
    stage.append(video);
    paintVolume();
    renderControls();
    try {
      if (m.saved && m.saved.kind === 'hls') {
        const tracks = [{ kind: 'video', codec: m.saved.videoCodec || 'avc1.640029', parts: [artFileUrl(game, m.saved.videoFile)] }];
        if (m.saved.audioFile) tracks.push({ kind: 'audio', codec: m.saved.audioCodec || 'mp4a.40.2', parts: [artFileUrl(game, m.saved.audioFile)] });
        stopMse = playMse(video, tracks, m.saved.duration || 0, alive);
      } else if (m.saved && m.saved.file) {
        video.src = artFileUrl(game, m.saved.file);
        video.play().catch(() => renderControls());
      } else if (m.hls) {
        const plan = await hlsPlan(m.hls);
        if (!alive()) return;
        const parts = (playlist) => [playlist.initUri, ...playlist.segments].filter(Boolean).map(trailerProxyUrl);
        const tracks = [{ kind: 'video', codec: plan.videoCodec, parts: parts(plan.video) }];
        if (plan.audio) tracks.push({ kind: 'audio', codec: plan.audioCodec, parts: parts(plan.audio) });
        stopMse = playMse(video, tracks, plan.duration, alive);
      } else {
        if (m.mp4) video.append(h('source', { src: m.mp4, type: 'video/mp4' }));
        if (m.webm) video.append(h('source', { src: m.webm, type: 'video/webm' }));
        video.play().catch(() => renderControls());
      }
    } catch {
      if (alive()) showMessage(t('The video could not be played.'));
    }
  };

  function renderControls() {
    if (closed || !video) return;
    const playing = !video.paused && !video.ended;
    actions = [
      { id: 'play', label: playing ? 'Pause' : 'Play video', icon: playing ? 'pause' : 'play',
        run: () => (video.paused || video.ended ? video.play().catch(() => {}) : video.pause()) },
      { id: 'back10', label: '-10s', run: () => { video.currentTime = Math.max(0, video.currentTime - 10); } },
      { id: 'fwd10', label: '+10s', run: () => { video.currentTime = Math.min(video.duration || 0, video.currentTime + 10); } },
    ];
    if (movies.length > 1) {
      actions.push(
        { id: 'prev', label: 'Previous Video', run: () => { index = (index - 1 + movies.length) % movies.length; paint(); } },
        { id: 'next', label: 'Next Video', run: () => { index = (index + 1) % movies.length; paint(); } }
      );
    }
    actions.push({ id: 'close', label: 'Close', run: finish });
    const keep = Math.min(Math.max(nav.index, 0), actions.length - 1);
    controls.innerHTML = '';
    const els = actions.map((a, i) => h('button', {
      class: 'gv-btn',
      html: `${a.icon ? icon(a.icon) : ''}<span>${escapeHtml(t(a.label))}</span>`,
      onclick: () => { nav.set(i); a.run(); },
    }));
    controls.append(...els);
    nav = new FocusList(els, { index: keep });
  }

  paint();
}
