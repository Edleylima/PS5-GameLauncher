//! Settings › Storage › Games and Apps (port of main/storage.js), like the
//! PS5's storage screens: the PC's drives, the games installed on each with
//! their size, and deleting them. Steam games are uninstalled the way Steam
//! does it (steamdownloads.rs); Epic games are uninstalled here too, without
//! opening the Epic Games Launcher (the plan half mirrors
//! main/epicuninstall.js); a PC game's folder is only deleted when it is
//! clearly that game's own (mirroring main/storageplan.js). Two entries
//! for one install (Limbo PC + Limbo Epic) never block each other: either
//! one uninstalls the install, and both entries go.

use crate::util::{basename, dirname, normalize, now_ms, send, truthy};
use crate::{launcher, library, scanner, steamdownloads};
use regex::Regex;
use serde_json::{json, Map, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock, Mutex,
    },
};
use tauri::AppHandle;

/// Still uninstalled in their own launcher: no safe record to remove here.
fn launcher_name(source: &str) -> Option<&'static str> {
    match source {
        "ubisoft" => Some("Ubisoft Connect"),
        "xbox" => Some("the Xbox app"),
        _ => None,
    }
}

/// Why an Epic game was refused, as the renderer says it (views/storage.js).
fn epic_refusal(reason: &str) -> &'static str {
    match reason {
        "epic-no-manifest" => "No Epic install record was found: uninstall it in the Epic Games Launcher",
        "epic-mismatch" => "Its Epic install record doesn’t match its folder: uninstall it in the Epic Games Launcher",
        "epic-path" => "Its folder isn’t clear: delete it yourself",
        "shared" => "Shares its program with other games",
        _ => "It can’t be deleted here.",
    }
}

static SHORTCUT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\.(lnk|url)$").unwrap());

fn lower(p: &str) -> String {
    normalize(p).trim_end_matches(['\\', '/']).to_lowercase()
}

/// a is b, or b is inside a.
fn contains(a: &str, b: &str) -> bool {
    let (x, y) = (lower(a), lower(b));
    y == x || y.starts_with(&format!("{x}\\"))
}

fn drive_root(p: &str) -> String {
    let n = normalize(p);
    if n.len() >= 2 && n.as_bytes()[1] == b':' {
        format!("{}\\", &n[..2])
    } else if let Some(rest) = n.strip_prefix("\\\\") {
        let parts: Vec<&str> = rest.splitn(3, '\\').collect();
        if parts.len() >= 2 {
            format!("\\\\{}\\{}\\", parts[0], parts[1])
        } else {
            String::new()
        }
    } else if n.starts_with('\\') {
        "\\".into()
    } else {
        String::new()
    }
}

/* ------------------------------------------------------------------ */
/* Epic uninstall plan (mirror of main/epicuninstall.js)               */
/* ------------------------------------------------------------------ */

#[derive(Clone)]
struct EpicManifest {
    file: String,
    app: String,
    main: String,
    loc: String,
    display: String,
    categories: Vec<String>,
}

#[derive(Clone)]
struct EpicV2 {
    id: String,
    artifact: String,
    item: String,
    dir: String,
    complete: bool,
    parent: String,
}

#[derive(Clone, Default)]
struct EpicRecords {
    manifests: Vec<EpicManifest>,
    v2: Vec<EpicV2>,
    v2_base: String,
    v2_file: String,
}

/// Everything deciding an Epic uninstall needs besides the game itself.
struct EpicContext {
    records: EpicRecords,
    inside_guard: Vec<String>,
    legendary: HashMap<String, String>,
}

struct EpicPlan {
    app: String,
    root: String,
    extra_roots: Vec<String>,
    manifest_files: Vec<String>,
    v2_ids: Vec<String>,
    legendary: bool,
    orphan: bool,
}

fn norm_path(p: &str) -> String {
    if p.trim().is_empty() {
        return String::new();
    }
    normalize(p.trim()).trim_end_matches('\\').to_string()
}

fn same_path(a: &str, b: &str) -> bool {
    !a.is_empty() && !b.is_empty() && lower(a) == lower(b)
}

/// A folder with one of these names is a library or system folder holding
/// other things, never one game's own install folder.
const BLOCKED_BASENAMES: [&str; 13] = [
    "epic games", "epicgameslauncher", "launcher", "common", "steamapps", "windows", "program files", "program files (x86)", "programdata", "users", "documents", "appdata", "",
];

/// Why this folder may not be deleted as an Epic game's install folder, or
/// None when it may. guard: folders the root may not be or contain;
/// inside_guard: folders it may not sit inside either (Windows, ProgramData,
/// and where saves live); others: other games' folders and programs.
fn epic_root_refusal(root: &str, guard: &[String], inside_guard: &[String], others: &[String]) -> Option<&'static str> {
    let n = norm_path(root);
    let parts: Vec<&str> = n.split('\\').filter(|p| !p.is_empty()).collect();
    let drive = parts.first().is_some_and(|p| p.len() == 2 && p.as_bytes()[1] == b':');
    let unc = n.starts_with("\\\\");
    if (!drive && !unc) || (drive && parts.len() < 2) || (unc && parts.len() < 3) {
        return Some("epic-path"); // relative, a drive root, or a UNC share root
    }
    if BLOCKED_BASENAMES.contains(&basename(&n).to_lowercase().as_str()) {
        return Some("epic-path");
    }
    if guard.iter().any(|p| !p.is_empty() && contains(&n, p)) {
        return Some("epic-path");
    }
    if inside_guard.iter().any(|p| !p.is_empty() && contains(p, &n)) {
        return Some("epic-path");
    }
    if others.iter().any(|p| !p.is_empty() && (contains(&n, p) || contains(p, &n))) {
        return Some("shared");
    }
    None
}

fn norm_name(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect()
}

/// The catalog item id inside an Epic launch link (namespace:item:app).
fn launch_item_id(g: &Value) -> String {
    let target = g["launch"]["target"].as_str().unwrap_or("");
    let Some(rest) = target.split("apps/").nth(1) else { return String::new() };
    let raw = rest.split('?').next().unwrap_or("");
    // Percent-decode enough for the separators (%3A) Epic writes.
    let decoded = raw.replace("%3A", ":").replace("%3a", ":");
    let parts: Vec<&str> = decoded.split(':').collect();
    if parts.len() >= 3 { parts[1].to_string() } else { String::new() }
}

