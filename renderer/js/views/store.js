// Steam Store, laid out as the PS5's PlayStation Store (NPXS40047, its code's
// layout values in 1080p px, here / 10 as rem): tabs along the top (Latest,
// Collections, Deals, Browse) and Search; Latest opens on the store's featured
// games over the focused one's art, then strands of tiles; a game's page
// (StoreAppView) with its art, price, buttons, pictures, editions and details.
//
//  - The content 172 in (CONTAINER_MARGIN); a strand 1576 wide (STRAND_WIDTH)
//    with a 32-high label (STRAND_LABEL_HEIGHT), 6 tiles 32 apart (pitch 268)
//    or 4 wide ones (pitch 392) (HORIZONTAL_SPACING).
//  - Grids: 20 between items (GRID_ITEM_MARGIN), 90 under the last row.
//  - Buttons 72 high, 16 apart (BUTTON_HEIGHT / BUTTON_MARGIN); the detail
//    column 1048 wide with 48 between its parts (DETAIL_CONTAINER_WIDTH,
//    VERTICAL_SPACING); editions 504 wide, 30 apart, on black at 50%, their art
//    283.5 high (EDITION_ART_HEIGHT); pictures at most 648 high (MAX_LIGHTBOX_HEIGHT).
//
// Data: Steam's public store API through steamstore.rs. The pictures load
// straight from Steam's CDN (streamed: only the WebView's own HTTP cache keeps
// them, nothing goes into the artwork folder). Buying is Steam's: a game's
// page opens in the Steam client; owned and free games download as the
// library's do.

import { h, escapeHtml, bump } from '../util.js';
import { icon } from '../icons.js';
import { state, api, on, isInstalled, pushNotification, downloadFor } from '../state.js';
import { sfx } from '../sound.js';
import { rumble, mouseActive, getDevice } from '../input.js';
import { FocusList, mountOverlay } from '../ui/overlay.js';
import { heroBg } from '../ui/herobg.js';
import { optionsMenu, filterPanel, infoDialog, screenshotViewer } from '../ui/dialogs.js';
import { createOSK } from '../ui/osk.js';
import { renderHints } from '../ui/glyphs.js';
import { launchGame } from '../ui/gameactions.js';
import { openGameVideo, trailersEnabled, playableMovies } from '../ui/gamevideo.js';
import { startInstall, startUpdate, resumable } from '../ui/downloads.js';
import { isWishlisted, toggleWishlist, wishlistForStore, wishlistItem, checkWishlistPrices } from '../ui/wishlist.js';
import { playersNow, fmtPlayers, ptBrSupport } from '../ui/gameinfo.js';
import { t, language } from '../i18n.js';

/* ------------------------------------------------------------------ */
/* Data                                                                */
/* ------------------------------------------------------------------ */

const STEAM_LANG = { de: 'german', fr: 'french', es: 'spanish', pt: 'brazilian', ru: 'russian', vi: 'vietnamese', zh: 'schinese' };
const lang = () => STEAM_LANG[language()] || 'english';
const errText = (e) => String((e && e.message) || e || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** What the screen says when a store can't be reached: plain words, never the
 * technical detail (that goes to the console only, for whoever debugs it). */
const storeErrorText = (provider) =>
  t(provider === 'epic' ? 'Can’t reach the Epic Games Store. Check your connection and try again.' : 'Can’t reach the Steam Store. Check your connection and try again.');
const logStoreError = (provider, e) => console.warn(`[store:${provider}]`, errText(e));

/** A failure worth one more quiet try: the network or the answer broke on
 * the way (a cut-off body is what Steam answered in the reported bug), or
 * the store asked to slow down / had a bad moment. A plain "no" (4xx, the
 * adult filter, a game that isn't there) is not retried. */
const TRANSIENT = /error decoding|timed? ?out|connection|network|dns|eof|reset by peer|broken pipe|incomplete|unexpected end|failed to fetch|socket|temporar|answered (429|5\d\d)|too many requests/i;
const isTransient = (e) => TRANSIENT.test(errText(e));

/** Run a store request, quietly retrying a transient failure twice with a
 * short pause before the screen ever shows an error. An attempt that took
 * ages (a long timeout) is not retried, so the Try Again button is not kept
 * waiting behind more long waits. Timers only: no CPU cost while waiting,
 * and nothing here runs unless the store screen asked for something. */
async function withRetry(fn) {
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    try {
      return await fn();
    } catch (e) {
      if (attempt >= 2 || !isTransient(e) || Date.now() - started > 8000) throw e;
      await new Promise((r) => setTimeout(r, attempt === 0 ? 700 : 1800));
    }
  }
}

/** Steam's sort orders (IStoreQueryService). 40 is release date, newest
 * first (the New Releases row and sort). There is no verified biggest-
 * discount or lowest-price sort in this API, and no price cap in its
 * price filters (only free / not-free / minimum discount), so neither
 * is offered for Steam rather than faked on the loaded page. */
const SORT = { topSellers: 10, mostPlayed: 30, trending: 20, name: 1, newest: 40 };
const games = { include_games: true };

/**
 * The IStoreQueryService filters for a Deals/Browse state. Pure, for
 * tests. Verified fields only: tagids_must_match (genre), price_filters
 * (only_free_items / min_discount_percent), review_score_filter
 * (min_score is Steam's review tier: 6 mostly positive, 8 very
 * positive, 9 overwhelmingly positive), categoryids_must_match
 * (category 28 = full controller support), released/coming-soon.
 */
export function steamStoreFilters(f, { deals = false } = {}) {
  const filters = { type_filters: games };
  if (deals || f.release !== 'coming' ) filters.released_only = true;
  if (!deals && f.release === 'coming') {
    delete filters.released_only;
    filters.coming_soon_only = true;
  }
  if (!deals && f.release === 'all') delete filters.released_only;
  const price = {};
  if (!deals && f.price === 'free') price.only_free_items = true;
  const minDiscount = deals ? Math.max(1, f.minDiscount || 1) : f.price === 'sale' ? Math.max(1, f.minDiscount || 1) : f.minDiscount || 0;
  if (minDiscount > 0 && !(f.price === 'free' && !deals)) price.min_discount_percent = minDiscount;
  if (Object.keys(price).length) filters.price_filters = price;
  if (f.tag) filters.tagids_must_match = [{ tagids: [f.tag] }];
  if (f.review) filters.review_score_filter = { min_score: f.review, allow_unreviewed: false };
  if (f.controller) filters.categoryids_must_match = [{ categoryids: [28] }];
  return filters;
}

/** A store list. `refresh` (Try Again / Refresh Store) tells the backend to
 * drop its cached answers first, so the reload really asks the store again
 * instead of handing back the same ten-minute-old answer. */
const query = (q, refresh = false) => {
  let first = true;
  return withRetry(() => {
    const r = refresh && first;
    first = false;
    return api.storeQuery(r ? { ...q, refresh: true } : q, lang());
  });
};

/** Epic lists: one small request per row/grid page, only while the Epic
 * store is open (epicstore.rs caches answers; nothing polls). */
const epicQuery = (kind, extra = {}, refresh = false) => {
  let first = true;
  return withRetry(() => {
    const r = refresh && first;
    first = false;
    return api.epicStoreQuery({ kind, start: 0, count: 24, ...extra, ...(r ? { refresh: true } : {}) });
  });
};

/** The language argument of the calls that take nothing else (featured, a
 * game's page, search): a "!refresh" suffix asks the backend to drop its
 * cache first (steamstore.rs / main/steamstore.js strip it back off). */
const langArg = (refresh) => (refresh ? `${lang()}!refresh` : lang());

/** The error box a failed row/grid shows: the plain message and a Try Again
 * button the controller can reach (the caller wires focus and the click). */
function errorBox(provider, onRetry) {
  const btn = h(
    'button',
    { class: 'hub-btn st-retry fx', tabindex: -1, onclick: () => onRetry() },
    h('span', { html: icon('refresh') }),
    h('span', { text: t('Try Again') })
  );
  const el = h('div', { class: 'st-error' }, h('p', { class: 'st-error-text', text: storeErrorText(provider) }), btn);
  return { el, btn };
}

/** The genres Collections shows, by Steam tag id (their names come in the language). */
const GENRES = [
  [19, 'Action'],
  [21, 'Adventure'],
  [122, 'RPG'],
  [9, 'Strategy'],
  [599, 'Simulation'],
  [1774, 'Shooter'],
  [701, 'Sports'],
  [699, 'Racing'],
  [1667, 'Horror'],
  [1664, 'Puzzle'],
  [3859, 'Multiplayer'],
  [492, 'Indie'],
  [1695, 'Open World'],
  [1685, 'Co-op'],
  [1662, 'Survival'],
  [1716, 'Roguelike'],
];

/** Epic's genre tags, by Epic's own numeric tag id (searchStore's `tag`
 * variable; only ids verified against Epic's tag list are offered). */
const EPIC_GENRES = [
  [1216, 'Action'],
  [1117, 'Adventure'],
  [1367, 'RPG'],
  [1210, 'Shooter'],
  [1264, 'Strategy'],
  [1083, 'Indie'],
  [1203, 'Multiplayer'],
];

let tagNames = null;
async function genreName(id, fallback) {
  if (!tagNames) {
    tagNames = api
      .storeTags(lang())
      .then((list) => new Map((list || []).map((x) => [x.tagid, x.name])))
      .catch(() => new Map());
  }
  return (await tagNames).get(id) || t(fallback);
}

/** The library's entry for a store game, if it's there (owned: installed or not). */
export function ownedGame(item) {
  if (item && typeof item === 'object' && item.store === 'epic') {
    const slug = String(item.appid || '');
    const name = String(item.name || '').toLowerCase();
    return (
      state.games.find((g) => g.source === 'epic' && g.epicSlug && String(g.epicSlug) === slug) ||
      state.games.find((g) => g.source === 'epic' && g.name.toLowerCase() === name) ||
      null
    );
  }
  const id = String((item && item.appid) || item);
  return state.games.find((g) => g.source === 'steam' && String(g.steamAppId) === id) || null;
}

/** A featured game for Home's Steam Store tile (its art and name), once loaded.
 * Home just shows nothing when Steam can't be reached, so its call resolves
 * empty; the store screen uses featuredItems, which lets the failure through
 * so its row can show the error and the Try Again button. */
let featuredCache = null;
function featuredItems(refresh = false) {
  if (refresh) featuredCache = null;
  if (!featuredCache) {
    let first = true;
    featuredCache = withRetry(() => {
      const r = refresh && first;
      first = false;
      return api.storeFeatured(langArg(r));
    })
      .then((r) => (r && r.items) || [])
      .catch((e) => {
        featuredCache = null;
        throw e;
      });
  }
  return featuredCache;
}
export function storeFeatured() {
  return featuredItems().catch(() => []);
}

export function heroOf(item) {
  if (!item || !item.art) return null;
  const q = state.settings && state.settings.themeQuality;
  const big = q === 'high' || q === 'original' || window.innerWidth * (window.devicePixelRatio || 1) > 1920;
  if (item.art.hasHero) return (big && item.art.hero2x) || item.art.hero;
  return item.art.background || item.art.heroCapsule || item.art.hero;
}

/** A game's logo at the sharper 2x size when there is one, falling back to
 * the plain logo and finally to the game's name as text. */
function logoImg(item, cls, nameEl) {
  const logo = h('img', { class: cls, alt: item.name, decoding: 'async', draggable: 'false' });
  const plain = item.art && item.art.logo;
  const big = item.art && item.art.logo2x;
  logo.onerror = () => {
    if (big && plain && logo.src !== plain) logo.src = plain;
    else logo.replaceWith(nameEl);
  };
  logo.src = big || plain;
  return logo;
}

