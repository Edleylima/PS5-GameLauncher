// Central app state + a tiny event bus. Everything that talks to the main
// process goes through window.api (see main/preload.js).

import { t } from './i18n.js';
import { reconcileMemory } from './ui/downloadmemory.js';

export const api = window.api;

export const state = {
  settings: {},
  games: [],
  info: {},
  running: new Set(), // games only: Apps-tab tools never count as a running game
  runningSince: {}, // gameId -> timestamp the session started
  runningApps: new Set(),
  runningAppsSince: {}, // appId -> timestamp the tool started
  notifications: [],
  scan: { active: false },
  downloads: { items: [] }, // Steam updates (main/steamdownloads.js)
  window: { fullscreen: true, focused: true },
};

const listeners = new Map();

export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
  return () => listeners.get(evt).delete(fn);
}

export function emit(evt, data) {
  for (const fn of listeners.get(evt) || []) {
    try {
      fn(data);
    } catch (err) {
      console.error(`[bus] ${evt} handler failed`, err);
    }
  }
}

let memorySig = '';
/** Downloads from the stores, reconciled with the remembered list
 *  (ui/downloadmemory.js): a paused/queued download from before a
 *  restart still shows, finished/cancelled entries drop off, and the
 *  last-known list is persisted (only when it really changes, by
 *  percent band, so a running download does not write settings every
 *  second — and a power cut still leaves a recent memory). */
function applyDownloads(d) {
  const data = d || { items: [] };
  const mem = (state.settings && state.settings.downloadMemory) || { items: [], dismissed: '' };
  const installed = new Set(state.games.filter((g) => g.installed).map((g) => g.id));
  const { display, memory } = reconcileMemory(data.items || [], mem.items || [], installed);
  state.downloads = { ...data, items: display };
  const sig = JSON.stringify(memory.map((m) => [m.appid, m.status, m.total > 0 ? Math.floor((m.done / m.total) * 20) : 0]));
  if (sig !== memorySig && state.settings && Object.keys(state.settings).length) {
    memorySig = sig;
    setSetting('downloadMemory', { items: memory, dismissed: mem.dismissed || '' }).catch(() => {});
  }
  emit('downloads');
}

/** Forget a remembered download (cancelled here): no ghost row. */
export function forgetDownload(appid) {
  const mem = (state.settings && state.settings.downloadMemory) || { items: [], dismissed: '' };
  const items = (mem.items || []).filter((m) => String(m.appid) !== String(appid));
  if (items.length !== (mem.items || []).length) {
    memorySig = '';
    setSetting('downloadMemory', { items, dismissed: mem.dismissed || '' }).catch(() => {});
  }
  state.downloads = { ...state.downloads, items: (state.downloads.items || []).filter((d) => String(d.appid) !== String(appid)) };
  emit('downloads');
}

export async function loadState() {
  const s = await api.getState();
  state.settings = s.settings;
  state.games = s.games;
  state.info = s.info;
  setRunning(s.running || []);
  if (s.window) state.window = s.window;

  api.on('library:changed', (games) => {
    state.games = games;
    // Moving an entry to/from Apps reclassifies it at once, even while it runs.
    setRunning(state.runningList || []);
    emit('games');
    emit('running');
  });
  api.on('settings:changed', (settings) => {
    state.settings = settings;
    emit('settings', null);
  });
  api.on('scan:progress', (p) => {
    state.scan = p;
    emit('scan', p);
  });
  api.on('game:running', (list) => {
    setRunning(list);
    emit('running');
  });
  api.on('window:state', (w) => {
    state.window = w;
    emit('window', w);
  });
  api.on('notify', (n) => pushNotification(n));
  // Recording / clips (OBS): state for the capture menu and Settings › Captures.
  api.on('capture:state', (s) => {
    state.capture = s;
    emit('capture-state', s);
  });
  // The newest clip / screenshot (the quick menu shows it as a card).
  api.on('capture:saved', (c) => {
    state.lastCapture = c;
    emit('capture-saved', c);
  });
  api.captureLast().then((c) => c && !state.lastCapture && (state.lastCapture = c)).catch(() => {});
  api.on('game:exited', (e) => emit('game-exited', e));
  api.on('downloads:state', (d) => applyDownloads(d));
  api.downloadsState().then((d) => { if (d) applyDownloads(d); }).catch(() => {});
  // A game is in front and nothing of ours is on screen: drop audio output and polling.
  api.on('app:sleep', (on) => {
    state.asleep = !!on;
    document.body.classList.toggle('asleep', state.asleep);
    emit('sleep', state.asleep);
  });
}

