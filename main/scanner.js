const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
let shell = null;
try {
  ({ shell } = require('electron'));
} catch {} // plain Node (tests): only .lnk reading needs the shell
const { parseVdf, getCI } = require('./vdf');

const SHORTCUT_EXT = new Set(['.lnk', '.url', '.exe', '.bat', '.cmd']);
// Sub-folders that are never a game by themselves (redists, support files…).
const SKIP_DIRS = /^(redist|_commonredist|commonredist|redistributables?|directx|dotnet|vcredist|vc_redist|physx|openal|prerequisites?|__installer|installer|setup|support|tools|docs?|engine|crashreport|crashpad|cef|locales|node_modules|\.git)/i;
// A .bat/.cmd in a game folder with one of these names is its launcher.
const BAT_LAUNCHER = /^(play|jogar|start|iniciar|run|launch|launcher|game|jogo)$/i;
const EXE_SKIP = /(unins|uninstall|setup|install|crash|report|redist|vcredist|vc_redist|dxsetup|dotnet|directx|helper|updater|update|patcher|prereq|easyanticheat|eac_|be_service|battleye|cefprocess|webhelper|notification|overlay|benchmark|config|settings|server|editor|console|dump|7z|python|java|unity ?crash)/i;

const STEAM_EXCLUDED_IDS = new Set([
  '228980', '1070560', '1391110', '1628350', '1493710', '2180100', '961940', '1161040',
  '1826330', '2348590', '2805730', '858280', '250820', '1054830', '1113280', '1245040',
  '1420170', '1580130', '1887720', '2230260', '3658110',
]);
const STEAM_EXCLUDED_NAMES = /^(steamworks common redistributables|steam linux runtime.*|proton.*|steamvr.*|steam audio.*|spacewar|.*dedicated server.*|.*\bsdk\b.*|.*soundtrack.*)$/i;

function hashId(prefix, s) {
  return prefix + '-' + crypto.createHash('sha1').update(String(s).toLowerCase()).digest('hex').slice(0, 12);
}

