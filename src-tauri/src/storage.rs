//! Settings › Storage › Games and Apps (port of main/storage.js), like the
//! PS5's storage screens: the PC's drives, the games installed on each with
//! their size, and deleting them. Steam games are uninstalled the way Steam
//! does it (steamdownloads.rs); Epic games are uninstalled here too, without
//! opening the Epic Games Launcher (the plan half mirrors
//! main/epicuninstall.js); a PC game's folder is only deleted when it is
//! clearly that game's own.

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
}

#[derive(Clone)]
struct EpicV2 {
    id: String,
    artifact: String,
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

/// The uninstall plan for one Epic game, or the reason it is refused. Proof
/// is required: an Epic record (classic manifest, new launcher entry, or
/// Legendary's installed.json) naming this app and this exact folder.
/// Without one — or with one naming a different folder — nothing is deleted.
/// DLC records go too; a DLC folder outside the game's own is only deleted
/// when it passes the same checks. Saves outside the install folder
/// (Documents, AppData, Epic cloud) are never touched.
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
    let mut manifest_files = Vec::new();
    let mut proof = false;
    for m in &ctx.records.manifests {
        let is_main = m.app == app && (m.main.is_empty() || m.main == app);
        let is_dlc = m.app != app && m.main == app;
        if !is_main && !is_dlc {
            continue;
        }
        if is_main && !same_path(&m.loc, &root) {
            return Err("epic-mismatch");
        }
        manifest_files.push(m.file.clone());
        proof = proof || is_main;
    }
    let mut v2_ids = Vec::new();
    let mut main_ids: HashSet<String> = HashSet::new();
    for e in &ctx.records.v2 {
        if e.artifact != app || !e.parent.is_empty() {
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
    let legendary = g["launch"]["type"] == "legendary" && g["launch"]["app"].as_str() == Some(app);
    if legendary {
        if let Some(p) = ctx.legendary.get(app) {
            if !same_path(p, &root) {
                return Err("epic-mismatch");
            }
            proof = true;
        }
    }
    if !proof {
        return Err("epic-no-manifest");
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
    Ok(EpicPlan { app: app.to_string(), root, extra_roots, manifest_files, v2_ids, legendary })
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

/// Epic's own install records: the classic .item manifests and the new
/// launcher's installations.jsonl (latest entry per installation, as
/// scanner.rs reads it). Cached by the files' stamps; Storage asks often
/// (every size that comes in), Epic's records change rarely. Blocking.
fn epic_records(app: &AppHandle) -> EpicRecords {
    let manifests_dir = scanner::epic_manifests_dir();
    let v2_base = crate::util::join(&[&std::env::var("LOCALAPPDATA").unwrap_or_default(), "com.epicgames.eglv2"]);
    let v2_file = crate::util::join(&[&v2_base, "installations.jsonl"]);
    let stamp_of = |f: &str| match fs::metadata(f) {
        Ok(m) => format!("{:?}:{}", m.modified().ok(), m.len()),
        Err(_) => "-".to_string(),
    };
    let mut names: Vec<String> = fs::read_dir(&manifests_dir)
        .map(|rd| rd.flatten().filter_map(|f| f.file_name().into_string().ok()).filter(|f| f.to_lowercase().ends_with(".item")).collect())
        .unwrap_or_default();
    names.sort();
    let stamp = format!("{manifests_dir}|{}|{}|{}", names.join(","), stamp_of(&manifests_dir), stamp_of(&v2_file));
    if let Some((s, rec)) = st(app).epic_cache.lock().unwrap().as_ref() {
        if *s == stamp {
            return rec.clone();
        }
    }
    let mut manifests = Vec::new();
    for f in &names {
        let file = crate::util::join(&[&manifests_dir, f]);
        let Ok(text) = fs::read_to_string(&file) else { continue };
        let Ok(j) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else { continue };
        let s = |k: &str| j[k].as_str().unwrap_or("").to_string();
        manifests.push(EpicManifest { file, app: s("AppName"), main: s("MainGameAppName"), loc: s("InstallLocation") });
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
    if Path::new(t).is_absolute() {
        t.to_string()
    } else {
        String::new()
    }
}

struct At {
    root: Option<String>,
    drive: Option<String>,
    deletable: bool,
    reason: Option<&'static str>,
    launcher: Option<&'static str>,
}

/// Where a game lives and whether the launcher may delete it. PC games added
/// as shortcuts point at their program; their folder is the outermost folder
/// above it named like the game. It is not deletable when that can't be told,
/// when the program is shared (one emulator for several games), or when the
/// folder holds other games or a system or library folder.
fn locate(g: &Value, games: &[Value], guard: &[String], epic: &EpicContext) -> Option<At> {
    let ok = |root: String| Some(At { root: Some(root), drive: None, deletable: true, reason: None, launcher: None });
    if g["installed"] == false {
        return None;
    }
    let s = |k: &str| g[k].as_str().unwrap_or("").to_string();
    if g["source"] == "steam" {
        let d = s("installDir");
        if d.is_empty() || basename(&d).to_lowercase() == "common" || !Path::new(&d).exists() {
            return None;
        }
        return ok(d);
    }
    // An emulated game is its ROM file (the emulator is shared, never deleted).
    if g["source"] == "emulator" {
        let p = s("path");
        if p.is_empty() || !Path::new(&p).exists() {
            return None;
        }
        return ok(p);
    }
    // Epic: deletable only with a plan plan_epic_uninstall accepts (a
    // matching Epic install record and a folder clearly the game's own).
    if g["source"] == "epic" {
        let d = s("installDir");
        if d.is_empty() || !Path::new(&d).exists() {
            return None;
        }
        let others: Vec<String> = games
            .iter()
            .filter(|o| o["id"] != g["id"] && o["installed"] != false)
            .flat_map(|o| [o["installDir"].as_str().unwrap_or("").to_string(), exe_of(o)])
            .filter(|p| !p.is_empty())
            .collect();
        return Some(match plan_epic_uninstall(g, epic, guard, &others) {
            Ok(_) => At { root: Some(d), drive: None, deletable: true, reason: None, launcher: None },
            Err(why) => At { root: Some(d), drive: None, deletable: false, reason: Some(why), launcher: None },
        });
    }
    if let Some(name) = launcher_name(g["source"].as_str().unwrap_or("")) {
        let d = s("installDir");
        if d.is_empty() || !Path::new(&d).exists() {
            return None;
        }
        return Some(At { root: Some(d), drive: None, deletable: false, reason: Some("launcher"), launcher: Some(name) });
    }
    let exe = exe_of(g);
    let mut root: Option<String> = None;
    if g["source"] == "folder" && !s("installDir").is_empty() && !SHORTCUT.is_match(&s("path")) {
        root = Some(s("installDir"));
    } else if !exe.is_empty() {
        let mut dir = dirname(&exe);
        while dir != dirname(&dir) {
            if scanner::similarity(&basename(&dir), &s("name")) >= 0.5 {
                root = Some(dir.clone());
            }
            dir = dirname(&dir);
        }
    }
    if exe.is_empty() && root.is_none() {
        return None; // a link to a website or a store: nothing on disk
    }
    let where_ = root.clone().unwrap_or_else(|| exe.clone());
    if !Path::new(&where_).exists() {
        return None;
    }
    let same = |o: &Value| std::ptr::eq(o, g) || (o["id"] == g["id"]);
    if !exe.is_empty() && games.iter().any(|o| !same(o) && lower(&exe_of(o)) == lower(&exe)) {
        return Some(At { root: None, drive: Some(where_), deletable: false, reason: Some("shared"), launcher: None });
    }
    let Some(root) = root else { return Some(At { root: None, drive: Some(where_), deletable: false, reason: Some("unknown"), launcher: None }) };
    let others: Vec<String> = games.iter().filter(|o| !same(o) && o["installed"] != false).flat_map(|o| [o["installDir"].as_str().unwrap_or("").to_string(), exe_of(o)]).filter(|p| !p.is_empty()).collect();
    let unsafe_ = drive_root(&root).to_lowercase() == format!("{}\\", lower(&root)) || guard.iter().any(|p| contains(&root, p) || lower(p) == lower(&root)) || others.iter().any(|p| contains(&root, p));
    Some(At { root: Some(root), drive: None, deletable: !unsafe_, reason: if unsafe_ { Some("unknown") } else { None }, launcher: None })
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
            it["running"] = json!(running.contains(it["id"].as_str().unwrap_or("")));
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
            m.insert("games".into(), json!(on.iter().map(|it| crate::util::num(&it["size"])).sum::<f64>()));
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
    let others: Vec<String> = games
        .iter()
        .filter(|o| o["id"] != g["id"] && o["installed"] != false)
        .flat_map(|o| [o["installDir"].as_str().unwrap_or("").to_string(), exe_of(o)])
        .filter(|p| !p.is_empty())
        .collect();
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
/// the Recycle Bin so the library forgets them. Returns what went and what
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
    let (mut deleted, mut failed): (Vec<Value>, Vec<Value>) = (Vec::new(), Vec::new());
    let mut steam: Vec<Value> = Vec::new();
    let mut epic: Vec<Value> = Vec::new();
    let mut pc: Vec<(Value, String)> = Vec::new();
    for id in ids {
        let g = library::find(app, &crate::util::js_str(&id));
        let at = g.as_ref().and_then(|g| locate(g, &games, &guard, &epic_ctx));
        match (g, at) {
            (Some(g), Some(at)) if at.deletable => {
                if running.contains(g["id"].as_str().unwrap_or("")) {
                    failed.push(json!({ "id": id, "error": "Close the game first." }));
                } else if g["source"] == "epic" && busy.contains(g["id"].as_str().unwrap_or("")) {
                    failed.push(json!({ "id": id, "error": "Stop its download in Epic first." }));
                } else if g["source"] == "steam" {
                    steam.push(g);
                } else if g["source"] == "epic" {
                    epic.push(g);
                } else {
                    pc.push((g, at.root.unwrap_or_default()));
                }
            }
            (Some(g), Some(at)) if g["source"] == "epic" && at.reason.is_some() => {
                failed.push(json!({ "id": id, "error": epic_refusal(at.reason.unwrap_or("")) }));
            }
            _ => failed.push(json!({ "id": id, "error": "It can’t be deleted here." })),
        }
    }
    s.deleting.store(true, Ordering::SeqCst);
    send(app, "storage:changed", Value::Null);
    if !steam.is_empty() {
        let appids: Vec<String> = steam.iter().map(|g| crate::util::js_str(&g["steamAppId"])).collect();
        match steamdownloads::uninstall(app, appids).await {
            Ok(gone) => {
                for g in &steam {
                    if gone.contains(&crate::util::js_str(&g["steamAppId"])) {
                        deleted.push(g["id"].clone());
                    } else {
                        failed.push(json!({ "id": g["id"], "error": "Steam kept it." }));
                    }
                }
            }
            Err(e) => {
                for g in &steam {
                    failed.push(json!({ "id": g["id"], "error": e }));
                }
            }
        }
    }
    if !epic.is_empty() {
        let closed = tauri::async_runtime::spawn_blocking(close_epic).await.unwrap_or(false);
        if !closed {
            for g in &epic {
                failed.push(json!({ "id": g["id"], "error": "Close the Epic Games Launcher first, then try again." }));
            }
        } else {
            for g in &epic {
                match remove_epic(app, g, &games, &guard).await {
                    Ok(()) => deleted.push(g["id"].clone()),
                    Err(e) => failed.push(json!({ "id": g["id"], "error": e })),
                }
            }
        }
    }
    for (g, root) in pc {
        let r = {
            let root = root.clone();
            tauri::async_runtime::spawn_blocking(move || {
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
            .unwrap_or_else(|e| Err(e.to_string()))
        };
        match r {
            Ok(()) => {
                let p = g["path"].as_str().unwrap_or("");
                if SHORTCUT.is_match(p) && Path::new(p).exists() {
                    crate::winapi::trash(p);
                }
                if g["source"] == "manual" {
                    library::forget(app, g["id"].as_str().unwrap_or(""));
                }
                // Installed through Legendary: it forgets the install too.
                if g["launch"]["type"] == "legendary" {
                    crate::legendary::forget_install(app, g["launch"]["app"].as_str().unwrap_or("")).await;
                }
                s.sizes.lock().unwrap().remove(&lower(&root));
                deleted.push(g["id"].clone());
            }
            Err(e) => failed.push(json!({ "id": g["id"], "error": e })),
        }
    }
    s.deleting.store(false, Ordering::SeqCst);
    if !deleted.is_empty() {
        library::scan(app, true).await;
    }
    send(app, "storage:changed", Value::Null);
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
        json!({ "id": "epic-GameApp", "source": "epic", "installDir": dir, "launch": { "type": "uri" } })
    }

    fn manifest(loc: &str) -> EpicManifest {
        EpicManifest { file: "C:\\ProgramData\\Epic\\Manifests\\a.item".into(), app: "GameApp".into(), main: String::new(), loc: loc.into() }
    }

    #[test]
    fn epic_plan_needs_a_matching_record_and_a_safe_folder() {
        let guard = vec!["C:\\Windows".into(), "C:\\Program Files".into(), "C:\\Users\\Edley".into()];
        // Matching classic manifest: deletable, manifest goes with the folder.
        let plan = plan_epic_uninstall(&game("D:\\Epic Games\\Jogo"), &ctx(vec![manifest("D:\\Epic Games\\Jogo")], vec![]), &guard, &[]).unwrap();
        assert_eq!(plan.root, "D:\\Epic Games\\Jogo");
        assert_eq!(plan.manifest_files.len(), 1);
        // No record at all: refused, never forced.
        assert_eq!(plan_epic_uninstall(&game("D:\\Epic Games\\Jogo"), &ctx(vec![], vec![]), &guard, &[]).err(), Some("epic-no-manifest"));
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
        let v2 = vec![EpicV2 { id: "inst1".into(), artifact: "GameApp".into(), dir: "D:\\Epic Games\\Jogo".into(), complete: true, parent: String::new() }];
        let plan = plan_epic_uninstall(&game("D:\\Epic Games\\Jogo"), &ctx(vec![], v2), &guard, &[]).unwrap();
        assert_eq!(plan.v2_ids, vec!["inst1".to_string()]);
        let (text, removed) = filter_installations("{\"header\":1}\n{\"installationId\":\"inst1\"}\n{\"installationId\":\"keep\"}\n", &plan.v2_ids);
        assert_eq!(removed, 1);
        assert!(text.contains("keep") && !text.contains("inst1"));
        assert!(epic_running_from_tasklist("EpicGamesLauncher.exe 123 Console\n"));
        assert!(!epic_running_from_tasklist("notepicgameslauncher.exe 123 Console\n"));
    }
}
