// Control-centre style quick menu (Guide / PS button, Home or F1).

import { h, escapeHtml, clamp, timeAgo, bump, fmtBytes, fmtDate } from '../util.js';
import { icon, ps5Icon } from '../icons.js';
import { state, on, api, artUrl, sortGames, gamesIn, setSetting, setSettings, lastActive, emit, currentGame, activeDownloads, findGame, isInstalled, isAppEntry, pushNotification } from '../state.js';
import { sfx } from '../sound.js';
import { mouseActive, connectedPads } from '../input.js';
import { mountOverlay, FocusList, topOverlay, closeWebOverlays } from '../ui/overlay.js';
import { confirmDialog, sliderDialog, optionsMenu, textDialog } from '../ui/dialogs.js';
import { party, discordCmd, discordConnect, statusText, inCall, conversations, discordGuilds, discordVoiceChannels, discordDirectChats, joinVoice } from '../discord.js';
import { steam, loadFriends, openFriend, friendsList, onlineCount, presenceText } from '../steamfriends.js';
import { openChat } from '../ui/chat.js';
import { openMediaWeb } from '../ui/mediaweb.js';
import { openBrowser } from '../ui/browserweb.js';
import { launchGame, continueGame, openApp, PAD_EMULATION as EMULATION, emulationName, controllerModeLabel, padEmulationLabel, pickControllerMode, pickPadEmulation } from '../ui/gameactions.js';
import { tileArt } from '../ui/tiles.js';
import { designArt } from '../appearance.js';
import { powerOptions } from '../power.js';
import { renderHints, glyph } from '../ui/glyphs.js';
import { applyQuickOrder, quickOrderIds, moveQuickItem, isAnchored, sanitizeQuickMenuStyle, splitQuickPanel, quickConfigForStyle, QM_FIXED, QM_STYLES } from '../ui/quickorder.js';
import { activeDownloadItems, updateDownloadItems, currentFreeGames, achievementInfoSummary, storageInfoSummary } from '../ui/quickinfo.js';
import { newYearCountdown } from '../newyear.js';
import { wishlistDeals, checkWishlistPrices } from '../ui/wishlist.js';
import { achievementsFor, cachedAchievements, openAchievements } from '../ui/achievements.js';
import { sliderHtml, setSlider, dragSlider } from '../ui/slider.js';
import { t, language } from '../i18n.js';
import { mainBattery, modelName, powerLabel, batteryIcon, showControllerBattery } from '../dualsense.js';
import { statusText as dlStatus, progressOf, fmtLeft, pulsing, infoLine, fmtDownloadBytes, startUpdate, resumable } from '../ui/downloads.js';
import {
  sys,
  watchMedia,
  pollMedia,
  mediaPosition,
  mediaCommand,
  seekLocal,
  selectSession,
  appName,
  fmtTime,
  loadVolume,
  setVolume,
  setMute,
  mediaVolume,
  setMediaVolume,
  loadOutputs,
  currentOutput,
  outputLabel,
  outputIcon,
  setOutput,
  loadInputs,
  currentInput,
  inputIcon,
  setInput,
  loadBrightness,
  setBrightness,
  loadNightLight,
  setNightLight,
  loadHdr,
  setHdr,
  hdrDisplays,
  loadBluetooth,
  setBluetooth,
  loadWifi,
  wifiSearchAgain,
  wifiChooseNetwork,
  wifiAskDisconnect,
  wifiNetworkSub,
  wifiSignalLabel,
  wifiSecurityLabel,
  wifiNotes,
  wifiNameLabel,
  openWindowsLocation,
  connectDevice,
  turnOffController,
  turnOnController,
  restartController,
  deviceIcon,
  deviceStatus,
} from '../system.js';

/** Choose the Windows playback device (shared with Settings › Sound). */
export async function pickOutputDevice(anchor) {
  const list = sys.outputs && sys.outputs.length ? sys.outputs : await loadOutputs();
  if (!list.length) {
    sfx.error();
    return;
  }
  const choice = await optionsMenu({
    title: 'Output Device',
    anchor,
    index: Math.max(0, list.findIndex((d) => d.default)),
    items: list.map((d) => ({ label: outputLabel(d).name, hint: outputLabel(d).sub, icon: outputIcon(d), checked: d.default, id: d.id })),
  });
  if (choice && !list.find((d) => d.id === choice.id)?.default) {
    try {
      await setOutput(choice.id);
    } catch {
      sfx.error();
    }
  }
}

/** Choose the Windows recording device, the microphone (shared with Settings › Sound). */
export async function pickInputDevice(anchor) {
  const list = sys.inputs && sys.inputs.length ? sys.inputs : await loadInputs();
  if (!list.length) {
    sfx.error();
    return;
  }
  const choice = await optionsMenu({
    title: 'Input Device',
    anchor,
    index: Math.max(0, list.findIndex((d) => d.default)),
    items: list.map((d) => ({ label: outputLabel(d).name, hint: outputLabel(d).sub, icon: inputIcon(d), checked: d.default, id: d.id })),
  });
  if (choice && !list.find((d) => d.id === choice.id)?.default) {
    try {
      await setInput(choice.id);
    } catch {
      sfx.error();
    }
  }
}

// Always shown; everything else can be hidden with "Customize". The
// running-apps tray is fixed too: it is only there while an app runs, and
// Customize never hides or moves it.
const FIXED = new Set(QM_FIXED);
const isFixed = (id) => FIXED.has(id);
// The grouped bar under the frequent row in the panel styles: apps/library,
// people and media, then the machine itself. Dividers follow these groups
// in whatever order Customize left the shortcuts.
const QM_GROUPS = {
  apptray: 0, library: 0,
  party: 1, search: 1, music: 1, youtube: 1, ytmusic: 1, browser: 1,
  sound: 2, bluetooth: 2, wifi: 2, display: 2, settings: 2, appearance: 2, closestores: 2,
};

/** Apps running right now (DS4Windows, MSI Afterburner…), oldest first. */
export function runningAppEntries(games, runningApps, since = {}) {
  return (games || [])
    .filter((g) => g && runningApps && runningApps.has(g.id))
    .sort((a, b) => (since[a.id] || 0) - (since[b.id] || 0));
}

// The stores "Close Stores" can close, in the order they are named in its
// messages (the backend reports which of them were really open, wasOpen).
export const STORE_LABELS = { steam: 'Steam', epic: 'Epic Games', ubisoft: 'Ubisoft Connect', ea: 'EA App' };

/** Display names of the stores that were open, canonical order, no repeats. */
export function openStoreLabels(wasOpen) {
  const open = new Set(Array.isArray(wasOpen) ? wasOpen : []);
  return Object.keys(STORE_LABELS).filter((id) => open.has(id)).map((id) => STORE_LABELS[id]);
}

/** "Steam, Epic Games and EA App" in the interface language. */
export function storeListText(wasOpen, lang = 'en') {
  const labels = openStoreLabels(wasOpen);
  try {
    return new Intl.ListFormat(lang, { style: 'long', type: 'conjunction' }).format(labels);
  } catch {
    return labels.join(', ');
  }
}

// Per-game FPS limit (V61): presets in the game panel, fine adjustment
// one by one. 0 is off; anything else is 10-240, the same rule the
// backend sanitizes with (fpslimit.rs).
export const FPS_PRESETS = [0, 30, 45, 60, 90, 120];
export function sanitizeFpsLimit(v) {
  const n = Math.round(Number(v) || 0);
  return n <= 0 ? 0 : Math.min(240, Math.max(10, n));
}
export function fpsLimitLabel(v) {
  const n = sanitizeFpsLimit(v);
  return n ? `${n} FPS` : 'Off';
}
/** One step of the fine adjustment: off <-> 10, then one by one. */
export function nextFpsLimit(v, delta) {
  const n = sanitizeFpsLimit(v);
  if (delta > 0) return n === 0 ? 10 : Math.min(240, n + 1);
  return n <= 10 ? 0 : n - 1;
}

// The bar's and the panels' icons are solid, as on the PS5 (icons.js qm*).
const SOLID = {
  home: 'qmHome',
  library: 'psLibrary',
  bell: 'qmBell',
  party: 'qmParty',
  search: 'tbSearch',
  music: 'qmMusic',
  volume: 'qmVolume',
  mute: 'qmMute',
  speaker: 'qmVolume',
  bluetooth: 'qmBluetooth',
  wifi: 'qmWifi',
  gamepad: 'qmPad',
  display: 'qmDisplay',
  settings: 'tbSettings',
  appearance: 'qmPalette',
  power: 'qmPower',
  mic: 'qmMic',
  user: 'qmUser',
};
const solid = (name) => SOLID[name] || name;

/** A controller's battery as the PS5 draws it (dualsense.js batteryIcon), with its level. */
function batteryHtml(p) {
  // (A pad that doesn't report one: no battery icon at all; the row's
  // sub-line says why instead of inventing a level.)
  if (!showControllerBattery() || p.power === 'notReported') return '';
  const n = typeof p.battery === 'number' && p.battery >= 0 && p.battery <= 100 ? p.battery : null;
  const tip = escapeHtml(n === null ? t(powerLabel(p)) : `${n}% · ${t(powerLabel(p))}`);
  const pct = n === null ? '' : `<span class="qp-batt-pct">${n}%</span>`;
  const ps = ps5Icon(batteryIcon(p));
  if (ps) return `${pct}<span class="qp-batt-ic" title="${tip}">${ps}</span>`;
  if (n === null && p.power !== 'full') return '';
  const lvl = p.power === 'full' ? 100 : Math.max(8, n);
  return `${pct}<span class="qp-batt${p.power === 'charging' ? ' charging' : n <= 15 ? ' low' : ''}" style="--lvl:${lvl}%" title="${tip}"><i></i></span>`;
}

function sessionText(g) {
  const since = state.runningSince[g.id];
  if (!since) return 'Playing now';
  const min = Math.max(0, Math.floor((Date.now() - since) / 60000));
  if (min < 1) return 'Playing now';
  if (min < 60) return t('Playing for {m} min', { m: min });
  return t('Playing for {h} h {m} min', { h: Math.floor(min / 60), m: min % 60 });
}

function gameIconUrl(g) {
  return artUrl(g, 'grid') || artUrl(g, 'capsule') || artUrl(g, 'banner') || artUrl(g, 'icon');
}

/** "Let's Play Games" -> "LPG": a server without an icon. */
function initials(name) {
  return String(name || '?').split(/\s+/).filter(Boolean).slice(0, 3).map((w) => w[0]).join('').toUpperCase();
}

