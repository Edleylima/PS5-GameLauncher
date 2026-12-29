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
//!
//! V67 (his TV test: the option on, nothing on screen, in PUBG and
//! INSIDE, while his Ctrl+Alt+acute Afterburner hotkey worked): the
//! hotkey flips RTSS's global visibility flag
//! (RTSSHOOKSFLAG_OSD_VISIBLE, through the hooks SetFlags call), a
//! second door in series with the per-game EnableOSD. Turning the
//! information on here now forces that global flag on too — in the
//! 64-bit context directly and in the 32-bit context through a
//! one-shot 32-bit PowerShell, since the RTSS GUI and 32-bit games
//! live there and a 64-bit process cannot load RTSSHooks.dll — and
//! checks the returned flags. Turning it off closes only this
//! game's profile door, never the global one. The panel state
//! carries choice, profile, global flag and whether RTSS has
//! actually hooked the game, so it can name the closed door instead
//! of showing "on" over an empty screen. The Profiles folder can
//! also be unlocked once, from Settings, with his confirmation:
//! an elevated icacls grants his own user Modify on that one
//! folder (reversible), verified by really writing there.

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
type FlagsFn = unsafe extern "system" fn(u32, u32) -> u32;

/// RTSSHOOKSFLAG_OSD_VISIBLE: the global door his Afterburner
/// hotkey flips. The limiter bit (4) is never touched: SetFlags is
/// called with an all-ones AND mask, preserving every other bit.
const OSD_VISIBLE: u32 = 1;