export function setRunning(list) {
  const items = (list || []).map((x) => (typeof x === 'string' ? { id: x, since: Date.now() } : x));
  state.runningList = items;
  const games = [];
  const apps = [];
  for (const item of items) {
    const entry = state.games.find((g) => g.id === item.id);
    // The backend marks Apps explicitly; the library entry is the fallback
    // (older backends, previews), so a background tool can never pose as a game.
    const app = typeof item.app === 'boolean' ? item.app : isAppEntry(entry);
    (app ? apps : games).push(item);
  }
  state.running = new Set(games.map((x) => x.id));
  state.runningSince = Object.fromEntries(games.map((x) => [x.id, x.since]));
  state.runningApps = new Set(apps.map((x) => x.id));
  state.runningAppsSince = Object.fromEntries(apps.map((x) => [x.id, x.since]));
}

export function isRunningEntry(game) {
  return !!game && (state.running.has(game.id) || state.runningApps.has(game.id));
}

/** The game that is running now (most recently started), or null. */
export function currentGame() {
  let best = null;
  for (const id of state.running) {
    const g = state.games.find((x) => x.id === id);
    if (g && (!best || (state.runningSince[id] || 0) > (state.runningSince[best.id] || 0))) best = g;
  }
  return best;
}

export async function refreshInfo() {
  const info = await api.getInfo();
  Object.assign(state.info, info);
  return state.info;
}

let settingGen = 0;

export async function setSetting(key, value) {
  const tok = ++settingGen;
  state.settings = { ...state.settings, [key]: value };
  emit('settings', key);
  const saved = await api.setSettings({ [key]: value });
  if (tok === settingGen && saved) state.settings = saved;
}

/** Several settings in one patch (one save, one 'settings' event naming the keys). */
export async function setSettings(patch) {
  const tok = ++settingGen;
  state.settings = { ...state.settings, ...patch };
  emit('settings', Object.keys(patch));
  const saved = await api.setSettings(patch);
  if (tok === settingGen && saved) state.settings = saved;
}

/** Notification kinds, for Settings › Notifications. */
export const NOTIFICATION_KINDS = ['discord', 'party', 'controller', 'game', 'capture', 'downloads', 'library', 'store', 'system'];

function kindOf(n) {
  if (n.kind) return n.kind;
  if (n.icon === 'party') return 'party';
  if (['library', 'check', 'refresh', 'image'].includes(n.icon)) return 'library';
  return 'system';
}

export function pushNotification(n) {
  const item = { id: Math.random().toString(36).slice(2), time: Date.now(), read: false, icon: 'bell', ...n };
  item.kind = kindOf(item);
  state.notifications.unshift(item);
  state.notifications = state.notifications.slice(0, 40);
  emit('notifications', item);
  if (!n.silent) emit('toast', item);
  return item;
}

/* ------------------------------------------------------------------ */
/* Game helpers                                                        */
/* ------------------------------------------------------------------ */

export function artUrl(game, key) {
  const f = game && game.art && game.art[key];
  if (!f) return null;
  return window.appUrl(`app://art/${encodeURIComponent(game.id.replace(/[^a-z0-9_-]/gi, '_'))}/${encodeURIComponent(f)}?v=${game.artVersion || 0}`);
}

