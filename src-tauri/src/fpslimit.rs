//! Per-game FPS limit through RivaTuner Statistics Server (RTSS), the
//! limiter that already ships with MSI Afterburner — which is already
//! running on this PC for the CPU temperature (see pcinfo.rs). Nothing
//! is bundled, downloaded or started here: if RTSS is not installed or
//! not running, the feature simply reports that and changes nothing.
//!
//! How it works: RTSS keeps one profile per executable
//! (Profiles\<exe>.cfg) and its hooks library exports the profile API
//! (LoadProfile / GetProfileProperty / SetProfileProperty / SaveProfile
//! / UpdateProfiles). Setting "FramerateLimit" on the running game's
//! own profile, saving it and calling UpdateProfiles makes the hooked
//! game re-read its profile at once — the limit changes without leaving
//! the game, and RTSS's own pacing does the holding (no watcher thread
//! here, no polling while playing). The current FPS beside the limit
//! is read, only while the quick-menu panel is open, from RTSS's shared
//! memory ("RTSSSharedMemoryV2", one entry per hooked process).
//!
//! Honest limits, all surfaced to the renderer instead of hidden:
//! - SaveProfile writes under Program Files; without administrator
//!   rights that save can fail silently, so every change is read back
//!   from the saved profile file and reported as not applied when it
//!   did not stick.
//! - A game RTSS has not hooked (anti-cheat titles, some store
//!   launchers) cannot be limited this way; the panel says so.
//! - Only the game's own profile is ever loaded/saved, never the
//!   global one (it is read, for the inherited OSD state), and only
//!   the framerate properties and EnableOSD are touched.
//!
//! The MSI information on the game screen (V65, his request while
//! playing PUBG) is the same road: RTSS renders MSI Afterburner's
//! monitoring overlay, and the per-game profile property EnableOSD
//! turns that overlay on or off for this game alone, live, through
//! UpdateProfiles. The choice is remembered per game; nothing new
//! runs while playing — Afterburner/RTSS were already there. When
//! Afterburner is closed the overlay has no temperatures to show,
//! and the panel says so instead of pretending.

use serde_json::{json, Value};
use std::ffi::CString;
use std::path::{Path, PathBuf};
use std::collections::HashSet;
use std::sync::Mutex;
use tauri::AppHandle;
use winreg::{
    enums::{HKEY_LOCAL_MACHINE, KEY_READ},
    RegKey,
};

/// The limit the renderer may ask for: 0 = off, else 10..=240 fps.
pub fn sanitize_limit(v: &Value) -> u32 {
    let n = crate::util::num(v);
    if !n.is_finite() || n <= 0.0 {
        return 0;
    }
    (n.round() as i64).clamp(10, 240) as u32
}

/// Where RTSS is installed, from the registry keys its installer
/// writes, with the default folder as a last resort. None when the
/// hooks library is not actually there.
fn install_dir() -> Option<PathBuf> {
    let mut candidates: Vec<String> = Vec::new();
    for key in [r"SOFTWARE\WOW6432Node\Unwinder\RTSS", r"SOFTWARE\Unwinder\RTSS"] {
        if let Ok(k) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(key, KEY_READ) {
            for value in ["InstallDir", "InstallPath"] {
                if let Ok(v) = k.get_value::<String, _>(value) {
                    let v = v.trim().trim_end_matches(['\\', '/']).to_string();
                    if !v.is_empty() {
                        candidates.push(v);
                    }
                }
            }
        }
    }
    if let Ok(pf) = std::env::var("ProgramFiles(x86)") {
        candidates.push(format!(r"{pf}\RivaTuner Statistics Server"));
    }
    candidates.push(r"C:\Program Files (x86)\RivaTuner Statistics Server".to_string());
    candidates
        .into_iter()
        .map(PathBuf::from)
        .find(|d| d.join("RTSSHooks64.dll").is_file() && d.join("RTSS.exe").is_file())
}

