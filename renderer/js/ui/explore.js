// Explore, the first tile on Home (as on the PS5): "Welcome back" and a grid of
// widgets under the tile row. What's new (a carousel of 60 big Steam deals
// from the launcher's own store, L1 / R1 through them) up front, then
// downloads, the big Most Played
// carousel (L1 / R1 through the ranking) with the PC's drives under it
// (L1 / R1 there too), this PC's specs, Steam friends, the controller,
// the game played last, and game captures last (empty for many, so it no
// longer takes a prime spot).
//
// The grid is laid out in columns and rows like the PS5's; moving between
// widgets remembers the row it came from, so going right through a tall widget
// and on lands level with where it started.

import { h, escapeHtml, fmtPlaytime, timeAgo, clamp, scrollXToReveal, displayVersion } from '../util.js';
import { icon } from '../icons.js';
import { api, state, on, playtimeOf, lastActive, activeDownloads, artUrl, gamesIn, sourceName, isAppEntry, setSetting } from '../state.js';
import { sfx } from '../sound.js';
import { mouseActive, connectedPads } from '../input.js';
import { glyph } from './glyphs.js';
import { tileArt } from './tiles.js';
import { fillPicture } from './pictures.js';
import { progressOf, infoLine, statusText } from './downloads.js';
import { loadStorage, fmtSize, driveName } from '../views/storage.js';
import { steam, loadFriends, friendsList, onlineCount, presenceText } from '../steamfriends.js';
import { openSocial } from './social.js';
import { update } from '../updates.js';
import { t, language } from '../i18n.js';
import { showControllerBattery } from '../dualsense.js';
import { infoDialog, optionsMenu, confirmDialog, checkMenu } from './dialogs.js';
import { yearReview, reviewYear } from '../newyear.js';
import { achievementsKnownTotal } from './achievements.js';
import { topOverlay } from './overlay.js';

const RING = 2 * Math.PI * 42; // the battery ring's length (r = 42 in its 100 × 100 box)

export const NEWS_LIMIT = 60;
// The three carousel cards pass by themselves (V37), staggered so they
// never all flip in the same second; a manual L1 / R1 holds that card
// still for a while. One shared one-second check, no animation loop.
export const AUTO_CARD_MS = { news: 7000, gamenews: 9000, activity: 11000 };
export const AUTO_CARD_HOLD_MS = 20000;

/** May the carousel cards pass on their own right now? Only on Home in
 *  front, awake, no game running, nothing stacked over it, and never
 *  against Reduce Motion or the setting turned off. */
export function autoCardsAllowed({ setting, reduceMotion, asleep, hidden, running, customizing, overlay }) {
  return setting !== false && !reduceMotion && !asleep && !hidden && !running && !customizing && !overlay;
}
export const PC_LIVE_MS = 1000; // This PC's live numbers, while its card shows
const PC_FULL_MS = 60000; // the static specs are re-read at most this often
const INDIE_TAG = 492; // Steam's community "Indie" tag
const NEWS_MIN_REVIEWS = 5000; // a known game, not an obscure one

/** What's New: the first 60 big games on sale, in Steam's own deal order
 *  (top sellers among the deals first, so the big promotions lead and
 *  owned games stay in place). Indie-tagged games are out, and so are
 *  obscure ones (few reviews, or poorly reviewed when Steam says so);
 *  any discount counts. Duplicates dropped as pages arrive. */
export function orderNewsItems(items) {
  const seen = new Set();
  return (items || []).filter((it) => {
    if (!it || !it.appid) return false;
    const k = String(it.appid);
    if (seen.has(k)) return false;
    seen.add(k);
    const tags = Array.isArray(it.tags) ? it.tags.map(Number) : [];
    if (tags.includes(INDIE_TAG)) return false;
    const review = it.review || {};
    if (Number(review.count || 0) < NEWS_MIN_REVIEWS) return false;
    if (review.percent != null && Number(review.percent) < 70) return false;
    return true;
  }).slice(0, NEWS_LIMIT);
}

const NEWS_PAGE = 100; // one IStoreQueryService page (the backend's cap)
const NEWS_MAX_PAGES = 10; // plenty to find 60 big deals, never a crawl

// Words that say nothing about which game a shortcut opens ("Abrir FC 26 com
// Mod" is FC 26; "EA SPORTS FC 26" is too).
const NAME_STOP = new Set(['ea', 'sports', 'the', 'of', 'abrir', 'jogar', 'play', 'launch', 'com', 'mod', 'edition', 'deluxe', 'standard', 'game', 'jogo', 'para', 'pc']);