/* ------------------------------------------------------------------ */
/* Tiles                                                               */
/* ------------------------------------------------------------------ */

/** A picture from Steam's CDN (streamed, not saved); fallback when it isn't there. */
function remoteImg(src, fallback = null, cls = '') {
  const img = h('img', { class: cls, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
  img.onerror = () => {
    if (fallback && img.getAttribute('src') !== fallback) {
      img.classList.add('fallback');
      img.src = fallback;
      fallback = null;
    } else img.classList.add('broken');
  };
  img.src = src;
  return img;
}

/** A coming game's date as Steam shows it: its own words, else the planned date as precise as the developer set it. */
export function releaseLabel(item) {
  if (item.releaseText) return item.releaseText;
  const d = item.released ? new Date(item.released) : null;
  switch (d && item.releaseShow) {
    case 'date_full':
      return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
    case 'date_month':
      return d.toLocaleDateString([], { month: 'long', year: 'numeric' });
    case 'date_quarter':
      return `Q${Math.floor(d.getMonth() / 3) + 1} ${d.getFullYear()}`;
    case 'date_year':
      return String(d.getFullYear());
  }
  return t(item.releaseShow === 'text_tba' ? 'To Be Announced' : 'Coming Soon');
}

/* Epic's free-game timer, as the Epic store shows it: a game free right now
 * counts down to freeUntil, next week's (often the mystery game) counts down
 * to its unlock at freeFrom. The backend puts freeNow / freeUntil / freeFrom
 * (epoch ms) / upcomingFree / mystery on the item. */

/** A remaining time in Epic's format: days when there are any, then HH:MM:SS
 * ("1d 02:03:04", "02:03:04"). Pure, for tests. */
export function countdownText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n) => String(n).padStart(2, '0');
  const hms = `${pad(Math.floor(s / 3600) % 24)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  const d = Math.floor(s / 86400);
  return d ? `${d}d ${hms}` : hms;
}

/** Which countdown an item is on, if any: { kind: 'until' | 'from', at }. A
 * future unlock wins over a free window (the mystery game carries both). */
function freeWindow(item, now) {
  if (!item) return null;
  if ((item.upcomingFree || item.mystery) && item.freeFrom > now) return { kind: 'from', at: item.freeFrom };
  if (item.freeUntil > now) return { kind: 'until', at: item.freeUntil };
  return null;
}

/** The countdown line for an item ("Ends in 1d 02:03:04" / "Unlocks in …"),
 * or '' when it is on no timer. Pure given `now`, for tests. */
export function freeCountdownText(item, now = Date.now()) {
  const w = freeWindow(item, now);
  if (!w) return '';
  return t(w.kind === 'until' ? 'Ends in {time}' : 'Unlocks in {time}', { time: countdownText(w.at - now) });
}

/** The bare ticking timer beside a tile's price; the view's one interval
 * rewrites its text (see tickCountdowns). */
const countSpan = (w, now) => `<span class="sp-count" data-free-${w.kind}="${w.at}">${countdownText(w.at - now)}</span>`;

/** The countdown on its own line, with its label, for Latest's promo and a
 * game's page top. Only the inner span ticks. */
export function freeCountdownHtml(item, now = Date.now()) {
  const w = freeWindow(item, now);
  if (!w) return '';
  const label = w.kind === 'until' ? 'Free until the timer ends' : item.mystery ? 'Mystery Game' : 'Free Soon';
  return `<div class="sp-count-line"><span class="sp-count-label">${escapeHtml(t(label))}</span><span class="sp-count-text" data-free-${w.kind}="${w.at}" data-count-line="${w.kind}">${escapeHtml(freeCountdownText(item, now))}</span></div>`;
}

/** Rewrite every countdown text inside a view. One 1s interval per active
 * store view (started in show(), cleared in hide()), so nothing ticks while
 * the store is closed or a game is running. */
function tickCountdowns(root) {
  const now = Date.now();
  for (const el of root.querySelectorAll('[data-free-until], [data-free-from]')) {
    const at = Number(el.dataset.freeUntil || el.dataset.freeFrom);
    if (!at) continue;
    const time = countdownText(at - now);
    el.textContent = el.dataset.countLine ? t(el.dataset.countLine === 'until' ? 'Ends in {time}' : 'Unlocks in {time}', { time }) : time;
  }
}
function startCountdowns(view) {
  stopCountdowns(view);
  view.countTimer = setInterval(() => tickCountdowns(view.el), 1000);
}
function stopCountdowns(view) {
  clearInterval(view.countTimer);
  view.countTimer = null;
}

export function priceHtml(item, { owned = true, timer = true } = {}) {
  const g = owned ? ownedGame(item) : null;
  if (g) return `<span class="sp-owned">${icon(isInstalled(g) ? 'check' : 'library')}${escapeHtml(t(isInstalled(g) ? 'Installed' : 'In Your Library'))}</span>`;
  const p = item.price;
  const now = Date.now();
  const w = freeWindow(item, now);
  const tick = timer && w ? countSpan(w, now) : '';
  // Free never loses to "Coming Soon": a free game (now, or unlocking soon)
  // shows as free with its timer, whatever its release state says.
  if (w && w.kind === 'from') return `<span class="sp-soon">${escapeHtml(t('Coming Soon'))}</span>${tick}`;
  if (item.freeNow || (p && p.free) || w) return `<span class="sp-final">${escapeHtml(t('price|Free'))}</span>${tick}`;
  if ((!p || !p.final) && item.comingSoon) return `<span class="sp-soon">${escapeHtml(releaseLabel(item))}</span>`;
  if (!p) return '';
  const main = `${p.discount ? `<span class="sp-disc">-${p.discount}%</span>` : ''}${p.original ? `<s class="sp-orig">${escapeHtml(p.original)}</s>` : ''}<span class="sp-final">${escapeHtml(p.final || '')}</span>`;
  // On the wishlist: which store it is saved from, and what it cost when
  // it was added (only when that differs from today's price).
  if (item.wishlistStore) {
    const added = item.wishlistAddedFinal && item.wishlistAddedFinal !== p.final
      ? `<span class="sp-wish-added">${escapeHtml(t('Added at {price}', { price: item.wishlistAddedFinal }))}</span>`
      : '';
    return `${main}<span class="sp-wish-store">${escapeHtml(item.wishlistStore)}</span>${added}`;
  }
  return main;
}

/** kind: 'tall' (the library capsule, 2:3), 'wide' (the store capsule, 616 × 353). */
function storeTile(item, kind = 'tall') {
  const a = item.art;
  const art =
    kind === 'wide'
      ? h('div', { class: 'st-art' }, remoteImg(a.main || a.header, a.header))
      : a.hasCapsule
        ? h('div', { class: 'st-art' }, remoteImg(a.capsule, a.header))
        : h('div', { class: 'st-art headed' }, remoteImg(a.header, null, 'st-blur'), remoteImg(a.header, null, 'st-head'));
  const el = h(
    'button',
    { class: `st-tile ${kind} fx`, tabindex: -1 },
    art,
    h('div', { class: 'st-meta' }, h('div', { class: 'st-name', text: item.name }), h('div', { class: 'st-price', html: priceHtml(item) }))
  );
  el._item = item;
  return el;
}

/* ------------------------------------------------------------------ */
/* A strand: a labelled row of tiles that scrolls along                 */
/* ------------------------------------------------------------------ */

class Strand {
  constructor({ title = '', kind = 'tall', cls = '' } = {}) {
    this.kind = kind;
    this.items = [];
    this.els = [];
    this.start = 0;
    this.track = h('div', { class: 'st-track' });
    this.labelEl = h('h2', { class: 'st-label', text: title });
    this.note = h('div', { class: 'st-note' });
    this.el = h('section', { class: `st-strand ${kind} ${cls}` }, this.labelEl, h('div', { class: 'st-clip' }, this.track, this.note));
    this.nav = new FocusList([]);
    this.loading();
  }

  set title(v) {
    this.labelEl.textContent = v;
  }

  loading() {
    this.pending = false;
    this.failed = false;
    this.retryBtn = null;
    this.items = [];
    this.els = [];
    this.nav.setItems([]);
    this.note.replaceChildren();
    this.el.classList.add('loading');
    this.track.replaceChildren(...Array.from({ length: this.kind === 'wide' ? 4 : 6 }, () => h('div', { class: `st-tile ${this.kind} ghost` }, h('div', { class: 'st-art' }))));
  }

  /** The row couldn't load: plain message + Try Again, and the button is the
   * row's one focusable thing, so Up/Down/Confirm reach it like a tile. */
  failedWith(provider, onRetry) {
    this.el.classList.remove('loading');
    this.track.replaceChildren();
    this.items = [];
    const box = errorBox(provider, onRetry);
    this.retryBtn = box.btn;
    this.failed = true;
    this.els = [box.btn];
    this.note.replaceChildren(box.el);
    this.nav.setItems(this.els, 0);
    this.nav.blur();
    this.scroll(true);
  }

  setItems(items, onPick) {
    this.el.classList.remove('loading');
    this.failed = false;
    this.retryBtn = null;
    this.note.textContent = items.length ? '' : t('Nothing here right now.');
    this.items = items;
    this.els = items.map((it, i) => {
      const el = storeTile(it, this.kind);
      el.addEventListener('click', () => onPick('click', i));
      el.addEventListener('mouseenter', () => mouseActive() && onPick('hover', i));
      return el;
    });
    this.track.replaceChildren(...this.els);
    this.nav.setItems(this.els, Math.min(this.nav.index < 0 ? 0 : this.nav.index, Math.max(0, this.els.length - 1)));
    this.nav.blur();
    this.scroll(true);
  }

  get item() {
    return this.items[this.nav.index] || null;
  }

  /** Keep the focused tile in view: the row moves once it reaches the edge. */
  scroll(instant = false) {
    const cur = this.nav.current;
    if (!cur || !this.els.length) {
      this.track.style.transform = '';
      return;
    }
    const pitch = this.els.length > 1 ? this.els[1].offsetLeft - this.els[0].offsetLeft : cur.offsetWidth;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
    const room = this.el.clientWidth - 2 * 17.2 * rem;
    const fit = Math.max(1, Math.floor((room + 3.2 * rem) / Math.max(1, pitch)));
    const i = this.nav.index;
    if (i < this.start) this.start = i;
    else if (i >= this.start + fit) this.start = i - fit + 1;
    if (instant) this.track.style.transition = 'none';
    this.track.style.transform = `translateX(${-this.start * pitch}px)`;
    if (instant) {
      void this.track.offsetWidth;
      this.track.style.transition = '';
    }
  }
}

/* ------------------------------------------------------------------ */
/* Pages                                                               */
/* ------------------------------------------------------------------ */

/**
 * Strands one under the other. The focused one sits 26rem down (under the
 * tabs); with a featured block (Latest), its first strand sits at the bottom
 * of the first screen under the focused game's name and price.
 */
class StrandsPage {
  constructor(view, { featured = false } = {}) {
    this.view = view;
    this.strands = [];
    this.r = 0;
    this.featured = featured;
    this.inner = h('div', { class: 'st-strands' });
    this.promo = featured ? h('div', { class: 'st-promo' }) : null;
    this.el = h('div', { class: `st-page strands${featured ? ' with-promo' : ''}` }, this.promo, this.inner);
  }

  add(strand) {
    this.strands.push(strand);
    this.inner.append(strand.el);
    return strand;
  }

  pick(strand, how, i) {
    const r = this.strands.indexOf(strand);
    if (how === 'hover') {
      this.view.setZone('page', true);
      this.focus(r, i, true);
    } else {
      this.view.setZone('page', true);
      this.focus(r, i, true);
      this.view.openItem(strand.items[i]);
    }
  }

  /**
   * Queue one row without asking the store yet. Only the first rows load
   * when the tab opens; the rest load as focus approaches them (pump),
   * so opening Latest is never a burst of 15+ requests and image trees
   * on the little Xeon. A queued row shows its label and ghost tiles,
   * and focus can land on it — that is what asks for it.
   */
  queue(strand, load, refresh = false) {
    strand.load = load;
    strand.refresh = refresh;
    strand.pending = true;
    this.pump();
  }

  /** Load every queued row up to two below the focused one. */
  pump() {
    this.strands.forEach((strand, i) => {
      if (strand.pending && i <= this.r + 2) {
        strand.pending = false;
        this.fill(strand, strand.load, strand.refresh);
      }
    });
  }

  /** Load one row. `load(refresh)` is a factory, not a promise, so Try Again
   * can ask again for real (refresh drops the backend cache first). */
  fill(strand, load, refresh = false) {
    strand.load = load;
    strand.pending = false;
    const gen = (strand.gen = (strand.gen || 0) + 1);
    load(refresh)
      .then((r) => {
        if (gen !== strand.gen) return;
        // One game once per row, whatever the store answered.
        const seen = new Set();
        const items = ((r && r.items) || []).filter((it) => it && !seen.has(String(it.appid)) && seen.add(String(it.appid)));
        strand.setItems(items, (how, i) => this.pick(strand, how, i));
        if (this.view.active && this.view.page === this && this.strands[this.r] === strand) this.focus(this.r, null, true);
        if (this.featured && strand === this.strands[0]) this.showPromo(strand.item);
      })
      .catch((e) => {
        if (gen !== strand.gen) return;
        logStoreError(this.view.provider, e);
        strand.failedWith(this.view.provider, () => {
          // A mouse click on another row's button lands focus on that row.
          this.view.setZone('page', true);
          this.r = this.strands.indexOf(strand);
          this.retry(strand);
        });
        if (this.view.active && this.view.page === this && this.view.zone === 'page' && this.strands[this.r] === strand) this.focus(this.r, 0, true);
      });
  }

  retry(strand) {
    sfx.select();
    strand.loading();
    this.fill(strand, strand.load, true);
  }

  get item() {
    const s = this.strands[this.r];
    return s ? s.item : null;
  }

  /** Has something to focus (a queued row counts: landing on it loads it). */
  get ready() {
    return this.strands.some((s) => s.els.length || s.pending);
  }

  focus(r = this.r, i = null, silent = false) {
    if (!this.strands.length) return;
    r = Math.max(0, Math.min(r, this.strands.length - 1));
    const changed = r !== this.r;
    this.strands.forEach((s) => s.nav.blur());
    this.r = r;
    const s = this.strands[r];
    if (i !== null) s.nav.set(Math.max(0, Math.min(i, s.els.length - 1)), { silent: true });
    if (this.view.zone === 'page') s.nav.refocus();
    s.scroll();
    this.place();
    if (changed && !silent) sfx.move();
    this.pump();
    this.view.focused(s.item, { promo: this.featured && r === 0 });
    if (this.featured && r === 0) this.showPromo(s.item);
  }

  blur() {
    this.strands.forEach((s) => s.nav.blur());
  }

  place() {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
    const s = this.strands[this.r];
    // The focused strand's top 26rem down (Latest's first one stays where it is).
    const y = !s || (this.featured && this.r === 0) ? 0 : Math.max(0, this.inner.offsetTop + s.el.offsetTop - 26 * rem);
    this.el.style.transform = y ? `translateY(${-y}px)` : '';
    this.view.el.classList.toggle('st-deep', !this.featured || this.r > 0);
  }

  /** Latest's block over its first strand: the focused game's logo, line, rating and price. */
  showPromo(item) {
    if (!this.promo || !item) return;
    const key = `${item.appid}|${item.freeUntil || ''}|${item.freeFrom || ''}`;
    if (this.promo._appid === key) return;
    this.promo._appid = key;
    const name = h('div', { class: 'sp-title', text: item.name });
    const logo = item.art && (item.art.logo || item.art.logo2x) ? logoImg(item, 'sp-logo', name) : name;
    const review = item.review && item.review.label ? `<span class="sp-review">${escapeHtml(item.review.label)}</span>` : '';
    const count = freeCountdownHtml(item);
    const body = h(
      'div',
      { class: 'sp-body' },
      h('div', { class: 'sp-logo-slot' }, logo),
      item.short ? h('div', { class: 'sp-short', text: item.short }) : null,
      h('div', { class: 'sp-line', html: `${review}<span class="sp-pricebox">${priceHtml(item)}</span>` }),
      count ? h('div', { html: count }) : null
    );
    this.promo.replaceChildren(body);
  }

  handle(action) {
    const s = this.strands[this.r];
    if (!s) return action === 'up' ? 'up' : false;
    if (action === 'left' || action === 'right') {
      if (s.nav.move(action === 'left' ? -1 : 1)) {
        sfx.move();
        s.scroll();
        this.view.focused(s.item, { promo: this.featured && this.r === 0 });
        if (this.featured && this.r === 0) this.showPromo(s.item);
      } else {
        sfx.bump();
        rumble(0.3, 40, { ui: true });
        if (s.nav.current) bump(s.nav.current, action);
      }
      return true;
    }
    if (action === 'up' || action === 'down') {
      const d = action === 'up' ? -1 : 1;
      let n = this.r + d;
      // Skip rows that loaded empty; a queued row is a stop, not a skip:
      // landing on it is what loads it (its ghosts show meanwhile).
      while (n >= 0 && n < this.strands.length && !this.strands[n].els.length && !this.strands[n].pending) n += d;
      if (n < 0) return 'up';
      if (n >= this.strands.length) {
        sfx.bump();
        return true;
      }
      this.focus(n);
      return true;
    }
    if (action === 'confirm') {
      if (s.failed) this.retry(s);
      else if (s.item) this.view.openItem(s.item);
      else return false;
      return true;
    }
    if (action === 'options') {
      this.view.storeOptions(s.item, s.nav.current);
      return true;
    }
    return false;
  }
}

/** A grid of tiles, 6 across, that loads more as it gets near its end (Deals, Browse). */
class GridPage {
  constructor(view, { load, filter = null, empty = 'Nothing here right now.' }) {
    this.view = view;
    this.load = load;
    this.filter = filter; // () => opens the sort / filter panel
    this.empty = empty;
    this.items = [];
    this.els = [];
    this.total = 0;
    this.busy = false;
    this.zone = 'grid';
    this.cols = 6;
    this.grid = h('div', { class: 'st-grid' });
    this.countEl = h('div', { class: 'st-count' });
    this.note = h('div', { class: 'st-note' });
    this.wrap = h('div', { class: 'st-grid-wrap' }, this.countEl, this.grid, this.note);
    this.filterBtn = filter
      ? h('button', {
          class: 'lib-filter st-filter fx',
          html: icon('sort'),
          title: t('Sort and Filter'),
          onclick: () => {
            this.setZone('filter');
            this.filter(this.filterBtn);
          },
          onmouseenter: () => mouseActive() && this.view.setZone('page', true) && this.setZone('filter'),
        })
      : null;
    this.el = h('div', { class: 'st-page grid' }, this.filterBtn, this.wrap);
    this.nav = new FocusList([]);
  }

  async reload(refresh = false) {
    this.items = [];
    this.els = [];
    this.total = 0;
    this.busy = false;
    this.failed = false;
    this.retryBtn = null;
    if (this.zone === 'retry') this.zone = 'grid';
    this.grid.replaceChildren(...Array.from({ length: 12 }, () => h('div', { class: 'st-tile tall ghost' }, h('div', { class: 'st-art' }))));
    this.grid.style.transform = '';
    this.wrap.style.transform = '';
    this.note.replaceChildren();
    this.countEl.textContent = '';
    this.nav = new FocusList([]);
    this.gen = (this.gen || 0) + 1;
    await this.more(true, refresh);
  }

  /** Try Again on the error box: a first-page failure reloads the grid; a
   * later page failing just asks for that page again, keeping what's shown. */
  retry() {
    sfx.select();
    if (!this.items.length) {
      this.reload(true);
      return;
    }
    this.failed = false;
    this.retryBtn = null;
    this.note.replaceChildren();
    this.setZone('grid');
    this.total = this.items.length + 1; // the failed page may be asked again
    this.more(false, true);
  }

  async more(first = false, refresh = false) {
    if (this.busy || (!first && this.items.length >= this.total)) return;
    this.busy = true;
    const gen = this.gen;
    try {
      const r = await this.load(this.items.length, this.view.provider === 'epic' ? 24 : 36, refresh);
      if (gen !== this.gen) return;
      if (first) this.grid.replaceChildren();
      // Up to 600 load here; the count shows everything Steam found.
      this.found = r.total || 0;
      this.total = Math.min(r.total || 0, this.view.provider === 'epic' ? 240 : 600);
      const fresh = (r.items || []).filter((it) => !this.items.some((x) => x.appid === it.appid));
      const base = this.els.length;
      const els = fresh.map((it, k) => {
        const el = storeTile(it, 'tall');
        const i = base + k;
        el.addEventListener('mouseenter', () => {
          if (!mouseActive()) return;
          this.view.setZone('page', true);
          this.setZone('grid');
          this.nav.set(i);
          this.place();
        });
        el.addEventListener('click', () => this.view.openItem(it));
        return el;
      });
      this.items.push(...fresh);
      this.els.push(...els);
      this.grid.append(...els);
      if (!fresh.length) this.total = this.items.length;
      const keep = this.nav.index;
      this.nav = new FocusList(this.els, { index: Math.max(0, keep) });
      if (!(this.view.zone === 'page' && this.zone === 'grid' && this.view.page === this)) this.nav.blur();
      else this.view.focused(this.item);
      this.countEl.textContent = this.total ? t('All: {n}', { n: Math.max(this.found || 0, this.items.length).toLocaleString(language() === 'pt' ? 'pt-BR' : language()) }) : '';
      this.failed = false;
      this.retryBtn = null;
      this.note.textContent = this.items.length ? '' : t(typeof this.empty === 'function' ? this.empty() : this.empty);
      if (this.zone === 'retry') this.setZone('grid');
    } catch (e) {
      if (gen !== this.gen) return;
      logStoreError(this.view.provider, e);
      if (first) this.grid.replaceChildren();
      // A later page failing must not spin: more() is re-asked by place()
      // near the end, so mark the grid complete until Try Again / Refresh.
      if (!first) this.total = this.items.length;
      this.failed = true;
      const box = errorBox(this.view.provider, () => this.retry());
      this.retryBtn = box.btn;
      box.btn.addEventListener('mouseenter', () => mouseActive() && this.view.setZone('page', true) && this.setZone('retry'));
      this.note.replaceChildren(box.el);
      // Nothing else to land on: put the controller on Try Again.
      if (!this.els.length && this.view.active && this.view.page === this && this.view.zone === 'page') this.setZone('retry');
    } finally {
      if (gen === this.gen) this.busy = false;
    }
  }

  get item() {
    return this.zone === 'grid' ? this.items[this.nav.index] || null : null;
  }

  get ready() {
    return this.els.length > 0 || !!this.filterBtn || !!this.retryBtn;
  }

  setZone(z) {
    this.zone = z;
    if (this.filterBtn) this.filterBtn.classList.toggle('focused', z === 'filter' && this.view.zone === 'page');
    if (this.retryBtn) this.retryBtn.classList.toggle('focused', z === 'retry' && this.view.zone === 'page');
    if (z === 'grid' && this.view.zone === 'page') this.nav.refocus();
    else this.nav.blur();
    return true;
  }

  focus() {
    if (!this.els.length && this.retryBtn) this.zone = 'retry';
    else if (!this.els.length && this.filterBtn) this.zone = 'filter';
    else if (this.zone === 'retry' && !this.retryBtn) this.zone = 'grid';
    this.setZone(this.zone);
    this.place();
    this.view.focused(this.item);
  }

  blur() {
    this.nav.blur();
    if (this.filterBtn) this.filterBtn.classList.remove('focused');
    if (this.retryBtn) this.retryBtn.classList.remove('focused');
  }

  /** The focused row as the second one in view once past the first (as the library). */
  place() {
    const el = this.nav.current;
    this.view.el.classList.add('st-deep');
    if (this.zone === 'retry' && this.retryBtn) {
      // Bring the error box (under the grid) into view.
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
      const y = Math.max(0, this.note.offsetTop - 30 * rem);
      this.wrap.style.transform = y ? `translateY(${-y}px)` : '';
      return;
    }
    if (!el) return;
    const row = Math.floor(this.nav.index / this.cols);
    const y = row > 0 ? this.els[(row - 1) * this.cols].offsetTop - this.countEl.offsetTop : 0;
    this.grid.style.transform = '';
    this.wrap.style.transform = y ? `translateY(${-y}px)` : '';
    if (this.items.length - this.nav.index < this.cols * 3) this.more();
  }

  handle(action) {
    if (this.zone === 'retry') {
      if (action === 'confirm') this.retry();
      else if (action === 'options') this.view.storeOptions(null, this.retryBtn);
      else if (action === 'up') {
        if (this.els.length) {
          sfx.move();
          this.setZone('grid');
          this.place();
          this.view.focused(this.item);
        } else return 'up';
      } else if (action === 'left' || action === 'down' || action === 'right') sfx.bump();
      else return false;
      return true;
    }
    if (this.zone === 'filter') {
      if (action === 'confirm') this.filter(this.filterBtn);
      else if (action === 'options') this.view.storeOptions(null, this.filterBtn);
      else if (action === 'right' && this.els.length) {
        sfx.move();
        this.setZone('grid');
        this.place();
        this.view.focused(this.item);
      } else if (action === 'down' && this.retryBtn && !this.els.length) {
        sfx.move();
        this.setZone('retry');
        this.place();
      } else if (action === 'up') return 'up';
      else if (action === 'left' || action === 'down' || action === 'right') sfx.bump();
      else return false;
      return true;
    }
    const n = this.els.length;
    const i = this.nav.index;
    const c = this.cols;
    let ni = null;
    if (action === 'left') {
      if (i % c === 0) {
        if (this.filterBtn) {
          sfx.move();
          this.setZone('filter');
          return true;
        }
      } else ni = i - 1;
    } else if (action === 'right') ni = (i + 1) % c === 0 ? null : i + 1;
    else if (action === 'up') {
      if (i < c) return 'up';
      ni = i - c;
    } else if (action === 'down') {
      ni = i + c;
      if (ni >= n && Math.floor(i / c) < Math.floor((n - 1) / c)) ni = n - 1;
      else if (ni >= n && this.retryBtn) {
        // Past the last row sits the error box's Try Again.
        sfx.move();
        this.setZone('retry');
        this.place();
        return true;
      }
    } else if (action === 'confirm') {
      if (this.item) this.view.openItem(this.item);
      return true;
    } else if (action === 'options') {
      this.view.storeOptions(this.item, this.nav.current);
      return true;
    } else return false;
    if (ni === null || ni < 0 || ni >= n) {
      sfx.bump();
      rumble(0.3, 40, { ui: true });
      if (this.nav.current) bump(this.nav.current, action);
      return true;
    }
    this.nav.set(ni);
    sfx.move();
    this.place();
    this.view.focused(this.item);
    return true;
  }
}

/* ------------------------------------------------------------------ */
/* The store                                                           */
/* ------------------------------------------------------------------ */

const TABS = [
  { key: 'latest', label: 'Latest' },
  { key: 'collections', label: 'Collections' },
  { key: 'deals', label: 'Deals' },
  { key: 'wishlist', label: 'Wishlist' },
  { key: 'browse', label: 'Browse' },
];

const BROWSE_SORTS = [
  { value: 'topSellers', label: 'Top Sellers' },
  { value: 'mostPlayed', label: 'Most Played' },
  { value: 'trending', label: 'Trending' },
  { value: 'newest', label: 'Newest First' },
  { value: 'name', label: 'Name (A–Z)' },
];
const EPIC_BROWSE_SORTS = [
  { value: 'newest', label: 'New Releases' },
  { value: 'deals', label: 'Special Offers' },
  { value: 'priceAsc', label: 'Lowest Price' },
  { value: 'name', label: 'Name (A–Z)' },
];
const EPIC_DEALS_SORTS = [
  { value: 'deals', label: 'Special Offers' },
  { value: 'priceAsc', label: 'Lowest Price' },
  { value: 'newest', label: 'New Releases' },
  { value: 'name', label: 'Name (A–Z)' },
];
const BROWSE_PRICES = [
  { value: 'all', label: 'All' },
  { value: 'free', label: 'Free to Play' },
  { value: 'sale', label: 'On Sale' },
];
const MIN_DISCOUNTS = [
  { value: 0, label: 'Any Discount' },
  { value: 25, label: '25% or More' },
  { value: 50, label: '50% or More' },
  { value: 75, label: '75% or More' },
  { value: 90, label: '90% or More' },
];
const REVIEW_MINIMUMS = [
  { value: 0, label: 'Any Reviews' },
  { value: 6, label: 'Mostly Positive or Better' },
  { value: 8, label: 'Very Positive or Better' },
  { value: 9, label: 'Overwhelmingly Positive' },
];
const RELEASE_STATES = [
  { value: 'released', label: 'Already Released' },
  { value: 'coming', label: 'Coming Soon' },
  { value: 'all', label: 'All' },
];
/** Epic price caps in cents (its priceRange variable); Steam's query API
 * has no price cap, so Steam gets no such control. */
const EPIC_PRICE_CAPS = [
  { value: null, label: 'Any Price' },
  { value: 2000, label: 'Up to R$ 20' },
  { value: 5000, label: 'Up to R$ 50' },
  { value: 10000, label: 'Up to R$ 100' },
  { value: 20000, label: 'Up to R$ 200' },
];

export class StoreView {
  constructor(router, provider = 'steam') {
    this.router = router;
    this.provider = provider;
    this.name = provider === 'epic' ? 'epicstore' : 'store';
    this.usesHero = true;
    this.tab = 'latest';
    this.zone = 'page';
    this.pages = {};
    this.browse = { sort: provider === 'epic' ? 'newest' : 'topSellers', price: 'all', tag: null, minDiscount: 0, review: 0, controller: false, release: 'released', priceCap: null };
    this.deals = { sort: provider === 'epic' ? 'deals' : 'topSellers', tag: null, minDiscount: 1, review: 0, controller: false, priceCap: null };
    this.build();
    on('games', () => this.active && this.repaintPrices());
  }

  build() {
    this.tabEls = TABS.map((tab, i) =>
      h('button', {
        class: 'lib-tab fx',
        html: `<span class="lib-tab-name">${escapeHtml(t(tab.label))}</span><span class="lib-tab-name sel" aria-hidden="true">${escapeHtml(t(tab.label))}</span>`,
        onclick: () => {
          this.setZone('tabs', true);
          this.tabNav.set(i, { silent: true });
          this.setTab(tab.key);
        },
        onmouseenter: () => {
          if (!mouseActive()) return;
          this.setZone('tabs', true);
          this.tabNav.set(i, { silent: true });
        },
      })
    );
    this.searchBtn = h('button', {
      class: 'st-search fx',
      title: t('Search'),
      html: icon('search'),
      onclick: () => this.openSearch(),
      onmouseenter: () => {
        if (!mouseActive()) return;
        this.setZone('tabs', true);
        this.tabNav.set(this.tabEls.length, { silent: true });
      },
    });
    this.tabNav = new FocusList([...this.tabEls, this.searchBtn]);
    this.body = h('div', { class: 'st-body' });
    this.hints = h('div', { class: 'st-hints' });
    renderHints(this.hints, [
      ['y', 'Search'],
      ['options', 'Options'],
      ['back', 'Back'],
    ]);
    this.el = h(
      'section',
      { class: 'view store-view' },
      h('header', { class: 'lib-header st-header' }, h('div', { class: 'lib-badge', html: icon('bag') }), h('div', { class: 'lib-title', text: t(this.provider === 'epic' ? 'Epic Games Store' : 'Steam Store') })),
      h('nav', { class: 'lib-tabs st-tabs' }, ...this.tabEls),
      this.searchBtn,
      this.body,
      this.hints
    );
    this.el.addEventListener(
      'wheel',
      (e) => {
        const now = performance.now();
        if (now - (this.lastWheel || 0) < 110 || !this.page) return;
        this.lastWheel = now;
        if (this.zone !== 'page') this.setZone('page', true);
        this.handle(e.deltaY > 0 ? 'down' : 'up');
      },
      { passive: true }
    );
  }

  /* ---------------------------------------------------------------- */

  makePage(key, refresh = false) {
    if (this.pages[key]) return this.pages[key];
    let page;
    // The wishlist tab: this store's saved games, from the local list
    // (no request of its own; prices were checked when the store opened).
    if (key === 'wishlist') {
      page = new GridPage(this, {
        load: async (start, count) => {
          const items = wishlistForStore(this.provider).map(wishlistItem);
          return { total: items.length, items: items.slice(start, start + count) };
        },
        empty: 'Your wishlist is empty. Open a game and choose Add to Wishlist, or use Options on its tile.',
      });
      page.reload(refresh);
      this.pages[key] = page;
      return page;
    }
    if (this.provider === 'epic') {
      // Same layout as Steam: rows are queued and load as focus
      // approaches them (24 a row; the "More" rows page the same lists
      // from 24 on, A–Z is the browse list by name, genre rows ask Epic
      // for that genre tag).
      const rows = (list) => {
        for (const [title, kind, extra] of list) {
          const strand = page.add(new Strand({ title: t(title) }));
          page.queue(strand, (r) => epicQuery(kind, extra || {}, r), refresh);
        }
      };
      const genreRows = EPIC_GENRES.map(([id, title]) => [title, 'browse', { sort: 'newest', tag: id }]);
      if (key === 'latest') {
        page = new StrandsPage(this, { featured: true });
        const feat = page.add(new Strand({ title: t('Featured'), kind: 'wide', cls: 'featured' }));
        page.queue(feat, (r) => epicQuery('featured', {}, r), refresh);
        rows([
          ['Free Games', 'free'],
          ['Special Offers', 'deals'],
          ['New Releases', 'new'],
          ['Action', 'browse', { sort: 'newest', tag: 1216 }],
          ['RPG', 'browse', { sort: 'newest', tag: 1367 }],
          ['Indie', 'browse', { sort: 'newest', tag: 1083 }],
          ['Coming Soon', 'upcoming'],
          ['More Deals', 'deals', { start: 24 }],
          ['More New Releases', 'new', { start: 24 }],
          ['Name (A–Z)', 'browse', { sort: 'name' }],
        ]);
      } else if (key === 'collections') {
        page = new StrandsPage(this);
        rows([
          ['Free Games', 'free'],
          ['Special Offers', 'deals'],
          ['New Releases', 'new'],
          ...genreRows,
          ['Coming Soon', 'upcoming'],
          ['Name (A–Z)', 'browse', { sort: 'name' }],
        ]);
      } else if (key === 'deals') {
        page = new GridPage(this, {
          load: (start, count, r) => epicQuery('deals', { start, count, sort: this.deals.sort, tag: this.deals.tag, priceCap: this.deals.priceCap }, r),
          filter: (anchor) => this.storeFilters(anchor, 'deals'),
          empty: () => (this.deals.tag || this.deals.priceCap ? 'No deals match these filters. Try widening them.' : 'No deals right now.'),
        });
        page.reload(refresh);
      } else {
        page = new GridPage(this, {
          load: (start, count, r) => epicQuery('browse', { start, count, sort: this.browse.sort, price: this.browse.price, tag: this.browse.tag, priceCap: this.browse.priceCap }, r),
          filter: (anchor) => this.storeFilters(anchor, 'browse'),
          empty: () => (this.browse.tag || this.browse.priceCap || this.browse.price !== 'all' ? 'No games match these filters. Try widening them.' : 'Nothing here right now.'),
        });
        page.reload(refresh);
      }
      this.pages[key] = page;
      return page;
    }
    if (key === 'latest') {
      page = new StrandsPage(this, { featured: true });
      const feat = page.add(new Strand({ title: t('Featured'), kind: 'wide', cls: 'featured' }));
      page.queue(feat, (r) => featuredItems(r).then((items) => ({ items })), refresh);
      const genre = (id, fallback) => [fallback, { sort: SORT.topSellers, filters: { released_only: true, type_filters: games, tagids_must_match: [{ tagids: [id] }] } }, id];
      const rows = [
        ['Top Sellers', { sort: SORT.topSellers, filters: { released_only: true, type_filters: games } }],
        ['Trending', { sort: SORT.trending, filters: { released_only: true, type_filters: games } }],
        ['Special Offers', { sort: SORT.topSellers, filters: { released_only: true, type_filters: games, price_filters: { min_discount_percent: 1 } } }],
        ['Big Discounts', { sort: SORT.topSellers, filters: { released_only: true, type_filters: games, price_filters: { min_discount_percent: 50 } } }],
        ['Most Played', { sort: SORT.mostPlayed, filters: { released_only: true, type_filters: games } }],
        ['New Releases', { sort: SORT.newest, filters: { released_only: true, type_filters: games } }],
        ['Free to Play', { sort: SORT.topSellers, filters: { released_only: true, type_filters: games, price_filters: { only_free_items: true } } }],
        genre(19, 'Action'),
        genre(21, 'Adventure'),
        genre(122, 'RPG'),
        genre(492, 'Indie'),
        genre(1695, 'Open World'),
        genre(699, 'Racing'),
        genre(1667, 'Horror'),
        genre(9, 'Strategy'),
        ['Coming Soon', { sort: SORT.topSellers, filters: { coming_soon_only: true, type_filters: games } }],
      ];
      for (const [title, q, genreId] of rows) {
        const s = page.add(new Strand({ title: t(title) }));
        if (genreId) genreName(genreId, title).then((n) => (s.title = n));
        page.queue(s, (r) => query({ start: 0, count: 24, ...q }, r), refresh);
      }
    } else if (key === 'collections') {
      page = new StrandsPage(this);
      for (const [id, fallback] of GENRES) {
        const s = page.add(new Strand({ title: t(fallback) }));
        genreName(id, fallback).then((n) => (s.title = n));
        page.queue(s, (r) => query({ start: 0, count: 24, sort: SORT.topSellers, filters: { released_only: true, type_filters: games, tagids_must_match: [{ tagids: [id] }] } }, r), refresh);
      }
    } else if (key === 'deals') {
      page = new GridPage(this, {
        load: (start, count, r) => query({ start, count, sort: SORT[this.deals.sort] || SORT.topSellers, filters: steamStoreFilters(this.deals, { deals: true }) }, r),
        filter: (anchor) => this.storeFilters(anchor, 'deals'),
        empty: () => (this.deals.tag || this.deals.minDiscount > 1 || this.deals.review || this.deals.controller ? 'No deals match these filters. Try widening them.' : 'No deals right now.'),
      });
      page.reload(refresh);
    } else {
      page = new GridPage(this, {
        load: (start, count, r) => query({ start, count, sort: SORT[this.browse.sort] || SORT.topSellers, filters: steamStoreFilters(this.browse) }, r),
        filter: (anchor) => this.storeFilters(anchor, 'browse'),
        empty: () => (this.browse.tag || this.browse.price !== 'all' || this.browse.minDiscount || this.browse.review || this.browse.controller || this.browse.release !== 'released' ? 'No games match these filters. Try widening them.' : 'Nothing here right now.'),
      });
      page.reload(refresh);
    }
    this.pages[key] = page;
    return page;
  }

  get page() {
    return this.pages[this.tab] || null;
  }

  setTab(key, sound = 'tab') {
    if (key === this.tab && this.page) return;
    if (this.page) this.page.blur();
    this.tab = key;
    if (sound) sfx[sound]();
    this.tabEls.forEach((el, i) => el.classList.toggle('active', TABS[i].key === key));
    const page = this.makePage(key);
    this.body.replaceChildren(page.el);
    page.el.classList.remove('st-enter');
    void page.el.offsetWidth;
    page.el.classList.add('st-enter');
    page.focus();
    this.applyZone();
  }

  setZone(zone, silent = false) {
    if (zone === this.zone) return true;
    this.zone = zone;
    if (!silent) sfx.move();
    this.applyZone();
    return true;
  }

  applyZone() {
    this.tabNav.blur();
    if (this.zone === 'tabs') {
      this.tabNav.refocus();
      if (this.page) this.page.blur();
    } else if (this.page) this.page.focus();
  }

  /** The focused game: its art behind the store (a moment after the move, as Home). */
  focused(item, { promo = false } = {}) {
    clearTimeout(this.heroTimer);
    if (!this.active) return;
    const url = heroOf(item);
    if (!url) return;
    this.heroTimer = setTimeout(() => this.active && heroBg.set(url, { still: !promo }), promo ? 120 : 260);
  }

  repaintPrices() {
    for (const el of this.el.querySelectorAll('.st-tile')) {
      if (el._item) {
        const p = el.querySelector('.st-price');
        if (p) p.innerHTML = priceHtml(el._item);
      }
    }
  }

  openItem(item) {
    if (!item) return;
    sfx.select();
    this.router.open(this.provider === 'epic' ? 'epicstoreapp' : 'storeapp', { appid: item.appid, item });
  }

  /** The Options button anywhere in the store: the focused game's options
   * when there is one, and always Refresh Store — even with no error and
   * nothing focused (on the tabs, on an error box). */
  storeOptions(item, anchor) {
    sfx.select();
    if (item) {
      storeItemOptions(item, anchor, () => this.refreshStore(), () => {
        if (this.pages.wishlist) this.pages.wishlist.reload();
      });
      return;
    }
    optionsMenu({
      title: t(this.provider === 'epic' ? 'Epic Games Store' : 'Steam Store'),
      anchor,
      wide: true,
      items: [{ label: 'Refresh Store', icon: 'refresh', run: () => this.refreshStore() }],
    });
  }

  /** Reload this store for real: drop every tab (the others rebuild fresh
   * when opened, the backend cache having been cleared by the refresh
   * flag) and load the current tab again from the store, not the cache. */
  refreshStore() {
    featuredCache = null;
    tagNames = null;
    this.pages = {};
    this.zone = 'page';
    const page = this.makePage(this.tab, true);
    this.body.replaceChildren(page.el);
    page.el.classList.remove('st-enter');
    void page.el.offsetWidth;
    page.el.classList.add('st-enter');
    this.tabNav.blur();
    page.focus();
  }

  /**
   * The sort/filter panel for Deals and Browse, both stores. Only
   * filters the store's own API really takes are shown: Steam has genre,
   * minimum discount, review tier, full-controller and release state
   * (no price cap in its query API); Epic has genre, a price cap and a
   * lowest-price sort (no discount-percent or review filter). Filters
   * combine; Reset clears them all (the sort stays, as before).
   */
  async storeFilters(anchor, which) {
    sfx.select();
    const page = this.pages[which];
    const f = which === 'deals' ? this.deals : this.browse;
    const epic = this.provider === 'epic';
    const sorts = epic ? (which === 'deals' ? EPIC_DEALS_SORTS : EPIC_BROWSE_SORTS) : BROWSE_SORTS;
    const genreList = epic ? EPIC_GENRES : GENRES;
    const tags = await Promise.all(genreList.map(async ([id, fb]) => ({ value: id, label: epic ? t(fb) : await genreName(id, fb) })));
    const genres = [{ value: null, label: t('All Genres') }, ...tags];
    const pick = (options, current, apply) => async (el) => {
      const c = await optionsMenu({
        anchor: el,
        index: Math.max(0, options.findIndex((o) => o.value === current())),
        items: options.map((o) => ({ ...o, checked: o.value === current() })),
      });
      if (c && c.value !== current()) {
        apply(c.value);
        page.reload();
      }
    };
    const valueOf = (options, current, blank) => () => {
      const found = options.find((o) => o.value === current());
      return !found || found.value === blank ? '' : found.label;
    };
    const filtered = () =>
      !!f.tag ||
      (which === 'deals' ? f.minDiscount > 1 : f.price !== 'all' || f.minDiscount > 0 || f.release !== 'released') ||
      !!f.review ||
      !!f.controller ||
      !!f.priceCap;
    await filterPanel({
      anchor,
      rows: () => [
        {
          type: 'value',
          label: 'Sort by',
          value: () => (sorts.find((x) => x.value === f.sort) || sorts[0]).label,
          run: pick(sorts, () => f.sort, (v) => (f.sort = v)),
        },
        { type: 'divider' },
        { type: 'header', label: 'Filters' },
        {
          type: 'value',
          label: 'Genre',
          value: valueOf(genres, () => f.tag, null),
          run: pick(genres, () => f.tag, (v) => (f.tag = v)),
        },
        ...(which === 'browse'
          ? [{
              type: 'value',
              label: 'Price',
              value: valueOf(BROWSE_PRICES, () => f.price, 'all'),
              run: pick(BROWSE_PRICES, () => f.price, (v) => (f.price = v)),
            }]
          : []),
        ...(!epic
          ? [{
              type: 'value',
              label: 'Minimum Discount',
              value: valueOf(MIN_DISCOUNTS, () => f.minDiscount, which === 'deals' ? 1 : 0),
              run: pick(which === 'deals' ? MIN_DISCOUNTS.map((o) => (o.value === 0 ? { value: 1, label: 'Any Discount' } : o)) : MIN_DISCOUNTS, () => f.minDiscount, (v) => (f.minDiscount = v)),
            },
            {
              type: 'value',
              label: 'Reviews',
              value: valueOf(REVIEW_MINIMUMS, () => f.review, 0),
              run: pick(REVIEW_MINIMUMS, () => f.review, (v) => (f.review = v)),
            },
            {
              type: 'value',
              label: 'Controller',
              value: () => (f.controller ? t('Full Controller Support Only') : ''),
              run: pick(
                [
                  { value: false, label: 'Any' },
                  { value: true, label: 'Full Controller Support Only' },
                ],
                () => f.controller,
                (v) => (f.controller = v)
              ),
            }]
          : [{
              type: 'value',
              label: 'Maximum Price',
              value: valueOf(EPIC_PRICE_CAPS, () => f.priceCap, null),
              run: pick(EPIC_PRICE_CAPS, () => f.priceCap, (v) => (f.priceCap = v)),
            }]),
        ...(!epic && which === 'browse'
          ? [{
              type: 'value',
              label: 'Release',
              value: valueOf(RELEASE_STATES, () => f.release, 'released'),
              run: pick(RELEASE_STATES, () => f.release, (v) => (f.release = v)),
            }]
          : []),
        {
          type: 'button',
          label: 'Reset Filters',
          disabled: () => !filtered(),
          run: () => {
            f.tag = null;
            f.minDiscount = which === 'deals' ? 1 : 0;
            f.review = 0;
            f.controller = false;
            f.priceCap = null;
            if (which === 'browse') {
              f.price = 'all';
              f.release = 'released';
            }
            page.reload();
          },
        },
      ],
    });
    if (page.filterBtn) page.filterBtn.classList.toggle('filtered', filtered());
  }

  openSearch() {
    sfx.select();
    openStoreSearch(this.router, this.provider);
  }

  handle(action) {
    if (action === 'l1' || action === 'r1') {
      const i = TABS.findIndex((x) => x.key === this.tab) + (action === 'l1' ? -1 : 1);
      if (i < 0 || i >= TABS.length) {
        sfx.bump();
        return true;
      }
      this.tabNav.set(i, { silent: true });
      this.setTab(TABS[i].key);
      return true;
    }
    if (action === 'y') {
      this.openSearch();
      return true;
    }
    if (this.zone === 'tabs') {
      if (action === 'left' || action === 'right') {
        if (this.tabNav.move(action === 'left' ? -1 : 1)) {
          sfx.move();
          const tab = TABS[this.tabNav.index];
          if (tab) this.setTab(tab.key, null);
          this.applyZone();
        } else sfx.bump();
      } else if (action === 'confirm') {
        if (this.tabNav.index >= TABS.length) this.openSearch();
        else this.setTab(TABS[this.tabNav.index].key);
      } else if (action === 'down') {
        if (this.page && this.page.ready) {
          if (this.tabNav.index >= TABS.length) this.tabNav.set(TABS.findIndex((x) => x.key === this.tab), { silent: true });
          this.setZone('page');
        } else sfx.bump();
      } else if (action === 'up') sfx.bump();
      else if (action === 'options') this.storeOptions(null, this.tabNav.current);
      else return false;
      return true;
    }
    if (!this.page) return false;
    const r = this.page.handle(action);
    if (r === 'up') {
      this.tabNav.set(TABS.findIndex((x) => x.key === this.tab), { silent: true });
      this.setZone('tabs');
      return true;
    }
    return r;
  }

  show(params = {}, dir) {
    this.active = true;
    startCountdowns(this);
    if (dir !== 'back') {
      if (params.tab && TABS.some((x) => x.key === params.tab)) this.tab = params.tab;
      this.zone = 'page';
    }
    this.tabNav.set(TABS.findIndex((x) => x.key === this.tab), { silent: true });
    const first = !this.page;
    this.setTab(this.tab, null);
    if (!first && this.page) this.page.focus();
    this.repaintPrices();
    // Wishlist prices, checked when a store opens (throttled inside,
    // never while a game runs); the wishlist tab repaints with them.
    checkWishlistPrices({ force: true }).then(() => {
      if (this.active && this.pages.wishlist) this.pages.wishlist.reload();
    });
  }

  hide() {
    this.active = false;
    stopCountdowns(this);
    clearTimeout(this.heroTimer);
    heroBg.deep(false);
    // Keep the active tab for Back navigation; drop hidden tabs' image trees.
    for (const k of Object.keys(this.pages)) if (k !== this.tab) delete this.pages[k];
  }
}

/** Options on a store tile: its page, the store's page, a download for owned
 * games, and (from the store screen) Refresh Store. Search passes no
 * onRefresh, so its menu stays as it was. */
export function storeItemOptions(item, anchor, onRefresh = null, onWishlist = null) {
  const g = ownedGame(item);
  const epic = item.store === 'epic';
  return optionsMenu({
    title: item.name,
    anchor,
    wide: true,
    items: [
      g && isInstalled(g) ? { label: 'Play', icon: 'play', run: () => launchGame(g, { from: anchor }) } : null,
      g && !isInstalled(g) ? (resumable(downloadFor(g)) ? { label: 'Resume Download', icon: 'download', run: () => startUpdate(g) } : { label: 'Download', icon: 'download', run: () => startInstall(g) }) : null,
      !epic && !g && item.price && item.price.free ? { label: 'Download', icon: 'download', run: () => installFree(item) } : null,
      // The wishlist is for games not owned yet; an owned game already
      // says In Your Library and gets no duplicate-looking entry. It is
      // not the library Favorite, and the label says so.
      !g
        ? {
            label: isWishlisted(item) ? 'Remove from Wishlist' : 'Add to Wishlist',
            icon: 'heart',
            run: () => {
              toggleWishlist(item);
              if (onWishlist) onWishlist();
            },
          }
        : null,
      epic
        ? { label: 'View in Epic Games', icon: 'external', run: () => api.openExternal(`com.epicgames.launcher://store/p/${encodeURIComponent(item.appid)}`) }
        : { label: 'View in Steam', icon: 'steam', run: () => api.openExternal(`steam://store/${item.appid}`) },
      onRefresh ? { label: 'Refresh Store', icon: 'refresh', run: () => onRefresh() } : null,
    ].filter(Boolean),
  });
}