/// Is RTSS itself running right now? (Its shared memory only exists
/// while it is; the process list is the plain check.)
fn rtss_running() -> bool {
    crate::winapi::processes()
        .iter()
        .any(|(_, _, name)| name.eq_ignore_ascii_case("RTSS.exe"))
}

/// Is MSI Afterburner itself running? It feeds the temperatures and
/// usage into the RTSS overlay; RTSS alone can only show its own FPS.
fn afterburner_running() -> bool {
    crate::winapi::processes()
        .iter()
        .any(|(_, _, name)| name.eq_ignore_ascii_case("MSIAfterburner.exe"))
}

/// The profile name RTSS uses for an executable: its file name
/// ("FC26.exe"), never a path and never empty (empty is RTSS's global
/// profile, which this code must never touch).
fn profile_name(exe_path: &str) -> Option<String> {
    let base = exe_path.rsplit(['\\', '/']).next().unwrap_or("").trim();
    if base.len() < 5 || !base.to_lowercase().ends_with(".exe") {
        return None;
    }
    // A profile name is a file name inside RTSS's Profiles folder:
    // refuse anything that could step out of it.
    if base.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|']) {
        return None;
    }
    Some(base.to_string())
}

/// Read "[Framerate] Limit" back from a saved profile file — the
/// proof a SaveProfile actually stuck. None: no file / no line.
fn saved_limit(dir: &Path, profile: &str) -> Option<u32> {
    let text = std::fs::read_to_string(dir.join("Profiles").join(format!("{profile}.cfg"))).ok()?;
    parse_saved_limit(&text)
}

fn parse_saved_limit(text: &str) -> Option<u32> {
    let mut in_framerate = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with('[') {
            in_framerate = line.eq_ignore_ascii_case("[Framerate]");
            continue;
        }
        if in_framerate {
            if let Some((k, v)) = line.split_once('=') {
                if k.trim().eq_ignore_ascii_case("Limit") {
                    return v.trim().parse::<u32>().ok();
                }
            }
        }
    }
    None
}

/// Read "[OSD] EnableOSD" back from a saved profile file. The global
/// profile's file is read the same way for the inherited state when a
/// game has no value of its own — read only, never written.
fn saved_osd(dir: &Path, profile: &str) -> Option<bool> {
    let text = std::fs::read_to_string(dir.join("Profiles").join(format!("{profile}.cfg"))).ok()?;
    parse_saved_osd(&text)
}

fn parse_saved_osd(text: &str) -> Option<bool> {
    let mut in_osd = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with('[') {
            in_osd = line.eq_ignore_ascii_case("[OSD]");
            continue;
        }
        if in_osd {
            if let Some((k, v)) = line.split_once('=') {
                if k.trim().eq_ignore_ascii_case("EnableOSD") {
                    return match v.trim() {
                        "1" => Some(true),
                        "0" => Some(false),
                        _ => None,
                    };
                }
            }
        }
    }
    None
}

type ProfileFn = unsafe extern "system" fn(*const u8);
type PropertyFn = unsafe extern "system" fn(*const u8, *mut u8, u32) -> i32;
type UpdateFn = unsafe extern "system" fn();

#[allow(dead_code)] // get kept for symmetry with the RTSS API
struct Hooks {
    load: ProfileFn,
    save: ProfileFn,
    get: PropertyFn,
    set: PropertyFn,
    update: UpdateFn,
}

// The hooks library stays loaded for the process lifetime once first
// used (unloading a hooking DLL under running games is asking for
// trouble); it is only ever loaded when the user changes a limit.
static HOOKS: Mutex<Option<Hooks>> = Mutex::new(None);