#[allow(dead_code)] // get kept for symmetry with the RTSS API
struct Hooks {
    load: ProfileFn,
    save: ProfileFn,
    get: PropertyFn,
    set: PropertyFn,
    update: UpdateFn,
    set_flags: Option<FlagsFn>,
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
        let (load, save, get, set, update, set_flags) = (
            sym("LoadProfile"),
            sym("SaveProfile"),
            sym("GetProfileProperty"),
            sym("SetProfileProperty"),
            sym("UpdateProfiles"),
            sym("SetFlags"),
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
            // Optional: an old RTSS without SetFlags still limits FPS.
            set_flags: (set_flags != 0)
                .then(|| std::mem::transmute::<usize, FlagsFn>(set_flags)),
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


/// Tell the RTSS window to refresh its settings GUI after a flag
/// change (WM_RTSS_UPDATESETTINGS, from Unwinder's own interface
/// code). Best effort: an elevated RTSS may not hear a non-elevated
/// post, and the flag itself is the part that matters.
fn notify_rtss() {
    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(class: *const u16, title: *const u16) -> isize;
        fn PostMessageW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> i32;
    }
    const WM_RTSS_UPDATESETTINGS: u32 = 0x8000 + 100; // WM_APP + 100
    for title in ["RTSS", "RivaTuner Statistics Server"] {
        let wide: Vec<u16> = title.encode_utf16().chain([0]).collect();
        unsafe {
            let hwnd = FindWindowW(std::ptr::null(), wide.as_ptr());
            if hwnd != 0 {
                PostMessageW(hwnd, WM_RTSS_UPDATESETTINGS, 0, 0);
                return;
            }
        }
    }
}

/// The global visibility flag in the 64-bit hooking context, read
/// without changing it: SetFlags(all-ones AND, 0 XOR) returns the
/// current shared flags. None when the call is unavailable.
fn global_visible_64(dir: &Path) -> Option<bool> {
    with_hooks(dir, |h| {
        h.set_flags
            .map(|f| unsafe { f(u32::MAX, 0) } & OSD_VISIBLE != 0)
    })
    .flatten()
}

/// Force the global visibility flag on in the 64-bit context and
/// verify from the returned flags. SetFlags only ANDs and XORs, so
/// read first and flip only when it is off — never a blind toggle
/// that could turn a visible overlay off.
fn force_global_visible_64(dir: &Path) -> Option<bool> {
    let visible = with_hooks(dir, |h| {
        let f = h.set_flags?;
        let mut flags = unsafe { f(u32::MAX, 0) };
        if flags & OSD_VISIBLE == 0 {
            flags = unsafe { f(u32::MAX, OSD_VISIBLE) };
        }
        Some(flags & OSD_VISIBLE != 0)
    })
    .flatten();
    if visible == Some(true) {
        notify_rtss();
    }
    visible
}

/// One-shot 32-bit PowerShell that loads RTSSHooks.dll (the 32-bit
/// context the RTSS GUI and 32-bit games live in — a 64-bit process
/// cannot load it) and reads or forces the same global flag,
/// printing the resulting flags. Runs only when he turns the
/// information on, or once a minute at most while the panel is
/// open; nothing runs while playing with the menu closed.
fn global_visible_32(dir: &Path, force: bool) -> Option<bool> {
    let dll = dir.join("RTSSHooks.dll");
    if !dll.is_file() {
        return None;
    }
    // Cache the read: the panel asks once a second, PowerShell must
    // not. A force always runs and refreshes the cache.
    static CACHE: Mutex<Option<(std::time::Instant, bool)>> = Mutex::new(None);
    if !force {
        if let Some((at, visible)) = *CACHE.lock().unwrap() {
            if at.elapsed() < std::time::Duration::from_secs(60) {
                return Some(visible);
            }
        }
    }
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let ps = PathBuf::from(root)
        .join(r"SysWOW64\WindowsPowerShell\v1.0\powershell.exe");
    if !ps.is_file() {
        return None;
    }
    let dll_escaped = dll.to_string_lossy().replace('\'', "''");
    let action = if force {
        "uint r=f(4294967295,0); if((r&1)==0) r=f(4294967295,1); return r;"
    } else {
        "return f(4294967295,0);"
    };
    let script = format!(
        "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; \
         public static class Rtss32 {{ \
         [DllImport(\"kernel32\", CharSet=CharSet.Unicode)] public static extern IntPtr LoadLibrary(string n); \
         [DllImport(\"kernel32\")] public static extern IntPtr GetProcAddress(IntPtr h, string n); \
         [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate uint SetFlags(uint a, uint x); \
         public static uint Run(string dll) {{ IntPtr h = LoadLibrary(dll); \
         if (h == IntPtr.Zero) return 4294967295; \
         IntPtr p = GetProcAddress(h, \"SetFlags\"); \
         if (p == IntPtr.Zero) return 4294967294; \
         SetFlags f = (SetFlags)Marshal.GetDelegateForFunctionPointer(p, typeof(SetFlags)); \
         {action} }} }}'; \
         Write-Output ([Rtss32]::Run('{dll_escaped}'))"
    );
    let mut cmd = std::process::Command::new(ps);
    cmd.args([
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-Command",
        &script,
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    let flags: u32 = String::from_utf8_lossy(&output.stdout)
        .lines()
        .rev()
        .find_map(|l| l.trim().parse::<u32>().ok())?;
    if flags >= 0xFFFF_FFFE {
        return None;
    }
    let visible = flags & OSD_VISIBLE != 0;
    *CACHE.lock().unwrap() = Some((std::time::Instant::now(), visible));
    if force && visible {
        notify_rtss();
    }
    Some(visible)
}

/// Is this process a 32-bit (WOW64) one? Decides which hooking
/// context's global flag is the door for this game.
fn process_is_32(pid: u32) -> Option<bool> {
    if pid == 0 {
        return None;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn IsWow64Process(process: isize, wow64: *mut i32) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process == 0 {
            return None;
        }
        let mut wow64: i32 = 0;
        let ok = IsWow64Process(process, &mut wow64);
        CloseHandle(process);
        (ok != 0).then_some(wow64 != 0)
    }
}

/// Can the launcher really write in RTSS's Profiles folder right
/// now? Proven by writing a probe file, never assumed from the
/// folder existing. Cached: the panel asks once a second.
fn profiles_writable(dir: &Path, force: bool) -> bool {
    static CACHE: Mutex<Option<(PathBuf, bool)>> = Mutex::new(None);
    if !force {
        if let Some((cached_dir, writable)) = CACHE.lock().unwrap().clone() {
            if cached_dir == dir {
                return writable;
            }
        }
    }
    let folder = dir.join("Profiles");
    let probe = folder.join(format!(
        ".ps5-launcher-write-test-{}.tmp",
        std::process::id()
    ));
    let writable = std::fs::write(&probe, b"ok").is_ok();
    if writable {
        let _ = std::fs::remove_file(&probe);
    }
    *CACHE.lock().unwrap() = Some((dir.to_path_buf(), writable));
    writable
}

/// The current user's "DOMAIN\name" for icacls, only when both
/// parts are plain account-name characters — anything else is
/// refused rather than quoted into an elevated command.
fn current_account() -> Option<String> {
    let user = std::env::var("USERNAME").ok()?;
    let domain = std::env::var("USERDOMAIN").unwrap_or_default();
    let plain = |s: &str| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || "._- ".contains(c))
    };
    if !plain(&user) || (!domain.is_empty() && !plain(&domain)) {
        return None;
    }
    Some(if domain.is_empty() {
        user
    } else {
        format!(r"{domain}\{user}")
    })
}

/// Run one elevated icacls on the Profiles folder, hidden, waited
/// on — the same road as the console-system restore point: he
/// confirms in the launcher with the controller, Windows may ask
/// for administrator permission (confirmable with the controller,
/// and silent where that prompt is turned off), nothing asks for
/// typing. `grant` gives his own user Modify, inherited by the
/// profile files; without it, that grant is removed again.
fn elevated_icacls(dir: &Path, grant: bool) -> bool {
    let Some(account) = current_account() else {
        return false;
    };
    let folder = dir.join("Profiles").to_string_lossy().replace('\'', "''");
    let account = account.replace('\'', "''");
    let inner = if grant {
        format!("& icacls.exe '{folder}' /grant '{account}:(OI)(CI)M'; exit $LASTEXITCODE")
    } else {
        format!("& icacls.exe '{folder}' /remove:g '{account}'; exit $LASTEXITCODE")
    };
    let outer = format!(
        "$p = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru \
         -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-Command','{}'; \
         exit $p.ExitCode",
        inner.replace('\'', "''")
    );
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-Command",
        &outer,
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

/// Settings › Games › Performance › the Profiles folder button, and
/// the same button in the panel when a save fails: "status" reads,
/// "unlock" grants his user Modify on that one folder once (so the
/// MSI information and the FPS limit can save without the launcher
/// running as administrator), "relock" removes the grant again.
/// Every answer is verified by really writing in the folder.
pub fn profiles(action: &str) -> Value {
    let Some(dir) = install_dir() else {
        return json!({ "ok": false, "installed": false, "reason": "not-installed" });
    };
    let folder = dir.join("Profiles").to_string_lossy().to_string();
    match action {
        "status" => json!({
            "ok": true, "installed": true, "folder": folder,
            "writable": profiles_writable(&dir, false),
        }),
        "unlock" => {
            if profiles_writable(&dir, true) {
                return json!({ "ok": true, "installed": true, "folder": folder, "writable": true, "already": true });
            }
            let ran = elevated_icacls(&dir, true);
            let writable = profiles_writable(&dir, true);
            json!({
                "ok": writable, "installed": true, "folder": folder,
                "writable": writable,
                "reason": if writable { Value::Null } else if ran { json!("still-not-writable") } else { json!("permission-refused") },
            })
        }
        "relock" => {
            let ran = elevated_icacls(&dir, false);
            let writable = profiles_writable(&dir, true);
            json!({
                "ok": ran && !writable, "installed": true, "folder": folder,
                "writable": writable,
                "reason": if ran { Value::Null } else { json!("permission-refused") },
            })
        }
        _ => json!({ "ok": false, "installed": true, "reason": "unknown-action" }),
    }
}

/// One hooked process in RTSS's shared memory: pid, executable
/// name, and its last measured FPS period when fresh.
struct RtssEntry {
    pid: u32,
    exe: String,
    fps: Option<(u32, u32)>,
}

/// Every process RTSS has hooked right now, from its shared memory
/// ("RTSSSharedMemoryV2", one entry per hooked process). Read-only,
/// opened and closed per look, and only ever asked for while the
/// quick-menu panel is open — nothing polls while the game runs.
/// An entry listed here is the proof RTSS hooked that process,
/// whether or not it has a fresh FPS period to show.
fn rtss_entries() -> Vec<RtssEntry> {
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
    let mut entries = Vec::new();
    unsafe {
        let mapping = OpenFileMappingW(FILE_MAP_READ, 0, name.as_ptr());
        if mapping == 0 {
            return entries;
        }
        let view = MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, 0);
        if view.is_null() {
            CloseHandle(mapping);
            return entries;
        }
        let u32_at = |off: usize| view.add(off).cast::<u32>().read_unaligned();
        // Header: signature 'RTSS', version, app entry size, app array
        // offset, app array size.
        if u32_at(0) == 0x5254_5353 && u32_at(4) >= 0x0002_0000 {
            let entry_size = u32_at(8) as usize;
            let array_off = u32_at(12) as usize;
            let count = (u32_at(16) as usize).min(4096);
            let now = GetTickCount();
            if (284..=8192).contains(&entry_size) {
                for i in 0..count {
                    let at = array_off + i * entry_size;
                    let pid = u32_at(at);
                    if pid == 0 {
                        continue;
                    }
                    // Entry: pid, exe path (260 bytes), flags, then the
                    // last period: start ms, end ms, frames in it.
                    let raw = std::slice::from_raw_parts(view.add(at + 4), 260);
                    let end = raw.iter().position(|b| *b == 0).unwrap_or(raw.len());
                    let path = String::from_utf8_lossy(&raw[..end]).to_string();
                    let exe = path
                        .rsplit(['\\', '/'])
                        .next()
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let t0 = u32_at(at + 268);
                    let t1 = u32_at(at + 272);
                    let frames = u32_at(at + 276);
                    let span = t1.wrapping_sub(t0);
                    // The quick menu freezes the game by default, so
                    // the last period can be a little old while the
                    // panel is open: keep it (labelled by its age in
                    // the panel) instead of pretending it is live.
                    let age = now.wrapping_sub(t1);
                    let fps = if age <= 600_000 && span >= 100 && span <= 10_000 && frames > 0 {
                        let fps = (frames as f64 * 1000.0 / span as f64).round();
                        (1.0..=1000.0)
                            .contains(&fps)
                            .then_some((fps as u32, age))
                    } else {
                        None
                    };
                    entries.push(RtssEntry { pid, exe, fps });
                }
            }
        }
        UnmapViewOfFile(view);
        CloseHandle(mapping);
    }
    entries
}

/// The library entry's own executable name, when it has one.
fn library_exe(g: &Value) -> String {
    g["exe"]
        .as_str()
        .filter(|e| !e.is_empty())
        .map(str::to_string)
        .or_else(|| {
            (g["launch"]["type"] == "exe")
                .then(|| g["launch"]["target"].as_str().unwrap_or("").to_string())
                .filter(|e| !e.is_empty())
        })
        .unwrap_or_default()
}

/// Which executable's RTSS profile this game really is, and the
/// hooked entry for it when RTSS has one. V67: the shared-memory
/// entry matching the library executable wins, then the entry for
/// the process the monitor follows — matching by pid alone read
/// "not measuring" while RTSS was hooked into the game under the
/// process the monitor was not following (his INSIDE photo). The
/// profile falls back to the followed process's image name, then
/// the library exe. Apps-tab tools never get a limit.
fn game_target(app: &AppHandle, id: &str, entries: &[RtssEntry]) -> Option<(String, u32, Option<usize>)> {
    let g = crate::library::find(app, id)?;
    if crate::monitor::is_app_entry(&g) {
        return None;
    }
    let monitor_pid = crate::launcher(app)
        .inner()
        .monitor
        .get(id)
        .map(|r| r.pid)
        .unwrap_or(0);
    let library = profile_name(&library_exe(&g));
    let entry = library
        .as_ref()
        .and_then(|name| {
            entries
                .iter()
                .position(|e| e.exe.eq_ignore_ascii_case(name))
        })
        .or_else(|| {
            (monitor_pid != 0)
                .then(|| entries.iter().position(|e| e.pid == monitor_pid))
                .flatten()
        });
    if let Some(i) = entry {
        if let Some(name) = profile_name(&entries[i].exe) {
            return Some((name, entries[i].pid, Some(i)));
        }
    }
    let mut exe = String::new();
    if monitor_pid != 0 {
        if let Some(name) = crate::winapi::processes()
            .into_iter()
            .find(|(p, _, _)| *p == monitor_pid)
            .map(|(_, _, name)| name)
        {
            exe = name;
        }
    }
    if exe.is_empty() {
        exe = library_exe(&g);
    }
    profile_name(&exe).map(|name| (name, monitor_pid, entry))
}

fn game_exe(app: &AppHandle, id: &str) -> Option<(String, u32)> {
    let entries = if rtss_running() {
        rtss_entries()
    } else {
        Vec::new()
    };
    game_target(app, id, &entries).map(|(profile, pid, _)| (profile, pid))
}

/// What the quick menu shows for one game: whether RTSS can limit it
/// at all, the limit saved for it in the library, what RTSS's profile
/// really holds, the live FPS when RTSS is measuring it, and every
/// door of the MSI information — remembered choice, profile value,
/// global visibility flag, hooked or not — so the panel names the
/// closed one instead of showing "on" over an empty screen.
pub fn state(app: &AppHandle, id: &str) -> Value {
    let g = crate::library::find(app, id).unwrap_or(Value::Null);
    let wanted = sanitize_limit(&g["fpsLimit"]);
    let dir = install_dir();
    let running = dir.is_some() && rtss_running();
    let entries = if running { rtss_entries() } else { Vec::new() };
    let (profile, pid, entry) = game_target(app, id, &entries).unwrap_or_default();
    let applied = match (&dir, profile.is_empty()) {
        (Some(d), false) => saved_limit(d, &profile),
        _ => None,
    };
    let measured = entry.and_then(|i| entries[i].fps);
    // MSI information: the remembered choice wins, else the game's
    // own profile, else the global profile it inherits.
    let osd_remembered = g["msiOsd"].as_bool();
    let osd_profile = match (&dir, profile.is_empty()) {
        (Some(d), false) => saved_osd(d, &profile),
        _ => None,
    };
    let osd_global_profile = dir.as_ref().and_then(|d| saved_osd(d, "Global"));
    let osd_on = osd_remembered
        .or(osd_profile)
        .or(osd_global_profile)
        .unwrap_or(true);
    // The global door, read in the context this game lives in (both
    // when its bitness is unknown). Only read while the choice is on:
    // off needs no door check, and the 32-bit read is cached.
    let (global64, global32) = if running && osd_on {
        let d = dir.as_ref().unwrap();
        (global_visible_64(d), global_visible_32(d, false))
    } else {
        (None, None)
    };
    let global_visible = match (process_is_32(pid), global64, global32) {
        (Some(true), _, g32) => g32,
        (Some(false), g64, _) => g64,
        (None, Some(a), Some(b)) => Some(a && b),
        (None, a, b) => a.or(b),
    };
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
        "hooked": entry.is_some(),
        "osdOn": osd_on,
        "osdApplied": osd_profile,
        "globalVisible": global_visible,
        "global64": global64,
        "global32": global32,
        "profilesWritable": dir.as_ref().map(|d| profiles_writable(d, false)),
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
/// the library entry and applied right away. On opens both doors —
/// this game's profile (EnableOSD) and RTSS's global visibility
/// flag, the one his Afterburner hotkey flips, in both hooking
/// contexts, verified from the returned flags. Off closes only
/// this game's profile door; the global flag and every other game
/// stay as they are. `ok` is only true when every door this game
/// needs is proven open (or, off, proven closed).
pub fn set_osd(app: &AppHandle, id: &str, on: bool) -> Value {
    crate::library::update(app, id, &json!({ "msiOsd": on }));
    let Some(dir) = install_dir() else {
        return json!({ "ok": false, "reason": "not-installed", "osdOn": on });
    };
    if !rtss_running() {
        return json!({ "ok": false, "reason": "not-running", "osdOn": on });
    }
    let entries = rtss_entries();
    let Some((profile, pid, entry)) = game_target(app, id, &entries) else {
        return json!({ "ok": false, "reason": "no-exe", "osdOn": on });
    };
    let held = apply_osd(&dir, &profile, on);
    let (global64, global32) = if on {
        (
            force_global_visible_64(&dir),
            global_visible_32(&dir, true),
        )
    } else {
        (None, None)
    };
    let global_visible = match (process_is_32(pid), global64, global32) {
        (Some(true), _, g32) => g32,
        (Some(false), g64, _) => g64,
        (None, Some(a), Some(b)) => Some(a && b),
        (None, a, b) => a.or(b),
    };
    let profile_ok = held == Some(on);
    let global_ok = !on || global_visible == Some(true);
    json!({
        "ok": profile_ok && global_ok,
        "reason": if profile_ok && global_ok {
            Value::Null
        } else if !profile_ok {
            json!("save-failed")
        } else {
            json!("global-failed")
        },
        "osdOn": on,
        "osdApplied": held,
        "globalVisible": global_visible,
        "global64": global64,
        "global32": global32,
        "hooked": entry.is_some(),
        "profile": profile,
        "profilesWritable": profiles_writable(&dir, false),
        "afterburnerRunning": afterburner_running(),
    })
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
                    // A remembered ON reopens the global door too:
                    // his hotkey may have closed it since. Off never
                    // touches the global flag.
                    if on {
                        let _ = force_global_visible_64(&dir);
                        let _ = global_visible_32(&dir, true);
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