/// The uninstall plan for one Epic game, or the reason it is refused. Proof
/// is an Epic record (classic or imported .item manifest, new launcher
/// entry, or Legendary's installed.json) naming this app — or its catalog
/// item, or its exact display name — and this exact folder. A record naming
/// this app in a different folder refuses outright. With no record at all
/// (an orphan folder Epic no longer lists) only the folder goes, and only
/// when it is clearly this game's; the plan says orphan so the confirmation
/// can warn that Epic may still show it as installed. DLC records go too; a
/// DLC folder outside the game's own is only deleted when it passes the
/// same checks. Saves outside the install folder are never touched.
fn plan_epic_uninstall(g: &Value, ctx: &EpicContext, guard: &[String], others: &[String]) -> Result<EpicPlan, &'static str> {
    let install_dir = g["installDir"].as_str().unwrap_or("");
    if g["source"] != "epic" || install_dir.is_empty() {
        return Err("epic-no-manifest");
    }
    let Some(app) = g["id"].as_str().and_then(|i| i.strip_prefix("epic-")).filter(|a| !a.is_empty()) else {
        return Err("epic-no-manifest");
    };
    let root = norm_path(install_dir);
    if let Some(why) = epic_root_refusal(&root, guard, &ctx.inside_guard, others) {
        return Err(why);
    }
    let item_id = launch_item_id(g);
    let mut manifest_files: Vec<String> = Vec::new();
    let mut proof = false;
    for m in &ctx.records.manifests {
        let is_main = m.app == app && (m.main.is_empty() || m.main == app);
        let is_dlc = m.app != app && m.main == app;
        if is_main || is_dlc {
            if is_main && !same_path(&m.loc, &root) {
                return Err("epic-mismatch");
            }
            if !manifest_files.contains(&m.file) {
                manifest_files.push(m.file.clone());
            }
            proof = proof || is_main;
            continue;
        }
        // A record under another app name (an edition alias) naming this
        // exact folder and this exact game is proof too — never a DLC record.
        if same_path(&m.loc, &root)
            && (m.main.is_empty() || m.main == m.app)
            && (m.categories.is_empty() || m.categories.iter().any(|c| c == "games"))
            && !norm_name(&m.display).is_empty()
            && norm_name(&m.display) == norm_name(g["name"].as_str().unwrap_or(""))
        {
            if !manifest_files.contains(&m.file) {
                manifest_files.push(m.file.clone());
            }
            proof = true;
        }
    }
    let mut v2_ids = Vec::new();
    let mut main_ids: HashSet<String> = HashSet::new();
    for e in &ctx.records.v2 {
        if !e.parent.is_empty() {
            continue;
        }
        let names_app = e.artifact == app || (!item_id.is_empty() && e.item == item_id);
        if !names_app {
            continue;
        }
        if e.complete && !same_path(&e.dir, &root) {
            return Err("epic-mismatch");
        }
        if !same_path(&e.dir, &root) {
            continue;
        }
        v2_ids.push(e.id.clone());
        main_ids.insert(e.id.clone());
        proof = proof || e.complete;
    }
    // Legendary's record is proof whoever starts the game now.
    let mut legendary = false;
    if let Some(p) = ctx.legendary.get(app) {
        if !same_path(p, &root) {
            return Err("epic-mismatch");
        }
        proof = true;
        legendary = true;
    }
    if !proof {
        let exe = g["exe"].as_str().unwrap_or("");
        let parent = root.rsplit('\\').nth(1).unwrap_or("");
        let exe_stem = basename(exe).rsplit_once('.').map(|(stem, _)| stem.to_string()).unwrap_or_else(|| basename(exe));
        let clearly_own = norm_name(&basename(&root)) == norm_name(g["name"].as_str().unwrap_or(""))
            || parent.eq_ignore_ascii_case("epic games")
            || (!exe.is_empty() && contains(&root, exe) && norm_name(&exe_stem) == norm_name(g["name"].as_str().unwrap_or("")));
        if !clearly_own {
            return Err("epic-no-manifest");
        }
        return Ok(EpicPlan { app: app.to_string(), root, extra_roots: Vec::new(), manifest_files: Vec::new(), v2_ids: Vec::new(), legendary: false, orphan: true });
    }
    let mut extra_roots: Vec<String> = Vec::new();
    let extra = |dir: &str, extra_roots: &mut Vec<String>| -> Option<&'static str> {
        if dir.is_empty() || contains(&root, dir) {
            return None;
        }
        let mut with_root = others.to_vec();
        with_root.push(root.clone());
        if let Some(why) = epic_root_refusal(dir, guard, &ctx.inside_guard, &with_root) {
            return Some(why);
        }
        if !extra_roots.iter().any(|r| contains(r, dir)) {
            extra_roots.push(norm_path(dir));
        }
        None
    };
    for m in &ctx.records.manifests {
        if m.app != app && m.main == app {
            if let Some(why) = extra(&m.loc, &mut extra_roots) {
                return Err(why);
            }
        }
    }
    for e in &ctx.records.v2 {
        if !e.parent.is_empty() && main_ids.contains(&e.parent) {
            v2_ids.push(e.id.clone());
            if let Some(why) = extra(&e.dir, &mut extra_roots) {
                return Err(why);
            }
        }
    }
    Ok(EpicPlan { app: app.to_string(), root, extra_roots, manifest_files, v2_ids, legendary, orphan: false })
}

/// installations.jsonl without the given installations: the header and every
/// other line stay verbatim (a line that doesn't parse stays too).
fn filter_installations(text: &str, ids: &[String]) -> (String, usize) {
    let mut kept = Vec::new();
    let mut removed = 0;
    for (i, line) in text.split('\n').enumerate() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if i > 0 && !line.trim().is_empty() {
            if let Ok(e) = serde_json::from_str::<Value>(line) {
                if ids.iter().any(|id| e["installationId"].as_str() == Some(id.as_str()) || crate::util::js_str(&e["installationId"]) == *id) {
                    removed += 1;
                    continue;
                }
            }
        }
        kept.push(line);
    }
    (kept.join("\n"), removed)
}

/// Is the Epic Games Launcher in a `tasklist /NH` snapshot?
fn epic_running_from_tasklist(stdout: &str) -> bool {
    stdout.to_lowercase().lines().any(|line| {
        let s = line.trim_start();
        s.starts_with("epicgameslauncher.exe") && (s.len() == 21 || s[21..].starts_with(char::is_whitespace))
    })
}

/* ------------------------------------------------------------------ */
/* Duplicates and local folders (mirror of main/storageplan.js)        */
/* ------------------------------------------------------------------ */

fn is_absolute_win(p: &str) -> bool {
    let n = norm_path(p);
    (n.len() >= 3 && n.as_bytes()[1] == b':' && n.as_bytes()[2] == b'\\') || n.starts_with("\\\\")
}

/// The file that starts a local game: its .exe, or its .bat/.cmd launcher.
fn program_of(g: &Value) -> String {
    let exe = exe_of(g);
    if !exe.is_empty() {
        return exe;
    }
    for t in [g["launch"]["target"].as_str().unwrap_or(""), g["path"].as_str().unwrap_or("")] {
        let lower = t.to_lowercase();
        if is_absolute_win(t) && (lower.ends_with(".exe") || lower.ends_with(".bat") || lower.ends_with(".cmd")) {
            return norm_path(t);
        }
    }
    String::new()
}

fn install_dir_of(g: &Value) -> String {
    let d = g["installDir"].as_str().unwrap_or("");
    if is_absolute_win(d) { norm_path(d) } else { String::new() }
}

/// Two entries for one install: the same install folder, the same program
/// under the same name, or a duplicate entry (no folder of its own) whose
/// program sits inside the other's install folder under the same name. A
/// different game nested inside the folder and an emulator shared by
/// several ROMs are not duplicates.
fn same_install(a: &Value, b: &Value) -> bool {
    if a["id"] == b["id"] {
        return false;
    }
    let (a_dir, b_dir) = (install_dir_of(a), install_dir_of(b));
    if !a_dir.is_empty() && !b_dir.is_empty() && same_path(&a_dir, &b_dir) {
        return true;
    }
    let a_exe = {
        let e = exe_of(a);
        if e.is_empty() { program_of(a) } else { e }
    };
    let b_exe = {
        let e = exe_of(b);
        if e.is_empty() { program_of(b) } else { e }
    };
    let same_name = scanner::similarity(a["name"].as_str().unwrap_or(""), b["name"].as_str().unwrap_or("")) >= 0.5;
    if !a_exe.is_empty() && !b_exe.is_empty() && same_path(&a_exe, &b_exe) {
        if same_name {
            return true;
        }
        if !a_dir.is_empty() && contains(&a_dir, &b_exe) && (b_dir.is_empty() || same_path(&a_dir, &b_dir)) {
            return true;
        }
        if !b_dir.is_empty() && contains(&b_dir, &a_exe) && (a_dir.is_empty() || same_path(&a_dir, &b_dir)) {
            return true;
        }
        return false;
    }
    if !same_name {
        return false;
    }
    (!a_dir.is_empty() && !b_exe.is_empty() && contains(&a_dir, &b_exe) && b_dir.is_empty())
        || (!b_dir.is_empty() && !a_exe.is_empty() && contains(&b_dir, &a_exe) && a_dir.is_empty())
}