function tidyName(name) {
  return String(name || '')
    .replace(/[™®©]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function nameFromFile(file) {
  let n = path.basename(file, path.extname(file));
  n = n.replace(/\s*-\s*(shortcut|verknüpfung|raccourci|acceso directo|collegamento|atalho)$/i, '');
  n = n.replace(/_+/g, ' ');
  return tidyName(n);
}

function steamIdFromString(s) {
  if (!s) return null;
  let m = s.match(/steam:\/\/(?:rungameid|run|launch)\/(\d+)/i);
  if (m) return m[1];
  m = s.match(/-applaunch\s+(\d+)/i);
  if (m) return m[1];
  return null;
}

function regQuery(key, value) {
  return new Promise((resolve) => {
    execFile('reg', ['query', key, '/v', value], { windowsHide: true }, (err, stdout) => {
      if (err || !stdout) return resolve(null);
      const m = stdout.match(/REG_\w+\s+(.+)\s*$/m);
      resolve(m ? m[1].trim() : null);
    });
  });
}

async function readText(file) {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Shortcut folders                                                    */
/* ------------------------------------------------------------------ */

async function describeFile(file, extra = {}) {
  const ext = path.extname(file).toLowerCase();
  const name = nameFromFile(file);
  const base = { name, path: file, source: 'folder', ...extra };

  if (ext === '.url') {
    const text = (await readText(file)) || '';
    const m = text.match(/^\s*URL\s*=\s*(.+)$/im);
    if (!m) return null;
    const url = m[1].trim();
    const steamAppId = steamIdFromString(url);
    return {
      ...base,
      id: hashId('lnk', file),
      steamAppId,
      launch: { type: 'uri', target: steamAppId ? `steam://rungameid/${steamAppId}` : url },
    };
  }

  if (ext === '.lnk') {
    let link = null;
    try {
      link = shell.readShortcutLink(file);
    } catch {
      link = null;
    }
    const target = (link && link.target) || '';
    const args = (link && link.args) || '';
    const steamAppId = steamIdFromString(args) || steamIdFromString(target);
    if (steamAppId) {
      return { ...base, id: hashId('lnk', file), steamAppId, launch: { type: 'uri', target: `steam://rungameid/${steamAppId}` } };
    }
    if (target && /\.exe$/i.test(target) && fs.existsSync(target)) {
      return {
        ...base,
        id: hashId('lnk', file),
        exe: target,
        launch: { type: 'exe', target, args, cwd: (link && link.cwd) || path.dirname(target) },
      };
    }
    // Store apps, advertised shortcuts etc. — let the shell handle it.
    return { ...base, id: hashId('lnk', file), exe: target || null, launch: { type: 'shell', target: file } };
  }

  if (ext === '.exe') {
    return {
      ...base,
      id: hashId('exe', file),
      exe: file,
      launch: { type: 'exe', target: file, args: '', cwd: path.dirname(file) },
    };
  }

  if (ext === '.bat' || ext === '.cmd') {
    return { ...base, id: hashId('lnk', file), launch: { type: 'shell', target: file } };
  }
  return null;
}

function similarity(a, b) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.8;
  const grams = (s) => {
    const out = new Map();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      out.set(g, (out.get(g) || 0) + 1);
    }
    return out;
  };
  const gx = grams(x);
  const gy = grams(y);
  let hit = 0;
  for (const [g, n] of gx) hit += Math.min(n, gy.get(g) || 0);
  return (2 * hit) / (x.length + y.length - 2 || 1);
}

// How deep a game folder is searched for its program (Binaries\Win64,
// Game\Binaries\Win64… past the old two levels), with an entry budget
// per game folder and redist/installer folders skipped. Mirror of
// scanner.rs find_exe_candidates — keep the two in step.
const EXE_MAX_DEPTH = 5;
const EXE_BUDGET = 20000;
const EXE_CANDIDATES = 12;

/** Find the most plausible game executable inside an install directory. */
async function findBestExe(dir, folderName) {
  const cands = await findExeCandidates(dir, folderName);
  return cands[0] || null;
}

/** Every plausible game executable in an install directory, best first. */
async function findExeCandidates(dir, folderName, depth = 0, budget = { n: 0 }, out = []) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (++budget.n > EXE_BUDGET) break;
    const full = path.join(dir, e.name);
    if (e.isFile() && /\.exe$/i.test(e.name) && !EXE_SKIP.test(e.name)) {
      let size = 0;
      try {
        size = (await fsp.stat(full)).size;
      } catch {}
      const sim = similarity(path.basename(e.name, '.exe'), folderName);
      const score = sim * 3 + Math.min(size / 50e6, 1) - depth * 0.15;
      out.push({ file: full, score, sim });
    } else if (e.isDirectory() && depth < EXE_MAX_DEPTH && !e.name.startsWith('.') && !e.name.startsWith('$') && !SKIP_DIRS.test(e.name)) {
      await findExeCandidates(full, folderName, depth + 1, budget, out);
    }
  }
  if (depth === 0) {
    out.sort((a, b) => b.score - a.score);
    const seen = new Set();
    return out.filter((c) => !seen.has(c.file.toLowerCase()) && seen.add(c.file.toLowerCase())).slice(0, EXE_CANDIDATES);
  }
  return out;
}

/** Candidates for the record + whether the pick is doubtful (close
 *  scores, or nothing like the folder's name): the game still joins
 *  with the best guess, flagged exeNeedsChoice for the choice UI. */
function exeChoiceFields(cands) {
  return {
    exeCandidates: cands.map((c) => ({ file: c.file, score: Math.round(c.score * 100) / 100 })),
    exeNeedsChoice: cands.length >= 2 && (cands[0].score - cands[1].score < 0.75 || cands[0].sim < 0.3),
  };
}

/**
 * What a record actually starts, as a dedup key: the same .exe/.bat with the
 * same arguments is the same game, however it was found (store, manual add,
 * two overlapping game folders…). Null when there is nothing to compare.
 */
function launchKey(g) {
  const launch = (g && g.launch) || {};
  // Store games start through a URI, but their .exe on disk still identifies
  // them, so a folder copy of an Epic/Ubisoft/Xbox game is recognised too.
  let target = launch.target || '';
  if (!/\.(exe|bat|cmd)$/i.test(String(target).trim())) target = (g && g.exe) || '';
  if (!/\.(exe|bat|cmd)$/i.test(String(target).trim())) return null;
  return `${path.normalize(String(target)).toLowerCase()}|${String(launch.args || '').trim().toLowerCase()}`;
}