// The Game Base's tabs as the PS5 draws them: solid shapes (white when open, grey otherwise),
// their faces and gaps cut out in the rail's colour (--gb-cut).
const CUT = 'var(--gb-cut)';
const RAIL_ICONS = {
  friends: `<rect x="9" y="2.5" width="12.5" height="12.5" rx="3.6" fill="currentColor"/><circle cx="13.5" cy="7.3" r="1.05" fill="${CUT}"/><circle cx="17.1" cy="7.3" r="1.05" fill="${CUT}"/><path d="M12.7 10.3c1.2 1.3 4.1 1.3 5.3 0" fill="none" stroke="${CUT}" stroke-width="1.4" stroke-linecap="round"/><rect x="2.5" y="9" width="12.5" height="12.5" rx="3.6" fill="currentColor" stroke="${CUT}" stroke-width="1.7"/><circle cx="7" cy="13.9" r="1.05" fill="${CUT}"/><circle cx="10.6" cy="13.9" r="1.05" fill="${CUT}"/><path d="M6.2 16.9c1.2 1.3 4.1 1.3 5.3 0" fill="none" stroke="${CUT}" stroke-width="1.4" stroke-linecap="round"/>`,
  headset: `<path d="M4.1 14.2V12a7.9 7.9 0 0 1 15.8 0v2.2" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/><rect x="2.6" y="12.4" width="5.1" height="7.6" rx="2.2" fill="currentColor"/><rect x="16.3" y="12.4" width="5.1" height="7.6" rx="2.2" fill="currentColor"/><path d="M18.9 19.8c0 1.5-2 2.3-5.3 2.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`,
  messages: `<path d="M2.5 6A3.5 3.5 0 0 1 6 2.5h7A3.5 3.5 0 0 1 16.5 6v4A3.5 3.5 0 0 1 13 13.5H8.6L5 16.6v-3.3A3.5 3.5 0 0 1 2.5 10z" fill="currentColor"/><path d="M10.5 11A3.5 3.5 0 0 1 14 7.5h4.5A3.5 3.5 0 0 1 22 11v3.6a3.5 3.5 0 0 1-2.5 3.4v3.3L16 18.1h-2a3.5 3.5 0 0 1-3.5-3.5z" fill="currentColor" stroke="${CUT}" stroke-width="1.7"/>`,
  discord: `<path d="M19.3 5.4a16.3 16.3 0 0 0-4-1.3l-.5 1a15 15 0 0 0-5.6 0l-.5-1a16.3 16.3 0 0 0-4 1.3C2.2 9.2 1.5 12.9 1.9 16.6a16.4 16.4 0 0 0 5 2.5l1.1-1.7a10.6 10.6 0 0 1-1.7-.8l.4-.3a11.7 11.7 0 0 0 10.6 0l.4.3a10.6 10.6 0 0 1-1.7.8l1.1 1.7a16.4 16.4 0 0 0 5-2.5c.5-4.3-.7-8-2.8-11.2z" fill="currentColor"/><ellipse cx="8.6" cy="12.6" rx="1.65" ry="1.85" fill="${CUT}"/><ellipse cx="15.4" cy="12.6" rx="1.65" ry="1.85" fill="${CUT}"/>`,
};
const railIcon = (id) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${RAIL_ICONS[id] || ''}</svg>`;

function avatarFor(m) {
  if (m.avatar) return `<img src="${escapeHtml(m.avatar)}" alt="" loading="lazy">`;
  let hash = 0;
  for (const ch of String(m.id)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hues = [235, 200, 150, 30, 340, 270];
  return `<span class="av-fallback" style="background:hsl(${hues[hash % hues.length]} 60% 45%)">${escapeHtml((m.name || '?').charAt(0).toUpperCase())}</span>`;
}

export class QuickMenu {
  constructor(router, { overlay = false } = {}) {
    this.router = router;
    this.overlay = overlay;
    this.onClosed = null;
    this.ctl = null;
    this.customizing = false;
    // What's playing is only asked for while the menu is open, so on its first
    // open after starting the launcher the media card arrived a moment late and
    // the cards were built twice as they came in. Ask once early, and again
    // whenever the launcher comes back to the front.
    if (!overlay) {
      setTimeout(() => !this.ctl && pollMedia(), 2500);
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && !this.ctl && pollMedia());
    }
    on('running', () => {
      if (!this.ctl) return;
      if (this.panelIs('game') && this.panel.item.game?.id !== currentGame()?.id) this.closePanel();
      // The apps tray follows the apps: its list rebuilds while it is open,
      // and it closes itself when the last app goes away.
      if (this.panelIs('apptray')) {
        if (runningAppEntries(state.games, state.runningApps, state.runningAppsSince).length) this.rebuildPanel();
        else this.closePanel();
      }
      if (!this.customizing && (!this.panel || this.panel.preview)) this.refreshBar();
      if (this.style !== 'info' && (!this.panel || this.panel.preview)) this.renderCards(false);
      if (this.style === 'info' && !this.panel) this.scheduleInfoRender();
    });
    on('settings', (k) => {
      const keys = Array.isArray(k) ? k : [k];
      if ((k === null || keys.some((x) => ['qmHidden', 'qmOrder', 'qmHiddenByStyle', 'qmOrderByStyle'].includes(x))) && this.ctl && !this.customizing && (!this.panel || this.panel.preview)) this.refreshBar();
      if (k === 'showControllerBattery' && this.ctl) { this.updateBattery(); if (this.panelIs('accessories')) this.rebuildPanel(); }
    });
    on('notifications', () => this.ctl && this.updateBadge());
    // Per-game settings (controller) changed from a menu: show them in the open panel.
    on('games', () => this.ctl && this.panel && this.panel.nav.els.forEach((el) => this.renderRow(el)));
    on('passthrough', () => this.ctl && this.panelIs('accessories') && this.panel.nav.els.forEach((el) => this.renderRow(el)));
    on('dualsense', () => {
      if (!this.ctl) return;
      this.updateBattery();
      if (this.panelIs('accessories')) this.rebuildPanel();
    });
    on('downloads', () => this.ctl && this.onDownloads());
    on('capture-saved', () => this.ctl && this.style !== 'info' && !this.panel && this.cardSignature() !== this.cardSig && this.renderCards(false));
    on('media', () => this.ctl && this.onMedia());
    on('volume', () => {
      if (!this.ctl) return;
      this.refreshRows('sound');
      this.refreshRows('music');
    });
    on('outputs', () => this.ctl && this.refreshRows('sound'));
    on('inputs', () => this.ctl && this.refreshRows('sound'));
    on('brightness', () => {
      if (!this.ctl || !this.panelIs('display')) return;
      // A slider moved: its rows only (one being moved keeps its state). Displays found or lost: build it again.
      const n = this.panel.rows.filter((r) => r.type === 'range').length;
      if (n && sys.displays && n === sys.displays.length) this.panel.nav.els.forEach((el) => this.renderRow(el));
      else this.rebuildPanel();
    });
    on('nightlight', () => this.ctl && this.panelIs('display') && this.rebuildPanel());
    on('hdr', () => this.ctl && this.panelIs('display') && this.rebuildPanel());
    on('bluetooth', () => this.ctl && (this.panelIs('bluetooth') || this.panelIs('accessories')) && this.rebuildPanel());
    on('wifi', () => this.ctl && this.panelIs('wifi') && this.rebuildPanel());
    on('discord', () => {
      if (!this.ctl) return;
      if (this.baseTab('party')) this.refreshParty();
      else if (this.baseTab('messages')) this.rebuildPanel();
      else if (this.style !== 'info' && !this.panel && this.cardSignature() !== this.cardSig) this.renderCards(false);
      if (this.panelIs('party')) this.renderRail();
      this.updatePartyIcon();
    });
    on('steamfriends', () => {
      if (!this.ctl) return;
      if (this.baseTab('friends')) this.refreshFriends();
      if (this.panelIs('party')) this.renderRail();
      this.updatePartyIcon();
      if (this.style === 'info' && !this.panel) this.scheduleInfoRender();
    });
  }

  toggle() {
    if (this.ctl) this.close();
    else this.open();
  }

  /** Open on one of its cards (id, e.g. 'party'), on a tab of it (Social: 'friends'…). */
  openTo(id, tab = null) {
    if (!this.ctl) this.open();
    if (tab) this.gbTab = tab;
    if (!this.panelIs(id)) this.openPanelById(id);
  }

  close({ quiet = false } = {}) {
    if (!this.ctl) return;
    if (this.infoRenderTimer) { clearTimeout(this.infoRenderTimer); this.infoRenderTimer = null; }
    if (this.customizing) this.exitCustomize({ quiet: true });
    if (!quiet) sfx.menuOut();
    // Close anything stacked above us first.
    let o = topOverlay();
    while (o && o !== this.ctl) {
      o.close();
      o = topOverlay();
    }
    this.ctl.close();
    this.ctl = null;
    clearTimeout(this.closedTimer);
    if (this.onClosed) this.closedTimer = setTimeout(this.onClosed, 340);
  }

  /* ---------------------------------------------------------------- */

  /** Every control, in order (the running game appears right after Home). */
  allItems() {
    const close = () => this.close();
    const g = currentGame();
    return [
      // (Where the Home button is goes along: the wave back to Home starts there.)
      { id: 'home', icon: 'home', label: 'Home', run: () => { const at = this.pointOf('.qm-home .qm-ic'); close(); closeWebOverlays(); this.router.home(undefined, at); } },
      g ? { id: 'game', game: g, label: g.name, panel: () => this.gamePanel(g) } : null,
      // Apps running in the background (DS4Windows, MSI Afterburner…) sit in
      // one tray beside the game, like the Windows taskbar's hidden-icons
      // chevron: opening it lists them, picking one brings its window
      // forward — or opens its interface when it sits in the tray. They are
      // never closed, paused or suspended from here, and the tray itself is
      // outside Customize (fixed, anchored; see quickorder.js).
      runningAppEntries(state.games, state.runningApps, state.runningAppsSince).length
        ? { id: 'apptray', icon: 'chevronUp', label: 'Running Apps', panel: () => this.appTrayPanel() }
        : null,
      { id: 'library', icon: 'library', label: 'Game Library', run: () => (close(), this.router.open('library')) },
      { id: 'notifications', icon: 'bell', label: 'Notifications', panel: () => this.notificationsPanel() },
      // Friends, Party and Messages in one card, as the PS5's Game Base (id kept from "Party").
      { id: 'party', icon: 'party', label: 'Social', panel: () => this.gameBasePanel() },
      { id: 'search', icon: 'search', label: 'Search', run: () => (close(), this.router.openSearch()) },
      { id: 'music', icon: 'music', label: 'Music', panel: () => this.musicPanel(), wide: true },
      { id: 'sound', icon: 'volume', label: 'Sound', panel: () => this.soundPanel() },
      { id: 'bluetooth', icon: 'bluetooth', label: 'Bluetooth', panel: () => this.bluetoothPanel() },
      { id: 'wifi', icon: 'wifi', label: 'Wi-Fi', panel: () => this.wifiPanel() },
      { id: 'youtube', icon: 'qmYoutube', label: 'YouTube', run: () => { close(); openMediaWeb('youtube'); } },
      { id: 'ytmusic', icon: 'qmYtMusic', label: 'YouTube Music', run: () => { close(); openMediaWeb('ytmusic'); } },
      { id: 'browser', icon: 'qmBrowser', label: 'Browser', run: () => { close(); openBrowser(); } },
      { id: 'accessories', icon: 'gamepad', label: 'Controllers', panel: () => this.accessoriesPanel() },
      { id: 'display', icon: 'display', label: 'Screen', panel: () => this.displayPanel() },
      { id: 'settings', icon: 'settings', label: 'Settings', run: () => (close(), this.router.open('settings')) },
      // Appearance shortcut: themes, effects and colours in one press
      // (System › Appearance), instead of digging through Settings.
      { id: 'appearance', icon: 'appearance', label: 'Appearance', run: () => (close(), this.router.open('settings', { category: 'appearance' })) },
      { id: 'closestores', icon: 'bag', label: 'Close Stores', run: () => this.closeStores() },
      { id: 'power', icon: 'power', label: 'Power', panel: () => this.powerPanel() },
    ].filter(Boolean);
  }

  /** The middle of one of our elements, as fractions of the window (null if not on screen). */
  pointOf(sel) {
    const el = this.el && this.el.querySelector(sel);
    const r = el && el.getBoundingClientRect();
    return r && r.width ? { x: (r.left + r.width / 2) / window.innerWidth, y: (r.top + r.height / 2) / window.innerHeight } : null;
  }

  /** This style's own Customize config (order + hidden), seeded if new. */
  quickConfig() {
    return quickConfigForStyle(state.settings, this.style);
  }

  /** Every control in this style's saved order (Customize › L1/R1). */
  orderedItems() {
    return applyQuickOrder(this.allItems(), this.quickConfig().order);
  }

  barItems() {
    const hidden = new Set(this.quickConfig().hidden);
    return this.orderedItems().filter((it) => isFixed(it.id) || !hidden.has(it.id));
  }

  /** The style this opening uses (Settings › Appearance › Quick Menu Style). */
  get style() {
    return this.openStyle || sanitizeQuickMenuStyle(state.settings.qmStyle);
  }

  /**
   * The frequent row's items in a panel style (empty in Classic). While
   * customizing, this.items holds every item, hidden ones included, so
   * the row shows them all (dimmed, with their checkbox) in place.
   */
  frequentItems() {
    return this.style === 'classic' ? [] : splitQuickPanel(this.items || []).frequent;
  }

  /** What the lower bar shows: everything in Classic, the rest in a panel style. */
  barList() {
    if (this.style === 'classic') return this.items || [];
    return splitQuickPanel(this.items || []).rest;
  }

  frequentIndex(id) {
    return this.frequentItems().findIndex((it) => it.id === id);
  }

  /** (Re)build the large frequent row, keeping focus on the same control. */
  renderFrequent(focusId = null) {
    if (!this.frequentRow) return;
    const items = this.frequentItems();
    const keepId = focusId || (this.frequentNav && items[this.frequentNav.index] ? items[this.frequentNav.index].id : null);
    const hidden = this.customHidden || new Set(this.quickConfig().hidden);
    const els = items.map((it, i) => {
      const label = it.id === 'game' ? 'Back to Game' : it.label;
      const sub = it.id === 'game' ? it.game.name : it.id === 'notifications' ? 'Downloads inside' : '';
      const el = h(
        'button',
        {
          class: `qm-frequent fx qm-${it.id}${this.panel && this.panel.id === it.id ? ' active' : ''}${this.customizing && !isFixed(it.id) && hidden.has(it.id) ? ' off' : ''}`,
          onmouseenter: () => {
            if (!mouseActive()) return;
            this.focus('frequent', i, true);
            if (!this.customizing) this.previewFrequent(i);
          },
          onclick: () => {
            this.focus('frequent', i, true);
            if (this.customizing) this.toggleCustomItem(it, el);
            else this.activateFrequent(i);
          },
        },
        h('span', { class: 'qm-ic', html: icon(it.id === 'game' ? 'play' : solid(it.icon)) }),
        h('span', { class: 'qm-frequent-label', text: t(label) }),
        h('span', { class: 'qm-frequent-sub', text: sub ? t(sub) : '' }),
        it.id === 'notifications' ? h('span', { class: 'qm-badge' }) : null,
        it.id === 'accessories' ? h('span', { class: 'qm-batt', html: '<i></i>' }) : null,
        // Customizing: the same checkbox as the bar (Controllers can be
        // hidden from here; the fixed ones wear none and only bump).
        this.customizing && !isFixed(it.id) ? h('span', { class: `qm-check${hidden.has(it.id) ? '' : ' on'}`, html: icon('check') }) : null
      );
      return el;
    });
    this.frequentRow.replaceChildren(...els);
    const idx = Math.max(0, keepId ? items.findIndex((x) => x.id === keepId) : 0);
    this.frequentNav = new FocusList(els, { index: idx });
    if (this.el) {
      this.updateBadge();
      this.updateBattery();
      this.applyFocus();
    }
  }

  /**
   * In the New Panel style the frequent row previews its panel on the
   * right as focus passes (the approved mock: Voltar ao jogo lit, its
   * panel beside it). Confirm enters the panel; Back from inside comes
   * back here with the preview still up; Back here closes the menu.
   * The information style never previews — it would cover the centre.
   */
  previewFrequent(i) {
    if (this.style !== 'panel' || this.customizing) return;
    const it = this.frequentItems()[i];
    if (!it) return;
    if (!it.panel) {
      if (this.panel && this.panel.preview) this.closePanelQuiet();
      return;
    }
    if (this.panelIs(it.id)) {
      this.panel.preview = true;
      this.panel.returnZone = 'frequent';
      this.panel.returnIndex = i;
      this.applyFocus();
      return;
    }
    this.openPanel(-1, { item: it, preview: true, silent: true, returnZone: 'frequent', returnIndex: i });
  }

  /** The preview becomes the open panel (its onOpen runs only now). */
  claimPanel() {
    if (!this.panel) return;
    this.panel.preview = false;
    this.panel.el.classList.remove('preview');
    if (this.panel.onOpen && !this.panel.onOpenCalled) {
      this.panel.onOpenCalled = true;
      this.panel.onOpen();
    }
  }

  /** Step into the open (preview) panel: its first row takes the focus. */
  enterPanel() {
    if (!this.panel) return;
    const p = this.panel;
    this.claimPanel();
    this.zone = p.nav.els.length ? 'panel' : p.rail ? 'rail' : p.returnZone || 'bar';
    sfx.select();
    this.applyFocus();
    this.updateHints();
  }

  activateFrequent(i) {
    const it = this.frequentItems()[i];
    if (!it) return;
    if (it.panel) {
      if (this.panelIs(it.id)) this.enterPanel();
      else this.openPanel(-1, { item: it, returnZone: 'frequent', returnIndex: i });
    } else {
      sfx.select();
      it.run();
    }
  }

  /** (Re)build the icon bar, keeping focus on the same control. */
  renderBar(focusId = null) {
    const list = this.barList();
    const keepId = focusId || (this.barNav && list[this.barNav.index] ? list[this.barNav.index].id : null);
    const hidden = this.customHidden || new Set(this.quickConfig().hidden);
    const barEls = list.map((it, i) => {
      const ic = it.game
        ? `<img src="${escapeHtml(gameIconUrl(it.game) || '')}" alt="">`
        : icon(solid(it.id === 'sound' && (sys.muted || sys.volume === 0) ? 'mute' : it.icon));
      const el = h(
        'button',
        {
          class: `qm-btn fx qm-${it.id}${this.customizing && !isFixed(it.id) && hidden.has(it.id) ? ' off' : ''}${this.style !== 'classic' && i > 0 && QM_GROUPS[it.id] !== QM_GROUPS[list[i - 1].id] ? ' group-start' : ''}`,
          onmouseenter: () => mouseActive() && this.focus('bar', i, true),
          onclick: () => {
            this.focus('bar', i, true);
            if (this.customizing) this.toggleCustomItem(it, el);
            else this.activateBar(i);
          },
        },
        this.style !== 'classic' && i > 0 && QM_GROUPS[it.id] !== QM_GROUPS[list[i - 1].id]
          ? h('span', { class: 'qm-group-divider', 'aria-hidden': 'true' })
          : null,
        h('span', { class: 'qm-label', text: t(it.label) }),
        h('span', { class: `qm-ic${it.game ? ' qm-game-ic' : ''}`, html: ic }),
        h('span', { class: 'qm-active-dot', 'aria-hidden': 'true' }),
        // The tray's green dot: apps are running in there (as on the taskbar).
        it.id === 'apptray' ? h('span', { class: 'qm-tray-dot', 'aria-hidden': 'true' }) : null,
        it.id === 'notifications' ? h('span', { class: 'qm-badge' }) : null,
        it.id === 'music' ? h('span', { class: 'qm-eq', html: '<i></i><i></i><i></i>' }) : null,
        it.id === 'party' ? h('span', { class: 'qm-online' }) : null,
        it.id === 'accessories' ? h('span', { class: 'qm-batt', html: '<i></i>' }) : null,
        this.customizing && !isFixed(it.id) ? h('span', { class: `qm-check${hidden.has(it.id) ? '' : ' on'}`, html: icon('check') }) : null,
        // Movable shortcuts wear little arrows while customizing: L1/R1 slides them.
        this.customizing && !isAnchored(it.id) ? h('span', { class: 'qm-move qm-move-l', 'aria-hidden': 'true', text: '‹' }) : null,
        this.customizing && !isAnchored(it.id) ? h('span', { class: 'qm-move qm-move-r', 'aria-hidden': 'true', text: '›' }) : null
      );
      return el;
    });
    this.barRow.replaceChildren(...barEls);
    this.updateBattery();
    const idx = Math.max(0, keepId ? list.findIndex((x) => x.id === keepId) : 0);
    this.barNav = new FocusList(barEls, { index: idx });
    if (this.el) {
      this.updateBadge();
      this.updateEq();
      this.updatePartyIcon();
      this.applyFocus();
    }
  }

  refreshBar() {
    const next = this.barItems();
    if (next.length === this.items.length && next.every((it, i) => it.id === this.items[i].id && it.game?.id === this.items[i].game?.id)) return;
    const barFocus = this.barList()[this.barNav.index]?.id;
    const frequentFocus = this.frequentItems()[this.frequentNav?.index]?.id;
    this.items = next;
    if (this.panel && this.panel.preview && !next.some((it) => it.id === this.panel.id)) this.closePanelQuiet();
    this.renderFrequent(frequentFocus && this.frequentIndex(frequentFocus) >= 0 ? frequentFocus : 'home');
    this.renderBar(barFocus);
    if (this.zone === 'frequent' && !this.frequentItems().length) this.zone = 'bar';
    this.applyFocus();
  }

  /* ------------------------------ customize ------------------------------ */

  enterCustomize() {
    if (this.customizing) return;
    if (this.panel) this.closePanelQuiet();
    sfx.select();
    // Customize in the shape of the style in use (V64): Classic as it
    // always was; a panel style keeps its large frequent row and grouped
    // bar, with every real item shown, hidden ones dimmed in place. Each
    // style's order and hidden set are its own.
    this.customStyle = this.style;
    const cfg = this.quickConfig();
    const zone = this.style !== 'classic' && this.zone === 'frequent' ? 'frequent' : 'bar';
    const id =
      zone === 'frequent'
        ? this.frequentItems()[this.frequentNav?.index]?.id
        : this.barList()[this.barNav.index]?.id;
    this.customizing = true;
    this.customHidden = new Set(cfg.hidden);
    const ordered = this.orderedItems();
    if (this.style === 'classic') this.items = ordered;
    else {
      const { frequent, rest } = splitQuickPanel(ordered);
      this.items = [...frequent, ...rest];
    }
    this.zone = zone;
    this.el.classList.add('customizing');
    const msg = this.customMsg || this.el.querySelector('.qm-custom-msg');
    if (msg) {
      msg.textContent = t(
        this.style === 'panel'
          ? 'Customize the New Panel style. Use L1 and R1 to move a shortcut in the lower bar, and Confirm to show or hide it. The large row stays in place, and this order and these hidden shortcuts are only for this style.'
          : this.style === 'info'
            ? 'Customize the New Panel With Information style. Use L1 and R1 to move a shortcut in the lower bar, and Confirm to show or hide it. The large row stays in place, and this order and these hidden shortcuts are only for this style.'
            : 'You can customize your control center. Use L1 and R1 to move a shortcut, and Confirm to show or hide it.'
      );
    }
    // As on the PS5: no button prompts while customizing.
    this.updateHints();
    this.renderFrequent(zone === 'frequent' ? id : this.frequentItems()[this.frequentNav?.index]?.id);
    this.renderBar(zone === 'bar' ? id : this.barList()[this.barNav.index]?.id);
    this.applyFocus();
  }

  toggleCustomItem(it, el) {
    if (!it || isFixed(it.id)) {
      sfx.bump();
      if (el) bump(el, 'up');
      return;
    }
    if (this.customHidden.has(it.id)) this.customHidden.delete(it.id);
    else this.customHidden.add(it.id);
    sfx.toggle();
    if (!el) return;
    el.classList.remove('press');
    void el.offsetWidth;
    el.classList.add('press');
    const off = this.customHidden.has(it.id);
    el.classList.toggle('off', off);
    el.querySelector('.qm-check')?.classList.toggle('on', !off);
  }

  /** L1/R1 while customizing: slide the focused shortcut along the lower bar. */
  moveCustom(dir) {
    const list = this.barList();
    const i = this.barNav.index;
    const next = moveQuickItem(list, i, dir);
    if (!next) {
      sfx.bump();
      bump(this.barNav.els[i], dir < 0 ? 'left' : 'right');
      return;
    }
    const id = list[i].id;
    // A panel style's order is the lower bar's alone; the frequent row
    // keeps its fixed order in front of it.
    this.items = this.style === 'classic' ? next : [...this.frequentItems(), ...next];
    sfx.move();
    this.renderBar(id);
    const el = this.barNav.els[this.barNav.index];
    if (el) {
      el.classList.remove('press');
      void el.offsetWidth;
      el.classList.add('press');
    }
  }

  exitCustomize({ quiet = false } = {}) {
    if (!this.customizing) return;
    const style = this.customStyle || this.style;
    const hidden = [...this.customHidden];
    // Stay on the focused control, or the nearest one in its row that is
    // still shown (before it first, then after it).
    const zone = style !== 'classic' && this.zone === 'frequent' ? 'frequent' : 'bar';
    const list = zone === 'frequent' ? this.frequentItems() : this.barList();
    const nav = zone === 'frequent' ? this.frequentNav : this.barNav;
    const at = nav ? nav.index : 0;
    let id = 'home';
    const shown = (it) => it && (isFixed(it.id) || !this.customHidden.has(it.id));
    for (let i = at; i >= 0 && id === 'home'; i--) if (shown(list[i])) id = list[i].id;
    if (id === 'home' && !shown(list.find((it) => it.id === 'home')))
      for (let i = at + 1; i < list.length; i++)
        if (shown(list[i])) {
          id = list[i].id;
          break;
        }
    // Save only this style's slice. The legacy mirror is read once,
    // to seed a style never customized; rewriting it here leaked
    // this style's order/hidden into every uncustomized style.
    const order = quickOrderIds(this.barList());
    const slices = (key, value) => {
      const out = {};
      for (const st of QM_STYLES) out[st] = state.settings[key] && state.settings[key][st] !== undefined ? state.settings[key][st] : null;
      out[style] = value;
      return out;
    };
    setSettings({
      qmOrderByStyle: slices('qmOrderByStyle', order),
      qmHiddenByStyle: slices('qmHiddenByStyle', hidden),
    });
    this.customizing = false;
    this.customHidden = null;
    this.customStyle = null;
    if (!quiet) sfx.back();
    this.items = this.barItems();
    this.el.classList.remove('customizing');
    this.updateHints();
    this.renderFrequent(id);
    this.renderBar(id);
    if (style !== 'classic') {
      const fi = this.frequentIndex(id);
      this.zone = fi >= 0 ? 'frequent' : 'bar';
      if (fi >= 0) {
        this.frequentNav.set(fi);
        this.previewFrequent(fi);
      }
    } else this.zone = 'bar';
    this.applyFocus();
  }

  panelIs(id) {
    return !!(this.panel && this.panel.id === id);
  }

  barIndex(id) {
    return this.barList().findIndex((b) => b.id === id);
  }

  /** The focus to come back to when a panel closes. */
  returnPoint() {
    const nav = { cards: this.cardNav, bar: this.barNav, frequent: this.frequentNav, info: this.infoNav }[this.zone];
    return { returnZone: this.zone, returnIndex: nav ? nav.index : 0 };
  }

  /** Open a panel by item id, even if the user hid that icon. */
  openPanelById(id) {
    const it = this.allItems().find((b) => b.id === id);
    if (!it || !it.panel) return;
    if (this.panelIs(id) && this.panel.preview) {
      this.panel.returnZone = this.zone;
      this.panel.returnIndex = this.returnPoint().returnIndex;
      this.enterPanel();
      return;
    }
    this.openPanel(this.barIndex(id), { item: it, ...this.returnPoint() });
  }

  cardDefs() {
    const games = gamesIn('game').filter(isInstalled);
    const cards = [];
    const playing = currentGame();
    if (playing) {
      cards.push({
        img: artUrl(playing, 'hero') || artUrl(playing, 'banner'),
        logo: artUrl(playing, 'hero') ? artUrl(playing, 'logo') : null,
        tile: !artUrl(playing, 'hero') && !artUrl(playing, 'banner') ? playing : null,
        cap: sessionText(playing),
        title: playing.name,
        playing: true,
        panel: true,
        run: () => this.openPanelById('game'),
      });
      // Close the running game straight from the cards (V24): currentGame
      // is games only — background apps (MSI Afterburner, DS4Windows) live
      // in runningApps and never get this card.
      if (!isAppEntry(playing)) {
        cards.push({
          icon: 'close',
          cap: 'Close Game',
          title: playing.name,
          closeGame: playing.id,
          run: () => this.closeGame(playing),
        });
      }
    }
    // A clip / screenshot just saved: its card opens the Media Gallery (as on the PS5).
    const shot = state.lastCapture;
    if (shot && Date.now() - shot.time < 30 * 60000) {
      const img = shot.image ? (window.appUrl ? window.appUrl(shot.image) : shot.image) : null;
      cards.push({
        capture: true, kind: 'capture',
        img,
        icon: shot.kind === 'screenshot' ? 'camera' : 'clipRecent',
        cap: shot.kind === 'screenshot' ? 'Screenshot' : shot.kind === 'recording' ? 'Recording' : 'Recent Gameplay',
        title: shot.title,
        sub: shot.game || ' ',
        run: () => {
          this.close();
          this.router.open('gallery');
        },
      });
    }
    // Steam updates under way: like the PS5's Downloads/Uploads card.
    const dls = activeDownloads();
    if (dls.length) {
      const d = dls[0];
      const g = d.gameId ? findGame(d.gameId) : null;
      cards.push({
        download: d.appid, kind: 'download',
        img: g ? artUrl(g, 'hero') || artUrl(g, 'banner') : null,
        tile: g && !artUrl(g, 'hero') && !artUrl(g, 'banner') ? g : null,
        icon: 'download',
        cap: dls.length === 1 ? 'Downloads' : t('Downloads · {n}', { n: dls.length }),
        title: d.name,
        sub: ' ',
        panel: true,
        run: () => this.openPanelById('notifications'),
      });
    }
    const m = sys.media;
    if (m && m.active) {
      cards.push({
        media: true, kind: 'media',
        cap: `${appName(m.app)} · ${t(m.status === 'Playing' ? 'Now playing' : 'Paused')}`,
        title: m.title || 'Unknown title',
        sub: m.artist || '',
        panel: true,
        run: () => this.openPanelById('music'),
      });
    }
    if (inCall()) {
      const st = party.state;
      cards.push({
        party: true, kind: 'party',
        panel: true,
        cap: `${t('Party')} · ${t(st.members.length === 1 ? '1 member' : '{n} members', { n: st.members.length })}`,
        title: st.channel.name,
        sub: st.channel.guild || (st.channel.dm ? 'Direct call' : ''),
        run: () => {
          this.gbTab = 'party';
          this.openPanelById('party');
        },
      });
    }
    const last = sortGames(games.filter((g) => lastActive(g) && g !== playing), 'recent')[0];
    if (last) {
      cards.push({
        img: artUrl(last, 'hero') || artUrl(last, 'banner'),
        logo: artUrl(last, 'hero') ? artUrl(last, 'logo') : null,
        kind: 'last',
        cap: t('Last played: {when}', { when: timeAgo(lastActive(last)) }),
        title: last.name,
        tile: !artUrl(last, 'hero') && !artUrl(last, 'banner') ? last : null,
        run: () => (this.close(), this.overlay ? this.router.open('hub', { id: last.id }) : launchGame(last)),
      });
    }
    const added = sortGames(games, 'added').find((g) => g !== last && g !== playing);
    if (added) {
      cards.push({
        img: artUrl(added, 'hero') || artUrl(added, 'banner'),
        logo: artUrl(added, 'hero') ? artUrl(added, 'logo') : null,
        kind: 'added',
        cap: 'Recently added',
        title: added.name,
        tile: !artUrl(added, 'hero') && !artUrl(added, 'banner') ? added : null,
        run: () => (this.close(), this.router.open('hub', { id: added.id })),
      });
    }
    const n = state.notifications[0];
    cards.push({
      kind: 'notifications',
      icon: n ? n.icon || 'bell' : 'bell',
      cap: n ? (state.notifications.length === 1 ? t('1 notification') : t('{n} notifications', { n: state.notifications.length })) : 'All caught up',
      title: n ? n.title : 'No new notifications',
      panel: true,
      run: () => this.openPanelById('notifications'),
    });
    // The panel style already carries the running game in the frequent
    // row and its panel (Voltar ao jogo / Fechar jogo), as in the mock;
    // its cards are the other things. Classic keeps every card.
    if (this.style === 'panel') {
      const rank = { download: 0, notifications: 1, media: 2, party: 3, capture: 4, last: 5, added: 6 };
      return cards
        .filter((c) => !c.playing && !c.closeGame)
        .sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9))
        .slice(0, 3);
    }
    return cards.slice(0, 4);
  }

  /** What a card shows: the same means its element can stay as it is. */
  cardSig1(c) {
    const st = party.state;
    const who = c.party && st && st.members ? st.members.map((m) => `${m.id}${m.speaking ? '*' : ''}`).join(',') : '';
    return [c.media ? 'media' : c.party ? 'party' : c.download ? `dl${c.download}` : c.capture ? 'capture' : c.playing ? 'playing' : c.closeGame ? 'close-game' : 'card', c.cap, c.title, c.sub, c.img, c.logo, c.tile ? c.tile.id : '', c.icon, c.media ? sys.art || '' : '', who].join('\u0001');
  }

  renderCards(animate) {
    if (!this.cardRow || this.style === 'info') {
      this.cards = [];
      return;
    }
    // animate: the menu is opening (everything built afresh).
    const fresh = animate;
    const keep = this.cardNav ? this.cardNav.index : 0;
    const wasFocused = this.zone === 'cards';
    // Rebuilt while the menu is still coming in (on the first open, a card's
    // data often arrives a frame or two late): carry on with the entry
    // animation from where it is, rather than showing the cards at once.
    const since = (performance.now() - (this.openedAt || 0)) / 1000;
    if (animate) this.openedAt = performance.now();
    else if (since < 0.8) animate = true;
    const lag = animate && this.openedAt ? (performance.now() - this.openedAt) / 1000 : 0;
    // On a rebuild, a card that hasn't changed keeps its element: no picture
    // loading again, no animation starting over (only the new ones come in).
    const old = new Map();
    if (!fresh) for (const el of this.cardRow.children) if (el._sig) old.set(el._sig, el);
    this.cards = this.cardDefs();
    const cardEls = this.cards.map((c, i) => {
      const sig = this.cardSig1(c);
      const kept = old.get(sig);
      if (kept) {
        old.delete(sig);
        return kept;
      }
      let img;
      if (c.party) {
        const st = party.state;
        img = h(
          'div',
          { class: 'qc-img qc-party' },
          h(
            'div',
            { class: 'qcp-avatars' },
            ...st.members.slice(0, 4).map((m) => h('div', { class: `qcp-av${m.speaking ? ' speaking' : ''}`, html: avatarFor(m) }))
          ),
          st.members.length > 4 ? h('div', { class: 'qcp-more', text: `+${st.members.length - 4}` }) : null
        );
      } else if (c.media) {
        img = h(
          'div',
          { class: 'qc-img qc-media' },
          h('div', { class: 'qcm-blur', style: sys.art ? { backgroundImage: `url("${sys.art}")` } : {} }),
          sys.art ? h('img', { class: 'qcm-cover', src: sys.art, alt: '' }) : h('div', { class: 'qcm-cover empty', html: icon('music') }),
          h('div', { class: 'qcm-bar', html: sliderHtml(0, 'no-knob') })
        );
      } else if (c.tile) {
        // No wide artwork: show the game's own tile art.
        img = h('div', { class: 'qc-img qc-tile' }, tileArt(c.tile));
      } else {
        img = h(
          'div',
          { class: 'qc-img', style: c.img ? { backgroundImage: `url("${c.img}")` } : {}, html: c.img ? '' : icon(c.icon || 'bell') },
          c.logo ? h('img', { class: 'qc-logo', src: c.logo, alt: '' }) : null
        );
      }
      if (c.download) img.append(h('div', { class: 'qc-dl-bar' }, h('i')));
      const at = () => (this.cardNav ? this.cardNav.els.indexOf(el) : -1);
      const el = h(
        'button',
        {
          class: `qm-card fx${c.media ? ' media' : ''}${c.playing ? ' playing' : ''}${c.download ? ' download' : ''}${c.capture ? ' capture' : ''}${c.closeGame ? ' close-game' : ''}${animate ? ' anim' : ''}`,
          style: { animationDelay: `${(0.06 + i * 0.05 - lag).toFixed(3)}s` },
          onmouseenter: () => mouseActive() && at() >= 0 && this.focus('cards', at(), true),
          onclick: () => at() >= 0 && this.activateCard(at()),
        },
        img,
        h(
          'div',
          { class: 'qc-text' },
          h('div', { class: 'qc-cap', text: t(c.cap) }),
          h('div', { class: 'qc-title', text: t(c.title) }),
          c.sub ? h('div', { class: 'qc-sub', text: t(c.sub) }) : null
        )
      );
      el._sig = sig;
      return el;
    });
    // Into place without moving the cards that stay (moving one would restart its animation).
    for (const el of old.values()) el.remove();
    cardEls.forEach((el, i) => {
      el.classList.remove('focused');
      const here = this.cardRow.children[i];
      if (here !== el) this.cardRow.insertBefore(el, here || null);
    });
    while (this.cardRow.children.length > cardEls.length) this.cardRow.lastElementChild.remove();
    this.cardNav = new FocusList(cardEls, { index: Math.min(keep, cardEls.length - 1) });
    if (!wasFocused) this.cardNav.blur();
    this.layoutCards();
    this.cardSig = this.cardSignature();
    this.tickProgress();
    this.paintDownloadCard();
  }

  /** The download card's bar and words, in place. */
  paintDownloadCard() {
    const i = this.cards ? this.cards.findIndex((c) => c.download) : -1;
    if (i < 0 || !this.cardNav.els[i]) return;
    const d = activeDownloads().find((x) => x.appid === this.cards[i].download);
    if (!d) return;
    const el = this.cardNav.els[i];
    const bar = el.querySelector('.qc-dl-bar i');
    if (bar) bar.style.width = `${Math.max(1, progressOf(d) * 100)}%`;
    el.querySelector('.qc-dl-bar')?.classList.toggle('pulse', pulsing(d));
    const sub = el.querySelector('.qc-sub');
    if (sub) sub.textContent = [dlStatus(d), d.status === 'downloading' ? fmtLeft(d.eta) : ''].filter(Boolean).join(' · ');
  }

  onDownloads() {
    if (this.style === 'info' && !this.panel) this.scheduleInfoRender();
    else if (this.style !== 'info' && !this.panel && this.cardSignature() !== this.cardSig) this.renderCards(false);
    else this.paintDownloadCard();
    if (this.panelIs('notifications')) {
      const ids = activeDownloads().map((d) => d.appid).join(',');
      if (ids !== this.panel.dlIds) this.rebuildPanel();
      else this.panel.nav.els.forEach((el) => this.renderRow(el));
    }
  }

  cardSignature() {
    const m = sys.media;
    const st = party.state;
    const p = inCall() ? `${st.channel.id}|${st.members.map((x) => `${x.id}${x.speaking ? '*' : ''}`).join(',')}` : 'no-party';
    return (currentGame()?.id || '') + '|' + (m && m.active ? `${m.app}|${m.key}|${m.status}|${sys.artKey}` : 'none') + '|' + p + '|' + activeDownloads().map((d) => d.appid).join(',') + '|' + (state.lastCapture ? state.lastCapture.time : '');
  }

  /* ---------------------- information centre ---------------------- */
  // Only in the third style, and only read when the menu opens: no
  // watcher, no polling, nothing at all while a game runs behind a
  // closed menu. Every card shows real data or says plainly that there
  // is none — never an invented friend, deal or temperature.

  infoCardDefs() {
    const d = this.infoData || {};
    const dlItems = (state.downloads && state.downloads.items) || [];
    const updates = updateDownloadItems(dlItems);
    const downloads = activeDownloadItems(dlItems);
    const openDownloads = (item) => {
      this.close();
      this.router.open('downloads', item ? { appid: item.appid } : undefined);
    };
    const line = (main, sub = '') =>
      h('span', { class: 'qi-line' }, h('span', { class: 'qi-main', text: main }), sub ? h('span', { class: 'qi-sub', text: sub }) : null);
    const bar = (pct) => h('span', { class: 'qi-bar' }, h('i', { style: { width: `${Math.max(0, Math.min(100, pct || 0))}%` } }));

    const actionable = updates.find((u) => (u.status === 'available' || u.status === 'paused') && u.gameId && findGame(u.gameId));
    const updatesCard = {
      id: 'updates', x: 0, y: 0, icon: 'refresh', title: 'Game Updates',
      badge: updates.length ? String(updates.length) : '',
      body: updates.length
        ? updates.slice(0, 2).map((u) =>
            line(
              u.total > 0 ? `${u.name} · ${fmtDownloadBytes(u.total, u.source)}` : u.name,
              u.status === 'available' ? dlStatus(u) : infoLine(u) || dlStatus(u)
            )
          )
        : [line(t('No game updates'), t('Everything is up to date.'))],
      action: actionable ? (resumable(actionable) ? 'Resume Download' : 'Download Update') : 'Open Downloads',
      run: () => {
        if (actionable) startUpdate(findGame(actionable.gameId));
        else openDownloads(updates[0]);
      },
    };

    const free = d.free;
    const freeCard = {
      id: 'free', x: 1, y: 0, icon: 'tag', title: 'Free Games', badge: 'Menu Only', badgeClass: 'green',
      body:
        free === null
          ? [line(t('Checking Epic…'), t('Free games show here, in the menu only.'))]
          : free.length
            ? [
                line(
                  free[0].name,
                  free[0].freeUntil
                    ? t('Free on Epic · Claim by {date}', { date: `${fmtDate(free[0].freeUntil)} · ${new Date(free[0].freeUntil).toLocaleTimeString(language(), { hour: 'numeric', minute: '2-digit' })}` })
                    : t('Free on Epic')
                ),
                free.length > 1 ? line(t('+{n} more free games', { n: free.length - 1 })) : null,
              ].filter(Boolean)
            : [line(t('No free games right now'), d.freeError ? t('Could not check Epic. Check your connection.') : t('Nothing free on Epic at the moment.'))],
      action: free && free.length ? 'View on Epic' : d.freeError ? 'Try Again' : 'Open Epic Store',
      run: () => {
        if (d.freeError && !(free && free.length)) return this.loadInfoFree(this.infoToken);
        const item = free && free[0];
        this.close();
        // Viewing only: claiming stays the user's own press in the store.
        if (item) this.router.open('epicstoreapp', { appid: item.appid, item });
        else this.router.open('epicstore');
      },
    };

    const st = steam.state;
    const online = friendsList().filter((f) => f.state && f.state !== 'offline');
    const friendsCard = {
      id: 'friends', x: 2, y: 0, icon: 'party', title: 'Friends Online',
      badge: online.length ? String(online.length) : '', badgeClass: 'green',
      body: !st
        ? [line(t('Checking Steam friends…'))]
        : !st.configured
          ? [line(t('Steam friends not set up'), t('Set it up to see who is online and what they play.'))]
          : online.length
            ? online.slice(0, 2).map((f) =>
                h(
                  'span',
                  { class: 'qi-friend' },
                  h('span', { class: 'qi-avatar', html: avatarFor(f) }),
                  h('span', { class: 'qi-line' }, h('span', { class: 'qi-main', text: f.name }), h('span', { class: 'qi-sub', text: f.game ? t('Playing {game}', { game: f.game }) : presenceText(f) }))
                )
              )
            : [line(friendsList().length ? t('Nobody online') : t('No Steam friends yet'), friendsList().length ? t('Your friends are offline right now.') : t('Your Steam friends list is empty.'))],
      action: 'Open Social',
      run: () => {
        this.gbTab = 'friends';
        this.openPanelById('party');
      },
    };

    const firstDl = downloads[0];
    const downloadsCard = {
      id: 'downloads', x: 0, y: 1, icon: 'download', title: 'Downloads',
      body: firstDl
        ? [
            line(firstDl.install ? firstDl.name : t('Update for {name}', { name: firstDl.name }), infoLine(firstDl) || dlStatus(firstDl)),
            bar(progressOf(firstDl) * 100),
            downloads.length > 1 ? line(t('+{n} more downloads', { n: downloads.length - 1 })) : null,
          ].filter(Boolean)
        : [line(t('No downloads'), t('Downloads live inside Notifications.'))],
      action: 'Open Downloads',
      run: () => openDownloads(firstDl),
    };

    const ach = d.achievements;
    const achGame = d.achGame;
    const achSum = ach ? achievementInfoSummary(ach) : null;
    const achievementsCard = {
      id: 'achievements', x: 1, y: 1, icon: 'trophy', title: 'Achievements',
      body:
        ach === null
          ? [line(t('Checking achievements…'))]
          : achSum && achSum.total
            ? [
                line(
                  achSum.recent ? t('Latest: {name}', { name: achSum.recent.name }) : t('None unlocked yet'),
                  achGame ? `${achGame.name}${achSum.recent && achSum.recent.time ? ` · ${fmtDate(achSum.recent.time)}` : ''}` : ''
                ),
                line(achSum.next ? t('Next: {name}', { name: achSum.next.name }) : t('All achievements unlocked')),
                bar(achSum.known ? achSum.percent : 0),
                line(achSum.known ? t('{n} of {total} unlocked', { n: achSum.unlocked, total: achSum.total }) : t('{total} achievements · progress unknown', { total: achSum.total })),
              ]
            : [line(t('No achievements to show'), t('Open a Steam game page and they show here.'))],
      action: achGame && achSum && achSum.total ? 'View Achievements' : 'Open Game Library',
      run: () => {
        if (achGame && achSum && achSum.total) openAchievements(achGame);
        else {
          this.close();
          this.router.open('library');
        }
      },
    };

    const deal = d.news;
    const newsCard = {
      id: 'news', x: 2, y: 1, icon: 'tag', title: 'News',
      body:
        deal === null
          ? [line(t('Checking Steam deals…'))]
          : deal
            ? [
                line(t('Steam deal: {name}', { name: deal.name })),
                line(
                  [
                    deal.price && deal.price.discount ? `-${deal.price.discount}%` : '',
                    deal.price && deal.price.final ? deal.price.final : '',
                    deal.price && deal.price.ends ? t('until {date}', { date: fmtDate(deal.price.ends) }) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                ),
              ]
            : [line(t('No Steam deals right now'), d.newsError ? t('Could not check Steam. Check your connection.') : '')],
      action: deal ? 'View on Steam' : d.newsError ? 'Try Again' : 'Open Steam Store',
      run: () => {
        if (d.newsError && !deal) return this.loadInfoNews(this.infoToken);
        this.close();
        if (deal) this.router.open('storeapp', { appid: deal.appid, item: deal });
        else this.router.open('store');
      },
    };

    const storage = d.storage ? storageInfoSummary(d.storage) : null;
    const systemCard = {
      id: 'system', x: 2, y: 2, icon: 'storage', title: 'System',
      body:
        d.storage === null
          ? [line(t('Checking free space…'))]
          : storage && storage.total
            ? [
                line(t('Free space: {free} of {total}', { free: fmtDownloadBytes(storage.free, 'binary'), total: fmtDownloadBytes(storage.total, 'binary') })),
                bar((storage.free / storage.total) * 100),
              ]
            : [line(t('Free space unavailable'), d.storageError ? t('Could not read the drives.') : '')],
      action: 'Open Storage',
      run: () => {
        this.close();
        this.router.open('settings', { category: 'storage' });
      },
    };

    // A wishlist game on sale takes the News card's place (V7.1): the
    // panel's own deal is less important than yours. Read from the
    // saved list only — prices were checked when Home/a store opened,
    // never behind a game. No sale, no change to the panel.
    const wishDeals = wishlistDeals();
    const wishlistCard = wishDeals.length
      ? {
          id: 'wishlist', x: 2, y: 1, icon: 'heart', title: 'Wishlist on Sale',
          badge: String(wishDeals.length), badgeClass: 'green',
          body: [
            line(
              wishDeals[0].name,
              t('-{discount}% · {price} on {store}', {
                discount: wishDeals[0].lastDiscount,
                price: wishDeals[0].lastFinal || '',
                store: wishDeals[0].store === 'epic' ? 'Epic' : 'Steam',
              })
            ),
          ].filter(Boolean),
          action: 'Open Wishlist',
          run: () => {
            this.close();
            this.router.open(wishDeals[0].store === 'epic' ? 'epicstore' : 'store', { tab: 'wishlist' });
          },
        }
      : null;

    const cards = [updatesCard, freeCard, friendsCard, downloadsCard, achievementsCard, wishlistCard || newsCard, systemCard];
    // New Year countdown (V69): only on December 31, worked out when the
    // menu opens — no clock watcher, nothing behind a game. After
    // midnight the card simply is not there. It takes the bottom row's
    // first two columns for that one day (quickmenu.css .has-countdown).
    const cd = newYearCountdown();
    if (cd) {
      const left = cd.hours > 0
        ? t('{h}h {m}min to {year}', { h: cd.hours, m: cd.minutes, year: cd.nextYear })
        : cd.minutes > 0
          ? t('{m}min to {year}', { m: cd.minutes, year: cd.nextYear })
          : t('{s}s to {year}', { s: cd.seconds, year: cd.nextYear });
      cards.push({
        id: 'countdown', x: 0, y: 2, icon: 'sparkle', title: 'New Year Countdown',
        body: [
          h('span', { class: 'qi-countdown-big', text: left }),
          line(t('Colored fireworks at midnight on Home. Playing? Nothing interrupts.')),
        ],
        action: 'Open Appearance',
        run: () => {
          this.close();
          this.router.open('settings', { category: 'appearance' });
        },
      });
    }
    return cards;
  }

  /** Coalesce download/friend ticks while the menu is open: at most one
   *  grid rebuild a second, never a watcher behind a closed menu. */
  scheduleInfoRender() {
    if (!this.ctl || this.style !== 'info' || this.panel || this.infoRenderTimer) return;
    this.infoRenderTimer = setTimeout(() => {
      this.infoRenderTimer = null;
      if (this.ctl && this.style === 'info' && !this.panel) this.renderInfo();
    }, 1000);
  }

  renderInfo() {
    if (!this.infoGrid || this.style !== 'info') return;
    const keep = this.infoNav ? this.infoNav.index : 0;
    this.infoCards = this.infoCardDefs();
    const els = this.infoCards.map((c, i) =>
      h(
        'button',
        {
          class: `qm-info-card fx qi-${c.id}`,
          onmouseenter: () => mouseActive() && this.focus('info', i, true),
          onclick: () => {
            this.focus('info', i, true);
            this.activateInfo(i);
          },
        },
        h(
          'span',
          { class: 'qi-head' },
          h('span', { class: 'qi-icon', html: icon(c.icon) }),
          h('span', { class: 'qi-title', text: t(c.title) }),
          c.badge ? h('span', { class: `qi-badge${c.badgeClass ? ` ${c.badgeClass}` : ''}`, text: t(c.badge) }) : null
        ),
        h('span', { class: 'qi-body' }, ...c.body),
        h('span', { class: 'qi-action', text: t(c.action) })
      )
    );
    this.infoGrid.classList.toggle('has-countdown', this.infoCards.some((c) => c.id === 'countdown'));
    this.infoGrid.replaceChildren(...els);
    this.infoNav = new FocusList(els, { index: Math.min(keep, els.length - 1) });
    if (this.infoStatus) {
      const g = currentGame();
      this.infoStatus.textContent = g
        ? t('{game} running · updates when the menu opens', { game: g.name })
        : t('Updates when the menu opens');
    }
    if (this.el) this.applyFocus();
  }

  activateInfo(i) {
    const c = this.infoCards && this.infoCards[i];
    if (!c) return;
    sfx.select();
    c.run();
  }

  /** Arrow keys across the information grid; down from its foot is the frequent row. */
  moveInfo(action) {
    const cards = this.infoCards || [];
    const cur = cards[this.infoNav ? this.infoNav.index : 0];
    if (!cur) return false;
    let next = null;
    if (action === 'left' || action === 'right') {
      const dir = action === 'left' ? -1 : 1;
      next = cards
        .filter((c) => c.y === cur.y && (dir < 0 ? c.x < cur.x : c.x > cur.x))
        .sort((a, b) => Math.abs(a.x - cur.x) - Math.abs(b.x - cur.x))[0];
    } else if (action === 'up') {
      next = cards
        .filter((c) => c.x === cur.x && c.y < cur.y)
        .sort((a, b) => b.y - a.y)[0];
    } else if (action === 'down') {
      next = cards
        .filter((c) => c.x === cur.x && c.y > cur.y)
        .sort((a, b) => a.y - b.y)[0];
      if (!next) {
        const frequent = this.frequentItems();
        const wanted = ['home', 'game', 'notifications'][cur.x] || 'home';
        const i = Math.max(0, frequent.findIndex((it) => it.id === wanted));
        this.focus('frequent', i);
        return true;
      }
    }
    if (!next) return false;
    this.focus('info', cards.indexOf(next));
    return true;
  }

  infoAlive(token) {
    return this.ctl && this.style === 'info' && token === this.infoToken;
  }

  async loadInfoFree(token) {
    if (!api.epicStoreQuery) {
      this.infoData.free = [];
      this.infoData.freeError = true;
      return this.renderInfo();
    }
    try {
      const r = await api.epicStoreQuery({ kind: 'free', start: 0, count: 24 });
      if (!this.infoAlive(token)) return;
      this.infoData.free = currentFreeGames((r && r.items) || []);
      this.infoData.freeError = false;
    } catch {
      if (!this.infoAlive(token)) return;
      this.infoData.free = [];
      this.infoData.freeError = true;
    }
    this.renderInfo();
  }

  async loadInfoNews(token) {
    if (!api.storeQuery) {
      this.infoData.news = false;
      this.infoData.newsError = true;
      return this.renderInfo();
    }
    try {
      const lang = { pt: 'brazilian', de: 'german', fr: 'french', es: 'spanish', ru: 'russian', vi: 'vietnamese', zh: 'schinese' }[language()] || 'english';
      const r = await api.storeQuery(
        { start: 0, count: 24, sort: 10, filters: { released_only: true, type_filters: { include_games: true }, price_filters: { min_discount_percent: 1 } } },
        lang
      );
      if (!this.infoAlive(token)) return;
      const owned = new Set(state.games.map((g) => String(g.steamAppId || '')).filter(Boolean));
      const deals = ((r && r.items) || []).filter((it) => it && it.appid && it.name && it.price && it.price.discount > 0 && !owned.has(String(it.appid)));
      deals.sort((a, b) => b.price.discount - a.price.discount);
      this.infoData.news = deals[0] || false;
      this.infoData.newsError = false;
    } catch {
      if (!this.infoAlive(token)) return;
      this.infoData.news = false;
      this.infoData.newsError = true;
    }
    this.renderInfo();
  }

  async loadInfoStorage(token) {
    try {
      const info = await api.storageInfo();
      if (!this.infoAlive(token)) return;
      this.infoData.storage = info || { drives: [] };
      this.infoData.storageError = false;
    } catch {
      if (!this.infoAlive(token)) return;
      this.infoData.storage = { drives: [] };
      this.infoData.storageError = true;
    }
    this.renderInfo();
  }

  async loadInfoAchievements(token) {
    const playing = currentGame();
    const recent = sortGames(gamesIn('game').filter(isInstalled), 'recent');
    const candidates = [];
    for (const g of [playing, ...recent]) {
      if (g && !candidates.some((x) => x.id === g.id)) candidates.push(g);
      if (candidates.length >= 4) break;
    }
    for (const g of candidates) {
      const cached = cachedAchievements(g);
      if (cached && cached.total > 0) {
        if (!this.infoAlive(token)) return;
        this.infoData.achievements = cached;
        this.infoData.achGame = g;
        this.renderInfo();
        return;
      }
    }
    for (const g of candidates) {
      const data = await achievementsFor(g).catch(() => null);
      if (!this.infoAlive(token)) return;
      if (data && data.total > 0) {
        this.infoData.achievements = data;
        this.infoData.achGame = g;
        this.renderInfo();
        return;
      }
    }
    if (!this.infoAlive(token)) return;
    this.infoData.achievements = false;
    this.infoData.achGame = null;
    this.renderInfo();
  }

  /** Read the centre's data once, as the menu opens. Nothing polls. */
  loadInfo() {
    const token = this.infoToken;
    // Wishlist prices as the menu opens — the check itself refuses
    // while a game runs, so opening the menu over a game asks nothing.
    checkWishlistPrices().then(() => {
      if (this.infoAlive(token)) this.renderInfo();
    });
    loadFriends();
    this.loadInfoFree(token);
    this.loadInfoNews(token);
    this.loadInfoStorage(token);
    this.loadInfoAchievements(token);
  }

  /** quiet: no sound (prewarm). */
  open({ quiet = false, prewarm = false } = {}) {
    clearTimeout(this.closedTimer);
    this.closedTimer = 0;
    if (!quiet) sfx.menuIn();
    this.openStyle = sanitizeQuickMenuStyle(state.settings.qmStyle);
    this.zone = this.openStyle === 'classic' ? 'bar' : 'frequent';
    this.panel = null;
    this.cardNav = null;
    this.frequentNav = null;
    this.infoNav = null;
    this.infoCards = [];
    this.infoToken = (this.infoToken || 0) + 1;
    this.infoData = { free: null, freeError: false, news: null, newsError: false, storage: null, storageError: false, achievements: null, achGame: null };
    this.unwatch = watchMedia();
    loadVolume();
    loadOutputs();
    loadInputs();
    // Warm up the slower panels so they usually open fully populated.
    // Wi-Fi is deliberately not warmed up: its search runs only when its
    // panel is entered (wifiPanel's onOpen), never on menu open/preview.
    loadBluetooth();
    loadNightLight();
    loadHdr();
    if (sys.displays === null) loadBrightness();

    this.cardRow = h('div', { class: 'qm-cards' });
    this.frequentRow = h('div', { class: 'qm-frequent-row' });
    this.infoStatus = h('div', { class: 'qm-info-status' });
    this.infoHead = h(
      'div',
      { class: 'qm-info-head' },
      h('div', { class: 'qm-info-title', text: t('Information Centre') }),
      this.infoStatus
    );
    this.infoGrid = h('div', { class: 'qm-info-grid' });

    // Bar
    this.customizing = false;
    this.items = this.barItems();
    this.barNav = null;
    this.el = null;
    this.barRow = h('div', { class: 'qm-bar-row' });
    this.renderFrequent(this.frequentIndex('game') >= 0 ? 'game' : 'home');
    this.renderBar(this.barList()[0]?.id || 'home');
    this.panelHost = h('div', { class: 'qm-panel-host' });
    this.hints = h('div', { class: 'qm-hints' });
    this.hintSig = null;
    this.updateHints();
    // A 30th Anniversary design's art (System › Appearance), as the PS5's
    // control center has it: a corner behind the clock, top right, at its own
    // size, and a band across the bottom behind the cards and the bar.
    const top = designArt('top');
    const bottom = designArt('bottom');
    const bottomBar =
      this.openStyle === 'classic'
        ? [h('div', { class: 'qm-bar' }, this.barRow), this.hints]
        : [
            h(
              'div',
              { class: 'qm-shell' },
              this.frequentRow,
              h('div', { class: 'qm-shell-divider' }),
              h('div', { class: 'qm-bar' }, this.barRow),
              this.hints
            ),
          ];
    this.el = h(
      'div',
      { class: `overlay qm style-${this.openStyle}${this.overlay ? ' in-game' : ''}${bottom ? ' has-art' : ''}` },
      h('div', { class: 'qm-shade' }),
      bottom && h('div', { class: 'qm-art qm-art-bottom', style: { backgroundImage: `url("${bottom.url}")`, aspectRatio: String(bottom.w / bottom.h) } }),
      top && h('div', { class: 'qm-art qm-art-top', style: { backgroundImage: `url("${top.url}")`, width: `${top.w}rem`, height: `${top.h}rem` } }),
      h('div', { class: 'qm-top' }, h('div', { class: 'qm-clock', dataset: { clock: '' } })),
      this.openStyle === 'info' ? this.infoHead : null,
      this.openStyle === 'info' ? this.infoGrid : this.cardRow,
      this.panelHost,
      (this.customMsg = h('div', { class: 'qm-custom-msg', text: t('You can customize your control center. Use L1 and R1 to move a shortcut, and Confirm to show or hide it.') })),
      ...bottomBar
    );
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el || e.target.classList.contains('qm-shade')) this.close();
    });
    this.renderCards(true);
    this.renderInfo();
    this.ticker = setInterval(() => this.tickProgress(), 500);
    // The Friends tab stays current while it is on screen (main asks Steam at most every 30 s).
    this.friendsTicker = setInterval(() => {
      if (this.baseTab('friends')) loadFriends();
      if (this.baseTab('discord')) this.loadDiscordView(true);
    }, 30000);
    this.ctl = mountOverlay(this.el, (a, meta) => this.handle(a, meta), {
      dimApp: true,
      closeDelay: 340,
      onClose: () => {
        this.ctl = null;
        clearInterval(this.ticker);
        clearInterval(this.friendsTicker);
        clearTimeout(this.panelOpenTimer);
        clearTimeout(this.adjustOffTimer);
        clearTimeout(this.seekTimer);
        clearInterval(this.fpsTimer);
        clearTimeout(this.fpsApplyTimer);
        this.fpsTimer = null;
        this.adjusting = null;
        if (this.unwatch) this.unwatch();
        this.unwatch = null;
        this.panel = null;
        this.el = null;
        this.cardRow = null;
        this.frequentRow = null;
        this.infoHead = null;
        this.infoGrid = null;
        this.infoStatus = null;
        this.barRow = null;
        this.panelHost = null;
        this.hints = null;
        this.customMsg = null;
        this.barNav = null;
        this.cardNav = null;
        this.frequentNav = null;
        this.infoNav = null;
        this.infoCards = [];
        this.infoToken = (this.infoToken || 0) + 1;
        this.openStyle = null;
        this.dcGuilds = null;
        this.dcDirect = null;
        this.dcChannels = null;
      },
    });
    this.updateBadge();
    this.updateEq();
    this.updatePartyIcon();
    emit('clock');
    this.applyFocus();
    if (!prewarm && this.openStyle === 'panel') this.previewFrequent(this.frequentNav.index);
    if (!prewarm && this.openStyle === 'info') this.loadInfo();
  }

  /**
   * Build the menu once, unseen: the in-game window does it right after its
   * page loads, while the window is still hidden (at the screen's size). Its
   * fonts, text shaping, pictures and code are then ready, so the first PS
   * button press over a game doesn't stutter: that open alone spent ~130 ms
   * laying out, shaping text and decoding before its first full frame, while
   * its animations ran on.
   */
  async prewarm() {
    if (this.ctl) return;
    this.open({ quiet: true, prewarm: true });
    const el = this.el;
    el.classList.add('prewarm');
    this.prewarming = el;
    try {
      await document.fonts.ready;
      el.getBoundingClientRect();
      await Promise.all([...el.querySelectorAll('img')].map((i) => i.decode().catch(() => {})));
      el.getBoundingClientRect();
    } finally {
      this.endPrewarm();
    }
  }

  /** Put the unseen menu away (at once when the real one is wanted meanwhile). */
  endPrewarm() {
    const el = this.prewarming;
    if (!el) return;
    this.prewarming = null;
    if (this.ctl && this.el === el) {
      const cb = this.onClosed;
      this.onClosed = null;
      this.close({ quiet: true });
      this.onClosed = cb;
    }
    el.remove();
  }

  updateBadge() {
    if (!this.el) return;
    const n = state.notifications.filter((x) => !x.read).length;
    this.el.querySelectorAll('.qm-badge').forEach((b) => {
      b.textContent = n ? String(n) : '';
      b.style.display = n ? '' : 'none';
    });
  }

  updatePartyIcon() {
    const b = this.el && this.el.querySelector('.qm-party');
    if (!b) return;
    const connected = inCall();
    const muted = !!(party.state?.voice?.mute || party.state?.voice?.deaf);
    // How many Steam friends are online, next to the icon (as the PS5 shows it).
    const n = onlineCount();
    const el = b.querySelector('.qm-online');
    if (el) {
      const mic = connected
        ? `<span class="qm-voice${muted ? ' muted' : ''}" role="img" aria-label="${escapeHtml(t(muted ? 'Microphone muted' : 'In voice chat'))}">${icon(muted ? 'micOff' : 'mic')}</span>`
        : '';
      const html = (n ? `<i></i>${n}` : '') + mic;
      if (el.innerHTML !== html) el.innerHTML = html;
    }
  }

  updateEq() {
    const playing = !!(sys.media && sys.media.active && sys.media.status === 'Playing');
    this.el && this.el.querySelector('.qm-music')?.classList.toggle('playing', playing);
  }

  onMedia() {
    this.updateEq();
    if (this.style !== 'info' && this.cardSignature() !== this.cardSig && !this.panel) this.renderCards(false);
    if (this.panel && this.panel.player) this.updatePlayer();
    this.tickProgress();
    this.updateHints();
  }

  /**
   * The button prompts at the bottom: Options customizes the control center;
   * on the Music card (PS5) □ plays or pauses and Options opens its menu.
   */
  updateHints() {
    if (!this.hints) return;
    let list = this.style === 'classic' ? [['options', 'Customize']] : [['confirm', 'Select'], ['back', 'Back'], ['options', 'Customize']];
    if (this.customizing) list = [];
    else if (this.panel && this.panel.player) {
      const m = sys.media;
      list = m && m.active ? [['x', m.status === 'Playing' ? 'Pause' : 'Play'], ['options', 'Options']] : [['options', 'Options']];
    }
    const sig = JSON.stringify(list);
    if (sig === this.hintSig) return;
    this.hintSig = sig;
    renderHints(this.hints, list);
    this.hints.classList.remove('raised', 'under-card');
    this.hints.style.right = '';
    this.hints.style.top = '';
    // The panel styles keep their prompts in the shell's foot, as mocked.
    if (this.style !== 'classic') return;
    const card = this.panel && this.panel.player ? this.panel.el : null;
    if (card) {
      // As in the PS5's screenshot: the prompts' glyphs 2.6rem under the
      // card, their end 1.3rem in from its right edge. (Its laid-out place:
      // the card may still be sliding in.)
      this.hints.classList.add('under-card');
      const u = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
      let x = 0;
      let y = 0;
      let e = card;
      while (e && e !== this.el) {
        x += e.offsetLeft;
        y += e.offsetTop;
        e = e.offsetParent;
      }
      if (e !== this.el) ({ offsetLeft: x, offsetTop: y } = card);
      this.hints.style.right = `${Math.max(0, this.el.clientWidth - (x + card.offsetWidth) + 1.3 * u)}px`;
      this.hints.style.top = `${y + card.offsetHeight + 2.4 * u}px`;
      return;
    }
    requestAnimationFrame(() => {
      const last = this.barNav && this.barNav.els[this.barNav.els.length - 1];
      if (!last || !this.hints.isConnected) return;
      const u = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
      this.hints.classList.toggle('raised', this.hints.getBoundingClientRect().left < last.getBoundingClientRect().right + 2 * u);
    });
  }

  tickProgress() {
    const m = sys.media;
    if (!m || !m.active || !this.el) return;
    const p = m.duration > 0 ? (mediaPosition() / m.duration) * 100 : 0;
    this.el.querySelectorAll('.qcm-bar').forEach((b) => setSlider(b, p));
    const seek = this.panel && this.panel.player && this.panel.el.querySelector('.qp-row.t-seek');
    if (seek) {
      setSlider(seek.querySelector('.mp-progress'), p);
      seek.querySelector('.mp-t0').textContent = fmtTime(mediaPosition());
      seek.querySelector('.mp-t1').textContent = m.duration > 0 ? fmtTime(m.duration) : '';
    }
  }

  /**
   * The cards as the PS5's carousel: the selected one grows (upwards, from the
   * row's bottom line) and the row slides so it stands in the slot at the
   * left, the one before it peeking in at the edge (css: .qm-cards, --qi).
   * A card the mouse points at grows in place, so the row doesn't slide away
   * from under the pointer.
   */
  layoutCards() {
    if (!this.cardRow || !this.cardNav) return;
    this.cardRow.classList.toggle('active', this.zone === 'cards');
    if (!this.cardMouse) this.cardRow.style.setProperty('--qi', String(Math.max(0, this.cardNav.index)));
  }

  focus(zone, i, fromMouse = false) {
    this.cardMouse = fromMouse && zone === 'cards';
    if (zone !== this.zone && !fromMouse) sfx.move();
    this.zone = zone;
    if (zone === 'cards' && this.cardNav) this.cardNav.set(i);
    if (zone === 'bar' && this.barNav) this.barNav.set(i);
    if (zone === 'frequent' && this.frequentNav) this.frequentNav.set(i);
    if (zone === 'info' && this.infoNav) this.infoNav.set(i);
    this.applyFocus();
  }

  applyFocus() {
    // The focus left the slider being moved (the mouse, say): it's done.
    if (this.adjusting && !(this.zone === 'panel' && this.panel && this.panel.nav.current === this.adjusting)) this.endAdjust(true);
    this.layoutCards();
    this.cardNav && this.cardNav.blur();
    this.barNav && this.barNav.blur();
    this.frequentNav && this.frequentNav.blur();
    this.infoNav && this.infoNav.blur();
    if (this.panel) this.panel.nav.blur();
    if (this.panel && this.panel.rail) this.panel.rail.forEach((el, i) => el.classList.toggle('focused', this.zone === 'rail' && i === this.panel.railIndex));
    if (this.zone === 'cards' && this.cardNav) this.cardNav.refocus();
    else if (this.zone === 'bar' && this.barNav) this.barNav.refocus();
    else if (this.zone === 'frequent' && this.frequentNav) this.frequentNav.refocus();
    else if (this.zone === 'info' && this.infoNav) this.infoNav.refocus();
    else if (this.zone === 'panel' && this.panel) {
      this.panel.nav.refocus();
      this.scrollToRow(this.panel.nav.current);
    }
    // A preview panel keeps its first row ringed beside the lit frequent
    // button, as in the mock; Confirm steps into it.
    if (this.panel && this.panel.preview && this.zone === 'frequent') this.panel.nav.refocus();
    if (this.barNav) this.barNav.els.forEach((el, i) => el.classList.toggle('active', !!this.panel && i === this.panel.index));
    if (this.frequentNav) {
      const frequent = this.frequentItems();
      this.frequentNav.els.forEach((el, i) => el.classList.toggle('active', !!this.panel && frequent[i] && frequent[i].id === this.panel.id));
    }
    if (this.panel) this.panel.nav.els.forEach((el) => this.renderRow(el));
  }

  /**
   * Keep the focused row in view: on the first row the list goes back to its
   * very top (its title and anything above the row show again); a row right
   * under a section title ("Online: 4") brings the title along.
   */
  scrollToRow(cur) {
    if (!cur || !this.panel) return;
    const els = this.panel.nav.els;
    const first = els.find((el) => !el.classList.contains('disabled'));
    const box = this.panel.el.querySelector('.gb-main') || this.panel.el;
    if (cur === first) {
      box.scrollTop = 0;
      return;
    }
    const prev = cur.previousElementSibling;
    if (prev && prev._row && prev._row.type === 'section') prev.scrollIntoView({ block: 'nearest' });
    cur.scrollIntoView({ block: 'nearest' });
  }

  /** Cards that open a panel get their select sound from openPanel(); the rest play it here. */
  activateCard(i) {
    const c = this.cards[i];
    if (!c) return;
    if (!c.panel) sfx.select();
    c.run();
  }

  activateBar(i) {
    const it = this.barList()[i];
    if (!it) return;
    if (it.panel) this.openPanel(i, { item: it, returnZone: 'bar', returnIndex: i });
    else {
      sfx.select();
      it.run();
    }
  }

  /* ---------------------------------------------------------------- */
  /* Panels                                                            */
  /* ---------------------------------------------------------------- */

  openPanel(i, { keepIndex = null, item = null, preview = false, silent = false, returnZone = null, returnIndex = null } = {}) {
    const it = item || this.barList()[i];
    if (!it || !it.panel) return;
    if (this.adjusting) this.endAdjust(true);
    const same = !!(this.panel && this.panel.id === it.id);
    const rebuild = keepIndex !== null && same;
    if (!rebuild && same) {
      this.closePanel();
      return;
    }
    const old = rebuild ? this.panel : null;
    if (!rebuild && !silent) sfx.select();
    if (i >= 0 && this.barNav) this.barNav.set(i);
    const def = it.panel();
    const rows = def.rows.map((r, ri) => {
      const el = h('button', {
        class: `qp-row fx fx-in t-${r.type || 'action'}${r.danger ? ' danger' : ''}${r.desc ? ' has-desc' : ''}${r.cls ? ` ${r.cls}` : ''}`,
        onmouseenter: () => {
          if (mouseActive() && this.panel && r.type !== 'section' && !el.classList.contains('disabled')) {
            this.claimPanel();
            this.zone = 'panel';
            this.panel.nav.set(ri);
            this.applyFocus();
          }
        },
        onclick: (e) => {
          this.claimPanel();
          this.zone = 'panel';
          this.panel.nav.set(ri);
          const btn = e.target.closest('[data-bi]');
          if (btn) r.bi = Number(btn.dataset.bi);
          this.applyFocus();
          if (r.type !== 'range') this.activateRow(r, el);
        },
      });
      el._row = r;
      if (r.bi === undefined) r.bi = r.defaultButton || 0;
      this.renderRow(el);
      // The Music card's track position, dragged; its volume (the playing
      // app's own, not the system's), once its button made it a slider.
      if (r.type === 'seek') dragSlider(el, (p) => this.seekTo(p));
      if (r.volume) {
        dragSlider(el, (p) => {
          const mv = mediaVolume();
          if (this.adjusting !== el || !mv) return;
          const v = Math.round(p / 4) * 4;
          if (v !== mv.volume) {
            setMediaVolume(v);
            this.renderRow(el);
          }
        });
      }
      if (r.type === 'range') {
        dragSlider(el, (p) => {
          const step = r.step || 5;
          let v = Math.round(((p / 100) * (r.max || 100)) / step) * step;
          if (r.fps && v > 0 && v < 10) v = 10;
          if (v !== r.value()) {
            r.set(v);
            this.renderRow(el);
          }
        });
      }
      return el;
    });
    const player = def.player ? this.buildPlayer() : null;
    const headIcon = def.tabs ? '' : it.game ? `<span class="qp-game-ic"><img src="${escapeHtml(gameIconUrl(it.game) || '')}" alt=""></span>` : '';
    let content = [
      h('div', {
        class: `qp-head${def.headClass ? ` ${def.headClass}` : ''}`,
        html: def.headHtml || `${headIcon}<span>${escapeHtml(t(def.title || it.label))}</span>${def.subtitle ? `<em>${escapeHtml(t(def.subtitle))}</em>` : ''}`,
      }),
      player,
      rows.length ? h('div', { class: 'qp-rows' }, ...rows) : h('div', { class: 'qp-empty', text: t(def.empty || 'Nothing here') }),
    ].filter(Boolean);
    // The Game Base: its tabs on a rail at the left, the open one's content beside it.
    let rail = null;
    if (def.tabs) {
      rail = def.tabs.map((tb) =>
        h('button', {
          class: `gb-tab fx gb-${tb.id}${tb.id === def.tab ? ' on' : ''}`,
          title: t(tb.label),
          html: (ps5Icon(tb.icon) || (RAIL_ICONS[tb.icon] ? railIcon(tb.icon) : icon(tb.icon))) + '<i class="gb-dot"></i>',
          onclick: () => {
            this.zone = 'rail';
            this.switchTab(tb.id);
          },
        })
      );
      content = [h('div', { class: 'gb-rail' }, ...rail), h('div', { class: 'gb-main' }, ...content)];
    }
    let panelEl;
    if (rebuild) {
      // Swap the content of the panel that is already on screen, so its
      // entrance animation keeps running and the size change is smooth.
      panelEl = this.panel.el;
      const from = panelEl.offsetHeight;
      panelEl.replaceChildren(...content);
      panelEl.style.transition = 'none';
      panelEl.style.height = '';
      const to = panelEl.offsetHeight;
      if (Math.abs(to - from) > 1) {
        panelEl.style.height = `${from}px`;
        void panelEl.offsetHeight;
        panelEl.style.transition = 'height 0.3s var(--ps5-blast)';
        panelEl.style.height = `${to}px`;
        clearTimeout(panelEl._hTimer);
        panelEl._hTimer = setTimeout(() => {
          panelEl.style.height = '';
          panelEl.style.transition = '';
        }, 340);
      } else {
        panelEl.style.transition = '';
      }
    } else {
      if (this.panel) this.dismissPanelEl(this.panel.el);
      const roomy = it.wide || def.rows.some((r) => r.type === 'range');
      panelEl = h('div', { class: `qm-panel${roomy ? ' wide' : ''}${def.tabs ? ' gamebase' : ''}${def.panelClass ? ` ${def.panelClass}` : ''}${preview ? ' preview' : ''}` }, ...content);
      this.panelHost.append(panelEl);
      if (this.style === 'classic') {
        const btn = i >= 0 ? this.barNav.els[i] : null;
        const pw = panelEl.offsetWidth;
        const cx = btn ? btn.getBoundingClientRect().left + btn.getBoundingClientRect().width / 2 : window.innerWidth / 2;
        panelEl.style.left = `${clamp(cx - pw / 2, 24, window.innerWidth - pw - 24)}px`;
      }
    }
    const first = def.initial ?? Math.max(0, def.rows.findIndex((r) => r.type !== 'section'));
    const nav = new FocusList(rows, { index: rebuild ? Math.max(first, Math.min(keepIndex, rows.length - 1)) : first });
    const tabs = def.tabs || null;
    this.panel = {
      index: i,
      id: it.id,
      item: it,
      el: panelEl,
      nav,
      rows: def.rows,
      player,
      dlIds: def.dlIds,
      rail,
      tabs,
      railIndex: tabs ? tabs.findIndex((x) => x.id === def.tab) : -1,
      sig: def.sig,
      preview: rebuild ? !!old.preview : preview,
      returnZone: returnZone || (old && old.returnZone) || 'bar',
      returnIndex: returnIndex ?? (old ? old.returnIndex : Math.max(0, i)),
      onOpen: def.onOpen || null,
      onOpenCalled: rebuild ? !!old.onOpenCalled : false,
    };
    panelEl.classList.toggle('preview', this.panel.preview);
    if (rail) this.renderRail();
    if (!rebuild) {
      this.zone = preview ? 'frequent' : rows.length ? 'panel' : rail ? 'rail' : this.panel.returnZone;
      if (!preview && def.onOpen) {
        this.panel.onOpenCalled = true;
        def.onOpen();
      }
    } else {
      if (def.onOpen && def.tab !== undefined && def.tab !== this.lastTabOpened && !this.panel.preview) {
        this.panel.onOpenCalled = true;
        def.onOpen();
      }
      if (this.zone === 'panel' && !rows.length) this.zone = rail ? 'rail' : this.panel.returnZone;
    }
    this.lastTabOpened = def.tab;
    this.setPanelOpen(true);
    if (player) this.updatePlayer();
    this.applyFocus();
    this.tickProgress();
    this.updateHints();
  }

  /** Re-render the open panel in place (e.g. after async data arrived). */
  rebuildPanel() {
    if (!this.panel) return;
    this.openPanel(this.panel.index, { keepIndex: Math.max(0, this.panel.nav.index), item: this.panel.item });
  }

  /** Play the exit animation of a panel element, then remove it. */
  dismissPanelEl(el) {
    if (!el || el._dismissed) return;
    if (this.adjusting && el.contains(this.adjusting)) this.endAdjust(true);
    el._dismissed = true;
    el.classList.add('out');
    const done = () => el.remove();
    el.addEventListener('animationend', done, { once: true });
    setTimeout(done, 400);
  }

  /** The cards row hides while a panel is open; bring it back only after the panel has left. */
  setPanelOpen(open) {
    this.updateHints();
    clearTimeout(this.panelOpenTimer);
    if (open) {
      this.el.classList.add('panel-open');
      return;
    }
    this.panelOpenTimer = setTimeout(() => {
      if (this.panel || !this.el) return;
      if (this.style !== 'info' && this.cardSignature() !== this.cardSig) this.renderCards(false);
      this.el.classList.remove('panel-open');
    }, 200);
  }

  refreshRows(id) {
    if (!this.panel || this.panel.id !== id) return;
    this.panel.nav.els.forEach((el) => this.renderRow(el));
    const si = this.barIndex('sound');
    const ic = si >= 0 && this.barNav && this.barNav.els[si] ? this.barNav.els[si].querySelector('.qm-ic') : null;
    if (ic) ic.innerHTML = icon(solid(sys.muted || sys.volume === 0 ? 'mute' : 'volume'));
  }

  closePanel() {
    if (!this.panel) return;
    const { returnZone = 'bar', returnIndex = 0 } = this.panel;
    clearInterval(this.fpsTimer);
    this.fpsTimer = null;
    this.lastTabOpened = undefined;
    this.dcView = null;
    this.dismissPanelEl(this.panel.el);
    this.panel = null;
    this.zone = returnZone;
    const nav = { cards: this.cardNav, bar: this.barNav, frequent: this.frequentNav, info: this.infoNav }[returnZone];
    if (nav && nav.els.length) nav.set(Math.max(0, Math.min(returnIndex, nav.els.length - 1)));
    this.refreshBar();
    sfx.back();
    this.setPanelOpen(false);
    this.applyFocus();
  }

  renderRow(el) {
    const r = el._row;
    const focused = el.classList.contains('focused');
    // Only touch the DOM when something changed, so focus animations keep running.
    const put = (html) => {
      if (el._html !== html) {
        el._html = html;
        // Playback updates can arrive during the press animation. Keep the
        // button nodes alive while updating their icons and focus state.
        if (r.type === 'buttons' && !r.search && el.querySelector('.qp-btns')) {
          const template = document.createElement('template');
          template.innerHTML = html;
          const current = el.querySelectorAll('.qp-btn');
          const next = template.content.querySelectorAll('.qp-btn');
          if (current.length === next.length) {
            current.forEach((btn, i) => {
              const pressed = btn.classList.contains('pressed');
              btn.className = next[i].className + (pressed ? ' pressed' : '');
              btn.title = next[i].title;
              if (btn.innerHTML !== next[i].innerHTML) btn.innerHTML = next[i].innerHTML;
            });
            const labels = el.querySelectorAll('.qp-btnlbl');
            template.content.querySelectorAll('.qp-btnlbl').forEach((label, i) => {
              if (labels[i]) labels[i].textContent = label.textContent;
            });
            return;
          }
        }
        el.innerHTML = html;
      }
    };
    if (r.type === 'buttons' && r.search) {
      const [pill, sq] = r.buttons();
      put(`<span class="gb-search"><span class="gb-pill fx${focused && r.bi === 0 ? ' sel' : ''}" data-bi="0"><span>${escapeHtml(t(pill.label))}</span></span><span class="gb-sq fx${focused && r.bi === 1 ? ' sel' : ''}" data-bi="1" title="${escapeHtml(t(sq.label))}">${icon(sq.icon)}</span></span>`);
      return;
    }
    // Discord tab: Direct Voice Chats, a server, a voice channel / direct chat (who is in it on the right).
    if (r.type === 'dc') {
      const d = r.item();
      const lead = r.lead === 'phone'
        ? `<span class="dc-phone">${icon('phoneCall')}</span>`
        : r.lead === 'voice'
          ? `<span class="dc-vic">${icon(d.stage ? 'mic' : 'volume')}</span>`
          : `<span class="dc-gicon">${d.icon ? `<img src="${escapeHtml(d.icon)}" alt="" loading="lazy">` : `<b>${escapeHtml(initials(d.name))}</b>`}</span>`;
      const people = d.members || d.voice || [];
      const stack = people.length
        ? `<span class="dc-stack">${people.slice(0, 2).map((m) => `<span class="dc-av">${avatarFor(m)}</span>`).join('')}<span class="dc-count">${people.length}</span></span>`
        : '';
      const here = r.current && r.current();
      put(`${lead}<span class="qp-text"><span class="dc-name">${escapeHtml(t(d.name))}</span>${here ? `<span class="dc-here">${escapeHtml(t('You’re in this voice chat'))}</span>` : ''}</span>${stack}<i class="gb-sep"></i>`);
      return;
    }
    if (r.type === 'friend') {
      const f = r.friend();
      if (!f) return;
      el.classList.toggle('off', f.state === 'offline');
      const av = f.avatar ? `<img src="${escapeHtml(f.avatar)}" alt="" loading="lazy">` : avatarFor({ id: f.id, name: f.name });
      const dot = f.state === 'offline' ? '' : `<i class="gb-status ${f.state}"></i>`;
      put(
        `<span class="gb-av">${av}${dot}</span><span class="qp-text"><span class="gb-name">${escapeHtml(f.name)}</span><span class="gb-pres">${f.game ? icon('gamepad') : ''}<span>${escapeHtml(presenceText(f))}</span></span></span><i class="gb-sep"></i>`
      );
      return;
    }
    if (r.type === 'seek') {
      // The Music card's track position (PS5): a thin bar, the times under it at
      // either end; focused (when the app lets it seek), ← → move it 10 s.
      const m = sys.media;
      el.classList.toggle('disabled', !(m && m.active && m.canSeek && m.duration > 0));
      el.classList.toggle('idle', !(m && m.active));
      put(`<span class="mp-progress">${sliderHtml(0, 'thin')}</span><span class="mp-times"><span class="mp-t0"></span><span class="mp-t1"></span></span>`);
      return;
    }
    if (r.type === 'buttons' && r.volume && this.adjusting === el) {
      // Its volume button made the row a slider (the PS5's volume slider there,
      // 25 steps): the playing app's volume only.
      const mv = mediaVolume();
      put(`<span class="qp-vol"><span class="qp-ic">${icon(solid(!mv || mv.muted || !mv.volume ? 'mute' : 'volume'))}</span>${sliderHtml(mv ? mv.volume : 0)}</span>`);
      return;
    }
    if (r.type === 'buttons' && r.fpsPresets) {
      put(`<span class="qp-fps-presets">${r
        .buttons()
        .map((b, bi) => `<span class="qp-fps-pill fx${b.on ? ' on' : ''}${focused && bi === r.bi ? ' sel' : ''}" data-bi="${bi}">${escapeHtml(t(b.label))}</span>`)
        .join('')}</span>`);
      return;
    }
    if (r.type === 'buttons') {
      put(`<span class="qp-btns${r.labels ? ' labelled' : ''}${r.plain ? ' plain' : ''}">${r
        .buttons()
        .map((b, bi) => {
          const key = b.key ? `<span class="qp-key">${glyph(b.key)}</span>` : '';
          const btn = `<span class="qp-btn fx${b.big ? ' big' : ''}${b.on ? ' on' : ''}${b.danger ? ' danger' : ''}${focused && bi === r.bi ? ' sel' : ''}${b.disabled ? ' disabled' : ''}"${r.labels ? '' : ` data-bi="${bi}"`} title="${escapeHtml(t(b.label))}">${icon(b.icon)}${key}</span>`;
          return r.labels ? `<span class="qp-btnwrap" data-bi="${bi}">${btn}<span class="qp-btnlbl">${escapeHtml(t(b.label))}</span></span>` : btn;
        })
        .join('')}</span>`);
      return;
    }
    // Greyed out (and skipped by up / down); section titles are never focused.
    el.classList.toggle('disabled', r.type === 'section' || !!(typeof r.disabled === 'function' ? r.disabled() : r.disabled));
    if (r.type === 'section') {
      put(`<span class="qp-section">${escapeHtml(t(typeof r.label === 'function' ? r.label() : r.label))}</span>`);
      return;
    }
    if (r.type === 'app') {
      // A running app in the tray: its own icon, its name, and that it is
      // running (never game language: no playtime, no close).
      const a = r.app;
      const img = a && gameIconUrl(a);
      put(
        `<span class="qp-app-ic">${img ? `<img src="${escapeHtml(img)}" alt="">` : icon('grid')}</span><span class="qp-text"><span class="qp-label">${escapeHtml(a ? a.name : '')}</span><span class="qp-sub qp-app-sub"><i class="qp-app-dot"></i>${escapeHtml(t('Running'))}</span></span>`
      );
      return;
    }
    if (r.type === 'download') {
      const d = r.download();
      if (!d) return;
      const g = d.gameId ? findGame(d.gameId) : null;
      const img = g && gameIconUrl(g);
      const left = d.status === 'downloading' ? fmtLeft(d.eta) : '';
      put(
        `<span class="qp-dl-cover">${img ? `<img src="${escapeHtml(img)}" alt="">` : icon('download')}</span><span class="qp-text"><span class="qp-label">${escapeHtml(d.name)}</span><span class="qp-dl-line"><span>${escapeHtml(dlStatus(d))}</span><span>${escapeHtml(left)}</span></span><span class="qp-dl-bar${pulsing(d) ? ' pulse' : ''}"><i style="width:${Math.max(d.status === 'downloading' ? 1 : 0, Math.round(progressOf(d) * 1000) / 10)}%"></i></span></span>`
      );
      return;
    }
    if (r.type === 'member') {
      const m = r.member();
      if (!m) return;
      const flags = `${m.deaf ? icon('headphonesOff') : ''}${m.mute ? icon('micOff') : ''}`;
      put(
        `<span class="qp-avatar${m.speaking ? ' speaking' : ''}">${avatarFor(m)}</span><span class="qp-text"><span class="qp-label">${escapeHtml(m.name)}</span><span class="qp-sub">${escapeHtml(
          m.self ? 'You' : m.volume !== 100 ? `Volume ${m.volume}%` : m.speaking ? 'Speaking' : 'In call'
        )}</span></span><span class="qp-flags">${flags}</span>`
      );
      return;
    }
    const val = typeof r.value === 'function' ? r.value() : r.value;
    if (r.type === 'range') {
      const ic = typeof r.icon === 'function' ? r.icon() : r.icon;
      // As on the PS5's Sound card: icon, name and the slider on one line.
      const valueText = r.valueText ? `<span class="qp-val qp-range-val">${escapeHtml(t(r.valueText()))}</span>` : '';
      put(`${ic ? `<span class="qp-ic">${icon(solid(ic))}</span>` : ''}<span class="qp-text"><span class="qp-label">${escapeHtml(t(r.label))}</span></span>${sliderHtml((val / (r.max || 100)) * 100)}${valueText}`);
      return;
    }
    let right = '';
    if (r.type === 'toggle') right = `<span class="switch${val ? ' on' : ''}"><i></i></span>`;
    else if (val !== undefined && val !== null && val !== '') right = `<span class="qp-val">${escapeHtml(t(val))}</span>`;
    // Something drawn on the right instead of a value (a controller's battery).
    if (r.rightHtml) right += r.rightHtml();
    if (r.chevron) right += `<span class="qp-chev">${icon('chevronRight')}</span>`;
    // A secondary line and a description (PS5: the description shows under the focused row only, see quickmenu.css .qp-desc).
    const sub = typeof r.sub === 'function' ? r.sub() : r.sub;
    const descText = typeof r.desc === 'function' ? r.desc() : r.desc;
    const desc = descText ? `<span class="qp-desc"><span>${escapeHtml(t(descText))}</span></span>` : '';
    el.classList.toggle('has-desc', !!descText);
    el.classList.toggle('has-sub', !!sub);
    put(`${r.icon ? `<span class="qp-ic">${icon(solid(typeof r.icon === 'function' ? r.icon() : r.icon))}</span>` : ''}<span class="qp-text"><span class="qp-label">${escapeHtml(t(typeof r.label === 'function' ? r.label() : r.label))}</span>${sub ? `<span class="qp-sub">${escapeHtml(t(sub))}</span>` : ''}${desc}</span>${right}`);
  }

  async activateRow(r, el) {
    if (typeof r.disabled === 'function' ? r.disabled() : r.disabled) {
      sfx.bump();
      return;
    }
    if (r.type === 'toggle') {
      sfx.toggle(!(typeof r.value === 'function' ? r.value() : r.value));
      await r.toggle();
      this.renderRow(el);
    } else if (r.type === 'range') {
      if (this.adjusting === el) this.endAdjust();
      else this.startAdjust(el);
    } else if (r.type === 'buttons') {
      const b = r.buttons()[r.bi];
      if (!b || b.disabled) return sfx.bump();
      if (b.adjust) {
        this.startAdjust(el);
        this.renderRow(el);
        return;
      }
      sfx.select();
      const hit = el.querySelector(`[data-bi="${r.bi}"]`);
      const btn = hit && (hit.classList.contains('qp-btn') ? hit : hit.querySelector('.qp-btn'));
      if (btn) {
        btn.classList.remove('pressed');
        void btn.offsetWidth;
        btn.classList.add('pressed');
      }
      await b.run(el);
      if (el.isConnected) this.renderRow(el);
    } else if (r.run) {
      sfx.select();
      await r.run(el);
      // Other rows can depend on this one (Controller › Emulated Controller).
      if (this.panel && el.isConnected) this.panel.nav.els.forEach((x) => this.renderRow(x));
    }
  }

  /**
   * Moving a slider, as on the PS5: ✕ on it and the rest of the card dims
   * while its knob grows; ← → move it, ✕ or ○ ends it (css/quickmenu.css).
   * Without ✕, ← → leave it as it is.
   */
  startAdjust(el) {
    if (!this.panel || this.adjusting === el) return;
    this.endAdjust(true);
    this.adjusting = el;
    sfx.select();
    clearTimeout(this.adjustOffTimer);
    this.panel.el.classList.remove('adjust-off');
    this.panel.el.classList.add('adjust-on');
    el.classList.add('adjusting');
  }

  endAdjust(quiet = false) {
    const el = this.adjusting;
    if (!el) return false;
    this.adjusting = null;
    el.classList.remove('adjusting');
    if (el._row && el._row.volume && el.isConnected) this.renderRow(el);
    const panel = el.closest('.qm-panel');
    if (panel) {
      panel.classList.remove('adjust-on');
      panel.classList.add('adjust-off');
      clearTimeout(this.adjustOffTimer);
      this.adjustOffTimer = setTimeout(() => panel.classList.remove('adjust-off'), 150);
    }
    if (!quiet) sfx.back();
    return true;
  }

  adjustRow(delta) {
    const el = this.panel.nav.current;
    const r = el && el._row;
    if (!r) return false;
    if (r.type === 'range' && this.adjusting !== el) return false;
    if (r.volume && this.adjusting === el) {
      const mv = mediaVolume();
      const v = mv ? clamp(Math.round((mv.volume + delta * 4) / 4) * 4, 0, 100) : 0;
      if (!mv || v === mv.volume) {
        sfx.bump();
        return true;
      }
      setMediaVolume(v);
      sfx.slider(delta > 0);
      this.renderRow(el);
      return true;
    }
    if (r.type === 'seek') {
      const m = sys.media;
      if (!(m && m.active && m.canSeek && m.duration > 0)) return false;
      const sec = clamp(mediaPosition() + delta * 10, 0, m.duration);
      this.seekTo((sec / m.duration) * 100);
      sfx.slider(delta > 0);
      return true;
    }
    if (r.type === 'buttons') {
      const n = r.buttons().length;
      const next = r.bi + delta;
      if (next < 0 || next >= n) {
        sfx.bump();
        return true;
      }
      r.bi = next;
      sfx.move();
      this.renderRow(el);
      return true;
    }
    if (r.type !== 'range') return false;
    if (r.fps) {
      const v = nextFpsLimit(r.value() || 0, delta);
      if (v === sanitizeFpsLimit(r.value() || 0)) {
        sfx.bump();
        return true;
      }
      r.set(v);
      sfx.slider(delta > 0);
      this.renderRow(el);
      // The preset pills and the status line follow the fine value.
      this.panel.nav.els.forEach((x) => { if (x !== el) this.renderRow(x); });
      return true;
    }
    const step = r.step || 5;
    const v = clamp(Math.round(((r.value() || 0) + delta * step) / step) * step, 0, r.max || 100);
    if (v === r.value()) {
      sfx.bump();
      return true;
    }
    r.set(v);
    sfx.slider(delta > 0);
    this.renderRow(el);
    return true;
  }

  /* -------------------------- media player ------------------------- */

  buildPlayer() {
    return h(
      'div',
      { class: 'mp' },
      h('div', { class: 'mp-art' }, h('div', { class: 'mp-art-blur' }), h('img', { class: 'mp-cover', alt: '' }), h('div', { class: 'mp-cover-empty', html: icon('music') })),
      h(
        'div',
        { class: 'mp-meta' },
        h('div', { class: 'mp-app' }),
        h('div', { class: 'mp-title' }),
        h('div', { class: 'mp-artist' })
      )
    );
  }

  updatePlayer() {
    const pl = this.panel && this.panel.player;
    if (!pl) return;
    const m = sys.media;
    const active = !!(m && m.active);
    pl.classList.toggle('idle', !active);
    pl.querySelector('.mp-app').textContent = active ? appName(m.app) : '';
    pl.querySelector('.mp-title').textContent = active ? m.title || t('Unknown title') : t('Nothing is playing');
    pl.querySelector('.mp-artist').textContent = active ? [m.artist, m.album].filter(Boolean).join(' · ') : t('Start music or a video in any app — Spotify, a browser, Media Player…');
    const cover = pl.querySelector('.mp-cover');
    if (sys.art) {
      if (cover.getAttribute('src') !== sys.art) cover.src = sys.art;
      pl.querySelector('.mp-art-blur').style.backgroundImage = `url("${sys.art}")`;
    }
    pl.classList.toggle('has-art', !!sys.art && active);
    this.panel.nav.els.forEach((el) => this.renderRow(el));
  }

  /** Seek the playing track to p (0..100 of it): at once on screen, the app a moment later. */
  seekTo(p) {
    const m = sys.media;
    if (!(m && m.active && m.canSeek && m.duration > 0)) return;
    const sec = (p / 100) * m.duration;
    seekLocal(sec);
    clearTimeout(this.seekTimer);
    this.seekTimer = setTimeout(() => mediaCommand('seek', Math.round(sec)), 250);
    this.tickProgress();
  }

  /**
   * The Music card as the PS5's (its control center's player): the track's
   * position, then volume, previous (L1), play / pause (□), next (R1) and
   * more; the buttons only show their circle when focused. Play / pause is
   * focused first.
   */
  musicPanel() {
    const m = () => sys.media || {};
    const rows = [
      { type: 'seek' },
      {
        type: 'buttons',
        plain: true,
        volume: true,
        defaultButton: 2,
        buttons: () => {
          const on = !!m().active;
          return [
            // The playing app's own volume (Windows' Volume Mixer level), never the system's.
            { icon: !mediaVolume() || mediaVolume().muted || !mediaVolume().volume ? 'mute' : 'soundSpeaking', label: 'Volume', disabled: !mediaVolume(), adjust: true },
            { icon: 'skipPrev', label: 'Previous', key: 'l1', disabled: !on || m().canPrev === false, run: () => mediaCommand('prev') },
            { icon: m().status === 'Playing' ? 'pause' : 'play', label: m().status === 'Playing' ? 'Pause' : 'Play', key: 'x', disabled: !on, run: () => mediaCommand('toggle') },
            { icon: 'skipNext', label: 'Next', key: 'r1', disabled: !on || m().canNext === false, run: () => mediaCommand('next') },
            { icon: 'more', label: 'Options', disabled: !this.musicOptions().length, run: (el) => this.openMusicOptions(el) },
          ];
        },
      },
    ];
    return { title: 'Music', player: true, rows, initial: 1 };
  }

  /** The Music card's options (its … button and Options): shuffle, repeat and the app it controls. */
  musicOptions() {
    const m = sys.media || {};
    const items = [];
    if (m.active && (m.canShuffle || m.shuffle !== undefined)) items.push({ id: 'shuffle', icon: 'shuffle', label: m.shuffle ? 'Shuffle: On' : 'Shuffle: Off', disabled: !m.canShuffle });
    if (m.active && (m.canRepeat || m.repeat !== undefined)) {
      const label = m.repeat === 'Track' ? 'Repeat: One Song' : m.repeat === 'List' ? 'Repeat: All' : 'Repeat: Off';
      items.push({ id: 'repeat', icon: m.repeat === 'Track' ? 'repeatOne' : 'repeat', label, disabled: !m.canRepeat });
    }
    const sessions = (m.sessions || []).filter((x) => x.app);
    if (sessions.length > 1) {
      // The apps playing, beside it (the PS5's submenu).
      items.push({
        id: 'source',
        icon: 'refresh',
        label: 'Switch Source',
        submenu: true,
        run: async () => {
          const pick = await optionsMenu({
            items: sessions.map((x) => ({ id: x.app, label: appName(x.app), checked: x.app === m.app })),
            index: Math.max(0, sessions.findIndex((x) => x.app === m.app)),
          });
          if (pick && pick.id !== m.app) await selectSession(pick.id);
        },
      });
    }
    return items;
  }

  async openMusicOptions(anchor) {
    const items = this.musicOptions();
    if (!items.length) return sfx.bump();
    if (!anchor) {
      sfx.select();
      anchor = this.panel && this.panel.el.querySelector('.qp-btn:last-child');
    }
    const choice = await optionsMenu({ items, anchor, side: 'right' });
    const m = sys.media;
    if (!choice || !m || !m.active) return;
    if (choice.id === 'shuffle') await mediaCommand('shuffle', m.shuffle ? 0 : 1);
    // (Repeat goes round as on the PS5: off, all, one song.)
    else if (choice.id === 'repeat') await mediaCommand('repeat', m.repeat === 'List' ? 1 : m.repeat === 'Track' ? 0 : 2);
  }

  /** L1 / □ / R1 on the Music card: their button, pressed. */
  mediaKey(action) {
    const row = this.panel && this.panel.nav.els.find((el) => el._row && el._row.volume);
    if (!row) return false;
    const bi = { l1: 1, x: 2, r1: 3 }[action];
    const b = row._row.buttons()[bi];
    if (!b || b.disabled) {
      sfx.bump();
      return true;
    }
    sfx.select();
    const btn = row.querySelector(`[data-bi="${bi}"]`);
    if (btn) {
      btn.classList.remove('pressed');
      void btn.offsetWidth;
      btn.classList.add('pressed');
    }
    b.run();
    return true;
  }

  soundPanel() {
    const s = () => state.settings;
    const rows = [];
    if (sys.volume !== null) {
      // Volume and Mute first (Edley's order): the two he reaches for,
      // before the output/input device pickers.
      rows.push(
        {
          type: 'range',
          icon: () => (sys.muted || sys.volume === 0 ? 'mute' : 'soundSpeaking'),
          label: 'Volume',
          step: 2,
          value: () => sys.volume ?? 0,
          set: (v) => setVolume(v),
        },
        { type: 'toggle', icon: 'mute', label: 'Mute', value: () => sys.muted, toggle: () => setMute(!sys.muted) },
        {
          icon: 'qmOutput',
          label: 'Output Device',
          value: () => {
            const d = currentOutput();
            return d ? d.name : sys.outputs === null ? 'Checking…' : 'No playback device';
          },
          run: (el) => pickOutputDevice(el),
        },
        {
          icon: 'qmInput',
          label: 'Input Device',
          value: () => {
            const d = currentInput();
            return d ? d.name : sys.inputs === null ? 'Checking…' : 'No microphone';
          },
          run: (el) => pickInputDevice(el),
        }
      );
    }
    rows.push(
      { type: 'section', label: 'Launcher Sounds' },
      { type: 'toggle', icon: 'music', label: 'Sound Effects', desc: 'Play sounds when you move around and select things.', value: () => s().uiSounds, toggle: () => setSetting('uiSounds', !s().uiSounds) },
      { type: 'range', icon: 'volume', label: 'Interface Volume', value: () => s().uiVolume ?? 60, set: (v) => setSetting('uiVolume', v) }
    );
    return {
      title: 'Sound',
      rows,
      onOpen: () => {
        loadOutputs();
        loadInputs();
      },
    };
  }

  /* ------------------------------ Game Base ----------------------------- */

  /** Is the Game Base open on this tab? */
  baseTab(id) {
    return this.panelIs('party') && (this.gbTab || 'friends') === id;
  }

  /** The Game Base, on its open tab (Friends, Party or Messages), as on the PS5. */
  gameBasePanel() {
    const tab = this.gbTab || 'friends';
    const def = tab === 'party' ? this.partyPanel() : tab === 'messages' ? this.messagesPanel() : tab === 'discord' ? this.discordPanel() : this.friendsPanel();
    return {
      ...def,
      tab,
      tabs: [
        { id: 'friends', icon: 'friends', label: 'Friends' },
        { id: 'party', icon: 'headset', label: 'Party' },
        { id: 'messages', icon: 'messages', label: 'Messages' },
        { id: 'discord', icon: 'discord', label: 'Discord' },
      ],
    };
  }

  /** The rail's state: the open tab lit, friends online / a call going as a dot. */
  renderRail() {
    const p = this.panel;
    if (!p || !p.rail) return;
    const tab = this.gbTab || 'friends';
    p.rail.forEach((el, i) => {
      const id = p.tabs[i].id;
      el.classList.toggle('on', id === tab);
      el.classList.toggle('dot', id === 'friends' ? onlineCount() > 0 : id === 'party' ? inCall() : id === 'messages' ? conversations().some((c) => c.unread) : false);
    });
  }

  /** Show another tab of the Game Base (from its rail). */
  switchTab(id) {
    if (!this.panelIs('party')) return;
    if ((this.gbTab || 'friends') === id) {
      this.applyFocus();
      return;
    }
    this.gbTab = id;
    sfx.move();
    const zone = this.zone;
    this.openPanel(this.panel.index, { keepIndex: 0, item: this.panel.item });
    // As Settings' tabs: the old tab's rows go at once, the new ones fade in a moment later.
    const main = this.panel.el.querySelector('.gb-main');
    if (main) main.classList.add('swap');
    // The rows start from the top again; focus stays where it was (the rail).
    this.panel.nav.set(Math.max(0, this.panel.rows.findIndex((r) => r.type !== 'section')));
    this.zone = zone === 'rail' ? 'rail' : this.zone;
    this.panel.railIndex = this.panel.tabs.findIndex((x) => x.id === id);
    this.applyFocus();
  }

  friendsSig() {
    const st = steam.state;
    if (!st) return 'none';
    return `${st.configured}|${st.status}|${st.updated ? 1 : 0}|${this.friendFilter || ''}|${friendsList().map((f) => `${f.id}:${f.state === 'offline' ? 0 : 1}`).join(',')}`;
  }

  /** Friends changed: rebuild when who is where changed, else repaint the rows. */
  refreshFriends() {
    if (this.friendsSig() !== this.panel.sig) this.rebuildPanel();
    else this.panel.nav.els.forEach((el) => this.renderRow(el));
  }

  friendsPanel() {
    const st = steam.state;
    const setup = () => {
      this.close();
      this.router.open('settings', { category: 'users', section: 'Steam Friends' });
    };
    const sig = this.friendsSig();
    if (!st || !st.configured) {
      return {
        title: 'Friends',
        sig,
        rows: [{ icon: 'steam', label: 'Set Up Steam Friends', sub: 'See which friends are online and what they play', chevron: true, run: setup }],
      };
    }
    if (!st.updated) {
      const failed = st.status === 'error';
      return {
        title: 'Friends',
        sig,
        onOpen: () => loadFriends(),
        rows: failed
          ? [
              { icon: 'refresh', label: 'Couldn’t load your friends', sub: st.error || 'Select to try again', run: () => loadFriends({ refresh: true }) },
              { icon: 'settings', label: 'Steam Friends Settings', chevron: true, run: setup },
            ]
          : [{ icon: 'steam', label: 'Loading your friends…', sub: 'One moment…' }],
      };
    }
    const q = (this.friendFilter || '').toLowerCase();
    const list = friendsList().filter((f) => !q || f.name.toLowerCase().includes(q));
    const online = list.filter((f) => f.state !== 'offline');
    const offline = list.filter((f) => f.state === 'offline');
    const row = (f) => ({
      type: 'friend',
      friend: () => friendsList().find((x) => x.id === f.id) || f,
      run: (el) => this.friendMenu(friendsList().find((x) => x.id === f.id) || f, el),
    });
    return {
      title: 'Friends',
      sig,
      onOpen: () => loadFriends(),
      rows: [
        {
          type: 'buttons',
          search: true,
          cls: 'gb-search-row',
          buttons: () => [
            { label: this.friendFilter ? t('“{q}”', { q: this.friendFilter }) : 'Search Friends', run: () => this.searchFriends() },
            { icon: 'friendsCard', label: 'Open Steam Friends', run: () => openFriend('friends') },
          ],
        },
        { type: 'section', label: t('Online: {n}', { n: online.length }) },
        ...online.map(row),
        offline.length ? { type: 'section', label: t('Offline: {n}', { n: offline.length }) } : null,
        ...offline.map(row),
      ].filter(Boolean),
    };
  }

  async searchFriends() {
    const v = await textDialog({ title: 'Search Friends', value: this.friendFilter || '', placeholder: 'Name' });
    if (v === null) return;
    this.friendFilter = v.trim();
    if (this.panelIs('party')) this.rebuildPanel();
  }

  /** What to do with a friend: all of it happens in the Steam client. */
  async friendMenu(f, anchor) {
    const items = [{ id: 'message', label: 'Send Message', icon: 'chat' }];
    if (f.game && f.lobby) items.push({ id: 'join', label: t('Join {game}', { game: f.game }), icon: 'gamepad' });
    items.push({ id: 'profile', label: 'View Profile', icon: 'user' });
    const choice = await optionsMenu({ title: f.name, anchor, items });
    if (!choice) return;
    this.close();
    await openFriend(choice.id, f.id);
  }

  /** Update the party panel in place, or rebuild it when its rows changed. */
  refreshParty() {
    const sig = this.partySig();
    if (sig !== this.panel.partySig) {
      this.rebuildPanel();
      this.panel.partySig = sig;
    } else {
      this.panel.nav.els.forEach((el) => this.renderRow(el));
    }
  }

  partySig() {
    const st = party.state;
    if (!st) return 'none';
    return `${st.status}|${st.configured}|${st.authorized}|${st.channel ? st.channel.id : ''}|${st.members.map((m) => m.id).join(',')}`;
  }

  partyPanel() {
    const st = party.state;
    const openSetup = () => {
      this.close();
      this.router.open('settings', { category: 'users', section: 1 });
    };
    if (!st || st.status === 'setup') {
      return {
        title: 'Party',
        rows: [
          { icon: 'party', label: 'Connect Discord', sub: 'Mute, deafen and leave calls from here', chevron: true, run: openSetup },
        ],
      };
    }
    if (st.status !== 'ready') {
      const waiting = st.status === 'connecting' || st.status === 'authorizing';
      return {
        title: 'Party',
        rows: [
          waiting
            ? { icon: 'party', label: statusText(st), sub: st.status === 'authorizing' ? 'Discord is showing an Authorize prompt' : 'One moment…' }
            : {
                icon: st.status === 'offline' ? 'refresh' : 'link',
                label: st.status === 'offline' ? 'Discord isn’t running' : st.authorized ? 'Reconnect to Discord' : 'Connect to Discord',
                sub: st.status === 'offline' ? 'Start Discord, then select to retry' : st.error || 'Discord will ask you to authorize the launcher',
                run: () => discordConnect(),
              },
          { icon: 'settings', label: 'Discord Settings', chevron: true, run: openSetup },
        ],
      };
    }

    const v = () => (party.state && party.state.voice) || { mute: false, deaf: false, input: 100, output: 100 };
    const rows = [];
    const call = st.channel;
    if (!call) {
      rows.push({ icon: 'discord', label: 'Join a Voice Chat', sub: 'On your Discord servers, or call someone directly', chevron: true, run: () => this.switchTab('discord') });
    }
    if (call) {
      for (const m of st.members.slice(0, 8)) {
        rows.push({
          type: 'member',
          member: () => (party.state.members || []).find((x) => x.id === m.id),
          run: async () => {
            const cur = (party.state.members || []).find((x) => x.id === m.id);
            if (!cur || cur.self) return;
            await sliderDialog({
              title: `${cur.name} — ${t('Volume')}`,
              value: cur.volume,
              min: 0,
              max: 200,
              step: 10,
              onChange: (nv) => discordCmd('userVolume', nv, cur.id),
            });
          },
        });
      }
    }
    rows.push({
      type: 'buttons',
      labels: true,
      buttons: () => {
        const list = [
          { icon: v().mute ? 'micOff' : 'mic', label: v().mute ? 'Unmute' : 'Mute', on: v().mute, run: () => discordCmd('mute', !v().mute) },
          { icon: v().deaf ? 'headphonesOff' : 'headphones', label: v().deaf ? 'Undeafen' : 'Deafen', on: v().deaf, run: () => discordCmd('deaf', !v().deaf) },
        ];
        if (party.state && party.state.channel) list.push({ icon: 'phoneOff', label: 'Leave', danger: true, run: () => this.leaveCall() });
        return list;
      },
    });
    rows.push(
      { icon: 'volume', label: 'Voice Volume', value: () => `${v().output}%`, chevron: true, run: () => this.voiceSlider('output', 'Voice Volume', 200, 10) },
      { icon: 'mic', label: 'Mic Volume', value: () => `${v().input}%`, chevron: true, run: () => this.voiceSlider('input', 'Mic Volume', 100, 5) }
    );
    return {
      title: call ? call.name : 'Party',
      subtitle: call ? call.guild || (call.dm ? 'Direct call' : '') : 'Not in a voice chat',
      rows,
      onOpen: () => {
        if (this.panel) this.panel.partySig = this.partySig();
      },
    };
  }

  /** Discord's voice / mic volume, on a slider of its own (left / right stay for the rail). */
  async voiceSlider(kind, title, max, step) {
    const cur = () => ((party.state && party.state.voice) || {})[kind === 'output' ? 'output' : 'input'] ?? 100;
    const orig = cur();
    const v = await sliderDialog({ title: t(title), value: orig, min: 0, max, step, onChange: (nv) => discordCmd(kind, nv) });
    if (v === null) discordCmd(kind, orig);
  }

  /** The Discord tab's rows when Discord isn't connected (as the Party tab's). */
  discordSetupRows() {
    const def = this.partyPanel();
    return def.rows;
  }

  /**
   * The Discord tab, as on the PS5: Direct Voice Chats, then the servers with
   * who is in voice on each; a server opens its voice channels, a channel (or
   * direct chat) joins its call. Back goes up again.
   */
  discordPanel() {
    const st = party.state;
    if (!st || st.status !== 'ready') return { title: 'Discord', rows: this.discordSetupRows() };
    const user = st.user;
    const view = this.dcView || null;
    const here = (id) => () => !!(party.state && party.state.channel && party.state.channel.id === id);
    const failed = (list) => !list && this.dcError;
    const retry = () => ({ icon: 'refresh', label: 'Couldn’t load from Discord', sub: this.dcError, run: () => this.loadDiscordView(true) });
    if (view) {
      const list = view.type === 'direct' ? this.dcDirect : (this.dcChannels || {})[view.id];
      const loading = !list;
      if (failed(list)) return { title: view.name, rows: [retry()] };
      return {
        title: view.name,
        subtitle: view.type === 'direct' ? '' : 'Voice channels',
        onOpen: () => this.loadDiscordView(),
        empty: view.type === 'direct' ? 'Direct chats show up here once you’ve had a message or a call in them.' : 'This server has no voice channels.',
        rows: loading
          ? [{ icon: 'refresh', label: 'Loading…', disabled: true }]
          : list.map((c) => ({
              type: 'dc',
              lead: view.type === 'direct' ? 'server' : 'voice',
              item: () => ((view.type === 'direct' ? this.dcDirect : (this.dcChannels || {})[view.id]) || []).find((x) => x.id === c.id) || c,
              current: here(c.id),
              run: () => this.joinVoiceChat(c, view.type === 'direct'),
            })),
      };
    }
    const guilds = this.dcGuilds;
    return {
      headClass: 'dc-head',
      headHtml: `<span class="dc-badge">${icon('discord')}</span><span>Discord</span>${user ? `<span class="dc-user"><span>${escapeHtml(user.name)}</span><span class="dc-me">${avatarFor(user)}</span></span>` : ''}`,
      onOpen: () => this.loadDiscordView(),
      rows: [
        { type: 'dc', lead: 'phone', item: () => ({ name: 'Direct Voice Chats' }), run: () => this.openDcView({ type: 'direct', name: 'Direct Voice Chats' }) },
        ...(guilds
          ? guilds.map((g) => ({
              type: 'dc',
              lead: 'server',
              item: () => (this.dcGuilds || []).find((x) => x.id === g.id) || g,
              run: () => this.openDcView({ type: 'guild', id: g.id, name: g.name }),
            }))
          : failed(guilds)
            ? [retry()]
            : [{ icon: 'refresh', label: 'Loading your servers…', disabled: true }]),
      ],
    };
  }

  openDcView(view) {
    this.dcView = view;
    this.dcError = null;
    this.openPanel(this.panel.index, { keepIndex: 0, item: this.panel.item });
    this.panel.nav.set(0);
    this.zone = this.panel.nav.els.length ? 'panel' : 'rail';
    this.applyFocus();
    this.loadDiscordView();
  }

  /** Load what the Discord tab shows (servers, a server's voice channels, direct chats), then show it. */
  async loadDiscordView(fresh = false) {
    const view = this.dcView;
    try {
      if (!view) this.dcGuilds = await discordGuilds(fresh);
      else if (view.type === 'direct') this.dcDirect = await discordDirectChats();
      else this.dcChannels = { ...(this.dcChannels || {}), [view.id]: await discordVoiceChannels(view.id) };
      this.dcError = null;
    } catch (err) {
      // Keep what was shown; with nothing yet, the tab says it couldn't load (and can retry).
      this.dcError = String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    }
    if (this.baseTab('discord') && this.dcView === view) this.rebuildPanel();
  }

  /** Join a voice channel or a direct chat's call; a call nobody is in yet rings, so it asks first. */
  async joinVoiceChat(c, direct) {
    const cur = party.state && party.state.channel;
    if (cur && cur.id === c.id) {
      this.switchTab('party');
      return;
    }
    if (direct && !(c.members || []).length) {
      const ok = await confirmDialog({ title: t('Call {name}?', { name: c.name }), message: cur ? t('You’ll leave {name}.', { name: cur.name }) : '', confirmLabel: 'Call' });
      if (!ok) return;
    } else if (cur) {
      const ok = await confirmDialog({ title: t('Join {name}?', { name: c.name }), message: t('You’ll leave {name}.', { name: cur.name }), confirmLabel: 'Join' });
      if (!ok) return;
    }
    if (await joinVoice(c.id)) {
      sfx.partyJoin();
      this.dcView = null;
      this.switchTab('party');
    }
  }

  async leaveCall() {
    const ch = party.state && party.state.channel;
    if (!ch) return;
    if (await confirmDialog({ title: t('Leave {name}?', { name: ch.name }), confirmLabel: 'Leave', danger: true })) {
      sfx.partyLeave();
      discordCmd('leave');
    }
  }

  /* ------------------------- FPS limit (V61) ------------------------ */

  /** The FPS state for one game, seeded from its remembered limit. */
  fpsFor(g) {
    if (!this.fpsState || this.fpsState.id !== g.id) {
      const game = state.games.find((x) => x.id === g.id) || g;
      this.fpsState = {
        id: g.id,
        wanted: sanitizeFpsLimit(game.fpsLimit),
        profile: null,
        profiles: [],
        installed: null,
        running: null,
        hooked: false,
        fps: null,
        fpsAgeMs: null,
        applied: null,
        osdOn: null,
        osdApplied: null,
        globalVisible: null,
        profilesWritable: null,
        unlockBusy: false,
        unlockResult: null,
        osdReason: null,
        afterburnerRunning: null,
        reason: null,
        loading: true,
      };
    }
    return this.fpsState;
  }

  /** Ask the backend what RTSS can do for this game right now. Only
   *  while the game panel is open: a one-second look at RTSS's shared
   *  memory for the current FPS, nothing at all while playing. */
  async loadFps(g) {
    const st = this.fpsFor(g);
    if (!api.fpsState) {
      st.loading = false;
      st.installed = false;
      st.reason = 'unavailable';
      return;
    }
    try {
      const r = await api.fpsState(g.id);
      if (this.fpsState !== st) return;
      Object.assign(st, r, { loading: false });
      // The remembered limit is the game's; a load never overrides a
      // change the user just made in this panel.
      if (st.pending == null) st.wanted = sanitizeFpsLimit(r.wanted);
      if (st.osdPending == null && typeof r.osdOn === 'boolean') st.osdOn = r.osdOn;
    } catch {
      st.loading = false;
      st.reason = 'unavailable';
    }
    if (this.panelIs('game')) this.panel.nav.els.forEach((el) => this.renderRow(el));
  }

  /** Change this game's limit: shown at once, remembered on the game,
   *  applied to RTSS's profile for its executable. Fine adjustment is
   *  debounced so holding a direction is one write, not thirty. */
  applyFps(g, limit, immediate) {
    const st = this.fpsFor(g);
    st.wanted = sanitizeFpsLimit(limit);
    st.pending = st.wanted;
    st.reason = null;
    const game = state.games.find((x) => x.id === g.id);
    if (game) game.fpsLimit = st.wanted;
    if (this.panelIs('game')) this.panel.nav.els.forEach((el) => this.renderRow(el));
    clearTimeout(this.fpsApplyTimer);
    const send = async () => {
      const wanted = st.pending;
      st.pending = null;
      if (!api.fpsSet) {
        st.reason = 'unavailable';
        return;
      }
      try {
        const r = await api.fpsSet(g.id, wanted);
        if (this.fpsState !== st) return;
        st.applied = r.applied ?? st.applied;
        st.reason = r.ok ? null : r.reason || 'save-failed';
        if (r.ok) {
          st.installed = true;
          st.running = true;
        }
      } catch {
        st.reason = 'unavailable';
      }
      this.refreshGamePanel(g);
    };
    if (immediate) send();
    else this.fpsApplyTimer = setTimeout(send, 350);
  }

  /** Re-render the game panel, rebuilding it when the unlock row has
   *  to appear or go: rows are built once, so a save that just failed
   *  would otherwise name a button that is not on screen. */
  refreshGamePanel(g) {
    if (!this.panelIs('game')) return;
    const st = this.fpsFor(g);
    const want = st.osdReason === 'save-failed' || st.reason === 'save-failed' || !!st.unlockResult;
    const has = this.panel.nav.els.some((el) => el.classList.contains('qp-rtss-unlock'));
    if (want !== has) this.rebuildPanel();
    else this.panel.nav.els.forEach((el) => this.renderRow(el));
  }

  /** Turn the MSI information on or off on this game's screen:
   *  shown at once, remembered on the game, applied to its RTSS
   *  profile (EnableOSD) without leaving the game. */
  async toggleOsd(g) {
    const st = this.fpsFor(g);
    const on = !(st.osdOn ?? true);
    st.osdOn = on;
    st.osdPending = on;
    st.osdReason = null;
    const game = state.games.find((x) => x.id === g.id);
    if (game) game.msiOsd = on;
    if (this.panelIs('game')) this.panel.nav.els.forEach((el) => this.renderRow(el));
    if (!api.osdSet) {
      st.osdReason = 'unavailable';
      st.osdPending = null;
      return;
    }
    try {
      const r = await api.osdSet(g.id, on);
      if (this.fpsState !== st) return;
      st.osdPending = null;
      st.osdReason = r.ok ? null : r.reason || 'save-failed';
      if ('osdApplied' in r) st.osdApplied = r.osdApplied;
      if ('globalVisible' in r) st.globalVisible = r.globalVisible;
      if ('hooked' in r) st.hooked = r.hooked;
      if ('profile' in r) st.profile = r.profile;
      if ('profiles' in r) st.profiles = r.profiles;
      if ('profilesWritable' in r) st.profilesWritable = r.profilesWritable;
      if (typeof r.afterburnerRunning === 'boolean') st.afterburnerRunning = r.afterburnerRunning;
      if (r.ok) {
        st.installed = true;
        st.running = true;
      }
    } catch {
      st.osdPending = null;
      st.osdReason = 'unavailable';
    }
    this.refreshGamePanel(g);
  }

  /** Unlock RTSS's Profiles folder once, from the panel, when a
   *  save failed there: he confirms with the controller, Windows
   *  may ask for administrator permission (confirmable with the
   *  controller), and the result is verified by really writing in
   *  the folder. The same button lives in Settings › Games ›
   *  Performance, with the way back. */
  async unlockRtssProfiles(g) {
    const st = this.fpsFor(g);
    if (st.unlockBusy || !api.rtssProfiles) return;
    const ok = await confirmDialog({
      title: t('Unlock the RTSS Profiles Folder?'),
      message: t('Windows keeps the RTSS profile folder locked, so the MSI information and the FPS limit cannot save. This gives your Windows user permission to write in that one folder, once. If Windows asks for administrator permission, confirm Yes with the controller. It can be undone in Settings › Games › Performance.'),
      confirmLabel: 'Unlock',
    });
    if (!ok) return;
    st.unlockBusy = true;
    st.unlockResult = null;
    if (this.panelIs('game')) this.panel.nav.els.forEach((el) => this.renderRow(el));
    try {
      const r = await api.rtssProfiles('unlock');
      st.unlockResult = r && r.ok ? 'ok' : (r && r.reason) || 'failed';
      if (r && r.ok) {
        st.profilesWritable = true;
        // Saving works now: re-apply this game's choice at once.
        if (st.osdReason === 'save-failed') st.osdReason = null;
        if (st.reason === 'save-failed') st.reason = null;
        await this.loadFps(g);
      }
    } catch {
      st.unlockResult = 'failed';
    }
    st.unlockBusy = false;
    this.refreshGamePanel(g);
  }

  /** The honest line under MSI Information: every door — choice,
   *  this game's RTSS profile, RTSS's global visibility flag (the
   *  one the Afterburner hotkey flips), hooked or not — naming the
   *  closed one. Never "on" over an empty screen, never an
   *  invented temperature or FPS. */
  osdStatusText(g) {
    const st = this.fpsFor(g);
    if (st.loading) return 'Checking RivaTuner Statistics Server…';
    if (st.osdReason === 'not-installed' || st.installed === false) {
      return 'RivaTuner Statistics Server was not found. It comes with MSI Afterburner; install it and the information works here.';
    }
    if (st.osdReason === 'not-running' || st.running === false) {
      return 'RivaTuner Statistics Server is not running. Open MSI Afterburner or RTSS and the information applies.';
    }
    if (st.osdReason === 'save-failed') {
      return 'The choice was remembered for this game, but RTSS would not save it: Windows keeps its profile folder locked. Use Unlock the RTSS Profiles Folder below, once.';
    }
    if (st.osdReason === 'global-failed') {
      return 'On for this game, but the general RTSS switch — the one the Afterburner hotkey flips — would not turn on. Turn it off and on here again; if it stays, open RTSS and turn Show On-Screen Display on.';
    }
    if (st.osdReason === 'no-exe') return 'The game program could not be identified, so there is no RTSS profile for the information.';
    if (st.osdReason === 'unavailable') return 'The MSI information is not available in this build.';
    if (!st.osdOn && st.osdApplied === true) {
      return 'Off here, but this game profile in RTSS is still on, so the information may still show. Turn it on and off here to apply.';
    }
    if (!st.osdOn) return 'Off on this game screen. The FPS limit keeps working either way.';
    if (st.osdApplied === false) {
      return 'On here, but this game profile in RTSS is still off, so nothing shows. Turn it off and on here to apply.';
    }
    if (st.globalVisible === false) {
      return 'On for this game, but the general RTSS switch — the one the Afterburner hotkey flips — is off, so nothing shows. Turn it off and on here to open both.';
    }
    if (st.afterburnerRunning === false) {
      return 'MSI Afterburner is closed, no temperatures.';
    }
    if (!st.hooked) {
      return 'On in both switches, but RTSS has not hooked into this game yet, so nothing shows. Open the game with RTSS and MSI Afterburner already open; if it stays, application detection for this game may be off in RTSS.';
    }
    return 'FPS, temperatures and usage, on this game screen.';
  }

  /** The honest line under Current FPS: what RTSS is doing, or why
   *  the limit cannot bite right now. Never an invented number,
   *  and no generic anti-cheat guess for a game that has none. */
  fpsStatusText(g) {
    const st = this.fpsFor(g);
    if (st.loading) return 'Checking RivaTuner Statistics Server…';
    if (st.reason === 'not-installed' || st.installed === false) {
      return 'RivaTuner Statistics Server was not found. It comes with MSI Afterburner; install it and the limit works here.';
    }
    if (st.reason === 'not-running' || st.running === false) {
      return 'RivaTuner Statistics Server is not running. Open MSI Afterburner or RTSS and the limit applies.';
    }
    if (st.reason === 'save-failed') {
      return 'The limit was remembered for this game, but RTSS would not save it: Windows keeps its profile folder locked. Use Unlock the RTSS Profiles Folder below, once.';
    }
    if (st.reason === 'no-exe') return 'The game program could not be identified, so there is no RTSS profile to limit.';
    if (st.reason === 'unavailable') return 'The FPS limit is not available in this build.';
    if (st.pending == null && (st.applied ?? 0) !== st.wanted) {
      return 'The limit is remembered here, but this game profile in RTSS does not hold it yet. Change the limit here to apply it.';
    }
    if (st.fps != null && st.fpsAgeMs > 3000) return 'Last measured before the game paused behind this menu.';
    if (st.fps != null) return 'Measured by RivaTuner Statistics Server.';
    if (st.hooked) return 'RTSS is hooked into this game, with no new measurement while this menu is open.';
    return 'RTSS has not hooked into this game yet, so there is no measurement. The limit is still saved on its profile.';
  }

  /** The FPS limit rows for the running game's panel. */
  fpsRows(g) {
    const fpsOn = state.settings.fpsLimiter !== false;
    const osdOn = state.settings.msiOsd !== false;
    if (!fpsOn && !osdOn) return [];
    const st = this.fpsFor(g);
    // No loading here: building these rows also happens for the
    // Panel style preview as focus passes. gamePanel's onOpen loads
    // and starts the refresh, only once the panel is entered.
    return [
      { type: 'section', label: fpsOn ? 'FPS Limit' : 'MSI Information' },
      ...(fpsOn
        ? [
            {
              type: 'buttons',
              fpsPresets: true,
              defaultButton: Math.max(0, FPS_PRESETS.indexOf(st.wanted)),
              buttons: () =>
                FPS_PRESETS.map((v) => ({
                  label: v ? String(v) : 'Off',
                  on: this.fpsFor(g).wanted === v,
                  run: () => this.applyFps(g, v, true),
                })),
            },
            {
              type: 'range',
              fps: true,
              icon: 'sliders',
              label: 'Fine Adjustment',
              max: 240,
              step: 1,
              value: () => this.fpsFor(g).wanted,
              valueText: () => fpsLimitLabel(this.fpsFor(g).wanted),
              set: (v) => this.applyFps(g, v, false),
            },
            {
              icon: 'info',
              cls: 'qp-fps-status',
              label: 'Current FPS',
              value: () => {
                const f = this.fpsFor(g).fps;
                return f != null ? `${f} FPS` : '—';
              },
              sub: () => this.fpsStatusText(g),
              run: () => this.loadFps(g),
            },
          ]
        : []),
      ...(osdOn
        ? [
            {
              type: 'toggle',
              icon: 'info',
              cls: 'qp-msi-osd',
              label: 'MSI Information',
              value: () => this.fpsFor(g).osdOn ?? true,
              sub: () => this.osdStatusText(g),
              toggle: () => this.toggleOsd(g),
            },
          ]
        : []),
      // The one-time folder unlock, right where the save failed.
      ...((st.osdReason === 'save-failed' || st.reason === 'save-failed' || st.unlockResult)
        ? [
            {
              icon: 'check',
              cls: 'qp-rtss-unlock',
              label: 'Unlock the RTSS Profiles Folder',
              sub: () => {
                const s = this.fpsFor(g);
                if (s.unlockBusy) return 'Unlocking… If Windows asks for administrator permission, confirm Yes with the controller.';
                if (s.unlockResult === 'ok') return 'Done: the folder is unlocked and saving works. Turn the information off and on here to apply.';
                if (s.unlockResult) return 'It did not unlock. Nothing was changed; try again and confirm the Windows permission with the controller.';
                return 'Once only, with your confirmation. Fixes saving the MSI information and the FPS limit.';
              },
              run: () => this.unlockRtssProfiles(g),
            },
          ]
        : []),
    ];
  }

  gamePanel(g) {
    const game = () => state.games.find((x) => x.id === g.id) || g;
    const pad = state.settings.controllerPassthrough
      ? [
          // Real, or the virtual one and its kind (chosen beside it).
          {
            icon: 'gamepad',
            label: 'Controller',
            value: () => (game().controllerMode === 'real' ? controllerModeLabel(game()) : padEmulationLabel(game())),
            chevron: true,
            run: (el) => pickControllerMode(game(), el),
          },
        ]
      : [];
    return {
      title: g.name,
      subtitle: sessionText(g),
      onOpen: () => {
        if (!this.fpsTimer) {
          this.loadFps(g);
          this.fpsTimer = setInterval(() => {
            if (this.panelIs('game')) this.loadFps(g);
          }, 1000);
        }
      },
      rows: [
        {
          icon: 'play',
          label: 'Back to Game',
          run: () => this.backToGame(game()),
        },
        ...this.fpsRows(g),
        {
          icon: 'info',
          label: 'Game Details',
          chevron: true,
          run: () => {
            this.close();
            this.router.open('hub', { id: g.id });
          },
        },
        ...pad,
        { icon: 'close', label: 'Close Game', danger: true, run: () => this.closeGame(g) },
      ],
    };
  }

  /** Back to the running game: over the game, closing the menu is the
   *  whole job (focus returns and the launcher freezes again at once);
   *  from Home with the game behind it, close first, then bring the
   *  game's window forward — the same road Continue takes. */
  backToGame(g) {
    if (!g || isAppEntry(g)) return;
    this.close();
    if (!this.overlay) continueGame(g);
  }

  async closeGame(g) {
    if (!g || isAppEntry(g)) return;
    const ok = await confirmDialog({ title: t('Close {name}?', { name: g.name }), message: 'You’ll lose any unsaved progress.', confirmLabel: 'Close Game', danger: true });
    if (!ok) return;
    if (this.overlay) {
      // Close first, then bring Home forward: navigating first could freeze
      // this window before the close request lands. The answer can come
      // late, so only this menu closes, never the next one.
      const ctl = this.ctl;
      try {
        await api.closeGame(g.id);
      } catch {}
      this.router.home();
      if (this.ctl === ctl) this.close();
      return;
    }
    this.close();
    try {
      await api.closeGame(g.id);
    } catch {}
    this.router.home();
  }

  /** Close one running app from the tray, after asking. The backend's
   *  game:close already routes Apps-tab entries to a plain app close
   *  (never the game machinery); the tray list rebuilds from the
   *  running-apps event, and closes itself when the last app goes. */
  async closeApp(a) {
    if (!a) return;
    const ok = await confirmDialog({
      title: t('Close {name}?', { name: a.name }),
      message: t('{name} will close. Anything it was doing in the background stops.', { name: a.name }),
      confirmLabel: 'Close App',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.closeGame(a.id);
      pushNotification({ title: t('{name} closed', { name: a.name }), icon: 'close', kind: 'system' });
    } catch {
      sfx.error();
      pushNotification({ error: true, title: t('Couldn’t close {name}', { name: a.name }), icon: 'info', kind: 'system' });
    }
  }

  bluetoothPanel() {
    const bt = sys.bt;
    if (!bt) {
      return { title: 'Bluetooth', rows: [{ icon: 'bluetooth', label: 'Bluetooth', value: 'Checking…' }], onOpen: () => loadBluetooth() };
    }
    if (!bt.available) {
      return { title: 'Bluetooth', rows: [{ icon: 'bluetooth', label: 'Bluetooth', sub: bt.error || 'No Bluetooth adapter found', value: 'Unavailable' }] };
    }
    // In the PS5's design language (its Settings › Accessories › Bluetooth
    // Accessories): the switch, the paired accessories with their state as
    // the second line, what pressing one does under the focused one.
    const rows = [{ type: 'toggle', icon: 'bluetooth', label: 'Bluetooth', value: () => !!(sys.bt && sys.bt.on), toggle: () => setBluetooth(!(sys.bt && sys.bt.on)) }];
    if (bt.on && bt.devices.length) {
      rows.push({ type: 'section', label: 'Bluetooth Accessories' });
      for (const d of bt.devices.slice(0, 6)) {
        const cur = () => (sys.bt && sys.bt.devices.find((x) => x.id === d.id)) || d;
        const ic = deviceIcon(d);
        rows.push({
          icon: ic === 'gamepad' ? 'controller' : ic,
          label: d.name,
          sub: () => deviceStatus(cur()),
          desc: () => {
            const c = cur();
            if (c.busy) return '';
            if (!c.audio) return c.connected ? '' : 'Turn the accessory on to connect it.';
            return c.connected ? 'Select to disconnect.' : 'Select to connect.';
          },
          run: () => (d.audio && !cur().busy ? connectDevice(d, !cur().connected) : null),
        });
      }
    }
    rows.push({
      icon: 'plus',
      label: 'Add a Device',
      chevron: true,
      run: () => {
        this.close();
        this.router.open('settings', { category: 'accessories', section: 'Add a Device' });
      },
    });
    return { title: 'Bluetooth', rows, onOpen: () => loadBluetooth() };
  }

  /**
   * Wi-Fi, in the Bluetooth panel's mould: the connected network first,
   * then every network the search really found in range, with signal
   * and security — never saved profiles that are off or out of reach. The search runs in onOpen — entering the panel,
   * never on menu open or preview — and again only when asked.
   * Network names are the user's own: the wifi| prefix keeps t() from
   * translating a network that happens to be called "Home".
   */
  wifiPanel() {
    const w = sys.wifi;
    const r = w.result;
    const rows = [];
    const busy = !!w.busy;
    if (!r) {
      rows.push({ icon: 'wifi', label: 'Wi-Fi', sub: 'Searching for networks…', value: 'Checking…' });
    } else {
      if (w.scanning) rows.push({ type: 'section', label: 'Searching for networks…' });
      if (r.connected) {
        rows.push({
          icon: 'wifi',
          label: wifiNameLabel(r.connected),
          sub:
            w.busy && w.busy.kind === 'disconnect'
              ? 'Disconnecting…'
              : t('Connected · {signal} · {security}', {
                  signal: wifiSignalLabel(r.connected.signal, r.connected.signalBars),
                  security: wifiSecurityLabel(r.connected.security),
                }),
          desc: 'Select to disconnect. Windows may reconnect to it by itself.',
          disabled: busy || w.scanning,
          run: () => wifiAskDisconnect(),
        });
      }
      const nets = (r.networks || []).filter((n) => !n.connected);
      if (nets.length) {
        rows.push({ type: 'section', label: 'Networks' });
        for (const net of nets) {
          rows.push({
            icon: 'wifi',
            label: wifiNameLabel(net),
            sub: wifiNetworkSub(net),
            desc:
              (net.security === 'enterprise' || net.security === 'wep') && !net.saved
                ? 'Needs a Windows profile already set up. Select to see how.'
                : net.saved
                  ? 'Select to connect.'
                  : net.security === 'open'
                    ? 'Open network, no password. Select to connect.'
                    : 'Select to connect. You will type its password with the controller.',
            disabled: busy || w.scanning,
            run: () => wifiChooseNetwork(net),
          });
        }
      }
      for (const note of wifiNotes()) rows.push({ type: 'section', label: note });
      if (r.reason === 'location-denied') {
        rows.push({
          icon: 'external',
          label: 'Open Windows Location Settings',
          sub: 'Turn Location on and allow desktop apps, then come back and search again.',
          disabled: busy || w.scanning,
          run: () => openWindowsLocation(),
        });
      }
    }
    rows.push({
      icon: 'refresh',
      label: 'Search Again',
      disabled: busy || w.scanning,
      run: () => wifiSearchAgain(),
    });
    return { title: 'Wi-Fi', rows, onOpen: () => loadWifi() };
  }

  /** The DualSense battery on the Accessories icon, as in the PS5's control center. */
  updateBattery() {
    const el = this.el && this.el.querySelector('.qm-accessories .qm-batt');
    if (!el) return;
    const p = showControllerBattery() ? mainBattery() : null;
    el.parentElement.classList.toggle('has-batt', !!p);
    if (!p) return;
    el.style.setProperty('--lvl', `${Math.max(6, p.battery)}%`);
    el.classList.toggle('low', p.battery <= 15 && p.power === 'discharging');
    el.classList.toggle('charging', p.power === 'charging');
  }

  /** One controller's actions: turn it off, restart it, turn it on again.
   *  Bluetooth only -- a USB pad is powered by the cable. Turning off the
   *  pad in use leaves the room with no controller, so it asks first and
   *  says how it comes back (its own PS button; the PC cannot wake a pad
   *  that powered itself off). */
  async controllerMenu(dev, anchor) {
    const cur = () => (sys.bt && sys.bt.devices.find((x) => x.id === dev.id)) || dev;
    const settings = () => {
      this.close();
      this.router.open('settings', { category: 'accessories' });
    };
    const ask = (title, message, confirmLabel) => confirmDialog({ title, message, confirmLabel, danger: true });
    const items = [];
    if (cur().connected) {
      items.push(
        {
          label: 'Turn Off Controller', icon: 'power', danger: true,
          run: async () => {
            if (await ask(t('Turn off {name}?', { name: dev.name }), 'It disconnects and powers off. You will have no controller until you press its PS button to connect it again.', 'Turn Off')) {
              this.close();
              turnOffController(cur());
            }
          },
        },
        {
          label: 'Restart Controller', icon: 'refresh',
          run: async () => {
            if (await ask(t('Restart {name}?', { name: dev.name }), 'It disconnects and the PC tries to reconnect it. If it powers off instead, press its PS button to connect it again.', 'Restart')) {
              this.close();
              restartController(cur());
            }
          },
        }
      );
    } else {
      items.push({
        label: 'Turn On / Connect', icon: 'link',
        run: () => turnOnController(cur()),
      });
    }
    items.push({ label: 'Controller Settings', icon: 'settings', run: settings });
    return optionsMenu({ title: dev.name, anchor, items });
  }

  accessoriesPanel() {
    // Controllers, as the PS5's Accessories card: every paired Bluetooth
    // controller (connected or not) with its state, pressing one opens
    // Turn Off / Restart / Turn On; USB pads list as connected by cable.
    // Battery only when the pad itself reports it -- through DS4Windows'
    // Xbox emulation it reports none, and the row says so.
    const ds = state.dualsense || [];
    const settings = () => {
      this.close();
      this.router.open('settings', { category: 'accessories' });
    };
    const btPads = ((sys.bt && sys.bt.devices) || []).filter((d) => d.kind === 'gamepad');
    const norm = (a) => String(a || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
    const rows = btPads.map((d) => {
      const cur = () => (sys.bt && sys.bt.devices.find((x) => x.id === d.id)) || d;
      const pad = ds.find((p) => p.mac && norm(p.mac) === norm(d.address));
      return {
        icon: 'controller',
        label: d.name,
        sub: () => {
          const c = cur();
          if (c.busy) return c.busy;
          if (!c.connected) return 'Not connected · Bluetooth';
          return pad && pad.power === 'notReported'
            ? 'Connected · Bluetooth · battery not reported with Xbox emulation'
            : 'Connected · Bluetooth';
        },
        desc: () => (cur().connected ? 'Select to turn it off or restart it.' : 'Select to connect it. If it is powered off, press its PS button.'),
        rightHtml: () => (pad ? batteryHtml(pad) : ''),
        run: (el) => this.controllerMenu(cur(), el),
      };
    });
    // Pads Windows sees but Bluetooth does not list: USB (or a virtual pad).
    const btNames = new Set(btPads.map((d) => norm(d.address)));
    for (const p of ds) {
      if (p.mac && btNames.has(norm(p.mac))) continue;
      if (p.connection !== 'usb' && btPads.length) continue;
      rows.push({
        icon: p.connection === 'usb' ? 'controllerUsb' : 'controller',
        label: modelName(p),
        sub: p.connection === 'usb' ? 'Connected · USB' : p.power === 'notReported' ? 'Connected · battery not reported with Xbox emulation' : 'Connected',
        rightHtml: () => batteryHtml(p),
        run: settings,
      });
    }
    if (!rows.length) {
      const xbox = ds.some((p) => p.model === 'xbox');
      const pads = connectedPads().filter((p) => !(ds.length && /product: 0?(ce6|df2|5c4|9cc)/i.test(p.id)) && !(xbox && /xinput|xbox/i.test(p.id)));
      rows.push(
        ...pads.map((p) => ({
          icon: 'controller',
          label: p.id.replace(/\s*\(.*\)\s*$/, '') || 'Controller',
          sub: 'Connected',
          run: settings,
        }))
      );
    }
    // Controller passthrough: what games see the DualSense as. In a game that
    // has its own choice (Options › Emulated Controller) that one shows, and
    // changing it here changes it for that game.
    if (state.settings.controllerPassthrough) {
      const st = state.passthrough || {};
      const game = () => {
        const g = currentGame();
        return g && g.controllerMode !== 'real' ? g : null;
      };
      rows.push({ type: 'section', label: 'Controller Passthrough' }, {
        icon: 'controller',
        label: 'Emulate DualSense As',
        sub: () => {
          const g = game();
          if (st.realGame) return t('Off while {name} uses the real controller', { name: st.realGame });
          if (g) return g.padEmulation && g.padEmulation !== 'default' ? t('For {name}', { name: g.name }) : t('{name} uses the default', { name: g.name });
          return '';
        },
        desc: 'What games see your controller as.',
        value: () => {
          const g = game();
          return g ? padEmulationLabel(g) : emulationName(state.settings.passthroughEmulation);
        },
        run: async (el) => {
          const g = game();
          if (g) return pickPadEmulation(g, el);
          const cur = state.settings.passthroughEmulation || 'dualsense';
          const choice = await optionsMenu({
            title: 'Emulate DualSense As',
            anchor: el,
            index: Math.max(0, EMULATION.findIndex((m) => m.value === cur)),
            items: EMULATION.map((m) => ({ ...m, checked: m.value === cur })),
          });
          if (choice && choice.value !== cur) await setSetting('passthroughEmulation', choice.value);
        },
      });
    }
    return {
      title: 'Controllers',
      empty: 'No controllers connected. Press a button on your controller.',
      rows,
      onOpen: () => loadBluetooth(),
    };
  }

  displayPanel() {
    const s = () => state.settings;
    const rows = [];
    if (sys.displays === null) {
      rows.push({ icon: 'sun', label: 'Brightness', value: 'Checking…' });
    } else if (sys.displays.length) {
      const many = sys.displays.length > 1;
      sys.displays.forEach((d, i) =>
        rows.push({
          type: 'range',
          icon: 'sun',
          label: many ? `Brightness · ${d.name || `Display ${i + 1}`}` : 'Brightness',
          value: () => (sys.displays[i] ? sys.displays[i].percent : 0),
          set: (v) => setBrightness(i, v),
        })
      );
    } else {
      rows.push({ icon: 'sun', label: 'Brightness', sub: 'Turn on DDC/CI in your monitor menu', value: 'Not supported' });
    }
    const hdr = hdrDisplays();
    for (const d of hdr) {
      rows.push({
        type: 'toggle',
        icon: 'display',
        label: hdr.length > 1 ? `HDR · ${d.name || `Display ${d.index + 1}`}` : 'HDR',
        value: () => !!(sys.hdr[d.index] && sys.hdr[d.index].on),
        toggle: () => setHdr(d.index, !(sys.hdr[d.index] && sys.hdr[d.index].on)),
      });
    }
    if (sys.nightLight !== null) {
      rows.push({ type: 'toggle', icon: 'nightLight', label: 'Night Light', value: () => !!sys.nightLight, toggle: () => setNightLight(!sys.nightLight) });
    }
    // The launcher's own rows after a gap (a section title would make the
    // card taller than it can be: it would scroll).
    rows.push(
      { type: 'toggle', icon: 'maximize', label: 'Full Screen', cls: 'qp-gap', value: () => state.window.fullscreen, toggle: async () => setSetting('fullscreen', !state.window.fullscreen) },
      // (The PS5's own wording, from Settings › Accessibility › Display and Visual Effects.)
      { type: 'toggle', icon: 'sparkle', label: 'Reduce Motion', value: () => s().reduceMotion, toggle: () => setSetting('reduceMotion', !s().reduceMotion) },
      {
        icon: 'display',
        label: 'Interface Size',
        value: () => `${s().uiScale || 100}%`,
        run: async () => {
          const steps = [80, 90, 100, 110, 125];
          const i = steps.indexOf(s().uiScale || 100);
          await setSetting('uiScale', steps[(i + 1) % steps.length]);
        },
      }
    );
    return {
      title: 'Screen',
      // It stays still: no descriptions opening under the rows (the card
      // would grow and scroll as the focus moves).
      panelClass: 'static',
      rows,
      onOpen: () => {
        if (sys.displays === null) loadBrightness();
        loadNightLight();
        loadHdr();
      },
    };
  }

  messagesPanel() {
    const st = party.state;
    const openSetup = () => {
      this.close();
      this.router.open('settings', { category: 'users', section: 'Discord' });
    };
    if (!st || st.status !== 'ready') {
      return {
        title: 'Messages',
        rows: [{ icon: 'party', label: st && st.configured ? statusText(st) : 'Connect Discord', sub: 'See your Discord messages here', chevron: true, run: () => (st && st.configured ? discordConnect() : openSetup()) }],
      };
    }
    if (!st.messages) {
      return {
        title: 'Messages',
        rows: [{ icon: 'chat', label: 'Allow Messages', sub: 'Discord asks you to authorize the launcher once more', chevron: true, run: () => discordConnect() }],
      };
    }
    const list = conversations();
    return {
      title: 'Messages',
      empty: 'New Discord messages show up here.',
      rows: list.map((c) => ({
        icon: 'chat',
        label: c.name,
        sub: () => {
          const cur = conversations().find((x) => x.channelId === c.channelId) || c;
          return `${cur.last ? `${cur.last} · ` : ''}${timeAgo(cur.time)}`;
        },
        value: () => {
          const cur = conversations().find((x) => x.channelId === c.channelId) || c;
          return cur.unread ? String(cur.unread) : '';
        },
        chevron: true,
        run: () => openChat(c),
      })),
    };
  }

  notificationsPanel() {
    const list = state.notifications.slice(0, 8);
    // Steam updates under way come first, with their progress (opens Downloads).
    const dls = activeDownloads();
    const dlRows = dls.length
      ? [
          { type: 'section', label: () => t('Downloads in progress: {n}', { n: activeDownloads().length }) },
          ...dls.slice(0, 4).map((d) => ({
            type: 'download',
            download: () => activeDownloads().find((x) => x.appid === d.appid),
            run: () => {
              this.close();
              this.router.open('downloads', { appid: d.appid });
            },
          })),
          list.length ? { type: 'section', label: 'Notifications' } : null,
        ].filter(Boolean)
      : [];
    return {
      title: dls.length ? 'Downloads and Notifications' : 'Notifications',
      empty: 'You have no notifications.',
      dlIds: dls.map((d) => d.appid).join(','),
      onOpen: () => {
        state.notifications.forEach((n) => (n.read = true));
        this.updateBadge();
      },
      rows: list.length || dlRows.length
        ? [
            ...dlRows,
            ...list.map((n) => ({ icon: n.icon || 'bell', label: n.title, sub: `${n.body ? `${t(n.body, n.bodyVars)} · ` : ''}${timeAgo(n.time)}`, run: () => {} })),
            list.length ? {
              icon: 'trash',
              label: 'Clear All',
              run: () => {
                state.notifications = [];
                this.updateBadge();
                this.closePanel();
              },
            } : null,
          ].filter(Boolean)
        : [],
    };
  }

  powerPanel() {
    return { title: 'Power', rows: powerOptions({ close: () => this.close() }) };
  }

  /**
   * The running-apps tray, above its chevron like the Windows one: every app
   * running in the background, oldest first. Picking one closes the menu and
   * brings the app forward (openApp); the row under it (or Options on it)
   * closes that app, after asking. Nothing here closes an app on its own:
   * only Edley's explicit choice does.
   */
  appTrayPanel() {
    const apps = runningAppEntries(state.games, state.runningApps, state.runningAppsSince);
    return {
      title: 'Running Apps',
      panelClass: 'apptray',
      rows: apps.flatMap((a) => [
        {
          type: 'app',
          app: a,
          run: () => {
            this.close();
            openApp(a);
          },
        },
        {
          icon: 'close',
          label: t('Close {name}', { name: a.name }),
          danger: true,
          run: () => this.closeApp(a),
        },
      ]),
    };
  }

  /** Close Steam, Epic, Ubisoft Connect and the EA App (stores.rs). */
  async closeStores() {
    const ok = await confirmDialog({
      title: 'Close Stores?',
      message: 'Steam, Epic Games, Ubisoft Connect and the EA App will close, freeing memory and processor for games. Downloads in them will stop, and a game that needs its store may close too.',
      confirmLabel: 'Close Stores',
    });
    if (!ok) return;
    this.close();
    try {
      const r = await api.closeStores();
      if (!r || r.ok === false) throw new Error('close failed');
      // Name only the stores that were really open (the backend checked
      // before closing); an older backend without wasOpen keeps the old text.
      if (Array.isArray(r.wasOpen) && !openStoreLabels(r.wasOpen).length) {
        pushNotification({
          title: 'No stores were open',
          body: 'Steam, Epic Games, Ubisoft Connect and the EA App were already closed.',
          icon: 'bag',
          kind: 'system',
        });
      } else if (Array.isArray(r.wasOpen)) {
        const labels = openStoreLabels(r.wasOpen);
        pushNotification({
          title: 'Stores closed',
          body:
            labels.length === 1
              ? t('{store} was asked to close.', { store: labels[0] })
              : t('{stores} were asked to close.', { stores: storeListText(r.wasOpen, language()) }),
          icon: 'bag',
          kind: 'system',
        });
      } else {
        pushNotification({ title: 'Stores closed', body: 'Steam, Epic, Ubisoft and EA were asked to close.', icon: 'bag', kind: 'system' });
      }
    } catch {
      sfx.error();
      pushNotification({ error: true, title: 'Couldn’t close the stores', icon: 'info', kind: 'system', template: 'A' });
    }
  }

  /* ---------------------------------------------------------------- */

  handle(action, meta) {
    // Held Enter/Esc/Options repeats from the keyboard must not walk
    // through panels, close the menu and keep going; the pad roads
    // already never repeat these.
    if (meta && meta.repeat && (action === 'confirm' || action === 'back' || action === 'options')) return true;
    if (this.customizing) {
      const frequent = this.style !== 'classic' && this.zone === 'frequent';
      const nav = frequent ? this.frequentNav : this.barNav;
      if (action === 'left' || action === 'right') {
        if (nav && nav.move(action === 'left' ? -1 : 1)) {
          sfx.move();
          this.applyFocus();
        } else {
          sfx.bump();
          if (nav) bump(nav.current, action);
        }
      } else if ((action === 'up' || action === 'down') && this.style !== 'classic') {
        // Two zones in a panel style: the frequent row and the bar below.
        if (action === 'down' && frequent) this.focus('bar', this.barNav.index);
        else if (action === 'up' && !frequent) this.focus('frequent', this.frequentNav.index);
        else sfx.bump();
      } else if (action === 'l1' || action === 'r1') {
        // Only the lower bar moves; the frequent row's order is fixed.
        if (frequent) {
          sfx.bump();
          bump(this.frequentNav.current, action === 'l1' ? 'left' : 'right');
        } else this.moveCustom(action === 'l1' ? -1 : 1);
      } else if (action === 'confirm') {
        const it = frequent ? this.frequentItems()[this.frequentNav.index] : this.barList()[this.barNav.index];
        this.toggleCustomItem(it, nav && nav.current);
      } else if (action === 'back' || action === 'options') this.exitCustomize();
      else sfx.bump();
      return true;
    }
    if (this.adjusting) {
      if (!this.panel || !this.adjusting.isConnected || this.zone !== 'panel') this.endAdjust(true);
      else if (action === 'confirm' || action === 'back') {
        this.endAdjust();
        return true;
      } else if (action === 'up' || action === 'down' || action === 'options') this.endAdjust(true);
    }
    if (action === 'options') {
      const row = this.zone === 'panel' && this.panel && this.panel.nav.current && this.panel.nav.current._row;
      if (this.panelIs('apptray') && row && row.type === 'app') this.closeApp(row.app);
      else if (this.panel && this.panel.player && this.zone === 'panel') this.openMusicOptions();
      else this.enterCustomize();
      return true;
    }
    if (action === 'back') {
      if (this.panel && this.baseTab('discord') && this.dcView) {
        this.dcView = null;
        sfx.back();
        this.openPanel(this.panel.index, { keepIndex: 0, item: this.panel.item });
        this.applyFocus();
        this.loadDiscordView();
      } else if (this.panel && this.panel.preview && this.zone === 'frequent') {
        // The preview is ambient, not a layer to peel: Back closes the menu.
        this.close();
      } else if (
        this.panel &&
        this.style === 'panel' &&
        this.panel.returnZone === 'frequent' &&
        (this.zone === 'panel' || this.zone === 'rail')
      ) {
        // Back out of the panel to the frequent row, preview still up.
        this.panel.preview = true;
        this.panel.el.classList.add('preview');
        this.zone = 'frequent';
        if (this.frequentNav) this.frequentNav.set(Math.max(0, Math.min(this.panel.returnIndex, this.frequentNav.els.length - 1)));
        sfx.back();
        this.applyFocus();
        this.updateHints();
      } else if (this.panel) this.closePanel();
      else this.close();
      return true;
    }
    if (this.zone === 'cards') {
      if (action === 'left' || action === 'right') {
        this.cardMouse = false;
        if (this.cardNav.move(action === 'left' ? -1 : 1)) sfx.move();
        else sfx.bump();
        this.layoutCards();
      }
      else if (action === 'down') {
        if (this.style === 'panel') {
          this.focus('frequent', this.frequentNav.index);
          this.previewFrequent(this.frequentNav.index);
        } else this.focus('bar', this.barNav.index);
      }
      else if (action === 'confirm') this.activateCard(this.cardNav.index);
      else if (action === 'up') sfx.bump();
      return true;
    }
    if (this.zone === 'info') {
      if (action === 'confirm') this.activateInfo(this.infoNav.index);
      else if (['left', 'right', 'up', 'down'].includes(action)) {
        if (!this.moveInfo(action)) sfx.bump();
      } else sfx.bump();
      return true;
    }
    if (this.zone === 'frequent') {
      if (action === 'left' || action === 'right') {
        if (this.frequentNav.move(action === 'left' ? -1 : 1)) {
          sfx.move();
          this.applyFocus();
          this.previewFrequent(this.frequentNav.index);
        } else {
          sfx.bump();
          bump(this.frequentNav.current, action);
        }
      } else if (action === 'up') {
        if (this.style === 'info') {
          const id = this.frequentItems()[this.frequentNav.index]?.id;
          const x = id === 'home' ? 0 : id === 'notifications' || id === 'power' ? 2 : 1;
          const target = (this.infoCards || []).filter((c) => c.x === x).sort((a, b) => b.y - a.y)[0];
          if (target) this.focus('info', this.infoCards.indexOf(target));
          else sfx.bump();
        } else if (this.cards && this.cards.length) {
          if (this.panel && this.panel.preview) this.closePanelQuiet();
          this.focus('cards', this.cardNav.index < 0 ? 0 : this.cardNav.index);
        } else sfx.bump();
      } else if (action === 'down') {
        if (this.panel && this.panel.preview) this.closePanelQuiet();
        this.focus('bar', this.barNav.index);
      } else if (action === 'confirm') this.activateFrequent(this.frequentNav.index);
      else sfx.bump();
      return true;
    }
    if (this.zone === 'bar') {
      if (action === 'left' || action === 'right') {
        if (this.barNav.move(action === 'left' ? -1 : 1)) {
          sfx.move();
          if (this.panel) this.closePanelQuiet();
        } else {
          sfx.bump();
          bump(this.barNav.current, action);
        }
      } else if (action === 'up') {
        // V67, his words: the Running Apps tab expanded too easily, just
        // passing over it — "ele e muito fácil de abrir eu quero que ele
        // abra só se eu clicar igual os outros do menu", and he meant
        // expanding the tab itself, not opening the apps in it. Up used
        // to expand it like the Windows tray chevron; now focus only
        // highlights it and Confirm expands it, like every other item.
        // Back collapses it without closing the menu (closePanel).
        if (this.panel && this.panel.rail) {
          // Return to the selected Social tab, without jumping to the last server.
          this.zone = 'rail';
          sfx.move();
          this.applyFocus();
        } else if (this.panel && this.panel.nav.els.length) {
          let last = this.panel.nav.els.length - 1;
          while (last >= 0 && (this.panel.nav.els[last].classList.contains('disabled') || this.panel.nav.els[last]._row?.type === 'section')) last--;
          if (last >= 0) {
            this.zone = 'panel';
            this.panel.nav.set(last);
            sfx.move();
            this.applyFocus();
          } else sfx.bump();
        } else if (!this.panel && this.style !== 'classic') {
          this.focus('frequent', this.frequentNav.index);
          this.previewFrequent(this.frequentNav.index);
        } else if (!this.panel && this.cards.length) this.focus('cards', this.cardNav.index < 0 ? 0 : this.cardNav.index);
        else sfx.bump();
      } else if (action === 'confirm') this.activateBar(this.barNav.index);
      else if (action === 'down') sfx.bump();
      return true;
    }
    if (this.zone === 'rail' && this.panel && this.panel.rail) {
      const p = this.panel;
      if (action === 'up' || action === 'down') {
        const next = p.railIndex + (action === 'up' ? -1 : 1);
        if (next < 0 || next >= p.rail.length) sfx.bump();
        else {
          p.railIndex = next;
          this.switchTab(p.tabs[next].id);
        }
      } else if (action === 'right' || action === 'confirm') {
        if (p.nav.els.length) {
          this.zone = 'panel';
          sfx.move();
          this.applyFocus();
        } else sfx.bump();
      } else sfx.bump();
      return true;
    }
    if (this.zone === 'panel' && this.panel) {
      const nav = this.panel.nav;
      // Left from the content goes to the Game Base's rail (a slider being moved keeps it, a row of buttons once at its first).
      if (action === 'left' && this.panel.rail) {
        const r = nav.current && nav.current._row;
        if (!r || (!(r.type === 'range' && this.adjusting === nav.current) && !(r.type === 'buttons' && r.bi > 0))) {
          this.zone = 'rail';
          sfx.move();
          this.applyFocus();
          return true;
        }
      }
      if (action === 'up') {
        if (nav.move(-1)) {
          sfx.move();
          this.applyFocus();
        } else sfx.bump();
      } else if (action === 'down') {
        // The bottom of an open panel is its end (PS5): Back closes it.
        if (nav.move(1)) {
          sfx.move();
          this.applyFocus();
        } else sfx.bump();
      } else if (action === 'left' || action === 'right') {
        if (this.panelIs('apptray')) {
          // In the tray every arrow walks the apps, as in the Windows one.
          if (nav.move(action === 'left' ? -1 : 1)) {
            sfx.move();
            this.applyFocus();
          } else sfx.bump();
        } else if (!this.adjustRow(action === 'left' ? -1 : 1)) sfx.bump();
      } else if (action === 'confirm') {
        if (nav.current) this.activateRow(nav.current._row, nav.current);
      } else if ((action === 'x' || action === 'l1' || action === 'r1') && this.panel.player) this.mediaKey(action);
      return true;
    }
    return true;
  }

  closePanelQuiet() {
    if (!this.panel) return;
    clearInterval(this.fpsTimer);
    this.fpsTimer = null;
    this.dismissPanelEl(this.panel.el);
    this.panel = null;
    if (!this.customizing) this.refreshBar();
    this.setPanelOpen(false);
    this.applyFocus();
  }
}
