// The 360sona avatar (V39): the Xbox 360 avatar editor, recreated by the
// 360sona project and drawn by its live runtime in a transparent iframe
// (https://360sona.com/devs/docs/web-api). No key, no account. The avatar
// itself is a 1000-byte manifest kept in our settings; the items stream
// from 360sona, so dressing the avatar needs the internet. After editing,
// the avatar is also exported as a GLB model saved on this PC
// (ui/sonaoffline.js), so Home shows it with no connection at all.
//
// Credit: the licence lets the "Powered by 360sona" badge stay off the
// figure when the line, linked, lives in the credits/about instead
// (Settings › Users and Accounts › Avatar, and About). The exported GLB
// keeps the credit in its own file details. The items are Microsoft's;
// nothing of theirs is bundled in this repo.

export const SONA_ORIGIN = 'https://360sona.com';
export const SONA_CREDIT = 'Powered by 360sona';

/** Editor categories, in the order the old editor grouped them. */
export const SONA_SECTIONS = [
  { id: 'hair', label: 'Hair' },
  { id: 'shirt', label: 'Tops' },
  { id: 'trousers', label: 'Bottoms' },
  { id: 'shoes', label: 'Shoes' },
  { id: 'headwear', label: 'Hats' },
  { id: 'glasses', label: 'Glasses' },
  { id: 'gloves', label: 'Gloves' },
  { id: 'costume', label: 'Costumes' },
  { id: 'carryable', label: 'Props' },
  { id: 'wristwear', label: 'Watches' },
  { id: 'earrings', label: 'Earrings' },
  { id: 'ring', label: 'Rings' },
  { id: 'facialHair', label: 'Beards' },
  { id: 'eyes', label: 'Eyes' },
  { id: 'eyebrows', label: 'Eyebrows' },
  { id: 'mouth', label: 'Mouth' },
  { id: 'nose', label: 'Nose' },
  { id: 'chin', label: 'Chin' },
  { id: 'ears', label: 'Ears' },
];

/**
 * The editor's three tabs (V40): each subcategory lives under exactly one
 * tab, so nothing is scattered. Body rows (gender/weight/height/colours)
 * are the editor's own, listed under Body in ui/sonaeditor.js.
 */
export const SONA_TABS = [
  { id: 'clothes', label: 'Clothes', sections: ['shirt', 'trousers', 'shoes', 'headwear', 'glasses', 'gloves', 'costume', 'carryable', 'wristwear', 'earrings', 'ring'] },
  { id: 'face', label: 'Face', sections: ['hair', 'facialHair', 'eyes', 'eyebrows', 'mouth', 'nose', 'chin', 'ears'] },
  { id: 'body', label: 'Body', sections: [] },
];

/** Sections that only exist for one body (1 male, 2 female). */
const SECTION_BODY = { facialHair: 1 };

/** The wardrobe sections of a tab for this body, in tab order. */
export function sectionsForTab(tabId, gender) {
  const tab = SONA_TABS.find((tb) => tb.id === tabId) || SONA_TABS[0];
  return tab.sections
    .filter((id) => !SECTION_BODY[id] || SECTION_BODY[id] === gender)
    .map((id) => SONA_SECTIONS.find((s) => s.id === id))
    .filter(Boolean);
}

/** Which tab a section belongs to ('clothes' when unknown). */
export function tabForSection(sectionId) {
  const tab = SONA_TABS.find((tb) => tb.sections.includes(sectionId));
  return tab ? tab.id : 'clothes';
}

/** The wardrobe gender word for a body: 1 male, 2 female. */
export function wardrobeGender(gender) {
  return gender === 2 ? 'female' : 'male';
}

/**
 * Whether a wardrobe item fits this body. Items say so in `gender`
 * ('male' / 'female' / 'both' in the HTTP wardrobe; the runtime may use
 * the same words or 1/2). An item that says nothing is kept — hiding
 * everything unlabelled would empty the wardrobe on a guess.
 */