/**
 * Scan a folder the user picked as a games folder (D:\Jogos, C:\Jogos, a
 * shortcuts folder…). Files in the folder itself: shortcuts (.lnk/.url),
 * programs (.exe) and batch files (.bat/.cmd) each become an entry.
 * Sub-folders that contain shortcuts are scanned too; any other sub-folder
 * is one installed game (one game per sub-folder, named after it): its main
 * executable is picked (findExeCandidates, up to five levels in,
 * installers and redists ignored; the other candidates ride along for
 * Options › Game Program), unless a .bat/.cmd in its root is clearly its launcher
 * (named after the game, or Play/Jogar/Start…) — that one starts the game
 * instead, and the .exe is kept for the icon and running detection. A game
 * with only a .bat/.cmd joins through it.
 */
async function scanFolder(folder) {
  const games = [];
  let entries;
  try {
    entries = await fsp.readdir(folder, { withFileTypes: true });
  } catch {
    return games;
  }

  for (const e of entries) {
    const full = path.join(folder, e.name);
    if (e.isFile() && SHORTCUT_EXT.has(path.extname(e.name).toLowerCase())) {
      if (path.extname(e.name).toLowerCase() === '.exe' && EXE_SKIP.test(e.name)) continue;
      const g = await describeFile(full, { folder });
      if (g) games.push(g);
    }
  }

  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name.startsWith('$') || SKIP_DIRS.test(e.name)) continue;
    const full = path.join(folder, e.name);
    let sub;
    try {
      sub = await fsp.readdir(full, { withFileTypes: true });
    } catch {
      continue;
    }
    const shortcuts = sub.filter((s) => s.isFile() && /\.(lnk|url)$/i.test(s.name));
    if (shortcuts.length) {
      for (const s of shortcuts) {
        const g = await describeFile(path.join(full, s.name), { folder });
        if (g) games.push(g);
      }
      continue;
    }
    // One game per sub-folder. Batch launchers in its root (installers and
    // uninstallers ignored, like .exe files): one named after the game or
    // Play/Jogar/Start… wins over the .exe; any other only joins when the
    // folder has no plausible .exe at all.
    const bats = sub
      .filter((s) => s.isFile() && /\.(bat|cmd)$/i.test(s.name) && !EXE_SKIP.test(s.name))
      .map((s) => ({ file: path.join(full, s.name), score: similarity(path.basename(s.name, path.extname(s.name)), e.name) }))
      .sort((a, b) => b.score - a.score);
    const batLauncher = bats.find((b) => b.score >= 0.8 || BAT_LAUNCHER.test(path.basename(b.file, path.extname(b.file))));
    const cands = await findExeCandidates(full, e.name);
    const best = cands[0] || null;
    const bat = batLauncher || (!best && bats[0]);
    if (bat) {
      games.push({
        id: hashId('dir', full),
        name: tidyName(e.name),
        path: full,
        folder,
        source: 'folder',
        exe: best ? best.file : null,
        ...exeChoiceFields(cands),
        installDir: full,
        launch: { type: 'shell', target: bat.file },
      });
    } else if (best) {
      games.push({
        id: hashId('dir', full),
        name: tidyName(e.name),
        path: full,
        folder,
        source: 'folder',
        exe: best.file,
        ...exeChoiceFields(cands),
        installDir: full,
        launch: { type: 'exe', target: best.file, args: '', cwd: path.dirname(best.file) },
      });
    }
  }
  return games;
}

/* ------------------------------------------------------------------ */
/* Steam                                                               */
/* ------------------------------------------------------------------ */

async function findSteamPath() {
  const reg = await regQuery('HKCU\\Software\\Valve\\Steam', 'SteamPath');
  const candidates = [reg, 'C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam'].filter(Boolean);
  for (const c of candidates) {
    const p = path.normalize(c);
    if (fs.existsSync(path.join(p, 'steamapps'))) return p;
  }
  return null;
}

