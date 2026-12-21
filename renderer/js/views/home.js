// Home screen: top bar, game carousel (selected tile is larger), hero art and
// the game hub content beneath it.

import { h, debounce, bump, replayClass, sleep } from '../util.js';
import { icon, ps5Icon } from '../icons.js';
import { state, on, emit, homeGames, gamesIn, artUrl, heroArt, sourceLabel, api, HOME_TABS, adjacentHomeTab } from '../state.js';
import { sfx } from '../sound.js';
import { rumble, mouseActive } from '../input.js';
import { FocusList } from '../ui/overlay.js';
import { heroBg } from '../ui/herobg.js';
import { setThemeFxGame } from '../ui/themefx.js';
import { tileArt, specialArt } from '../ui/tiles.js';
import { HubPanel, warmLogos } from '../ui/gamehub.js';
import { tileDownload, updateTileDownloads, progressOf } from '../ui/downloads.js';
import { launchGame, gameOptions, isRunning } from '../ui/gameactions.js';
import { optionsMenu } from '../ui/dialogs.js';
import { askExit } from '../power.js';
import { avatarHtml } from '../ui/avatar.js';
import { SonaHost } from '../ui/sonahost.js';
import { sys, watchMedia, pollMedia, appName } from '../system.js';
import { t } from '../i18n.js';
import { addGameFolder } from '../ui/filebrowser.js';
import { themeFocus } from '../thememusic.js';
import { exploreBackground } from '../ps5media.js';
import { designArt, designBannerOn, gameThemeArt, customBackgroundArt, backgroundFit } from '../appearance.js';
import { batterySummary, batteryIcon, modelName, powerLabel, showControllerBattery } from '../dualsense.js';
import { storeFeatured, heroOf } from './store.js';
import { isXboxMode, focusXboxShortcut, XBOX_SHORTCUTS } from '../ui/xboxmode.js';
import { openSocial } from '../ui/social.js';

// The PS5's game row (NPXS40002, its "strand"): tiles 106 px, the focused one
// scaled 1.585 to 168 px; 8 px between two tiles (itemMargin), and 16.8 px
// either side of the focused one (its offsets: the neighbours move out by
// 106 / 1.585 / 2, and after it by 8 * 1.585 more, the focused one by 4 * 1.585).
const BIG = 16.8;
const SMALL = 10.6;
const GAP = 0.8;
const SEL_GAP = 1.678;
const ANCHOR = 17.4;
// Xbox Home's row (V44): a 30.8rem focused block and 16rem blocks
// filling the width from a 7.2rem anchor, as in the approved prototype.
const geom = () =>
  isXboxMode()
    ? { big: 30.8, small: 16, gap: 0.8, selGap: 0.8, anchor: 7.2 }
    : { big: BIG, small: SMALL, gap: GAP, selGap: SEL_GAP, anchor: ANCHOR };

/**
 * A React Native Animated.spring from rest as a CSS easing: its step response
 * for stiffness k, damping c and mass m (the oscillator RN solves; neither
 * spring here overshoots), sampled into linear(). dur: until it's within
 * 0.05 % of the end.
 */
function springEase(k, c, m = 1) {
  const w0 = Math.sqrt(k / m);
  const z = c / (2 * Math.sqrt(k * m));
  const left = (t) => {
    if (z < 1) {
      const wd = w0 * Math.sqrt(1 - z * z);
      return Math.max(0, Math.exp(-z * w0 * t) * (Math.cos(wd * t) + ((z * w0) / wd) * Math.sin(wd * t)));
    }
    if (z === 1) return (1 + w0 * t) * Math.exp(-w0 * t);
    const s = w0 * Math.sqrt(z * z - 1);
    const r1 = -z * w0 + s;
    const r2 = -z * w0 - s;
    return (r2 * Math.exp(r1 * t) - r1 * Math.exp(r2 * t)) / (r2 - r1);
  };
  let dur = 0.1;
  while (left(dur) > 5e-4 && dur < 4) dur += 0.01;
  const n = 48;
  const pts = Array.from({ length: n + 1 }, (_, i) => (i === n ? 1 : +(1 - left((dur * i) / n)).toFixed(4)));
  const ok = typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', 'linear(0, 1)');
  return { dur: +dur.toFixed(2), ease: ok ? `linear(${pts.join(', ')})` : 'cubic-bezier(0.25, 1, 0.5, 1)' };
}

// NPXS40002's spring presets (its SPRING_OPTIONS_SLOW / _SLOWER: overshoot
// clamped, native driver), for the build-in after logging in.
const SPRING_SLOW = springEase(130, 25);
const SPRING_SLOWER = springEase(100, 20);

export class HomeView {
  constructor(router) {
    this.router = router;
    this.name = 'home';
    this.usesHero = true;
    this.tab = 'game';
    this.items = [];
    this.sel = 0;
    this.zone = 'carousel';
    this.xboxShortcut = 0;
    this.selByTab = { game: null, apps: null, media: null };
    this.tileEls = new Map();
    this.build();
    this.updateHeroSoon = debounce(() => this.updateHero(), 110);
    // The last sideways move (+1 right, -1 left): the picture wipes in from that side (ui/herobg.js).
    this.heroDir = 0;
    this.lastSelAt = 0;

    on('games', () => this.refresh());
    on('media', () => {
      if (this.tab !== 'media') return;
      this.refresh();
      this.hub.tickNowPlaying();
      if (this.active && this.items[this.sel]?.type === 'nowplaying') this.updateHero();
    });
    this.mediaTick = null;
    on('sleep', () => this.syncMediaWatch());
    on('running', () => this.refresh());
    on('downloads', () => { updateTileDownloads(this.carousel); this.updateDownloadsBtn(); });
    on('settings', (k) => {
      if (k === null || ['homeCount', 'homeSort', 'homeUninstalled', 'tileStyle', 'profileName', 'avatar', 'homeStore', 'homeEpicStore', 'interfaceMode'].includes(k)) { this.refresh(true); this.layout(true); this.updateTitle(false); }
      else if (k === 'exploreBackground' || k === 'themeQuality' || k === 'customBackground') this.updateHero();
      if (k === null || k === 'appearance' || k === 'designBanner') { this.updateBanner(); this.updateHero(); }
      if (k === null || k === 'showControllerBattery') this.updateBattery();
      if (k === null || k === 'clockPosition') this.applyClockPosition();
    });
    on('appearance-art', () => this.updateBanner());
    on('dualsense', () => this.updateBattery());
    this.updateBanner();
    this.updateBattery();
  }

