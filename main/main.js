const { app, BrowserWindow, ipcMain, protocol, net, shell, Menu, globalShortcut, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');
const { Readable } = require('stream');
const { JsonStore } = require('./store');
const { Library } = require('./library');
const { launchGame } = require('./launcher');
const { searchSteam, download: downloadArt } = require('./metadata');
const sgdb = require('./sgdb');
const { ThemeMusic, sanitizeChoice: themeChoice } = require('./thememusic');
const { YtDlp } = require('./ytdlp');
const { SystemBridge } = require('./system');
const { DiscordBridge } = require('./discord');
const { SteamFriends } = require('./steamfriends');
const { SteamAchievements } = require('./achievements');
const { Updater } = require('./updater');
const { OverlayManager } = require('./overlay');
const { GameMonitor } = require('./gamemonitor');
const { SoundPacks } = require('./soundpacks');
const { ObsBridge } = require('./obs');
const { SteamDownloads } = require('./steamdownloads');
const { EpicDownloads } = require('./epicdownloads');
const { Storage } = require('./storage');
const files = require('./files');
const { gpuPreference } = require('./gpu');
const emulators = require('./emulators');
const steamStore = require('./steamstore');
const trailers = require('./trailers');
const stores = require('./stores');
const { PerformanceMode } = require('./performance');

const DEFAULT_SETTINGS = {
  // Library
  folders: [],
  // Emulators, by platform: { switch: { exe, fullscreen } } (main/emulators.js)
  emulators: {},
  scanSteam: true,
  scanEpic: true,
  scanXbox: true,
  scanUbisoft: true,
  scanGog: true,
  stickDeadzone: 'normal',
  preferDirect: false,
  rescanOnStartup: true,
  // Steam updates start as soon as one is out, instead of on Steam's own schedule
  steamAutoUpdate: false,
  // Steam games the account owns but hasn't installed show in the library (to download)
  steamOwned: true,
  epicOwned: true,
  homeStore: true,
  sgdbKey: '',
  sgdbResolutionFilter: 'all',
  artSource: 'steam',
  tileStyle: 'auto',
  // Home
  homeCount: 12,
  homeSort: 'recent',
  showStore: true,
  background: 'animated',
  heroMotion: true,
  exploreBackground: '',
  customBackground: null,
  showClock: true,
  clockPosition: 'after',
  showControllerBattery: true,
  clock24: false,
  // Sound
  uiSounds: true,
  uiVolume: 60,
  ambient: false,
  ambientVolume: 35,
  themeMusic: null, // null: on when yt-dlp is installed (see YtDlp)
  themeMusicVolume: 50,
  themeMusicNewGames: true,
  exploreGameNews: true,
  gameTrailers: true,
  trailerVolume: 100,
  // Screen
  hardwareAcceleration: true,
  fullscreen: true,
  uiScale: 100,
  reduceMotion: false,
  // Controllers
  prompts: 'auto',
  vibration: true,
  // System
  autoUpdateCheck: true,
  steamAchievements: true, // Steam achievements on Home, in the hub, and their pop-ups
  launchAtStartup: false,
  onLaunch: 'minimize',
  overlay: true,
  overlayHotkey: true,
  pauseGames: true,
  freezeGameOnQuickMenu: true,
  performanceMode: false,
  fpsLimiter: true,
  msiOsd: true,
  performanceCloseStores: true,
  performancePauseDownloads: true,
  pauseDownloadsWhilePlaying: false,
  performanceHighPriority: true,
  performancePowerPlan: true,
  performancePreviousPowerPlan: null,
  qmHidden: [],
  qmOrder: [],
  // Per-style Customize order/hidden (V64); null = that style was never
  // customized, so the renderer seeds it from qmOrder/qmHidden above.
  qmOrderByStyle: { classic: null, panel: null, info: null },
  qmHiddenByStyle: { classic: null, panel: null, info: null },
  qmStyle: 'classic',
  restoreOnExit: true,
  welcomeScreen: true,
  // First-time setup finished or skipped (people who used the launcher before it existed: true)
  setupDone: false,
  // Controller passthrough: games get a virtual DualSense (needs HidHide + usbip-win2)
  controllerPassthrough: false,
  // What the DualSense is shown to games as: dualsense | dualshock4 | xbox360
  passthroughEmulation: 'dualsense',
  // Polling rate games get from the virtual pad, in Hz (0 = the controller's own)
  padRateUsb: 0,
  padRateBt: 0,
  // Interface typeface: sst (PlayStation's SST, from renderer/fonts/sst; Segoe UI
  // stands in where those files aren't there) | system (Segoe UI)
  font: 'sst',
  // System › Appearance: ps5, or a PS5 30th Anniversary design: ps1 | ps2 | ps3 | ps4
  // (the background light, the colours, and the art made by scripts/ps5-themes.js)
  appearance: 'ps5',
  socialStartTab: 'discord', // Friends and Messages opens on this tab (V45)
  socialPointerSpeed: 'normal', // pointer speed in the chat web page: slow | normal | fast (V46)
  discordWithSocialScreen: true, // Discord app opens/closes with Friends and Messages (V47)
  minimizeSteamOnGameStart: true, // Steam minimizes when a game starts, never closes (V46)
  // With a design: also colour the focus ring, its glint and the menus (the
  // PS5 keeps those as in its own design), and show its band across Home.
  designFocus: false,
  designBanner: true,
  // Sound themes (deckthemes.com audio packs): installed pack ids, or null for the built-in sounds
  soundPack: null,
  musicPack: null,
  // Notifications
  notifPopups: true,
  notifPreview: true,
  notifDuration: 'default',
  notif_discord: 'always',
  notif_party: 'always',
  notif_controller: 'always',
  notif_game: 'always',
  notif_trophy: 'notInGame',
  notif_library: 'notInGame',
  notif_system: 'always',
  notif_capture: 'always',
  notif_downloads: 'notInGame',
  // Captures (recording through OBS Studio, see main/obs.js)
  captureEnabled: false,
  captureDir: '', // '' = Videos\PS5 Game Launcher
  captureClipLength: 60, // seconds kept for "Save Recent Gameplay"
  captureResolution: 1080, // output height; 0 = same as the screen
  captureFps: 60,
  captureEncoder: 'auto', // auto | nvenc | amd | qsv | x264
  captureQuality: 'high', // standard (bitrate) | high | best
  captureBitrate: 20000, // kbps, for "standard"
  captureFormat: 'mp4', // mp4 | mkv
  captureShotFormat: 'png', // png | jpg
  captureMic: false,
  captureGameAudioOnly: true,
  captureCreateButton: true, // DualSense Create button opens the capture menu
  language: 'auto',
  // Profile
  profileName: 'Player',
  avatar: 0,
  avatarImage: null,
  avatarGlyph: null,
  avatar3d: true,
  avatarOnBoot: true,
  avatarWhere: 'main',
  avatarManifest: null,
  avatarModel: null,
  avatarModelFor: null,
  avatarStockModel: null,
  avatarStockModelFor: null,
  avatarPropWhiteBox: [],
  profiles: [],
  profileId: null,
  // Debug mode (renderer/js/debug.js): records hitches for troubleshooting
  debugMode: false,
  debugHud: false, // performance overlay on screen
  debugTrace: false, // keep a Chromium trace (Rust build; after a restart)
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
};

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// The launcher's own sound (game theme music, clips) isn't media for Windows:
// no entry in its media controls, media keys stay with the player apps, and
// the "another app is playing media" check doesn't see the launcher itself.
// ParkableImagesToDisk: Chromium writes pictures that sat unused (the launcher
// in the background during a game) out to disk, and reading one back held the
// first frames that showed it again (traced: ~220 ms on a game's art).
// WebAuth: no passkeys (Web Authentication). The launcher has no use for them,
// and Discord's sign-in page in the setup asked Windows for one on its own,
// which put up a Windows Security window over the launcher. Without it pages
// see no PublicKeyCredential and sign in the usual way (see also guardWebviews).
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling,MediaSessionService,ParkableImagesToDisk,WebAuth');

/*
 * The launcher's only <webview>s, both in the first-time setup:
 *  - SteamGridDB, where the user signs in with Steam and the API key is read
 *    off SteamGridDB's API page (session persist:sgdb; SteamGridDB and Steam's
 *    sign-in pages);
 *  - the Discord Developer Portal, where the user makes the application the
 *    launcher signs in with (session persist:discord; discord.com only).
 * Each is a plain web page in its own session: no preload, no Node,
 * sandboxed, and it stays on its own sites. Links anywhere else open in the
 * default browser instead.
 */
const WEBVIEWS = {
  'persist:sgdb': { start: /^https:\/\/(www\.)?steamgriddb\.com\//i, hosts: /^(?:www\.)?steamgriddb\.com$|^steamcommunity\.com$|^(?:[a-z0-9-]+\.)*steampowered\.com$/i },
  'persist:discord': { start: /^https:\/\/discord\.com\/developers\//i, hosts: /^(?:www\.)?discord\.com$/i },
  // Friends and Messages (ui/social.js): Discord Web and Steam Chat on the
  // web, each alive only while that screen is open. hCaptcha is Discord's
  // sign-in check.
  'persist:discordchat': { start: /^https:\/\/discord\.com\/(app|login|channels)/i, hosts: /^(?:[a-z0-9-]+\.)*(?:discord\.com|discordapp\.com|hcaptcha\.com)$/i },
  'persist:steamchat': { start: /^https:\/\/steamcommunity\.com\/chat/i, hosts: /^(?:[a-z0-9-]+\.)*(?:steamcommunity\.com|steampowered\.com)$/i },
};
function webviewAllowed(kind, url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && kind.hosts.test(u.hostname);
  } catch {
    return false;
  }
}
function guardWebviews(contents) {
  contents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webSecurity = true;
    const kind = Object.hasOwn(WEBVIEWS, params.partition || '') ? WEBVIEWS[params.partition] : null;
    if (!kind || !kind.start.test(params.src || '')) e.preventDefault();
  });
  contents.on('did-attach-webview', (_e, guest) => {
    const part = Object.keys(WEBVIEWS).find((p) => session.fromPartition(p) === guest.session);
    const kind = part ? WEBVIEWS[part] : { hosts: /^$/ };
    guest.on('will-navigate', (e, url) => {
      if (webviewAllowed(kind, url)) return;
      e.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    });
    // (The page itself; what its frames load, Discord's captcha say, is theirs.)
    guest.on('will-redirect', (e, url, _inPlace, isMainFrame) => {
      if (isMainFrame !== false && !webviewAllowed(kind, url)) e.preventDefault();
    });
    // A page asking for a new window (Steam's sign-in, say): in this same view when allowed.
    guest.setWindowOpenHandler(({ url }) => {
      if (webviewAllowed(kind, url)) guest.loadURL(url).catch(() => {});
      else if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    });
    guest.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    // Passkeys: a page can still ask for one without PublicKeyCredential (the
    // switch above). DevTools' virtual authenticators take those requests in
    // its place, and with none added they fail quietly: Windows never shows
    // its passkey window for these pages.
    try {
      guest.debugger.attach('1.3');
      guest.debugger.sendCommand('WebAuthn.enable', { enableUI: false }).catch(() => {});
    } catch {
      /* already attached (DevTools open on it) */
    }
  });
}

/**
 * The launcher used to be called "ClaudeLauncher" and kept its data in
 * %APPDATA%\ClaudeLauncher. Move that folder to the new name once, before
 * Chromium opens anything in it (the whole folder moves, so the encrypted
 * Discord sign-in still decrypts).
 */
function migrateDataDir() {
  try {
    const dir = app.getPath('userData');
    const old = path.join(app.getPath('appData'), 'ClaudeLauncher');
    if (path.resolve(old) === path.resolve(dir) || !fs.existsSync(path.join(old, 'settings.json'))) return;
    if (fs.existsSync(path.join(dir, 'settings.json')) || fs.existsSync(path.join(dir, 'library.json'))) return;
    if (!fs.existsSync(dir)) {
      try {
        fs.renameSync(old, dir);
        return;
      } catch {}
    }
    // The folder is in use (or the new one exists already): move/copy what matters.
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ['settings.json', 'library.json', 'discord.json', 'steamfriends.json', 'Local State', 'artwork', 'avatars']) {
      const from = path.join(old, name);
      const to = path.join(dir, name);
      if (!fs.existsSync(from) || fs.existsSync(to)) continue;
      try {
        fs.renameSync(from, to);
      } catch {
        try {
          fs.cpSync(from, to, { recursive: true });
        } catch {}
      }
    }
  } catch (err) {
    console.error('Could not move the old data folder:', err);
  }
}
migrateDataDir();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start();
}