async function readSteamUser(steamPath) {
  const out = { accountId: null, persona: null, playtime: {} };
  const lu = await readText(path.join(steamPath, 'config', 'loginusers.vdf'));
  if (lu) {
    try {
      const users = getCI(parseVdf(lu), 'users') || {};
      let pick = null;
      for (const [id64, u] of Object.entries(users)) {
        if (!pick || getCI(u, 'MostRecent') === '1') pick = { id64, u };
      }
      // The account Steam is (or was last) signed in with, when there are several.
      const { steamAccounts } = require('./steamowned');
      const { active } = await steamAccounts(steamPath);
      const signedIn = active && Object.entries(users).find(([id64]) => (BigInt(id64) - 76561197960265728n).toString() === active);
      if (signedIn) pick = { id64: signedIn[0], u: signedIn[1] };
      if (pick) {
        out.accountId = (BigInt(pick.id64) - 76561197960265728n).toString();
        out.persona = getCI(pick.u, 'PersonaName') || null;
      }
    } catch {}
  }

  let file = out.accountId ? path.join(steamPath, 'userdata', out.accountId, 'config', 'localconfig.vdf') : null;
  if (!file || !fs.existsSync(file)) {
    // Fall back to the most recently written localconfig.
    try {
      const dirs = await fsp.readdir(path.join(steamPath, 'userdata'));
      let newest = 0;
      for (const d of dirs) {
        const f = path.join(steamPath, 'userdata', d, 'config', 'localconfig.vdf');
        try {
          const st = await fsp.stat(f);
          if (st.mtimeMs > newest) {
            newest = st.mtimeMs;
            file = f;
          }
        } catch {}
      }
    } catch {}
  }
  if (file) {
    const text = await readText(file);
    if (text) {
      try {
        const apps = getCI(parseVdf(text), 'UserLocalConfigStore', 'Software', 'Valve', 'Steam', 'apps') || {};
        for (const [appid, a] of Object.entries(apps)) {
          if (!a || typeof a !== 'object') continue;
          const minutes = Number(getCI(a, 'Playtime') || 0);
          const last = Number(getCI(a, 'LastPlayed') || 0) * 1000;
          if (minutes || last) out.playtime[appid] = { minutes, lastPlayed: last };
        }
      } catch {}
    }
  }
  return out;
}

/**
 * Installed Steam games (from the appmanifests). With owned: also the games
 * the account owns that aren't installed (main/steamowned.js), marked
 * installed: false; they can be downloaded from the launcher.
 */
async function scanSteam({ owned = false } = {}) {
  const steamPath = await findSteamPath();
  if (!steamPath) return { found: false, games: [] };

  const libs = new Set([steamPath]);
  const lf = await readText(path.join(steamPath, 'steamapps', 'libraryfolders.vdf'));
  if (lf) {
    try {
      const root = getCI(parseVdf(lf), 'libraryfolders') || {};
      for (const v of Object.values(root)) {
        if (v && typeof v === 'object' && getCI(v, 'path')) libs.add(path.normalize(getCI(v, 'path')));
        else if (typeof v === 'string' && /[\\/]/.test(v)) libs.add(path.normalize(v));
      }
    } catch {}
  }

  const user = await readSteamUser(steamPath);
  const games = [];
  const seen = new Set();
  for (const lib of libs) {
    const dir = path.join(lib, 'steamapps');
    let files;
    try {
      files = await fsp.readdir(dir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!/^appmanifest_\d+\.acf$/i.test(f)) continue;
      const text = await readText(path.join(dir, f));
      if (!text) continue;
      let st;
      try {
        st = getCI(parseVdf(text), 'AppState');
      } catch {
        continue;
      }
      if (!st) continue;
      const appid = String(getCI(st, 'appid') || '');
      const name = tidyName(getCI(st, 'name') || '');
      if (!appid || !name || seen.has(appid)) continue;
      if (STEAM_EXCLUDED_IDS.has(appid) || STEAM_EXCLUDED_NAMES.test(name)) continue;
      seen.add(appid);
      const pt = user.playtime[appid] || {};
      games.push({
        id: `steam-${appid}`,
        name,
        source: 'steam',
        steamAppId: appid,
        installDir: path.join(dir, 'common', getCI(st, 'installdir') || ''),
        sizeOnDisk: Number(getCI(st, 'SizeOnDisk') || 0),
        launch: { type: 'steam', appid, steamExe: path.join(steamPath, 'steam.exe'), target: `steam://rungameid/${appid}` },
        steamPlaytime: pt.minutes || 0,
        steamLastPlayed: pt.lastPlayed || Number(getCI(st, 'LastPlayed') || 0) * 1000 || 0,
        installed: true,
      });
    }
  }
  const installedCount = games.length;
  let ownedError = null;
  if (owned) {
    try {
      const { ownedNotInstalled } = require('./steamowned');
      const list = await ownedNotInstalled(steamPath, seen, { exclude: (id, name) => STEAM_EXCLUDED_IDS.has(id) || STEAM_EXCLUDED_NAMES.test(name) });
      for (const a of list) {
        const pt = user.playtime[a.appid] || {};
        games.push({
          id: `steam-${a.appid}`,
          name: tidyName(a.name),
          source: 'steam',
          steamAppId: a.appid,
          installDir: '',
          sizeOnDisk: 0,
          launch: { type: 'steam', appid: a.appid, steamExe: path.join(steamPath, 'steam.exe'), target: `steam://rungameid/${a.appid}` },
          steamPlaytime: pt.minutes || 0,
          steamLastPlayed: pt.lastPlayed || 0,
          installed: false,
        });
      }
    } catch (err) {
      console.warn('[scan] owned Steam games', err.message);
      ownedError = err.message;
    }
  }
  return { found: true, steamPath, persona: user.persona, games, installedCount, ownedError, playtime: user.playtime };
}

