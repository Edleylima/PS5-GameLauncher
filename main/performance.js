// Performance Mode (Settings › System › Performance): free a weak
// processor for the game in front. The Electron mirror of
// src-tauri/src/performance.rs. Closing the other stores is the
// renderer's existing close-unused-stores path; this owns high process
// priority and the High performance power plan while a game runs, plus
// pausing downloads before a launch. Everything is best effort and
// reversible: a failure never stops a game opening, Apps-tab tools are
// never touched, and the previous power plan is remembered in settings
// so even a crash leaves a way back on the next start.

const { execFile } = require('child_process');

const HIGH_PERFORMANCE = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';

function validGuid(s) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''));
}

/** The scheme GUID in `powercfg /getactivescheme` output, any language. */
function parseActiveScheme(output) {
  const m = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(String(output || ''));
  return m ? m[0].toLowerCase() : null;
}

function powercfg(args) {
  return new Promise((resolve) => {
    execFile('powercfg', args, { windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout || '')));
  });
}

class PerformanceMode {
  /**
   * @param {object} o
   * @param {{ data: object, saveNow(): void }} o.settings
   * @param {object} o.monitor GameMonitor
   * @param {object} o.system SystemBridge (procQos)
   * @param {object} o.library
   * @param {object} o.downloads SteamDownloads
   * @param {() => boolean} o.launcherInFront
   * @param {() => boolean} o.menuOverGame quick menu / toast over the game
   */
  constructor({ settings, monitor, system, library, downloads, launcherInFront, menuOverGame }) {
    this.settings = settings;
    this.monitor = monitor;
    this.system = system;
    this.library = library;
    this.downloads = downloads;
    this.launcherInFront = launcherInFront;
    this.menuOverGame = menuOverGame;
    this.highPid = null;
    this.powerActive = false;
    this.powerSettled = false;
    this.chain = Promise.resolve();
  }

  /** Performance Mode and one of its parts (parts default on). */
  part(key) {
    return this.settings.data.performanceMode === true && this.settings.data[key] !== false;
  }

  /**
   * Before a game opens: pause the downloads that can be paused. Steam
   * downloads restart Steam in the background (never while a game
   * runs); the Epic Games Launcher cannot be paused from outside, so
   * the renderer keeps Epic open while it downloads. The game being
   * opened is never paused.
   */
  async prepare(gameId) {
    if (!this.part('performancePauseDownloads') || this.monitor.hasGame()) {
      return { pausedSteamDownloads: false, pausedLauncherDownloads: 0 };
    }
    const game = this.library.find(gameId);
    if (game && this.monitor.isApp(gameId)) {
      return { pausedSteamDownloads: false, pausedLauncherDownloads: 0 };
    }
    const pausedSteamDownloads = await this.downloads.pauseActive(game && game.steamAppId).catch(() => false);
    return { pausedSteamDownloads, pausedLauncherDownloads: 0 };
  }

  wantHigh() {
    if (!this.part('performanceHighPriority') || this.launcherInFront() || this.menuOverGame()) return null;
    const cur = this.monitor.current();
    if (!cur || this.monitor.hasAntiCheat(cur.id)) return null; // anti-cheat processes are left alone
    return cur.pid;
  }

  /** Follow the running game; transitions only, nothing polls. */
  reconcile() {
    const run = async () => {
      const want = this.wantHigh();
      if (want !== this.highPid) {
        if (this.highPid) {
          await this.system.request('procQos', { pids: [this.highPid], eco: false, lower: false, game: true, high: false }, 3000).catch(() => {});
        }
        if (want) {
          await this.system.request('procQos', { pids: [want], eco: false, lower: false, game: true, high: true }, 3000).catch(() => {});
        }
        this.highPid = want;
      }
      const wantPower = this.part('performancePowerPlan') && this.monitor.hasGame();
      // A remembered plan with no game running is owed back even when
      // this session never switched it (the launcher crashed last time).
      const owed = !wantPower && !!this.previousPlan();
      if ((wantPower && !this.powerActive && !this.powerSettled) || (!wantPower && (this.powerActive || owed))) {
        const done = wantPower ? await this.activatePower() : await this.restorePower();
        if (wantPower) {
          this.powerActive = done;
          this.powerSettled = true;
        } else if (done) {
          this.powerActive = false;
          this.powerSettled = false;
        }
      }
    };
    this.chain = this.chain.then(run, run);
    return this.chain;
  }

  previousPlan() {
    const p = this.settings.data.performancePreviousPowerPlan;
    return validGuid(p) ? String(p).toLowerCase() : null;
  }

  rememberPrevious(plan) {
    this.settings.data.performancePreviousPowerPlan = plan;
    this.settings.saveNow();
  }

  async activeScheme() {
    const out = await powercfg(['/getactivescheme']);
    return out && parseActiveScheme(out);
  }

  /** Switch to High performance, remembering the plan in use. A PC
   *  already on it by the user's own choice is left exactly as is. */
  async activatePower() {
    const current = await this.activeScheme();
    if (!current) return false;
    if (current === HIGH_PERFORMANCE) {
      const previous = this.previousPlan();
      return !!previous && previous !== HIGH_PERFORMANCE; // ours from a crashed session
    }
    this.rememberPrevious(current);
    if ((await powercfg(['/setactive', HIGH_PERFORMANCE])) !== null) return true;
    this.rememberPrevious(null);
    return false;
  }

  /** Give the remembered plan back; a plan the user picked meanwhile wins. */
  async restorePower() {
    const previous = this.previousPlan();
    if (!previous) return true;
    if (previous === HIGH_PERFORMANCE) {
      this.rememberPrevious(null);
      return true;
    }
    const current = await this.activeScheme();
    if (!current) return false; // keep the memory: next start tries again
    if (current !== HIGH_PERFORMANCE) {
      this.rememberPrevious(null);
      return true;
    }
    if ((await powercfg(['/setactive', previous])) === null) return false;
    this.rememberPrevious(null);
    return true;
  }

  /** The launcher is going away: give the power plan back now. */
  async restorePowerNow() {
    if ((this.powerActive || this.previousPlan()) && (await this.restorePower())) this.powerActive = false;
  }
}

module.exports = { PerformanceMode, parseActiveScheme, validGuid, HIGH_PERFORMANCE };
