// Settings › Storage › Games and Apps, like the PS5's storage screens: the
// PC's drives, the games installed on each with their size, and deleting them.
// Steam games are uninstalled the way Steam does it (main/steamdownloads.js);
// Epic games are uninstalled here too, without opening the Epic Games
// Launcher (main/epicuninstall.js decides when that is safe); a PC game's
// folder is only deleted when it is clearly that game's own
// (main/storageplan.js). Two entries for one install (Limbo PC + Limbo
// Epic) never block each other: either one uninstalls the install, and
// both entries go.

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { shell } = require('electron');
const { planEpicUninstall, filterInstallations, epicRunningFromTasklist, epicBusyItem } = require('./epicuninstall');
const { duplicateGames, distinctOtherPaths, planPcUninstall } = require('./storageplan');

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
    this.dataDir = dataDir;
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
   * Epic's own install records: the classic .item manifests, the new
   * launcher's imported copies of them (import-scan/v1-items) and its
   * installations.jsonl (latest entry per installation, as scanner.js
   * reads it), plus Legendary's installed.json. Cached by the files'
   * stamps; Storage asks often (every size that comes in), Epic's records
   * change rarely.
   */
  epicRecords() {
    const manifestsDir = this.epicManifestsDir();
    const v2Base = path.join(process.env.LOCALAPPDATA || '', 'com.epicgames.eglv2');
    const v2File = path.join(v2Base, 'installations.jsonl');
    const importedDir = path.join(v2Base, 'import-scan', 'v1-items');
    const legendaryFile = path.join(this.dataDir || '', 'legendary', 'installed.json');
    const stampOf = (f) => {
      try {
        const st = fs.statSync(f);
        return `${st.mtimeMs}:${st.size}`;
      } catch {
        return '-';
      }
    };
    const itemFiles = (dir) => {
      try {
        return fs.readdirSync(dir).filter((f) => /\.item$/i.test(f)).sort().map((f) => path.join(dir, f));
      } catch {
        return [];
      }
    };
    const files = [...itemFiles(manifestsDir), ...itemFiles(importedDir)];
    const stamp = `${files.map((f) => `${f}:${stampOf(f)}`).join('|')}|${stampOf(v2File)}|${stampOf(legendaryFile)}`;
    if (this._epicRecords && this._epicRecords.stamp === stamp) return this._epicRecords;
    const manifests = [];
    for (const file of files) {
      try {
        const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
        manifests.push({
          file,
          appName: j.AppName || '',
          mainGameAppName: j.MainGameAppName || '',
          installLocation: j.InstallLocation || '',
          displayName: j.DisplayName || '',
          categories: Array.isArray(j.AppCategories) ? j.AppCategories : [],
        });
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
      itemId: e.itemId || '',
      dir: e.dir || '',
      complete: !!e.complete,
      parentInstallationId: e.parentInstallationId ? String(e.parentInstallationId) : '',
    }));
    const legendaryPaths = {};
    try {
      const j = JSON.parse(fs.readFileSync(legendaryFile, 'utf8').replace(/^\uFEFF/, ''));
      for (const [app, e] of Object.entries(j || {})) if (e && e.install_path) legendaryPaths[app] = e.install_path;
    } catch {}
    return (this._epicRecords = { stamp, manifests, v2, v2Base, v2File, legendaryFile, legendaryPaths });
  }

  /** The uninstall plan for an Epic game (main/epicuninstall.js), against the other, different games. */
  epicPlan(g, games, guard) {
    const rec = this.epicRecords();
    const appName = String(g.id || '').replace(/^epic-/, '');
    return planEpicUninstall({
      game: g,
      manifests: rec.manifests,
      v2: rec.v2,
      legendaryPath: rec.legendaryPaths[appName] || null,
      guard,
      insideGuard: this.insideGuardPaths(),
      others: distinctOtherPaths(g, games),
    });
  }

  /** Folders a PC game's folder may not sit inside: Windows and ProgramData. */
  pcInsideGuardPaths() {
    return [process.env.SystemRoot || 'C:\\Windows', process.env.ProgramData].filter(Boolean);
  }

  /**
   * Where a game lives and whether the launcher may delete it, and how
   * (deleteKind). A duplicate entry for a store install deletes through
   * that store, so its record goes with the folder; a local game's folder
   * is storageplan.js's call. duplicateIds are the other entries for this
   * same install: they never block it, and they go with it.
   */
  locate(g, games, guard) {
    if (g.installed === false) return null;
    const duplicates = duplicateGames(g, games);
    const duplicateIds = duplicates.map((o) => o.id);
    if (g.source === 'steam') {
      if (!g.installDir || path.basename(g.installDir).toLowerCase() === 'common' || !fs.existsSync(g.installDir)) return null;
      return { root: g.installDir, deletable: true, deleteKind: 'steam', duplicateIds };
    }
    // An emulated game is its ROM file (the emulator is shared, never deleted).
    if (g.source === 'emulator') {
      if (!g.path || !fs.existsSync(g.path)) return null;
      return { root: g.path, deletable: true, deleteKind: 'emulator', duplicateIds };
    }
    if (g.source === 'epic') {
      if (!g.installDir || !fs.existsSync(g.installDir)) return null;
      const plan = this.epicPlan(g, games, guard);
      return {
        root: g.installDir,
        deletable: plan.ok,
        reason: plan.ok ? null : plan.reason,
        deleteKind: 'epic',
        orphan: !!plan.orphan,
        duplicateIds,
      };
    }
    if (LAUNCHERS[g.source]) {
      if (!g.installDir || !fs.existsSync(g.installDir)) return null;
      return { root: g.installDir, deletable: false, reason: 'launcher', launcher: LAUNCHERS[g.source], deleteKind: 'launcher', duplicateIds };
    }
    // A local entry that is really a store install (Limbo PC beside Limbo
    // Epic): uninstall through the store, record and folder together.
    const store = duplicates.find((o) => o.source === 'epic' || o.source === 'steam' || LAUNCHERS[o.source]);
    if (store) {
      const at = this.locate(store, games, guard);
      if (at) return { ...at, duplicateIds: [...new Set([store.id, ...duplicateIds])] };
    }
    const plan = planPcUninstall({ game: g, games, guard, insideGuard: this.pcInsideGuardPaths() });
    const where = plan.root || g.installDir || g.exe || (g.launch && g.launch.target) || '';
    if (!where || !fs.existsSync(where)) return null;
    return {
      root: plan.root,
      drive: plan.root ? null : where,
      deletable: plan.ok,
      reason: plan.ok ? null : plan.reason,
      deleteKind: 'pc',
      duplicateIds: plan.duplicates,
    };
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
        running: running.has(g.id) || (at.duplicateIds || []).some((id) => running.has(id)),
        deletable: at.deletable,
        reason: at.reason || null,
        launcher: at.launcher || null,
        deleteKind: at.deleteKind || g.source,
        orphan: !!at.orphan,
        duplicateIds: at.duplicateIds || [],
      });
    }
    this.measure(items);
    const drives = (await this.drives()).map((d) => {
      const on = items.filter((it) => it.drive === d.letter);
      const seenRoots = new Set();
      const gamesBytes = on.reduce((n, it) => {
        const key = it.root ? lower(it.root) : it.id;
        if (seenRoots.has(key)) return n;
        seenRoots.add(key);
        return n + (it.size || 0);
      }, 0);
      return { ...d, count: on.length, games: gamesBytes };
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
    let legendaryOriginal = null;
    const restore = async () => {
      for (const [from, to] of renamed.reverse()) await fsp.rename(to, from).catch(() => {});
      if (v2Original !== null) await fsp.writeFile(rec.v2File, v2Original).catch(() => {});
      if (legendaryOriginal !== null) await fsp.writeFile(rec.legendaryFile, legendaryOriginal).catch(() => {});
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
      if (plan.legendary) {
        legendaryOriginal = await fsp.readFile(rec.legendaryFile, 'utf8');
        const j = JSON.parse(legendaryOriginal.replace(/^\uFEFF/, ''));
        if (j && Object.prototype.hasOwnProperty.call(j, plan.appName)) {
          delete j[plan.appName];
          const tmp = `${rec.legendaryFile}.ps5launcher-tmp`;
          await fsp.writeFile(tmp, JSON.stringify(j, null, 2));
          await fsp.rename(tmp, rec.legendaryFile);
        } else legendaryOriginal = null;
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
   * the Recycle Bin so the library forgets them. Entries for the same
   * install are one operation: selecting Limbo PC, Limbo Epic, or both
   * uninstalls it once and both entries go. Returns what went and what
   * didn't.
   */
  async remove(ids) {
    if (this.deleting) throw new Error('Games are being deleted already.');
    const games = this.library.games;
    const guard = this.protectedPaths();
    const running = new Set(this.monitor.list().map((r) => r.id));
    const downloads = this.steam && this.steam.publicState ? this.steam.publicState().items : [];
    const deleted = [];
    const failed = [];
    const ops = [];
    const opByKey = new Map();
    for (const id of ids || []) {
      const g = this.library.find(String(id));
      const at = g && this.locate(g, games, guard);
      if (!g || !at || !at.deletable) {
        failed.push({ id, error: (at && at.deleteKind === 'epic' && EPIC_REFUSALS[at.reason]) || 'It can’t be deleted here.' });
        continue;
      }
      const aliases = [...new Set([g.id, ...(at.duplicateIds || [])])];
      if (aliases.some((a) => running.has(a))) {
        failed.push({ id, error: 'Close the game first.' });
        continue;
      }
      // The store entry behind a duplicate local entry does the uninstall.
      const store =
        at.deleteKind === 'epic' || at.deleteKind === 'steam'
          ? games.find((o) => aliases.includes(o.id) && o.source === at.deleteKind) || g
          : g;
      if (at.deleteKind === 'epic' && epicBusyItem(downloads, store.id)) {
        failed.push({ id, error: 'Stop its download in Epic first.' });
        continue;
      }
      const key = `${at.deleteKind}:${at.deleteKind === 'steam' ? store.steamAppId : lower(at.root || '')}`;
      let op = opByKey.get(key);
      if (!op) {
        op = { kind: at.deleteKind, game: store, root: at.root, aliases: [], selected: [] };
        opByKey.set(key, op);
        ops.push(op);
      }
      for (const a of aliases) if (!op.aliases.includes(a)) op.aliases.push(a);
      op.selected.push(id);
    }
    const steam = ops.filter((o) => o.kind === 'steam');
    const epic = ops.filter((o) => o.kind === 'epic');
    const pc = ops.filter((o) => o.kind !== 'steam' && o.kind !== 'epic');
    const failOp = (op, error) => op.selected.forEach((id) => failed.push({ id, error }));
    this.deleting = true;
    this.send('storage:changed');
    try {
      if (steam.length) {
        try {
          const gone = new Set(await this.steam.uninstall(steam.map((o) => o.game.steamAppId)));
          for (const op of steam) {
            if (gone.has(String(op.game.steamAppId))) deleted.push(...op.aliases);
            else failOp(op, 'Steam kept it.');
          }
        } catch (err) {
          for (const op of steam) failOp(op, err.message);
        }
      }
      if (epic.length) {
        if (!(await this.closeEpic())) {
          for (const op of epic) failOp(op, 'Close the Epic Games Launcher first, then try again.');
        } else {
          for (const op of epic) {
            try {
              await this.removeEpic(op.game, games, guard);
              deleted.push(...op.aliases);
            } catch (err) {
              failOp(op, err.message);
            }
          }
        }
      }
      for (const op of pc) {
        try {
          // A junction or link where the folder should be: deleting
          // through it could take the real folder elsewhere with it.
          const st = await fsp.lstat(op.root).catch(() => null);
          if (!st || st.isSymbolicLink()) throw new Error('Its folder isn’t clear: delete it yourself');
          await fsp.rm(op.root, { recursive: true, force: true, maxRetries: 3 });
          if (fs.existsSync(op.root)) throw new Error('Some files are in use.');
          for (const alias of op.aliases) {
            const g = games.find((o) => o.id === alias);
            if (!g) continue;
            if (SHORTCUT.test(g.path || '') && fs.existsSync(g.path)) await shell.trashItem(g.path).catch(() => {});
            if (g.source === 'manual') this.library.forget(g.id);
          }
          this.sizes.delete(lower(op.root));
          deleted.push(...op.aliases);
        } catch (err) {
          failOp(op, err.message);
        }
      }
    } finally {
      this.deleting = false;
    }
    if (deleted.length) await this.library.scan({ silent: true });
    this.send('storage:changed');
    return { deleted: [...new Set(deleted)], failed };
  }
}

module.exports = { Storage, folderSize };