/* ------------------------------------------------------------------ */
/* Epic Games                                                          */
/* ------------------------------------------------------------------ */

function epicGame({ appName, namespace, itemId, name, dir, launchExe, launchCommand, offline }) {
  const uri = `com.epicgames.launcher://apps/${encodeURIComponent(namespace)}%3A${encodeURIComponent(itemId)}%3A${encodeURIComponent(appName)}?action=launch&silent=true`;
  const exe = launchExe ? path.join(dir, launchExe) : null;
  return {
    id: `epic-${appName}`,
    name: tidyName(name),
    source: 'epic',
    installDir: dir,
    exe,
    launch: { type: 'uri', target: uri },
    // Epic's install link for this game: action=install resumes a paused
    // download (and starts Epic if it's closed), so Resume Download works
    // for Epic like it does for Steam, not just opening Epic's window.
    epicInstall: epicInstallUri(namespace, itemId, appName),
    // Started without the Epic launcher, the game gets the arguments Epic
    // would pass, minus the sign-in. Fine for games that run offline.
    direct: exe ? { target: exe, args: `${(launchCommand || '').trim()} -epicapp=${appName} -epicenv=Prod -EpicPortal`.trim(), cwd: path.dirname(exe) } : null,
    directSafe: !!offline,
    // (Says so, so one that was listed as owned before turns installed.)
    installed: true,
  };
}

async function readJson(file) {
  const text = await readText(file);
  if (!text) return null;
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/**
 * The rebuilt Epic Games Launcher (2026 preview, "eglv2") keeps its installs in
 * %LOCALAPPDATA%\com.epicgames.eglv2\installations.jsonl: a header line, then one
 * line per write; a later line replaces an earlier one with the same id. Names
 * come from its catalog cache (by item id), else the classic manifest it
 * imported, else the folder.
 */
async function scanEpicV2() {
  const base = path.join(process.env.LOCALAPPDATA || '', 'com.epicgames.eglv2');
  const text = await readText(path.join(base, 'installations.jsonl'));
  if (!text) return null;
  const latest = new Map();
  for (const line of text.split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && e.installationId) latest.set(e.installationId, e);
    } catch {}
  }
  const catalog = ((await readJson(path.join(base, 'cache', 'prod', 'catalog-cache.json'))) || {}).items || {};
  const games = [];
  for (const e of latest.values()) {
    if (!e.complete || e.parentInstallationId) continue; // unfinished, or content of another install
    if (e.platform && e.platform !== 'Windows') continue;
    if (!e.dir || !e.artifactId || !fs.existsSync(e.dir)) continue;
    const item = (catalog[e.itemId] || {}).item;
    if (item && item.mainGameItem) continue; // DLC
    if (item && Array.isArray(item.categories) && item.categories.length && !item.categories.some((c) => c && c.path === 'games')) continue;
    const imported = await readJson(path.join(base, 'import-scan', 'v1-items', `${e.installationId}.item`));
    if (imported && imported.AppCategories && !imported.AppCategories.includes('games')) continue;
    const name = (item && item.title) || (imported && imported.DisplayName) || path.basename(e.dir);
    games.push(
      epicGame({
        appName: e.artifactId,
        namespace: e.namespace,
        itemId: e.itemId,
        name,
        dir: e.dir,
        launchExe: e.launchExecutable,
        launchCommand: e.launchCommand,
        offline: imported && imported.bCanRunOffline && String(imported.OwnershipToken) !== 'true',
      })
    );
  }
  return games;
}

