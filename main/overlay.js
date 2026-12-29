// In-game overlay: a transparent, always-on-top window that shows the quick
// menu above whatever is in the foreground. It is a normal separate window —
// nothing is injected into or read from the game.

const { BrowserWindow, screen } = require('electron');
const path = require('path');

// Store clients whose window can belong to a helper process while the
// recorded foreground was the main client's (EpicWebHelper for
// EpicGamesLauncher, steamwebhelper for Steam): same app for focus.
// Mirrors stores.rs STORE_FAMILIES / overlay.rs same_app_family (the
// Electron build has no process snapshot handy, so name/pid only).
const STORE_FAMILIES = [
  ['steam', 'steamwebhelper'],
  ['epicgameslauncher', 'epicwebhelper'],
  ['ubisoftconnect', 'upc', 'uplaywebcore'],
  ['eadesktop', 'ealauncher'],
];
const SHELL_NAMES = new Set(['explorer', 'gamebar', 'gamebarftserver', 'xboxgamebar', 'shellexperiencehost', 'startmenuexperiencehost', 'searchhost', 'searchui', 'textinputhost', 'applicationframehost', 'lockapp']);
const stem = (n) => String(n || '').split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase();
function sameAppFamily(a, b) {
  if (!a || !b || !a.pid || !b.pid) return false;
  if (a.pid === b.pid) return true;
  const na = stem(a.name); const nb = stem(b.name);
  return STORE_FAMILIES.some((fam) => fam.includes(na) && fam.includes(nb));
}

class OverlayManager {
  /**
   * @param {object} o
   * @param {import('./system').SystemBridge} o.system
   */
  constructor({ system, onVisibility, onBeforeShow, onIdle, mainHwnd }) {
    this.mainHwnd = mainHwnd || null;
    this.system = system;
    this.onVisibility = onVisibility || (() => {});
    // The launcher wakes up from its in-game sleep before anything shows, and
    // may go back to sleep once nothing is on screen any more.
    this.onBeforeShow = onBeforeShow || (() => {});
    this.onIdle = onIdle || (() => {});
    this.win = null;
    this.visible = false;
    this.prevForeground = null;
    this.prevIdentity = null;
    this.openedAt = 0;
    this.overLauncher = false;
    this.hideTimer = null;
    // Show/hide generation: an old show's late steps (focus dance,
    // guard tick, watchdog) must never close or resurrect a newer menu.
    this.gen = 0;
  }

  create() {
    const win = new BrowserWindow({
      show: false,
      // Otherwise a window that hasn't been shown yet counts as visible and
      // keeps rendering frames at full speed in the background.
      paintWhenInitiallyHidden: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: true,
      title: 'PS5 Game Launcher Overlay',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // While hidden the page counts as hidden (no animation frames, slow
        // timers), so it costs the game nothing; switched off while shown.
        backgroundThrottling: true,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setMenu(null);
    win.loadURL('app://ui/overlay.html');
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.key === 'F12' && process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
    });
    win.on('closed', () => {
      this.win = null;
      this.visible = false;
    });
    this.win = win;
    return win;
  }

  /** Hidden: let Chromium idle the page. Shown: full speed. */
  awake(on) {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.setBackgroundThrottling(!on);
  }