/// The other entries that are this same install.
fn duplicate_games<'a>(g: &Value, games: &'a [Value]) -> Vec<&'a Value> {
    games.iter().filter(|o| o["id"] != g["id"] && o["installed"] != false && same_install(g, o)).collect()
}

/// Folders and programs of other, different games. Duplicates of this
/// install don't block it: deleting the install takes both entries with it.
fn distinct_other_paths(g: &Value, games: &[Value]) -> Vec<String> {
    let dup: HashSet<String> = duplicate_games(g, games).iter().filter_map(|o| o["id"].as_str().map(str::to_string)).collect();
    games
        .iter()
        .filter(|o| o["id"] != g["id"] && o["installed"] != false && !dup.contains(o["id"].as_str().unwrap_or("")))
        .flat_map(|o| {
            let exe = exe_of(o);
            [install_dir_of(o), if exe.is_empty() { program_of(o) } else { exe }]
        })
        .filter(|p| !p.is_empty())
        .collect()
}

struct PcPlan {
    ok: bool,
    root: Option<String>,
    reason: Option<&'static str>,
    duplicates: Vec<String>,
}

/// The folder a local/PC game may delete, or why not. Candidates, best
/// proof first: the recorded install folder, then folders above the
/// program named like the game (outermost first, skipping one that holds a
/// different game for a narrower one), then the program's own folder when
/// it is clearly the game's.
fn plan_pc_uninstall(g: &Value, games: &[Value], guard: &[String], inside_guard: &[String]) -> PcPlan {
    let duplicates: Vec<String> = duplicate_games(g, games).iter().filter_map(|o| o["id"].as_str().map(str::to_string)).collect();
    let program = program_of(g);
    let install_dir = install_dir_of(g);
    let others = distinct_other_paths(g, games);
    // One program starting different games (an emulator and its ROMs).
    if !program.is_empty()
        && games.iter().any(|o| {
            o["id"] != g["id"] && o["installed"] != false && !duplicates.iter().any(|d| Some(d.as_str()) == o["id"].as_str()) && same_path(&program_of(o), &program)
        })
    {
        return PcPlan { ok: false, root: if install_dir.is_empty() { None } else { Some(install_dir) }, reason: Some("shared"), duplicates };
    }
    let mut candidates: Vec<String> = Vec::new();
    let add = |root: &str, candidates: &mut Vec<String>| {
        if is_absolute_win(root) && !candidates.iter().any(|c| same_path(c, root)) {
            candidates.push(norm_path(root));
        }
    };
    if !install_dir.is_empty() {
        add(&install_dir, &mut candidates);
    }
    let path = g["path"].as_str().unwrap_or("");
    if is_absolute_win(path) && !basename(path).contains('.') {
        add(path, &mut candidates);
    }
    let mut ancestors: Vec<String> = Vec::new();
    if !program.is_empty() {
        let mut dir = dirname(&program);
        loop {
            ancestors.push(dir.clone());
            let parent = dirname(&dir);
            if parent == dir {
                break;
            }
            dir = parent;
        }
    }
    for dir in ancestors.iter().rev() {
        if scanner::similarity(&basename(dir), g["name"].as_str().unwrap_or("")) >= 0.5 {
            add(dir, &mut candidates);
        }
    }
    if !program.is_empty() {
        const GENERIC: [&str; 16] = [
            "bin", "binaries", "win64", "win32", "x64", "x86", "shipping", "content", "engine", "redist", "_commonredist", "support", "tools", "game", "games", "jogos",
        ];
        let mut dir = dirname(&program);
        while GENERIC.contains(&basename(&dir).to_lowercase().as_str()) && dirname(&dir) != dir {
            dir = dirname(&dir);
        }
        // "common"/"steamapps"/"epic games" as the program's folder is a
        // library, never the game's own (epic_root_refusal refuses it too).
        let parent = dirname(&dir);
        let stem = basename(&program).rsplit_once('.').map(|(stem, _)| stem.to_string()).unwrap_or_else(|| basename(&program));
        let clearly_own = scanner::similarity(&basename(&dir), &stem) >= 0.5
            || scanner::similarity(&stem, g["name"].as_str().unwrap_or("")) >= 0.5
            || ["jogos", "games", "epic games", "steamapps", "common", "program files", "program files (x86)"].contains(&basename(&parent).to_lowercase().as_str())
            || guard.iter().any(|p| same_path(p, &parent));
        if clearly_own {
            add(&dir, &mut candidates);
        }
    }
    if candidates.is_empty() {
        return PcPlan { ok: false, root: None, reason: Some("unknown"), duplicates };
    }
    // Launch arguments pointing outside the folder (a ROM for an emulator
    // shortcut) mean the folder is the tool's, not the game's.
    let args = g["launch"]["args"].as_str().unwrap_or("");
    let arg_paths: Vec<String> = args
        .split(|c: char| c.is_whitespace() || c == '"')
        .filter(|w| w.len() >= 3 && w.as_bytes()[1] == b':' && w.as_bytes()[2] == b'\\')
        .map(str::to_string)
        .collect();
    let mut first: Option<(&'static str, String)> = None;
    for root in &candidates {
        let mut why = epic_root_refusal(root, guard, inside_guard, &others).map(|w| if w == "epic-path" { "unknown" } else { w });
        if why.is_none() && !program.is_empty() && !contains(root, &program) {
            why = Some("unknown");
        }
        if why.is_none() && arg_paths.iter().any(|p| !contains(root, p)) {
            why = Some("shared");
        }
        match why {
            None => return PcPlan { ok: true, root: Some(root.clone()), reason: None, duplicates },
            Some(w) => {
                if first.is_none() {
                    first = Some((w, root.clone()));
                }
            }
        }
    }
    let (reason, root) = first.unwrap();
    PcPlan { ok: false, root: Some(root), reason: Some(reason), duplicates }
}

/// Bytes in a folder (files only; links and NTFS junctions aren't followed), or in one file.
pub fn folder_size(dir: &str) -> u64 {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    match fs::symlink_metadata(dir) {
        Ok(m) if m.is_file() => return m.len(),
        Ok(m) if m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 => return 0,
        Ok(_) => {}
        Err(_) => return 0,
    }
    let mut total = 0;
    let mut stack = vec![PathBuf::from(dir)];
    while let Some(d) = stack.pop() {
        let Ok(rd) = fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(e.path()) else { continue };
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                continue;
            }
            if meta.is_dir() {
                stack.push(e.path());
            } else if meta.is_file() {
                total += meta.len();
            }
        }
    }
    total
}

