// "Close stores" (quick menu) and the optional "close unused stores when a
// game starts" / Performance Mode setting. The Electron mirror of
// src-tauri/src/stores.rs: Steam is asked to shut down gracefully through
// its own executable, but only when it is already running (with Steam
// closed, -shutdown would start it). Epic, Ubisoft Connect and the EA App
// are asked to close with taskkill, given a few seconds, and only what is
// still running is forced. Only the store clients named here are touched:
// never the launcher, never a game, never an Apps-tab tool. The result's
// wasOpen names the stores that were really open before closing (one
// tasklist snapshot), so the message can name only those.

const { execFile, spawn } = require('child_process');
const fs = require('fs');

const STORES = {
  // processes: every image that means the store is open (detection only;
  // closing still uses graceful/force). Steam is never forced.
  steam: { graceful: ['steam.exe'], force: [], processes: ['steam.exe'] },
  epic: {
    graceful: ['EpicGamesLauncher.exe'],
    force: ['EpicGamesLauncher.exe', 'EpicWebHelper.exe'],
    processes: ['EpicGamesLauncher.exe', 'EpicWebHelper.exe'],
  },
  ubisoft: {
    graceful: ['UbisoftConnect.exe', 'upc.exe'],
    force: ['UbisoftConnect.exe', 'upc.exe', 'UplayWebCore.exe'],
    processes: ['UbisoftConnect.exe', 'upc.exe', 'UplayWebCore.exe'],
  },
  ea: {
    graceful: ['EADesktop.exe', 'EALauncher.exe'],
    force: ['EADesktop.exe', 'EALauncher.exe'],
    processes: ['EADesktop.exe', 'EALauncher.exe'],
  },
};
const ALL = Object.keys(STORES);

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout || '') }));
  });
}

/**
 * Which of `names` were open in a `tasklist /NH` snapshot (store order).
 * The image name starts its line, so a lookalike ("notsteam.exe") never
 * counts as the store.
 */
function wasOpenFromTasklist(stdout, names) {
  const lines = String(stdout || '')
    .toLowerCase()
    .split(/\r?\n/)
    .map((line) => line.trimStart());
  return (names || []).filter(
    (name) =>
      STORES[name] &&
      STORES[name].processes.some((image) => {
        const img = image.toLowerCase();
        return lines.some((line) => line.startsWith(img) && (line.length === img.length || /\s/.test(line[img.length])));
      })
  );
}

async function steamExe() {
  const { ok, stdout } = await run('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamExe']);
  if (!ok) return null;
  const m = /SteamExe\s+REG_SZ\s+(.+)/i.exec(stdout);
  const exe = m && m[1].trim();
  return exe && fs.existsSync(exe) ? exe : null;
}

const taskkill = (image, force) => run('taskkill', force ? ['/F', '/IM', image] : ['/IM', image]).then((r) => r.ok);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function closeExcept(keepNames) {
  const keep = new Set((keepNames || []).filter((name) => ALL.includes(name)));
  const closing = ALL.filter((name) => !keep.has(name));
  // Which of them are really open, before anything is closed. One tasklist
  // for every store; on failure wasOpen is null (the message stays generic
  // rather than claiming no store was open) and Steam is not asked to shut
  // down (the safe answer, as before).
  const { ok: listed, stdout: tasklist } = await run('tasklist', ['/NH']);
  const wasOpen = listed ? wasOpenFromTasklist(tasklist, closing) : null;
  let steamShutdown = false;
  if (wasOpen && wasOpen.includes('steam')) {
    const exe = await steamExe();
    if (exe) {
      try {
        spawn(exe, ['-shutdown'], { windowsHide: true, stdio: 'ignore', detached: true }).unref();
        steamShutdown = true;
      } catch {}
    }
    if (!steamShutdown) await taskkill('steam.exe', false);
  }
  for (const name of closing) {
    if (name === 'steam') continue;
    for (const image of STORES[name].graceful) await taskkill(image, false);
  }
  // One short wait for every store together. Nothing polls afterwards.
  await sleep(3000);
  const forced = [];
  for (const name of closing) {
    for (const image of STORES[name].force) {
      if (await taskkill(image, true)) forced.push(image);
    }
  }
  return { ok: true, steamShutdown, kept: [...keep], closed: closing, wasOpen, forced };
}

module.exports = {
  closeStores: () => closeExcept([]),
  closeStoresExcept: (keep, protectedStores) => closeExcept([...(keep || []), ...(protectedStores || [])]),
  wasOpenFromTasklist,
};
