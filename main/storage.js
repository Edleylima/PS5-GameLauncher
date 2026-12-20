// Settings › Storage › Games and Apps, like the PS5's storage screens: the
// PC's drives, the games installed on each with their size, and deleting them.
// Steam games are uninstalled the way Steam does it (main/steamdownloads.js);
// Epic games are uninstalled here too, without opening the Epic Games
// Launcher (main/epicuninstall.js decides when that is safe); a PC game's
// folder is only deleted when it is clearly that game's own.

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { shell } = require('electron');
const { similarity } = require('./scanner');
const { planEpicUninstall, filterInstallations, epicRunningFromTasklist, epicBusyItem } = require('./epicuninstall');

// Still uninstalled in their own launcher: no safe record to remove here.
const LAUNCHERS = { ubisoft: 'Ubisoft Connect', xbox: 'the Xbox app' };
// Why an Epic game was refused, as the renderer says it (views/storage.js).
const EPIC_REFUSALS = {
  'epic-no-manifest': 'No Epic install record was found: uninstall it in the Epic Games Launcher',
  'epic-mismatch': 'Its Epic install record doesn’t match its folder: uninstall it in the Epic Games Launcher',
  'epic-path': 'Its folder isn’t clear: delete it yourself',
  shared: 'Shares its program with other games',
};
const SHORTCUT = /\.(lnk|url)$/i;

const lower = (p) => path.normalize(String(p || '')).replace(/[\\/]+$/, '').toLowerCase();
/** a is b, or b is inside a. */
const contains = (a, b) => {
  const x = lower(a);
  const y = lower(b);
  return y === x || y.startsWith(x + path.sep);
};

/** Bytes in a folder (files only; links and junctions aren't followed), or in one file. */
async function folderSize(dir) {
  try {
    const st = await fsp.lstat(dir);
    if (st.isFile()) return st.size;
  } catch {
    return 0;
  }
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    const files = [];
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(path.join(d, e.name));
      else if (e.isFile()) files.push(path.join(d, e.name));
    }
    for (let i = 0; i < files.length; i += 64) {
      const sizes = await Promise.all(files.slice(i, i + 64).map((f) => fsp.lstat(f).then((s) => s.size, () => 0)));
      for (const n of sizes) total += n;
    }
  }
  return total;
}

class Storage {
  constructor({ library, system, steam, monitor, settings, dataDir, send }) {
    this.library = library;
    this.system = system;
    this.steam = steam;
    this.monitor = monitor;
    this.settings = settings;
    this.send = send;
    this.cacheFile = path.join(dataDir, 'game-sizes.json');
    this.sizes = new Map(); // lower(root) -> bytes
    this.measured = new Set(); // roots measured since the launcher started
    this.measuring = null;
    this.deleting = false;
    try {
      for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')))) this.sizes.set(k, Number(v) || 0);
    } catch {}
  }

  /** Folders a game folder may never be (or contain): system, user and library roots. */
  protectedPaths() {
    const env = process.env;
    const home = os.homedir();
    const list = [
      env.SystemRoot || 'C:\\Windows',
      env.ProgramFiles,
      env['ProgramFiles(x86)'],
      env.ProgramData,
      path.dirname(home),
      home,
      ...['Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Videos', 'AppData'].map((d) => path.join(home, d)),
      ...(this.settings.data.folders || []),
    ];
    if (this.steam && this.steam.steamPath) list.push(this.steam.steamPath, ...(this.steam.libs || []).flatMap((l) => [l, path.join(l, 'common'), path.dirname(l)]));
    return list.filter(Boolean);
  }

  /** Folders an Epic install folder may not sit inside: Windows, ProgramData, and where saves live. */
  insideGuardPaths() {
    const env = process.env;
    const home = os.homedir();
    return [env.SystemRoot || 'C:\\Windows', env.ProgramData, path.join(home, 'Documents'), path.join(home, 'AppData')].filter(Boolean);
  }