pub struct Storage {
    cache_file: PathBuf,
    /// lower(root) -> bytes (in the order measured, as the file keeps them)
    sizes: Mutex<Map<String, Value>>,
    /// roots measured since the launcher started
    measured: Mutex<HashSet<String>>,
    measuring: AtomicBool,
    deleting: AtomicBool,
    /// Epic's install records, cached by the files' stamps (see epic_records).
    epic_cache: Mutex<Option<(String, EpicRecords)>>,
}

impl Storage {
    pub fn new(data_dir: &Path) -> Self {
        let cache_file = data_dir.join("game-sizes.json");
        let sizes = fs::read_to_string(&cache_file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
        let sizes = sizes.into_iter().map(|(k, v)| (k, json!(crate::util::num(&v)))).collect();
        Self { cache_file, sizes: Mutex::new(sizes), measured: Mutex::new(HashSet::new()), measuring: AtomicBool::new(false), deleting: AtomicBool::new(false), epic_cache: Mutex::new(None) }
    }
}

fn st(app: &AppHandle) -> &Storage {
    &launcher(app).inner().storage
}

/// Folders a game folder may never be (or contain): system, user and library roots.
fn protected_paths(app: &AppHandle) -> Vec<String> {
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let home = env("USERPROFILE").unwrap_or_default();
    let mut list: Vec<String> = vec![env("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())];
    list.extend([env("ProgramFiles"), env("ProgramFiles(x86)"), env("ProgramData")].into_iter().flatten());
    list.push(dirname(&home));
    list.push(home.clone());
    for d in ["Desktop", "Documents", "Downloads", "Music", "Pictures", "Videos", "AppData"] {
        list.push(crate::util::join(&[&home, d]));
    }
    if let Some(f) = launcher(app).settings.lock().unwrap().data["folders"].as_array() {
        list.extend(f.iter().filter_map(|x| x.as_str().map(str::to_string)));
    }
    if let Some(sp) = steamdownloads::steam_path(app) {
        list.push(sp);
        for l in steamdownloads::libs(app) {
            list.push(crate::util::join(&[&l, "common"]));
            list.push(dirname(&l));
            list.push(l);
        }
    }
    list.into_iter().filter(|p| !p.is_empty()).collect()
}

/// Folders an Epic install folder may not sit inside: Windows, ProgramData,
/// and where saves live (Documents, AppData).
fn inside_guard_paths() -> Vec<String> {
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let home = env("USERPROFILE").unwrap_or_default();
    let mut list = vec![env("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())];
    list.extend(env("ProgramData"));
    for d in ["Documents", "AppData"] {
        list.push(crate::util::join(&[&home, d]));
    }
    list.into_iter().filter(|p| !p.is_empty()).collect()
}

/// Epic's own install records: the classic .item manifests, the new
/// launcher's imported copies of them (import-scan/v1-items) and its
/// installations.jsonl (latest entry per installation, as scanner.rs
/// reads it). Cached by the files' stamps; Storage asks often (every size
/// that comes in), Epic's records change rarely. Blocking.
fn epic_records(app: &AppHandle) -> EpicRecords {
    let manifests_dir = scanner::epic_manifests_dir();
    let v2_base = crate::util::join(&[&std::env::var("LOCALAPPDATA").unwrap_or_default(), "com.epicgames.eglv2"]);
    let v2_file = crate::util::join(&[&v2_base, "installations.jsonl"]);
    let imported_dir = crate::util::join(&[&v2_base, "import-scan", "v1-items"]);
    let stamp_of = |f: &str| match fs::metadata(f) {
        Ok(m) => format!("{:?}:{}", m.modified().ok(), m.len()),
        Err(_) => "-".to_string(),
    };
    let item_files = |dir: &str| -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .map(|rd| rd.flatten().filter_map(|f| f.file_name().into_string().ok()).filter(|f| f.to_lowercase().ends_with(".item")).collect())
            .unwrap_or_default();
        names.sort();
        names.iter().map(|f| crate::util::join(&[dir, f])).collect()
    };
    let files: Vec<String> = item_files(&manifests_dir).into_iter().chain(item_files(&imported_dir)).collect();
    let stamp = format!("{}|{}", files.iter().map(|f| format!("{f}:{}", stamp_of(f))).collect::<Vec<_>>().join("|"), stamp_of(&v2_file));
    if let Some((s, rec)) = st(app).epic_cache.lock().unwrap().as_ref() {
        if *s == stamp {
            return rec.clone();
        }
    }
    let mut manifests = Vec::new();
    for file in &files {
        let Ok(text) = fs::read_to_string(file) else { continue };
        let Ok(j) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else { continue };
        let s = |k: &str| j[k].as_str().unwrap_or("").to_string();
        manifests.push(EpicManifest {
            file: file.clone(),
            app: s("AppName"),
            main: s("MainGameAppName"),
            loc: s("InstallLocation"),
            display: s("DisplayName"),
            categories: j["AppCategories"].as_array().map(|a| a.iter().filter_map(|c| c.as_str().map(str::to_string)).collect()).unwrap_or_default(),
        });
    }
    let mut latest: Vec<(String, Value)> = Vec::new();
    let mut idx: HashMap<String, usize> = HashMap::new();
    if let Ok(text) = fs::read_to_string(&v2_file) {
        for line in text.lines().skip(1) {
            if line.trim().is_empty() {
                continue;
            }
            let Ok(e) = serde_json::from_str::<Value>(line) else { continue };
            let id = crate::util::js_str(&e["installationId"]);
            if id.is_empty() {
                continue;
            }
            if let Some(&pos) = idx.get(&id) {
                latest[pos].1 = e;
            } else {
                idx.insert(id.clone(), latest.len());
                latest.push((id, e));
            }
        }
    }
    let v2 = latest
        .into_iter()
        .map(|(id, e)| EpicV2 {
            id,
            artifact: e["artifactId"].as_str().unwrap_or("").to_string(),
            item: e["itemId"].as_str().unwrap_or("").to_string(),
            dir: e["dir"].as_str().unwrap_or("").to_string(),
            complete: truthy(&e["complete"]),
            parent: crate::util::js_str(&e["parentInstallationId"]),
        })
        .collect();
    let rec = EpicRecords { manifests, v2, v2_base, v2_file };
    *st(app).epic_cache.lock().unwrap() = Some((stamp, rec.clone()));
    rec
}

fn epic_context(app: &AppHandle) -> EpicContext {
    EpicContext { records: epic_records(app), inside_guard: inside_guard_paths(), legendary: crate::legendary::installed_paths(app) }
}

/// The program a shortcut or manually added game starts.
fn exe_of(g: &Value) -> String {
    let t = g["exe"].as_str().filter(|e| !e.is_empty()).or_else(|| (g["launch"]["type"] == "exe").then(|| g["launch"]["target"].as_str().unwrap_or(""))).unwrap_or("");
    if is_absolute_win(t) {
        norm_path(t)
    } else {
        String::new()
    }
}

/// Folders a PC game's folder may not sit inside: Windows and ProgramData.
fn pc_inside_guard_paths() -> Vec<String> {
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let mut list = vec![env("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())];
    list.extend(env("ProgramData"));
    list
}

struct At {
    root: Option<String>,
    drive: Option<String>,
    deletable: bool,
    reason: Option<&'static str>,
    launcher: Option<&'static str>,
    delete_kind: &'static str,
    orphan: bool,
    duplicate_ids: Vec<String>,
}

/// Where a game lives and whether the launcher may delete it, and how
/// (delete_kind). A duplicate entry for a store install deletes through
/// that store, so its record goes with the folder; a local game's folder
/// is plan_pc_uninstall's call. duplicate_ids are the other entries for
/// this same install: they never block it, and they go with it.
fn locate(g: &Value, games: &[Value], guard: &[String], epic: &EpicContext) -> Option<At> {
    if g["installed"] == false {
        return None;
    }
    let s = |k: &str| g[k].as_str().unwrap_or("").to_string();
    let duplicate_ids: Vec<String> = duplicate_games(g, games).iter().filter_map(|o| o["id"].as_str().map(str::to_string)).collect();
    let at = |root: Option<String>, deletable: bool, reason: Option<&'static str>, delete_kind: &'static str| At {
        root,
        drive: None,
        deletable,
        reason,
        launcher: None,
        delete_kind,
        orphan: false,
        duplicate_ids: duplicate_ids.clone(),
    };
    if g["source"] == "steam" {
        let d = s("installDir");
        if d.is_empty() || basename(&d).to_lowercase() == "common" || !Path::new(&d).exists() {
            return None;
        }
        return Some(at(Some(d), true, None, "steam"));
    }
    // An emulated game is its ROM file (the emulator is shared, never deleted).
    if g["source"] == "emulator" {
        let p = s("path");
        if p.is_empty() || !Path::new(&p).exists() {
            return None;
        }
        return Some(at(Some(p), true, None, "emulator"));
    }
    if g["source"] == "epic" {
        let d = s("installDir");
        if d.is_empty() || !Path::new(&d).exists() {
            return None;
        }
        let others = distinct_other_paths(g, games);
        return Some(match plan_epic_uninstall(g, epic, guard, &others) {
            Ok(plan) => At { orphan: plan.orphan, ..at(Some(d), true, None, "epic") },
            Err(why) => at(Some(d), false, Some(why), "epic"),
        });
    }
    if let Some(name) = launcher_name(g["source"].as_str().unwrap_or("")) {
        let d = s("installDir");
        if d.is_empty() || !Path::new(&d).exists() {
            return None;
        }
        return Some(At { launcher: Some(name), ..at(Some(d), false, Some("launcher"), "launcher") });
    }
    // A local entry that is really a store install (Limbo PC beside Limbo
    // Epic): uninstall through the store, record and folder together.
    if let Some(store) = duplicate_games(g, games).into_iter().find(|o| o["source"] == "epic" || o["source"] == "steam" || launcher_name(o["source"].as_str().unwrap_or("")).is_some()) {
        if let Some(mut store_at) = locate(store, games, guard, epic) {
            let mut ids = vec![store["id"].as_str().unwrap_or("").to_string()];
            for id in duplicate_ids {
                if !ids.contains(&id) {
                    ids.push(id);
                }
            }
            store_at.duplicate_ids = ids;
            return Some(store_at);
        }
    }
    let plan = plan_pc_uninstall(g, games, guard, &pc_inside_guard_paths());
    let where_ = plan.root.clone().unwrap_or_else(|| {
        let d = s("installDir");
        if !d.is_empty() {
            d
        } else if !exe_of(g).is_empty() {
            exe_of(g)
        } else {
            g["launch"]["target"].as_str().unwrap_or("").to_string()
        }
    });
    if where_.is_empty() || !Path::new(&where_).exists() {
        return None;
    }
    Some(At {
        drive: if plan.root.is_none() { Some(where_) } else { None },
        duplicate_ids: plan.duplicates,
        ..at(plan.root, plan.ok, plan.reason, "pc")
    })
}

pub async fn drives(app: &AppHandle) -> Value {
    let list = launcher(app).system.request("drives", json!({}), 5000).await.ok().filter(|v| v.is_array());
    let list = match list {
        Some(l) => l,
        None => {
            // Without the helper: every drive letter that answers.
            let mut out = Vec::new();
            for l in "CDEFGHIJKLMNOPQRSTUVWXYZ".chars() {
                if let Some((total, free)) = crate::winapi::disk_space(&format!("{l}:\\")) {
                    out.push(json!({ "root": format!("{l}:\\"), "label": "", "total": total, "free": free }));
                }
            }
            Value::Array(out)
        }
    };
    Value::Array(
        list.as_array()
            .into_iter()
            .flatten()
            .map(|d| {
                let mut m = d.as_object().cloned().unwrap_or_default();
                let root = d["root"].as_str().unwrap_or("");
                m.insert("letter".into(), json!(root.chars().take(2).collect::<String>().to_uppercase()));
                Value::Object(m)
            })
            .collect(),
    )
}

/// Drives and installed games, with the sizes known so far (the rest are measured in the background).
pub async fn info(app: &AppHandle) -> Value {
    let games = library::games(app);
    let guard = protected_paths(app);
    let running: HashSet<String> = launcher(app).monitor.list().as_array().into_iter().flatten().filter_map(|r| r["id"].as_str().map(str::to_string)).collect();
    let (items, todo) = {
        let games2 = games.clone();
        let sizes = st(app).sizes.lock().unwrap().clone();
        let app2 = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let epic = epic_context(&app2);
            let mut items = Vec::new();
            let mut todo = Vec::new();
            for g in &games2 {
                let Some(at) = locate(g, &games2, &guard, &epic) else { continue };
                let key = at.root.as_deref().map(lower);
                let mut size = Value::Null;
                if g["source"] == "steam" && crate::util::num(&g["sizeOnDisk"]) > 0.0 {
                    size = g["sizeOnDisk"].clone();
                } else if let Some(v) = key.as_ref().and_then(|k| sizes.get(k)) {
                    size = v.clone();
                }
                let place = at.root.clone().or(at.drive.clone()).unwrap_or_default();
                let item = json!({
                    "id": g["id"], "name": g["name"], "source": g["source"],
                    "category": g["category"].as_str().filter(|c| !c.is_empty()).unwrap_or("game"),
                    "root": at.root, "drive": drive_root(&place).chars().take(2).collect::<String>().to_uppercase(),
                    "size": size,
                    "lastUsed": crate::util::num(&g["lastPlayed"]).max(crate::util::num(&g["steamLastPlayed"])),
                    "addedAt": if truthy(&g["addedAt"]) { g["addedAt"].clone() } else { json!(0) },
                    "running": false, "deletable": at.deletable, "reason": at.reason, "launcher": at.launcher,
                    "deleteKind": at.delete_kind, "orphan": at.orphan, "duplicateIds": at.duplicate_ids,
                });
                if let Some(root) = &at.root {
                    if !(g["source"] == "steam" && truthy(&item["size"])) {
                        todo.push(root.clone());
                    }
                }
                items.push(item);
            }
            (items, todo)
        })
        .await
        .unwrap_or_default()
    };
    let items: Vec<Value> = items
        .into_iter()
        .map(|mut it| {
            let dup_running = it["duplicateIds"].as_array().is_some_and(|ids| ids.iter().any(|id| running.contains(id.as_str().unwrap_or(""))));
            it["running"] = json!(running.contains(it["id"].as_str().unwrap_or("")) || dup_running);
            it
        })
        .collect();
    measure(app, todo);
    let drives = drives(app).await;
    let drives: Vec<Value> = drives
        .as_array()
        .into_iter()
        .flatten()
        .map(|d| {
            let on: Vec<&Value> = items.iter().filter(|it| it["drive"] == d["letter"]).collect();
            let mut m = d.as_object().cloned().unwrap_or_default();
            m.insert("count".into(), json!(on.len()));
            // A duplicated install counts once.
            let mut seen_roots: HashSet<String> = HashSet::new();
            let games_bytes: f64 = on
                .iter()
                .filter(|it| seen_roots.insert(it["root"].as_str().map(lower).unwrap_or_else(|| it["id"].as_str().unwrap_or("").to_string())))
                .map(|it| crate::util::num(&it["size"]))
                .sum();
            m.insert("games".into(), json!(games_bytes));
            Value::Object(m)
        })
        .collect();
    json!({ "drives": drives, "games": items, "deleting": st(app).deleting.load(Ordering::SeqCst) })
}

/// Folder sizes not measured yet in this run: one after another, telling the window as they come in.
fn measure(app: &AppHandle, roots: Vec<String>) {
    let s = st(app);
    let todo: Vec<String> = {
        let measured = s.measured.lock().unwrap();
        roots.into_iter().filter(|r| !measured.contains(&lower(r))).collect()
    };
    if todo.is_empty() || s.measuring.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let s = st(&app);
        let mut last = 0;
        for root in todo {
            let key = lower(&root);
            if !s.measured.lock().unwrap().insert(key.clone()) {
                continue;
            }
            let size = folder_size(&root);
            s.sizes.lock().unwrap().insert(key, json!(size));
            if now_ms() - last > 700 {
                last = now_ms();
                send(&app, "storage:changed", Value::Null);
            }
        }
        let text = Value::Object(s.sizes.lock().unwrap().clone()).to_string();
        let _ = fs::write(&s.cache_file, text);
        send(&app, "storage:changed", Value::Null);
        s.measuring.store(false, Ordering::SeqCst);
    });
}

/// Close the Epic Games Launcher (it keeps its install list in memory and
/// would write a removed game back, as Steam would) and say whether it is
/// really closed. Asked politely first, forced only after a few seconds, as
/// "Close stores" does; it is not started again. Blocking.
fn close_epic() -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let run = |cmd: &str, args: &[&str]| -> Option<String> {
        std::process::Command::new(cmd).args(args).creation_flags(CREATE_NO_WINDOW).output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
    };
    let Some(listed) = run("tasklist", &["/NH"]) else { return false }; // can't tell: don't delete under a maybe-open Epic
    if !epic_running_from_tasklist(&listed) {
        return true;
    }
    let _ = run("taskkill", &["/IM", "EpicGamesLauncher.exe"]);
    std::thread::sleep(std::time::Duration::from_millis(3000));
    if run("tasklist", &["/NH"]).is_some_and(|t| !epic_running_from_tasklist(&t)) {
        return true;
    }
    let _ = run("taskkill", &["/F", "/IM", "EpicGamesLauncher.exe"]);
    let _ = run("taskkill", &["/F", "/IM", "EpicWebHelper.exe"]);
    std::thread::sleep(std::time::Duration::from_millis(500));
    run("tasklist", &["/NH"]).is_some_and(|t| !epic_running_from_tasklist(&t))
}

/// Uninstall one Epic game: Epic's records are set aside first (manifests
/// renamed, the installations.jsonl entry removed), then the install
/// folder(s) the plan names are deleted for good, and Legendary forgets the
/// install when it made it. If the folder can't go, the records are put
/// back, so Epic still sees the install it had. Saves and settings outside
/// the install folder are never touched.
async fn remove_epic(app: &AppHandle, g: &Value, games: &[Value], guard: &[String]) -> Result<(), String> {
    *st(app).epic_cache.lock().unwrap() = None; // Epic just closed: read its records as they now stand
    let ctx = epic_context(app);
    let others = distinct_other_paths(g, games);
    let plan = plan_epic_uninstall(g, &ctx, guard, &others).map_err(|why| epic_refusal(why).to_string())?;
    // A junction or link where the folder should be: deleting through it
    // could take the real folder elsewhere with it.
    for root in std::iter::once(&plan.root).chain(plan.extra_roots.iter()) {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        match fs::symlink_metadata(root) {
            Ok(m) if m.is_dir() && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 => {}
            _ => return Err(epic_refusal("epic-path").to_string()),
        }
    }
    let rec = ctx.records.clone();
    let roots: Vec<String> = std::iter::once(plan.root.clone()).chain(plan.extra_roots.iter().cloned()).collect();
    let manifest_files = plan.manifest_files.clone();
    let v2_ids = plan.v2_ids.clone();
    let app2 = app.clone();
    let done = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut renamed: Vec<(String, String)> = Vec::new();
        let mut v2_original: Option<String> = None;
        let restore = |renamed: &[(String, String)], v2_original: &Option<String>| {
            for (from, to) in renamed.iter().rev() {
                let _ = fs::rename(to, from);
            }
            if let Some(text) = v2_original {
                let _ = fs::write(&rec.v2_file, text);
            }
        };
        let set_aside = (|| -> Result<(), ()> {
            for file in &manifest_files {
                let mut bak = format!("{file}.ps5launcher-uninstall-bak");
                if Path::new(&bak).exists() {
                    bak = format!("{bak}-{}", now_ms());
                }
                fs::rename(file, &bak).map_err(|_| ())?;
                renamed.push((file.clone(), bak));
            }
            if !v2_ids.is_empty() {
                let original = fs::read_to_string(&rec.v2_file).map_err(|_| ())?;
                let (text, removed) = filter_installations(&original, &v2_ids);
                if removed > 0 {
                    let tmp = format!("{}.ps5launcher-tmp", rec.v2_file);
                    fs::write(&tmp, text).map_err(|_| ())?;
                    fs::rename(&tmp, &rec.v2_file).map_err(|_| ())?;
                    v2_original = Some(original);
                }
            }
            Ok(())
        })();
        if set_aside.is_err() {
            restore(&renamed, &v2_original);
            return Err("Epic’s install record couldn’t be removed, so nothing was deleted.".into());
        }
        for root in &roots {
            for _ in 0..4 {
                if fs::remove_dir_all(root).is_ok() || !Path::new(root).exists() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            if Path::new(root).exists() {
                restore(&renamed, &v2_original);
                return Err("Some files are in use.".into());
            }
            st(&app2).sizes.lock().unwrap().remove(&lower(root));
        }
        // Gone: the set-aside records and the new launcher's imported copy go too.
        for (_, bak) in &renamed {
            let _ = fs::remove_file(bak);
        }
        for id in &v2_ids {
            let _ = fs::remove_file(crate::util::join(&[&rec.v2_base, "import-scan", "v1-items", &format!("{id}.item")]));
        }
        Ok(())
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()));
    *st(app).epic_cache.lock().unwrap() = None;
    done?;
    if plan.legendary {
        crate::legendary::forget_install(app, &plan.app).await;
    }
    Ok(())
}

