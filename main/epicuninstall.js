// Uninstalling an Epic game from the launcher, without opening the Epic
// Games Launcher: the game's install folder goes, together with Epic's own
// record of the install (the classic .item manifest in ProgramData, the new
// launcher's installations.jsonl entry, or Legendary's installed.json entry
// for a game Legendary installed), so Epic and this launcher agree the game
// is gone and it can be installed again later. Saves and settings outside
// the install folder (Documents, AppData, Epic cloud) are never touched:
// only the folder Epic's record names as the install location is deleted,
// and only when that folder is clearly the game's own.
//
// This module is the pure decision half (no fs, no Electron), so the tests
// can cover the refusals; main/storage.js does the reading and deleting, and
// src-tauri/src/storage.rs mirrors both halves.

/** Windows path, tidied lexically (no fs): backslashes, no trailing slash, "." and ".." folded. */
function normPath(p) {
  let s = String(p || '').trim().replace(/\//g, '\\');
  const unc = s.startsWith('\\\\');
  const drive = /^[a-zA-Z]:/.test(s) ? s.slice(0, 2) : '';
  const rest = drive ? s.slice(2) : s;
  const parts = [];
  for (const part of rest.split('\\')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  if (unc) return '\\\\' + parts.join('\\');
  if (drive) return drive + '\\' + parts.join('\\');
  return parts.join('\\');
}

const lowerPath = (p) => normPath(p).toLowerCase();
const segments = (p) => normPath(p).split('\\').filter(Boolean);
const basename = (p) => segments(p).pop() || '';
const isAbsoluteWin = (p) => /^[a-zA-Z]:\\/.test(normPath(p)) || /^\\\\[^\\]+\\[^\\]+/.test(normPath(p));

/** a is b, or b is inside a (both already-normalized lower-case paths). */
const containsLower = (a, b) => !!a && !!b && (b === a || b.startsWith(a + '\\'));
const contains = (a, b) => containsLower(lowerPath(a), lowerPath(b));
const samePath = (a, b) => !!a && !!b && lowerPath(a) === lowerPath(b);

// A folder with one of these names is a library or system folder holding
// other things, never one game's own install folder — whatever a manifest
// says. (Epic's default is C:\Program Files\Epic Games\<game>.)
const BLOCKED_BASENAMES = new Set([
  'epic games',
  'epicgameslauncher',
  'launcher',
  'common',
  'steamapps',
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'users',
  'documents',
  'appdata',
]);

/**
 * Why this folder may not be deleted as an Epic game's install folder, or
 * null when it may. guard: folders the root may not be or contain (system,
 * user and library roots, as in storage's protectedPaths). insideGuard:
 * folders the root may not sit inside either (Windows, ProgramData, and the
 * places saves live — Documents and AppData — so a game "installed" there
 * is refused rather than risking saves). others: other games' folders and
 * programs; sharing a folder with another game refuses.
 */
function epicRootRefusal(root, { guard = [], insideGuard = [], others = [] } = {}) {
  if (!root || !isAbsoluteWin(root)) return 'epic-path';
  const parts = segments(root);
  // A drive root (C:\) or a UNC share root (\\server\share) is never a game.
  if (/^[a-zA-Z]:$/.test(parts[0] || '') ? parts.length < 2 : parts.length < 3) return 'epic-path';
  if (BLOCKED_BASENAMES.has(basename(root).toLowerCase())) return 'epic-path';
  const r = lowerPath(root);
  for (const p of guard) if (p && containsLower(r, lowerPath(p))) return 'epic-path';
  for (const p of insideGuard) if (p && containsLower(lowerPath(p), r)) return 'epic-path';
  for (const p of others) {
    if (!p) continue;
    const o = lowerPath(p);
    if (containsLower(r, o) || containsLower(o, r)) return 'shared';
  }
  return null;
}

const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** The catalog item id inside an Epic launch link (namespace:item:app). */
function launchItemId(game) {
  const target = String((game && game.launch && game.launch.target) || '');
  const m = target.match(/apps\/(.+?)(?:\?|$)/i);
  if (!m) return '';
  let decoded = m[1];
  try {
    decoded = decodeURIComponent(decoded);
  } catch {}
  const parts = decoded.split(':');
  return parts.length >= 3 ? parts[1] : '';
}

/**
 * The uninstall plan for one Epic game, or the reason it is refused.
 * manifests: Epic's .item records, classic and the new launcher's imported
 * copies ({ file, appName, mainGameAppName, installLocation, displayName,
 * categories }); v2: the new launcher's installations.jsonl entries
 * ({ installationId, artifactId, itemId, dir, complete, parentInstallationId });
 * legendaryPath: Legendary's installed.json install_path for this app.
 * Proof is a record naming this app (or its catalog item, or its exact
 * display name) and this exact folder. A record naming this app in a
 * different folder refuses outright. With no record at all — the folder is
 * an orphan Epic no longer lists — only the folder goes, and only when it
 * is clearly this game's (named like it, holding its program, or sitting in
 * an Epic Games folder); the plan says orphan so the confirmation can warn
 * that Epic may still show it as installed. DLC records of this game go
 * too; a DLC folder outside the game's folder is only deleted when it
 * passes the same checks as the game's own.
 */
function planEpicUninstall({ game, manifests = [], v2 = [], legendaryPath = null, guard = [], insideGuard = [], others = [] }) {
  const refuse = (reason) => ({ ok: false, reason });
  if (!game || game.source !== 'epic' || !game.installDir) return refuse('epic-no-manifest');
  const appName = String(game.id || '').replace(/^epic-/, '');
  if (!appName || appName === game.id) return refuse('epic-no-manifest');
  const root = normPath(game.installDir);
  const bad = epicRootRefusal(root, { guard, insideGuard, others });
  if (bad) return refuse(bad);
  const itemId = launchItemId(game);

  const manifestFiles = [];
  let proof = false;
  for (const m of manifests) {
    const isMain = m.appName === appName && (!m.mainGameAppName || m.mainGameAppName === appName);
    const isDlc = m.appName !== appName && m.mainGameAppName === appName;
    if (isMain || isDlc) {
      if (isMain && !samePath(m.installLocation, root)) return refuse('epic-mismatch');
      if (!manifestFiles.includes(m.file)) manifestFiles.push(m.file);
      if (isMain) proof = true;
      continue;
    }
    // A record under another app name (an edition alias) that names this
    // exact folder and this exact game is proof too — never a DLC record.
    const cats = Array.isArray(m.categories) ? m.categories : [];
    if (
      samePath(m.installLocation, root) &&
      (!m.mainGameAppName || m.mainGameAppName === m.appName) &&
      (!cats.length || cats.includes('games')) &&
      normName(m.displayName) &&
      normName(m.displayName) === normName(game.name)
    ) {
      if (!manifestFiles.includes(m.file)) manifestFiles.push(m.file);
      proof = true;
    }
  }

  const v2Ids = [];
  const extraRoots = [];
  const mainIds = new Set();
  for (const e of v2) {
    if (e.parentInstallationId) continue;
    const namesApp = e.artifactId === appName || (itemId && e.itemId === itemId);
    if (!namesApp) continue;
    if (e.complete && !samePath(e.dir, root)) return refuse('epic-mismatch');
    if (!samePath(e.dir, root)) continue;
    v2Ids.push(e.installationId);
    mainIds.add(e.installationId);
    if (e.complete) proof = true;
  }

  // Legendary's record is proof whoever starts the game now (an install
  // Legendary made can later be listed through the Epic launcher).
  let legendary = false;
  if (legendaryPath) {
    if (!samePath(legendaryPath, root)) return refuse('epic-mismatch');
    proof = true;
    legendary = true;
  }
  if (!proof) {
    const exe = game.exe && isAbsoluteWin(game.exe) ? normPath(game.exe) : '';
    const parent = segments(root).slice(0, -1).pop() || '';
    const clearlyOwn =
      normName(basename(root)) === normName(game.name) ||
      parent.toLowerCase() === 'epic games' ||
      (exe && contains(root, exe) && normName(basename(exe).replace(/\.[^.]+$/, '')) === normName(game.name));
    if (!clearlyOwn) return refuse('epic-no-manifest');
    return { ok: true, appName, root, extraRoots: [], manifestFiles: [], v2Ids: [], legendary: false, orphan: true };
  }

  // DLC folders outside the game's own: each must pass the same checks.
  const extra = (dir) => {
    if (!dir || contains(root, dir)) return null;
    const why = epicRootRefusal(dir, { guard, insideGuard, others: [...others, root] });
    if (why) return why;
    if (!extraRoots.some((r) => contains(r, dir))) extraRoots.push(normPath(dir));
    return null;
  };
  for (const m of manifests) {
    if (m.appName === appName || m.mainGameAppName !== appName) continue;
    const why = extra(m.installLocation);
    if (why) return refuse(why);
  }
  for (const e of v2) {
    if (!e.parentInstallationId || !mainIds.has(e.parentInstallationId)) continue;
    v2Ids.push(e.installationId);
    const why = extra(e.dir);
    if (why) return refuse(why);
  }

  return { ok: true, appName, root, extraRoots, manifestFiles, v2Ids, legendary, orphan: false };
}

/**
 * installations.jsonl without the given installations: the header line and
 * every other line stay verbatim (a line that doesn't parse stays too), so
 * the new Epic launcher's own list no longer names the game.
 */
function filterInstallations(text, ids) {
  const drop = new Set((ids || []).map(String));
  const lines = String(text || '').split(/\r?\n/);
  const kept = [];
  let removed = 0;
  lines.forEach((line, i) => {
    if (i > 0 && line.trim()) {
      try {
        const e = JSON.parse(line);
        if (e && drop.has(String(e.installationId))) {
          removed++;
          return;
        }
      } catch {}
    }
    kept.push(line);
  });
  return { text: kept.join('\n'), removed };
}

/** Is the Epic Games Launcher in a `tasklist /NH` snapshot? */
function epicRunningFromTasklist(stdout) {
  return String(stdout || '')
    .toLowerCase()
    .split(/\r?\n/)
    .some((line) => {
      const s = line.trimStart();
      return s.startsWith('epicgameslauncher.exe') && (s.length === 21 || /\s/.test(s[21]));
    });
}

/** A download or update of this game under way (or paused) in Epic/Legendary. */
function epicBusyItem(items, gameId) {
  return (items || []).find(
    (i) => i && i.gameId === gameId && ['starting', 'queued', 'downloading', 'installing', 'paused'].includes(i.status)
  );
}

module.exports = { normPath, lowerPath, samePath, contains, epicRootRefusal, planEpicUninstall, filterInstallations, epicRunningFromTasklist, epicBusyItem };