fn hooks(dir: &Path) -> Option<Hooks> {
    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryW(name: *const u16) -> isize;
        fn GetProcAddress(module: isize, name: *const u8) -> usize;
    }
    let dll = dir.join("RTSSHooks64.dll");
    let wide: Vec<u16> = dll
        .to_string_lossy()
        .encode_utf16()
        .chain([0])
        .collect();
    unsafe {
        let module = LoadLibraryW(wide.as_ptr());
        if module == 0 {
            return None;
        }
        let sym = |name: &str| -> usize {
            let c = CString::new(name).unwrap();
            GetProcAddress(module, c.as_ptr().cast())
        };
        let (load, save, get, set, update) = (
            sym("LoadProfile"),
            sym("SaveProfile"),
            sym("GetProfileProperty"),
            sym("SetProfileProperty"),
            sym("UpdateProfiles"),
        );
        if load == 0 || save == 0 || get == 0 || set == 0 || update == 0 {
            return None;
        }
        Some(Hooks {
            load: std::mem::transmute::<usize, ProfileFn>(load),
            save: std::mem::transmute::<usize, ProfileFn>(save),
            get: std::mem::transmute::<usize, PropertyFn>(get),
            set: std::mem::transmute::<usize, PropertyFn>(set),
            update: std::mem::transmute::<usize, UpdateFn>(update),
        })
    }
}

fn with_hooks<T>(dir: &Path, f: impl FnOnce(&Hooks) -> T) -> Option<T> {
    let mut slot = HOOKS.lock().unwrap();
    if slot.is_none() {
        *slot = hooks(dir);
    }
    slot.as_ref().map(f)
}

/// Set (or clear, limit 0) the framerate limit on one executable's
/// RTSS profile and make hooked processes re-read it. Returns what
/// the saved profile holds afterwards, so a silent save failure
/// (Program Files without administrator rights) is reported, never
/// dressed up as success.
fn apply(dir: &Path, profile: &str, limit: u32) -> Option<u32> {
    let name = CString::new(profile).ok()?;
    let prop = CString::new("FramerateLimit").ok()?;
    let denom = CString::new("FramerateLimitDenominator").ok()?;
    with_hooks(dir, |h| unsafe {
        (h.load)(name.as_ptr().cast());
        let mut value: u32 = limit;
        (h.set)(prop.as_ptr().cast(), (&mut value as *mut u32).cast(), 4);
        let mut one: u32 = 1;
        (h.set)(denom.as_ptr().cast(), (&mut one as *mut u32).cast(), 4);
        (h.save)(name.as_ptr().cast());
        (h.update)();
    })?;
    saved_limit(dir, profile)
}

/// Turn the MSI/RTSS overlay on or off for one executable's profile
/// (EnableOSD) and make hooked processes re-read it at once, so the
/// information appears or disappears on the game screen without
/// leaving the game. Returns what the saved profile holds after.
fn apply_osd(dir: &Path, profile: &str, on: bool) -> Option<bool> {
    let name = CString::new(profile).ok()?;
    let prop = CString::new("EnableOSD").ok()?;
    with_hooks(dir, |h| unsafe {
        (h.load)(name.as_ptr().cast());
        let mut value: u32 = u32::from(on);
        (h.set)(prop.as_ptr().cast(), (&mut value as *mut u32).cast(), 4);
        (h.save)(name.as_ptr().cast());
        (h.update)();
    })?;
    saved_osd(dir, profile)
}