/** A free game the account doesn't have yet: Steam's install dialog adds it. */
function installFree(item) {
  api.openExternal(`steam://install/${item.appid}`);
  pushNotification({ title: 'Confirm the install in Steam', body: item.name, icon: 'download', kind: 'downloads', silent: true });
}

/* ------------------------------------------------------------------ */
/* A game's page                                                       */
/* ------------------------------------------------------------------ */

/** Epic descriptions can carry raw markup ("<!-textBlock-->", tags,
 * markdown): never show it (his TV photo). The backend cleans too;
 * this is the renderer's own guard for any store text. */
export const cleanDesc = (s) =>
  String(s || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!-[^>]*>/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const textHtml = (s) =>
  String(s || '')
    .split('\n')
    .map((line) => (line.startsWith('# ') ? `<h3>${escapeHtml(line.slice(2))}</h3>` : line ? `<p>${escapeHtml(line)}</p>` : ''))
    .join('');

export class StoreAppView {
  constructor(router, provider = 'steam') {
    this.router = router;
    this.provider = provider;
    this.name = provider === 'epic' ? 'epicstoreapp' : 'storeapp';
    this.usesHero = true;
    this.rows = [];
    this.r = 0;
    this.scroller = h('div', { class: 'sa-scroller' });
    this.hints = h('div', { class: 'st-hints' });
    renderHints(this.hints, [
      ['options', 'Options'],
      ['back', 'Back'],
    ]);
    this.el = h('section', { class: 'view storeapp-view' }, this.scroller, this.hints);
    this.el.addEventListener(
      'wheel',
      (e) => {
        const now = performance.now();
        if (now - (this.lastWheel || 0) < 110) return;
        this.lastWheel = now;
        this.handle(e.deltaY > 0 ? 'down' : 'up');
      },
      { passive: true }
    );
    on('games', () => this.active && this.item && this.renderTop());
    on('downloads', () => this.active && this.item && this.renderTop());
  }

  /** Paint at once from the tile's item, then fill in the page's details.
   * `refresh` (Try Again / Refresh Store in Options) drops the backend
   * cache first, so the details really come from the store again. */
  async load(appid, item, refresh = false) {
    this.appid = String(appid);
    this.item = item || null;
    this.details = null;
    this.error = null;
    this.r = 0;
    this.players = null;
    this.render();
    const my = (this.gen = (this.gen || 0) + 1);
    // Players right now (Steam only; Epic publishes no count): one small
    // ask when the page opens, never polled. Failure just omits the row.
    if (this.provider !== 'epic') {
      playersNow(this.appid).then((n) => {
        if (my !== this.gen || !this.active || n == null) return;
        this.players = n;
        if (this.details) this.render(true);
      }).catch(() => {});
    }
    try {
      const epicId = (item && item.epicId) || '';
      let first = true;
      const d = await withRetry(() => {
        const r = refresh && first;
        first = false;
        return this.provider === 'epic'
          ? api.epicStoreApp((item && item.epicNamespace) || '', r && epicId ? `${epicId}!refresh` : epicId)
          : api.storeApp(this.appid, langArg(r));
      });
      if (my !== this.gen || !this.active) return;
      this.details = d;
      this.tagNames = '';
      if (d.item) this.item = d.item;
      if (!this.item) this.item = { appid: this.appid, name: d.name || '', art: {}, price: null };
      this.render();
      const tagIds = (d.tagIds || (this.item && this.item.tags) || []).slice(0, 10);
      if (this.provider !== 'epic' && tagIds.length) {
        const names = await Promise.all(tagIds.map((id) => genreName(id, '').catch(() => '')));
        if (my !== this.gen || !this.active) return;
        this.tagNames = names.filter(Boolean).join(', ');
        if (this.tagNames) this.render(true);
      }
      if (this.provider !== 'epic' && Array.isArray(d.dlc) && d.dlc.length) {
        const r = await api.storeItems(d.dlc.slice(0, 24).map(String), lang()).catch(() => null);
        if (my !== this.gen || !this.active || !r || !r.items || !r.items.length) return;
        this.dlc = r.items;
        this.render(true);
      }
    } catch (e) {
      if (my !== this.gen || !this.active) return;
      logStoreError(this.provider, e);
      this.error = true;
      this.render();
    }
  }

  /** Try Again / Refresh Store on a game's page. */
  reloadDetails() {
    sfx.select();
    this.dlc = null;
    this.load(this.appid, this.item, true);
  }

  /** The CTA as the PS5's: Play / Download for what the library has, else Steam's. */
  primary() {
    const it = this.item;
    const g = ownedGame(it || this.appid);
    if (g && isInstalled(g)) return { label: 'Play', icon: 'play', run: (el) => launchGame(g, { from: el }) };
    if (g) return resumable(downloadFor(g)) ? { label: 'Resume Download', icon: 'download', run: () => startUpdate(g) } : { label: 'Download', icon: 'download', run: () => startInstall(g) };
    const free = (it && (it.freeNow || (it.price && it.price.free))) || (this.details && (this.details.free || this.details.freeNow));
    if (this.provider === 'epic') {
      // Claiming/buying happens in the Epic Games Launcher. Next week's
      // free (mystery) game can't be claimed or bought yet: just view it.
      const soonFree = !free && ((it && (it.upcomingFree || it.mystery)) || (this.details && (this.details.upcomingFree || this.details.mystery)));
      return { label: free ? 'Get in Epic Games' : soonFree ? 'View in Epic Games' : 'Buy in Epic Games', icon: 'external', withIcon: true, run: () => this.toStore() };
    }
    if (free) return { label: 'Download', icon: 'download', run: () => installFree(it || { appid: this.appid, name: '' }) };
    const soon = (it && it.comingSoon) || (this.details && this.details.comingSoon);
    return { label: soon ? 'View in Steam' : 'Buy in Steam', icon: 'steam', withIcon: true, run: () => this.toStore() };
  }

  toStore() {
    sfx.select();
    if (this.provider === 'epic') api.openExternal(`com.epicgames.launcher://store/p/${encodeURIComponent(this.appid)}`);
    else api.openExternal(`steam://store/${this.appid}`);
  }

  watchVideo() {
    const it = this.item || {};
    openGameVideo(
      { id: `store:${this.provider}:${this.appid}`, name: it.name || (this.details && this.details.name) || '', steamAppId: this.provider === 'epic' ? null : this.appid, source: this.provider },
      { appid: this.provider === 'epic' ? null : this.appid, movies: this.details && this.details.movies }
    );
  }

  /** The item with the details' free-game fields over it: Epic's page result
   * carries freeUntil / freeFrom / upcomingFree / mystery beside the item as
   * well as on it, and the fresher answer wins. */
  freeItem() {
    const it = this.item || { name: '', art: {} };
    const d = this.details || {};
    if (!d.freeUntil && !d.freeFrom && !d.freeNow && !d.upcomingFree && !d.mystery) return it;
    return {
      ...it,
      freeNow: it.freeNow || d.freeNow,
      freeUntil: d.freeUntil || it.freeUntil,
      freeFrom: d.freeFrom || it.freeFrom,
      upcomingFree: it.upcomingFree || d.upcomingFree,
      mystery: it.mystery || d.mystery,
    };
  }

  /** What the top shows, as a key: button, price (without the ticking timer,
   * whose seconds change on their own), free window, video, about, error. */
  topKeyOf(it) {
    const d = this.details || {};
    const showVideo = trailersEnabled() && (this.provider === 'epic' || !this.details || playableMovies(d.movies).length > 0);
    return `${this.primary().label}|${priceHtml(it, { timer: false })}|${it.freeUntil || ''}|${it.freeFrom || ''}|${showVideo}|${d.about ? 1 : 0}|${this.error ? 1 : 0}|${isWishlisted(it) ? 1 : 0}`;
  }

  renderTop() {
    if (!this.topEl) return;
    // Only when its button or price changes (the library, a download), not on every progress tick.
    if (this.topKeyOf(this.freeItem()) === this.topKey) return;
    const fresh = this.buildTop();
    this.topEl.replaceWith(fresh);
    this.topEl = fresh;
    const row = this.rows[0];
    if (row) {
      row.els = [...fresh.querySelectorAll('.sa-actions .hub-btn')];
      row.nav = new FocusList(row.els, { index: Math.min(row.nav.index, row.els.length - 1) });
      if (this.r !== 0) row.nav.blur();
    }
  }

  buildTop() {
    const it = this.item || { name: '', art: {} };
    const d = this.details || {};
    const name = h('div', { class: 'sa-title', text: it.name || d.name || '' });
    let head = name;
    if (it.art && (it.art.logo || it.art.logo2x)) head = logoImg(it, 'sa-logo', name);
    const developer = it.developer || (d.developers || []).join(', ');
    const publisher = it.publisher || (d.publishers || []).join(', ');
    const who = [developer, publisher && publisher !== developer ? publisher : ''].filter(Boolean).join(' · ');
    const review = it.review || d.review;
    const rev = review && review.label
      ? `${escapeHtml(review.label)}${review.percent != null ? ` · ${review.percent}%` : ''}${review.count ? ` · ${escapeHtml(t('{n} reviews', { n: Number(review.count).toLocaleString(language() === 'pt' ? 'pt-BR' : language()) }))}` : ''}`
      : '';
    const rating = it.rating || d.rating;
    const p = this.primary();
    const movies = playableMovies(d.movies);
    const showVideo = trailersEnabled() && (this.provider === 'epic' || !this.details || movies.length > 0);
    const freeIt = this.freeItem();
    const count = freeCountdownHtml(freeIt);
    this.topKey = this.topKeyOf(freeIt);
    const actions = [
      p,
      // Wishlist, for a game not owned yet (owned already reads In Your
      // Library above the buttons). Local list; the store warns on sale.
      !ownedGame(freeIt) && freeIt.appid
        ? {
            label: isWishlisted(freeIt) ? 'Remove from Wishlist' : 'Add to Wishlist',
            icon: 'heart',
            withIcon: true,
            run: () => {
              toggleWishlist({ ...freeIt, store: this.provider === 'epic' ? 'epic' : freeIt.store });
              this.renderTop();
            },
          }
        : null,
      this.error ? { label: 'Try Again', icon: 'refresh', withIcon: true, run: () => this.reloadDetails() } : null,
      showVideo ? { label: 'Watch Video', icon: 'play', withIcon: true, run: () => this.watchVideo() } : null,
      { label: 'Options', icon: 'more', round: true, run: (el) => this.options(el) },
    ].filter(Boolean);
    const btns = actions.map((a, i) =>
      h('button', {
        class: `hub-btn${i === 0 ? ' primary' : ''}${a.round ? ' round' : ''} fx`,
        html: a.round ? icon(a.icon) : `${i === 0 && !a.withIcon ? '' : icon(a.icon)}<span>${escapeHtml(t(a.label))}</span>`,
        title: t(a.label),
        onclick: (e) => {
          this.focusRow(0, i, true);
          a.run(e.currentTarget);
        },
        onmouseenter: () => mouseActive() && this.focusRow(0, i, true),
      })
    );
    btns.forEach((b, i) => (b._run = actions[i].run));
    return h(
      'div',
      { class: 'sa-top' },
      h('div', { class: 'sa-head' }, head),
      who ? h('div', { class: 'sa-who', text: who }) : null,
      h(
        'div',
        { class: 'sa-facts' },
        rev ? h('span', { class: 'sa-review', html: `${icon('star')}${rev}` }) : null,
        rating && rating.image ? h('img', { class: 'sa-rating', src: rating.image, alt: rating.rating || '', decoding: 'async' }) : null,
        d.requiredAge && Number(d.requiredAge) > 0 ? h('span', { class: 'sa-age', text: `${d.requiredAge}+` }) : null,
        it.comingSoon || d.comingSoon || d.released ? h('span', { class: 'sa-date', text: it.comingSoon || d.comingSoon ? releaseLabel(it) : d.released }) : null,
        d.genres ? h('span', { class: 'sa-genres', text: d.genres }) : null
      ),
      h('div', { class: 'sa-price', html: [priceHtml(freeIt, { owned: false }), ownedGame(freeIt) ? priceHtml(freeIt) : ''].filter(Boolean).join(' ') }),
      count ? h('div', { class: 'sa-count', html: count }) : null,
      h('div', { class: 'sa-actions' }, ...btns),
      (() => {
        // Short + long description, cleaned, never the same text twice:
        // when the long one starts with the short one, show it once.
        const short = cleanDesc(d.short || it.short);
        const about = cleanDesc(d.about);
        const norm = (x) => x.toLowerCase().replace(/\s+/g, ' ').trim();
        const dup = short && about && norm(about).startsWith(norm(short).slice(0, 80));
        return [
          short && !dup ? h('div', { class: 'sa-short', text: short }) : null,
          about ? h('div', { class: 'sa-about-preview', text: about.replace(/^#\s*/gm, '').split(/\n{2,}/).filter(Boolean).slice(0, 2).join(' ') }) : null,
        ];
      })(),
      this.error ? h('div', { class: 'sa-error', text: storeErrorText(this.provider) }) : null
    );
  }

  render(keep = false) {
    const it = this.item;
    const d = this.details;
    const keepR = keep ? this.r : 0;
    const keepI = keep && this.rows[this.r] ? this.rows[this.r].nav.index : 0;
    this.rows = [];
    this.topEl = this.buildTop();
    const parts = [this.topEl];
    this.rows.push({ el: this.topEl, els: [...this.topEl.querySelectorAll('.sa-actions .hub-btn')], kind: 'actions' });

    const section = (title, kind, els, onPick, cls = '') => {
      const track = h('div', { class: 'st-track' }, ...els);
      const el = h('section', { class: `sa-section ${cls}` }, h('h2', { class: 'st-label', text: t(title) }), h('div', { class: 'st-clip' }, track));
      const row = { el, els, kind, track, start: 0, onPick };
      els.forEach((e, i) => {
        e.addEventListener('click', () => {
          this.focusRow(this.rows.indexOf(row), i, true);
          onPick(i, e);
        });
        e.addEventListener('mouseenter', () => mouseActive() && this.focusRow(this.rows.indexOf(row), i, true));
      });
      this.rows.push(row);
      parts.push(el);
    };

    const shotsRaw = ((it && it.screenshots && it.screenshots.length ? it.screenshots : d && d.screenshots) || []);
    const shots = shotsRaw.filter((s, i) => s && (s.thumb || s.full) && shotsRaw.findIndex((x) => (x.thumb || x.full) === (s.thumb || s.full)) === i);
    const movies = playableMovies(d && d.movies);
    if (shots.length || movies.length) {
      const tiles = [];
      if (movies.length && trailersEnabled()) {
        tiles.push(h('button', { class: 'sa-shot sa-trailer fx', tabindex: -1 },
          movies[0].thumbnail ? remoteImg(movies[0].thumbnail, shots[0] && shots[0].full) : null,
          h('span', { class: 'sa-play', html: icon('play') }),
          h('span', { class: 'sa-trailer-label', text: t('Watch Video') })));
      }
      tiles.push(...shots.map((s) => {
        const img = remoteImg(s.thumb, s.full);
        const btn = h('button', { class: 'sa-shot fx', tabindex: -1 }, img);
        // A broken/black screenshot tile hides itself instead of
        // sitting in the row as a black box (his TV photo).
        img.addEventListener('error', () => { btn.style.display = 'none'; });
        return btn;
      }));
      section(
        'Screenshots',
        'media',
        tiles,
        (i) => {
          sfx.select();
          if (movies.length && trailersEnabled() && i === 0) this.watchVideo();
          else screenshotViewer(shots, i - (movies.length && trailersEnabled() ? 1 : 0));
        }
      );
    }
    const editions = (it && it.editions) || [];
    if (editions.length > 1 || (editions.length === 1 && d && d.editions && d.editions.length > 1)) {
      section(
        'Editions',
        'editions',
        editions.map((e) =>
          h(
            'button',
            { class: 'sa-edition fx', tabindex: -1 },
            h('div', { class: 'se-art' }, remoteImg(it.art.header, null)),
            h('div', { class: 'se-name', text: e.name || '' }),
            h('div', { class: 'se-price', html: `${e.discount ? `<span class="sp-disc">-${e.discount}%</span>` : ''}${e.original ? `<s class="sp-orig">${escapeHtml(e.original)}</s>` : ''}<span class="sp-final">${escapeHtml(e.final || '')}</span>` }),
            h('div', { class: 'se-cta', html: `${icon(this.provider === 'epic' ? 'external' : 'steam')}<span>${escapeHtml(t(this.provider === 'epic' ? 'Buy in Epic Games' : 'Buy in Steam'))}</span>` })
          )
        ),
        () => this.toStore(),
        'editions'
      );
    }
    if (this.dlc && this.dlc.length) {
      section(
        'Add-Ons',
        'dlc',
        this.dlc.map((x) => storeTile(x, 'tall')),
        (i) => {
          sfx.select();
          this.router.open('storeapp', { appid: this.dlc[i].appid, item: this.dlc[i], same: true });
        }
      );
    }
    if (d) {
      const cards = [];
      const card = (title, lines, open) => {
        const el = h('button', { class: 'sa-card fx', tabindex: -1 }, h('div', { class: 'sc-title', text: t(title) }), h('div', { class: 'sc-body', html: lines }));
        el._open = open;
        cards.push(el);
      };
      if (d.about) card('About This Game', textHtml(cleanDesc(d.about).split('\n').slice(0, 14).join('\n')), () => infoDialog({ title: 'About This Game', html: `<div class="sa-about">${textHtml(cleanDesc(d.about))}</div>` }));
      const review = (it && it.review) || d.review;
      const ptbr = ptBrSupport(d.languages);
      const facts = [
        ['Players Now', this.provider !== 'epic' && this.players != null ? t('{n} playing now', { n: fmtPlayers(this.players) }) : ''],
        ['Release Date', d.released],
        ['Developer', (d.developers || []).join(', ') || (it && it.developer)],
        ['Publisher', (d.publishers || []).join(', ') || (it && it.publisher)],
        ['Genre', d.genres],
        ['Tags', this.tagNames],
        ['Reviews', review && review.label ? `${review.label}${review.percent != null ? ` · ${review.percent}%` : ''}${review.count ? ` · ${Number(review.count).toLocaleString(language() === 'pt' ? 'pt-BR' : language())}` : ''}` : ''],
        ['Age Rating', d.requiredAge && Number(d.requiredAge) > 0 ? `${d.requiredAge}+` : (d.rating && d.rating.rating) || (it && it.rating && it.rating.rating)],
        ['Metacritic', d.metacritic],
        ['Achievements', d.achievements],
        ['Controller Support', d.controller === 'full' ? t('controller|Full') : d.controller === 'partial' ? t('controller|Partial') : ''],
        ['Portuguese (Brazil)', ptbr === 'dubbed' ? t('Yes, with dubbing') : ptbr === 'text' ? t('Yes, no dubbing') : ptbr === 'absent' ? t('Not available') : ''],
        ['Free Until', it && it.freeNow && it.freeUntil ? new Date(it.freeUntil).toLocaleString(language() === 'pt' ? 'pt-BR' : language(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''],
      ].filter(([, v]) => v !== undefined && v !== null && v !== '');
      const factsHtml = facts.map(([k, v]) => `<div class="sa-fact"><span>${escapeHtml(t(k))}</span><b>${escapeHtml(String(v))}</b></div>`).join('');
      if (facts.length) card('Game Info', factsHtml, () => infoDialog({ title: 'Game Info', html: `${factsHtml}${d.features ? `<div class="sa-fact wide"><span>${escapeHtml(t('Features'))}</span><b>${escapeHtml(d.features)}</b></div>` : ''}${d.legal ? `<p class="sa-legal">${escapeHtml(d.legal)}</p>` : ''}` }));
      if (d.minimum || d.recommended) {
        const req = textHtml([d.minimum, d.recommended].filter(Boolean).join('\n\n'));
        card('System Requirements', textHtml((d.minimum || d.recommended).split('\n').slice(0, 9).join('\n')), () => infoDialog({ title: 'System Requirements', html: `<div class="sa-about">${req}</div>` }));
      }
      if (d.languages) card('Languages', textHtml(d.languages), () => infoDialog({ title: 'Languages', html: `<div class="sa-about">${textHtml(d.languages)}</div>` }));
      if (cards.length) {
        section('Details', 'cards', cards, (i, el) => {
          sfx.select();
          el._open();
        }, 'details');
      }
    } else if (!this.error) parts.push(h('div', { class: 'sa-loading', html: `<i></i><span>${escapeHtml(t('Loading details…'))}</span>` }));

    this.scroller.replaceChildren(...parts);
    for (const row of this.rows) row.nav = new FocusList(row.els, { index: 0 });
    this.rows.forEach((row) => row.nav.blur());
    this.focusRow(Math.min(keepR, this.rows.length - 1), keepI, true);
    if (this.active && it) {
      const shot = shots[0] && shots[0].full;
      const url = it.art && it.art.hasHero === false && shot ? shot : heroOf(it) || shot;
      if (url) heroBg.set(url, { still: true });
    }
  }

  focusRow(r, i = null, silent = false) {
    if (!this.rows.length) return;
    r = Math.max(0, Math.min(r, this.rows.length - 1));
    const changed = r !== this.r;
    this.rows.forEach((row) => row.nav && row.nav.blur());
    this.r = r;
    const row = this.rows[r];
    if (i !== null) row.nav.set(Math.max(0, Math.min(i, row.els.length - 1)), { silent: true });
    row.nav.refocus();
    if (changed && !silent) sfx.move();
    // Along the row: it moves once the focus reaches the edge.
    if (row.track && row.nav.current) {
      const els = row.els;
      const pitch = els.length > 1 ? els[1].offsetLeft - els[0].offsetLeft : els[0].offsetWidth;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
      const fit = Math.max(1, Math.floor((row.el.clientWidth - 2 * 17.2 * rem + 3.2 * rem) / Math.max(1, pitch)));
      const k = row.nav.index;
      if (k < row.start) row.start = k;
      else if (k >= row.start + fit) row.start = k - fit + 1;
      row.track.style.transform = `translateX(${-row.start * pitch}px)`;
    }
    // Down the page: the first part fills the screen; the others come up under the top.
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
    const y = r === 0 ? 0 : Math.max(0, row.el.offsetTop - 14 * rem);
    this.scroller.style.transform = y ? `translateY(${-y}px)` : '';
    this.el.classList.toggle('st-deep', r > 0);
    heroBg.deep(r > 0);
  }

  options(anchor) {
    sfx.select();
    const it = this.item;
    const g = ownedGame(it || this.appid);
    optionsMenu({
      title: (it && it.name) || '',
      anchor,
      wide: true,
      items: [
        this.provider === 'epic'
          ? { label: 'View in Epic Games', icon: 'external', run: () => this.toStore() }
          : { label: 'View in Steam', icon: 'steam', run: () => api.openExternal(`steam://store/${this.appid}`) },
        g ? { label: 'Game Hub', icon: 'library', run: () => this.router.open('hub', { id: g.id }) } : null,
        { label: 'Refresh Store', icon: 'refresh', run: () => this.reloadDetails() },
      ].filter(Boolean),
    });
  }

  handle(action) {
    const row = this.rows[this.r];
    if (!row) return false;
    if (action === 'left' || action === 'right') {
      if (row.nav.move(action === 'left' ? -1 : 1)) {
        sfx.move();
        this.focusRow(this.r, null, true);
      } else {
        sfx.bump();
        rumble(0.3, 40, { ui: true });
        if (row.nav.current) bump(row.nav.current, action);
      }
      return true;
    }
    if (action === 'up' || action === 'down') {
      const n = this.r + (action === 'up' ? -1 : 1);
      if (n < 0 || n >= this.rows.length) {
        sfx.bump();
        return true;
      }
      this.focusRow(n, row.kind === 'actions' || this.rows[n].kind === 'actions' ? 0 : null);
      return true;
    }
    if (action === 'confirm') {
      const el = row.nav.current;
      if (!el) return true;
      if (row.kind === 'actions') el._run(el);
      else row.onPick(row.nav.index, el);
      return true;
    }
    if (action === 'options') {
      this.options(row.nav.current);
      return true;
    }
    return false;
  }

  show(params = {}, dir) {
    this.active = true;
    startCountdowns(this);
    if (dir === 'back' && this.appid) {
      this.focusRow(this.r, null, true);
      const it = this.item;
      if (it) heroBg.set(heroOf(it), { still: true });
      return;
    }
    this.dlc = null;
    this.error = null;
    this.load(params.appid, params.item);
  }

  hide() {
    this.active = false;
    stopCountdowns(this);
    this.gen = (this.gen || 0) + 1;
    heroBg.deep(false);
  }
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

let searching = false;

export function openStoreSearch(router, provider = 'steam') {
  if (searching) return;
  searching = true;
  sfx.kbOpen();
  let zone = 'osk';
  let results = [];
  let gen = 0;
  const input = h('input', { class: 'search-input', placeholder: t(provider === 'epic' ? 'Search the Epic Games Store' : 'Search the Steam Store'), spellcheck: 'false' });
  const resultsRow = h('div', { class: 'search-results st-results' });
  const label = h('div', { class: 'search-label' });
  const osk = createOSK({
    input,
    onChange: () => update(),
    onDone: () => (results.length ? setZone('results') : sfx.bump()),
  });
  input.addEventListener('input', () => osk.typed());
  const hints = h('div', { class: 'search-hints' });
  renderHints(hints, [
    ['confirm', 'Select'],
    ['back', 'Close'],
  ]);
  const el = h('div', { class: 'overlay search-overlay store-search' }, h('div', { class: 'search-field' }, h('span', { class: 'sf-icon', html: icon('search') }), input), label, resultsRow, h('div', { class: 'search-osk' }, osk.el), hints);
  let nav = new FocusList([]);
  let timer = null;

  function update() {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) {
      results = [];
      paint();
      label.textContent = '';
      return;
    }
    label.textContent = t('Searching…');
    timer = setTimeout(async () => {
      const my = ++gen;
      try {
        const r = provider === 'epic' ? await epicQuery('search', { keywords: q, count: 40 }) : await withRetry(() => api.storeSearch(q, lang()));
        if (my !== gen) return;
        results = (r && r.items) || [];
        label.textContent = results.length ? t(results.length === 1 ? '1 result' : '{n} results', { n: results.length }) : t('No results for “{q}”', { q });
      } catch (e) {
        if (my !== gen) return;
        logStoreError(provider, e);
        results = [];
        label.textContent = storeErrorText(provider);
      }
      paint();
    }, 350);
  }

  function paint() {
    const els = results.map((it, i) =>
      h(
        'button',
        {
          class: 'sr-tile st-sr',
          style: { animationDelay: `${Math.min(i, 10) * 0.025}s` },
          onmouseenter: () => {
            if (mouseActive()) {
              setZone('results', true);
              nav.set(i);
            }
          },
          onclick: () => openItem(it),
        },
        h('div', { class: 'sr-art fx' }, it.art.hasCapsule ? remoteImg(it.art.capsule, it.art.header) : h('div', { class: 'st-art headed' }, remoteImg(it.art.header, null, 'st-blur'), remoteImg(it.art.header, null, 'st-head'))),
        h('div', { class: 'sr-name', html: escapeHtml(it.name) }),
        h('div', { class: 'st-price', html: priceHtml(it) })
      )
    );
    resultsRow.replaceChildren(...els);
    nav = new FocusList(els, { onChange: (e) => e.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }) });
    if (zone !== 'results') nav.blur();
    if (zone === 'results' && !els.length) setZone('osk', true);
  }

  function setZone(z, silent = false) {
    if (z === zone) return;
    if (z === 'results' && !results.length) return;
    zone = z;
    if (!silent) sfx.move();
    nav.blur();
    osk.blur();
    if (z === 'results') {
      if (nav.index < 0) nav.set(0);
      nav.refocus();
    } else osk.refocus();
    el.classList.toggle('results-focus', z === 'results');
  }

  function close() {
    searching = false;
    ctl.close();
  }

  function openItem(it) {
    sfx.select();
    close();
    router.open(provider === 'epic' ? 'epicstoreapp' : 'storeapp', { appid: it.appid, item: it });
  }

  const ctl = mountOverlay(
    el,
    (action, meta) => {
      if (action === 'back') {
        sfx.back();
        close();
        return true;
      }
      if (zone === 'results') {
        const it = results[nav.index];
        if (action === 'left' || action === 'right') nav.move(action === 'left' ? -1 : 1) ? sfx.move() : sfx.bump();
        else if (action === 'down') setZone('osk');
        else if (action === 'up') sfx.bump();
        else if (action === 'confirm' && it) openItem(it);
        else if (action === 'options' && it) storeItemOptions(it, nav.current);
        return true;
      }
      if (meta && meta.source === 'keyboard' && action === 'confirm') {
        setZone('results');
        return true;
      }
      if (!osk.handle(action)) {
        if (action === 'up') setZone('results');
        else sfx.bump();
      }
      return true;
    },
    {
      dimApp: true,
      onClose: () => {
        clearTimeout(timer);
        gen++;
        searching = false;
      },
    }
  );
  input.addEventListener('input', update);
  setTimeout(() => input.focus(), 50);
  if (getDevice() !== 'gamepad') el.classList.add('kb');
}