/// Delete games: Steam ones through one quiet Steam restart, Epic ones by
/// removing Epic's install record and the game's folder (remove_epic), PC
/// ones by deleting their folder (for good) and putting their shortcut in
/// the Recycle Bin so the library forgets them. Entries for the same
/// install are one operation: selecting Limbo PC, Limbo Epic, or both
/// uninstalls it once and both entries go. Returns what went and what
/// didn't.
pub async fn remove(app: &AppHandle, ids: Vec<Value>) -> Result<Value, String> {
    let s = st(app);
    if s.deleting.load(Ordering::SeqCst) {
        return Err("Games are being deleted already.".into());
    }
    let games = library::games(app);
    let guard = protected_paths(app);
    let running: HashSet<String> = launcher(app).monitor.list().as_array().into_iter().flatten().filter_map(|r| r["id"].as_str().map(str::to_string)).collect();
    let downloads = steamdownloads::public_state(app);
    let busy: HashSet<String> = downloads["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|i| ["starting", "queued", "downloading", "installing", "paused"].contains(&i["status"].as_str().unwrap_or("")))
        .filter_map(|i| i["gameId"].as_str().map(str::to_string))
        .collect();
    let epic_ctx = epic_context(app);
    struct Op {
        kind: &'static str,
        game: Value,
        root: String,
        aliases: Vec<String>,
        selected: Vec<Value>,
    }
    let (mut deleted, mut failed): (Vec<Value>, Vec<Value>) = (Vec::new(), Vec::new());
    let mut ops: Vec<Op> = Vec::new();
    let mut op_by_key: HashMap<String, usize> = HashMap::new();
    for id in ids {
        let g = library::find(app, &crate::util::js_str(&id));
        let at = g.as_ref().and_then(|g| locate(g, &games, &guard, &epic_ctx));
        let (Some(g), Some(at)) = (g, at) else {
            failed.push(json!({ "id": id, "error": "It can’t be deleted here." }));
            continue;
        };
        if !at.deletable {
            let error = if at.delete_kind == "epic" { epic_refusal(at.reason.unwrap_or("")) } else { "It can’t be deleted here." };
            failed.push(json!({ "id": id, "error": error }));
            continue;
        }
        let mut aliases = vec![g["id"].as_str().unwrap_or("").to_string()];
        for dup in &at.duplicate_ids {
            if !aliases.contains(dup) {
                aliases.push(dup.clone());
            }
        }
        if aliases.iter().any(|a| running.contains(a)) {
            failed.push(json!({ "id": id, "error": "Close the game first." }));
            continue;
        }
        // The store entry behind a duplicate local entry does the uninstall.
        let store = if at.delete_kind == "epic" || at.delete_kind == "steam" {
            games.iter().find(|o| aliases.iter().any(|a| Some(a.as_str()) == o["id"].as_str()) && o["source"] == at.delete_kind).cloned().unwrap_or_else(|| g.clone())
        } else {
            g.clone()
        };
        if at.delete_kind == "epic" && busy.contains(store["id"].as_str().unwrap_or("")) {
            failed.push(json!({ "id": id, "error": "Stop its download in Epic first." }));
            continue;
        }
        let root = at.root.clone().unwrap_or_default();
        let key = format!("{}:{}", at.delete_kind, if at.delete_kind == "steam" { crate::util::js_str(&store["steamAppId"]) } else { lower(&root) });
        let idx = *op_by_key.entry(key).or_insert_with(|| {
            ops.push(Op { kind: at.delete_kind, game: store, root, aliases: Vec::new(), selected: Vec::new() });
            ops.len() - 1
        });
        for a in aliases {
            if !ops[idx].aliases.contains(&a) {
                ops[idx].aliases.push(a);
            }
        }
        ops[idx].selected.push(id);
    }
    let fail_op = |op: &Op, error: &str, failed: &mut Vec<Value>| {
        for id in &op.selected {
            failed.push(json!({ "id": id, "error": error }));
        }
    };
    s.deleting.store(true, Ordering::SeqCst);
    send(app, "storage:changed", Value::Null);
    let steam: Vec<&Op> = ops.iter().filter(|o| o.kind == "steam").collect();
    if !steam.is_empty() {
        let appids: Vec<String> = steam.iter().map(|o| crate::util::js_str(&o.game["steamAppId"])).collect();
        match steamdownloads::uninstall(app, appids).await {
            Ok(gone) => {
                for op in &steam {
                    if gone.contains(&crate::util::js_str(&op.game["steamAppId"])) {
                        deleted.extend(op.aliases.iter().map(|a| json!(a)));
                    } else {
                        fail_op(op, "Steam kept it.", &mut failed);
                    }
                }
            }
            Err(e) => {
                for op in &steam {
                    fail_op(op, &e, &mut failed);
                }
            }
        }
    }
    let epic: Vec<&Op> = ops.iter().filter(|o| o.kind == "epic").collect();
    if !epic.is_empty() {
        let closed = tauri::async_runtime::spawn_blocking(close_epic).await.unwrap_or(false);
        if !closed {
            for op in &epic {
                fail_op(op, "Close the Epic Games Launcher first, then try again.", &mut failed);
            }
        } else {
            for op in &epic {
                match remove_epic(app, &op.game, &games, &guard).await {
                    Ok(()) => deleted.extend(op.aliases.iter().map(|a| json!(a))),
                    Err(e) => fail_op(op, &e, &mut failed),
                }
            }
        }
    }
    for op in ops.iter().filter(|o| o.kind != "steam" && o.kind != "epic") {
        let root = op.root.clone();
        let r = tauri::async_runtime::spawn_blocking(move || {
            // A junction or link where the folder should be: deleting
            // through it could take the real folder elsewhere with it.
            use std::os::windows::fs::MetadataExt;
            const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
            match fs::symlink_metadata(&root) {
                Ok(m) if m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 => {}
                _ => return Err("Its folder isn’t clear: delete it yourself".to_string()),
            }
            for _ in 0..4 {
                let gone = if Path::new(&root).is_dir() { fs::remove_dir_all(&root) } else { fs::remove_file(&root) };
                if gone.is_ok() || !Path::new(&root).exists() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            if Path::new(&root).exists() {
                Err("Some files are in use.".to_string())
            } else {
                Ok(())
            }
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        match r {
            Ok(()) => {
                for alias in &op.aliases {
                    if let Some(g) = games.iter().find(|o| o["id"].as_str() == Some(alias.as_str())) {
                        let p = g["path"].as_str().unwrap_or("");
                        if SHORTCUT.is_match(p) && Path::new(p).exists() {
                            crate::winapi::trash(p);
                        }
                        if g["source"] == "manual" {
                            library::forget(app, alias);
                        }
                        // Installed through Legendary: it forgets the install too.
                        if g["launch"]["type"] == "legendary" {
                            crate::legendary::forget_install(app, g["launch"]["app"].as_str().unwrap_or("")).await;
                        }
                    }
                }
                s.sizes.lock().unwrap().remove(&lower(&op.root));
                deleted.extend(op.aliases.iter().map(|a| json!(a)));
            }
            Err(e) => fail_op(op, &e, &mut failed),
        }
    }
    s.deleting.store(false, Ordering::SeqCst);
    if !deleted.is_empty() {
        library::scan(app, true).await;
    }
    send(app, "storage:changed", Value::Null);
    let mut seen = HashSet::new();
    deleted.retain(|id| seen.insert(crate::util::js_str(id)));
    Ok(json!({ "deleted": deleted, "failed": failed }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(manifests: Vec<EpicManifest>, v2: Vec<EpicV2>) -> EpicContext {
        EpicContext {
            records: EpicRecords { manifests, v2, v2_base: String::new(), v2_file: String::new() },
            inside_guard: vec!["C:\\Windows".into(), "C:\\ProgramData".into(), "C:\\Users\\Edley\\Documents".into(), "C:\\Users\\Edley\\AppData".into()],
            legendary: HashMap::new(),
        }
    }

    fn game(dir: &str) -> Value {
        json!({ "id": "epic-GameApp", "name": "Jogo", "source": "epic", "installDir": dir, "launch": { "type": "uri", "target": "com.epicgames.launcher://apps/ns%3Aitem1%3AGameApp?action=launch" } })
    }

    fn manifest(loc: &str) -> EpicManifest {
        EpicManifest {
            file: "C:\\ProgramData\\Epic\\Manifests\\a.item".into(),
            app: "GameApp".into(),
            main: String::new(),
            loc: loc.into(),
            display: "Jogo".into(),
            categories: vec!["games".into()],
        }
    }

    #[test]
    fn epic_plan_needs_a_matching_record_and_a_safe_folder() {
        let guard = vec!["C:\\Windows".into(), "C:\\Program Files".into(), "C:\\Users\\Edley".into()];
        // Matching classic manifest: deletable, manifest goes with the folder.
        let plan = plan_epic_uninstall(&game("D:\\Epic Games\\Jogo"), &ctx(vec![manifest("D:\\Epic Games\\Jogo")], vec![]), &guard, &[]).unwrap();
        assert_eq!(plan.root, "D:\\Epic Games\\Jogo");
        assert_eq!(plan.manifest_files.len(), 1);
        // No record at all, but the folder is clearly the game's own (named
        // like it, in an Epic Games folder): only the folder goes, as an
        // orphan the confirmation warns about.
        let orphan = plan_epic_uninstall(&game("D:\\Epic Games\\Jogo"), &ctx(vec![], vec![]), &guard, &[]).unwrap();
        assert!(orphan.orphan);
        assert!(orphan.manifest_files.is_empty() && orphan.v2_ids.is_empty());
        // No record and a folder that could be anything: refused.
        let mut stray = game("D:\\Pasta\\Coisa");
        stray["name"] = json!("Outro Jogo");
        assert_eq!(plan_epic_uninstall(&stray, &ctx(vec![], vec![]), &guard, &[]).err(), Some("epic-no-manifest"));
        // Record naming another folder: refused.
        assert_eq!(
            plan_epic_uninstall(&game("D:\\Epic Games\\Jogo"), &ctx(vec![manifest("E:\\Outro\\Jogo")], vec![]), &guard, &[]).err(),
            Some("epic-mismatch")
        );
        // The library folder itself, a drive root, and where saves live: refused.
        for dir in ["D:\\Epic Games", "D:\\", "C:\\Users\\Edley\\Documents\\Jogo", "C:\\Program Files"] {
            assert_eq!(plan_epic_uninstall(&game(dir), &ctx(vec![manifest(dir)], vec![]), &guard, &[]).err(), Some("epic-path"), "{dir}");
        }
        // Another game inside the folder: shared, refused.
        let others = vec!["D:\\Epic Games\\Jogo\\Outro\\jogo.exe".to_string()];
        assert_eq!(
            plan_epic_uninstall(&game("D:\\Epic Games\\Jogo"), &ctx(vec![manifest("D:\\Epic Games\\Jogo")], vec![]), &guard, &others).err(),
            Some("shared")
        );
        // The new launcher's entry alone is proof too, and its line is filtered out.
        let v2 = vec![EpicV2 { id: "inst1".into(), artifact: "GameApp".into(), item: String::new(), dir: "D:\\Epic Games\\Jogo".into(), complete: true, parent: String::new() }];
        let plan = plan_epic_uninstall(&game("D:\\Epic Games\\Jogo"), &ctx(vec![], v2), &guard, &[]).unwrap();
        assert_eq!(plan.v2_ids, vec!["inst1".to_string()]);
        let (text, removed) = filter_installations("{\"header\":1}\n{\"installationId\":\"inst1\"}\n{\"installationId\":\"keep\"}\n", &plan.v2_ids);
        assert_eq!(removed, 1);
        assert!(text.contains("keep") && !text.contains("inst1"));
        assert!(epic_running_from_tasklist("EpicGamesLauncher.exe 123 Console\n"));
        assert!(!epic_running_from_tasklist("notepicgameslauncher.exe 123 Console\n"));
    }
    #[test]
    fn v53_duplicates_and_local_folders() {
        let guard = vec!["C:\\Windows".into(), "C:\\Program Files".into(), "C:\\Users\\Edley".into(), "D:\\Jogos".into()];
        // The two Limbos: one install, two entries, neither blocks the other.
        let limbo_pc = json!({ "id": "dir-limbo", "name": "Limbo", "source": "folder", "installDir": "D:\\Epic Games\\Limbo", "exe": "D:\\Epic Games\\Limbo\\Limbo.exe" });
        let limbo_epic = json!({ "id": "epic-Limbo", "name": "Limbo", "source": "epic", "installDir": "D:\\Epic Games\\Limbo", "exe": "D:\\Epic Games\\Limbo\\Limbo.exe", "launch": { "type": "uri" } });
        let games = vec![limbo_pc.clone(), limbo_epic.clone()];
        assert!(same_install(&limbo_pc, &limbo_epic));
        assert!(distinct_other_paths(&limbo_epic, &games).is_empty());
        let mut limbo_ctx = ctx(vec![], vec![]);
        limbo_ctx.records.manifests.push(EpicManifest {
            file: "a.item".into(),
            app: "Limbo".into(),
            main: String::new(),
            loc: "D:\\Epic Games\\Limbo".into(),
            display: "Limbo".into(),
            categories: vec!["games".into()],
        });
        assert!(plan_epic_uninstall(&limbo_epic, &limbo_ctx, &guard, &distinct_other_paths(&limbo_epic, &games)).is_ok());
        // A local/pirated game whose folder name is an abbreviation still
        // deletes its own folder inside the games folder.
        let gow = json!({ "id": "manual-gow", "name": "God of War Ragnarok", "source": "manual", "exe": "D:\\Jogos\\GoWR\\GoWR.exe", "launch": { "type": "exe", "target": "D:\\Jogos\\GoWR\\GoWR.exe" } });
        let plan = plan_pc_uninstall(&gow, std::slice::from_ref(&gow), &guard, &[]);
        assert!(plan.ok, "{:?}", plan.reason);
        assert_eq!(plan.root.as_deref(), Some("D:\\Jogos\\GoWR"));
        // A broader named folder holding a different game is skipped for
        // the narrower own folder.
        let nested = json!({ "id": "manual-gow2", "name": "God of War Ragnarok", "source": "manual", "exe": "D:\\God of War\\God of War Ragnarok\\GoWR.exe", "launch": { "type": "exe", "target": "D:\\God of War\\God of War Ragnarok\\GoWR.exe" } });
        let other = json!({ "id": "manual-gow2018", "name": "God of War", "source": "manual", "installDir": "D:\\God of War\\God of War 2018", "exe": "D:\\God of War\\God of War 2018\\GoW.exe" });
        let plan = plan_pc_uninstall(&nested, &[nested.clone(), other], &guard, &[]);
        assert!(plan.ok, "{:?}", plan.reason);
        assert_eq!(plan.root.as_deref(), Some("D:\\God of War\\God of War Ragnarok"));
        // An emulator shared by ROMs is never one game's folder.
        let rom = json!({ "id": "manual-rom", "name": "Jogo PS2", "source": "manual", "exe": "D:\\Emuladores\\PCSX2\\pcsx2.exe", "launch": { "type": "exe", "target": "D:\\Emuladores\\PCSX2\\pcsx2.exe", "args": "\"D:\\ROMs\\jogo.iso\"" } });
        let rom2 = json!({ "id": "manual-rom2", "name": "Outro PS2", "source": "manual", "exe": "D:\\Emuladores\\PCSX2\\pcsx2.exe", "launch": { "type": "exe", "target": "D:\\Emuladores\\PCSX2\\pcsx2.exe", "args": "\"D:\\ROMs\\outro.iso\"" } });
        assert_eq!(plan_pc_uninstall(&rom, &[rom.clone(), rom2], &guard, &[]).reason, Some("shared"));
    }
}