/// The game's current FPS from RTSS's shared memory, matched by
/// process id. Read-only, opened and closed per look, and only ever
/// asked for while the quick-menu panel is open — nothing polls
/// while the game runs. None when RTSS has not hooked this process
/// or has no fresh period for it: never an invented number.
fn current_fps(pid: u32) -> Option<(u32, u32)> {
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenFileMappingW(access: u32, inherit: i32, name: *const u16) -> isize;
        fn MapViewOfFile(
            mapping: isize,
            access: u32,
            offset_high: u32,
            offset_low: u32,
            bytes: usize,
        ) -> *const u8;
        fn UnmapViewOfFile(view: *const u8) -> i32;
        fn CloseHandle(handle: isize) -> i32;
        fn GetTickCount() -> u32;
    }
    const FILE_MAP_READ: u32 = 0x0004;
    let name: Vec<u16> = "RTSSSharedMemoryV2".encode_utf16().chain([0]).collect();
    unsafe {
        let mapping = OpenFileMappingW(FILE_MAP_READ, 0, name.as_ptr());
        if mapping == 0 {
            return None;
        }
        let view = MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, 0);
        if view.is_null() {
            CloseHandle(mapping);
            return None;
        }
        let u32_at = |off: usize| view.add(off).cast::<u32>().read_unaligned();
        // Header: signature 'RTSS', version, app entry size, app array
        // offset, app array size.
        let mut result = None;
        if u32_at(0) == 0x5254_5353 && u32_at(4) >= 0x0002_0000 {
            let entry_size = u32_at(8) as usize;
            let array_off = u32_at(12) as usize;
            let count = (u32_at(16) as usize).min(4096);
            let now = GetTickCount();
            if (284..=8192).contains(&entry_size) {
                for i in 0..count {
                    let at = array_off + i * entry_size;
                    if u32_at(at) != pid {
                        continue;
                    }
                    // Entry: pid, exe path (260 bytes), flags, then the
                    // last period: start ms, end ms, frames in it.
                    let t0 = u32_at(at + 268);
                    let t1 = u32_at(at + 272);
                    let frames = u32_at(at + 276);
                    let span = t1.wrapping_sub(t0);
                    // The quick menu freezes the game by default, so
                    // the last period can be a little old while the
                    // panel is open: keep it (labelled by its age in
                    // the panel) instead of pretending it is live.
                    let age = now.wrapping_sub(t1);
                    if age <= 600_000 && span >= 100 && span <= 10_000 && frames > 0 {
                        let fps = (frames as f64 * 1000.0 / span as f64).round();
                        if (1.0..=1000.0).contains(&fps) {
                            result = Some((fps as u32, age));
                        }
                    }
                    break;
                }
            }
        }
        UnmapViewOfFile(view);
        CloseHandle(mapping);
        result
    }
}

/// The running game's executable file name + pid, from the monitor's
/// own tracking (the process it follows for this game), falling back
/// to the library entry's exe. Apps-tab tools never get a limit.
fn game_exe(app: &AppHandle, id: &str) -> Option<(String, u32)> {
    let g = crate::library::find(app, id)?;
    if crate::monitor::is_app_entry(&g) {
        return None;
    }
    let running = crate::launcher(app).inner().monitor.get(id);
    let pid = running.map(|r| r.pid).unwrap_or(0);
    // The followed process's real image name wins (a store launcher
    // handing over to the game exe is the normal case); the library
    // exe is the fallback before/without a followed process.
    let mut exe = String::new();
    if pid != 0 {
        if let Some(path) = crate::winapi::processes()
            .into_iter()
            .find(|(p, _, _)| *p == pid)
            .map(|(_, _, name)| name)
        {
            exe = path;
        }
    }
    if exe.is_empty() {
        exe = g["exe"]
            .as_str()
            .filter(|e| !e.is_empty())
            .map(str::to_string)
            .or_else(|| {
                (g["launch"]["type"] == "exe")
                    .then(|| g["launch"]["target"].as_str().unwrap_or("").to_string())
                    .filter(|e| !e.is_empty())
            })
            .unwrap_or_default();
    }
    profile_name(&exe).map(|name| (name, pid))
}

