// Pure decisions for Settings › Storage: when two library entries are the
// same install (Limbo as a PC entry and as an Epic entry, pointing at one
// folder), and which folder a local/PC game may delete. No fs, no Electron,
// so the tests can cover the refusals; main/storage.js does the reading and
// deleting, and src-tauri/src/storage.rs mirrors this half.

const { normPath, contains, samePath, epicRootRefusal } = require('./epicuninstall');

const segments = (p) => normPath(p).split('\\').filter(Boolean);
const basename = (p) => segments(p).pop() || '';
const dirname = (p) => {
  const parts = segments(p);
  if (parts.length <= 1) return normPath(p);
  const head = parts.slice(0, -1).join('\\');
  return /^[a-zA-Z]:$/.test(parts[0]) && parts.length === 2 ? `${parts[0]}\\` : head;
};
const isAbsoluteWin = (p) => /^[a-zA-Z]:\\/.test(normPath(p)) || /^\\\\[^\\]+\\[^\\]+/.test(normPath(p));
const stem = (p) => basename(p).replace(/\.[^.]+$/, '');

/** scanner.js similarity: 1 for equal, 0.8 for containment, else bigram Dice. */
function similarity(a, b) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.8;
  const grams = (s) => {
    const out = new Map();
    for (let i = 0; i < s.length - 1; i++) out.set(s.slice(i, i + 2), (out.get(s.slice(i, i + 2)) || 0) + 1);
    return out;
  };
  const gx = grams(x);
  const gy = grams(y);
  let hit = 0;
  for (const [g, n] of gx) hit += Math.min(n, gy.get(g) || 0);
  return (2 * hit) / (x.length + y.length - 2 || 1);
}

/** The program a game starts from disk (.exe), when it has one. */
function exeOf(g) {
  const t = (g && g.exe) || (g && g.launch && g.launch.type === 'exe' ? g.launch.target : '');
  return t && isAbsoluteWin(t) ? normPath(t) : '';
}

/** The file that starts a local game: its .exe, or its .bat/.cmd launcher. */
function programOf(g) {
  const exe = exeOf(g);
  if (exe) return exe;
  const t = g && g.launch && g.launch.target;
  if (t && isAbsoluteWin(t) && /\.(exe|bat|cmd)$/i.test(t)) return normPath(t);
  if (g && g.path && isAbsoluteWin(g.path) && /\.(exe|bat|cmd)$/i.test(g.path)) return normPath(g.path);
  return '';
}

const installDirOf = (g) => (g && g.installDir && isAbsoluteWin(g.installDir) ? normPath(g.installDir) : '');

/**
 * Two entries for one install: the same install folder, the same program
 * under the same name, or a duplicate entry (no folder of its own) whose
 * program sits inside the other's install folder under the same name.
 * A different game nested inside the folder (its own sub-folder) and an
 * emulator shared by several ROMs are not duplicates.
 */
function sameInstall(a, b) {
  if (!a || !b || a.id === b.id) return false;
  const aDir = installDirOf(a);
  const bDir = installDirOf(b);
  if (aDir && bDir && samePath(aDir, bDir)) return true;
  const aExe = exeOf(a) || programOf(a);
  const bExe = exeOf(b) || programOf(b);
  const sameName = similarity(a.name, b.name) >= 0.5;
  if (aExe && bExe && samePath(aExe, bExe)) {
    if (sameName) return true;
    // Same program, different names: one install only when a folder proves it.
    if (aDir && contains(aDir, bExe) && (!bDir || samePath(aDir, bDir))) return true;
    if (bDir && contains(bDir, aExe) && (!aDir || samePath(aDir, bDir))) return true;
    return false;
  }
  if (!sameName) return false;
  if (aDir && bExe && contains(aDir, bExe) && !bDir) return true;
  if (bDir && aExe && contains(bDir, aExe) && !aDir) return true;
  return false;
}

/** The other entries that are this same install. */
function duplicateGames(game, games) {
  return (games || []).filter((o) => o && o.id !== game.id && o.installed !== false && sameInstall(game, o));
}

/**
 * Folders and programs of other, different games — the ones that must keep
 * a folder from being deleted. Duplicates of this install don't block it:
 * deleting the install takes both entries with it.
 */
function distinctOtherPaths(game, games) {
  const dup = new Set(duplicateGames(game, games).map((o) => o.id));
  return (games || [])
    .filter((o) => o && o.id !== game.id && o.installed !== false && !dup.has(o.id))
    .flatMap((o) => [installDirOf(o), exeOf(o) || programOf(o)])
    .filter(Boolean);
}