/** Epic's own link that opens its install dialog for a game (where to, then the download, in the Epic Games Launcher). */
function epicInstallUri(namespace, itemId, appName) {
  return `com.epicgames.launcher://apps/${encodeURIComponent(namespace)}%3A${encodeURIComponent(itemId)}%3A${encodeURIComponent(appName)}?action=install`;
}

/**
 * Games the Epic account owns that aren't installed, from the new launcher's
 * own caches (no sign-in; its auth folder isn't read): the library it keeps per
 * account (cache\prod\account\<account>\library-cache.json, the newest one when
 * several accounts were used here) and its catalog cache to tell games from
 * add-ons, apps and tools. installed: the installed games' app names.
 */
async function epicOwnedV2(installed) {
  const base = path.join(process.env.LOCALAPPDATA || '', 'com.epicgames.eglv2', 'cache', 'prod');
  let newest = null;
  try {
    for (const d of await fsp.readdir(path.join(base, 'account'))) {
      const f = path.join(base, 'account', d, 'library-cache.json');
      try {
        const m = (await fsp.stat(f)).mtimeMs;
        if (!newest || m > newest.m) newest = { m, f };
      } catch {}
    }
  } catch {}
  const lib = newest && (await readJson(newest.f));
  if (!lib || !Array.isArray(lib.items)) return [];
  const catalog = ((await readJson(path.join(base, 'catalog-cache.json'))) || {}).items || {};
  const slugs = ((await readJson(path.join(base, 'product-mapping-cache.json'))) || {}).mapping || {};
  const games = [];
  const seen = new Set();
  for (const it of lib.items) {
    if (!it || it.owned !== true || it.recordType !== 'APPLICATION') continue;
    const a = it.appId || {};
    const ns = a.namespaceId || '';
    const itemId = a.itemId || '';
    const appName = a.appName || '';
    if (!ns || !itemId || !appName || installed.has(appName) || seen.has(appName)) continue;
    seen.add(appName);
    // Only what the catalog calls a game (not an add-on, app or engine tool).
    const c = (catalog[itemId] || {}).item;
    if (!c || c.mainGameItem) continue;
    if (!Array.isArray(c.categories) || !c.categories.some((x) => x && x.path === 'games')) continue;
    if (Array.isArray(c.releaseInfo) && c.releaseInfo.length && !c.releaseInfo.some((r) => Array.isArray(r.platform) && r.platform.includes('Windows'))) continue;
    games.push({
      id: `epic-${appName}`,
      name: tidyName(it.title || c.title || appName),
      source: 'epic',
      installDir: '',
      sizeOnDisk: 0,
      launch: { type: 'uri', target: `com.epicgames.launcher://apps/${encodeURIComponent(ns)}%3A${encodeURIComponent(itemId)}%3A${encodeURIComponent(appName)}?action=launch&silent=true` },
      epicInstall: epicInstallUri(ns, itemId, appName),
      epicSlug: typeof slugs[ns] === 'string' ? slugs[ns] : null,
      installed: false,
    });
  }
  return games;
}

/**
 * After a game went to Epic's install dialog: watch Epic's list of installs
 * and rescan when it changes (the download is Epic's; the game joins as
 * installed once Epic has written it), for up to 12 hours.
 */
let epicWatch = null;
function watchEpicInstalls(rescan) {
  const file = path.join(process.env.LOCALAPPDATA || '', 'com.epicgames.eglv2', 'installations.jsonl');
  const stamp = () => {
    try {
      return fs.statSync(file).mtimeMs;
    } catch {
      return 0;
    }
  };
  if (epicWatch) clearInterval(epicWatch.timer);
  const w = { last: stamp(), until: Date.now() + 12 * 3600e3, timer: null };
  w.timer = setInterval(() => {
    const m = stamp();
    if (m !== w.last) {
      w.last = m;
      rescan();
    }
    if (Date.now() > w.until) {
      clearInterval(w.timer);
      if (epicWatch === w) epicWatch = null;
    }
  }, 10000);
  epicWatch = w;
}