/// What the quick menu shows for one game: whether RTSS can limit it
/// at all, the limit saved for it in the library, what RTSS's profile
/// really holds, and the live FPS when RTSS is measuring it.
pub fn state(app: &AppHandle, id: &str) -> Value {
    let g = crate::library::find(app, id).unwrap_or(Value::Null);
    let wanted = sanitize_limit(&g["fpsLimit"]);
    let dir = install_dir();
    let running = dir.is_some() && rtss_running();
    let (profile, pid) = game_exe(app, id).unwrap_or_default();
    let applied = match (&dir, profile.is_empty()) {
        (Some(d), false) => saved_limit(d, &profile),
        _ => None,
    };
    let measured = if running && pid != 0 {
        current_fps(pid)
    } else {
        None
    };
    // MSI information (EnableOSD): the remembered choice wins, else
    // the game's own profile, else the global profile it inherits.
    let osd_remembered = g["msiOsd"].as_bool();
    let osd_profile = match (&dir, profile.is_empty()) {
        (Some(d), false) => saved_osd(d, &profile),
        _ => None,
    };
    let osd_global = dir.as_ref().and_then(|d| saved_osd(d, "Global"));
    let osd_on = osd_remembered.or(osd_profile).or(osd_global).unwrap_or(true);
    let (fps, fps_age_ms) = match measured {
        Some((f, age)) => (Some(f), Some(age)),
        None => (None, None),
    };
    json!({
        "installed": dir.is_some(),
        "running": running,
        "profile": if profile.is_empty() { Value::Null } else { json!(profile) },
        "wanted": wanted,
        "applied": applied,
        "fps": fps,
        "fpsAgeMs": fps_age_ms,
        "hooked": fps.is_some(),
        "osdOn": osd_on,
        "osdApplied": osd_profile,
        "afterburnerRunning": afterburner_running(),
    })
}

/// Change one game's limit: remember it on the library entry (so it
/// survives restarts and rescans) and apply it to RTSS's profile for
/// the game's executable right away. The reply carries the read-back
/// proof; `ok` is only true when the saved profile holds the limit.
pub fn set(app: &AppHandle, id: &str, limit: u32) -> Value {
    // Remember first: even when RTSS is closed right now, the choice
    // is the game's from now on (applied on the next change/open).
    crate::library::update(app, id, &json!({ "fpsLimit": limit }));
    let Some(dir) = install_dir() else {
        return json!({ "ok": false, "reason": "not-installed", "wanted": limit });
    };
    if !rtss_running() {
        return json!({ "ok": false, "reason": "not-running", "wanted": limit });
    }
    let Some((profile, _pid)) = game_exe(app, id) else {
        return json!({ "ok": false, "reason": "no-exe", "wanted": limit });
    };
    match apply(&dir, &profile, limit) {
        Some(held) if held == limit => {
            json!({ "ok": true, "wanted": limit, "applied": held, "profile": profile })
        }
        other => json!({
            "ok": false,
            "reason": "save-failed",
            "wanted": limit,
            "applied": other,
            "profile": profile,
        }),
    }
}

/// Turn the MSI information on or off for one game: remembered on
/// the library entry and applied to its RTSS profile right away,
/// with the read-back proof in the reply like the FPS limit.
pub fn set_osd(app: &AppHandle, id: &str, on: bool) -> Value {
    crate::library::update(app, id, &json!({ "msiOsd": on }));
    let Some(dir) = install_dir() else {
        return json!({ "ok": false, "reason": "not-installed", "osdOn": on });
    };
    if !rtss_running() {
        return json!({ "ok": false, "reason": "not-running", "osdOn": on });
    }
    let Some((profile, _pid)) = game_exe(app, id) else {
        return json!({ "ok": false, "reason": "no-exe", "osdOn": on });
    };
    match apply_osd(&dir, &profile, on) {
        Some(held) if held == on => json!({
            "ok": true, "osdOn": on, "osdApplied": held, "profile": profile,
            "afterburnerRunning": afterburner_running(),
        }),
        other => json!({
            "ok": false, "reason": "save-failed", "osdOn": on,
            "osdApplied": other, "profile": profile,
            "afterburnerRunning": afterburner_running(),
        }),
    }
}