/**
 * The selected game's full-screen art, honouring Background Quality.
 * The copy saved in ps5assets is often Steam's 1920 × 620 library_hero,
 * which object-fit: cover stretches ~1.7× to fill a 16:9 screen (soft and
 * zoomed). On High/Original a game with a known Steam appid therefore
 * streams library_hero_2x (3840 × 1240) from Steam's CDN instead, with the
 * saved copy as fallback for games that have no 2x art. Custom artwork the
 * user picked always wins, and Low/Medium keep the light local copy.
 */
export function heroArt(game, quality = state.settings && state.settings.themeQuality) {
  const local = artUrl(game, 'hero');
  const appid = String((game && game.steamAppId) ?? '');
  const custom = !!(game && game.customArt && game.customArt.hero);
  if ((quality === 'high' || quality === 'original') && !custom && /^\d+$/.test(appid)) {
    return { url: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_hero_2x.jpg`, fallback: local };
  }
  return { url: local, fallback: null };
}

export function lastActive(g) {
  return Math.max(g.lastPlayed || 0, g.steamLastPlayed || 0);
}

export function playtimeOf(g) {
  // Background tools (MSI Afterburner, DS4Windows…) earn no play time, even
  // if an older build recorded some before Apps were separated from games.
  if (!g || isAppEntry(g)) return 0;
  return Math.max(g.steamPlaytime || 0, g.playtime || 0);
}

// Emulated consoles: the badge on a game, and the console's name.
const PLATFORM_LABELS = { switch: 'SWITCH', switch2: 'SWITCH 2', ps1: 'PS1', ps2: 'PS2', ps3: 'PS3', ps4: 'PS4', ps5: 'PS5', gc: 'GAMECUBE', wii: 'WII', wiiu: 'WII U' };
const CONSOLE_NAMES = { ps1: 'PlayStation', ps2: 'PlayStation 2', ps3: 'PlayStation 3', ps4: 'PlayStation 4', ps5: 'PlayStation 5', gc: 'Nintendo GameCube', wii: 'Wii', wiiu: 'Wii U' };

export function sourceLabel(g) {
  if (g.source === 'steam') return 'STEAM';
  if (g.source === 'epic') return 'EPIC';
  if (g.source === 'xbox') return 'XBOX';
  if (g.source === 'ubisoft') return 'UBISOFT';
  if (g.source === 'gog') return 'GOG';
  if (g.source === 'emulator') return PLATFORM_LABELS[g.platform] || 'EMULATOR';
  if (g.launch && /^steam:/.test(g.launch.target || '')) return 'STEAM';
  return 'PC';
}

export function sourceName(g) {
  if (g.source === 'emulator') {
    if (g.platform === 'switch' || g.platform === 'switch2') return t(g.platform === 'switch2' ? 'Nintendo Switch 2 ({emulator})' : 'Nintendo Switch ({emulator})', { emulator: g.emulator || 'Emulator' });
    return t('{console} ({emulator})', { console: t(CONSOLE_NAMES[g.platform] || 'Emulator'), emulator: g.emulator || 'Emulator' });
  }
  return t({ steam: 'Steam', epic: 'Epic Games', xbox: 'Xbox', ubisoft: 'Ubisoft Connect', gog: 'GOG', folder: 'Shortcut folder', manual: 'Added manually' }[g.source] || 'PC');
}

/**
 * A non-game shortcut for the Apps tab. Batch/command shortcuts from a
 * shortcut folder (or added manually) land there by themselves; Options can
 * move any entry in or out (appTab wins over the file-name guess).
 */
export function isAppEntry(g) {
  if (!g) return false;
  if (g.appTab === true || g.category === 'app') return true;
  if (g.appTab === false || g.category === 'media') return false;
  if (g.source !== 'folder' && g.source !== 'manual') return false;
  // A game found in a games folder (D:\Jogos\Some Game) that starts through
  // its own .bat/.cmd launcher is a game, not an Apps-tab batch shortcut:
  // those sit loose in a shortcuts folder and have no install folder.
  if (g.installDir) return false;
  const target = String((g.launch && g.launch.target) || g.path || g.exe || '');
  return /\.(bat|cmd)$/i.test(target.trim());
}

/** The usual places games live outside the stores, offered in Settings › Library. */
export const SUGGESTED_GAME_FOLDERS = ['D:\\Jogos', 'C:\\Jogos'];

/** Suggestions not added yet (Windows paths: case and a trailing slash don't count). */
export function suggestedGameFolders(folders) {
  const norm = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase();
  const have = new Set((folders || []).map(norm));
  return SUGGESTED_GAME_FOLDERS.filter((p) => !have.has(norm(p)));
}

export function gamesIn(category) {
  if (category === 'app') return state.games.filter(isAppEntry);
  if (category === 'game') return state.games.filter((g) => (g.category || 'game') === 'game' && !isAppEntry(g));
  return state.games.filter((g) => (g.category || 'game') === category && !isAppEntry(g));
}

export function sortGames(list, mode) {
  const arr = list.slice();
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  if (mode === 'name') arr.sort(byName);
  else if (mode === 'added') arr.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0) || byName(a, b));
  else if (mode === 'playtime') arr.sort((a, b) => playtimeOf(b) - playtimeOf(a) || byName(a, b));
  else if (mode === 'favorites') arr.sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite) || lastActive(b) - lastActive(a) || (b.addedAt || 0) - (a.addedAt || 0) || byName(a, b));
  else arr.sort((a, b) => lastActive(b) - lastActive(a) || (b.addedAt || 0) - (a.addedAt || 0) || byName(a, b));
  return arr;
}

/** False for Steam games the account owns that aren't on this PC (they can be downloaded). */
export function isInstalled(g) {
  return !g || g.installed !== false;
}

export function homeGames(category) {
  const showUninstalled = category === 'game' && state.settings.homeUninstalled === true;
  // A game pinned to Home (Options › Add to Home Screen) shows even when it
  // isn't installed and uninstalled games are otherwise hidden, and it keeps
  // its slot: the count limit trims unpinned games from the end first.
  const list = gamesIn(category).filter((g) => !g.hidden && !g.offHome && (showUninstalled || isInstalled(g) || g.homePin));
  const sorted = sortGames(list, state.settings.homeSort || 'recent');
  const count = state.settings.homeCount || 12;
  const picked = sorted.slice(0, count);
  for (const g of sorted.slice(count)) {
    if (!g.homePin) continue;
    const drop = picked.map((p, i) => (p.homePin ? -1 : i)).filter((i) => i >= 0).pop();
    if (drop === undefined) picked.push(g);
    else picked[drop] = g;
  }
  return picked.sort((a, b) => sorted.indexOf(a) - sorted.indexOf(b));
}

/** Home's tabs in order; L1 / R1 step one at a time and stop at the ends. */
export const HOME_TABS = ['game', 'apps', 'media'];
export function adjacentHomeTab(tab, dir) {
  const i = HOME_TABS.indexOf(tab);
  if (i < 0) return HOME_TABS[0];
  return HOME_TABS[Math.max(0, Math.min(HOME_TABS.length - 1, i + (dir < 0 ? -1 : 1)))];
}

export function findGame(id) {
  return state.games.find((g) => g.id === id);
}

/** A Steam update to do, or a Steam / Epic download under way, for this game, or null. */
export function downloadFor(game) {
  if (!game) return null;
  return (state.downloads.items || []).find((d) => d.gameId === game.id || (!d.gameId && game.steamAppId && d.appid === String(game.steamAppId))) || null;
}

/** Downloads that are happening (not just updates waiting to be started). */
export function activeDownloads() {
  return (state.downloads.items || []).filter((d) => d.status !== 'available' && d.status !== 'error');
}