export function itemFitsBody(item, gender) {
  const g = item && (item.gender ?? item.body);
  if (g === undefined || g === null || g === '') return true;
  if (g === 1 || g === '1') return gender === 1;
  if (g === 2 || g === '2') return gender === 2;
  const word = String(g).toLowerCase();
  if (['both', 'unisex', 'any', 'all'].includes(word)) return true;
  if (word === 'male' || word === 'female') return word === wardrobeGender(gender);
  return true;
}

/** A manifest is exactly 1000 bytes, base64. Anything else is not one. */
export function isManifest(s) {
  if (typeof s !== 'string' || s.length < 1000 || s.length > 2000) return false;
  try {
    const bin = typeof atob === 'function' ? atob(s) : Buffer.from(s, 'base64').toString('binary');
    return bin.length === 1000;
  } catch {
    return false;
  }
}

/**
 * Whether the standing avatar may be on screen at all. Off in Settings, a
 * game running (asleep), the window hidden or neither Home nor the welcome
 * screen in front: nothing is loaded and nothing draws — zero cost.
 */
export function avatarShouldShow({ enabled, asleep, hidden, home, welcome, onBoot = true, where = 'main', context = 'explore', booting = false }) {
  // onBoot off: he waits for Home and never flashes up on the start
  // screens (press PS, welcome) only to vanish again.
  // Where he stands on Home: 'main' is Explore plus the Steam and Epic
  // store tiles (Edley's pick, so he is not over a game's progress and
  // achievements); 'all' is every tab and tile, Games and Apps included.
  // Booting: Home is already drawn behind the boot stage, but he must
  // not stand on the dark logo / press-PS screens — only the welcome
  // screen (its own host, inside the stage) may show him then, and the
  // Home figure appears as Home itself builds in.
  const here = where === 'all' || ['explore', 'store', 'epicstore'].includes(context);
  // Avatar on Start-Up is the one switch for the start screens,
  // profile select (welcome) included; Home is untouched by it.
  return !!enabled && !asleep && !hidden && !!((home && here && !booting) || (welcome && onBoot));
}

/**
 * Whether edge pixels of a live-frame snapshot are an opaque white
 * box instead of the transparent background the runtime promises.
 * Some prop animations come back with a white backdrop (Edley's
 * photo, 2027-01-01: the figure holding a red ball inside a big
 * white square, only during those animations). The figure never
 * reaches the frame's corners, so opaque near-white corners mean
 * the backdrop, not the avatar. Samples are [r, g, b, a] 0-255.
 */
export function isWhiteBoxSamples(samples) {
  if (!Array.isArray(samples) || samples.length < 4) return false;
  const white = samples.filter((px) => Array.isArray(px) && px[3] > 200 && px[0] > 235 && px[1] > 235 && px[2] > 235);
  return white.length >= Math.ceil(samples.length * 0.75);
}

/** The snapshot data URL in a runtime reply, whatever field it rode. */
export function snapshotUrl(reply) {
  if (!reply) return null;
  for (const k of ['snapshot', 'png', 'url', 'data', 'image']) {
    if (typeof reply[k] === 'string' && reply[k].startsWith('data:image')) return reply[k];
  }
  return null;
}

/**
 * One live-avatar frame, spoken to with postMessage exactly as the docs'
 * "without the helper" road describes — so no third-party script runs in
 * the launcher's page, only the frame. Every call is a promise; a call
 * that never answers (no internet, service down) rejects on its timeout
 * instead of hanging the surface that asked.
 */