function start() {
  const dataDir = app.getPath('userData');
  const artDir = path.join(dataDir, 'artwork');
  const avatarDir = path.join(dataDir, 'avatars');
  const packs = new SoundPacks(path.join(dataDir, 'soundpacks'));
  const settingsFile = path.join(dataDir, 'settings.json');
  const hadSettings = fs.existsSync(settingsFile);
  const settings = new JsonStore(settingsFile, DEFAULT_SETTINGS);
  if (hadSettings && !/"setupDone"/.test(fs.readFileSync(settingsFile, 'utf8'))) {
    settings.data.setupDone = true;
    settings.saveSoon();
  }
  // V58: the Xbox interface mode is gone. Drop its saved keys (a saved
  // interfaceMode: 'xbox' lands on PS5, the only interface now); library,
  // avatar and every other setting stay as saved. The quick menu's Wi-Fi
  // card came back in V64 (Native Wi-Fi), so its id in qmOrder/qmHidden
  // is kept now — stripping it would make the card vanish every boot.
  {
    let migrated = false;
    for (const k of ['interfaceMode', 'xboxEffect', 'xboxAccent']) {
      if (k in settings.data) { delete settings.data[k]; migrated = true; }
    }
    if (migrated) settings.saveSoon();
  }
  // Electron requires this before app readiness and before any windows exist.
  // Enabling again uses Electron's default GPU acceleration on the next launch.
  if (settings.data.hardwareAcceleration === false) app.disableHardwareAcceleration();
  const libStore = new JsonStore(path.join(dataDir, 'library.json'), { games: [], excluded: [] });

  /** @type {BrowserWindow | null} */
  let win = null;
  let overlay = null;
  // Most state goes to both the launcher and the in-game overlay window.
  const MAIN_ONLY = new Set(['window:state', 'notify', 'scan:progress', 'navigate', 'discord:message']);
  const send = (channel, payload) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    if (!MAIN_ONLY.has(channel) && overlay) overlay.send(channel, payload);
  };
  // Library changes also tell game theme music about newly installed games (set up below).
  let onLibraryChanged = null;
  const librarySend = (channel, payload) => {
    send(channel, payload);
    if (channel === 'library:changed' && onLibraryChanged) onLibraryChanged(payload);
  };
  const library = new Library({ store: libStore, settings, artDir, send: librarySend });
  const system = new SystemBridge();
  const discord = new DiscordBridge({ file: path.join(dataDir, 'discord.json'), send });
  const steamFriends = new SteamFriends({ file: path.join(dataDir, 'steamfriends.json'), send, system });
  const achievements = new SteamAchievements({ send, friends: steamFriends, library, enabled: () => settings.data.steamAchievements !== false });
  const updater = new Updater({ send, settings, isPlaying: () => monitor.hasGame() });
  const ytdlp = new YtDlp({ dataDir, settings, send });
  const themeMusic = new ThemeMusic({ dataDir, ytdlp, send });
  // Game theme music starts on when setup installed yt-dlp (its Extras page);
  // otherwise turning it on in Settings downloads yt-dlp first.
  if (settings.data.themeMusic == null) {
    settings.data.themeMusic = ytdlp.installed();
    settings.saveSoon();
  }
  // A newer yt-dlp every couple of days, quietly (YouTube changes break old ones).
  const ytdlpUpdate = () => settings.data.themeMusic && ytdlp.updateIfDue();
  setTimeout(ytdlpUpdate, 60 * 1000);
  setInterval(ytdlpUpdate, 6 * 60 * 60 * 1000);
  // A game that appears installed (a scan found it, a download finished) gets
  // its theme right away (Settings › Sound › Get Theme Music for New Games).
  const themeGame = (g) => g.installed !== false && g.category !== 'media';
  const knownGames = new Set(library.games.filter(themeGame).map((g) => g.id));
  onLibraryChanged = (games) => {
    const fresh = (games || []).filter((g) => themeGame(g) && !knownGames.has(g.id));
    fresh.forEach((g) => knownGames.add(g.id));
    if (fresh.length && settings.data.themeMusic === true && settings.data.themeMusicNewGames !== false && ytdlp.installed()) themeMusic.fetchNew(fresh);
  };
  const obs = new ObsBridge({ dataDir, settings, send, system, defaultDir: () => path.join(app.getPath('videos'), 'PS5 Game Launcher') });
  overlay = new OverlayManager({
    system,
    mainHwnd: () => (win && !win.isDestroyed() ? overlay.hwndOf(win) : 0),
    onVisibility: (visible, restoreFocus) => {
      updatePassthroughMute();
      // Closing back onto the game refreezes at once (minimize + sleep);
      // opening, or leaving to the launcher, uses the normal path.
      updateSleep(!visible && restoreFocus);
      return visible ? schedulePause() : updatePause();
    },
    onBeforeShow: () => setSleep(false),
    onIdle: () => updateSleep(),
  });

  /* ---- In game: the launcher steps aside --------------------------
     While a game is in front (launcher minimized or behind it, no menu or
     notification over the game) the launcher's renderer, GPU and service
     processes run in Windows' efficiency mode at a lower priority, all of
     its memory is trimmed, and both pages drop their audio output and
     polling. It all comes back the moment the launcher, a menu or a
     notification needs it (setSleep(false) runs before anything shows). */
  let asleep = false;
  let sleepTimer = null;
  const launcherInFront = () => !!(win && win.isVisible() && !win.isMinimized() && win.isFocused());
  function updateSleep(immediate = false) {
    // Focus/menu changes also decide Performance Mode's high priority.
    performance?.reconcile();
    clearTimeout(sleepTimer);
    const idle = monitor.hasGame() && !launcherInFront() && !overlay.visible && !overlay.toastShown;
    if (!idle) return setSleep(false);
    if (immediate) {
      // Menu closed back onto the game: minimize and freeze now, no grace.
      if (win && win.isVisible() && !win.isMinimized()) win.minimize();
      return setSleep(true);
    }
    // Give the game a moment to take over (and the launcher to minimize) first.
    sleepTimer = setTimeout(() => setSleep(true), 5000);
  }
  function setSleep(on) {
    if (!on) clearTimeout(sleepTimer);
    if (on === asleep) return;
    asleep = on;
    const metrics = app.getAppMetrics();
    const helpers = metrics.filter((m) => m.type !== 'Browser').map((m) => m.pid);
    system.request('procQos', { pids: helpers, eco: on, lower: on, trim: on }).catch(() => {});
    // The main process keeps its priority (it reacts to the PS button); only its memory is trimmed.
    if (on) system.request('procQos', { pids: [process.pid], eco: false, trim: true }).catch(() => {});
    send('app:sleep', on);
  }

  /* ---- Pausing the game while a menu is in front ------------------
     Windows has no safe way to stop a game from reading the controller, so
     while the quick menu (or the home screen) is in front of a running game we
     suspend the game process — but only for games without anti-cheat files.
     The helper resumes everything if the launcher ever goes away. */
  let pausedPid = null;
  let pauseTimer = null;
  let pauseChain = Promise.resolve();
  let closingPid = null; // a game being closed is never paused again
  function schedulePause() {
    clearTimeout(pauseTimer);
    pauseTimer = setTimeout(updatePause, 120);
  }
  function updatePause() {
    // Serialized: overlapping passes could suspend after the menu
    // closed, leaving the game frozen in front with no menu.
    pauseChain = pauseChain.then(updatePauseNow, updatePauseNow);
    return pauseChain;
  }
  async function updatePauseNow() {
    const cur = monitor.current();
    const launcherFront = !!(win && win.isVisible() && !win.isMinimized() && win.isFocused());
    const age = cur ? Date.now() - cur.since : 0;
    const settled = cur && age > 15000; // never pause a game that is still starting
    if (cur && !settled) pauseTimer = setTimeout(updatePause, 15000 - age + 200);
    let want = null;
    const curGame = cur && library.find(cur.id);
    const realPad = !!(curGame && curGame.controllerMode === 'real' && settings.data.controllerPassthrough);
    // The capture menu never pauses the game (clips must keep recording).
    const menuOpen = overlay.visible && overlay.mode !== 'capture';
    const pauseMode = (curGame && curGame.pauseMode) || 'auto';
    const freezeMenu = menuOpen && settings.data.freezeGameOnQuickMenu !== false && pauseMode !== 'never';
    if (cur && settled && cur.pid !== closingPid && !monitor.hasAntiCheat(cur.id)
      && (freezeMenu || ((settings.data.pauseGames !== false || realPad) && (menuOpen || launcherFront)))) {
      const mode = realPad || freezeMenu ? 'always' : pauseMode;
      if (mode === 'always') want = cur.pid;
      else if (mode === 'auto') {
        // Connected to a server? Pausing would disconnect it, so let it run.
        const conns = cur.pid === pausedPid ? 0 : await system.request('netConns', { pid: cur.pid }, 3000).catch(() => 1);
        if (!conns) want = cur.pid;
      }
    }
    // wait: the helper first waits for all controller buttons to be released,
    // so the game never wakes up with a button stuck down.
    if (pausedPid && pausedPid !== want) {
      const ok = await system.request('resume', { pid: pausedPid, wait: true }, 5000).catch(() => false);
      if (ok) pausedPid = null;
    }
    if (want && want !== pausedPid) {
      const ok = await system.request('suspend', { pid: want, wait: true }, 5000).catch(() => false);
      if (ok) pausedPid = want;
    }
  }
  async function resumeNow() {
    clearTimeout(pauseTimer);
    if (pausedPid) {
      await system.request('resume', { pid: pausedPid, wait: true }, 5000).catch(() => {});
      pausedPid = null;
    }
  }

  /** Bring the launcher to the front, optionally navigating somewhere. */
  async function showLauncher(nav) {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    // Claim focus and verify it landed: one refused try left the launcher
    // showing without input focus when coming back from a game.
    for (let i = 0; i < 5 && !win.isFocused(); i++) {
      const ok = await system.focusWindow(overlay.hwndOf(win));
      if (!ok) win.focus();
      if (!win.isFocused()) await new Promise((r) => setTimeout(r, 160));
    }
    win.webContents.focus();
    if (nav) send('navigate', nav);
  }

  let performance = null; // created with the downloads, below
  let downloads = null; // Steam downloads, created below
  let prevRunningGames = new Set();
  const monitor = new GameMonitor({
    library,
    system,
    onChange: (list) => {
      send('game:running', list);
      // A game just started: Steam goes minimized, never closed — closing
      // it would take the game it launched down too (V46).
      const nowGames = new Set((list || []).filter((r) => !r.app).map((r) => r.id));
      const started = [...nowGames].some((id) => !prevRunningGames.has(id));
      prevRunningGames = nowGames;
      if (started && settings.data.minimizeSteamOnGameStart !== false) downloads?.minimizeSteam().catch(() => {});
      // A game just started: the Discord the launcher opened for Friends
      // and Messages closes too, screen open or not, so nothing of it
      // weighs on the game. A Discord the user opened themselves is
      // never touched (discord.js keeps ownership). Unconditional: the
      // setting only gates opening, never closing what we opened (V47).
      if (started) discord.closeOwnedApp().catch(() => {});
      performance?.reconcile();
      schedulePause();
      updateSleep();
      if (settings.data.controllerPassthrough) applyPassthrough(false);
      // Recording follows the game: OBS's replay buffer runs while one is open.
      obs.onRunning(list, (id) => library.find(id)).catch(() => {});
      // A Steam game's achievements are watched while it runs (their pop-ups).
      achievements.onRunning(list);
    },
    onEnded: (id, minutes, isApp) => {
      if (isApp) {
        send('game:exited', { id, minutes, app: true, shortLived: minutes < 1 });
        return;
      }
      performance?.reconcile();
      if (launchingPad?.id === id) launchingPad = null;
      // It quit while still starting: stop keeping the launcher on top for it. The
      // watch itself goes on for a moment, in case a launcher process handed over.
      if (launchWatchId === id) {
        launchEndedAt = Date.now();
        setCover(false);
      }
      const g = library.find(id);
      if (g && minutes > 0) {
        g.playtime = (g.playtime || 0) + minutes;
        g.lastPlayed = Math.max(g.lastPlayed || 0, Date.now());
        library.save();
      }
      send('game:exited', { id, minutes, shortLived: minutes < 1 });
      const wasInLauncher = !!(win && win.isVisible() && !win.isMinimized() && win.isFocused()) && !overlay.visible;
      if (overlay.visible) overlay.hideNow({ restoreFocus: false });
      if (settings.data.restoreOnExit && !wasInLauncher) showLauncher({ view: 'home' });
    },
  });

  // Steam downloads: games needing an update, and update progress (main/steamdownloads.js).
  // While Steam is asked to update a game it shows its window: the launcher stays in front of it.
  let dlCover = false;
  downloads = new SteamDownloads({
    library,
    system,
    monitor,
    settings,
    send,
    hooks: {
      cover: (on) => {
        if (!win || win.isDestroyed()) return;
        if (on) {
          dlCover = launcherInFront();
          if (dlCover) win.setAlwaysOnTop(true, 'screen-saver');
        } else if (dlCover) {
          dlCover = false;
          if (!coverOn) win.setAlwaysOnTop(false);
          system.focusWindow(overlay.hwndOf(win)).catch(() => {});
        }
      },
      // Steam's install dialog is answered: back to the launcher (if it was the one in use).
      focus: () => {
        if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && !monitor.hasGame()) system.focusWindow(overlay.hwndOf(win)).catch(() => {});
      },
      // A game finished installing: the library picks it up as installed.
      installed: () => library.scan({ silent: true }).catch(() => {}),
    },
  });
  // Epic installs and updates (main/epicdownloads.js), in the same list as Steam's.
  const epicDownloads = new EpicDownloads({
    library,
    system,
    monitor,
    send,
    state: () => downloads.publicState(),
    installed: () => library.scan({ silent: true }).catch(() => {}),
  });
  downloads.epic = epicDownloads;

  // Guide / PS button (from the helper) and the keyboard shortcut.
  // Boot screens up (opening/profile): the tap belongs to them alone,
  // never the overlay over the opening (V7.0). Starts true so a restart
  // is covered before the page's first boot:state call.
  let bootActive = true;
  let lastGuide = 0;
  function onGuide() {
    const now = Date.now();
    if (now - lastGuide < 250) return;
    lastGuide = now;
    if (overlay.stuck && overlay.stuck()) {
      overlay.hideNow({ restoreFocus: !(win && win.isVisible() && !win.isMinimized() && win.isFocused()) }).then(() => onGuideFresh());
      return;
    }
    if (overlay.visible) {
      overlay.requestClose();
      return;
    }
    onGuideFresh();
  }
  function onGuideFresh() {
    const launcherActive = win && win.isVisible() && !win.isMinimized() && win.isFocused();
    if (bootActive || launcherActive) {
      win.webContents.send('pad:action', 'guide');
      return;
    }
    if (settings.data.overlay === false) {
      showLauncher();
      return;
    }
    overlay.show({ running: monitor.list() });
  }
  system.on('guide', onGuide);

  // Emergency return (L1 + R1 + Options held for two seconds, detected in
  // the helper): for a game where neither the quick menu nor the Xbox
  // switcher shows — exclusive full screen can swallow the overlay window
  // (it opens, never gets focus, and the watchdog closes it again, so it
  // looks like nothing happened), and a game holding the foreground can
  // refuse to give it up. This skips the overlay entirely and brings the
  // launcher window itself forward, claiming focus again and again until
  // it lands; a full-screen game minimizes as it loses the foreground.
  // The game is not closed.
  let lastEmergency = 0;
  async function onEmergency() {
    const now = Date.now();
    if (now - lastEmergency < 2000) return;
    lastEmergency = now;
    if (overlay.visible) await overlay.hideNow({ restoreFocus: false });
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 500));
      await showLauncher();
      if (win && win.isVisible() && !win.isMinimized() && win.isFocused()) break;
    }
  }
  system.on('emergency', onEmergency);

  // Emergency force-close (L1 + R1 + Share held for three seconds,
  // detected in the helper): when even the emergency return cannot take
  // the screen back. The running game — only the game, never an Apps-tab
  // tool like DS4Windows or MSI Afterburner — is ended at once, any quick
  // menu open or stuck goes away, and the launcher comes forward. With no
  // game running it just brings the launcher forward.
  let lastEmergencyKill = 0;
  async function onEmergencyKill() {
    const now = Date.now();
    if (now - lastEmergencyKill < 2000) return;
    lastEmergencyKill = now;
    if (overlay.visible) await overlay.hideNow({ restoreFocus: false });
    const cur = monitor.current();
    if (cur) {
      closingPid = cur.pid;
      try {
        if (pausedPid) await resumeNow();
        await monitor.forceClose(cur.id);
      } finally {
        closingPid = null;
      }
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 500));
      await showLauncher();
      if (win && win.isVisible() && !win.isMinimized() && win.isFocused()) break;
    }
  }
  system.on('emergencyKill', onEmergencyKill);

  /* ---- Captures: the Create button opens the capture menu ----------
     A bar over the game (Save Recent Gameplay, Take Screenshot, Start
     Recording…). Unlike the quick menu it never pauses the game. */
  let lastShare = 0;
  function onShare() {
    const now = Date.now();
    if (now - lastShare < 300) return;
    lastShare = now;
    if (!settings.data.captureEnabled) return;
    if (overlay.visible) {
      if (overlay.mode === 'capture') overlay.requestClose();
      return;
    }
    if (!monitor.hasGame()) return; // only games are captured
    overlay.show({ mode: 'capture', running: monitor.list(), capture: obs.publicState() });
  }
  system.on('share', () => {
    if (settings.data.captureCreateButton !== false) onShare();
  });
  // While recording is on, the Create button belongs to the capture menu
  // (the virtual controller of controller passthrough doesn't pass it on).
  const applyCaptureButton = () => {
    // Remembered so a restarted helper gets it again.
    system.captureButton = !!settings.data.captureEnabled && settings.data.captureCreateButton !== false;
    return system.request('captureButton', { value: system.captureButton }).catch(() => {});
  };
  system.on('pad', (e) => {
    if (!e.action) return;
    if (overlay.visible) overlay.send('pad:action', { action: e.action, repeat: !!e.repeat, kind: e.kind });
    // With controller passthrough the launcher reads the real controller
    // through the helper too (the virtual one is muted while it is in front).
    else if ((passthrough.enabled || passthrough.fallback || passthrough.starting) && win && win.isFocused() && !win.isMinimized()) win.webContents.send('pad:action', { action: e.action, repeat: !!e.repeat, kind: e.kind });
  });
  // The right stick (the pointer on the setup's SteamGridDB page), the same way.
  system.on('stick', (e) => {
    if (overlay.visible) return;
    if ((passthrough.enabled || passthrough.fallback || passthrough.starting) && win && win.isFocused() && !win.isMinimized()) win.webContents.send('pad:stick', { x: e.x, y: e.y });
  });

  /* ---- Controller passthrough (HidHide + libVIIPER) ----------------
     Games get a virtual DualSense that the launcher feeds from the real one
     (the helper makes it with libVIIPER, see main/native/syshelper.cs).
     Whenever the launcher or the quick menu is in front it is muted, so the
     game can't react to the menu's button presses. */
  // fallback: passthrough just went off and the launcher window doesn't see
  // the controller again yet, so it keeps getting it through the helper.
  // starting: it is being switched on at startup; the launcher window reads the
  // controller through the helper meanwhile (it doesn't read it itself then).
  const passthrough = { enabled: false, state: null, fallback: false, starting: false };
  system.on('passthrough', (e) => {
    passthrough.state = e.state;
    send('passthrough:state', e.state);
  });

  /* DualSense info for Settings › Accessories and the quick menu's battery:
     the helper reads it from the controllers it already listens to. */
  let dualsense = [];
  system.on('dualsense', (e) => {
    dualsense = e.pads || [];
    send('dualsense:state', dualsense);
  });
  // refresh: read firmware and MAC from the controllers again.
  ipcMain.handle('dualsense:info', async (_e, refresh) => {
    if (!refresh && dualsense.length) return dualsense;
    dualsense = (await system.request('dualsenseInfo', { refresh: !!refresh }, 5000).catch(() => null)) || dualsense;
    return dualsense;
  });
  /** A running game set to use the real controller (DualSense features): passthrough is off meanwhile. */
  function realControllerGame() {
    for (const r of monitor.list()) {
      if (r.app) continue;
      const g = library.find(r.id);
      if (g && g.controllerMode === 'real') return g;
    }
    return null;
  }
  /* What the virtual controller is: the running game's own choice (Options ›
     Emulated Controller), else Settings › Controllers. A game being started
     counts already, so its controller is in place before it looks for one. */
  let launchingPad = null; // { id, until }
  function emulationFor() {
    const own = (g) => (g && ['dualsense', 'dualshock4', 'xbox360'].includes(g.padEmulation) ? g.padEmulation : null);
    for (const r of monitor.list().filter((x) => !x.app).sort((a, b) => b.since - a.since)) {
      const g = library.find(r.id);
      if (g) return own(g) || settings.data.passthroughEmulation || 'dualsense';
    }
    if (launchingPad && Date.now() < launchingPad.until) {
      const g = library.find(launchingPad.id);
      if (own(g)) return own(g);
    }
    return settings.data.passthroughEmulation || 'dualsense';
  }
  let appliedEmulation = null;
  function applyEmulation() {
    const mode = emulationFor();
    if (system.passthroughArgs) system.passthroughArgs = { ...system.passthroughArgs, mode };
    if (!passthrough.enabled || mode === appliedEmulation) return;
    appliedEmulation = mode;
    system.request('passthroughConfig', { mode }).catch(() => {});
  }

  let passthroughWant = null;
  async function applyPassthrough(force = true) {
    const real = settings.data.controllerPassthrough ? realControllerGame() : null;
    const want = !!settings.data.controllerPassthrough && !real;
    if (!force && want === passthroughWant) {
      applyEmulation();
      return passthrough.state;
    }
    passthroughWant = want;
    const args = { value: want, mode: emulationFor(), rateUsb: Number(settings.data.padRateUsb) || 0, rateBt: Number(settings.data.padRateBt) || 0 };
    appliedEmulation = args.mode;
    system.passthroughArgs = want ? args : null;
    let st = await system.request('passthrough', args, 15000).catch((err) => ({ enabled: false, error: err.message }));
    if (real) st = { ...st, realGame: real.name };
    passthrough.enabled = !!(st && st.enabled);
    passthrough.state = st;
    passthrough.starting = false;
    system.keepPadForward(passthrough.enabled || passthrough.fallback);
    send('passthrough:state', st);
    lastMute = null;
    updatePassthroughMute();
    return st;
  }
  let lastMute = null;
  function updatePassthroughMute() {
    if (!passthrough.enabled) return;
    const muted = !!(overlay.visible || (win && win.isFocused() && !win.isMinimized()));
    if (muted === lastMute) return;
    lastMute = muted;
    system.request('passthroughMute', { value: muted }).catch(() => {});
  }

  function applyHotkey() {
    globalShortcut.unregisterAll();
    if (settings.data.overlayHotkey !== false) {
      try {
        globalShortcut.register('Control+Alt+Home', onGuide);
        globalShortcut.register('Control+Alt+End', onShare);
      } catch {}
    }
  }

  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  function createWindow() {
    const s = settings.data;
    win = new BrowserWindow({
      width: 1600,
      height: 900,
      minWidth: 960,
      minHeight: 540,
      show: false,
      backgroundColor: '#000000',
      title: 'PS5 Game Launcher',
      icon: path.join(__dirname, '..', 'renderer', 'assets', 'icon.png'),
      fullscreen: !!s.fullscreen && !process.argv.includes('--windowed'),
      autoHideMenuBar: true,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#05070d', symbolColor: '#e8ecf5', height: 34 },
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // The first-time setup shows SteamGridDB's own pages (signing in with
        // Steam, then its API page) in a <webview>; see guardWebviews().
        webviewTag: true,
      },
    });
    Menu.setApplicationMenu(null);
    guardWebviews(win.webContents);
    win.loadURL('app://ui/index.html');
    win.once('ready-to-show', () => {
      win.show();
      // Restart Launcher's new copy: claim the focus through the helper,
      // then keep handing the page its focus for a few seconds while this
      // window stays in front — landing once during boot lost it again as
      // boot handed over, leaving navigation dead until a mouse click.
      // Stop the moment something else takes the foreground.
      if (process.argv.includes('--restart-focus')) {
        let tries = 0;
        let landed = false;
        const claim = async () => {
          if (!win || win.isDestroyed() || ++tries > 40) return;
          if (win.isFocused()) {
            landed = true;
            win.webContents.focus();
            setTimeout(claim, 350);
            return;
          }
          if (landed) return;
          if (win.isMinimized()) win.restore();
          const ok = await system.focusWindow(overlay.hwndOf(win)).catch(() => false);
          if (!ok && win && !win.isDestroyed()) win.focus();
          if (win && !win.isDestroyed() && win.isFocused()) {
            landed = true;
            win.webContents.focus();
          }
          setTimeout(claim, 350);
        };
        setTimeout(claim, 350);
      }
    });

    const pushState = () => win && send('window:state', { fullscreen: win.isFullScreen(), focused: win.isFocused() });
    // isFullScreen() can lag the event on Windows, so re-check shortly after.
    const pushSoon = () => {
      pushState();
      setTimeout(pushState, 250);
      setTimeout(pushState, 800);
    };
    win.on('enter-full-screen', pushSoon);
    win.on('leave-full-screen', pushSoon);
    win.on('resize', pushSoon);
    win.on('blur', () => {
      setTimeout(updatePassthroughMute, 0);
      pushState();
      schedulePause();
      updateSleep();
    });
    win.on('minimize', updateSleep);
    win.on('restore', updateSleep);
    let lastPlaytimeRefresh = 0;
    win.on('focus', () => {
      setSleep(false);
      // Said again even when nothing changed on this side, and the page
      // itself focused: coming back from a game the window can be in
      // front while the page has no input focus, and the controller
      // stays dead in the launcher until a mouse click.
      send('app:sleep', false);
      win.webContents.focus();
      updatePassthroughMute();
      pushState();
      schedulePause();
      if (Date.now() - lastPlaytimeRefresh > 30000) {
        lastPlaytimeRefresh = Date.now();
        library.refreshSteamPlaytime().catch(() => {});
      }
    });

    win.webContents.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F11') {
        const fs = !win.isFullScreen();
        win.setFullScreen(fs);
        send('window:state', { fullscreen: fs, focused: win.isFocused() });
        e.preventDefault();
      } else if (input.key === 'F12' && process.argv.includes('--dev')) {
        win.webContents.toggleDevTools();
      } else if (input.key.toLowerCase() === 'r' && input.control && process.argv.includes('--dev')) {
        win.webContents.reload();
        e.preventDefault();
      }
    });
    // Never navigate away from the app (dev reloads stay on app://ui).
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith('app://ui/')) e.preventDefault();
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => {
      win = null;
      // The overlay window keeps the app alive otherwise.
      overlay.destroy();
      app.quit();
    });
  }

  app.whenReady().then(() => {
    // Diagnosing stutters: with logs\trace-startup present, the first 30 s are
    // recorded as a Chromium trace (logs\startup-trace.json, opens in
    // chrome://tracing or Perfetto), once; the flag file is removed.
    const traceFlag = path.join(dataDir, 'logs', 'trace-startup');
    if (fs.existsSync(traceFlag)) {
      fs.rmSync(traceFlag, { force: true });
      const { contentTracing } = require('electron');
      contentTracing
        .startRecording({ included_categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'toplevel', 'blink.image_decode'], excluded_categories: ['*'] })
        .then(() => setTimeout(() => contentTracing.stopRecording(path.join(dataDir, 'logs', 'startup-trace.json')).catch(() => {}), 20000))
        .catch(() => {});
    }
    const rendererDir = path.join(__dirname, '..', 'renderer');
    // app://ui/... -> renderer files, app://art/... -> cached artwork,
    // app://avatar/... -> profile pictures
    // app://captures/... -> clips and screenshots, app://capthumbs/... -> their thumbnails
    const roots = { ui: rendererDir, art: artDir, avatar: avatarDir, sounds: packs.dir };
    const rootOf = (host) => (host === 'captures' ? obs.dir : host === 'capthumbs' ? obs.thumbDir : roots[host]);
    // Sony's files (localassets.json: the SST font, the PS5's icons, sounds and
    // pictures) are never packed into the app or kept in git: a release has
    // them in ps5assets\ next to the exe (package.json extraFiles), and a copy
    // in <data>/ps5assets/ still works.
    const localOnly = require('./localassets.json').paths;
    const isLocalOnly = (rel) => localOnly.some((p) => (p.endsWith('/') ? rel.startsWith(p) : rel === p));
    const shippedAssets = path.join(path.dirname(process.execPath), 'ps5assets');
    const dataAssets = path.join(app.getPath('userData'), 'ps5assets');
    const localAssetsFor = (rel) => (fs.existsSync(path.join(shippedAssets, rel)) ? shippedAssets : dataAssets);
    protocol.handle('app', async (req) => {
      const u = new URL(req.url);
      // Steam trailer manifests/chunks, proxied (no CORS on Steam's CDN).
      if (u.hostname === 'trailer') {
        try {
          const url = Buffer.from(u.pathname.replace(/^\/+/, ''), 'base64url').toString('utf8');
          const { bytes, mime } = await trailers.proxy(url);
          return new Response(bytes, { headers: { 'content-type': mime, 'access-control-allow-origin': '*', 'cache-control': 'no-store' } });
        } catch {
          return new Response('trailer unavailable', { status: 502 });
        }
      }
      let base = rootOf(u.hostname) || null;
      if (!base) return new Response('not found', { status: 404 });
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
      if (u.hostname === 'ui' && isLocalOnly(rel) && !fs.existsSync(path.join(base, rel))) base = localAssetsFor(rel);
      const file = path.normalize(path.join(base, rel));
      // Inside the root (also when the root is a drive like D:\).
      const inside = path.relative(base, file);
      if (!inside || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) return new Response('forbidden', { status: 403 });
      try {
        const headers = {
          'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
          'access-control-allow-origin': '*',
          'cache-control': u.hostname === 'ui' || u.hostname === 'captures' ? 'no-cache' : 'max-age=31536000',
          'accept-ranges': 'bytes',
        };
        // Byte ranges are answered here (a file:// fetch sends the whole file
        // for them): without a 206, a video counts as not seekable until it has
        // loaded completely, and jumping in a long clip snaps back to the start.
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
        if (range) {
          const { size } = await fs.promises.stat(file);
          let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2] || 0));
          let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
          if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } });
          headers['content-range'] = `bytes ${start}-${end}/${size}`;
          headers['content-length'] = String(end - start + 1);
          return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status: 206, headers });
        }
        const res = await net.fetch(pathToFileURL(file).toString());
        if (res.headers.get('content-length')) headers['content-length'] = res.headers.get('content-length');
        return new Response(res.body, { status: res.status, headers });
      } catch {
        return new Response('not found', { status: 404 });
      }
    });

    createWindow();
    system.start();
    // Right away, so the controller's one restart (see the helper's Hide) falls
    // in the boot screen. Always: when it is off this also undoes hiding left
    // over from a crash.
    if (settings.data.controllerPassthrough) {
      passthrough.starting = true;
      system.keepPadForward(true);
    }
    applyPassthrough();
    discord.start();
    setTimeout(() => steamFriends.start(), 4000);
    updater.start();
    overlay.create();
    monitor.start();
    setTimeout(() => downloads.start().catch((err) => console.warn('[downloads]', err)), 2500);
    setTimeout(() => epicDownloads.start(), 2500);
    applyHotkey();
    applyCaptureButton();
    obs.onSettings().catch(() => {});

    if (settings.data.rescanOnStartup || libStore.data.games.length === 0) {
      setTimeout(() => library.scan({ silent: true }).then(() => library.refreshSteamPlaytime()).catch(console.error), 1800);
    } else {
      const pending = library.games.filter((g) => g.metaStatus === 'pending');
      if (pending.length) setTimeout(() => library.fetchMetadata(pending), 1800);
    }
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());

  let obsClosed = false;
  app.on('before-quit', (e) => {
    if (pausedPid) system.request('resume', { pid: pausedPid }).catch(() => {});
    performance?.restorePowerNow().catch(() => {});
    // Close OBS cleanly first (it was started by the launcher, in the tray).
    // That can take a while (giving OBS its own profile and scenes back, then
    // waiting for it to exit), so the launcher is gone from the screen at once
    // and the clean-up gets 8 s at most: before, the window stayed up during
    // it and Exit looked like it had to be chosen twice.
    if (!obsClosed && obs.ws) {
      e.preventDefault();
      obsClosed = true;
      if (win && !win.isDestroyed()) win.hide();
      if (overlay.win && !overlay.win.isDestroyed()) overlay.win.hide();
      Promise.race([obs.shutdown().catch(() => {}), new Promise((r) => setTimeout(r, 8000))]).finally(() => app.quit());
    }
  });

  app.on('window-all-closed', () => {
    monitor.stop();
    downloads.stop();
    epicDownloads.stop();
    system.stop();
    discord.close();
    // The Discord opened for Friends and Messages does not outlive the
    // launcher either (only ours; the user's own is left alone).
    discord.closeOwnedApp().catch(() => {});
    steamFriends.stop();
    achievements.stop();
    updater.stop();
    settings.saveNow();
    libStore.saveNow();
    app.quit();
  });

  /* ---------------------------------------------------------------- */
  /* IPC                                                              */
  /* ---------------------------------------------------------------- */

  // Signing out of Friends and Messages: erase that page's session.
  ipcMain.handle('web:clearSession', async (_e, partition) => {
    if (!['persist:discordchat', 'persist:steamchat'].includes(partition)) return false;
    const ses = session.fromPartition(partition);
    await ses.clearStorageData();
    await ses.clearCache();
    return true;
  });

  ipcMain.handle('state:get', () => ({
    window: win ? { fullscreen: win.isFullScreen(), focused: win.isFocused() } : null,
    settings: settings.data,
    games: library.games,
    running: monitor.list(),
    info: {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: `${process.platform} ${process.getSystemVersion()}`,
      dataDir,
      sgdb: !!sgdb.keyFor(settings.data.sgdbKey),
      steam: library.steamInfo,
      epic: library.epicFound,
      xbox: library.xboxFound,
      ubisoft: library.ubisoftFound,
      excluded: libStore.data.excluded.length,
    },
  }));

  ipcMain.handle('gpu:getPreference', () => gpuPreference());
  ipcMain.handle('gpu:setPreference', (_e, preference) => gpuPreference(preference));

  ipcMain.handle('settings:set', async (e, patch) => {
    const s = settings.data;
    const prev = { ...s };
    Object.assign(s, patch);
    settings.saveNow();
    // Keep the other window (launcher <-> overlay) in sync.
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.webContents !== e.sender && !w.isDestroyed()) w.webContents.send('settings:changed', s);
    }
    if ('overlayHotkey' in patch) applyHotkey();
    if ('pauseGames' in patch || 'freezeGameOnQuickMenu' in patch) schedulePause();
    if (Object.keys(patch).some((k) => k.startsWith('performance'))) performance?.reconcile();
    if (Object.keys(patch).some((k) => k.startsWith('capture'))) {
      obs.onSettings().catch(() => {});
      applyCaptureButton();
    }
    if ('controllerPassthrough' in patch) applyPassthrough();
    else if ('passthroughEmulation' in patch) applyEmulation();
    if ('padRateUsb' in patch || 'padRateBt' in patch) {
      const rate = { usb: Number(s.padRateUsb) || 0, bt: Number(s.padRateBt) || 0 };
      if (system.passthroughArgs) Object.assign(system.passthroughArgs, { rateUsb: rate.usb, rateBt: rate.bt });
      system.request('passthroughRate', rate).catch(() => {});
    }

    if ('fullscreen' in patch && win) {
      win.setFullScreen(!!patch.fullscreen);
      send('window:state', { fullscreen: !!patch.fullscreen, focused: win.isFocused() });
    }
    if ('launchAtStartup' in patch) {
      try {
        const opts = { openAtLogin: !!patch.launchAtStartup };
        // When running from source, start Electron with this app's folder.
        if (!app.isPackaged) Object.assign(opts, { path: process.execPath, args: [path.resolve(app.getAppPath())] });
        app.setLoginItemSettings(opts);
      } catch {}
    }
    const rescanKeys = ['scanSteam', 'scanEpic', 'scanXbox', 'scanUbisoft', 'scanGog', 'steamOwned', 'epicOwned'];
    if (rescanKeys.some((k) => k in patch && patch[k] !== prev[k])) library.scan({ silent: true });
    return s;
  });

  ipcMain.handle('info:get', () => ({
    sgdb: !!sgdb.keyFor(settings.data.sgdbKey),
    steam: library.steamInfo,
    epic: library.epicFound,
    xbox: library.xboxFound,
    ubisoft: library.ubisoftFound,
    excluded: libStore.data.excluded.length,
  }));

  ipcMain.handle('library:scan', () => library.scan({ silent: false }));
  ipcMain.handle('library:refreshAll', () => library.fetchMetadata(library.games.slice(), { force: true }));

  // Paths come from the launcher's own file browser (renderer/js/ui/filebrowser.js).
  ipcMain.handle('library:addFolder', async (_e, picked) => {
    if ((await files.kind(picked)) !== 'dir') return null;
    const folder = path.resolve(picked);
    const s = settings.data;
    if (!s.folders.includes(folder)) s.folders.push(folder);
    settings.saveNow();
    send('settings:changed', s);
    library.scan({ silent: false });
    return folder;
  });

  ipcMain.handle('library:removeFolder', async (_e, folder) => {
    const s = settings.data;
    s.folders = s.folders.filter((f) => f !== folder);
    settings.saveNow();
    send('settings:changed', s);
    await library.scan({ silent: true });
    return s.folders;
  });

  ipcMain.handle('library:import', (_e, paths) => library.importPaths(Array.isArray(paths) ? paths : []));
  ipcMain.handle('library:addFiles', (_e, paths) => library.importPaths((Array.isArray(paths) ? paths : []).filter((p) => /\.(lnk|url|exe|bat|cmd)$/i.test(String(p)))));
  ipcMain.handle('library:restoreExcluded', async () => {
    const n = library.restoreExcluded();
    await library.scan({ silent: true });
    return n;
  });
  ipcMain.handle('library:reset', () => library.reset());

  ipcMain.handle('game:update', (_e, id, patch) => {
    const r = library.update(id, patch || {});
    // Switching a running game to / from the real controller (or its kind of
    // virtual controller) applies right away.
    if (patch && 'controllerMode' in patch && settings.data.controllerPassthrough) applyPassthrough(false);
    else if (patch && 'padEmulation' in patch) applyEmulation();
    return r;
  });
  ipcMain.handle('game:remove', (_e, id) => library.remove(id));
  ipcMain.handle('game:refreshArt', (_e, id) => {
    const g = library.find(id);
    return g ? library.fetchMetadata([g], { force: true }) : null;
  });
  ipcMain.handle('game:refreshInfo', (_e, id) => {
    const g = library.find(id);
    if (!g) return null;
    g.noSteamMatch = false;
    if (g.source !== 'steam') g.steamAppId = null;
    return library.fetchMetadata([g], { force: true });
  });
  ipcMain.handle('game:setMatch', (_e, id, appid) => library.setMatch(id, appid));
  // Game theme music (main/thememusic.js, from YouTube with yt-dlp): what
  // plays for a game, its audio, and videos to choose from in Options › Theme Music.
  ipcMain.handle('theme:find', async (_e, id) => {
    const tr = await themeMusic.find(library.find(id)).catch(() => null);
    return tr && { key: tr.key, source: tr.source, title: tr.title, channel: tr.channel };
  });
  ipcMain.handle('theme:audio', async (_e, id) => themeMusic.audio(await themeMusic.find(library.find(id))));
  ipcMain.handle('theme:candidates', (_e, term, isGame) => themeMusic.candidates(String(term || '').slice(0, 200), !!isGame));
  ipcMain.handle('theme:trackAudio', (_e, track) => {
    const c = themeChoice({ ...track, mode: 'track' });
    return c ? themeMusic.audio(c, { preview: true }) : null;
  });
  ipcMain.handle('theme:cacheSize', () => themeMusic.cacheSize());
  ipcMain.handle('theme:clearCache', () => themeMusic.clearCache());
  // Every installed game's theme, ahead of time (Settings › Sound › Game Theme Music).
  ipcMain.handle('theme:fetchAll', () => themeMusic.fetchAll(library.games.filter((g) => g.installed !== false && g.category !== 'media')));
  ipcMain.handle('theme:fetchState', () => ({ ...themeMusic.fetch }));
  ipcMain.handle('theme:stopFetch', () => themeMusic.stopFetch());
  ipcMain.handle('ytdlp:state', () => ytdlp.state());
  ipcMain.handle('ytdlp:install', async () => {
    await ytdlp.install();
    return ytdlp.state();
  });
  ipcMain.handle('ytdlp:remove', async () => {
    await ytdlp.remove();
    return ytdlp.state();
  });
  ipcMain.handle('sgdb:search', (_e, term) => sgdb.search(settings.data.sgdbKey, term));
  ipcMain.handle('sgdb:list', (_e, gameId, kind, page) => sgdb.list(settings.data.sgdbKey, gameId, kind, page));
  ipcMain.handle('sgdb:apply', (_e, id, kind, artworkId) => library.setSteamGridDBArt(id, kind, artworkId));
  // The user's own Home background (Appearance), as in src-tauri/src/ipc.rs.
  const bgDir = path.join(artDir, 'theme-background');
  ipcMain.handle('background:fromFile', async (_e, src) => {
    if (!/\.(png|jpe?g|webp|gif)$/i.test(String(src)) || (await files.kind(src)) !== 'file') return null;
    const name = `${Date.now().toString(36)}${path.extname(src).toLowerCase()}`;
    await fs.promises.mkdir(bgDir, { recursive: true });
    await fs.promises.copyFile(src, path.join(bgDir, name));
    return { url: `app://art/theme-background/${name}`, name: path.basename(src) };
  });
  // A library game's cached background art as the Home background: copied
  // out of the artwork cache, like profile:pickArt. Plain file name only.
  ipcMain.handle('background:fromArt', async (_e, gameId, file) => {
    const dir = String(gameId || '').replace(/[^a-z0-9_-]/gi, '_');
    const base = path.basename(String(file || ''));
    if (!dir || base !== String(file || '') || !/\.(png|jpe?g|webp|gif)$/i.test(base)) return null;
    const src = path.join(artDir, dir, base);
    if ((await files.kind(src)) !== 'file') return null;
    const name = `${Date.now().toString(36)}${path.extname(base).toLowerCase()}`;
    await fs.promises.mkdir(bgDir, { recursive: true });
    await fs.promises.copyFile(src, path.join(bgDir, name));
    return { url: `app://art/theme-background/${name}` };
  });
  ipcMain.handle('background:fromSgdb', async (_e, artworkId, kind) => {
    const url = await sgdb.artwork(settings.data.sgdbKey, kind === 'grid' ? 'grid' : 'hero', artworkId);
    await fs.promises.mkdir(bgDir, { recursive: true });
    const name = await downloadArt([url], path.join(bgDir, `sgdb-${Date.now()}`));
    if (!name) throw new Error('The artwork could not be downloaded. Please try again.');
    return { url: `app://art/theme-background/${name}` };
  });
  ipcMain.handle('background:fromSteam', async (_e, appid) => {
    // Official Steam art (see ipc.rs): URLs built here from the appid.
    if (!/^\d+$/.test(String(appid || ''))) throw new Error('The artwork could not be downloaded. Please try again.');
    const base = `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}`;
    await fs.promises.mkdir(bgDir, { recursive: true });
    const name = await downloadArt(
      [`${base}/library_hero_2x.jpg`, `${base}/library_hero.jpg`, `${base}/header.jpg`],
      path.join(bgDir, `steam-${Date.now()}`),
    );
    if (!name) throw new Error('The artwork could not be downloaded. Please try again.');
    return { url: `app://art/theme-background/${name}` };
  });
  ipcMain.handle('background:remove', async (_e, url) => {
    const m = /^app:\/\/art\/theme-background\/([\w.-]+)$/.exec(String(url || ''));
    if (m) await fs.promises.rm(path.join(bgDir, m[1]), { force: true }).catch(() => {});
  });
  const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
  ipcMain.handle('game:customArt', async (_e, id, kind, file) => {
    if (!IMAGE.test(String(file)) || (await files.kind(file)) !== 'file') return null;
    return library.setCustomArt(id, kind, file);
  });
  // Profile pictures are copied into the data folder under a new name, so
  // replacing one never shows a stale cached image.
  ipcMain.handle('profile:pickImage', async (_e, src) => {
    if (!IMAGE.test(String(src)) || (await files.kind(src)) !== 'file') return null;
    const name = `${Date.now().toString(36)}${path.extname(src).toLowerCase()}`;
    await fs.promises.mkdir(avatarDir, { recursive: true });
    await fs.promises.copyFile(src, path.join(avatarDir, name));
    return `app://avatar/${name}`;
  });
  // A library game's cached artwork as the profile picture: copied out of
  // the artwork cache into the profile folder, so it survives the game or
  // its art leaving. Only a plain file name inside that game's art folder.
  ipcMain.handle('profile:pickArt', async (_e, gameId, file) => {
    const dir = String(gameId || '').replace(/[^a-z0-9_-]/gi, '_');
    const base = path.basename(String(file || ''));
    if (!dir || base !== String(file || '') || !IMAGE.test(base)) return null;
    const src = path.join(artDir, dir, base);
    if ((await files.kind(src)) !== 'file') return null;
    const name = `${Date.now().toString(36)}${path.extname(base).toLowerCase()}`;
    await fs.promises.mkdir(avatarDir, { recursive: true });
    await fs.promises.copyFile(src, path.join(avatarDir, name));
    return `app://avatar/${name}`;
  });
  ipcMain.handle('avatar:saveModel', async (_e, data) => {
    const buf = Buffer.from(String(data || ''), 'base64');
    if (buf.length < 20 || buf.length > 18000000 || buf.toString('ascii', 0, 4) !== 'glTF') throw new Error('Not a GLB model');
    const name = `avatar-${Date.now().toString(36)}.glb`;
    await fs.promises.mkdir(avatarDir, { recursive: true });
    await fs.promises.writeFile(path.join(avatarDir, name), buf);
    return `app://avatar/${name}`;
  });
  // The stock action model (V41), mirroring avatar:exportStock in
  // src-tauri/src/ipc.rs: the native 360sona exporter beside the app
  // exports this figure with kick/drive/punch and friends (9 clips is
  // the export's cap), verified in the file and retried when only the
  // base clip landed. No exporter or no connection: null.
  ipcMain.handle('avatar:exportStock', async (_e, manifest) => {
    const raw = Buffer.from(String(manifest || ''), 'base64');
    if (raw.length !== 1000) return null;
    const sdk = path.join(path.dirname(process.execPath), 'sona-sdk');
    const tool = path.join(sdk, 'bin', 'sona.exe');
    if (!fs.existsSync(tool) || !fs.existsSync(path.join(sdk, 'sona-licence.json'))) return null;
    await fs.promises.mkdir(avatarDir, { recursive: true });
    const tmp = path.join(avatarDir, `.stock-export-${Date.now().toString(36)}`);
    await fs.promises.mkdir(tmp, { recursive: true });
    try {
      const manifestFile = path.join(tmp, 'manifest.txt');
      await fs.promises.writeFile(manifestFile, String(manifest));
      const clips = 'stand_0,kick,drive,punch,baseball_swing,swim,crawl,jump,sit';
      for (let i = 0; i < 4; i++) {
        const outFile = path.join(tmp, 'stock.glb');
        const ok = await new Promise((res) =>
          execFile(tool, ['export', 'glb', manifestFile, '-o', outFile, '--rigged', '--clips', clips, '--gate', '--json'], {
            windowsHide: true,
            timeout: 180000,
            cwd: tmp,
            env: { ...process.env, SONA_SDK: sdk, SONA_SERVER: 'https://360sona.com' },
          }, (err) => res(!err))
        );
        if (!ok) continue;
        const bytes = await fs.promises.readFile(outFile).catch(() => null);
        if (bytes && bytes.length > 20 && bytes.toString('ascii', 0, 4) === 'glTF' && bytes.includes('"kick"') && bytes.includes('"drive"')) {
          const name = `avatar-stock-${Date.now().toString(36)}.glb`;
          await fs.promises.writeFile(path.join(avatarDir, name), bytes);
          return `app://avatar/${name}`;
        }
      }
      return null;
    } finally {
      await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  });
  ipcMain.handle('profile:removeImage', async (_e, url) => {
    const m = /^app:\/\/avatar\/([\w.-]+)$/.exec(String(url || ''));
    if (m) await fs.promises.rm(path.join(avatarDir, m[1]), { force: true }).catch(() => {});
  });
  // Where a game is on disk, for the file browser: its folder, with its file picked out.
  ipcMain.handle('game:location', (_e, id) => {
    const g = library.find(id);
    if (!g) return null;
    if (g.source === 'steam' && g.installDir && fs.existsSync(g.installDir)) return { dir: g.installDir, file: null };
    const target = g.path || g.exe || g.installDir;
    if (target && fs.existsSync(target)) return fs.statSync(target).isDirectory() ? { dir: target, file: null } : { dir: path.dirname(target), file: path.basename(target) };
    if (g.installDir && fs.existsSync(g.installDir)) return { dir: g.installDir, file: null };
    return null;
  });

  /* ---- The launcher's file browser (main/files.js) ---------------- */
  ipcMain.handle('fs:list', (_e, dir, opts) => files.list(dir, opts || {}));
  ipcMain.handle('fs:places', async () => files.places(await storage.drives().catch(() => [])));
  ipcMain.handle('fs:icon', (_e, file) => files.iconOf(String(file || '')));
  ipcMain.handle('fs:mkdir', (_e, dir, name) => files.mkdir(dir, name));
  ipcMain.handle('fs:kind', (_e, p) => files.kind(p));
  // The way out to Windows: the item in File Explorer, or a file opened with its program.
  ipcMain.handle('fs:showInExplorer', async (_e, p) => {
    const k = await files.kind(p);
    if (k === 'file') shell.showItemInFolder(path.resolve(p));
    else if (k === 'dir') await shell.openPath(path.resolve(p));
  });
  ipcMain.handle('fs:open', async (_e, p) => ((await files.kind(p)) === 'file' ? shell.openPath(path.resolve(p)) : 'not a file'));

  /* Managing files (Settings › Storage › Files): move, delete to the
     count what is inside a folder (delete is permanent; a replaced file
     still goes to the Recycle Bin). Mirror of files.rs in the
     Rust build — keep the two in step. A path is 'free', 'warn' (inside a
     system folder: only with the renderer's extra warning confirmed) or
     'refuse' (Windows' core, a drive or profile root, the launcher's own
     folder and data). */
  const fsNorm = (p) => path.resolve(String(p || '')).replace(/\//g, '\\').toLowerCase();
  const fsInside = (p, root) => {
    const r = fsNorm(root).replace(/\\+$/, '');
    return p === r || p.startsWith(`${r}\\`);
  };
  function fsProtection(p, dest) {
    const n = fsNorm(p);
    const segs = n.replace(/\\+$/, '').split('\\').filter(Boolean);
    if (segs.length <= 1 || (n.startsWith('\\\\') && segs.length <= 2)) return dest ? 'free' : 'refuse';
    if (fsInside(n, dataDir) || fsInside(n, path.dirname(process.execPath))) return 'refuse';
    for (const root of [process.env.SystemRoot, process.env.WINDIR]) {
      if (root && fsInside(n, root)) {
        const rest = n.slice(fsNorm(root).replace(/\\+$/, '').length).split('\\').filter(Boolean);
        return !rest.length || ['system32', 'syswow64', 'winsxs', 'system', 'inf'].includes(rest[0]) ? 'refuse' : 'warn';
      }
    }
    if (segs.length >= 2 && segs[0].endsWith(':')) {
      if (segs[1] === 'windows') return segs.length === 2 || ['system32', 'syswow64', 'winsxs', 'system', 'inf'].includes(segs[2]) ? 'refuse' : 'warn';
      if (['program files', 'program files (x86)', 'programdata'].includes(segs[1])) return segs.length === 2 && !dest ? 'refuse' : 'warn';
      if (segs[1] === 'users' && !dest && segs.length <= 3) return 'refuse';
      if (['$recycle.bin', 'system volume information', 'recovery'].includes(segs[1])) return 'refuse';
    }
    return 'free';
  }
  function fsCheck(p, dest, confirmedSystem) {
    const level = fsProtection(p, dest);
    if (level === 'refuse') throw new Error('This is a protected system or launcher location, so the launcher won’t move or delete it.');
    if (level === 'warn' && !confirmedSystem) throw new Error('This is inside a system folder, so it needs the extra warning confirmed first.');
  }
  async function fsTrash(p) {
    try {
      await shell.trashItem(p);
    } catch {
      throw new Error('Windows couldn’t move it to the Recycle Bin. It may be in use, or need administrator permission.');
    }
    if (fs.existsSync(p)) throw new Error('Windows couldn’t move it to the Recycle Bin. It may be in use, or need administrator permission.');
  }
  ipcMain.handle('fs:count', async (_e, p) => {
    let total = 0;
    const stack = [path.resolve(String(p || ''))];
    while (stack.length && total < 1000000) {
      const cur = stack.pop();
      let names;
      try {
        names = await fs.promises.readdir(cur);
      } catch {
        continue;
      }
      for (const name of names) {
        total += 1;
        const full = path.join(cur, name);
        const st = await fs.promises.lstat(full).catch(() => null);
        if (st && st.isDirectory()) stack.push(full);
      }
    }
    return total;
  });
  // Delete for good — no Recycle Bin (confirmed in the renderer, said
  // plainly there). Protections still apply; a link removes only itself.
  // Mirror of files.rs delete().
  ipcMain.handle('fs:delete', async (_e, p, opts) => {
    const target = path.resolve(String(p || ''));
    const st = await fs.promises.lstat(target).catch(() => null);
    if (!st) throw new Error('This file or folder isn’t there any more.');
    fsCheck(target, false, !!(opts && opts.confirmedSystem));
    const remove = async () => {
      if (st.isSymbolicLink()) {
        const real = await fs.promises.stat(target).catch(() => null);
        if (real && real.isDirectory()) await fs.promises.rmdir(target);
        else await fs.promises.unlink(target);
      } else {
        await fs.promises.rm(target, { recursive: true });
      }
    };
    try {
      await remove();
    } catch {
      // Read-only files (game folders are full of them): clear and retry.
      const clear = async (cur) => {
        const m = await fs.promises.lstat(cur).catch(() => null);
        if (!m) return;
        await fs.promises.chmod(cur, 0o666).catch(() => {});
        if (m.isDirectory() && !m.isSymbolicLink()) {
          for (const n of await fs.promises.readdir(cur).catch(() => [])) await clear(path.join(cur, n));
        }
      };
      await clear(target);
      try {
        await remove();
      } catch {
        throw new Error('Windows couldn’t delete it. It may be in use, or need administrator permission.');
      }
    }
    if (fs.existsSync(target)) throw new Error('Windows couldn’t delete it. It may be in use, or need administrator permission.');
    return true;
  });
  ipcMain.handle('fs:move', async (_e, src, destDir, opts) => {
    const from = path.resolve(String(src || ''));
    const into = path.resolve(String(destDir || ''));
    const st = await fs.promises.lstat(from).catch(() => null);
    if (!st) throw new Error('This file or folder isn’t there any more.');
    if ((await files.kind(into)) !== 'dir') throw new Error('The destination folder isn’t there any more.');
    const confirmed = !!(opts && opts.confirmedSystem);
    fsCheck(from, false, confirmed);
    fsCheck(into, true, confirmed);
    const dest = path.join(into, path.basename(from));
    if (fsNorm(dest) === fsNorm(from)) throw new Error('It is already in that folder.');
    if (st.isDirectory() && fsInside(fsNorm(into), from)) throw new Error('A folder can’t be moved into itself.');
    const existing = await fs.promises.lstat(dest).catch(() => null);
    if (existing) {
      if (!(opts && opts.overwrite)) throw new Error('A file or folder with that name is already there.');
      if (existing.isDirectory() || st.isDirectory()) throw new Error('A folder with that name is already there, so it can’t be replaced.');
      await fsTrash(dest);
    }
    try {
      await fs.promises.rename(from, dest);
    } catch (err) {
      if (err.code !== 'EXDEV') {
        throw new Error(
          err.code === 'EPERM' || err.code === 'EACCES'
            ? 'Windows wouldn’t allow it. The file may be in use, or need administrator permission.'
            : 'Windows couldn’t move it. It may be in use.'
        );
      }
      // Another drive: copy, then the original goes.
      try {
        await fs.promises.cp(from, dest, { recursive: true, dereference: true, errorOnExist: true });
      } catch {
        await fs.promises.rm(dest, { recursive: true, force: true }).catch(() => {});
        throw new Error('Windows couldn’t copy it. It may be in use, or the destination may be full.');
      }
      try {
        await fs.promises.rm(from, { recursive: true });
      } catch {
        throw new Error('It was copied, but the original couldn’t be removed, so both are there now.');
      }
    }
    return dest;
  });

  // Copy into a folder, original untouched; same protections and overwrite
  // rules as fs:move. destName lets a copy land beside its original.
  ipcMain.handle('fs:copy', async (_e, src, destDir, opts) => {
    const from = path.resolve(String(src || ''));
    const into = path.resolve(String(destDir || ''));
    const st = await fs.promises.lstat(from).catch(() => null);
    if (!st) throw new Error('This file or folder isn’t there any more.');
    if ((await files.kind(into)) !== 'dir') throw new Error('The destination folder isn’t there any more.');
    const confirmed = !!(opts && opts.confirmedSystem);
    fsCheck(from, false, confirmed);
    fsCheck(into, true, confirmed);
    const wanted = opts && typeof opts.destName === 'string' && opts.destName && !/[\\/:]/.test(opts.destName) ? opts.destName : path.basename(from);
    const dest = path.join(into, wanted);
    if (fsNorm(dest) === fsNorm(from)) throw new Error('It is already in that folder.');
    if (st.isDirectory() && fsInside(fsNorm(into), from)) throw new Error('A folder can’t be copied into itself.');
    const existing = await fs.promises.lstat(dest).catch(() => null);
    if (existing) {
      if (!(opts && opts.overwrite)) throw new Error('A file or folder with that name is already there.');
      if (existing.isDirectory() || st.isDirectory()) throw new Error('A folder with that name is already there, so it can’t be replaced.');
      await fsTrash(dest);
    }
    try {
      await fs.promises.cp(from, dest, { recursive: true, dereference: true, errorOnExist: true });
    } catch {
      await fs.promises.rm(dest, { recursive: true, force: true }).catch(() => {});
      throw new Error('Windows couldn’t copy it. It may be in use, or the destination may be full.');
    }
    return dest;
  });

  /* ---- Emulators (main/emulators.js) ------------------------------ */
  // Each console's emulator (emulators.PLATFORMS: Switch, Switch 2), null when not set.
  async function emulatorInfo() {
    const out = {};
    for (const platform of emulators.PLATFORMS) {
      const conf = (settings.data.emulators || {})[platform];
      if (!conf || !conf.exe) {
        out[platform] = null;
        continue;
      }
      const info = await emulators.detectSwitch(conf.exe);
      const count = library.games.filter((g) => g.source === 'emulator' && g.platform === platform).length;
      out[platform] = { ...info, fullscreen: conf.fullscreen !== false, count, players: conf.players || [] };
    }
    return out;
  }
  ipcMain.handle('emulators:info', () => emulatorInfo());
  // The controllers connected now, for the players' choices.
  ipcMain.handle('emulators:pads', async () => emulators.describePads(await system.request('gamepads', {}, 4000).catch(() => [])));

  /**
   * Right before a Switch game starts: the players get the controllers chosen
   * in Settings › Library › Emulators, as the emulator will see them (with
   * controller passthrough, the launcher's virtual pads). Returns a note for
   * players whose controller isn't there.
   */
  async function applySwitchPlayers(g) {
    const conf = (settings.data.emulators || {})[g.platform];
    if (!conf || !conf.exe) return null;
    const wanted = (conf && conf.players) || [];
    if (!wanted.some(Boolean)) return null;
    const info = await emulators.detectSwitch(conf.exe);
    if (!info.userDir) return null;
    // Running already: it would write its own settings back over these when it closes.
    const running = await new Promise((res) => execFile('tasklist', ['/FI', `IMAGENAME eq ${path.basename(conf.exe)}`, '/NH'], { windowsHide: true }, (err, out) => res(!err && out.toLowerCase().includes(path.basename(conf.exe).toLowerCase()))));
    if (running) return 'The emulator was already open, so its players weren’t changed.';
    const pads = emulators.describePads(await system.request('gamepads', {}, 4000).catch(() => []));
    const pass = settings.data.controllerPassthrough && passthrough.enabled && g.controllerMode !== 'real' ? { emulation: emulationFor() } : null;
    const players = {};
    const ports = new Map();
    const missing = [];
    wanted.forEach((w, n) => {
      if (!w) return;
      if (w === 'off') {
        players[n] = 'off';
        return;
      }
      const pad = pads.find((p) => p.id === w.id);
      if (!pad) return missing.push(n + 1);
      const guid = emulators.edenGuid(pad, pass);
      const port = ports.get(guid) || 0;
      ports.set(guid, port + 1);
      players[n] = { guid, port };
    });
    await emulators.writeSwitchPlayers(info.userDir, players);
    return missing.length ? 'A player’s controller isn’t connected, so the emulator’s own setting is used for that player.' : null;
  }
  // Set (or change) an emulator: checked first, then its games are scanned in.
  ipcMain.handle('emulators:set', async (_e, platform, conf) => {
    if (!emulators.PLATFORMS.includes(platform) || !conf) return emulatorInfo();
    const cur = (settings.data.emulators || {})[platform] || {};
    const next = {
      ...cur,
      exe: conf.exe !== undefined ? String(conf.exe || '') : cur.exe,
      fullscreen: conf.fullscreen !== undefined ? !!conf.fullscreen : cur.fullscreen !== false,
    };
    // Players 1-8: null (as the emulator has it), 'off' or { id, name } of a controller.
    if (Array.isArray(conf.players)) {
      next.players = Array.from({ length: 8 }, (_, i) => {
        const p = conf.players[i];
        return p === 'off' ? 'off' : p && p.id ? { id: String(p.id), name: String(p.name || '') } : null;
      });
    }
    if (conf.players !== undefined && conf.exe === undefined && conf.fullscreen === undefined) {
      settings.data.emulators = { ...(settings.data.emulators || {}), [platform]: next };
      settings.saveNow();
      send('settings:changed', settings.data);
      return emulatorInfo();
    }
    if (conf.exe !== undefined) {
      const info = await emulators.detectSwitch(next.exe);
      if (!info.userDir) return { [platform]: { ...info, count: 0 }, rejected: true };
    }
    settings.data.emulators = { ...(settings.data.emulators || {}), [platform]: next };
    settings.saveNow();
    send('settings:changed', settings.data);
    await library.scan({ silent: conf.exe === undefined });
    return emulatorInfo();
  });
  ipcMain.handle('emulators:remove', async (_e, platform) => {
    const all = { ...(settings.data.emulators || {}) };
    delete all[platform];
    settings.data.emulators = all;
    settings.saveNow();
    send('settings:changed', settings.data);
    await library.scan({ silent: true });
    return emulatorInfo();
  });

  ipcMain.handle('performance:prepare', (_e, id) => performance.prepare(id));
  ipcMain.handle('stores:close', () => stores.closeStores());
  ipcMain.handle('stores:closeUnused', (_e, keep, protectedStores) => stores.closeStoresExcept(keep, protectedStores));

  ipcMain.handle('game:launch', async (_e, id) => {
    const g = library.find(id);
    if (!g) throw new Error('Game not found');
    // Already running: bring it back instead of starting a second copy.
    if (monitor.get(id)) return continueGame(id);
    const isApp = monitor.isApp(id);
    monitor.noteLaunch(id);
    if (!isApp) {
      launchingPad = { id, until: Date.now() + 90000 };
      applyEmulation();
    }
    if (g.source === 'emulator' && emulators.PLATFORMS.includes(g.platform)) {
      const note = await applySwitchPlayers(g).catch((err) => (console.warn('[switch players]', err), 'The emulator’s players couldn’t be set up.'));
      if (note) send('notify', { title: g.name, body: note, icon: 'gamepad', kind: 'game', gameId: g.id });
    }
    if (!isApp) setTimeout(applyEmulation, 91000); // it never showed up: back to the usual controller
    const s = settings.data;
    // Play time, "running" state and returning to the launcher are handled by
    // the game monitor, which also sees games started through Steam / Epic.
    let result;
    try {
      result = await launchGame(g, () => monitor.poke(300), { system, preferDirect: !!s.preferDirect });
    } catch (err) {
      monitor.forgetLaunch(id);
      if (launchingPad?.id === id) launchingPad = null;
      applyEmulation();
      throw err;
    }
    const started = library.find(id);
    if (started) {
      started.lastPlayed = Date.now();
      started.launchCount = (started.launchCount || 0) + 1;
      library.save();
    }
    monitor.poke(300);
    if (isApp) {
      send('game:started', { id, app: true });
      return result;
    }
    whenGameShows(id, () => {
      send('game:started', { id });
      if (!win) return;
      if (s.onLaunch === 'minimize') win.minimize();
      else if (s.onLaunch === 'close') app.quit();
    });
    return result;
  });

  /* Minimizing (or quitting) waits until the game is actually on screen, so
     the launcher never drops to the desktop while a game is still loading.
     Multiplayer games often show a small anti-cheat window first (Easy
     Anti-Cheat, EA Javelin, BattlEye); those don't count. A game window
     counts once it covers a good part of its screen, or has been up at a
     normal size for a while. Meanwhile the launcher's Starting… screen stays
     on top, so the anti-cheat splash opens behind it and is never seen. */
  const BOOTSTRAP = /easyanticheat|^eac|eac_|_eac|start_protected_game|eaanticheat|anticheat|battleye|_be$|^be(service|_)|gamelaunchhelper|crashreport|splash/i;
  let launchWatch = 0;
  let launchWatchId = null; // the game being watched
  let launchEndedAt = 0; // it exited while still starting (a crash, or a launcher process handing over)
  let coverOn = false;
  function setCover(on) {
    if (!win || win.isDestroyed() || on === coverOn) return;
    coverOn = on;
    if (on) {
      if (!win.isVisible() || win.isMinimized()) return;
      win.setAlwaysOnTop(true, 'screen-saver');
      win.moveTop();
    } else win.setAlwaysOnTop(false);
  }
  function stopWatch() {
    launchWatch++;
    launchWatchId = null;
    setCover(false);
  }
  ipcMain.handle('game:launchCancel', () => stopWatch());

  function whenGameShows(id, then) {
    const token = ++launchWatch;
    launchWatchId = id;
    launchEndedAt = 0;
    const t0 = Date.now();
    const g = library.find(id) || {};
    const exe = g.exe || (g.launch && g.launch.type === 'exe' ? g.launch.target : null);
    const dirs = [g.installDir, ...(g.altDirs || [])].filter(Boolean);
    if (!dirs.length && exe) dirs.push(path.dirname(exe));
    const firstSeen = new Map(); // hwnd -> time first seen
    let bigSince = 0;
    let foreignSince = 0;
    let awaySince = 0;
    setCover(true);
    const finish = (gaveUp, hwnd) => {
      if (token !== launchWatch) return;
      stopWatch();
      if (hwnd) system.focusWindow(hwnd);
      if (gaveUp) send('game:started', { id, gaveUp: true });
      else then();
    };
    const step = async () => {
      if (token !== launchWatch || !win || win.isDestroyed()) return;
      const now = Date.now();
      if (now - t0 > 180000) return finish(true); // never showed up: leave the launcher alone
      if (launchEndedAt && !monitor.get(id) && now - launchEndedAt > 15000) return finish(true); // it quit and didn't come back
      if (now - t0 > 90000) setCover(false);
      const focused = win.isFocused() && !win.isMinimized();
      awaySince = focused ? 0 : awaySince || now;
      const fg = await system.foreground();
      let game = null;
      if (dirs.length) {
        const wins = await system.request('dirWindows', { dirs }, 4000).catch(() => []);
        const real = (wins || []).filter((w) => !BOOTSTRAP.test(w.name) && w.w >= 320 && w.h >= 200);
        for (const w of real) if (!firstSeen.has(w.hwnd)) firstSeen.set(w.hwnd, now);
        const big = real.find((w) => w.w * w.h >= 0.35 * (w.mw || 1920) * (w.mh || 1080));
        bigSince = big ? bigSince || now : 0;
        // A big window that stays for a moment, or a normal-sized one that stays a while (windowed games).
        if (big && now - bigSince >= 900) game = big;
        else game = real.find((w) => now - firstSeen.get(w.hwnd) >= 8000 && w.w >= 640 && w.h >= 360) || null;
        // Something outside the game is asking for attention (a store sign-in,
        // an update, an anti-cheat error): stop covering it.
        const ours = fg && win && Number(fg.hwnd) === Number(overlay.hwndOf(win));
        const foreign = fg && !ours && !game && !BOOTSTRAP.test(fg.name || '') && fg.w >= 300 && fg.h >= 200;
        foreignSince = foreign ? foreignSince || now : 0;
        if (foreignSince && now - foreignSince > 3000) setCover(false);
      } else if (awaySince && now - awaySince > 5000) {
        // Nothing to look for (some store apps): something else has been in
        // front for a while, so that is the game.
        return finish(false);
      }
      if (token !== launchWatch) return;
      if (game) return finish(false, game.hwnd);
      monitor.poke(0);
      setTimeout(step, 450);
    };
    setTimeout(step, 600);
  }

  // In-game overlay
  ipcMain.handle('overlay:closed', () => overlay.hideNow());
  ipcMain.handle('overlay:opened', () => { if (!overlay.opened) overlay.openedAt = Date.now(); overlay.opened = true; });
  ipcMain.handle('overlay:navigate', async (_e, nav) => {
    await overlay.hideNow({ restoreFocus: false });
    await showLauncher(nav);
  });
  ipcMain.handle('overlay:toggle', () => overlay.toggle({ running: monitor.list() }));
  // Sound themes
  ipcMain.handle('sounds:list', () => packs.list());
  ipcMain.handle('sounds:browse', (_e, q) => packs.browse(q || {}));
  ipcMain.handle('sounds:download', (_e, theme) => packs.download(theme));
  ipcMain.handle('sounds:remove', async (_e, id) => {
    await packs.remove(id);
    const s = settings.data;
    const patch = {};
    if (s.soundPack === id) patch.soundPack = null;
    if (s.musicPack === id) patch.musicPack = null;
    if (Object.keys(patch).length) {
      Object.assign(s, patch);
      settings.saveNow();
      send('settings:changed', s);
    }
    return true;
  });
  ipcMain.handle('sounds:installLocal', async (_e, kind, picked) => {
    const k = await files.kind(picked);
    if (kind === 'folder' ? k !== 'dir' : k !== 'file' || !/\.zip$/i.test(String(picked))) return null;
    return packs.installLocal(path.resolve(picked));
  });

  ipcMain.handle('boot:state', (_e, on) => {
    bootActive = !!on;
  });
  ipcMain.handle('pad:fallback', (_e, on) => {
    passthrough.fallback = !!on;
    system.keepPadForward(passthrough.enabled || passthrough.fallback);
  });
  // live: straight from the helper (its output counters), not the last state it announced.
  ipcMain.handle('passthrough:status', (_e, live) => (!live && passthrough.state) || system.request('passthroughStatus', {}, 3000).catch(() => null));
  // The PS5's menu haptics on the DualSense pressed last ({ name, pcm?, gain? }; see renderer/js/haptics.js).
  ipcMain.handle('pad:haptic', (_e, a) => system.request('padHaptic', a || {}, 3000).catch(() => null));

  /* Captures (OBS) */
  const captureNote = (n) => send('notify', { icon: 'camera', kind: 'capture', ...n });
  const captureLength = (s) => {
    const n = Math.round(Number(s) || 0);
    const m = Math.floor(n / 60);
    return m ? `${m} min${n % 60 ? ` ${n % 60} s` : ''}` : `${n} s`;
  };
  const captureError = (title, err) => captureNote({ title, body: String((err && err.message) || err), icon: 'info', error: true });
  // The newest capture, for the quick menu's card (both windows: the overlay doesn't get notifications).
  let lastCapture = null;
  const captureSaved = (n) => {
    lastCapture = { ...n, time: Date.now() };
    send('capture:saved', lastCapture);
  };
  ipcMain.handle('capture:last', () => lastCapture);
  ipcMain.handle('capture:state', () => obs.publicState());
  ipcMain.handle('capture:encoders', () => obs.encoderInfo());
  ipcMain.handle('capture:list', () => obs.list());
  // One file, or several (Media Gallery › Select Media).
  ipcMain.handle('capture:delete', async (_e, file) => {
    if (!Array.isArray(file)) return obs.remove(file);
    let n = 0;
    for (const f of file) if (await obs.remove(f).catch(() => false)) n++;
    return n;
  });
  ipcMain.handle('capture:favorite', (_e, file, on) => obs.setFavorite(file, !!on));
  // The captures folder (made if needed), for the file browser.
  ipcMain.handle('capture:dir', async () => {
    await fs.promises.mkdir(obs.dir, { recursive: true }).catch(() => {});
    return obs.dir;
  });
  ipcMain.handle('capture:pickDir', async (_e, dir) => {
    if ((await files.kind(dir)) !== 'dir') return null;
    settings.data.captureDir = path.resolve(dir);
    settings.saveNow();
    send('settings:changed', settings.data);
    obs.onSettings().catch(() => {});
    return settings.data.captureDir;
  });
  ipcMain.handle('capture:open', () => onShare());
  ipcMain.handle('capture:action', async (_e, kind) => {
    const game = obs.game ? obs.game.name : '';
    try {
      if (kind === 'clip') {
        const c = await obs.saveClip();
        captureNote({ title: 'Recent gameplay saved', body: c.seconds ? `${game} · ${captureLength(c.seconds)}` : game, image: c.thumbUrl, icon: 'clipRecent' });
        captureSaved({ kind: 'clip', title: 'Recent gameplay saved', game, image: c.thumbUrl || null, url: c.url || null });
        return c;
      }
      if (kind === 'screenshot') {
        const c = await obs.screenshot();
        captureNote({ title: 'Screenshot saved', body: game, image: c.url, icon: 'camera' });
        captureSaved({ kind: 'screenshot', title: 'Screenshot saved', game, image: c.url || null, url: c.url || null });
        return c;
      }
      if (kind === 'record') {
        const r = await obs.toggleRecording();
        if (r.started) captureNote({ title: 'Recording started', body: game, icon: 'record' });
        else {
          captureNote({ title: 'Recording saved', body: r.capture && r.capture.seconds ? `${game} · ${captureLength(r.capture.seconds)}` : game, image: r.capture && r.capture.thumbUrl, icon: 'record' });
          captureSaved({ kind: 'recording', title: 'Recording saved', game, image: (r.capture && r.capture.thumbUrl) || null, url: (r.capture && r.capture.url) || null });
        }
        return r;
      }
    } catch (err) {
      captureError(kind === 'clip' ? "Couldn't save the clip" : kind === 'screenshot' ? "Couldn't take the screenshot" : "Couldn't record", err);
      throw err;
    }
    return null;
  });

  ipcMain.handle('notify:popup', (_e, n) => {
    if (!n || typeof n !== 'object') return;
    overlay.popup({
      title: String(n.title || ''),
      body: String(n.body || ''),
      icon: String(n.icon || 'bell'),
      image: n.image ? String(n.image) : null,
      art: n.art ? String(n.art) : null,
      template: n.template === 'A' || n.template === 'B' ? n.template : null,
      interactive: typeof n.interactive === 'boolean' ? n.interactive : null,
      error: n.error === true,
      duration: Math.min(20000, Number(n.duration) || 5000),
      kind: String(n.kind || 'system'),
    });
  });
  ipcMain.handle('games:running', () => monitor.list());
  async function continueGame(id) {
    const r = monitor.get(id);
    if (!r) return { continued: false };
    // Mirrors games.rs continue_game: the window can belong to another
    // process of the same app (EpicWebHelper, not the monitor's
    // EpicGamesLauncher pid), success is the foreground verifying as
    // that family (not "anything that isn't the launcher"), and after
    // stepping aside it is re-verified — failure brings the launcher
    // back and reports false instead of leaving a black screen.
    const STORE_FAMILIES = [
      ['steam', 'steamwebhelper'],
      ['epicgameslauncher', 'epicwebhelper'],
      ['ubisoftconnect', 'upc', 'uplaywebcore'],
      ['eadesktop', 'ealauncher'],
    ];
    const stem = (n) => String(n || '').split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase();
    const targetPath = await system.request('procPath', { pid: r.pid }, 4000).catch(() => '');
    const targetName = stem(targetPath);
    // The target's own folders (mirrors games.rs game_dirs): installDir,
    // altDirs, its exe's folder, the target process's own folder. A
    // window running from inside one is family even when a child
    // process in another subfolder owns it.
    const entry = library.find(id);
    const dirs = [];
    const pushDir = (d) => {
      const v = String(d || '').trim();
      if (v && !dirs.some((x) => x.toLowerCase() === v.toLowerCase())) dirs.push(v);
    };
    if (entry) {
      pushDir(entry.installDir);
      for (const d of entry.altDirs || []) pushDir(d);
      if (entry.exe) pushDir(path.dirname(String(entry.exe)));
    }
    if (targetPath) pushDir(path.dirname(String(targetPath)));
    const normPath = (v) => String(v || '').trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    const pathInDirs = (v) => {
      const pth = normPath(v);
      if (!pth) return false;
      return dirs.some((d) => {
        const dir = normPath(d);
        if (dir.length <= 2 || dir.endsWith('\\windows') || dir.endsWith('\\windows\\system32')
          || dir.endsWith('\\windows\\syswow64') || dir.endsWith('\\program files')
          || dir.endsWith('\\program files (x86)')) return false;
        return pth === dir || pth.startsWith(`${dir}\\`);
      });
    };
    const SHELL_NAMES = ['explorer', 'gamebar', 'gamebarftserver', 'xboxgamebar', 'shellexperiencehost',
      'startmenuexperiencehost', 'searchhost', 'searchui', 'textinputhost', 'applicationframehost', 'lockapp'];
    // Held PS opens these: the user took the screen, never fight it.
    // The desktop (explorer) is not here — landing on it after stepping
    // aside is a failed Continue, not a user switch.
    const SWITCHER_NAMES = ['gamebar', 'xboxgamebar', 'shellexperiencehost', 'startmenuexperiencehost'];
    const familyCache = new Map();
    const fgIsTarget = async () => {
      const fg = await system.foreground().catch(() => null);
      if (!fg || !fg.pid || fg.pid === process.pid || !(fg.w > 0)) return false;
      if (fg.pid === r.pid) return true;
      if (familyCache.has(fg.pid)) return familyCache.get(fg.pid);
      const name = stem(fg.name);
      if (SHELL_NAMES.includes(name)) { familyCache.set(fg.pid, false); return false; }
      if (name && STORE_FAMILIES.some((fam) => fam.includes(targetName) && fam.includes(name))) {
        familyCache.set(fg.pid, true);
        return true;
      }
      const fgPath = await system.request('procPath', { pid: fg.pid }, 4000).catch(() => '');
      if (SHELL_NAMES.includes(stem(fgPath))) { familyCache.set(fg.pid, false); return false; }
      const family = pathInDirs(fgPath);
      // A "not family" verdict without a path read is not cached: the
      // next round may read it and find the game's own folders.
      if (family || fgPath) familyCache.set(fg.pid, family);
      return family;
    };
    const fgIsUserSwitcher = async () => {
      const fg = await system.foreground().catch(() => null);
      return !!(fg && fg.pid && fg.pid !== process.pid && fg.w > 0 && SWITCHER_NAMES.includes(stem(fg.name)));
    };
    const fgIsOtherRealWindow = async () => {
      const fg = await system.foreground().catch(() => null);
      return !!(fg && fg.pid && fg.pid !== process.pid && fg.pid !== r.pid && fg.w > 0 && fg.h > 0
        && stem(fg.name) && !SHELL_NAMES.includes(stem(fg.name)));
    };
    // Poll in short intervals for up to budgetMs (a restoring game can
    // take ~2 s to land); only inside one Continue press.
    const verifyAfterStepAside = async (budgetMs = 2000) => {
      let waited = 0;
      for (;;) {
        await new Promise((res) => setTimeout(res, 200));
        waited += 200;
        if (await fgIsTarget()) return 'target';
        if (await fgIsUserSwitcher()) return 'switcher';
        if (waited >= budgetMs) return 'timeout';
      }
    };
    const focusInDirs = async () => {
      const wins = dirs.length ? await system.request('dirWindows', { dirs, includeMinimized: true }, 4000).catch(() => []) : [];
      const sorted = (Array.isArray(wins) ? wins : []).filter((w) => w && w.hwnd).sort((a, b) => b.w * b.h - a.w * a.h);
      for (const w of sorted.slice(0, 3)) {
        // Running from the target's own folders is family evidence.
        if (w.pid && !SHELL_NAMES.includes(stem(w.name))) familyCache.set(w.pid, true);
        // The focus call's return is not the verdict — it can report
        // false while the window is already landing in front. Only
        // the foreground verification decides.
        await system.focusWindow(w.hwnd).catch(() => false);
        const fg = await system.foreground().catch(() => null);
        if (fg && Number(fg.hwnd) === Number(w.hwnd) && fg.w > 0) return true;
        if (await fgIsTarget()) return true;
      }
      return false;
    };
    let sawWindow = false;
    const tryFocus = async (attempt) => {
      if (await system.request('focusProc', { pid: r.pid }, 4000).catch(() => false)) sawWindow = true;
      if (await fgIsTarget()) return true;
      if (attempt === 1 && await focusInDirs()) { sawWindow = true; return true; }
      return false;
    };
    const stepAside = () => {
      if (win && !win.isDestroyed()) {
        win.setAlwaysOnTop(false);
        if (win.isVisible() && !win.isMinimized()) win.minimize();
      }
    };
    // Step aside first, then ask in up to three short rounds, verifying
    // the foreground between them (~2 s of verification in total).
    // Success is the verification, never the focus call's return:
    // minimizing alone can hand the foreground to the game while the
    // focus call still reports false. 'failed' means the caller brings
    // the launcher back; 'user' means they switched away themselves.
    const stepAsideAndVerify = async () => {
      stepAside();
      for (const attempt of [1, 0, 1]) {
        if (await fgIsTarget()) return 'verified';
        if (await fgIsUserSwitcher()) return 'user';
        await tryFocus(attempt);
        const v = await verifyAfterStepAside(600);
        if (v === 'target') return 'verified';
        if (v === 'switcher') return 'user';
      }
      if (await fgIsTarget()) return 'verified';
      if (await fgIsOtherRealWindow()) return 'user';
      return 'failed';
    };
    if (monitor.isApp(id)) {
      if (pausedPid === r.pid) await resumeNow();
      for (let attempt = 0; attempt < 8; attempt++) {
        if (await tryFocus(attempt)) {
          stepAside();
          if ((await verifyAfterStepAside()) !== 'timeout') return { continued: true };
          await showLauncher();
          return { continued: false };
        }
        await new Promise((res) => setTimeout(res, 300));
      }
      if (sawWindow) {
        // Step aside first, then ask again in short rounds — success
        // by verification, reversible. No window at all keeps the
        // tray route below.
        if ((await stepAsideAndVerify()) !== 'failed') return { continued: true };
        await showLauncher();
        return { continued: false };
      }
      // Tray tools (DS4Windows, MSI Afterburner) have no visible window to
      // focus: starting them again shows their interface.
      const g = library.find(id);
      if (!g) return { continued: false };
      try {
        await launchGame(g, () => monitor.poke(300), { system, preferDirect: false });
        for (let i = 0; i < 6; i++) {
          if (await fgIsTarget()) {
            stepAside();
            if ((await verifyAfterStepAside()) !== 'timeout') return { continued: true };
            await showLauncher();
            return { continued: false };
          }
          await new Promise((res) => setTimeout(res, 300));
        }
        return { continued: true };
      } catch {
        return { continued: false };
      }
    }
    await resumeNow();
    if (overlay.visible) await overlay.hideNow({ restoreFocus: false });
    // Mirrors games.rs (PUBG on V64/V67): the plain tries can all fail
    // behind our full-screen window — on V67 no try even reported a
    // window, and gating the step-aside on sawWindow meant the one
    // move that hands the screen over never ran. A game always gets
    // the step-aside when the plain tries fail, success by foreground
    // verification alone, reversible on failure. On success step
    // aside at once and re-verify instead of an async minimize later.
    let ok = false;
    for (let attempt = 0; attempt < 8 && !ok; attempt++) {
      ok = await tryFocus(attempt);
      if (!ok) await new Promise((res) => setTimeout(res, 300));
    }
    if (!ok) {
      const outcome = await stepAsideAndVerify();
      if (outcome === 'verified') ok = true;
      else if (outcome === 'user') return { continued: true };
      else {
        await showLauncher();
        return { continued: false };
      }
    }
    if (ok) {
      stepAside();
      const verified = await verifyAfterStepAside();
      if (verified === 'timeout') {
        // Another real window means the user switched there — do not
        // steal it back or poke it. Anything else (desktop, shell,
        // nothing) brings the launcher back with the failure reported.
        if (await fgIsOtherRealWindow()) return { continued: true };
        await showLauncher();
        return { continued: false };
      }
      if (verified === 'switcher') return { continued: true };
      const fg = await system.foreground().catch(() => null);
      if (fg && fg.hwnd && fg.pid !== process.pid) await system.focusWindow(fg.hwnd).catch(() => false);
    }
    return { continued: !!ok };
  }
  ipcMain.handle('game:continue', (_e, id) => continueGame(id));

  ipcMain.handle('game:close', async (e, id) => {
    const fromOverlay = !!(overlay.win && e.sender === overlay.win.webContents);
    if (monitor.isApp(id)) return monitor.close(id);
    const r = monitor.get(id);
    closingPid = r ? r.pid : null;
    try {
      if (pausedPid) await resumeNow();
      if (fromOverlay) {
        // Put the home screen up in front of the game first and close the game
        // behind it, so the desktop never shows in between.
        await showLauncher({ view: 'home' });
        await new Promise((res) => setTimeout(res, 350));
        await overlay.hideNow({ restoreFocus: false });
      }
      return await monitor.close(id);
    } finally {
      closingPid = null;
    }
  });

  // Media, volume and brightness (native helper)
  ipcMain.handle('sys:available', () => system.available());
  ipcMain.handle('sys:media', (_e, appId, knownKey) => system.media(appId, knownKey));
  ipcMain.handle('sys:mediaPlaying', () => system.request('mediaPlaying', {}, 3000).catch(() => false));
  ipcMain.handle('sys:mediaCmd', (_e, appId, action, value) => system.mediaCommand(appId, action, value));
  ipcMain.handle('sys:volume', () => system.volume());
  ipcMain.handle('sys:setVolume', (_e, v) => system.setVolume(v));
  ipcMain.handle('sys:setMute', (_e, m) => system.setMute(m));
  ipcMain.handle('sys:audioOutputs', () => system.audioOutputs());
  ipcMain.handle('sys:setAudioOutput', (_e, id) => system.setAudioOutput(id));
  ipcMain.handle('sys:audioInputs', () => system.audioInputs());
  ipcMain.handle('sys:setAudioInput', (_e, id) => system.setAudioInput(id));
  ipcMain.handle('sys:brightness', () => system.brightness());
  ipcMain.handle('sys:setBrightness', (_e, v, index) => system.setBrightness(v, index));
  ipcMain.handle('sys:nightLight', () => system.nightLight());
  ipcMain.handle('sys:setNightLight', (_e, on) => system.setNightLight(on));
  ipcMain.handle('sys:hdr', () => system.hdr());
  ipcMain.handle('sys:setHdr', (_e, on, index) => system.setHdr(on, Number.isInteger(index) ? index : -1));
  ipcMain.handle('bt:state', () => system.bluetooth());
  ipcMain.handle('bt:radio', (_e, on) => system.bluetoothRadio(on));
  ipcMain.handle('bt:connect', (_e, address, connect) => system.bluetoothConnect(address, connect));
  ipcMain.handle('bt:pad-connect', (_e, address) => system.bluetoothPadConnect(address));
  ipcMain.handle('bt:pad-disconnect', (_e, address) => system.bluetoothPadDisconnect(address));
  ipcMain.handle('bt:pair', (_e, id) => system.bluetoothPair(id));
  ipcMain.handle('bt:unpair', (_e, id) => system.bluetoothUnpair(id));
  ipcMain.handle('bt:scan', (_e, action) => system.bluetoothScan(action));
  ipcMain.handle('wifi:scan', () => system.wifiScan());
  ipcMain.handle('wifi:connect', (_e, args) => system.wifiConnect(args));
  ipcMain.handle('wifi:disconnect', () => system.wifiDisconnect());

  // Discord party (voice) controls
  ipcMain.handle('update:state', () => updater.publicState());
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:download', () => updater.download());
  ipcMain.handle('update:install', () => updater.install(() => app.quit()));
  ipcMain.handle('steamfriends:get', (_e, opts) => steamFriends.get(opts || {}));
  ipcMain.handle('steamfriends:setKey', (_e, data) => steamFriends.setKey(data || {}));
  ipcMain.handle('steamfriends:forget', () => steamFriends.forget());
  ipcMain.handle('steamfriends:open', (_e, kind, id) => steamFriends.open(kind, id));
  ipcMain.handle('achievements:get', (_e, appId, opts) => achievements.get(appId, opts || {}));
  ipcMain.handle('discord:state', () => discord.publicState());
  ipcMain.handle('discord:setup', (_e, data) => discord.setup(data || {}));
  ipcMain.handle('discord:connect', () => discord.connect({ interactive: true }));
  ipcMain.handle('discord:disconnect', () => discord.disconnect());
  ipcMain.handle('discord:forget', () => discord.forget());
  ipcMain.handle('discord:cmd', (_e, name, value, extra) => discord.command(name, value, extra));
  ipcMain.handle('discord:guilds', (_e, opts) => discord.guilds(opts || {}));
  ipcMain.handle('discord:voiceChannels', (_e, guildId) => discord.voiceChannels(guildId));
  ipcMain.handle('discord:textChannels', (_e, guildId) => discord.textChannels(guildId));
  ipcMain.handle('discord:directChats', () => discord.directChats());
  ipcMain.handle('discord:openChat', (_e, id) => discord.openChat(id));
  ipcMain.handle('discord:rememberChannel', (_e, data) => discord.rememberChannel(data || {}));
  ipcMain.handle('discord:closeChat', () => discord.closeChat());
  ipcMain.handle('discord:openInDiscord', (_e, id, guild) => discord.openInDiscord(id, guild));
  // Friends and Messages opens/closes the Discord app with the screen
  // (V47); closing only ever touches the one the launcher opened.
  ipcMain.handle('discord:openApp', () => discord.openApp());
  ipcMain.handle('discord:closeApp', () => discord.closeOwnedApp());

  ipcMain.handle('downloads:state', () => downloads.publicState());
  // Update a Steam game now (by library id or Steam app id).
  ipcMain.handle('downloads:update', (_e, id) => {
    const g = library.find(String(id || ''));
    const appid = g ? g.steamAppId : id;
    if (!appid) throw new Error('This game has no Steam app id.');
    return downloads.update(appid);
  });
  // Install a Steam game the account owns (Steam's install dialog opens).
  // library: the Steam library folder picked in the launcher (no Steam dialog); without it Steam's own dialog opens.
  ipcMain.handle('downloads:install', (_e, id, libraryDir) => {
    // An Epic game the account owns: Epic's own install dialog; the library picks it up once Epic has it.
    const epic = library.find(String(id || ''));
    if (epic && epic.source === 'epic') {
      if (!/^com\.epicgames\.launcher:\/\/apps\//.test(epic.epicInstall || '')) throw new Error("This game can't be installed from here.");
      shell.openExternal(epic.epicInstall);
      require('./scanner').watchEpicInstalls(() => library.scan({ silent: true }));
      return { handedOff: 'epic' };
    }
    const g = library_(id);
    return libraryDir ? downloads.installTo(g.steamAppId, libraryDir, { name: g.name, gameId: g.id }) : downloads.install(g.steamAppId, { name: g.name, gameId: g.id });
  });
  ipcMain.handle('downloads:installInfo', (_e, id) => downloads.installInfo(library_(id).steamAppId));
  function library_(id) {
    const g = library.find(String(id || ''));
    if (!g || !g.steamAppId) throw new Error('This game has no Steam app id.');
    return g;
  }
  ipcMain.handle('downloads:openSteam', () => shell.openExternal('steam://open/downloads'));
  // The Epic Games Launcher's window (it comes forward if it's running).
  ipcMain.handle('downloads:openEpic', () => {
    const exe = path.join(process.env.LOCALAPPDATA || '', 'Epic Games', 'Launcher', 'EpicGamesLauncher.exe');
    if (fs.existsSync(exe)) shell.openPath(exe).catch(() => {});
  });

  /* Settings › Storage › Games and Apps: drives, installed games, deleting them. */
  const storage = new Storage({ library, system, steam: downloads, monitor, settings, dataDir, send });
  ipcMain.handle('storage:info', () => storage.info());
  ipcMain.handle('storage:delete', (_e, ids) => storage.remove(Array.isArray(ids) ? ids : [ids]));

  ipcMain.handle('steam:search', (_e, term) => searchSteam(String(term || '')).catch(() => []));

  // The Steam Store screen (main/steamstore.js): Steam's public store API, pictures streamed by the page.
  ipcMain.handle('store:query', (_e, q, lang) => steamStore.query(q || {}, lang));
  ipcMain.handle('store:items', (_e, ids, lang) => steamStore.items(ids, lang));
  ipcMain.handle('store:featured', (_e, lang) => steamStore.featured(lang));
  ipcMain.handle('store:search', (_e, term, lang) => steamStore.search(term, lang));
  ipcMain.handle('store:tags', (_e, lang) => steamStore.tags(lang));
  ipcMain.handle('store:app', (_e, appid, lang) => steamStore.app(appid, lang));
  ipcMain.handle('store:gameNews', (_e, lang) => steamStore.gameNews(lang));
  ipcMain.handle('store:players', (_e, appid) => steamStore.players(appid));
  ipcMain.handle('trailer:state', (_e, id) => (library.find(id) ? trailers.readMeta(artDir, id) : null));
  ipcMain.handle('trailer:download', (_e, id, movie) => {
    if (!library.find(id)) throw new Error('This game is no longer in your library.');
    return trailers.download(artDir, id, movie, send);
  });
  ipcMain.handle('trailer:remove', (_e, id) => (library.find(id) ? trailers.remove(artDir, id) : null));

  ipcMain.handle('cache:size', () => library.cacheSize());
  ipcMain.handle('app:dataDir', () => dataDir);
  ipcMain.handle('app:openExternal', (_e, url) => {
    if (/^(ms-settings:privacy-location$|steam:\/\/|discord:\/\/|com\.epicgames\.launcher:\/\/(store|apps)\/|https:\/\/(store\.steampowered\.com|store\.epicgames\.com|www\.steamgriddb\.com|discord\.com\/developers|steamcommunity\.com\/dev\/apikey|github\.com\/nefarius\/HidHide|github\.com\/Alia5\/VIIPER|obsproject\.com)\/?)/.test(String(url))) {
      return shell.openExternal(url);
    }
    return null;
  });

  /* ---- Hitch log (renderer/js/perflog.js): stutters, one line each ---- */
  const hitchFile = path.join(dataDir, 'logs', 'hitches.log');
  let hitchDir = false;
  const writeHitch = (text) => {
    const line = `${new Date().toISOString()}  ${text}\n`;
    (async () => {
      if (!hitchDir) {
        await fs.promises.mkdir(path.dirname(hitchFile), { recursive: true });
        hitchDir = true;
      }
      // Kept small: past 1 MB the file starts over (the last one is kept as .old).
      const st = await fs.promises.stat(hitchFile).catch(() => null);
      if (st && st.size > 1024 * 1024) await fs.promises.rename(hitchFile, `${hitchFile}.old`).catch(() => {});
      await fs.promises.appendFile(hitchFile, line);
    })().catch(() => {});
  };
  ipcMain.handle('perf:hitch', (e, h) => {
    if (!h || typeof h !== 'object') return;
    const who = overlay.win && !overlay.win.isDestroyed() && e.sender === overlay.win.webContents ? 'overlay' : 'window';
    const parts = [`${who} frame ${h.ms} ms`];
    if (h.blocking) parts.push(`blocking ${h.blocking} ms`);
    if (h.render) parts.push(`rendering ${h.render} ms (style+layout ${h.styleLayout || 0} ms)`);
    parts.push(`on: ${h.screen}`);
    if (h.input) parts.push(`last input: ${h.input}`);
    parts.push(`uptime ${h.uptime}s`);
    if (Array.isArray(h.scripts) && h.scripts.length) parts.push(`scripts: ${h.scripts.join(' | ')}`);
    writeHitch(parts.join(' · '));
  });
  // The main process itself busy (it answers the window's requests): a timer that comes late.
  {
    let expect = Date.now() + 100;
    setInterval(() => {
      const late = Date.now() - expect;
      if (late >= 150) writeHitch(`main process busy ${late} ms`);
      expect = Date.now() + 100;
    }, 100).unref();
  }

  /* ---- Debug mode (renderer/js/debug.js): the page's records only here;
     the Rust build adds CPU, GPU and main-thread data (src-tauri/src/debug.rs) ---- */
  const debugDir = path.join(dataDir, 'logs', 'debug');
  let debugSession = null;
  const debugStamp = () => new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '');
  ipcMain.handle('debug:record', async (e, recs) => {
    if (!settings.data.debugMode || !Array.isArray(recs)) return;
    const who = overlay.win && !overlay.win.isDestroyed() && e.sender === overlay.win.webContents ? 'overlay' : 'main';
    if (!debugSession) {
      await fs.promises.mkdir(debugDir, { recursive: true });
      debugSession = path.join(debugDir, `session-${debugStamp()}.jsonl`);
    }
    await fs.promises.appendFile(debugSession, recs.map((r) => JSON.stringify({ ...r, src: who })).join('\n') + '\n').catch(() => {});
  });
  ipcMain.handle('debug:report', async (e, page) => {
    await fs.promises.mkdir(debugDir, { recursive: true });
    const file = path.join(debugDir, `report-${debugStamp()}.json`);
    await fs.promises.writeFile(file, JSON.stringify({ t: Date.now(), from: 'electron', session: debugSession && path.basename(debugSession), page }));
    return { file, trace: null };
  });
  ipcMain.handle('debug:state', () => ({ on: !!settings.data.debugMode, dir: debugDir, session: debugSession, port: false, trace: false }));
  ipcMain.handle('debug:openFolder', async () => {
    await fs.promises.mkdir(debugDir, { recursive: true });
    return shell.openPath(debugDir);
  });

  // The on-screen keyboard's Paste: plain text only, and only when asked.
  ipcMain.handle('clipboard:text', () => require('electron').clipboard.readText().slice(0, 4096));

  ipcMain.handle('window:action', (_e, action) => {
    if (!win) return;
    if (action === 'minimize') win.minimize();
    else if (action === 'close') app.quit();
    else if (action === 'restart') {
      // --restart-focus: the new copy claims the focus itself (below);
      // relaunched from here it has no foreground rights of its own in
      // Xbox mode and came back showing but dead to the controller.
      app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== '--restart-focus'), '--restart-focus'] });
      app.exit(0);
    }
    else if (action === 'toggleFullscreen') {
      const fs = !win.isFullScreen();
      win.setFullScreen(fs);
      send('window:state', { fullscreen: fs, focused: win.isFocused() });
      return { fullscreen: fs };
    }
    return { fullscreen: win.isFullScreen() };
  });

  ipcMain.handle('net:test', async () => {
    // Electron mirror of nettest.rs (Cloudflare endpoints, capped data).
    const t0 = Date.now();
    await fetch('https://speed.cloudflare.com/__down?bytes=0');
    const pingMs = Date.now() - t0;
    const t1 = Date.now();
    const res = await fetch('https://speed.cloudflare.com/__down?bytes=25000000');
    const buf = await res.arrayBuffer();
    const downMbps = Math.round((buf.byteLength * 8) / ((Date.now() - t1) / 1000) / 1e5) / 10;
    let upMbps = 0;
    try {
      const t2 = Date.now();
      await fetch('https://speed.cloudflare.com/__up', { method: 'POST', body: new Uint8Array(8000000) });
      upMbps = Math.round((8000000 * 8) / ((Date.now() - t2) / 1000) / 1e5) / 10;
    } catch {}
    return { pingMs, downMbps, upMbps };
  });
  ipcMain.handle('power:action', (_e, action) => {
    const run = (cmd, args) => execFile(cmd, args, { windowsHide: true }, () => {});
    if (action === 'shutdown') run('shutdown', ['/s', '/t', '0']);
    else if (action === 'shutdown-1800') run('shutdown', ['/s', '/t', '1800']);
    else if (action === 'shutdown-3600') run('shutdown', ['/s', '/t', '3600']);
    else if (action === 'shutdown-cancel') run('shutdown', ['/a']);
    else if (action === 'restart') run('shutdown', ['/r', '/t', '0']);
    else if (action === 'sleep') {
      run('powershell', [
        '-NoProfile',
        '-Command',
        'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState("Suspend", $false, $false)',
      ]);
    }
  });
}