/** owned: also the games the account owns that aren't installed (ready to install). */
async function scanEpic({ owned = true } = {}) {
  const v2 = await scanEpicV2();
  let dir = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';
  const reg = await regQuery('HKLM\\SOFTWARE\\WOW6432Node\\Epic Games\\EpicGamesLauncher', 'AppDataPath');
  if (reg && fs.existsSync(path.join(reg, 'Manifests'))) dir = path.join(reg, 'Manifests');

  let files;
  try {
    files = await fsp.readdir(dir);
  } catch {
    files = null;
  }
  if (!files && !v2) return { found: false, games: [] };
  const games = [...(v2 || [])];
  const seen = new Set(games.map((g) => g.id));
  files = files || [];
  for (const f of files) {
    if (!/\.item$/i.test(f)) continue;
    const text = await readText(path.join(dir, f));
    if (!text) continue;
    let j;
    try {
      j = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      continue;
    }
    const cats = j.AppCategories || [];
    if (!cats.includes('games')) continue;
    if (j.bIsIncompleteInstall) continue;
    if (j.MainGameAppName && j.MainGameAppName !== j.AppName) continue; // DLC
    if (!j.InstallLocation || !fs.existsSync(j.InstallLocation)) continue;
    if (seen.has(`epic-${j.AppName}`)) continue; // also in the new launcher's list
    games.push(
      epicGame({
        appName: j.AppName,
        namespace: j.CatalogNamespace,
        itemId: j.CatalogItemId,
        name: j.DisplayName,
        dir: j.InstallLocation,
        launchExe: j.LaunchExecutable,
        launchCommand: j.LaunchCommand,
        offline: j.bCanRunOffline && String(j.OwnershipToken) !== 'true',
      })
    );
  }
  if (owned) games.push(...(await epicOwnedV2(new Set(games.map((g) => g.id.replace(/^epic-/, ''))))));
  return { found: true, games };
}

/* ------------------------------------------------------------------ */
/* Ubisoft Connect                                                     */
/* ------------------------------------------------------------------ */

function regLines(args) {
  return new Promise((resolve) => {
    execFile('reg', args, { windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout) => resolve(err ? '' : String(stdout || '')));
  });
}

/** reg query /s output -> { 'HKEY_...\\Key': { Value: data } } */
function parseReg(text) {
  const out = {};
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) out[(cur = line.trim())] = {};
    else if (cur) {
      const m = line.match(/^\s+(.+?)\s+REG_\w+\s+(.*)$/);
      if (m) out[cur][m[1]] = m[2].trim();
    }
  }
  return out;
}