  send(channel, payload) {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  hwndOf(win) {
    try {
      const buf = win.getNativeWindowHandle();
      return buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
    } catch {
      return 0;
    }
  }

  /** Show the overlay on the monitor of the current foreground window. */
  /**
   * A notification over the game: the window is shown without focus and lets
   * every click through, so the game keeps running as before.
   */
  async popup(n) {
    if (!this.win) this.create();
    this.onBeforeShow();
    this.awake(true);
    this.send('overlay:toast', n);
    this.toastUntil = Math.max(this.toastUntil || 0, Date.now() + (n.duration || 5000) + 900);
    // While a menu is open the toast shows in it; hideNow keeps it up after.
    if (this.visible) return;
    if (!this.toastShown) {
      const fg = await this.system.foreground();
      const display = fg && fg.w > 0 ? screen.getDisplayMatching({ x: fg.x, y: fg.y, width: fg.w, height: fg.h }) : screen.getPrimaryDisplay();
      this.win.setBounds(display.bounds);
      this.win.setIgnoreMouseEvents(true);
      this.win.showInactive();
      this.win.setAlwaysOnTop(true, 'screen-saver');
      this.toastShown = true;
    }
    // Performance Mode gives high priority back while a toast is up.
    this.onIdle();
    this.holdForToasts();
  }

  /** Keep the (click-through) window up until the last toast is gone. */
  holdForToasts() {
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastShown = false;
      if (!this.visible && this.win) {
        this.win.hide();
        this.awake(false);
      }
      if (this.win) this.win.setIgnoreMouseEvents(false);
      if (!this.visible) this.onIdle();
    }, Math.max(0, (this.toastUntil || 0) - Date.now()));
  }

  async show(info = {}) {
    if (!this.win) this.create();
    if (this.visible) return;
    // 'menu' (quick menu) or 'capture' (capture menu, never pauses the game)
    this.mode = info.mode || 'menu';
    this.onBeforeShow();
    this.awake(true);
    clearTimeout(this.hideTimer);
    clearTimeout(this.toastTimer);
    this.toastShown = false;
    this.win.setIgnoreMouseEvents(false);
    const gen = ++this.gen;
    this.visible = true;
    this.opened = false;
    this.openedAt = 0;
    this.overLauncher = false;
    this.shownAt = Date.now();
    const fg = await this.system.foreground();
    if (gen !== this.gen) return;
    const ownHwnd = this.hwndOf(this.win);
    // Never remember our own window as what is under the menu.
    this.prevForeground = fg && fg.hwnd && Number(fg.hwnd) !== Number(ownHwnd) ? fg.hwnd : null;
    this.prevIdentity = fg && fg.pid && Number(fg.hwnd) !== Number(ownHwnd) ? { pid: fg.pid, name: fg.name || '' } : null;
    const display = fg && fg.w > 0 ? screen.getDisplayMatching({ x: fg.x, y: fg.y, width: fg.w, height: fg.h }) : screen.getPrimaryDisplay();
    this.win.setBounds(display.bounds);
    this.win.showInactive();
    this.win.setAlwaysOnTop(true, 'screen-saver');
    this.win.moveTop();
    this.awake(true);
    // The page must not still believe it is asleep behind the game (that
    // stops its controller polling): said again here, idempotent there.
    this.send('app:sleep', false);
    // Open event only once the window is up and the page awake: sent to a
    // throttled page it could be lost, leaving a transparent focused
    // window over the game with the pad trapped and no menu on screen.
    await Promise.race([Promise.resolve(this.system.setPadForward(true)).catch(() => {}), new Promise((r) => setTimeout(r, 800))]);
    if (!this.visible || gen !== this.gen) return;
    this.send('overlay:open', info);
    // Watchdog from the ask, not after the focus dance.
    clearTimeout(this.openTimer);
    const watchdog = (attempt) => {
      this.openTimer = setTimeout(async () => {
        if (!this.visible || this.opened || gen !== this.gen) return;
        if (attempt < 2) {
          this.awake(true);
          this.system.setPadForward(true).catch(() => {});
          this.send('overlay:open', info);
          watchdog(attempt + 1);
        } else {
          await this.hideNow({ restoreFocus: !this.overLauncher });
        }
      }, 1200);
    };
    watchdog(0);
    this.onVisibility(true);
    // Take focus so the game stops reacting to input while the menu is open
    // (games read the controller only while they are the foreground window).
    // Fullscreen games sometimes take it straight back, so keep claiming it.
    const hwnd = this.hwndOf(this.win);
    let focused = false;
    for (let i = 0; i < 7 && this.visible && gen === this.gen; i++) {
      if (await this.system.focusWindow(hwnd)) { focused = true; break; }
      this.win.focus();
      this.win.moveTop();
      await new Promise((r) => setTimeout(r, 160));
      const now = await this.system.foreground().catch(() => null);
      if (now && Number(now.hwnd) === Number(hwnd)) { focused = true; break; }
    }
    if (!this.visible || gen !== this.gen) return;
    if (!focused) {
      const now = await this.system.foreground().catch(() => null);
      if (gen !== this.gen) return;
      const mainHwnd = this.mainHwnd ? Number(this.mainHwnd()) : 0;
      const inGrace = !this.opened || Date.now() - (this.openedAt || Date.now()) < 2000 || Date.now() - this.shownAt < 6000;
      // The launcher in front during the opening is the dance, not a
      // switch: the guard below reclaims and decides once settled.
      // Closing here threw the user onto Home, same as the guard did.
      if ((!now || Number(now.hwnd) !== Number(hwnd)) && !(now && Number(now.hwnd) === mainHwnd) && !inGrace) {
        // Never leave a menu up that can't be navigated.
        await this.hideNow({ restoreFocus: !this.overLauncher });
        return;
      }
    }
    clearInterval(this.focusTimer);
    let elsewhere = 0;
    let heldForeground = focused;
    let ticking = false;
    const inGrace = () => !this.opened
      || Date.now() - (this.openedAt || Date.now()) < 2000
      || (!heldForeground && Date.now() - this.shownAt < 6000);
    this.focusTimer = setInterval(async () => {
      if (ticking) return;
      ticking = true;
      try {
      if (!this.visible || !this.win || gen !== this.gen) return clearInterval(this.focusTimer);
      // Keep the pad forwarded while the menu is up (heals a lost flip).
      this.system.setPadForward(true).catch(() => {});
      const fg = await this.system.foreground().catch(() => null);
      if (!this.visible || !fg || gen !== this.gen) return;
      const fgHwnd = Number(fg.hwnd);
      if (fgHwnd === Number(hwnd)) { elsewhere = 0; heldForeground = true; return; }
      if (this.opened && !this.openedAt) this.openedAt = Date.now();
      const mainHwnd = this.mainHwnd ? Number(this.mainHwnd()) : 0;
      if (mainHwnd && fgHwnd === mainHwnd) {
        // The launcher itself in front. Only once the menu has settled
        // is that the user switching to it (Xbox switcher): menu goes
        // quietly, focus stays there. During the opening dance it is
        // just as likely the game/app under the menu losing the
        // foreground and Windows handing it to the launcher behind —
        // closing then threw the user onto the home screen without
        // Home ever being pressed, in any game or app. Same opening
        // grace foreign windows get: reclaim the menu's focus.
        if (inGrace()) {
          elsewhere = 0;
          await this.system.focusWindow(hwnd);
          if (this.win && gen === this.gen) { this.win.focus(); this.win.moveTop(); }
          return;
        }
        this.overLauncher = true;
        await this.hideNow({ restoreFocus: false });
        return;
      }
      const fgIdent = { pid: fg.pid, name: fg.name || '' };
      const sameApp = !SHELL_NAMES.has(stem(fg.name))
        && ((this.prevForeground && fgHwnd === Number(this.prevForeground)) || sameAppFamily(this.prevIdentity, fgIdent));
      if (sameApp) {
        // Same app, possibly another of its processes (stores swap
        // foreground windows/pids): reclaim, and remember that window.
        elsewhere = 0;
        this.prevForeground = fgHwnd;
        this.prevIdentity = fgIdent;
        await this.system.focusWindow(hwnd);
        this.win.moveTop();
      } else if (inGrace()) {
        // Grace: not before the page answered overlay:open + ~2 s —
        // a foreign foreground while opening is often the app under
        // the menu still swapping processes. The watchdog in show()
        // is the fail-safe when the page never answers.
        elsewhere = 0;
      } else if (++elsewhere >= 2) {
        // Game Bar / Xbox switcher / another app: don't fight it.
        await this.hideNow({ restoreFocus: false });
      }
      } finally { ticking = false; }
    }, 400);
  }

  /** Ask the overlay page to play its closing animation (it calls hideNow after). */
  stuck() {
    if (!this.visible) return false;
    const age = Date.now() - (this.shownAt || 0);
    // Never answered, or host thinks it is up but its window is not on
    // screen (no leaving state in this build): next PS starts fresh.
    return (!this.opened && age > 4000)
      || (age > 800 && this.win && !this.win.isDestroyed() && !this.win.isVisible());
  }

  requestClose() {
    if (!this.visible) return;
    if (this.stuck()) { this.hideNow({ restoreFocus: true }); return; }
    this.send('overlay:close');
    clearTimeout(this.hideTimer);
    const gen = this.gen;
    this.hideTimer = setTimeout(() => { if (gen === this.gen) this.hideNow(); }, 900);
  }

  async hideNow({ restoreFocus = true } = {}) {
    if (!this.win || !this.visible) return;
    this.visible = false;
    this.gen++;
    clearTimeout(this.hideTimer);
    clearTimeout(this.openTimer);
    clearInterval(this.focusTimer);
    if (this.overLauncher) restoreFocus = false;
    if (restoreFocus) {
      // A foreign window in front (the app switched to through Xbox)
      // keeps the focus; never yank it back into the game.
      const fg = await this.system.foreground().catch(() => null);
      if (fg && fg.hwnd) {
        const fgHwnd = Number(fg.hwnd);
        const mainHwnd = this.mainHwnd ? Number(this.mainHwnd()) : 0;
        if (fgHwnd !== Number(this.hwndOf(this.win)) && fgHwnd !== mainHwnd && fgHwnd !== Number(this.prevForeground)) {
          restoreFocus = false;
        }
      }
    }
    await Promise.race([Promise.resolve(this.system.setPadForward(false)).catch(() => {}), new Promise((r) => setTimeout(r, 800))]);
    // Whatever is still open in the page goes too (it opened the launcher, or
    // the game ended), so it never shows up again with the next menu or toast.
    this.send('overlay:hidden');
    if ((this.toastUntil || 0) > Date.now()) {
      // A notification arrived while the menu was open (e.g. "Screenshot
      // saved" right after the capture menu closed): leave it on screen,
      // click-through, until it ends.
      this.win.setIgnoreMouseEvents(true);
      this.toastShown = true;
      this.holdForToasts();
    } else {
      this.win.hide();
      this.awake(false);
    }
    // Resume a paused game before it gets focus back.
    await this.onVisibility(false, restoreFocus);
    if (restoreFocus && this.prevForeground) {
      const ok = await this.system.focusWindow(this.prevForeground).catch(() => false);
      // That window died: the same app through its helper process.
      if (!ok && this.prevIdentity && this.prevIdentity.pid) {
        await this.system.request('focusProc', { pid: this.prevIdentity.pid }, 4000).catch(() => false);
      }
    }
    this.prevForeground = null;
    this.prevIdentity = null;
  }

  toggle(info) {
    if (this.visible) this.requestClose();
    else this.show(info);
  }

  destroy() {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}

module.exports = { OverlayManager };