export class SonaFrame {
  constructor(host, { onShown = null, onError = null } = {}) {
    this.host = host;
    this.onShown = onShown;
    this.onError = onError;
    this.rid = 0;
    this.pending = new Map();
    this.destroyed = false;
    this.frame = document.createElement('iframe');
    this.frame.src = `${SONA_ORIGIN}/runtime.html`;
    this.frame.title = 'Avatar';
    this.frame.setAttribute('aria-hidden', 'true');
    this.frame.tabIndex = -1;
    this.frame.style.cssText = 'width:100%;height:100%;border:0;background:transparent;display:block';
    this._onMessage = (e) => {
      if (e.origin !== SONA_ORIGIN || this.destroyed) return;
      const m = e.data;
      if (!m || m.sona !== 1) return;
      if (m.type === 'ready') this._readyResolve && this._readyResolve();
      else if (m.type === 'shown') this.onShown && this.onShown();
      else if (m.type === 'error') {
        this._readyReject && this._readyReject(new Error(m.error || 'avatar failed to start'));
        this.onError && this.onError(m.error);
      } else if (m.type === 'reply' && this.pending.has(m.rid)) {
        const p = this.pending.get(m.rid);
        this.pending.delete(m.rid);
        clearTimeout(p.timer);
        if (m.ok) p.resolve(m);
        else p.reject(new Error(m.error || 'avatar call failed'));
      }
    };
    window.addEventListener('message', this._onMessage);
    this.ready = new Promise((resolve, reject) => {
      this._readyResolve = resolve;
      this._readyReject = reject;
      this._readyTimer = setTimeout(() => reject(new Error('avatar did not answer')), 60000);
    });
    this.ready.then(
      () => clearTimeout(this._readyTimer),
      () => clearTimeout(this._readyTimer)
    );
    host.append(this.frame);
  }

  call(type, fields = {}, timeout = 30000) {
    if (this.destroyed) return Promise.reject(new Error('avatar closed'));
    const rid = ++this.rid;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        reject(new Error(`avatar ${type} timed out`));
      }, timeout);
      this.pending.set(rid, { resolve, reject, timer });
      this.frame.contentWindow.postMessage({ sona: 1, rid, type, ...fields }, SONA_ORIGIN);
    });
  }

  /**
   * Play a gesture by name ('Hello there!') or key ('GenericWave').
   * The postMessage field is `clip` and its value is a key from clips()
   * ([{ key, name, prop }]) — sending { key: name } (the V39 bug) or a
   * display name as the clip does nothing on the figure. Names are
   * resolved through clips() once and cached; 'idle'/'still' pass
   * straight through, as the docs name them.
   */
  async play(nameOrKey) {
    if (!nameOrKey) return false;
    let clip = nameOrKey;
    if (clip !== 'idle' && clip !== 'still') {
      try {
        if (!this._clips) {
          const r = await this.call('clips');
          this._clips = (r && (r.clips || r.items || r.result || r.data)) || [];
        }
        const hit = this._clips.find((c) => c && (c.key === nameOrKey || c.name === nameOrKey));
        if (hit) clip = hit.key;
      } catch {
        // No clip list: send what we have; a key still works.
      }
    }
    await this.call('play', { clip });
    return true;
  }

  /** Draw the saved avatar, or a first one when there is none yet. */
  async show(manifest, { clip = 'idle' } = {}) {
    await this.ready;
    const r = isManifest(manifest) ? await this.call('avatar', { manifest }, 120000) : await this.call('starter', { gender: 1 }, 120000);
    if (clip) await this.play(clip).catch(() => {});
    return r && r.manifest ? r.manifest : manifest;
  }

  /**
   * True only when a snapshot of the frame proves the white-box
   * backdrop (see isWhiteBoxSamples). No snapshot, a slow answer or
   * any doubt: false, and the figure stays — never hide a working
   * animation on a guess.
   */
  async whiteBox() {
    try {
      const url = snapshotUrl(await this.call('snapshot', {}, 8000));
      if (!url) return false;
      const img = new Image();
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const w = c.width - 1, h = c.height - 1;
      const pts = [[2, 2], [w - 2, 2], [2, h - 2], [w - 2, h - 2], [w >> 1, 2], [w >> 1, h - 2], [2, h >> 1], [w - 2, h >> 1]];
      return isWhiteBoxSamples(pts.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]));
    } catch {
      return false;
    }
  }

  destroy() {
    this.destroyed = true;
    window.removeEventListener('message', this._onMessage);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('avatar closed'));
    }
    this.pending.clear();
    this.frame.remove();
  }
}