async function scanUbisoft() {
  const installs = {};
  for (const root of ['HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs', 'HKLM\\SOFTWARE\\Ubisoft\\Launcher\\Installs']) {
    for (const [key, vals] of Object.entries(parseReg(await regLines(['query', root, '/s'])))) {
      const id = key.split('\\').pop();
      if (/^\d+$/.test(id) && vals.InstallDir && !installs[id]) installs[id] = path.normalize(vals.InstallDir);
    }
  }
  const ids = Object.keys(installs);
  if (!ids.length) {
    const client = await regQuery('HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher', 'InstallDir');
    return { found: !!client, games: [] };
  }
  // Display names live in the uninstall entries ("Uplay Install <id>").
  const names = {};
  const un = parseReg(await regLines(['query', 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/f', 'Uplay Install', '/k']));
  for (const key of Object.keys(un)) {
    const id = (key.match(/Uplay Install (\d+)$/) || [])[1];
    if (!id) continue;
    const vals = parseReg(await regLines(['query', key, '/v', 'DisplayName']))[key] || {};
    if (vals.DisplayName) names[id] = vals.DisplayName;
  }
  const games = [];
  for (const id of ids) {
    const dir = installs[id].replace(/[\\/]+$/, '');
    if (!fs.existsSync(dir)) continue;
    const name = tidyName(names[id] || path.basename(dir));
    const best = await findBestExe(dir, name.replace(/^tom clancy'?s\s+/i, ''));
    games.push({
      id: `ubisoft-${id}`,
      name,
      source: 'ubisoft',
      installDir: dir,
      exe: best ? best.file : null,
      launch: { type: 'uri', target: `uplay://launch/${id}/0` },
      direct: best ? { target: best.file, args: '', cwd: path.dirname(best.file) } : null,
      directSafe: false, // Ubisoft games always need Ubisoft Connect running
    });
  }
  return { found: true, games };
}

/* ------------------------------------------------------------------ */
/* Xbox / Microsoft Store (PC Game Pass)                               */
/* ------------------------------------------------------------------ */

// Installed packages that ship a MicrosoftGame.config are games. The package
// folder under WindowsApps is usually a junction into <drive>:\\XboxGames.
const XBOX_PS = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$out = @()
foreach ($p in Get-AppxPackage) {
  $loc = $p.InstallLocation
  if (-not $loc) { continue }
  $cfg = Join-Path $loc 'MicrosoftGame.config'
  if (-not (Test-Path -LiteralPath $cfg)) { continue }
  $m = Get-AppxPackageManifest $p
  $apps = @($m.Package.Applications.Application | ForEach-Object { $_.Id })
  $real = (Get-Item -LiteralPath $loc).Target
  if ($real -is [array]) { $real = $real[0] }
  $out += [pscustomobject]@{ family = $p.PackageFamilyName; pkg = $p.Name; apps = $apps; loc = $loc; real = $real; config = [IO.File]::ReadAllText($cfg) }
}
ConvertTo-Json -InputObject @($out) -Depth 4 -Compress
`;

function powershell(script, timeout = 30000) {
  return new Promise((resolve) => {
    const enc = Buffer.from(script, 'utf16le').toString('base64');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true, timeout, maxBuffer: 32 << 20 }, (err, stdout) =>
      resolve(err && !stdout ? '' : String(stdout || ''))
    );
  });
}

const xmlAttr = (xml, tag, attr) => {
  const m = xml.match(new RegExp(`<${tag}\\b[^>]*\\b${attr}="([^"]*)"`, 'i'));
  return m ? m[1] : null;
};

async function scanXbox() {
  let list = [];
  try {
    list = JSON.parse((await powershell(XBOX_PS)).trim() || '[]');
  } catch {
    return { found: false, games: [] };
  }
  if (!Array.isArray(list)) list = [list];
  const games = [];
  for (const it of list) {
    if (!it || !it.family || !it.config) continue;
    const xml = String(it.config);
    const exes = [...xml.matchAll(/<Executable\b([^>]*)\/?>/gi)].map((m) => ({
      name: (m[1].match(/\bName="([^"]+)"/i) || [])[1],
      id: (m[1].match(/\bId="([^"]+)"/i) || [])[1],
    }));
    const apps = Array.isArray(it.apps) ? it.apps : [it.apps].filter(Boolean);
    const exe = exes.find((e) => apps.includes(e.id)) || exes[0] || {};
    const appId = exe.id && apps.includes(exe.id) ? exe.id : apps[0];
    if (!appId) continue;
    let name = xmlAttr(xml, 'ShellVisuals', 'DefaultDisplayName');
    if (!name || /^ms-resource:/i.test(name)) name = String(it.pkg || '').split('.').pop().replace(/([a-z])([A-Z])/g, '$1 $2');
    const dir = path.resolve(it.real && fs.existsSync(it.real) ? it.real : it.loc);
    games.push({
      id: `xbox-${String(it.pkg || it.family).toLowerCase()}`,
      name: tidyName(name),
      source: 'xbox',
      installDir: dir,
      // Package processes can report either path.
      altDirs: it.loc && path.resolve(it.loc) !== dir ? [path.resolve(it.loc)] : [],
      exe: exe.name ? path.join(dir, exe.name) : null,
      storeId: (xml.match(/<StoreId>([^<]+)<\/StoreId>/i) || [])[1] || null,
      // Packaged games are started by Windows itself: no Xbox app involved.
      launch: { type: 'aumid', target: `${it.family}!${appId}` },
    });
  }
  return { found: true, games };
}

module.exports = { scanFolder, scanSteam, scanEpic, watchEpicInstalls, scanUbisoft, scanXbox, findBestExe, findExeCandidates, describeFile, readSteamUser, findSteamPath, tidyName, hashId, similarity, launchKey, EXE_SKIP, STEAM_EXCLUDED_IDS, STEAM_EXCLUDED_NAMES };