/// A game just started (monitor hook): if its remembered limit is not
/// what RTSS's profile holds — chosen while RTSS was closed, say —
/// apply it now, once for this session. No polling: this runs on the
/// monitor's change event only, and RTSS does the holding after.
pub fn on_running(app: &AppHandle, list: &Value) {
    if crate::setting(app, "fpsLimiter") == false && crate::setting(app, "msiOsd") == false {
        return;
    }
    static DONE: Mutex<Option<HashSet<(String, u32, u32)>>> = Mutex::new(None);
    let Some(items) = list.as_array() else { return };
    for item in items {
        if item["app"] == true {
            continue;
        }
        let (Some(id), Some(pid)) = (item["id"].as_str(), item["pid"].as_u64()) else {
            continue;
        };
        let Some(g) = crate::library::find(app, id) else { continue };
        let wanted = sanitize_limit(&g["fpsLimit"]);
        let key = (id.to_string(), pid as u32, wanted);
        {
            let mut done = DONE.lock().unwrap();
            let done = done.get_or_insert_with(HashSet::new);
            if done.contains(&key) {
                continue;
            }
            done.insert(key);
        }
        let app = app.clone();
        let id = id.to_string();
        std::thread::spawn(move || {
            let Some(dir) = install_dir() else { return };
            if !rtss_running() {
                return;
            }
            let Some((profile, _)) = game_exe(&app, &id) else { return };
            if crate::setting(&app, "fpsLimiter") != false && saved_limit(&dir, &profile) != Some(wanted) {
                let _ = apply(&dir, &profile, wanted);
            }
            // A remembered MSI-information choice goes back on the
            // profile too (chosen while RTSS was closed, say). Only
            // when he actually chose: no choice, RTSS keeps its own.
            if crate::setting(&app, "msiOsd") != false {
                if let Some(on) = crate::library::find(&app, &id).and_then(|g| g["msiOsd"].as_bool()) {
                    if saved_osd(&dir, &profile) != Some(on) {
                        let _ = apply_osd(&dir, &profile, on);
                    }
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_are_sanitized() {
        assert_eq!(sanitize_limit(&json!(0)), 0);
        assert_eq!(sanitize_limit(&json!(null)), 0);
        assert_eq!(sanitize_limit(&json!(60)), 60);
        assert_eq!(sanitize_limit(&json!(45)), 45);
        assert_eq!(sanitize_limit(&json!(5)), 10);
        assert_eq!(sanitize_limit(&json!(999)), 240);
    }

    #[test]
    fn profile_names_are_plain_exe_names() {
        assert_eq!(profile_name(r"C:\Games\FC 26\FC26.exe").as_deref(), Some("FC26.exe"));
        assert_eq!(profile_name("game.exe").as_deref(), Some("game.exe"));
        assert_eq!(profile_name(""), None);
        assert_eq!(profile_name(r"C:\Games\run.bat"), None);
        assert_eq!(profile_name(r"..\evil.exe").as_deref(), Some("evil.exe"));
    }

    #[test]
    fn saved_limit_reads_the_framerate_section() {
        let cfg = "[Hooking]\nEnableHooking=1\n[Framerate]\nLimit=60\nLimitDenominator=1\n";
        assert_eq!(parse_saved_limit(cfg), Some(60));
        assert_eq!(parse_saved_limit("[Framerate]\nLimit = 0\n"), Some(0));
        assert_eq!(parse_saved_limit("[OSD]\nLimit=30\n"), None);
        assert_eq!(parse_saved_limit(""), None);
    }

    #[test]
    fn saved_osd_reads_the_osd_section() {
        assert_eq!(parse_saved_osd("[OSD]\nEnableOSD=1\n"), Some(true));
        assert_eq!(parse_saved_osd("[OSD]\nEnableOSD = 0\n"), Some(false));
        assert_eq!(parse_saved_osd("[Framerate]\nEnableOSD=1\n"), None);
        assert_eq!(parse_saved_osd(""), None);
    }
}