function coreTokens(name) {
  return new Set(
    String(name || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((w) => w && !NAME_STOP.has(w))
  );
}

/** The visible shortcut that opens a hidden game, matched by name: the same
 *  core words ("EA SPORTS FC 26" ~ "Abrir FC 26 com Mod"), or one name's core
 *  inside the other's with the same numbers (FC 25 never matches FC 26).
 *  App shortcuts (.bat) win over plain entries. Null when nothing matches. */
export function matchingShortcut(game, games) {
  if (!game || !game.hidden) return null;
  const core = coreTokens(game.name);
  if (!core.size) return null;
  const nums = (s) => [...s].filter((w) => /^\d+$/.test(w)).sort().join(',');
  const score = (g) => {
    const c = coreTokens(g.name);
    if (!c.size || nums(c) !== nums(core)) return -1;
    const inter = [...core].filter((w) => c.has(w)).length;
    if (inter === core.size && inter === c.size) return 3;
    if (inter === Math.min(core.size, c.size) && inter >= 2) return 2;
    return -1;
  };
  const cands = (games || [])
    .filter((g) => g && g.id !== game.id && !g.hidden && g.category !== 'media')
    .map((g) => ({ g, s: score(g) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s || Number(isAppEntry(b.g)) - Number(isAppEntry(a.g)));
  return cands.length ? cands[0].g : null;
}

/** Explore's factory order. Recently Played sits before the controller card
 *  (Edley's V24 swap); a saved order replaces this wholesale. */
export const EXPLORE_DEFAULT_ORDER = ['news', 'gamenews', 'activity', 'yearreview', 'pc', 'friends', 'downloads', 'storage', 'recent', 'pad', 'captures'];

/** Widgets in the saved order; ids the order does not know keep factory
 *  order after the known ones, so a new card never vanishes. */
export function applyExploreOrder(widgets, order) {
  const rank = new Map((Array.isArray(order) ? order : []).map((id, i) => [id, i]));
  const factory = new Map(EXPLORE_DEFAULT_ORDER.map((id, i) => [id, i]));
  return [...widgets].sort((a, b) =>
    (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) ||
    (factory.get(a.id) ?? Infinity) - (factory.get(b.id) ?? Infinity));
}

/** Swap the widget at index with its neighbour in the order; null at an end. */
export function moveExploreWidget(widgets, index, dir) {
  const other = widgets[index + dir];
  if (!widgets[index] || !other) return null;
  const next = [...widgets];
  next[index] = other;
  next[index + dir] = widgets[index];
  return next;
}


/** Grid-mode focus target: { w, stage } or null. Pure, so every card's
 *  reachability is testable by name. Down walks the first band's cards
 *  first (Downloads under What's New); only from the band's bottom row
 *  does it descend to the rest, and Up returns the same way. */
export function gridMoveTarget(widgets, cur, dir, stage, wantRow = cur.drow) {
  const shown = widgets.filter((w) => w.shown);
  const overlapRows = (w, row) => row >= w.drow && row < w.drow + w.rs;
  const overlapCols = (a, b) => a.dcol < b.dcol + b.cs && b.dcol < a.dcol + a.cs;
  if (dir === 'down' && stage === 1 && cur.drow < 3) {
    const belowInBand = shown.some((w) => w.dcol === cur.dcol && w.drow >= cur.drow + cur.rs && w.drow < 3);
    if (!belowInBand) {
      const rest = shown.filter((w) => w.drow >= 3)
        .sort((a, b) => Math.abs(a.dcol - cur.dcol) - Math.abs(b.dcol - cur.dcol) || a.drow - b.drow);
      if (rest.length) return { w: rest[0], stage: 2 };
    }
  }
  const aboveInBand = shown.some((w) => w.dcol === cur.dcol && w.drow + w.rs <= cur.drow && w.drow >= 3);
  if (dir === 'up' && stage === 2 && cur.drow >= 3 && cur.drow < 6 && !aboveInBand) {
    const first = shown.filter((w) => w.drow < 3)
      .sort((a, b) => Math.abs(a.dcol - cur.dcol) - Math.abs(b.dcol - cur.dcol) || b.drow - a.drow);
    if (first.length) return { w: first[0], stage: 1 };
  }
  if (dir === 'left' || dir === 'right') {
    const cols = shown.filter((w) => overlapRows(w, cur.drow + Math.floor(cur.rs / 2)) && (dir === 'right' ? w.dcol >= cur.dcol + cur.cs : w.dcol + w.cs <= cur.dcol));
    if (!cols.length) return null;
    const col = dir === 'right' ? Math.min(...cols.map((w) => w.dcol)) : Math.max(...cols.map((w) => w.dcol + w.cs - 1));
    const inCol = cols.filter((w) => (dir === 'right' ? w.dcol === col : w.dcol + w.cs - 1 === col));
    const w = inCol.find((x) => overlapRows(x, wantRow)) || inCol.sort((a, b) => Math.abs(a.drow - wantRow) - Math.abs(b.drow - wantRow))[0];
    return { w, stage };
  }
  const cands = shown.filter((w) => overlapCols(w, cur) && (dir === 'down' ? w.drow >= cur.drow + cur.rs : w.drow + w.rs <= cur.drow));
  if (!cands.length) return null;
  const w = cands.sort((a, b) => (dir === 'down' ? a.drow - b.drow : b.drow - a.drow))[0];
  return { w, stage };
}

export class ExploreHub {
  /**
   * @param {{ openView(name: string, params?: object): void, focusGame(id: string): void, onFocusRequest(i: number, how: string): void }} host
   */
  constructor(host) {
    this.host = host;
    this.drive = null; // letter of the drive shown
    this.captures = null;
    this.capturesAt = 0;
    this.storageAt = 0;
    this.pc = null;
    this.pcAt = 0; // last full read attempted
    this.pcFullAt = 0; // last full read that landed
    this.pcLiveAt = 0; // last one-second tick started
    this.pcLiveBusy = false;
    this.pcLiveBroken = false; // an older backend without pc:live
    this.pcTimer = 0;
    this.newsItems = []; // Steam deals loaded so far for the What's New carousel
    this.newsItem = null; // the one showing now
    this.newsIndex = 0;
    this.newsDir = 0;
    this.newsAt = 0;
    this.newsTotal = 0; // every deal Steam reports (the carousel caps at 60)
    this.newsNext = 0; // start of the next page to fetch
    this.newsDone = false;
    this.newsLoading = false;
    this.newsLang = 'english';
    this.gameNewsItems = []; // real announcements (Steam News), owned or not
    this.gameNewsItem = null;
    this.gameNewsIndex = 0;
    this.gameNewsDir = 0;
    this.gameNewsAt = 0;
    this.gameNewsLoading = false;
    this.gameNewsFailed = false;
    this.wantRow = 0;
    this.customizing = false;
    this.stage = 0; // grid descent: 1 = first information, 2 = the rest
    this.savingOrder = false;
    this.autoDue = { news: 0, gamenews: 0, activity: 0 };
    this.autoHold = { news: 0, gamenews: 0, activity: 0 };
    this.mostIndex = 0;
    this.mostGame = null;
    this.mostDir = 0;
    this.index = 0;
    this.focusedEl = null;
    this.welcome = h('div', { class: 'ex-welcome' });
    this.grid = h('div', { class: 'ex-grid' });
    this.customizeBar = h('div', { class: 'ex-customize-bar', hidden: true },
      h('strong', { text: t('Customize Explore') }),
      this.customizeHint = h('span', { text: t('Use the arrows or L1 / R1 to move this card. Confirm or Back finishes.') }));
    this.el = h('div', { class: 'explore' }, this.welcome, h('div', { class: 'ex-viewport' }, this.grid), this.customizeBar);
    this.customizeBar.append(this.customizeHint);
    // Front to back, packed into columns by layout(): What's New first
    // (visible without scrolling, and the first widget Down lands on),
    // then the big Most Played carousel, This PC, friends, recent and
    // Captures last — it sits empty for anyone who never captures, so it
    // gives up its prime spot but stays reachable. The small cards fill
    // the gaps under the tall ones (downloads under What's New, storage
    // under Most Played, the controller under friends). The three big
    // new cards can be turned off in Settings > Appearance; layout()
    // repacks the rest with no holes. Nothing else is removed or shrunk.
    this.widgets = [
      { id: 'news', rs: 2, setting: 'exploreNews', build: () => this.buildNews(), run: () => this.openNews() },
      { id: 'gamenews', rs: 2, setting: 'exploreGameNews', build: () => this.buildGameNews(), run: () => this.openGameNews() },
      { id: 'activity', rs: 2, setting: 'exploreMostPlayed', build: () => this.buildActivity(), run: () => this.openMostPlayed() },
      { id: 'yearreview', rs: 2, setting: 'exploreYearReview', build: () => this.buildYearReview(), run: () => this.openYearReview() },
      { id: 'pc', rs: 3, setting: 'explorePc', build: () => this.buildPc(), run: () => host.openView('settings', { category: 'system' }) },
      { id: 'friends', setting: 'exploreFriends', rs: 2, build: () => this.buildFriends(), run: () => this.openFriends() },
      { id: 'downloads', setting: 'exploreDownloads', rs: 1, build: () => this.buildDownloads(), run: () => host.openView('downloads') },
      { id: 'storage', setting: 'exploreStorage', rs: 1, build: () => this.buildStorage(), run: () => host.openView('settings', { category: 'storage' }) },
      { id: 'recent', setting: 'exploreRecent', rs: 1, build: () => this.buildRecent(), run: () => this.recentGame && host.focusGame(this.recentGame.id) },
      { id: 'pad', setting: 'explorePad', rs: 1, build: () => this.buildPad(), run: () => host.openView('settings', { category: 'accessories' }) },
      { id: 'captures', setting: 'exploreCaptures', rs: 3, build: () => this.buildCaptures(), run: () => host.openView('gallery') },
    ];
    this.widgets = applyExploreOrder(this.widgets, state.settings.exploreOrder);
    for (const w of this.widgets) { w.col = 0; w.row = 0; w.cs = 1; }
    this.widgets.forEach((w) => {
      w.el = h('button', {
        class: `ex-w ex-${w.id} fx`,
        onmouseenter: () => mouseActive() && host.onFocusRequest(this.widgets.indexOf(w), 'hover'),
        onclick: () => {
          // Collapsed (only the first row peeking at the bottom): the click
          // expands the widgets, it doesn't also open the one clicked.
          const expanded = !!this.el.closest('.home-view.explore-deep');
          host.onFocusRequest(this.widgets.indexOf(w), 'click');
          if (expanded && !this.customizing) this.activate();
        },
      });
      this.grid.append(w.el);
    });
    this.layout();
    this.render();

    const visible = () => this.el.isConnected && !state.asleep && !!this.el.closest('.view.active');
    const when = (evt, ids) =>
      on(evt, () => {
        if (visible()) for (const id of ids) this.paint(id);
      });
    when('games', ['activity', 'recent']);
    when('dualsense', ['pad']);
    when('gamepad', ['pad']);
    when('storage', ['storage']);
    when('steamfriends', ['friends']);
    when('downloads', ['downloads']);
    when('update', ['news']);
    on('settings', (k) => {
      if (k === 'exploreOrder' && !this.savingOrder) {
        const id = this.current && this.current.id;
        this.widgets = applyExploreOrder(this.widgets, state.settings.exploreOrder);
        for (const w of this.widgets) this.grid.append(w.el);
        this.index = Math.max(0, this.widgets.findIndex((w) => w.id === id));
        this.layout();
        this.render();
        this.refocus();
        this.scrollTo(this.current);
      }
      if (k === 'exploreDirection') {
        this.layout();
        this.refocus();
        this.scrollTo(this.current);
      }
      if (k === null || k === 'profileName') this.paintWelcome();
      if (k === 'showControllerBattery') this.paint('pad');
      if (k === null || k === 'exploreAutoCards') this.autoDue = { news: 0, gamenews: 0, activity: 0 };
      if (k === null || ['exploreNews', 'exploreGameNews', 'exploreMostPlayed', 'exploreYearReview', 'explorePc', 'exploreFriends', 'exploreDownloads', 'exploreStorage', 'exploreRecent', 'explorePad', 'exploreCaptures'].includes(k)) {
        this.layout();
        this.render();
        this.refocus();
        this.scrollTo(this.current);
        this.loadPc(); // the PC card may just have been turned back on
        this.loadGameNews();
      }
    });
    on('device', () => visible() && this.paint('storage'));
    // This PC's one-second tick pauses asleep / with a game running / with
    // the window hidden, and picks straight back up when that clears (the
    // tick itself also checks, so a missed event only delays it a second).
    on('sleep', (asleep) => (asleep ? clearTimeout(this.pcTimer) : this.loadPc()));
    on('running', () => (state.running && state.running.size ? clearTimeout(this.pcTimer) : this.loadPc()));
    document.addEventListener('visibilitychange', () => (document.hidden ? clearTimeout(this.pcTimer) : this.loadPc()));
    // The carousel cards passing by themselves: one cheap check a second,
    // and it does nothing at all unless Explore is in front (see tickAuto).
    this.autoTimer = setInterval(() => this.tickAuto(), 1000);
  }

  /** Pack the visible widgets into 3-row columns, first fit: tall cards
   *  first in list order, small ones filling under them. Turning a card
   *  off in Settings leaves no hole and navigation follows the new grid. */
  /** Grid mode (his correction, 2026-12-31): not one card under
   *  another — the cards that used to hide off to the side wrap down
   *  to the next row, side by side like a grid, so every card is
   *  reachable by going down and none hides sideways. 'down' is the
   *  value the first V7.0 build used; accept it too. */
  get gridMode() {
    return state.settings.exploreDirection === 'grid' || state.settings.exploreDirection === 'down';
  }

  layout() {
    this.el.classList.toggle('gridmode', this.gridMode);
    if (this.customizeHint) {
      this.customizeHint.textContent = t('Use the arrows or L1 / R1 to move this card. Confirm or Back finishes.');
    }
    const cols = [];
    for (const w of this.widgets) {
      w.shown = !w.setting || state.settings[w.setting] !== false;
      if (!w.shown) {
        w.col = -1;
        w.row = -1;
        w.el.style.display = 'none';
        continue;
      }
      let placed = false;
      for (let c = 0; !placed; c++) {
        cols[c] ||= [false, false, false];
        for (let r = 0; r + w.rs <= 3; r++) {
          if (cols[c].slice(r, r + w.rs).some(Boolean)) continue;
          for (let k = r; k < r + w.rs; k++) cols[c][k] = true;
          w.col = c;
          w.row = r;
          placed = true;
          break;
        }
      }
      w.el.style.display = '';
      w.el.dataset.rs = String(w.rs);
      // Display place: sideways is the packed column itself; grid wraps
      // the packed columns three to a band (three 50.4rem cards and
      // their gaps are what fits the TV width at the grid's inset,
      // nothing shrunk to fit a fourth), the next columns starting a
      // fresh band of rows below. Same card sizes, same order.
      const PER_BAND = 3;
      w.dcol = this.gridMode ? w.col % PER_BAND : w.col;
      w.drow = this.gridMode ? Math.floor(w.col / PER_BAND) * 3 + w.row : w.row;
      w.el.style.gridColumn = `${w.dcol + 1} / span ${w.cs}`;
      w.el.style.gridRow = `${w.drow + 1} / span ${w.rs}`;
    }
    if (!this.current || !this.current.shown) {
      const first = this.widgets.findIndex((w) => w.shown);
      this.index = first >= 0 ? first : 0;
      this.wantRow = this.current ? this.current.row : 0;
    }
  }

  /** Everything drawn again (and the data that is fetched, fetched again now and then). */
  render() {
    this.paintWelcome();
    for (const w of this.widgets) this.paint(w.id);
  }

  /** On screen: get the drives and captures again when they're a while old. */
  refresh() {
    const now = Date.now();
    if (now - this.storageAt > 15000) {
      this.storageAt = now;
      loadStorage().catch(() => {});
    }
    if (now - this.capturesAt > 10000) {
      this.capturesAt = now;
      Promise.all([api.captureList(), api.captureDir().catch(() => '')])
        .then(([list, dir]) => {
          this.captures = Array.isArray(list) ? list : [];
          this.captureDrive = String(dir || '').slice(0, 2).toUpperCase();
          this.paint('captures');
          this.paint('activity');
          this.paint('storage');
        })
        .catch(() => {});
    }
    this.loadPc();
    // What's New is the first card now, peeking even collapsed: fetch the
    // first page of deals once (cached half an hour) so the cover shows.
    this.loadNews();
    this.loadGameNews();
    this.render();
  }

  /** A launcher update waiting takes the What's New card over, carousel
   *  included: it shows instead of the games and Confirm goes to it.
   *  Only a version newer than the running one counts: after updating,
   *  a stale "available" for the version already installed kept the
   *  card announcing that same version ("Novidades V40" while on V40). */
  updateWaiting() {
    const s = update.state;
    if (!s || !['available', 'downloading', 'ready'].includes(s.status)) return false;
    const parts = (v) => String(v || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    const latest = parts(s.latest && s.latest.version);
    const current = parts(state.info && state.info.version);
    if (!latest.some(Boolean)) return true;
    for (let i = 0; i < Math.max(latest.length, current.length); i++) {
      if ((latest[i] || 0) !== (current[i] || 0)) return (latest[i] || 0) > (current[i] || 0);
    }
    return false; // the "update" is the version already running
  }

  /** The running version's own notes are still unseen (the full-screen
   *  What's New after an update sets notesSeen; app.js). Only then may
   *  the card be the version card — once seen, it is the deals carousel
   *  (or a plain loading/empty card), never the version again. */
  versionUnseen() {
    const v = state.info && state.info.version;
    return !!v && state.settings.notesSeen !== v;
  }

  /** What's New is a carousel of 60 big Steam deals (the store's Special
   *  Offers query, top sellers first, adult filter included in the
   *  backend; indie and obscure games filtered out in orderNewsItems),
   *  L1 / R1 through them like Most Played. Pages load only until the 60
   *  are found, starting when Explore shows (its cover peeks in the
   *  collapsed row). Kept in memory for half an hour, never polled; the
   *  counter reads "1 of 60". No answer keeps the launcher card. */
  loadNews() {
    const now = Date.now();
    if (state.settings.exploreNews === false || now - this.newsAt < 30 * 60 * 1000 || !api.storeQuery) return;
    this.newsAt = now;
    this.newsLang = { pt: 'brazilian', de: 'german', fr: 'french', es: 'spanish', ru: 'russian', vi: 'vietnamese', zh: 'schinese' }[language()] || 'english';
    this.newsItems = [];
    this.newsItem = null;
    this.newsIndex = 0;
    this.newsTotal = 0;
    this.newsNext = 0;
    this.newsDone = false;
    this.fetchNews();
  }

  async fetchNews() {
    if (this.newsLoading || this.newsDone || !api.storeQuery) return;
    this.newsLoading = true;
    try {
      // Page through the top-selling deals only until 60 big, non-indie
      // ones are in (a page the filters emptied just moves to the next).
      for (let page = 0; page < NEWS_MAX_PAGES && this.newsItems.length < NEWS_LIMIT; page++) {
        const start = this.newsNext;
        const r = await api.storeQuery(
          { start, count: NEWS_PAGE, sort: 10, filters: { released_only: true, type_filters: { include_games: true }, price_filters: { min_discount_percent: 1 } } },
          this.newsLang
        );
        const items = ((r && r.items) || []).filter((it) => it && it.appid && it.name && it.price && it.price.discount > 0);
        this.newsTotal = Math.max(this.newsTotal, (r && r.total) || 0);
        this.newsItems = orderNewsItems([...this.newsItems, ...items]);
        this.newsNext = start + NEWS_PAGE;
        if (!this.newsItem) this.newsItem = this.newsItems[this.newsIndex] || null;
        this.paint('news');
        if (this.newsNext >= this.newsTotal) break;
      }
      this.newsDone = true;
      this.paint('news');
    } catch {
      if (!this.newsItems.length) this.newsAt = 0; // try again next time Explore expands
      else this.newsDone = true;
    } finally {
      this.newsLoading = false;
      this.paint('news');
    }
  }

  /** L1 / R1 on What's New: the deal before / after, wrapping at the ends
   *  once the 60 are in. */
  switchNews(d, { auto = false } = {}) {
    if (this.updateWaiting() || (this.newsItems.length < 2 && this.newsDone)) {
      if (!auto) sfx.bump();
      return false;
    }
    let next = this.newsIndex + d;
    if (next >= this.newsItems.length) {
      if (!this.newsDone) {
        this.fetchNews();
        if (!auto) sfx.bump();
        return false;
      }
      next = 0;
    }
    if (next < 0) {
      if (!this.newsDone) {
        if (!auto) sfx.bump();
        return false;
      }
      next = this.newsItems.length - 1;
    }
    if (!auto) sfx.move();
    this.newsDir = d;
    this.newsIndex = next;
    this.newsItem = this.newsItems[this.newsIndex];
    this.paint('news');
    return true;
  }

  openNews() {
    if (this.newsItem && !this.updateWaiting()) {
      this.host.openView('storeapp', { appid: String(this.newsItem.appid), item: this.newsItem });
      return;
    }
    if (!this.updateWaiting() && !this.versionUnseen()) {
      // No deals right now (offline, Steam quiet): Confirm retries,
      // like Game News, instead of opening the version page again.
      this.newsAt = 0;
      this.loadNews();
      return;
    }
    // Opening the version card is seeing it: it never comes back for
    // this version (the full-screen notes set the same flag).
    if (this.versionUnseen() && state.info && state.info.version) setSetting('notesSeen', state.info.version);
    this.host.openView('settings', { category: 'system', section: 'System Software' });
  }

  /** Game News: real Steam announcements about big games in general,
   *  including ones not owned (backend: ISteamNews over top sellers,
   *  adult-filtered, cached half an hour, never polled). No network keeps
   *  a discreet card; Confirm on it retries. */
  async loadGameNews(force = false) {
    const now = Date.now();
    if (state.settings.exploreGameNews === false || this.gameNewsLoading || !api.storeGameNews) return;
    if (!force && now - this.gameNewsAt < 30 * 60 * 1000) return;
    this.gameNewsAt = now;
    this.gameNewsLoading = true;
    this.gameNewsFailed = false;
    this.paint('gamenews');
    try {
      const lang = { pt: 'brazilian', de: 'german', fr: 'french', es: 'spanish', ru: 'russian', vi: 'vietnamese', zh: 'schinese' }[language()] || 'english';
      const r = await api.storeGameNews(force ? `${lang}!refresh` : lang);
      const fresh = ((r && r.items) || []).filter((n) => n && n.title && n.game);
      // An empty answer never wipes news already on the card (V46): a
      // transient failure used to blank a working card for good.
      if (fresh.length) this.gameNewsItems = fresh;
      this.gameNewsIndex = clamp(this.gameNewsIndex, 0, Math.max(0, this.gameNewsItems.length - 1));
      this.gameNewsItem = this.gameNewsItems[this.gameNewsIndex] || null;
      this.gameNewsFailed = !this.gameNewsItems.length;
      // Empty, or shown untranslated because the translation service
      // limited us: retry on the next visit instead of sitting on it
      // for half an hour (the backend's cooldown keeps that polite).
      if (this.gameNewsFailed || (r && r.untranslated) || fresh.some((n) => n.untranslated)) this.gameNewsAt = 0;
    } catch {
      this.gameNewsFailed = !this.gameNewsItems.length;
      this.gameNewsAt = 0;
    } finally {
      this.gameNewsLoading = false;
      this.paint('gamenews');
    }
  }

  switchGameNews(d, { auto = false } = {}) {
    if (this.gameNewsItems.length < 2) {
      if (!auto) sfx.bump();
      return false;
    }
    if (!auto) sfx.move();
    this.gameNewsDir = d;
    this.gameNewsIndex = (this.gameNewsIndex + d + this.gameNewsItems.length) % this.gameNewsItems.length;
    this.gameNewsItem = this.gameNewsItems[this.gameNewsIndex];
    this.paint('gamenews');
    return true;
  }

  openGameNews() {
    const n = this.gameNewsItem;
    if (!n) {
      this.loadGameNews(true);
      return;
    }
    const date = n.date ? new Date(n.date).toLocaleDateString(language() === 'pt' ? 'pt-BR' : language(), { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const paras = String(n.summary || '')
      .split(/\n{2,}/)
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => `<p>${escapeHtml(x).replace(/\n/g, '<br>')}</p>`)
      .join('');
    infoDialog({
      title: n.title,
      // Shown as the publisher wrote it only when translation was
      // unavailable (V46) — and the dialog says so, never silently.
      html: `<p><b>${escapeHtml(n.game)}</b>${date ? ` · ${escapeHtml(date)}` : ''}</p>${n.untranslated ? `<p>${escapeHtml(t('Translation is unavailable right now, so this news is shown as the publisher wrote it.'))}</p>` : ''}${paras || `<p>${escapeHtml(t('No summary for this news.'))}</p>`}`,
    });
  }

  /** This PC: the full specs once (then at most once a minute), and the
   *  live CPU/GPU/RAM numbers every second while the card is expanded on
   *  screen and the launcher is awake — paused hidden, asleep or with a
   *  game running. The tick asks the backend for only the moving numbers
   *  (pc:live: performance counters + system times + memory status, the
   *  static specs cached there) and paints them in place. */
  loadPc() {
    if (state.settings.explorePc === false) return;
    const now = Date.now();
    if (api.pcInfo && (!this.pc || now - this.pcFullAt > PC_FULL_MS) && now - this.pcAt > 2500) {
      this.pcAt = now;
      api.pcInfo().then((info) => {
        if (!info) return;
        this.pc = info;
        this.pcFullAt = Date.now();
        this.paint('pc');
        // The full read carries fresh live numbers too; the next tick is
        // a second after it, not on top of it.
        if (this.pcLiveVisible()) this.schedulePc(PC_LIVE_MS);
      }).catch(() => {});
    }
    if (this.pc && this.pcLiveVisible()) {
      // Straight away when the card has just come into view, then on the
      // one-second beat (repeated loadPc calls don't add extra reads).
      this.schedulePc(Math.max(0, PC_LIVE_MS - (now - this.pcLiveAt)));
    }
  }

  schedulePc(delay) {
    clearTimeout(this.pcTimer);
    this.pcTimer = setTimeout(() => this.tickPc(), delay);
  }

  /** The card is expanded, on screen, and nothing says pause. */
  pcLiveVisible() {
    const w = this.widgets.find((x) => x.id === 'pc');
    if (!w || !w.shown || !this.el.isConnected || state.asleep || document.hidden) return false;
    if (state.running && state.running.size) return false;
    if (!this.el.closest('.home-view.explore-deep') || !this.el.closest('.view.active')) return false;
    const r = w.el.getBoundingClientRect();
    return r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight;
  }

  async tickPc() {
    if (this.pcLiveBusy || !this.pc || !this.pcLiveVisible()) return;
    this.pcLiveBusy = true;
    const started = Date.now();
    this.pcLiveAt = started;
    try {
      let live = null;
      if (api.pcLive && !this.pcLiveBroken) {
        live = await api.pcLive().catch(() => null);
        if (!live) this.pcLiveBroken = true; // older backend: full reads below
      }
      if (!live && api.pcInfo) live = await api.pcInfo().catch(() => null);
      if (live && this.pc) {
        Object.assign(this.pc, live);
        if (!this.paintPcLive()) this.paint('pc');
      }
    } finally {
      this.pcLiveBusy = false;
      // One second from this tick's start, however long the read took.
      if (this.pcLiveVisible()) this.schedulePc(Math.max(0, PC_LIVE_MS - (Date.now() - started)));
    }
  }

  /** The live numbers into the card already on screen — the % labels, the
   *  bars and the two lines that move (video memory, RAM used/free) — so
   *  a tick never rebuilds the card. False when the card's shape no
   *  longer matches the data (a % appeared or vanished), and the caller
   *  repaints it whole. */
  paintPcLive() {
    const w = this.widgets.find((x) => x.id === 'pc');
    const pc = this.pc;
    if (!w || !pc || !w.el.querySelector('[data-pc]')) return false;
    const gb = (n) => {
      const v = (n || 0) / 1073741824;
      return v >= 10 ? `${Math.round(v)} GB` : `${v.toFixed(1).replace('.', ',')} GB`;
    };
    const row = (key) => w.el.querySelector(`[data-pc="${key}"]`);
    const setPct = (key, pct) => {
      const el = row(key);
      if (!el) return true; // no such row in the specs; live data won't add one
      const label = el.querySelector('.ex-pc-pct');
      const bar = el.querySelector('.ex-bar i');
      if (pct === null) return !label && !bar;
      if (!label || !bar) return false;
      const text = `${Math.round(pct)}%`;
      if (label.textContent !== text) label.textContent = text;
      bar.style.width = `${Math.max(1, Math.min(100, pct))}%`;
      return true;
    };
    const gpuUsed = pc.gpuVramUsed || 0;
    const gpuPct = typeof pc.gpuPercent === 'number' ? pc.gpuPercent
      : pc.gpuVram && gpuUsed ? Math.min(100, (gpuUsed / pc.gpuVram) * 100) : null;
    const ramUsed = pc.ramTotal ? Math.max(0, pc.ramTotal - (pc.ramFree || 0)) : 0;
    let ok = setPct('cpu', typeof pc.cpuPercent === 'number' ? pc.cpuPercent : null);
    ok = setPct('gpu', gpuPct) && ok;
    ok = setPct('ram', pc.ramTotal ? (ramUsed / pc.ramTotal) * 100 : null) && ok;
    if (!ok) return false;
    const freq = w.el.querySelector('[data-pc-sub="cpufreq"]');
    if (freq) {
      const text = pc.cpuMhzNow ? t('now {ghz} GHz', { ghz: (pc.cpuMhzNow / 1000).toFixed(2).replace('.', ',') }) : '';
      if (freq.textContent !== text) freq.textContent = text;
    } else if (pc.cpuMhzNow) return false;
    const vram = w.el.querySelector('[data-pc-sub="vram"]');
    if (vram && pc.gpuVram) {
      const text = gpuUsed
        ? t('{used} of {total} of video memory', { used: gb(gpuUsed), total: gb(pc.gpuVram) })
        : t('{size} of video memory', { size: gb(pc.gpuVram) });
      if (vram.textContent !== text) vram.textContent = text;
    } else if (pc.gpuName && pc.gpuVram) return false;
    const temps = w.el.querySelector('[data-pc-sub="temps"]');
    if (temps) {
      const text = this.pcTempsText(pc);
      if (temps.textContent !== text) temps.textContent = text;
      const hint = w.el.querySelector('[data-pc-sub="cputemp"]');
      if (hint) {
        const hintText = this.pcCpuTempHint(pc);
        if (hint.textContent !== hintText) hint.textContent = hintText;
      } else return false;
    } else if (row('temps')) return false;
    const ram = row('ram');
    if (ram && pc.ramTotal) {
      const value = ram.querySelector('.ex-pc-value');
      const free = ram.querySelector('[data-pc-sub="free"]');
      if (!value || !free) return false;
      const usedText = t('{used} of {total}', { used: gb(ramUsed), total: gb(pc.ramTotal) });
      if (value.textContent !== usedText) value.textContent = usedText;
      const freeText = t('{size} free', { size: gb(pc.ramFree || 0) });
      if (free.textContent !== freeText) free.textContent = freeText;
    }
    w.el._html = null; // the DOM moved on; the next paint rebuilds whole
    return true;
  }

  /** The three carousel cards passing by themselves (V37): Novidades,
   *  Notícias dos jogos and Mais jogados advance on their own staggered
   *  clocks, silently, only while Explore is in front on Home, awake,
   *  with no game running and nothing over it — so it costs nothing in a
   *  game, asleep or on another screen. A manual L1 / R1 holds that card
   *  still for AUTO_CARD_HOLD_MS. Off in Settings > Appearance, and
   *  Reduce Motion stops it too. */
  tickAuto() {
    const now = Date.now();
    const allowed = autoCardsAllowed({
      setting: state.settings.exploreAutoCards,
      reduceMotion: state.settings.reduceMotion,
      asleep: state.asleep,
      hidden: document.hidden,
      running: !!(state.running && state.running.size),
      customizing: this.customizing,
      overlay: !!topOverlay(),
    }) && this.el.isConnected && !!this.el.closest('.view.active');
    if (!allowed) {
      // Start each clock again when Explore comes back, instead of every
      // card flipping the moment it reappears.
      for (const id of Object.keys(AUTO_CARD_MS)) this.autoDue[id] = now + AUTO_CARD_MS[id];
      return;
    }
    const advance = {
      news: () => this.switchNews(1, { auto: true }),
      gamenews: () => this.switchGameNews(1, { auto: true }),
      activity: () => this.switchMostPlayed(1, { auto: true }),
    };
    for (const [id, ms] of Object.entries(AUTO_CARD_MS)) {
      const w = this.widgets.find((x) => x.id === id);
      if (!w || !w.shown) continue;
      if (!this.autoDue[id]) this.autoDue[id] = now + ms;
      if (now < this.autoDue[id] || now < this.autoHold[id]) continue;
      this.autoDue[id] = now + ms;
      advance[id]();
    }
  }

  /** A manual L1 / R1: that card stays put for a while before the
   *  automatic passing takes it again. */
  holdAuto(id) {
    if (id in this.autoHold) this.autoHold[id] = Date.now() + AUTO_CARD_HOLD_MS;
  }

  paintWelcome() {
    const name = state.settings.profileName || '';
    this.welcome.textContent = name ? t('Welcome back, {name}', { name }) : t('Welcome back');
  }

  paint(id) {
    const w = this.widgets.find((x) => x.id === id);
    if (!w || !w.shown) return;
    // The storage widget keeps its elements, so the ring and numbers can move.
    if (id === 'storage' && w.el.firstChild) return this.paintStorage(w.el);
    const html = w.build();
    if (w.el._html !== html) {
      w.el._html = html;
      w.el.innerHTML = html;
      if (id === 'recent' && this.recentGame) w.el.querySelector('.ex-recent-art')?.append(tileArt(this.recentGame));
      if (id === 'activity' && this.mostGame) w.el.querySelector('.ex-most-art')?.append(tileArt(this.mostGame));
      w.el.querySelectorAll('canvas[data-pic]').forEach((c) => fillPicture(c, c.dataset.pic));
    }
    if (id === 'storage') this.paintStorage(w.el);
  }

  /* ---------------------------------------------------------------- */
  /* Widgets                                                           */
  /* ---------------------------------------------------------------- */

  /** Every game with play time, most played first. Hidden games count here
   *  too (hiding only takes them off Home and the Library): a game opened
   *  through a mod shortcut still earns its place in the ranking. */
  rankedMostPlayed() {
    return gamesIn('game')
      .filter((g) => playtimeOf(g) > 0)
      .sort((a, b) => playtimeOf(b) - playtimeOf(a) || lastActive(b) - lastActive(a) || a.name.localeCompare(b.name));
  }

  openMostPlayed() {
    if (!this.mostGame) {
      this.host.openView('library', { tab: 'game', sort: 'playtime' });
      return;
    }
    // A hidden game opens through its visible shortcut when one matches by
    // name (the FC Mania .bat for the hidden FC 26); with none, its own hub
    // opens instead (focusGame falls back to it), so Play still launches it.
    const target = matchingShortcut(this.mostGame, state.games) || this.mostGame;
    this.host.focusGame(target.id);
  }

  /** L1 / R1 on Most Played: the game before / after in the ranking. */
  switchMostPlayed(d, { auto = false } = {}) {
    const ranked = this.rankedMostPlayed();
    if (ranked.length < 2) {
      if (!auto) sfx.bump();
      return false;
    }
    if (!auto) sfx.move();
    this.mostDir = d;
    this.mostIndex = (this.mostIndex + d + ranked.length) % ranked.length;
    this.mostGame = ranked[this.mostIndex];
    this.paint('activity');
    return true;
  }

  buildActivity() {
    const games = gamesIn('game').filter((g) => !g.hidden);
    // Play time counts hidden games as well, like the ranking below, so a
    // hidden game's share of the total stays honest.
    const total = gamesIn('game').reduce((n, g) => n + playtimeOf(g), 0);
    const ranked = this.rankedMostPlayed();
    // Keep showing the same game if the library changes under the carousel.
    const kept = this.mostGame ? ranked.findIndex((g) => g.id === this.mostGame.id) : -1;
    this.mostIndex = kept >= 0 ? kept : clamp(this.mostIndex, 0, Math.max(0, ranked.length - 1));
    const game = ranked[this.mostIndex] || null;
    this.mostGame = game;
    const played = game ? playtimeOf(game) : 0;
    const share = game && total ? (played / total) * 100 : 0;
    const shareText = share >= 10 || share === 0 ? `${Math.round(share)}%` : `${share.toFixed(1).replace('.', ',')}%`;
    const shots = this.captures ? this.captures.length : null;
    const favs = games.filter((g) => g.favorite).length;
    const stat = (ic, value, label) => `<span class="ex-stat" title="${escapeHtml(t(label))}">${icon(ic)}<b>${escapeHtml(String(value))}</b></span>`;
    const stats = `<div class="ex-stats">${stat('gamepad', games.length, 'Games')}${stat('clock', total ? fmtPlaytime(total) : '0h', 'Play time')}${stat('camera', shots ?? '–', 'Captures')}${stat('star', favs, 'Favorites')}</div>`;
    if (!game) {
      return `${stats}<div class="ex-most-empty">${icon('trophy')}<span>${escapeHtml(t('No play time yet'))}</span></div>`;
    }
    const hero = artUrl(game, 'hero') || artUrl(game, 'banner') || artUrl(game, 'capsule') || artUrl(game, 'grid');
    const last = lastActive(game);
    // At most nine dots: with a long ranking they read as progress through
    // it, and the counter beside them says exactly where you are.
    const dotCount = Math.min(9, ranked.length);
    const activeDot = ranked.length > 1 ? Math.round((this.mostIndex / (ranked.length - 1)) * (dotCount - 1)) : 0;
    const dots = Array.from({ length: dotCount }, (_, i) => `<i class="${i === activeDot ? 'on' : ''}"></i>`).join('');
    const dirClass = this.mostDir < 0 ? ' from-left' : this.mostDir > 0 ? ' from-right' : '';
    return `${hero ? `<img class="ex-most-bg" src="${escapeHtml(hero)}" alt="" loading="lazy" decoding="async" draggable="false">` : ''}
      <span class="ex-most-shade"></span>
      ${stats}
      <div class="ex-most-main${dirClass}" data-v="${escapeHtml(String(game.artVersion || ''))}|${escapeHtml(artUrl(game, 'grid') || '')}">
        <span class="ex-most-art"></span>
        <span class="ex-most-info">
          <span class="ex-most-kicker">${icon('trophy')}<span>${escapeHtml(t('Most Played'))}</span><b>${escapeHtml(t('#{n}', { n: this.mostIndex + 1 }))}</b></span>
          <span class="ex-most-name">${escapeHtml(game.name)}</span>
          <span class="ex-most-meta">${escapeHtml(sourceName(game))}${last ? ` · ${escapeHtml(timeAgo(last))}` : ''}</span>
          <span class="ex-most-line"><span><b>${escapeHtml(fmtPlaytime(played))}</b> ${escapeHtml(t('played'))}</span><span>${shareText}</span></span>
          <span class="ex-bar"><i style="width:${Math.max(1, Math.min(100, share))}%"></i></span>
        </span>
      </div>
      <div class="ex-most-pager">
        ${glyph('l1')}<span class="ex-most-arrow">${icon('chevronLeft')}</span>
        <span class="ex-dots">${dots}</span>
        <span class="ex-most-count">${escapeHtml(t('{n} of {total}', { n: this.mostIndex + 1, total: ranked.length }))}</span>
        <span class="ex-most-arrow">${icon('chevronRight')}</span>${glyph('r1')}
      </div>`;
  }

  buildPad() {
    const ds = state.dualsense.find((p) => typeof p.battery === 'number') || state.dualsense[0] || null;
    const pads = connectedPads();
    const name = ds ? (ds.model === 'xbox' ? ds.name || 'Controller' : ds.model === 'edge' ? 'DualSense Edge' : ds.model === 'dualshock4' ? 'DualShock 4' : 'DualSense') : pads[0] ? pads[0].id.replace(/\s*\(.*\)\s*$/, '') : t('No Controller');
    const level = showControllerBattery() && ds && typeof ds.battery === 'number' ? clamp(ds.battery, 0, 100) : null;
    const lit = level === null ? (ds || pads.length ? 100 : 0) : level;
    const charging = ds && (ds.power === 'charging' || ds.power === 'full');
    return `<span class="ex-ring${level === null ? ' unknown' : ''}${ds || pads.length ? '' : ' none'}">
        <svg viewBox="0 0 100 100"><circle class="trk" cx="50" cy="50" r="42"/><circle class="lvl" cx="50" cy="50" r="42" style="stroke-dasharray:${((lit / 100) * RING).toFixed(1)} ${RING.toFixed(1)}"/></svg>
        <span class="ex-ring-in"><small>1</small>${icon('gamepad')}</span>
      </span>
      <span class="ex-pad-text"><span class="ex-pad-name">${escapeHtml(name)}</span>
        ${level !== null ? `<span class="ex-batt${level <= 15 && !charging ? ' low' : ''}${charging ? ' charging' : ''}"><i style="width:${level}%"></i></span><span class="ex-batt-pct">${level}%</span>` : `<span class="ex-dim">${escapeHtml(t(ds && ds.power === 'notReported' ? 'Connected · battery not reported with Xbox emulation' : ds || pads.length ? 'Connected' : 'Connect a controller to play'))}</span>`}
      </span>`;
  }

  /** Drives the widget can show, the system drive first. */
  drives() {
    const st = state.storage;
    const list = (st && st.drives) || [];
    return [...list].sort((a, b) => (a.letter === 'C:' ? -1 : b.letter === 'C:' ? 1 : a.letter.localeCompare(b.letter)));
  }

  buildStorage() {
    return `<span class="ex-st-text">
        <span class="ex-head">${icon('drive')}<span class="ex-st-name"></span></span>
        <span class="ex-key"><b class="ex-dot games"></b>${escapeHtml(t('Games and Apps'))}</span>
        <span class="ex-key"><b class="ex-dot media"></b>${escapeHtml(t('Media Gallery'))}</span>
        <span class="ex-key"><b class="ex-dot other"></b>${escapeHtml(t('Other'))}</span>
      </span>
      <span class="ex-donut">
        <svg viewBox="0 0 100 100"><circle class="trk" cx="50" cy="50" r="40"/><circle class="seg games" cx="50" cy="50" r="40" pathLength="100"/><circle class="seg media" cx="50" cy="50" r="40" pathLength="100"/><circle class="seg other" cx="50" cy="50" r="40" pathLength="100"/></svg>
        <span class="ex-free"><b class="ex-free-n"></b><small>${escapeHtml(t('Free'))}</small></span>
      </span>
      <span class="ex-pager"></span>`;
  }

  /** The drive shown: its parts of the ring, its free space (counting to the new number). dir: from L1 (-1) / R1 (1). */
  paintStorage(el, dir = 0) {
    const drives = this.drives();
    let d = drives.find((x) => x.letter === this.drive) || drives[0] || null;
    this.drive = d ? d.letter : null;
    const nameEl = el.querySelector('.ex-st-name');
    if (!nameEl) return;
    const name = d ? driveName(d) : state.storage ? t('No drives found') : t('Calculating…');
    if (nameEl.textContent !== name) nameEl.textContent = name;
    const total = d ? d.total : 0;
    const used = d ? Math.max(0, d.total - d.free) : 0;
    const games = d ? Math.min(d.games || 0, used) : 0;
    const media = d && this.captures && this.captureDrive === d.letter ? Math.min(this.captures.reduce((n, c) => n + (c.size || 0), 0), used - games) : 0;
    const other = Math.max(0, used - games - media);
    const pct = (n) => (total ? (n / total) * 100 : 0);
    let at = 0;
    for (const [cls, n] of [['games', games], ['media', media], ['other', other]]) {
      const c = el.querySelector(`.seg.${cls}`);
      const len = pct(n);
      // A sliver of a gap between the parts, as on the PS5.
      const shown = Math.max(0, len - (len > 1.2 ? 0.8 : 0));
      c.style.strokeDasharray = `${shown.toFixed(2)} ${(100 - shown).toFixed(2)}`;
      c.style.strokeDashoffset = `${(-at).toFixed(2)}`;
      at += len;
    }
    this.tweenFree(el.querySelector('.ex-free-n'), d ? d.free : 0);
    const pager = el.querySelector('.ex-pager');
    const many = drives.length > 1;
    pager.innerHTML = many ? `${glyph('l1')}<span class="ex-dots">${drives.map((x) => `<i class="${x === d ? 'on' : ''}"></i>`).join('')}</span>${glyph('r1')}` : '';
    if (dir) {
      const text = el.querySelector('.ex-st-text');
      text.classList.remove('from-left', 'from-right');
      void text.offsetWidth;
      text.classList.add(dir < 0 ? 'from-left' : 'from-right');
    }
  }

  /** The free space counts over to the new drive's (as the ring turns). */
  tweenFree(el, to) {
    const from = el._value ?? to;
    el._value = to;
    cancelAnimationFrame(el._raf);
    if (!state.storage) {
      el.textContent = '–';
      return;
    }
    const t0 = performance.now();
    const step = (now) => {
      if (!el.isConnected || state.asleep) return;
      const p = Math.min(1, (now - t0) / 600);
      const e = 1 - Math.pow(1 - p, 3);
      el.textContent = fmtSize(from + (to - from) * e);
      if (p < 1) el._raf = requestAnimationFrame(step);
    };
    if (from === to || document.body.classList.contains('reduce-motion')) el.textContent = fmtSize(to);
    else el._raf = requestAnimationFrame(step);
  }

  /** L1 / R1 on the storage widget: the drive before / after. */
  switchDrive(d) {
    const drives = this.drives();
    const i = drives.findIndex((x) => x.letter === this.drive);
    const next = drives[i + d];
    if (!next) {
      sfx.bump();
      return;
    }
    sfx.move();
    this.drive = next.letter;
    this.paintStorage(this.widgets.find((w) => w.id === 'storage').el, d);
  }

  buildCaptures() {
    const last = (this.captures || []).slice().sort((a, b) => b.time - a.time)[0];
    const raw = last && (last.kind === 'image' ? last.url : last.thumbUrl);
    const pic = raw && (window.appUrl ? window.appUrl(raw) : raw);
    // A canvas filled from a worker (ui/pictures.js): a screenshot is full
    // size, and decoding it here held a frame each time Home came back.
    return `${pic ? `<canvas class="ex-cap-img" data-pic="${escapeHtml(pic)}"></canvas>` : `<span class="ex-cap-empty">${icon('gallery')}<span>${escapeHtml(t(this.captures ? 'No captures yet' : 'Loading…'))}</span></span>`}
      <span class="ex-cap-shade"></span>
      <span class="ex-cap-label">${icon('screenshot')}<span>${escapeHtml(t('Game Captures'))}</span></span>
      ${last && last.game ? `<span class="ex-cap-game">${escapeHtml(last.game)}</span>` : ''}`;
  }

  buildFriends() {
    const st = steam.state;
    if (!st || !st.configured) {
      return `<span class="ex-head big">${icon('friends')}<span>${escapeHtml(t('Friends'))}</span></span>
        <span class="ex-dim ex-friends-setup">${escapeHtml(t('Set up Steam Friends to see who’s online and what they play.'))}</span>
        <span class="ex-link">${escapeHtml(t('Set Up'))}${icon('chevronRight')}</span>`;
    }
    const all = friendsList();
    const online = all.filter((f) => f.state !== 'offline');
    const playing = online.filter((f) => f.game);
    const shown = [...playing, ...online.filter((f) => !f.game)].slice(0, 6);
    const n = onlineCount();
    const av = (f) => (f.avatar ? `<img src="${escapeHtml(f.avatar)}" alt="">` : `<span>${escapeHtml((f.name || '?').slice(0, 1))}</span>`);
    const line = n ? (n === 1 ? escapeHtml(shown[0] ? shown[0].name : '') + ` ${escapeHtml(t('is online'))}` : t('{name} + {n} others online', { name: escapeHtml(shown[0] ? shown[0].name : ''), n: n - 1 })) : escapeHtml(t('No friends online'));
    return `<span class="ex-avatars">${shown.map((f) => `<span class="ex-av${f.game ? ' playing' : ''}">${av(f)}</span>`).join('')}</span>
      <span class="ex-title">${escapeHtml(t('Friends'))}</span>
      <span class="ex-online">${n ? '<i class="ex-on"></i>' : ''}${line}</span>
      <span class="ex-friend-list">${playing
        .slice(0, 3)
        .map((f) => `<span class="ex-friend">${av(f)}<span><b>${escapeHtml(f.name)}</b><em>${escapeHtml(presenceText(f))}</em></span></span>`)
        .join('')}</span>`;
  }

  buildRecent() {
    const g = gamesIn('game').filter((x) => lastActive(x) && !x.hidden).sort((a, b) => lastActive(b) - lastActive(a))[0] || null;
    this.recentGame = g;
    if (!g) return `<span class="ex-head">${icon('clock')}<span>${escapeHtml(t('Recently Played'))}</span></span><span class="ex-dim">${escapeHtml(t('Games you play show up here.'))}</span>`;
    return `<span class="ex-recent-text"><span class="ex-head">${icon('clock')}<span>${escapeHtml(t('Recently Played'))}</span></span>
        <span class="ex-recent-name">${escapeHtml(g.name)}</span>
        <span class="ex-dim">${escapeHtml(timeAgo(lastActive(g)))}</span></span>
      <span class="ex-recent-art" data-v="${escapeHtml(String(g.artVersion || ''))}|${escapeHtml(artUrl(g, 'grid') || '')}"></span>`;
  }

  // Year Review (V69): the card face is just the invitation — the numbers
  // are worked out only when the card is opened, from data the launcher
  // already keeps, and nothing runs in the background for it. Hide it in
  // Settings › Home › Explore Cards › Year Review Card.
  buildYearReview() {
    const year = reviewYear();
    return `<span class="ex-yearreview">
        <span class="ex-head">${icon('sparkle')}<span>${escapeHtml(t('Year Review'))}</span></span>
        <span class="ex-yearreview-year">${year}</span>
        <span class="ex-dim">${escapeHtml(t('Hours played, your most played game, achievements and the games that entered the library.'))}</span>
        <span class="ex-yearreview-open">${escapeHtml(t('Confirm to see your year'))}</span>
      </span>`;
  }

  openYearReview() {
    const baselines = state.settings.yearBaselines || {};
    const r = yearReview(state.games || [], { unlocked: achievementsKnownTotal() }, new Date(), baselines[reviewYear()] || null);
    const num = (n) => n.toLocaleString(language() === 'pt' ? 'pt-BR' : undefined);
    const row = (label, value) => `<p class="ex-yearreview-row"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></p>`;
    const rows = [];
    // Hours: the year's own number only when a baseline from the turn
    // into this year exists; otherwise the recorded total, said plainly.
    if (r.yearMinutes !== null) rows.push(row(t('Hours played in {year}', { year: r.year }), fmtPlaytime(r.yearMinutes)));
    else rows.push(row(t('Hours played (recorded total)'), fmtPlaytime(r.totalMinutes)));
    if (r.mostPlayed) rows.push(row(t('Most played game'), `${r.mostPlayed.name} · ${fmtPlaytime(r.mostPlayed.minutes)}`));
    if (r.yearAchievements !== null) rows.push(row(t('Achievements unlocked in {year}', { year: r.year }), num(r.yearAchievements)));
    else if (r.achievements !== null) rows.push(row(t('Achievements unlocked (known total)'), num(r.achievements)));
    rows.push(row(t('Games that entered the library in {year}', { year: r.year }), num(r.addedInYear)));
    rows.push(row(t('Games played in {year}', { year: r.year }), num(r.playedInYear)));
    rows.push(row(t('Games in the library'), num(r.librarySize)));
    const notes = [];
    if (r.yearMinutes === null) {
      notes.push(t('The launcher keeps total hours, not hours per year, so this year shows the recorded total. From the next turn of the year it keeps a mark and the review shows that year’s own hours and achievements.'));
    }
    if (r.achievements === null) {
      notes.push(t('Achievements are not shown: none were read on this PC yet. Opening a game’s page reads its achievements, and they count from then on.'));
    } else if (r.yearAchievements === null) {
      notes.push(t('The achievements total counts what was read on this PC, game by game, not a scan of the whole account.'));
    }
    if (r.addedUnknown) {
      notes.push(t('{n} games have no entry date in the launcher, so they are not counted in the games that entered in {year}. The entry date is when the game entered this library, not always when it was bought.', { n: num(r.addedUnknown), year: r.year }));
    }
    notes.push(t('To hide this card: Settings › Home › Explore Cards › Year Review Card.'));
    infoDialog({
      title: t('Year Review {year}', { year: r.year }),
      html: rows.join('') + notes.map((n) => `<p>${escapeHtml(n)}</p>`).join(''),
    });
  }

  buildNews() {
    const s = update.state;
    const v = displayVersion((state.info && state.info.version) || '');
    const latest = displayVersion(s && s.latest && s.latest.version);
    const waiting = this.updateWaiting();
    // The carousel's current game, kept in step with the list.
    this.newsIndex = clamp(this.newsIndex, 0, Math.max(0, this.newsItems.length - 1));
    const it = this.newsItems[this.newsIndex] || null;
    this.newsItem = it;
    if (it && !waiting) {
      const a = it.art || {};
      const art = a.main || a.hero || a.header || a.background || '';
      const p = it.price || {};
      const price = p.free
        ? `<span class="ex-news-final">${escapeHtml(t('price|Free'))}</span>`
        : p.final
          ? `${p.discount ? `<span class="ex-news-disc">-${p.discount}%</span>` : ''}${p.original ? `<s class="ex-news-orig">${escapeHtml(p.original)}</s>` : ''}<span class="ex-news-final">${escapeHtml(p.final)}</span>`
          : it.comingSoon
            ? `<span class="ex-news-final">${escapeHtml(it.releaseText || t('Coming Soon'))}</span>`
            : '';
      // Same pager as Most Played: L1 / R1, arrows, dots, "1 of 60"
      // (fewer only if Steam ran out of big deals before 60).
      const total = this.newsDone ? this.newsItems.length : NEWS_LIMIT;
      const dotCount = Math.min(9, total);
      const activeDot = total > 1 ? Math.round((this.newsIndex / (total - 1)) * (dotCount - 1)) : 0;
      const dots = Array.from({ length: dotCount }, (_, i) => `<i class="${i === activeDot ? 'on' : ''}"></i>`).join('');
      const dirClass = this.newsDir < 0 ? ' from-left' : this.newsDir > 0 ? ' from-right' : '';
      const pager = total > 1
        ? `<span class="ex-news-pager">
            ${glyph('l1')}<span class="ex-news-arrow">${icon('chevronLeft')}</span>
            <span class="ex-dots">${dots}</span>
            <span class="ex-news-count">${escapeHtml(t('{n} of {total}', { n: (this.newsIndex + 1).toLocaleString(language() === 'pt' ? 'pt-BR' : undefined), total: total.toLocaleString(language() === 'pt' ? 'pt-BR' : undefined) }))}</span>
            <span class="ex-news-arrow">${icon('chevronRight')}</span>${glyph('r1')}
          </span>`
        : '';
      return `${art ? `<img class="ex-news-art" src="${escapeHtml(art)}" alt="" loading="lazy" decoding="async" draggable="false">` : '<span class="ex-news-glow"></span>'}
        <span class="ex-news-shade"></span>
        <span class="ex-news-main${dirClass}">
          <span class="ex-title">${escapeHtml(t('What’s New'))}</span>
          <span class="ex-news-tag">${escapeHtml(t(p.discount ? 'Steam Deal' : 'Featured on Steam'))}</span>
          <span class="ex-news-game">${escapeHtml(it.name)}</span>
          ${price ? `<span class="ex-news-price">${price}</span>` : ''}
          <span class="ex-news-more">${escapeHtml(t('See in the Steam Store'))}${icon('chevronRight')}</span>
        </span>
        ${pager}`;
    }
    if (waiting || this.versionUnseen()) {
      return `<span class="ex-news-glow"></span>
        <span class="ex-title">${escapeHtml(t('What’s New'))}</span>
        <span class="ex-news-sub">${escapeHtml(waiting ? t('Version {v} is available', { v: latest }) : t('PS5 Game Launcher {v}', { v }))}</span>
        <span class="ex-news-more">${escapeHtml(t(waiting ? 'Get the update' : 'See what changed'))}${icon('chevronRight')}</span>`;
    }
    // Already on this version and its notes were seen: no version card.
    // The deals are loading, or Steam gave none — a plain card that
    // retries on Confirm, until the carousel takes over.
    const loading = this.newsLoading || !this.newsDone;
    return `<span class="ex-news-glow"></span>
      <span class="ex-title">${escapeHtml(t('What’s New'))}</span>
      <span class="ex-news-sub">${escapeHtml(t(loading ? 'Loading deals…' : 'No deals right now'))}</span>
      <span class="ex-news-more">${escapeHtml(t(loading ? 'One moment' : 'Press to try again'))}${icon('chevronRight')}</span>`;
  }

  buildGameNews() {
    this.gameNewsIndex = clamp(this.gameNewsIndex, 0, Math.max(0, this.gameNewsItems.length - 1));
    const n = this.gameNewsItems[this.gameNewsIndex] || null;
    this.gameNewsItem = n;
    if (!n) {
      return `<span class="ex-news-glow"></span>
        <span class="ex-title">${escapeHtml(t('Game News'))}</span>
        <span class="ex-news-sub">${escapeHtml(t(this.gameNewsLoading ? 'Loading news…' : 'No news right now'))}</span>
        <span class="ex-news-more">${escapeHtml(t(this.gameNewsLoading ? 'One moment' : 'Press to try again'))}${icon('chevronRight')}</span>`;
    }
    const a = n.art || {};
    const art = a.main || a.hero || a.header || a.background || '';
    const date = n.date ? new Date(n.date).toLocaleDateString(language() === 'pt' ? 'pt-BR' : language(), { day: 'numeric', month: 'short' }) : '';
    const total = this.gameNewsItems.length;
    const dotCount = Math.min(9, total);
    const activeDot = total > 1 ? Math.round((this.gameNewsIndex / (total - 1)) * (dotCount - 1)) : 0;
    const dots = Array.from({ length: dotCount }, (_, i) => `<i class="${i === activeDot ? 'on' : ''}"></i>`).join('');
    const dirClass = this.gameNewsDir < 0 ? ' from-left' : this.gameNewsDir > 0 ? ' from-right' : '';
    const pager = total > 1
      ? `<span class="ex-news-pager">
          ${glyph('l1')}<span class="ex-news-arrow">${icon('chevronLeft')}</span>
          <span class="ex-dots">${dots}</span>
          <span class="ex-news-count">${escapeHtml(t('{n} of {total}', { n: this.gameNewsIndex + 1, total }))}</span>
          <span class="ex-news-arrow">${icon('chevronRight')}</span>${glyph('r1')}
        </span>`
      : '';
    return `${art ? `<img class="ex-news-art" src="${escapeHtml(art)}" alt="" loading="lazy" decoding="async" draggable="false">` : '<span class="ex-news-glow"></span>'}
      <span class="ex-news-shade"></span>
      <span class="ex-news-main${dirClass}">
        <span class="ex-title">${escapeHtml(t('Game News'))}</span>
        <span class="ex-news-tag">${escapeHtml([n.game, date].filter(Boolean).join(' · '))}</span>
        <span class="ex-gamenews-title">${escapeHtml(n.title)}</span>
        <span class="ex-news-more">${escapeHtml(t('Read the news'))}${icon('chevronRight')}</span>
      </span>
      ${pager}`;
  }

  buildDownloads() {
    const list = activeDownloads();
    const d = list[0];
    const p = d ? Math.floor(progressOf(d) * 100) : 0;
    // More than a bare %: status, downloaded/total, speed and time left
    // (whatever the store reports), then how to pause or cancel it.
    const info = d ? infoLine(d) || statusText(d) : '';
    const more = list.length > 1 ? t('{n} downloads', { n: list.length }) : '';
    return `<span class="ex-head">${icon('download')}<span>${escapeHtml(t('Downloads'))}</span></span>
      ${d ? `<span class="ex-dl-name">${escapeHtml(d.name || '')}</span><span class="ex-bar"><i style="width:${Math.max(1, p)}%"></i></span><span class="ex-dim ex-dl-info">${escapeHtml(info)}</span><span class="ex-dim ex-dl-hint">${escapeHtml([more, t('Open to pause or cancel')].filter(Boolean).join(' · '))}</span>` : `<span class="ex-dim">${escapeHtml(t('No downloads'))}</span>`}`;
  }

  /** The temperatures line of the This PC card, processor first: the
   *  CPU read from MSI Afterburner's shared memory (Windows never
   *  reports it to a normal program), the graphics card from AMD's
   *  driver and the motherboard thermal zone from Windows — each only
   *  when it is really read, never invented. */
  pcTempsText(pc) {
    const parts = [];
    if (typeof pc.cpuTempC === 'number') parts.push(t('CPU {c} °C', { c: pc.cpuTempC }));
    if (typeof pc.gpuTempC === 'number') parts.push(t('GPU {c} °C', { c: pc.gpuTempC }));
    if (typeof pc.boardTempC === 'number') parts.push(t('Motherboard {c} °C', { c: pc.boardTempC }));
    return parts.length ? parts.join(' · ') : t('Not reported by Windows');
  }

  /** Under the temperatures: where the CPU number comes from, or what
   *  to open when there is none. */
  pcCpuTempHint(pc) {
    if (typeof pc.cpuTempC === 'number') return t('CPU temperature by MSI Afterburner');
    return pc.cpuTempSource === 'no-source'
      ? t('CPU: turn on CPU temperature in MSI Afterburner')
      : t('CPU: open MSI Afterburner');
  }

  buildPc() {
    const pc = this.pc;
    const head = `<span class="ex-head big">${icon('system')}<span>${escapeHtml(t('This PC'))}</span></span>`;
    if (!pc) return `${head}<span class="ex-dim ex-pc-load">${escapeHtml(t('Calculating…'))}</span>`;
    const gb = (n) => {
      const v = (n || 0) / 1073741824;
      return v >= 10 ? `${Math.round(v)} GB` : `${v.toFixed(1).replace('.', ',')} GB`;
    };
    const mb = (n) => `${Math.round((n || 0) / 1048576)} MB`;
    const clean = (name) => String(name || '').replace(/\s+/g, ' ').trim();
    // "Intel(R) Xeon(R) CPU E3-1220 v2 @ 3.10GHz" -> "Intel Xeon E3-1220 v2"
    const cleanCpu = (name) => clean(name).replace(/\(R\)|\(TM\)/g, '').replace(/\bCPU\b/g, '').replace(/@.*$/, '').replace(/\s+/g, ' ').trim();
    const join = (parts) => parts.filter(Boolean).join(' · ');
    const rows = [];
    if (pc.cpuName) {
      const cores = pc.cpuCores && pc.cpuThreads
        ? (pc.cpuCores === pc.cpuThreads ? t('{n} cores', { n: pc.cpuCores }) : t('{c} cores · {t} threads', { c: pc.cpuCores, t: pc.cpuThreads }))
        : pc.cpuThreads ? t('{n} threads', { n: pc.cpuThreads }) : '';
      const ghz = pc.cpuMhz ? `${(pc.cpuMhz / 1000).toFixed(2).replace(/0$/, '').replace('.', ',')} GHz` : '';
      // The real clock right now (live tick updates it in place); only
      // shown when Windows actually reports it.
      const nowGhz = pc.cpuMhzNow ? t('now {ghz} GHz', { ghz: (pc.cpuMhzNow / 1000).toFixed(2).replace('.', ',') }) : '';
      const cache = join([
        pc.cpuCacheL2 ? `L2 ${mb(pc.cpuCacheL2)}` : '',
        pc.cpuCacheL3 ? `L3 ${mb(pc.cpuCacheL3)}` : '',
      ]);
      rows.push({
        key: 'cpu',
        label: t('Processor'), value: cleanCpu(pc.cpuName),
        subs: [{ text: join([cores, ghz]), extra: nowGhz ? { sub: 'cpufreq', text: nowGhz } : null }, { text: join([cache ? t('Cache {size}', { size: cache }) : '', clean(pc.cpuArch)]) }],
        pct: typeof pc.cpuPercent === 'number' ? pc.cpuPercent : null,
        pctLabel: typeof pc.cpuPercent === 'number' ? `${Math.round(pc.cpuPercent)}%` : '',
      });
    }
    if (pc.gpuName) {
      const used = pc.gpuVramUsed || 0;
      rows.push({
        key: 'gpu',
        label: t('Graphics card'), value: clean(pc.gpuName),
        subs: [
          { sub: 'vram', text: pc.gpuVram ? (used ? t('{used} of {total} of video memory', { used: gb(used), total: gb(pc.gpuVram) }) : t('{size} of video memory', { size: gb(pc.gpuVram) })) : '' },
          { text: join([pc.gpuDriver ? t('Driver {v}', { v: clean(pc.gpuDriver) }) : '', pc.gpuShared ? t('{size} shared', { size: gb(pc.gpuShared) }) : '']) },
        ],
        // The card's % is the GPU's load (its 3D engines), like Task
        // Manager; only when Windows won't say does it fall back to the
        // share of video memory in use.
        pct: typeof pc.gpuPercent === 'number' ? pc.gpuPercent
          : pc.gpuVram && used ? Math.min(100, (used / pc.gpuVram) * 100) : null,
        pctLabel: typeof pc.gpuPercent === 'number' ? `${Math.round(pc.gpuPercent)}%`
          : pc.gpuVram && used ? `${Math.round((used / pc.gpuVram) * 100)}%` : '',
      });
    }
    if (pc.ramTotal) {
      const used = Math.max(0, pc.ramTotal - (pc.ramFree || 0));
      const sticks = pc.ramSticks
        ? (pc.ramSlots && pc.ramSlots > pc.ramSticks
          ? t('{used} of {total} slots', { used: pc.ramSticks, total: pc.ramSlots })
          : t('{n} sticks', { n: pc.ramSticks }))
        : '';
      rows.push({
        key: 'ram',
        label: t('Memory'),
        value: t('{used} of {total}', { used: gb(used), total: gb(pc.ramTotal) }),
        subs: [
          { text: join([clean(pc.ramType), pc.ramSpeed ? `${pc.ramSpeed} MHz` : '', sticks]) },
          { sub: 'free', text: t('{size} free', { size: gb(pc.ramFree || 0) }) },
        ],
        pct: (used / pc.ramTotal) * 100,
        pctLabel: `${Math.round((used / pc.ramTotal) * 100)}%`,
      });
    }
    rows.push({
      key: 'temps',
      label: t('Temperatures'),
      value: this.pcTempsText(pc),
      valueSub: 'temps',
      subs: [
        { sub: 'cputemp', text: this.pcCpuTempHint(pc) },
        { text: clean(pc.board) },
      ],
      pct: null, pctLabel: '',
    });
    return `${head}<span class="ex-pc-rows">${rows.map((r) => `<span class="ex-pc-row" data-pc="${r.key}">
        <span class="ex-pc-label">${escapeHtml(r.label)}${r.pctLabel ? `<b class="ex-pc-pct">${escapeHtml(r.pctLabel)}</b>` : ''}</span>
        <span class="ex-pc-value"${r.valueSub ? ` data-pc-sub="${r.valueSub}"` : ''}>${escapeHtml(r.value)}</span>
        ${r.subs.filter((sub) => sub.text).map((sub) => `<span class="ex-pc-sub"${sub.sub ? ` data-pc-sub="${sub.sub}"` : ''}>${escapeHtml(sub.text)}${sub.extra ? ` · <span data-pc-sub="${sub.extra.sub}">${escapeHtml(sub.extra.text)}</span>` : ''}</span>`).join('')}
        ${r.pct !== null ? `<span class="ex-bar"><i style="width:${Math.max(1, Math.min(100, r.pct))}%"></i></span>` : ''}
      </span>`).join('')}</span>`;
  }

  openFriends() {
    openSocial({
      openSettings: (section) => this.host.openView('settings', { category: 'users', section }),
    });
  }

  /* ---------------------------------------------------------------- */
  /* Focus                                                             */
  /* ---------------------------------------------------------------- */

  get current() {
    return this.widgets[this.index];
  }

  set(i, how = '') {
    loadFriends(); // presence refreshed on entering Explore, only if stale
    this.loadNews(); // focus in the widgets means Explore is expanded
    this.loadPc(); // and This PC's live numbers start ticking
    i = clamp(i, 0, this.widgets.length - 1);
    if (!this.widgets[i] || !this.widgets[i].shown) i = this.widgets.findIndex((w) => w.shown);
    if (i < 0) { this.blur(); return; } // every card off: honest empty Explore
    this.index = Math.max(0, i);
    const w = this.current;
    if (how !== 'keep-row') this.wantRow = w.drow;
    this.refocus();
    this.scrollTo(w);
  }

  /** First press down from Home (grid): the first information shows,
   *  focus on the first band, nothing scrolled yet. */
  beginDescent() {
    this.stage = 1;
    this.el.classList.add('stage1');
    if (!this.gridMode) return;
    if (!this.current || !this.current.shown || this.current.drow >= 3) {
      const first = this.widgets.findIndex((w) => w.shown);
      if (first >= 0) this.index = first;
    }
    this.wantRow = this.current ? this.current.drow : 0;
    this.scrollY = 0;
    this.el.classList.remove('scrolled');
    this.grid.style.transform = '';
    this.refocus();
  }

  refocus() {
    for (const w of this.widgets) w.el.classList.toggle('focused', w === this.current);
    this.el.classList.add('has-focus');
  }

  blur() {
    if (this.customizing) this.exitCustomize();
    for (const w of this.widgets) w.el.classList.remove('focused');
    this.el.classList.remove('has-focus');
  }

  /** Move: true when there was somewhere to go. */
  move(dir) {
    const cur = this.current;
    if (this.gridMode) {
      const hit = gridMoveTarget(this.widgets, cur, dir, this.stage, this.wantRow);
      if (!hit) return false;
      if (hit.stage !== this.stage) {
        this.stage = hit.stage;
        this.el.classList.toggle('stage1', this.stage === 1);
      }
      if (dir === 'left' || dir === 'right') {
        this.index = this.widgets.indexOf(hit.w);
        this.refocus();
        this.scrollTo(hit.w);
        this.loadPc();
        return true;
      }
      this.set(this.widgets.indexOf(hit.w));
      return true;
    }
    // Sideways mode, untouched: display coordinates walk packed columns.
    const overlapRows = (w, row) => row >= w.drow && row < w.drow + w.rs;
    const overlapCols = (a, b) => a.dcol < b.dcol + b.cs && b.dcol < a.dcol + a.cs;
    let best = null;
    if (dir === 'left' || dir === 'right') {
      const cols = this.widgets.filter((w) => w.shown && overlapRows(w, cur.drow + Math.floor(cur.rs / 2)) && (dir === 'right' ? w.dcol >= cur.dcol + cur.cs : w.dcol + w.cs <= cur.dcol));
      if (!cols.length) return false;
      const col = dir === 'right' ? Math.min(...cols.map((w) => w.dcol)) : Math.max(...cols.map((w) => w.dcol + w.cs - 1));
      const inCol = cols.filter((w) => (dir === 'right' ? w.dcol === col : w.dcol + w.cs - 1 === col));
      best = inCol.find((w) => overlapRows(w, this.wantRow)) || inCol.sort((a, b) => Math.abs(a.drow - this.wantRow) - Math.abs(b.drow - this.wantRow))[0];
      this.index = this.widgets.indexOf(best);
      this.refocus();
      this.scrollTo(best);
      this.loadPc();
      return true;
    }
    const cands = this.widgets.filter((w) => w.shown && overlapCols(w, cur) && (dir === 'down' ? w.drow >= cur.drow + cur.rs : w.drow + w.rs <= cur.drow));
    if (!cands.length) return false;
    best = cands.sort((a, b) => (dir === 'down' ? a.drow - b.drow : b.drow - a.drow))[0];
    this.set(this.widgets.indexOf(best));
    return true;
  }

  /**
   * Columns off either edge slide fully into view. The widget's offsetLeft is
   * relative to the grid, so the grid's own left inset (17.4rem) counts too —
   * leaving it out left the last column (Captures) cut off by
   * that much. The right margin keeps it clear of TV overscan; the left one
   * is the grid's inset, so the first column lands back at the start.
   */
  scrollTo(w) {
    const vp = this.grid.parentElement;
    if (!vp || !w) return;
    if (this.gridMode) {
      const y = scrollXToReveal({
        viewportWidth: vp.clientHeight,
        left: w.el.offsetTop,
        width: w.el.offsetHeight,
        current: this.scrollY || 0,
        leftMargin: 0,
        rightMargin: 24,
      });
      this.scrollY = y;
      this.scrollX = 0;
      this.el.classList.toggle('scrolled', y > 0);
      this.grid.style.transform = y ? `translateY(${-y}px)` : '';
      return;
    }
    this.scrollY = 0;
    this.el.classList.remove('scrolled');
    const vw = vp.clientWidth;
    const x = scrollXToReveal({
      viewportWidth: vw,
      left: this.grid.offsetLeft + w.el.offsetLeft,
      width: w.el.offsetWidth,
      current: this.scrollX || 0,
      leftMargin: this.grid.offsetLeft,
      rightMargin: vw * 0.05,
    });
    this.scrollX = x;
    this.grid.style.transform = x ? `translateX(${-x}px)` : '';
  }

  /** Back to the start: the first column in view, nothing focused. */
  reset() {
    this.scrollX = 0;
    this.scrollY = 0;
    this.el.classList.remove('scrolled');
    this.stage = 0;
    this.el.classList.remove('stage1');
    this.grid.style.transform = '';
  }


  /** Options on a card: rearrange Explore, or put the factory order back. */
  options() {
    if (this.customizing) return this.exitCustomize();
    const custom = Array.isArray(state.settings.exploreOrder) && state.settings.exploreOrder.length > 0;
    return optionsMenu({
      title: 'Explore',
      anchor: this.current && this.current.el,
      items: [
        { label: 'Customize Explore', icon: 'sliders', run: () => this.enterCustomize() },
        {
          label: this.gridMode ? 'Card Direction: Grid' : 'Card Direction: Sideways',
          icon: 'sliders',
          run: () => setSetting('exploreDirection', this.gridMode ? 'side' : 'grid'),
        },
        { label: 'Explore Cards', icon: 'sliders', run: () => this.cardToggles() },
        { label: 'Show All Explore Cards', icon: 'restart', run: () => this.showAllCards() },
        custom ? { label: 'Restore Explore Order', icon: 'restart', run: () => this.restoreOrder() } : null,
      ].filter(Boolean),
    });
  }

  /** Every Explore card on/off, originals included (Edley, 2027-01-01).
   *  Same settings as Configurações › Cartões do Explorar. */
  async cardToggles() {
    const labels = { news: 'What’s New Card', gamenews: 'Game News Card', activity: 'Most Played Card', yearreview: 'Year Review Card', pc: 'This PC Card', friends: 'Friends Card', downloads: 'Downloads Card', storage: 'Storage Card', recent: 'Recently Played Card', pad: 'Controller Card', captures: 'Captures Card' };
    const items = this.widgets.map((w) => ({ id: w.id, label: labels[w.id] || w.id, checked: state.settings[w.setting] !== false }));
    await checkMenu({
      anchor: this.current && this.current.el,
      items,
      onChange: (list) => {
        for (const it of list) {
          const w = this.widgets.find((x) => x.id === it.id);
          if (w && (state.settings[w.setting] !== false) !== it.checked) setSetting(w.setting, it.checked);
        }
      },
    });
  }

  showAllCards() {
    for (const w of this.widgets) if (state.settings[w.setting] === false) setSetting(w.setting, true);
  }

  enterCustomize() {
    this.customizing = true;
    this.el.classList.add('customizing');
    this.customizeBar.hidden = false;
    this.refocus();
    sfx.select();
  }

  exitCustomize() {
    if (!this.customizing) return;
    this.customizing = false;
    this.el.classList.remove('customizing');
    this.customizeBar.hidden = true;
    this.refocus();
    sfx.back();
  }

  async restoreOrder() {
    const ok = await confirmDialog({
      title: 'Restore Explore Order?',
      message: 'Explore goes back to the standard card order.',
      confirmLabel: 'Restore',
    });
    if (!ok) return;
    const id = this.current && this.current.id;
    this.widgets = applyExploreOrder(this.widgets, EXPLORE_DEFAULT_ORDER);
    for (const w of this.widgets) this.grid.append(w.el);
    this.index = Math.max(0, this.widgets.findIndex((w) => w.id === id));
    this.layout();
    this.render();
    this.refocus();
    this.scrollTo(this.current);
    this.savingOrder = true;
    try { await setSetting('exploreOrder', []); } finally { this.savingOrder = false; }
  }

  /** Move the selected card one place in the order and save at once, so the
   *  arrangement survives closing the launcher mid-customize. */
  moveCustom(dir) {
    const next = moveExploreWidget(this.widgets, this.index, dir);
    if (!next) {
      sfx.bump();
      return false;
    }
    this.widgets = next;
    this.index += dir;
    for (const w of this.widgets) this.grid.append(w.el);
    this.layout();
    this.refocus();
    this.scrollTo(this.current);
    sfx.move();
    this.savingOrder = true;
    Promise.resolve(setSetting('exploreOrder', this.widgets.map((w) => w.id)))
      .catch(() => {})
      .finally(() => { this.savingOrder = false; });
    return true;
  }

  activate() {
    if (this.customizing) return this.exitCustomize();
    const w = this.current;
    if (!w) return;
    sfx.select();
    w.run();
  }

  /** L1 / R1 belong to the focused card's carousel (What's New, Most
   *  Played, storage drives); the arrows move between cards, so they never
   *  fight. On any other card they just bump (Home keeps them in the
   *  widgets zone, they don't switch tabs from here). */
  shoulder(d) {
    if (this.customizing) return this.moveCustom(d), true;
    if (this.current.id === 'news') {
      this.holdAuto('news');
      this.switchNews(d);
      return true;
    }
    if (this.current.id === 'gamenews') {
      this.holdAuto('gamenews');
      this.switchGameNews(d);
      return true;
    }
    if (this.current.id === 'activity') {
      this.holdAuto('activity');
      this.switchMostPlayed(d);
      return true;
    }
    if (this.current.id !== 'storage') return false;
    this.switchDrive(d);
    return true;
  }
}
