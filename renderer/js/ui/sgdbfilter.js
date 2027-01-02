// Resolution filter for the SteamGridDB artwork picker (V7.1, Edley's
// ask on Jurassic World Evolution 2: heroes at 3840×1240 and 1920×620,
// his TV Full HD — he wants to download a specific resolution).
// Pure logic: the picker filters the loaded results honestly, with
// counts, and loads more pages while a filter shows too few.

/** A filter id: 'all' | 'tv' | 'exact:WxH' | 'min:W'. */
export function matchesResolution(item, filter, tv = null) {
  const w = Number(item && item.width) || 0;
  const h = Number(item && item.height) || 0;
  if (!filter || filter === 'all') return true;
  if (filter === 'tv') return !!tv && w === tv.width;
  if (filter.startsWith('exact:')) {
    const [fw, fh] = filter.slice(6).split('x').map(Number);
    return w === fw && h === fh;
  }
  if (filter.startsWith('min:')) return w >= Number(filter.slice(4));
  return true;
}

/** Human label for a filter id (English source, translated by t()). */
export function resolutionLabel(filter, tv = null) {
  if (!filter || filter === 'all') return 'All Resolutions';
  if (filter === 'tv') return tv ? `My TV (${tv.width}×${tv.height})` : 'My TV';
  if (filter === 'exact:1920x1080') return 'Full HD (1920×1080)';
  if (filter === 'exact:3840x2160') return '4K (3840×2160)';
  if (filter.startsWith('exact:')) return filter.slice(6).replace('x', '×');
  if (filter.startsWith('min:')) return `At Least ${filter.slice(4)} Wide`;
  return filter;
}

/**
 * The filter menu for the loaded items, with honest counts: all, the
 * TV preset (artwork exactly the TV's width — a 1920-wide hero fills
 * a Full HD screen without the 3840 file), Full HD and 4K exact,
 * every exact size present, and minimum-width floors.
 */
export function resolutionOptions(items, tv = null) {
  const list = Array.isArray(items) ? items : [];
  const count = (f) => list.filter((it) => matchesResolution(it, f, tv)).length;
  const out = [{ id: 'all', label: resolutionLabel('all', tv), count: list.length }];
  if (tv && tv.width) out.push({ id: 'tv', label: resolutionLabel('tv', tv), count: count('tv') });
  for (const f of ['exact:1920x1080', 'exact:3840x2160']) {
    out.push({ id: f, label: resolutionLabel(f, tv), count: count(f) });
  }
  const sizes = new Map();
  for (const it of list) {
    const w = Number(it.width) || 0, h = Number(it.height) || 0;
    if (w && h) sizes.set(`${w}x${h}`, (sizes.get(`${w}x${h}`) || 0) + 1);
  }
  for (const [size, n] of [...sizes.entries()].sort((a, b) => parseInt(b[0]) - parseInt(a[0]))) {
    const id = `exact:${size}`;
    if (out.some((o) => o.id === id)) continue;
    out.push({ id, label: resolutionLabel(id, tv), count: n });
  }
  for (const w of [1920, 2560, 3840]) {
    const id = `min:${w}`;
    out.push({ id, label: resolutionLabel(id, tv), count: count(id) });
  }
  return out;
}

/** The display's pixel size, when the browser can say (else null). */
export function displaySize(win = typeof window !== 'undefined' ? window : null) {
  if (!win || !win.screen) return null;
  const ratio = win.devicePixelRatio || 1;
  const width = Math.round((win.screen.width || 0) * ratio);
  const height = Math.round((win.screen.height || 0) * ratio);
  return width && height ? { width, height } : null;
}

/**
 * One-press fallbacks when a filter matches nothing: the exact sizes
 * that do exist, nearest same-aspect first (then larger), each with
 * its count. Never a blank screen.
 */
export function nearestFallbacks(items, filter, tv = null, max = 3) {
  const list = Array.isArray(items) ? items : [];
  let tw = 0, th = 0;
  if (filter && filter.startsWith('exact:')) [tw, th] = filter.slice(6).split('x').map(Number);
  else if (filter === 'tv' && tv) { tw = tv.width; th = tv.height; }
  else if (filter && filter.startsWith('min:')) { tw = Number(filter.slice(4)); th = Math.round(tw * 9 / 16); }
  const sizes = new Map();
  for (const it of list) {
    const w = Number(it.width) || 0, h = Number(it.height) || 0;
    if (w && h) sizes.set(`${w}x${h}`, (sizes.get(`${w}x${h}`) || 0) + 1);
  }
  const targetAspect = tw && th ? tw / th : 16 / 9;
  return [...sizes.entries()]
    .map(([size, count]) => {
      const [w, h] = size.split('x').map(Number);
      return { id: `exact:${size}`, label: resolutionLabel(`exact:${size}`, tv), count, w, h,
        aspectDiff: Math.abs(Math.log((w / h) / targetAspect)),
        larger: tw ? w >= tw : true };
    })
    .sort((a, b) => (b.larger - a.larger) || (a.aspectDiff - b.aspectDiff) || (b.w - a.w))
    .slice(0, max)
    .map(({ id, label, count }) => ({ id, label, count }));
}