const GENERIC_SEGMENTS = new Set([
  'bin', 'binaries', 'win64', 'win32', 'x64', 'x86', 'shipping', 'content', 'engine', 'redist', '_commonredist',
  'support', 'tools', 'game', 'games', 'jogos', 'common', 'steamapps', 'epic games',
]);
const CONTAINER_SEGMENTS = new Set(['jogos', 'games', 'epic games', 'steamapps', 'common', 'program files', 'program files (x86)']);

/**
 * The folder a local/PC game may delete, or why not. Candidates, best proof
 * first: the install folder the scan recorded, then folders above the
 * program named like the game (outermost first, as before — but a folder
 * holding a different game is skipped for a narrower one instead of
 * refusing outright), then the program's own folder when it is clearly the
 * game's (its name matches the program or the game, or it sits directly in
 * a games folder). A candidate is only taken when it is not a system,
 * library or save folder, holds no different game, and holds the program.
 */
function planPcUninstall({ game, games = [], guard = [], insideGuard = [] } = {}) {
  const duplicates = duplicateGames(game, games).map((o) => o.id);
  const program = programOf(game);
  const installDir = installDirOf(game);
  const others = distinctOtherPaths(game, games);

  // One program starting different games (an emulator and its ROMs): the
  // program's folder is never one game's to delete.
  const sharedProgram =
    program &&
    (games || []).some(
      (o) => o && o.id !== game.id && o.installed !== false && !duplicates.includes(o.id) && samePath(programOf(o), program)
    );
  if (sharedProgram) return { ok: false, reason: 'shared', root: installDir || null, duplicates };

  const candidates = [];
  const add = (root, proof) => {
    if (root && isAbsoluteWin(root) && !candidates.some((c) => samePath(c.root, root))) candidates.push({ root: normPath(root), proof });
  };
  if (installDir) add(installDir, 'install');
  if (game && game.path && isAbsoluteWin(game.path) && !/\.[a-z0-9]+$/i.test(basename(game.path))) add(game.path, 'install');

  const ancestors = [];
  if (program) {
    for (let dir = dirname(program); ; dir = dirname(dir)) {
      ancestors.push(dir);
      if (dirname(dir) === dir) break;
    }
  }
  // Named like the game, outermost first (G:\Cyberpunk 2077 for the nested
  // G:\Cyberpunk 2077\Cyberpunk 2077\bin\x64\Cyberpunk2077.exe).
  for (const dir of [...ancestors].reverse()) {
    if (similarity(basename(dir), game.name) >= 0.5) add(dir, 'named');
  }
  // The program's own folder, generic segments (Binaries\Win64…) stripped.
  if (program) {
    let dir = dirname(program);
    while (GENERIC_SEGMENTS.has(basename(dir).toLowerCase()) && dirname(dir) !== dir) dir = dirname(dir);
    const parent = dirname(dir);
    const clearlyOwn =
      similarity(basename(dir), stem(program)) >= 0.5 ||
      similarity(stem(program), game.name) >= 0.5 ||
      CONTAINER_SEGMENTS.has(basename(parent).toLowerCase()) ||
      guard.some((p) => samePath(p, parent));
    if (clearlyOwn) add(dir, 'program');
  }

  if (!candidates.length) return { ok: false, reason: 'unknown', root: null, duplicates };

  // Launch arguments pointing at a file outside the folder (a ROM for an
  // emulator shortcut) mean the folder is the tool's, not the game's.
  const args = String((game.launch && game.launch.args) || '');
  const argPaths = args.match(/[a-zA-Z]:\\[^\s"']+/g) || [];

  let firstRefusal = null;
  for (const { root } of candidates) {
    let why = epicRootRefusal(root, { guard, insideGuard, others });
    if (why === 'epic-path') why = 'unknown';
    if (!why && program && !contains(root, program)) why = 'unknown';
    if (!why && argPaths.some((p) => !contains(root, p))) why = 'shared';
    if (!why) return { ok: true, root, duplicates };
    if (!firstRefusal) firstRefusal = { reason: why, root };
  }
  return { ok: false, reason: firstRefusal.reason, root: firstRefusal.root, duplicates };
}

module.exports = { similarity, exeOf, programOf, installDirOf, sameInstall, duplicateGames, distinctOtherPaths, planPcUninstall, basename, dirname, stem };