  /** The controller battery at the top, beside the profile and the clock. */
  updateBattery() {
    const el = this.batteryEl;
    if (!el) return;
    const { kind, pad } = batterySummary();
    // Only a real reading earns a place in the top bar. A pad that reports
    // no battery (DS4Windows' virtual Xbox pad in exclusive mode, or a
    // wired one) shows nothing here — no "[?] —"; Settings › Accessories
    // keeps the honest explanation.
    if (!showControllerBattery() || kind !== 'level') {
      el.hidden = true;
      el.innerHTML = '';
      el.removeAttribute('title');
      el.classList.remove('low', 'charging');
      return;
    }
    el.hidden = false;
    const glyph = ps5Icon(batteryIcon(pad)) || icon('gamepad');
    const level = typeof pad.battery === 'number' ? `${pad.battery}%` : t(powerLabel(pad));
    el.innerHTML = `<span class="tb-batt-ic">${glyph}</span><span class="tb-batt-lvl">${level}</span>`;
    el.title = `${t(modelName(pad))} · ${level} · ${t(powerLabel(pad))}`;
    el.classList.toggle('low', typeof pad.battery === 'number' && pad.battery <= 15 && pad.power === 'discharging');
    el.classList.toggle('charging', pad.power === 'charging' || pad.power === 'full');
  }

  /*
   * A 30th Anniversary design's band across the top of Home (System ›
   * Appearance), as the PS5 places it: from the top left corner, 192rem wide
   * (its 1080p screen), behind the top bar and the tiles. Scrolling down to
   * the cards or Explore's widgets slides it up and fades it (css/home.css).
   */
  updateBanner() {
    const a = designBannerOn() ? designArt('header') : null;
    const b = this.banner;
    if (!a) {
      b.classList.remove('on');
      return;
    }
    const url = `url("${a.url}")`;
    if (b.dataset.url !== a.url) {
      // A new picture fades in once it has loaded.
      b.dataset.url = a.url;
      b.classList.remove('on');
      const img = new Image();
      img.onload = () => {
        if (b.dataset.url !== a.url) return;
        b.style.backgroundImage = url;
        b.style.setProperty('--ar', String(a.w / a.h));
        b.classList.add('on');
      };
      img.src = a.url;
    } else b.classList.add('on');
  }

  /** Clock/date before the top buttons (search, settings, profile) or after them, as chosen in Appearance. */
  applyClockPosition() {
    if (!this.tbRight) return;
    const before = state.settings.clockPosition === 'before';
    const order = before
      ? [this.clockEl, this.downloadsBtn, this.searchBtn, this.socialBtn, this.settingsBtn, this.profileBtn, this.batteryEl]
      : [this.downloadsBtn, this.searchBtn, this.socialBtn, this.settingsBtn, this.profileBtn, this.batteryEl, this.clockEl];
    for (const el of order) this.tbRight.append(el);
  }