  /** Epic's classic manifests folder (the registry says where, as in scanner.js), looked up once. */
  epicManifestsDir() {
    if (this._epicManifestsDir !== undefined) return this._epicManifestsDir;
    let dir = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';
    try {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\WOW6432Node\\Epic Games\\EpicGamesLauncher', '/v', 'AppDataPath'], { windowsHide: true, encoding: 'utf8' });
      const m = out.match(/REG_\w+\s+(.+)\s*$/m);
      if (m && fs.existsSync(path.join(m[1].trim(), 'Manifests'))) dir = path.join(m[1].trim(), 'Manifests');
    } catch {}
    return (this._epicManifestsDir = dir);
  }

  /**
   * Epic's own install records: the classic .item manifests and the new
   * launcher's installations.jsonl (latest entry per installation, as
   * scanner.js reads it). Cached by the files' stamps; Storage asks often
   * (every size that comes in), Epic's records change rarely.
   */
  epicRecords() {
    const manifestsDir = this.epicManifestsDir();
    const v2Base = path.join(process.env.LOCALAPPDATA || '', 'com.epicgames.eglv2');
    const v2File = path.join(v2Base, 'installations.jsonl');
    const stampOf = (f) => {
      try {
        const st = fs.statSync(f);
        return `${st.mtimeMs}:${st.size}`;
      } catch {
        return '-';
      }
    };
    let names = [];
    try {
      names = fs.readdirSync(manifestsDir).filter((f) => /\.item$/i.test(f)).sort();
    } catch {}
    const stamp = `${manifestsDir}|${names.join(',')}|${stampOf(manifestsDir)}|${stampOf(v2File)}`;
    if (this._epicRecords && this._epicRecords.stamp === stamp) return this._epicRecords;
    const manifests = [];
    for (const f of names) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(manifestsDir, f), 'utf8').replace(/^\uFEFF/, ''));
        manifests.push({ file: path.join(manifestsDir, f), appName: j.AppName || '', mainGameAppName: j.MainGameAppName || '', installLocation: j.InstallLocation || '' });
      } catch {}
    }
    const latest = new Map();
    try {
      for (const line of fs.readFileSync(v2File, 'utf8').split(/\r?\n/).slice(1)) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line);
          if (e && e.installationId) latest.set(String(e.installationId), e);
        } catch {}
      }
    } catch {}
    const v2 = [...latest.values()].map((e) => ({
      installationId: String(e.installationId),
      artifactId: e.artifactId || '',
      dir: e.dir || '',
      complete: !!e.complete,
      parentInstallationId: e.parentInstallationId ? String(e.parentInstallationId) : '',
    }));
    return (this._epicRecords = { stamp, manifests, v2, v2Base, v2File });
  }

  /** The uninstall plan for an Epic game (main/epicuninstall.js), against the other games. */
  epicPlan(g, games, guard) {
    const others = games
      .filter((o) => o !== g && o.id !== g.id && o.installed !== false)
      .flatMap((o) => [o.installDir, Storage.exeOf(o)])
      .filter(Boolean);
    const rec = this.epicRecords();
    return planEpicUninstall({ game: g, manifests: rec.manifests, v2: rec.v2, guard, insideGuard: this.insideGuardPaths(), others });
  }

  /** The program a shortcut or manually added game starts. */
  static exeOf(g) {
    const t = g.exe || (g.launch && g.launch.type === 'exe' ? g.launch.target : '');
    return t && path.isAbsolute(t) ? t : '';
  }

  /**
   * Where a game lives and whether the launcher may delete it.
   * PC games added as shortcuts point at their program; their folder is the
   * outermost folder above it named like the game (e.g. G:\Cyberpunk 2077 for
   * G:\Cyberpunk 2077\Cyberpunk 2077\bin\x64\Cyberpunk2077.exe). It is not
   * deletable when that can't be told, when the program is shared (one
   * emulator for several games), or when the folder holds other games or a
   * system or library folder.
   */
  locate(g, games, guard) {
    if (g.installed === false) return null;
    if (g.source === 'steam') {
      if (!g.installDir || path.basename(g.installDir).toLowerCase() === 'common' || !fs.existsSync(g.installDir)) return null;
      return { root: g.installDir, deletable: true };
    }
    // An emulated game is its ROM file (the emulator is shared, never deleted).
    if (g.source === 'emulator') {
      if (!g.path || !fs.existsSync(g.path)) return null;
      return { root: g.path, deletable: true };
    }
    // Epic: deletable only with a plan epicuninstall.js accepts (a matching
    // Epic install record and a folder that is clearly the game's own).
    if (g.source === 'epic') {
      if (!g.installDir || !fs.existsSync(g.installDir)) return null;
      const plan = this.epicPlan(g, games, guard);
      return { root: g.installDir, deletable: plan.ok, reason: plan.ok ? null : plan.reason };
    }
    if (LAUNCHERS[g.source]) {
      if (!g.installDir || !fs.existsSync(g.installDir)) return null;
      return { root: g.installDir, deletable: false, reason: 'launcher', launcher: LAUNCHERS[g.source] };
    }
    const exe = Storage.exeOf(g);
    let root = null;
    if (g.source === 'folder' && g.installDir && !SHORTCUT.test(g.path || '')) root = g.installDir;
    else if (exe) {
      for (let dir = path.dirname(exe); dir !== path.dirname(dir); dir = path.dirname(dir)) {
        if (similarity(path.basename(dir), g.name) >= 0.5) root = dir;
      }
    }
    if (!exe && !root) return null; // a link to a website or a store: nothing on disk
    const where = root || exe;
    if (!fs.existsSync(where)) return null;
    if (exe && games.some((o) => o !== g && lower(Storage.exeOf(o)) === lower(exe))) return { root: null, drive: where, deletable: false, reason: 'shared' };
    if (!root) return { root: null, drive: where, deletable: false, reason: 'unknown' };
    const others = games.filter((o) => o !== g && o.installed !== false).flatMap((o) => [o.installDir, Storage.exeOf(o)]).filter(Boolean);
    const unsafe =
      path.parse(root).root.toLowerCase() === lower(root) + path.sep ||
      guard.some((p) => contains(root, p) || lower(p) === lower(root)) ||
      others.some((p) => contains(root, p));
    return unsafe ? { root, deletable: false, reason: 'unknown' } : { root, deletable: true };
  }

  async drives() {
    let list = null;
    try {
      list = await this.system.request('drives', {}, 5000);
    } catch {}
    if (!Array.isArray(list)) {
      // Without the helper: every drive letter that answers.
      list = [];
      for (const l of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        try {
          const st = await fsp.statfs(`${l}:\\`);
          list.push({ root: `${l}:\\`, label: '', total: Number(st.blocks) * Number(st.bsize), free: Number(st.bavail) * Number(st.bsize) });
        } catch {}
      }
    }
    return list.map((d) => ({ ...d, letter: d.root.slice(0, 2).toUpperCase() }));
  }

  /** Drives and installed games, with the sizes known so far (the rest are measured in the background). */
  async info() {
    const games = this.library.games;
    const guard = this.protectedPaths();
    const running = new Set(this.monitor.list().map((r) => r.id));
    const items = [];
    for (const g of games) {
      const at = this.locate(g, games, guard);
      if (!at) continue;
      const key = at.root ? lower(at.root) : null;
      let size = null;
      if (g.source === 'steam' && g.sizeOnDisk > 0) size = g.sizeOnDisk;
      else if (key && this.sizes.has(key)) size = this.sizes.get(key);
      items.push({
        id: g.id,
        name: g.name,
        source: g.source,
        category: g.category || 'game',
        root: at.root,
        drive: path.parse(at.root || at.drive).root.slice(0, 2).toUpperCase(),
        size,
        lastUsed: Math.max(g.lastPlayed || 0, g.steamLastPlayed || 0),
        addedAt: g.addedAt || 0,
        running: running.has(g.id),
        deletable: at.deletable,
        reason: at.reason || null,
        launcher: at.launcher || null,
      });
    }
    this.measure(items);
    const drives = (await this.drives()).map((d) => {
      const on = items.filter((it) => it.drive === d.letter);
      return { ...d, count: on.length, games: on.reduce((n, it) => n + (it.size || 0), 0) };
    });
    return { drives, games: items, deleting: this.deleting };
  }

  /** Folder sizes not measured yet in this run: one after another, telling the window as they come in. */
  measure(items) {
    const todo = items.filter((it) => it.root && !(it.source === 'steam' && it.size) && !this.measured.has(lower(it.root)));
    if (!todo.length || this.measuring) return;
    this.measuring = (async () => {
      let last = 0;
      for (const it of todo) {
        const key = lower(it.root);
        if (this.measured.has(key)) continue;
        this.measured.add(key);
        this.sizes.set(key, await folderSize(it.root));
        if (Date.now() - last > 700) {
          last = Date.now();
          this.send('storage:changed');
        }
      }
      fsp.writeFile(this.cacheFile, JSON.stringify(Object.fromEntries(this.sizes))).catch(() => {});
      this.send('storage:changed');
    })().finally(() => {
      this.measuring = null;
    });
  }

  /**
   * Close the Epic Games Launcher (it keeps its install list in memory and
   * would write a removed game back, as Steam would) and say whether it is
   * really closed. Asked politely first, forced only after a few seconds,
   * as "Close stores" does; it is not started again.
   */
  async closeEpic() {
    const run = (cmd, args) =>
      new Promise((resolve) => execFile(cmd, args, { windowsHide: true }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout || '') })));
    const listed = await run('tasklist', ['/NH']);
    if (!listed.ok) return false; // can't tell: don't delete under a maybe-open Epic
    if (!epicRunningFromTasklist(listed.stdout)) return true;
    await run('taskkill', ['/IM', 'EpicGamesLauncher.exe']);
    await new Promise((r) => setTimeout(r, 3000));
    let now = await run('tasklist', ['/NH']);
    if (now.ok && !epicRunningFromTasklist(now.stdout)) return true;
    await run('taskkill', ['/F', '/IM', 'EpicGamesLauncher.exe']);
    await run('taskkill', ['/F', '/IM', 'EpicWebHelper.exe']);
    await new Promise((r) => setTimeout(r, 500));
    now = await run('tasklist', ['/NH']);
    return now.ok && !epicRunningFromTasklist(now.stdout);
  }

  /**
   * Uninstall one Epic game: Epic's records are set aside first (manifests
   * renamed, the installations.jsonl entry removed), then the install
   * folder(s) the plan names are deleted for good. If the folder can't go,
   * the records are put back, so Epic still sees the install it had. Saves
   * and settings outside the install folder are never touched.
   */
  async removeEpic(g, games, guard) {
    this._epicRecords = null; // Epic just closed: read its records as they now stand
    const plan = this.epicPlan(g, games, guard);
    if (!plan.ok) throw new Error(EPIC_REFUSALS[plan.reason] || 'It can’t be deleted here.');
    // A junction or link where the folder should be: deleting through it
    // could take the real folder elsewhere with it.
    for (const root of [plan.root, ...plan.extraRoots]) {
      const st = await fsp.lstat(root).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new Error(EPIC_REFUSALS['epic-path']);
    }
    const rec = this.epicRecords();
    const renamed = [];
    let v2Original = null;
    const restore = async () => {
      for (const [from, to] of renamed.reverse()) await fsp.rename(to, from).catch(() => {});
      if (v2Original !== null) await fsp.writeFile(rec.v2File, v2Original).catch(() => {});
      this._epicRecords = null;
    };
    try {
      for (const file of plan.manifestFiles) {
        let bak = `${file}.ps5launcher-uninstall-bak`;
        if (fs.existsSync(bak)) bak = `${bak}-${Date.now()}`;
        await fsp.rename(file, bak);
        renamed.push([file, bak]);
      }
      if (plan.v2Ids.length) {
        v2Original = await fsp.readFile(rec.v2File, 'utf8');
        const { text, removed } = filterInstallations(v2Original, plan.v2Ids);
        if (removed) {
          const tmp = `${rec.v2File}.ps5launcher-tmp`;
          await fsp.writeFile(tmp, text);
          await fsp.rename(tmp, rec.v2File);
        } else v2Original = null;
      }
    } catch (err) {
      await restore();
      throw new Error('Epic’s install record couldn’t be removed, so nothing was deleted.');
    }
    try {
      for (const root of [plan.root, ...plan.extraRoots]) {
        await fsp.rm(root, { recursive: true, force: true, maxRetries: 3 });
        if (fs.existsSync(root)) throw new Error('Some files are in use.');
        this.sizes.delete(lower(root));
      }
    } catch (err) {
      await restore();
      throw err;
    }
    // Gone: the set-aside records and the new launcher's imported copy go too.
    for (const [, bak] of renamed) await fsp.rm(bak, { force: true }).catch(() => {});
    for (const id of plan.v2Ids) {
      await fsp.rm(path.join(rec.v2Base, 'import-scan', 'v1-items', `${id}.item`), { force: true }).catch(() => {});
    }
    this._epicRecords = null;
  }

  /**
   * Delete games: Steam ones through one quiet Steam restart, Epic ones by
   * removing Epic's install record and the game's folder (removeEpic), PC
   * ones by deleting their folder (for good) and putting their shortcut in
   * the Recycle Bin so the library forgets them. Returns what went and
   * what didn't.
   */
  async remove(ids) {
    if (this.deleting) throw new Error('Games are being deleted already.');
    const games = this.library.games;
    const guard = this.protectedPaths();
    const running = new Set(this.monitor.list().map((r) => r.id));
    const downloads = this.steam && this.steam.publicState ? this.steam.publicState().items : [];
    const deleted = [];
    const failed = [];
    const steam = [];
    const epic = [];
    const pc = [];
    for (const id of ids || []) {
      const g = this.library.find(String(id));
      const at = g && this.locate(g, games, guard);
      if (!g || !at || !at.deletable) failed.push({ id, error: (g && g.source === 'epic' && at && EPIC_REFUSALS[at.reason]) || 'It can’t be deleted here.' });
      else if (running.has(g.id)) failed.push({ id, error: 'Close the game first.' });
      else if (g.source === 'epic' && epicBusyItem(downloads, g.id)) failed.push({ id, error: 'Stop its download in Epic first.' });
      else if (g.source === 'steam') steam.push(g);
      else if (g.source === 'epic') epic.push(g);
      else pc.push({ g, root: at.root });
    }
    this.deleting = true;
    this.send('storage:changed');
    try {
      if (steam.length) {
        try {
          const gone = new Set(await this.steam.uninstall(steam.map((g) => g.steamAppId)));
          for (const g of steam) (gone.has(String(g.steamAppId)) ? deleted : failed).push(gone.has(String(g.steamAppId)) ? g.id : { id: g.id, error: 'Steam kept it.' });
        } catch (err) {
          for (const g of steam) failed.push({ id: g.id, error: err.message });
        }
      }
      if (epic.length) {
        if (!(await this.closeEpic())) {
          for (const g of epic) failed.push({ id: g.id, error: 'Close the Epic Games Launcher first, then try again.' });
        } else {
          for (const g of epic) {
            try {
              await this.removeEpic(g, games, guard);
              deleted.push(g.id);
            } catch (err) {
              failed.push({ id: g.id, error: err.message });
            }
          }
        }
      }
      for (const { g, root } of pc) {
        try {
          await fsp.rm(root, { recursive: true, force: true, maxRetries: 3 });
          if (fs.existsSync(root)) throw new Error('Some files are in use.');
          if (SHORTCUT.test(g.path || '') && fs.existsSync(g.path)) await shell.trashItem(g.path).catch(() => {});
          if (g.source === 'manual') this.library.forget(g.id);
          this.sizes.delete(lower(root));
          deleted.push(g.id);
        } catch (err) {
          failed.push({ id: g.id, error: err.message });
        }
      }
    } finally {
      this.deleting = false;
    }
    if (deleted.length) await this.library.scan({ silent: true });
    this.send('storage:changed');
    return { deleted, failed };
  }
}

module.exports = { Storage, folderSize };