  build() {
    // Each tab holds its name twice, plain and as when selected, in the same
    // spot: the tab is always as wide as the selected name (no resizing when
    // the selection moves), and the two cross-fade (see home.css).
    const tab = (id, name) =>
      h('button', { class: 'tb-tab fx', dataset: { tab: id }, 'aria-label': name }, h('span', { class: 'tb-tab-name', text: name }), h('span', { class: 'tb-tab-name sel', text: name, 'aria-hidden': 'true' }));
    this.tabs = HOME_TABS.map((id) => tab(id, t({ game: 'Games', apps: 'Apps', media: 'Media' }[id])));
    const fn = (cls, ic, title) => h('button', { class: `tb-icon fx ${cls}`, html: icon(ic), title: t(title) });
    // Downloads, console-style: only while a Steam/Epic download is under
    // way (updateDownloadsBtn), with its percent; opens the Downloads
    // screen. Hidden the rest of the time, out of the pad's way too.
    this.downloadsBtn = h('button', {
      class: 'tb-icon tb-downloads fx',
      title: t('Downloads'),
      hidden: true,
      html: `<span class="tb-dl-ring">${icon('download')}</span><span class="tb-dl-pct"></span>`,
    });
    this.searchBtn = fn('', 'tbSearch', 'Search');
    this.socialBtn = fn('', 'messages', 'Friends and Messages');
    this.settingsBtn = fn('', 'tbSettings', 'Settings');
    this.profileBtn = h('button', { class: 'tb-icon tb-profile fx', title: t('Profile') });
    // The controller's battery beside the profile/clock (updateBattery):
    // its level when the pad reports one (a DualShock 4 tells the helper
    // over HID even behind DS4Windows), a dash when a pad is connected but
    // reports none (Xbox emulation hides it), gone with no pad at all.
    this.batteryEl = h('div', { class: 'tb-battery', hidden: true });
    this.clockEl = h('div', { class: 'tb-clock', dataset: { clock: '' } });
    this.topItems = [...this.tabs, this.searchBtn, this.socialBtn, this.settingsBtn, this.profileBtn];
    this.downloadsShown = false;
    this.topNav = new FocusList(this.topItems);
    this.topNav.blur();
    for (const el of [...this.topItems, this.downloadsBtn]) {
      el.addEventListener('mouseenter', () => mouseActive() && this.focusZone('top', this.topItems.indexOf(el), true));
      el.addEventListener('click', () => {
        const i = this.topItems.indexOf(el);
        this.focusZone('top', i, true);
        this.activateTop(i);
      });
    }

    this.tbRight = h('div', { class: 'tb-right' });
    this.applyClockPosition();
    this.topbar = h('header', { class: 'topbar' }, h('nav', { class: 'tb-tabs' }, ...this.tabs), this.tbRight);

    this.carousel = h('div', { class: 'carousel' });
    this.titleEl = h('div', { class: 'tile-title' });
    this.carousel.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const now = performance.now();
        if (now - (this.lastWheel || 0) < 80) return;
        this.lastWheel = now;
        this.focusZone('carousel');
        this.moveSel((e.deltaY || e.deltaX) > 0 ? 1 : -1);
      },
      { passive: false }
    );

    const deep = (z) => z === 'cards' || z === 'widgets';
    this.hub = new HubPanel({
      onFocusRequest: (zone, i, how) => {
        // Hovering must not scroll the page between the hero and the cards.
        if (how === 'hover' && deep(zone) !== deep(this.zone)) return;
        this.focusZone(zone, i, true);
      },
      onWidgetFocus: (i, how) => {
        if (how === 'hover' && this.zone !== 'widgets') return;
        this.focusZone('widgets', i, true);
      },
      openView: (name, params) => this.router.open(name, params),
      openQuick: (id, tab) => this.router.quick && this.router.quick.openTo(id, tab),
      // Explore's Recently Played: its tile on Home, or its game hub when it isn't there.
      focusGame: (id) => {
        if (!this.focusGame(id)) this.router.open('hub', { id });
      },
      onDownloadsChanged: () => this.restoreFocusVisual(),
    });
    // Explore scrolled in (its widgets focused): its name top left, as on the PS5.
    this.exploreHead = h('div', { class: 'explore-head', html: `<span class="eh-icon">${icon('explore')}</span><span>${t('Explore')}</span>` });
    // A game's page scrolled in (its Play button or cards focused): its tile
    // small in the top-left corner with its name, as on the PS5 (syncHubDeep).
    this.gameHead = h('div', { class: 'game-head', 'aria-hidden': 'true' }, h('div', { class: 'gh-tile' }), h('span', { class: 'gh-name' }));

    // On the Game Library tile, as on the PS5: the library's own background
    // and, under the tile, its first covers where the library will have them
    // (11.2rem lower); Down goes in (enterLibrary).
    this.libBg = h('div', { class: 'home-libbg' });
    this.libPreview = h('div', { class: 'home-libpreview' });
    this.scroller = h('div', { class: 'home-scroller' }, this.carousel, this.titleEl, this.hub.el);
    this.banner = h('div', { class: 'home-banner' });
    this.sona = new SonaHost('home');
    this.el = h('section', { class: 'view home-view' }, this.libBg, this.banner, this.topbar, this.scroller, this.libPreview, this.exploreHead, this.gameHead, this.sona.el);
    this.el.addEventListener(
      'wheel',
      (e) => {
        if (this.carousel.contains(e.target)) return;
        const now = performance.now();
        if (now - (this.lastPageWheel || 0) < 350) return;
        this.lastPageWheel = now;
        const explore = this.items[this.sel]?.type === 'explore';
        if (explore) {
          if (e.deltaY > 0 && this.zone !== 'widgets') this.focusZone('widgets');
          else if (e.deltaY < 0 && this.zone === 'widgets') this.focusZone('carousel');
        } else if (e.deltaY > 0 && this.zone !== 'cards' && this.hub.hasCards()) this.focusZone('cards', 0);
        else if (e.deltaY < 0 && this.zone === 'cards') this.focusZone('actions', 0);
      },
      { passive: true }
    );
  }

  /* ---------------------------------------------------------------- */
  /* Data                                                              */
  /* ---------------------------------------------------------------- */

  buildItems() {
    const s = state.settings;
    const items = [];
    if (this.tab === 'game') {
      const list = homeGames('game');
      // Explore first, where Home starts (as on the PS5).
      items.push({ type: 'explore', key: 'explore' });
      // The Steam Store next to it, where the PS5 has PlayStation Store (when Steam is here).
      if ((state.info.steam || state.games.some((g) => g.source === 'steam')) && s.homeStore !== false) items.push({ type: 'store', key: 'store' });
      // The Epic store tile next to it. No featured art is fetched for it:
      // the store loads only when opened, to keep Home light on the CPU.
      if ((state.info.epic || state.games.some((g) => g.source === 'epic')) && s.homeEpicStore !== false) items.push({ type: 'epicstore', key: 'epicstore' });
      if (!state.games.length) items.push({ type: 'add', key: 'add' });
      for (const g of list) items.push({ type: 'game', key: `g:${g.id}`, game: g });
    } else if (this.tab === 'apps') {
      const list = homeGames('app');
      for (const g of list) items.push({ type: 'game', key: `g:${g.id}`, game: g });
      if (!list.length) items.push({ type: 'apps-empty', key: 'apps-empty' });
    } else {
      const list = homeGames('media');
      if (sys.media && sys.media.active) items.push({ type: 'nowplaying', key: 'nowplaying' });
      for (const g of list) items.push({ type: 'game', key: `g:${g.id}`, game: g });
      if (!list.length && !items.length) items.push({ type: 'media-empty', key: 'media-empty' });
    }
    items.push({ type: 'library', key: 'library' });
    return items;
  }

  defaultIndex(items) {
    const i = items.findIndex((it) => it.type === 'explore' || it.type === 'game' || it.type === 'add' || it.type === 'media-empty' || it.type === 'apps-empty' || it.type === 'nowplaying');
    return i >= 0 ? i : 0;
  }

  refresh(force = false, { selectedKey = null, instantLayout = false } = {}) {
    const prevKey = selectedKey ?? this.items[this.sel]?.key;
    const items = this.buildItems();
    const sig =
      items.map((i) => `${i.key}|${i.game ? `${i.game.artVersion}|${i.game.name}|${isRunning(i.game)}` : ''}`).join(',') +
      state.settings.tileStyle +
      (this.tab === 'media' && sys.media && sys.media.active ? `|${sys.media.app}|${sys.media.key}|${sys.artKey}` : '');
    // The library preview follows the games (a new sort, artwork).
    if (this.items[this.sel]?.type === 'library') this.renderLibraryPreview();
    if (!force && sig === this.sig) {
      // Keep game objects current even when Explore or Library has focus.
      // Preserve special tile identity for the pending Store preview.
      this.items = items.map((item, i) => item.game ? item : this.items[i]);
      // Data may still have changed (playtime etc.) — refresh hub quietly.
      const cur = this.items[this.sel];
      if (cur && cur.game) {
        const g = cur.game;
        const hubSig = JSON.stringify([g.name, g.meta, g.art, g.artVersion, g.playtime, g.steamPlaytime, g.lastPlayed, g.steamLastPlayed, g.launchCount, g.favorite, isRunning(g)]);
        if (hubSig !== this.hubSig) {
          this.hubSig = hubSig;
          this.hub.setItem(cur, { animate: false });
          this.restoreFocusVisual();
        }
      }
      return;
    }
    this.sig = sig;
    this.items = items;
    let idx = items.findIndex((i) => i.key === prevKey);
    if (idx < 0) idx = this.defaultIndex(items);
    this.sel = idx;
    this.renderTiles();
    this.layout(instantLayout);
    this.updateTitle(false);
    const cur = this.items[this.sel];
    this.hub.setItem(cur, { animate: cur && cur.key !== this.hubKey });
    if (cur) {
      this.sona.setContext(cur.type === 'game' && this.tab !== 'game' ? 'app' : cur.type, cur.type === 'game' && this.tab === 'game' && cur.game ? cur.game.name : null);
    }
    this.hubKey = cur && cur.key;
    if (this.zone === 'cards' && !this.hub.hasCards()) this.zone = 'actions';
    this.syncLibrary();
    this.restoreFocusVisual();
    this.updateHeroSoon();
    // The logos of the games on Home, decoded ahead (selecting one then doesn't wait for it).
    warmLogos(this.items.filter((i) => i.game).map((i) => artUrl(i.game, 'logo')));
    this.warmTiles();
    this.profileBtn.innerHTML = `${avatarHtml('tb-avatar')}<i class="tb-online"></i>`;
  }

  renderTiles() {
    const keep = new Map();
    const frag = document.createDocumentFragment();
    this.items.forEach((it, i) => {
      const sig = it.game
        ? `${it.game.artVersion}|${it.game.name}|${state.settings.tileStyle}|${isRunning(it.game)}`
        : it.type === 'nowplaying'
          ? `np|${sys.artKey}`
          : it.type;
      let el = this.tileEls.get(it.key);
      if (!el || el._sig !== sig) {
        const art =
          it.type === 'game'
            ? tileArt(it.game)
            : it.type === 'nowplaying'
              ? sys.art
                ? h('div', { class: 'tile-art cover' }, h('img', { class: 'ta-img', src: sys.art, alt: '' }))
                : specialArt('media')
              : specialArt(it.type === 'media-empty' ? 'media' : it.type === 'apps-empty' ? 'add' : it.type);
        const inner = h('div', { class: 'tile-inner' }, art);
        el = h('div', { class: `tile tile-${it.type} fx` }, inner);
        if (it.game && isRunning(it.game)) el.append(h('div', { class: 'tile-running' }));
        if (it.game && (it.game.steamAppId || it.game.source === 'epic')) el.append(tileDownload(it.game));
        el._sig = sig;
        el.addEventListener('mouseenter', () => {
          if (mouseActive() && el._index === this.sel) this.focusZone('carousel', null, true);
        });
        el.addEventListener('click', () => this.onTileClick(el));
      }
      el._index = i;
      // Media updates can rebuild this row during tab entry. Keep an existing
      // tile's stagger intact; new tiles start relative to the current selection.
      if (!this.carousel.classList.contains('tab-in') || !el.style.getPropertyValue('--i')) {
        el.style.setProperty('--i', Math.abs(i - this.sel));
      }
      keep.set(it.key, el);
      frag.append(el);
    });
    this.carousel.innerHTML = '';
    this.carousel.append(frag);
    this.tileEls = keep;
  }

  /**
   * The art of tiles off the edge of the screen, loaded and decoded in idle
   * time. Otherwise the first scroll onto one (after start-up) decoded it while
   * the frame waited: a 150-200 ms hitch on that game (hitches.log).
   */
  warmTiles() {
    const imgs = [...this.carousel.querySelectorAll('.tile-art img')].filter((img) => !img._warm);
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 50));
    const next = () => {
      if (state.asleep || document.hidden) return;
      const img = imgs.shift();
      if (!img) return;
      img._warm = true;
      img.loading = 'eager';
      img
        .decode()
        .catch(() => {})
        .finally(() => idle(next));
    };
    idle(next);
  }

  onTileClick(el) {
    const i = el._index;
    if (i === this.sel && this.zone === 'carousel') {
      this.activateTile();
      return;
    }
    this.focusZone('carousel', null, true);
    this.select(i);
  }

  layout(instant = false) {
    const g = geom();
    this.items.forEach((it, i) => {
      const el = this.tileEls.get(it.key);
      if (!el) return;
      if (instant) el.style.transition = 'none';
      let x;
      let s = g.small / BIG;
      if (i === this.sel) {
        x = g.anchor;
        s = g.big / BIG;
      } else if (i > this.sel) x = g.anchor + g.big + g.selGap + (i - this.sel - 1) * (g.small + g.gap);
      else x = g.anchor - g.selGap - g.small - (this.sel - i - 1) * (g.small + g.gap);
      const y = isXboxMode() ? g.big - (i === this.sel ? g.big : g.small) : 0;
      el.style.transform = `translate3d(${x}rem,${y}rem,0) scale(${s})`;
      el.classList.toggle('sel', i === this.sel);
      el.classList.toggle('off', x < -g.small || x > 260);
      el.classList.toggle('before', i < this.sel);
    });
    if (instant) {
      // Commit final positions before playing the shared tab-entry animation.
      void this.carousel.offsetWidth;
      this.tileEls.forEach((el) => (el.style.transition = ''));
    }
  }

  updateTitle(animate = true) {
    const it = this.items[this.sel];
    let html = '';
    if (it) {
      // A game: its name alone, as on the PS5 (no store tag).
      // Where it's from, after its name.
      if (it.type === 'game') html = `<span class="tt-name"></span><span class="badge">${sourceLabel(it.game)}</span>`;
      else if (it.type === 'nowplaying') html = `<span class="badge">${t('NOW PLAYING')}</span><span class="tt-name"></span>`;
      else html = '<span class="tt-name"></span>';
    }
    this.titleEl.innerHTML = html;
    const nameEl = this.titleEl.querySelector('.tt-name');
    if (nameEl) {
      nameEl.textContent =
        it.type === 'game'
          ? it.game.name
          : it.type === 'nowplaying'
            ? appName(sys.media && sys.media.app)
            : t({ library: isXboxMode() ? 'My Games and Apps' : 'Game Library', explore: 'Explore', store: 'Steam Store', epicstore: 'Epic Games Store', add: 'Add Games', 'media-empty': 'Media', 'apps-empty': 'Apps' }[it.type] || '');
    }
    if (animate) replayClass(this.titleEl, 'swap');
  }

  updateHero() {
    if (!this.active) return;
    const it = this.items[this.sel];
    const dir = this.heroDir;
    this.heroDir = 0;
    themeFocus(it && it.type === 'game' ? it.game : null);
    setThemeFxGame(it && it.type === 'game' ? it.game : null);
    if (it && it.type === 'nowplaying') {
      heroBg.set(sys.art, { blur: true, dir });
      return;
    }
    // A game theme's official key art stands behind Home's non-game tiles,
    // like a PS4 theme, with the same Background Motion drift a selected
    // game's hero gets (Edley: the zoom worked on games, not Home).
    // A selected game's own hero still wins below. The user's own Home
    // Background (Appearance) stands in the theme art's place, effect over it.
    const customArt = customBackgroundArt();
    const themeArt = customArt || gameThemeArt();
    const fit = customArt ? backgroundFit() : null;
    if (themeArt && (!it || it.type !== 'game')) {
      heroBg.set(themeArt, { dir, fit: themeArt === customArt ? fit : null });
      return;
    }
    // Explore: the PS5's Welcome Hub background chosen in Settings (when this copy has them).
    // A still picture drifts with Background Motion; a video already moves.
    const ex = it && it.type === 'explore' ? exploreBackground(state.settings.exploreBackground) : null;
    if (ex) {
      heroBg.set(ex.url, { video: ex.video, poster: ex.poster, still: !!ex.video, dir });
      return;
    }
    // Without one: the welcome screen's light and particles, not the theme's waves.
    if (it && it.type === 'explore') {
      heroBg.stage(true);
      return;
    }
    // The Steam Store: its first featured game's art (streamed from Steam), as the PS5's store tile shows a promotion.
    if (it && it.type === 'store') {
      heroBg.set(null, { dir });
      storeFeatured().then((list) => {
        const url = heroOf(list[0]);
        if (url && this.active && this.items[this.sel] === it) heroBg.set(url, { dir });
      });
      return;
    }
    const hero = it && it.type === 'game' ? heroArt(it.game) : { url: null, fallback: null };
    heroBg.set(hero.url || themeArt, { dir, fallback: hero.url ? hero.fallback : null, fit: !hero.url && themeArt === customArt ? fit : null });
  }

  /* ---------------------------------------------------------------- */
  /* Focus                                                             */
  /* ---------------------------------------------------------------- */

  select(i, { sound = true } = {}) {
    if (i < 0 || i >= this.items.length || i === this.sel) return false;
    this.heroDir = i > this.sel ? 1 : -1;
    this.sel = i;
    this.selByTab[this.tab] = this.items[i].key;
    if (sound) sfx.move();
    this.layout();
    this.updateTitle();
    const cur = this.items[i];
    setThemeFxGame(cur && cur.type === 'game' ? cur.game : null);
    this.hub.setItem(cur);
    this.sona.setContext(cur.type === 'game' && this.tab !== 'game' ? 'app' : cur.type, cur.type === 'game' && this.tab === 'game' && cur.game ? cur.game.name : null);
    this.hubKey = cur.key;
    this.syncLibrary();
    this.restoreFocusVisual();
    // The PS5 starts the swap with the move; quick moves after it wait for a pause.
    const now = performance.now();
    if (now - this.lastSelAt > 250) this.updateHero();
    else this.updateHeroSoon();
    this.lastSelAt = now;
    return true;
  }

  /** On the Game Library tile: its preview (see build). */
  syncLibrary() {
    const on = this.items[this.sel]?.type === 'library';
    if (on) this.renderLibraryPreview();
    this.el.classList.toggle('lib-on', on);
  }

  renderLibraryPreview() {
    const lib = this.router.views.library;
    if (!lib || !lib.preview) return;
    const p = lib.preview(10);
    const sig = `${p.total}|${p.sort}|${state.settings.tileStyle}|` + p.games.map((g) => `${g.id}:${g.artVersion}`).join(',');
    if (sig === this.previewSig) return;
    this.previewSig = sig;
    this.libPreview.replaceChildren(
      h('div', { class: 'lib-count' }, h('span', { class: 'lc-all', text: t('All: {n}', { n: p.total }) }), h('span', { class: 'lc-sort', text: t('Sort by: {sort}', { sort: t(p.sort) }) })),
      ...p.games.map((g) => h('div', { class: 'lib-tile' }, h('div', { class: 'lt-art' }, tileArt(g))))
    );
    this.libPreview.style.display = p.total ? '' : 'none';
  }

  /** Down (or ✕) on the Game Library tile: into the library, its covers sliding up into place. */
  enterLibrary(by = 'confirm') {
    const tile = this.tileEls.get('library');
    const inner = tile && (tile.querySelector('.tile-inner') || tile);
    const name = this.titleEl.querySelector('.tt-name');
    // Down sounds as any move down; ✕ as a choice.
    if (by === 'down') sfx.move();
    else sfx.select();
    this.router.open('library', {
      tab: 'game',
      morph: true,
      fromHome: { tile: inner ? inner.getBoundingClientRect() : null, title: name ? name.getBoundingClientRect() : null },
    });
  }

  moveSel(d) {
    if (!this.select(this.sel + d)) {
      sfx.bump();
      rumble(0.3, 40, { ui: true });
      const el = this.tileEls.get(this.items[this.sel]?.key);
      // Edge feedback moves the outer tile; inner entry/press animations keep running.
      bump(el, d < 0 ? 'left' : 'right');
    }
  }

  focusZone(zone, index = null, fromMouse = false) {
    if (zone === 'cards' && !this.hub.hasCards()) return;
    if (zone === 'widgets' && !this.hub.explore) return;
    const changed = zone !== this.zone;
    this.zone = zone;
    if (zone === 'top' && index !== null) this.topNav.set(index, { silent: true });
    if (zone === 'actions' && index !== null) this.hub.actions.set(index);
    if (zone === 'cards' && index !== null) this.hub.cardNav.set(index);
    if (zone === 'widgets' && index !== null) this.hub.explore.set(index);
    if (zone === 'xbox' && index !== null) this.xboxShortcut = index;
    if (changed && !fromMouse) sfx.move();
    this.restoreFocusVisual();
  }

  restoreFocusVisual() {
    const z = this.zone;
    this.topNav.blur();
    this.hub.actions.blur();
    this.hub.cardNav.blur();
    if (this.hub.explore) this.hub.explore.blur();
    this.tileEls.forEach((el) => el.classList.remove('focused'));
    if (z === 'top') this.topNav.refocus();
    else if (z === 'carousel') {
      const el = this.tileEls.get(this.items[this.sel]?.key);
      if (el) el.classList.add('focused');
    } else if (z === 'actions') this.hub.actions.refocus();
    else if (z === 'cards') this.hub.cardNav.refocus();
    else if (z === 'widgets' && this.hub.explore) this.hub.explore.refocus();
    focusXboxShortcut(z === 'xbox' ? this.xboxShortcut || 0 : -1);

    this.syncHubDeep(z);
    this.el.classList.toggle('scrolled', z === 'cards');
    this.el.classList.toggle('explore-deep', z === 'widgets');
    this.sona.setDeep(z === 'widgets' || z === 'cards' || (isXboxMode() && z === 'actions'));
    this.syncTop();
    if (z !== 'widgets' && this.hub.explore) this.hub.explore.reset();
    heroBg.deep(z === 'cards');
    this.tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === this.tab));
  }

  /**
   * Down from a tile to its Play button, as on the PS5 (its video of it,
   * 2026-12-04): the tile shrinks into the top-left corner (8rem, 4.8rem in)
   * with its name beside it, while the top bar and the other tiles go up and
   * out and the page rises 15rem (css/home.css .hub-deep). All on the PS5's
   * default move, 0.3 s Blast. Back up, the same in reverse. The tile and the
   * name are copies that fly; the real ones stay hidden meanwhile.
   */
  syncHubDeep(z) {
    const it = this.items[this.sel];
    const want = (z === 'actions' || z === 'cards') && !!it && it.type !== 'explore' && it.type !== 'library' && it.type !== 'store';
    const was = this.el.classList.contains('hub-deep');
    if (want === was) return;
    const [ghTile, ghName] = this.gameHead.children;
    const moving = this.active && !document.body.classList.contains('reduce-motion');
    if (want) {
      const tile = this.tileEls.get(it.key);
      const inner = tile && tile.querySelector('.tile-inner');
      const name = this.titleEl.querySelector('.tt-name');
      const copy = inner ? inner.cloneNode(true) : null;
      // Composite tile art is drawn on canvases, which cloneNode leaves blank.
      if (copy) {
        const src = inner.querySelectorAll('canvas');
        copy.querySelectorAll('canvas').forEach((cv, i) => {
          try { cv.getContext('2d').drawImage(src[i], 0, 0); } catch { /* tainted or empty */ }
        });
      }
      ghTile.replaceChildren(...(copy ? [copy] : []));
      ghName.textContent = name ? name.textContent : '';
      // Where they start: measured now, before anything moves (and kept for the way back).
      this.deepFrom = { tile: inner && inner.getBoundingClientRect(), name: name && name.getBoundingClientRect() };
      this.el.classList.add('hub-deep');
      if (moving) this.flyHead(false);
    } else {
      this.el.classList.remove('hub-deep');
      if (moving && this.deepFrom) this.flyHead(true);
    }
  }

  /** The copies between the tile's place (from) and the corner; back: the other way. */
  flyHead(back) {
    const [ghTile, ghName] = this.gameHead.children;
    const css = getComputedStyle(document.documentElement);
    const easing = css.getPropertyValue('--ease-out').trim() || 'ease-out';
    const duration = 300 * (parseFloat(css.getPropertyValue('--spd')) || 1);
    [ghTile, ghName].forEach((el) => el.getAnimations().forEach((a) => a.cancel()));
    const token = (this.flyToken = (this.flyToken || 0) + 1);
    this.el.classList.remove('gh-flying');
    const { tile, name } = this.deepFrom;
    const anims = [];
    const play = (el, from) => {
      const frames = [{ transform: from }, { transform: getComputedStyle(el).transform }];
      anims.push(el.animate(back ? frames.reverse() : frames, { duration, easing, fill: back ? 'forwards' : 'none' }));
    };
    if (tile && tile.width) {
      const r = ghTile.getBoundingClientRect();
      play(ghTile, `translate(${tile.left - r.left}px, ${tile.top - r.top}px) scale(${tile.width / ghTile.offsetWidth})`);
    }
    if (name && name.width) {
      const r = ghName.getBoundingClientRect();
      play(ghName, `translate(${name.left - r.left}px, ${name.top + name.height / 2 - (r.top + r.height / 2)}px)`);
    }
    if (!back) return;
    // The way back: the copies stay up until they land, then the real tile shows.
    this.el.classList.add('gh-flying');
    Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(() => {
      if (token !== this.flyToken) return;
      this.el.classList.remove('gh-flying');
      anims.forEach((a) => a.cancel());
    });
  }

  switchTab(tab) {
    if (tab === this.tab) return;
    this.selByTab[this.tab] = this.items[this.sel]?.key;
    this.tab = tab;
    sfx.tab();
    this.syncMediaWatch();
    if (tab === 'media' && !sys.media) pollMedia();
    this.carousel.classList.add('switching');
    this.titleEl.classList.add('switching');
    clearTimeout(this.switchTimer);
    this.switchTimer = setTimeout(() => {
      this.switchTimer = 0;
      if (this.tab !== tab) return;
      this.sig = null;
      const want = this.selByTab[tab];
      this.items = [];
      this.refresh(true, { selectedKey: want, instantLayout: true });
      this.carousel.classList.remove('switching');
      this.titleEl.classList.remove('switching');
      // Stagger outward from the restored selection, not the start of the library.
      // Snapshot the order here so moving selection mid-animation cannot retime it.
      this.items.forEach((it, i) => {
        this.tileEls.get(it.key)?.style.setProperty('--i', Math.abs(i - this.sel));
      });
      replayClass(this.carousel, 'tab-in');
    }, 170);
  }

  /** The top-bar Downloads button: there only while something downloads. */
  updateDownloadsBtn() {
    const btn = this.downloadsBtn;
    if (!btn) return;
    const items = (state.downloads.items || []).filter((d) => ['downloading', 'installing', 'starting', 'queued'].includes(d.status));
    const d = items.find((x) => x.status === 'downloading' || x.status === 'installing') || items[0];
    const shown = !!d;
    if (shown) {
      this.downloadsAppid = d.appid;
      const pct = d.total > 0 ? Math.floor(progressOf(d) * 100) : null;
      btn.querySelector('.tb-dl-pct').textContent = pct === null ? '' : `${pct}%`;
      btn.style.setProperty('--dl-p', String(pct === null ? 0 : pct));
      btn.classList.toggle('pulse', d.status === 'downloading' || d.status === 'installing');
    }
    if (shown === this.downloadsShown) return;
    this.downloadsShown = shown;
    btn.hidden = !shown;
    // In and out of the pad's top row with it, keeping focus where it was.
    const focusedEl = this.topItems[this.topNav.index];
    this.topItems = shown
      ? [...this.tabs, btn, this.searchBtn, this.socialBtn, this.settingsBtn, this.profileBtn]
      : [...this.tabs, this.searchBtn, this.socialBtn, this.settingsBtn, this.profileBtn];
    const idx = Math.max(0, this.topItems.indexOf(focusedEl));
    this.topNav.setItems(this.topItems, idx);
    if (this.zone !== 'top') this.topNav.blur();
  }

  activateTop(i) {
    const el = this.topItems[i];
    if (el.dataset.tab) return this.switchTab(el.dataset.tab);
    sfx.select();
    if (el === this.downloadsBtn) this.router.open('downloads', this.downloadsAppid ? { appid: this.downloadsAppid } : {});
    else if (el === this.searchBtn) this.router.openSearch();
    else if (el === this.socialBtn)
      openSocial({ openSettings: (section) => this.router.open('settings', { category: 'users', section }) });
    else if (el === this.settingsBtn) this.router.open('settings');
    else if (el === this.profileBtn) this.profileMenu();
  }

  /** The PS5's profile menu: under the avatar, its right edge at the clock's, the name on top. */
  profileMenu() {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
    const view = this.el.getBoundingClientRect();
    optionsMenu({
      title: state.settings.profileName || 'Player',
      look: 'profile',
      anchor: this.profileBtn,
      // Where the PS5's Home puts it: 118.8rem across, 12.6rem down, 65.2rem wide.
      at: { right: view.left + 184 * rem, top: view.top + 12.6 * rem },
      // In the PS5's order: Profile, Switch User, then Log Out last (here: Exit
      // Launcher). Its Online Status and Trophies have nothing to show here;
      // the launcher's own window options sit before the last one.
      items: [
        { label: 'Profile', icon: 'psUser', run: () => this.router.open('settings', { category: 'users' }) },
        { label: 'Switch User', icon: 'user', run: () => emit('switch-user') },
        { label: state.window.fullscreen ? 'Switch to Window' : 'Switch to Full Screen', icon: state.window.fullscreen ? 'windowed' : 'maximize', run: () => api.windowAction('toggleFullscreen') },
        { label: 'Minimize Launcher', icon: 'minimize', run: () => api.windowAction('minimize') },
        {
          label: 'Exit Launcher',
          icon: 'logout',
          run: askExit,
        },
      ],
    });
  }

  activateTile() {
    const it = this.items[this.sel];
    if (!it) return;
    const el = this.tileEls.get(it.key);
    const inner = el?.firstElementChild;
    replayClass(inner, 'press');
    // A game: what its main button says (Play, Continue, or Update when one is waiting).
    // Started from its cover: the launch screen comes out of the cover.
    if (it.type === 'game') this.hub.item && this.hub.item.key === it.key ? this.hub.activateAction(0, el) : launchGame(it.game, { from: el });
    else if (it.type === 'library') this.enterLibrary();
    else if (it.type === 'store') {
      sfx.select();
      this.router.open('store');
    } else if (it.type === 'epicstore') {
      sfx.select();
      this.router.open('epicstore');
    } else if (it.type === 'media-empty') {
      sfx.select();
      this.router.open('library', { tab: 'media' });
    } else if (it.type === 'apps-empty') {
      sfx.select();
      this.router.open('library', { tab: 'app' });
    } else if (it.type === 'explore') {
      this.focusZone('widgets');
    } else if (it.type === 'add') {
      sfx.select();
      addGameFolder();
    }
  }

  /** Bring a specific game into focus (used by search / library). */
  focusGame(id) {
    const idx = this.items.findIndex((i) => i.game && i.game.id === id);
    if (idx >= 0) {
      this.zone = 'carousel';
      this.select(idx, { sound: false });
      return true;
    }
    return false;
  }

  /* ---------------------------------------------------------------- */
  /* Input                                                             */
  /* ---------------------------------------------------------------- */

  handle(action) {
    this.sona.activity();
    // The avatar's direct commands (LT/RT spin, X wave, Y play) whenever
    // he is on screen; those buttons do nothing else here, and every
    // other press falls through to Home.
    if (this.sona.handleAction(action)) return true;
    // On Explore's widgets L1 / R1 belong to them (the storage widget's drives).
    if ((action === 'l1' || action === 'r1') && this.zone === 'widgets') {
      if (!this.hub.explore.shoulder(action === 'l1' ? -1 : 1)) sfx.bump();
      return true;
    }
    // Not while Games / Media itself has the focus: there ✕ chooses one (PS5).
    if ((action === 'l1' || action === 'r1') && this.zone === 'top' && this.topItems[this.topNav.index]?.dataset.tab) return true;
    if (action === 'l1' || action === 'r1') {
      const next = adjacentHomeTab(this.tab, action === 'l1' ? -1 : 1);
      if (next === this.tab) sfx.bump();
      else this.switchTab(next);
      return true;
    }
    if (action === 'search') return this.router.openSearch(), true;

    switch (this.zone) {
      case 'top':
        return this.handleTop(action);
      case 'carousel':
        return this.handleCarousel(action);
      case 'actions':
        return this.handleActions(action);
      case 'cards':
        return this.handleCards(action);
      case 'widgets':
        return this.handleWidgets(action);
      case 'xbox':
        return this.handleXboxShortcuts(action);
    }
    return false;
  }

  /** Explore's widgets: around the grid; up off its top row goes back to the tiles. */
  handleWidgets(action) {
    const ex = this.hub.explore;
    if (ex.customizing) {
      if (action === 'left' || action === 'up') ex.moveCustom(-1);
      else if (action === 'right' || action === 'down') ex.moveCustom(1);
      else if (action === 'confirm' || action === 'back' || action === 'options') ex.exitCustomize();
      else return false;
      return true;
    }
    switch (action) {
      case 'left':
      case 'right':
      case 'down':
        if (ex.move(action)) sfx.move();
        else sfx.bump();
        break;
      case 'up':
        if (ex.move('up')) sfx.move();
        else if (isXboxMode()) this.focusZone('xbox', this.xboxShortcut || 0);
        else this.focusZone('carousel');
        break;
      case 'back':
        sfx.back();
        this.focusZone('carousel');
        break;
      case 'confirm':
        ex.activate();
        break;
      case 'options':
        ex.options();
        break;
      default:
        return false;
    }
    return true;
  }

  /** Xbox Home's shortcut cards under the tiles. */
  handleXboxShortcuts(action) {
    switch (action) {
      case 'left':
      case 'right': {
        const next = (this.xboxShortcut || 0) + (action === 'left' ? -1 : 1);
        if (next < 0 || next >= XBOX_SHORTCUTS.length) sfx.bump();
        else {
          this.xboxShortcut = next;
          sfx.move();
          this.restoreFocusVisual();
        }
        break;
      }
      case 'up':
      case 'back':
        if (action === 'back') sfx.back();
        this.focusZone('carousel');
        break;
      case 'down': {
        const type = this.items[this.sel]?.type;
        if (type === 'explore') this.focusZone('widgets');
        else if (type === 'library' || type === 'store' || type === 'epicstore') sfx.bump();
        else this.focusZone('actions', 0);
        break;
      }
      case 'confirm':
        this.activateXboxShortcut(XBOX_SHORTCUTS[this.xboxShortcut || 0]);
        break;
      default:
        return false;
    }
    return true;
  }

  activateXboxShortcut(id) {
    sfx.select();
    if (id === 'library') this.router.open('library', { tab: 'game' });
    else if (id === 'store') this.router.open('store');
    else if (id === 'news') {
      const i = this.items.findIndex((it) => it.type === 'explore');
      if (i >= 0) {
        this.select(i, { sound: false });
        this.focusZone('widgets');
      } else this.router.open('store');
    } else if (id === 'social')
      openSocial({ openSettings: (section) => this.router.open('settings', { category: 'users', section }) });
    else if (id === 'personalize') this.router.open('settings', { category: 'appearance' });
  }

  handleTop(action) {
    if (action === 'left' || action === 'right') {
      if (this.topNav.move(action === 'left' ? -1 : 1)) sfx.move();
      else sfx.bump();
    } else if (action === 'down' || action === 'back') {
      if (action === 'back') sfx.back();
      this.focusZone('carousel');
    } else if (action === 'confirm') {
      this.activateTop(this.topNav.index);
    } else if (action === 'up') sfx.bump();
    return true;
  }

  handleCarousel(action) {
    switch (action) {
      case 'left':
        this.moveSel(-1);
        break;
      case 'right':
        this.moveSel(1);
        break;
      case 'up': {
        if (isXboxMode()) {
          // Xbox: up lands on the top-centre icons (search first).
          const target = this.searchBtn || this.topItems[0];
          this.topNav.set(Math.max(0, this.topItems.indexOf(target)), { silent: true });
          this.focusZone('top');
          break;
        }
        // Up lands on the current tab.
        const target = this.tabs.find((tab) => tab.dataset.tab === this.tab) || this.tabs[0];
        this.topNav.set(Math.max(0, this.topItems.indexOf(target)), { silent: true });
        this.focusZone('top');
      }
        break;
      case 'down':
        if (isXboxMode()) this.focusZone('xbox', this.xboxShortcut || 0);
        else if (this.items[this.sel]?.type === 'explore') this.focusZone('widgets');
        else if (this.items[this.sel]?.type === 'library') this.enterLibrary('down');
        else if (this.items[this.sel]?.type === 'store') this.activateTile();
        else this.focusZone('actions', 0);
        break;
      case 'confirm':
        this.activateTile();
        break;
      case 'options': {
        const it = this.items[this.sel];
        if (it && it.type === 'game') gameOptions(it.game, this.tileEls.get(it.key));
        break;
      }
      case 'back': {
        const first = this.defaultIndex(this.items);
        if (this.sel !== first) {
          sfx.back();
          this.select(first, { sound: false });
        }
        break;
      }
      default:
        return false;
    }
    return true;
  }

  handleActions(action) {
    switch (action) {
      case 'left':
      case 'right':
        if (this.hub.actions.move(action === 'left' ? -1 : 1)) sfx.move();
        else sfx.bump();
        break;
      case 'up':
        if (isXboxMode()) this.focusZone('xbox', this.xboxShortcut || 0);
        else this.focusZone('carousel');
        break;
      case 'back':
        sfx.back();
        this.focusZone('carousel');
        break;
      case 'down':
        if (this.hub.hasCards()) this.focusZone('cards', 0);
        else sfx.bump();
        break;
      case 'confirm':
        this.hub.activateAction(this.hub.actions.index);
        break;
      case 'options': {
        const it = this.items[this.sel];
        if (it && it.type === 'game') gameOptions(it.game, this.hub.actions.current);
        break;
      }
      default:
        return false;
    }
    return true;
  }

  handleCards(action) {
    switch (action) {
      case 'left':
      case 'right':
        if (this.hub.cardNav.move(action === 'left' ? -1 : 1)) sfx.move();
        else sfx.bump();
        break;
      case 'up':
        this.focusZone('actions', 0);
        break;
      case 'back':
        sfx.back();
        this.focusZone('carousel');
        break;
      case 'confirm':
        sfx.select();
        this.hub.activateCard(this.hub.cardNav.index);
        break;
      case 'down':
        sfx.bump();
        break;
      default:
        return false;
    }
    return true;
  }

  /* ---------------------------------------------------------------- */

  syncMediaWatch() {
    const want = this.active && this.tab === 'media' && !state.asleep;
    if (want && !this.unwatch) this.unwatch = watchMedia();
    if (!want && this.unwatch) {
      this.unwatch();
      this.unwatch = null;
    }
    if (want && !this.mediaTick) {
      this.mediaTick = setInterval(() => this.active && this.tab === 'media' && !state.asleep && this.hub.tickNowPlaying(), 500);
    } else if (!want && this.mediaTick) {
      clearInterval(this.mediaTick);
      this.mediaTick = null;
    }
  }

  /** Home showing at its top row: the pop-ups move down under the clock (overlays.css body.home-top). */
  syncTop() {
    document.body.classList.toggle('home-top', !!this.active && !this.el.classList.contains('scrolled') && !this.el.classList.contains('explore-deep'));
  }

  show(params = {}) {
    // Back from the library by its tabs (library.js exitToHome): it hands over in place.
    if (params.fromLibrary) {
      this.el.classList.add('from-library');
      clearTimeout(this.fromLibTimer);
      this.fromLibTimer = setTimeout(() => this.el.classList.remove('from-library', 'anim-back-in'), 500);
    }
    this.active = true;
    this.updateDownloadsBtn(); // gone again once the download has finished
    this.sona.sync();
    this.syncTop();
    this.syncMediaWatch();
    if (!this.items.length) this.refresh(true);
    this.layout(true);
    if (params.focusGame) this.focusGame(params.focusGame);
    this.previewSig = null;
    this.syncLibrary();
    this.restoreFocusVisual();
    this.updateHero();
  }

  hide() {
    this.active = false;
    this.sona.teardown();
    this.syncTop();
    this.syncMediaWatch();
    heroBg.deep(false);
    themeFocus(null);
    setThemeFxGame(null);
  }

  /**
   * The PS5's Home build-in after logging in, over the boot stage: NPXS40002's
   * startup animation (its useAnimationReducer, read from the Home app's
   * Hermes bytecode), springs from rest:
   *   0 ms: the row (its "switcher") slides in from a screen width to the
   *     right, its opacity on the same spring, and its tiles grow from nothing
   *     about their middles, 30 ms apart (Animated.stagger), all SLOWER. The
   *     tiles are all small, the row (168 − 106) / 2 px lower. psfx_open_home.
   *   600 ms: 'finished'. The focus (the selected tile grows), the hero (the
   *     BG layer's CrossFade, 300 ms, p = 1 − (1 − t)², as the PS5 video
   *     measures), the row up into place, the top bar ("system") down from
   *     20 px above as it fades in: SLOW.
   *   933 ms: the selected tile's title fades in (SLOW).
   *   1450 ms: the hub up from 20 px below as it fades in (SLOW). Its
   *     onAnimationEnd lets notifications through again (SUPPRESS_OFF).
   * Resolves at 'finished', when the screen takes input.
   * shown: the row's first frame (Home's music starts with open_home).
   * settled: the 1450 ms step (the battery pop-up and the like may show).
   */
  async playBootIntro(stage, { quiet = false, shown = () => {}, settled = () => {} } = {}) {
    const bootGen = (this.bootGen = (this.bootGen || 0) + 1);
    const el = this.el;
    const car = this.carousel;
    const reduce = document.body.classList.contains('reduce-motion');
    const slow = SPRING_SLOW;
    const slower = SPRING_SLOWER;
    el.style.setProperty('--boot-slow', slow.ease);
    el.style.setProperty('--boot-slow-dur', `${slow.dur}s`);
    el.classList.add('boot-in');
    document.body.classList.remove('booting');
    emit('clock');
    const remPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
    const wide = car.getBoundingClientRect().width || innerWidth;
    const g = geom();
    const k = g.small / BIG;
    const rowX = (i) => g.anchor + (i - this.sel) * (g.small + g.gap);
    const tiles = this.items.map((it, i) => [i, this.tileEls.get(it.key)]).filter(([, t]) => t);
    // open_home and Home's music together as the row shows (the user,
    // 2026-12-05; the PS5 plays open_home as the animation starts).
    const first = new AbortController();
    const show = () => {
      if (first.signal.aborted) return;
      first.abort();
      if (!quiet) sfx.home();
      shown();
    };

    if (reduce) show();
    else {
      // From: a screen width to the right, see-through, lower, each tile shrunk to nothing.
      car.style.transition = 'none';
      car.style.transform = `translateX(${wide}px)`;
      car.style.translate = `0 ${(g.big - g.small) / 2}rem`;
      car.style.opacity = '0';
      tiles.forEach(([i, t]) => {
        const x = rowX(i);
        t.style.transition = 'none';
        t.style.transform = `translate3d(${x + g.small / 2}rem, ${g.small / 2}rem, 0) scale(0)`;
        t.classList.remove('sel');
        t.classList.toggle('off', x < -g.small || x > 260);
      });
      void car.offsetWidth;
      // (The row's own fade: its tiles' transitions bubble up too.)
      car.addEventListener('transitionstart', (e) => e.target === car && e.propertyName === 'opacity' && show(), { signal: first.signal });
      setTimeout(show, 200);
      car.style.transition = `transform ${slower.dur}s ${slower.ease}, opacity ${slower.dur}s ${slower.ease}, translate ${slow.dur}s ${slow.ease}`;
      car.style.transform = 'translateX(0px)';
      car.style.opacity = '1';
      // Scale and the offset to the middle move together, so the tile grows about its middle.
      let n = 0;
      tiles.forEach(([i, t]) => {
        const x = rowX(i);
        const onScreen = x > -g.small && x * remPx < wide;
        t.style.transition = onScreen ? `transform ${slower.dur}s ${slower.ease} ${n++ * 30}ms` : 'none';
        t.style.transform = `translate3d(${x}rem,0,0) scale(${k})`;
      });
      await sleep(600);
    }

    // 'finished': the focus, the hero, the row into place, the top bar.
    tiles.forEach(([, t]) => (t.style.transition = reduce ? '' : `transform ${slow.dur}s ${slow.ease}, opacity 0.3s var(--ease)`));
    this.layout();
    car.style.translate = '0px 0px';
    stage.leave(300, 'cubic-bezier(0.3333, 0.6667, 0.6667, 1)');
    el.classList.remove('boot-in');
    el.classList.add('boot-ring', 'boot-top');
    (async () => {
      const springMs = slow.dur * 1000;
      if (!reduce) {
        await sleep(333);
        if (bootGen !== this.bootGen) return;
        el.classList.add('boot-title');
        await sleep(517);
        if (bootGen !== this.bootGen) return;
      } else el.classList.add('boot-title');
      el.classList.add('boot-hub');
      settled();
      // The tiles' own moves again once the focus spring is done (600 ms + its length).
      await sleep(reduce ? 300 : Math.max(0, 600 + springMs - 1450));
      if (bootGen !== this.bootGen) return;
      tiles.forEach(([, t]) => (t.style.transition = ''));
      // And the rest once the hub's is.
      await sleep(reduce ? 0 : 1450 + springMs + 100 - Math.max(1450, 600 + springMs));
      if (bootGen !== this.bootGen) return;
      el.classList.remove('boot-ring', 'boot-top', 'boot-title', 'boot-hub');
      car.style.transition = car.style.transform = car.style.translate = car.style.opacity = '';
    })();
  }
}
