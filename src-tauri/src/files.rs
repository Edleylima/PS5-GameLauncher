//! The launcher's own file browser (port of main/files.js, used by
//! renderer/js/ui/filebrowser.js) instead of Windows' file dialogs and
//! Explorer: folder listings, the places to start from (user folders and
//! drives) and file icons.

use crate::util::{dirname, extname, resolve};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::Path,
    sync::{LazyLock, Mutex},
    time::UNIX_EPOCH,
};

/// Windows' own bookkeeping in drive roots and user folders, never what someone is looking for.
const HIDDEN: [&str; 18] = [
    "$recycle.bin",
    "system volume information",
    "desktop.ini",
    "thumbs.db",
    "pagefile.sys",
    "hiberfil.sys",
    "swapfile.sys",
    "dumpstack.log",
    "dumpstack.log.tmp",
    "config.msi",
    "recovery",
    "documents and settings",
    "$windows.~bt",
    "$windows.~ws",
    "$winreagent",
    "msocache",
    "ntuser.dat",
    "ntuser.ini",
];
const MAX_ENTRIES: usize = 3000;

fn mtime_ms(m: &fs::Metadata) -> f64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

/// localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }), near enough:
/// case-insensitive, runs of digits compared by value, zero heap allocations.
pub fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let mut ai = a.char_indices().peekable();
    let mut bi = b.char_indices().peekable();
    while let (Some(&(ia, ca)), Some(&(ib, cb))) = (ai.peek(), bi.peek()) {
        if ca.is_ascii_digit() && cb.is_ascii_digit() {
            let mut ea = ia;
            while let Some(&(pos, c)) = ai.peek() {
                if !c.is_ascii_digit() {
                    break;
                }
                ea = pos + c.len_utf8();
                ai.next();
            }
            let mut eb = ib;
            while let Some(&(pos, c)) = bi.peek() {
                if !c.is_ascii_digit() {
                    break;
                }
                eb = pos + c.len_utf8();
                bi.next();
            }
            let na = a[ia..ea].trim_start_matches('0');
            let nb = b[ib..eb].trim_start_matches('0');
            let o = na.len().cmp(&nb.len()).then_with(|| na.cmp(nb));
            if o != Ordering::Equal {
                return o;
            }
        } else {
            let x = ca.to_ascii_lowercase();
            let y = cb.to_ascii_lowercase();
            let (x, y) = if ca.is_ascii() && cb.is_ascii() {
                (x, y)
            } else {
                (ca.to_lowercase().next().unwrap_or(ca), cb.to_lowercase().next().unwrap_or(cb))
            };
            if x != y {
                let rank = |c: char| if c.is_alphanumeric() { 1 } else { 0 };
                return rank(x).cmp(&rank(y)).then(x.cmp(&y));
            }
            ai.next();
            bi.next();
        }
    }
    ai.peek().is_some().cmp(&bi.peek().is_some())
}

/// A folder's contents: folders first, then files (only those with one of
/// `exts`, when given). Each with its size and change time.
/// A junction/link's real folder, without the \\?\ prefix canonicalize
/// adds. Windows' localized junctions (C:\\Arquivos de Programas ->
/// C:\\Program Files) deny listing through the junction itself, so the
/// browser has to walk into the real folder instead.
fn canonical_dir(dir: &str) -> Option<String> {
    let real = fs::canonicalize(dir).ok()?;
    if !real.is_dir() {
        return None;
    }
    let s = real.to_string_lossy().to_string();
    Some(s.strip_prefix(r"\\?\UNC\").map(|r| format!(r"\\{r}")).or_else(|| s.strip_prefix(r"\\?\").map(str::to_string)).unwrap_or(s))
}

pub fn list(dir: &str, opts: &Value) -> Result<Value, String> {
    let dir = resolve(dir);
    let dir = if fs::symlink_metadata(&dir).is_ok_and(|m| m.file_type().is_symlink()) {
        canonical_dir(&dir).unwrap_or(dir)
    } else {
        dir
    };
    let rd = fs::read_dir(&dir).map_err(|e| {
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            "This folder can’t be opened.".to_string()
        } else {
            "This folder isn’t there any more.".to_string()
        }
    })?;
    let want: Option<Vec<String>> = opts["exts"].as_array().filter(|a| !a.is_empty()).map(|a| a.iter().map(|e| format!(".{}", crate::util::js_str(e).trim_start_matches('.').to_lowercase())).collect());
    let files = opts["files"] != false;
    let mut picked: Vec<(String, bool, Option<String>)> = Vec::new();
    for e in rd.flatten() {
        let Ok(name) = e.file_name().into_string() else { continue };
        let lower = name.to_lowercase();
        if HIDDEN.contains(&lower.as_str()) || lower.starts_with("ntuser.dat") || lower.starts_with("~$") {
            continue;
        }
        let Ok(ft) = e.file_type() else { continue };
        let mut is_dir = ft.is_dir();
        let mut real_path = None;
        if ft.is_symlink() {
            // Junctions and links: shown as what they point to, when that can be reached.
            // A folder junction carries its real path: opening through the
            // junction name itself can be denied (localized Windows
            // junctions), the real folder opens fine.
            match fs::metadata(e.path()) {
                Ok(m) => {
                    is_dir = m.is_dir();
                    if is_dir {
                        real_path = canonical_dir(&e.path().to_string_lossy());
                    }
                }
                Err(_) => continue,
            }
        } else if !is_dir && !ft.is_file() {
            continue;
        }
        if !is_dir && (!files || want.as_ref().is_some_and(|w| !w.contains(&extname(&lower)))) {
            continue;
        }
        picked.push((name, is_dir, real_path));
    }
    let truncated = picked.len() > MAX_ENTRIES;
    picked.truncate(MAX_ENTRIES);
    let mut entries: Vec<(String, bool, Value)> = picked
        .into_iter()
        .map(|(name, is_dir, real_path)| {
            let mut it = json!({ "name": name, "dir": is_dir });
            if let Some(p) = real_path {
                it["path"] = json!(p);
            }
            if let Ok(m) = fs::metadata(Path::new(&dir).join(&name)) {
                it["mtime"] = json!(mtime_ms(&m));
                if !is_dir {
                    it["size"] = json!(m.len());
                }
            }
            (name, is_dir, it)
        })
        .collect();
    entries.sort_by(|a, b| if a.1 == b.1 { natural_cmp(&a.0, &b.0) } else if a.1 { std::cmp::Ordering::Less } else { std::cmp::Ordering::Greater });
    let parent = dirname(&dir);
    Ok(json!({ "dir": dir, "parent": if parent == dir { Value::Null } else { json!(parent) }, "entries": entries.into_iter().map(|e| e.2).collect::<Vec<_>>(), "truncated": truncated }))
}

/// Where to start: the user's folders, then every drive.
pub fn places(drives: &Value) -> Value {
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Music, FOLDERID_Pictures, FOLDERID_Videos};
    let user = [
        (&FOLDERID_Desktop, "Desktop", "display"),
        (&FOLDERID_Downloads, "Downloads", "download"),
        (&FOLDERID_Documents, "Documents", "file"),
        (&FOLDERID_Pictures, "Pictures", "image"),
        (&FOLDERID_Videos, "Videos", "camera"),
        (&FOLDERID_Music, "Music", "music"),
    ];
    let mut out: Vec<Value> = user
        .iter()
        .filter_map(|(id, label, icon)| {
            let p = crate::winapi::known_folder(id)?;
            Path::new(&p).exists().then(|| json!({ "path": p, "label": label, "icon": icon, "kind": "folder" }))
        })
        .collect();
    // AppData as a place of its own: programs like Discord live in
    // AppData\\Local, and the hidden folder is otherwise unreachable
    // from the places list (Edley asked for it by name).
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let appdata = format!(r"{profile}\AppData");
        if Path::new(&appdata).exists() {
            out.push(json!({ "path": appdata, "label": "AppData", "icon": "folder", "kind": "folder" }));
        }
    }
    for d in drives.as_array().into_iter().flatten() {
        let letter = crate::util::js_str(&d["letter"]);
        let label = d["label"].as_str().filter(|l| !l.is_empty()).map(|l| format!("{} ({letter})", l.trim())).unwrap_or(letter);
        out.push(json!({ "path": d["root"], "label": label, "icon": "storage", "kind": "drive", "free": d["free"], "total": d["total"] }));
    }
    Value::Array(out)
}

static ICONS: LazyLock<Mutex<HashMap<String, Option<String>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// A file's own icon (programs, shortcuts) as a data URL.
pub fn icon_of(file: &str) -> Option<String> {
    let key = file.to_lowercase();
    if let Some(v) = ICONS.lock().unwrap().get(&key) {
        return v.clone();
    }
    // A picture file shows itself (thumbnail in the row, preview beside
    // the list). No decoder in this tree, so the file itself travels as a
    // data URL, capped: a huge photo keeps the generic icon instead of
    // weighing the page down.
    let lower = file.to_lowercase();
    let mime = if lower.ends_with(".png") { Some("image/png") }
        else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") { Some("image/jpeg") }
        else if lower.ends_with(".webp") { Some("image/webp") }
        else if lower.ends_with(".gif") { Some("image/gif") }
        else if lower.ends_with(".bmp") { Some("image/bmp") } else { None };
    let url = match mime {
        Some(mime) => fs::metadata(file).ok()
            .filter(|m| m.is_file() && m.len() <= 3_000_000)
            .and_then(|_| fs::read(file).ok())
            .map(|bytes| format!("data:{mime};base64,{}", crate::util::base64(&bytes))),
        None => crate::winapi::file_icon_png(Path::new(file)).map(|png| format!("data:image/png;base64,{}", crate::util::base64(&png))),
    };
    let mut cache = ICONS.lock().unwrap();
    if cache.len() > 500 {
        cache.clear();
    }
    cache.insert(key, url.clone());
    url
}

/// A new folder inside `dir`.
pub fn mkdir(dir: &str, name: &str) -> Result<String, String> {
    let clean = name.trim();
    if clean.is_empty() || clean.contains(['<', '>', ':', '"', '/', '\\', '|', '?', '*']) || clean.chars().all(|c| c == '.') {
        return Err("That name can’t be used for a folder.".into());
    }
    let full = crate::util::join(&[&resolve(dir), clean]);
    fs::create_dir(&full).map_err(|e| e.to_string())?;
    Ok(full)
}

/// What a path is, if it is there.
pub fn kind(p: &str) -> Option<&'static str> {
    if p.is_empty() {
        return None;
    }
    fs::metadata(resolve(p)).ok().map(|m| if m.is_dir() { "dir" } else { "file" })
}

/// Total size of the files in a folder (and below), iterative and safe against
/// Windows NTFS junctions / symlink cycles.
pub fn dir_size(d: &Path) -> u64 {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    let mut total = 0u64;
    let mut stack = vec![d.to_path_buf()];
    while let Some(cur) = stack.pop() {
        let Ok(rd) = fs::read_dir(&cur) else { continue };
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

/* ------------------------------------------------------------------ */
/* Managing files (Settings › Storage › Files): move, copy and delete  */
/* (delete is permanent; a replaced file still goes to the Recycle    */
/* Bin), system folders protected. Port of the fs:move                */
/* and fs:delete handlers in main/main.js — keep the two in step.     */
/* ------------------------------------------------------------------ */

/// How careful a path needs us to be. `Warn` may go ahead only when the
/// renderer says the extra system-folder warning was confirmed
/// (`confirmedSystem`); `Refuse` never goes ahead from here.
#[derive(PartialEq)]
enum Protection {
    Free,
    Warn,
    Refuse,
}

/// Lower-case, back-slashed, no trailing separator (a root keeps its own).
fn norm(p: &str) -> String {
    resolve(&p.replace('/', "\\")).to_lowercase()
}

fn at_or_inside(p: &str, root: &str) -> bool {
    let root = root.trim_end_matches('\\');
    p == root || p.strip_prefix(root).is_some_and(|rest| rest.starts_with('\\'))
}

/// The protection on `path`. `dest` is a folder something is being moved
/// into: a drive root or the user's own folder is a fine destination, but
/// never a fine thing to delete or move away.
fn protection(path: &str, dest: bool) -> Protection {
    let p = norm(path);
    let segs: Vec<&str> = p.trim_end_matches('\\').split('\\').filter(|s| !s.is_empty()).collect();
    // A drive root (C:\) or a share root (\\server\share).
    if segs.len() <= 1 || (p.starts_with("\\\\") && segs.len() <= 2) {
        return if dest { Protection::Free } else { Protection::Refuse };
    }
    // The launcher's own folder and data: settings and library live there.
    let data = crate::data::data_dir().to_string_lossy().into_owned();
    if at_or_inside(&p, &norm(&data)) {
        return Protection::Refuse;
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if at_or_inside(&p, &norm(&dir.to_string_lossy())) {
                return Protection::Refuse;
            }
        }
    }
    // Windows itself, wherever it is installed (usually C:\Windows).
    for var in ["SystemRoot", "WINDIR"] {
        if let Ok(root) = std::env::var(var) {
            let root = norm(&root);
            if at_or_inside(&p, &root) {
                let rest: Vec<&str> = p[root.trim_end_matches('\\').len()..].split('\\').filter(|s| !s.is_empty()).collect();
                return if rest.is_empty() || matches!(rest[0], "system32" | "syswow64" | "winsxs" | "system" | "inf") {
                    Protection::Refuse
                } else {
                    Protection::Warn
                };
            }
        }
    }
    // By name on any drive, so D:\Windows is treated like C:\Windows.
    if segs.len() >= 2 && segs[0].ends_with(':') {
        match segs[1] {
            "windows" => {
                return if segs.len() == 2 || matches!(segs[2], "system32" | "syswow64" | "winsxs" | "system" | "inf") {
                    Protection::Refuse
                } else {
                    Protection::Warn
                }
            }
            "program files" | "program files (x86)" | "programdata" => {
                return if segs.len() == 2 && !dest { Protection::Refuse } else { Protection::Warn };
            }
            // C:\Users and a profile root (C:\Users\<name>) hold everything.
            "users" if !dest && segs.len() <= 3 => return Protection::Refuse,
            "$recycle.bin" | "system volume information" | "recovery" => return Protection::Refuse,
            _ => {}
        }
    }
    Protection::Free
}

fn check(path: &str, dest: bool, confirmed_system: bool) -> Result<(), String> {
    match protection(path, dest) {
        Protection::Free => Ok(()),
        Protection::Warn if confirmed_system => Ok(()),
        Protection::Warn => Err("This is inside a system folder, so it needs the extra warning confirmed first.".into()),
        Protection::Refuse => Err("This is a protected system or launcher location, so the launcher won’t move or delete it.".into()),
    }
}

/// How many items are inside a folder, all the way down (links count as one
/// and are not followed), so deleting a folder can say what goes with it.
pub fn count(path: &str) -> u64 {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    const CAP: u64 = 1_000_000;
    let mut total = 0u64;
    let mut stack = vec![resolve(path)];
    while let Some(cur) = stack.pop() {
        let Ok(rd) = fs::read_dir(&cur) else { continue };
        for e in rd.flatten() {
            total += 1;
            if total >= CAP {
                return total;
            }
            let Ok(meta) = fs::symlink_metadata(e.path()) else { continue };
            if meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
                stack.push(e.path().to_string_lossy().into_owned());
            }
        }
    }
    total
}

/// To the Recycle Bin, as Explorer's Delete does (SHFileOperationW with
/// FOF_ALLOWUNDO): recoverable, never a silent permanent delete. Too big
/// for the bin, Windows itself asks (FOF_WANTNUKEWARNING).
fn trash(path: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{BOOL, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, SHFILEOPSTRUCTW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING, FO_DELETE,
    };
    // A double-null-terminated list of one path.
    let from: Vec<u16> = std::ffi::OsStr::new(path).encode_wide().chain([0, 0]).collect();
    let mut op = SHFILEOPSTRUCTW {
        hwnd: HWND(std::ptr::null_mut()),
        wFunc: FO_DELETE,
        pFrom: PCWSTR(from.as_ptr()),
        pTo: PCWSTR::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT | FOF_WANTNUKEWARNING).0 as u16,
        fAnyOperationsAborted: BOOL(0),
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: PCWSTR::null(),
    };
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 || op.fAnyOperationsAborted.as_bool() || Path::new(path).exists() {
        return Err("Windows couldn’t move it to the Recycle Bin. It may be in use, or need administrator permission.".into());
    }
    Ok(())
}

/// Delete a file or folder for good — no Recycle Bin (the file
/// explorer's Delete, confirmed in the renderer with that said plainly).
/// The protection check still comes first, and a link/junction removes
/// only itself, never what it points at. Read-only files (game folders
/// are full of them) have the flag cleared and the delete retried once,
/// as Explorer's permanent delete does after asking.
pub fn delete(path: &str, opts: &Value) -> Result<Value, String> {
    let path = resolve(path);
    let meta = fs::symlink_metadata(&path).map_err(|_| "This file or folder isn’t there any more.".to_string())?;
    check(&path, false, opts["confirmedSystem"] == true)?;
    let remove = |p: &str| -> std::io::Result<()> {
        let m = fs::symlink_metadata(p)?;
        if m.file_type().is_symlink() {
            // A junction reports as a directory through the link; removing
            // the link itself leaves the target untouched either way.
            if fs::metadata(p).is_ok_and(|t| t.is_dir()) {
                fs::remove_dir(p)
            } else {
                fs::remove_file(p)
            }
        } else if m.is_dir() {
            fs::remove_dir_all(p)
        } else {
            fs::remove_file(p)
        }
    };
    let _ = meta;
    if remove(&path).is_err() {
        clear_readonly(&path);
        remove(&path).map_err(|_| "Windows couldn’t delete it. It may be in use, or need administrator permission.".to_string())?;
    }
    if Path::new(&path).exists() {
        return Err("Windows couldn’t delete it. It may be in use, or need administrator permission.".into());
    }
    Ok(json!(true))
}

/// Clear the read-only flag on a file, or a folder and everything in it
/// (links are not followed), so a permanent delete can go through.
fn clear_readonly(path: &str) {
    let mut stack = vec![path.to_string()];
    while let Some(cur) = stack.pop() {
        if let Ok(m) = fs::symlink_metadata(&cur) {
            let mut perms = m.permissions();
            if perms.readonly() {
                perms.set_readonly(false);
                let _ = fs::set_permissions(&cur, perms);
            }
            if m.is_dir() && !m.file_type().is_symlink() {
                if let Ok(rd) = fs::read_dir(&cur) {
                    stack.extend(rd.flatten().map(|e| e.path().to_string_lossy().into_owned()));
                }
            }
        }
    }
}

fn copy_tree(src: &Path, dest: &Path) -> Result<(), String> {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    let meta = fs::symlink_metadata(src).map_err(|_| "This file or folder isn’t there any more.".to_string())?;
    if meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        fs::create_dir(dest).map_err(|_| "Windows couldn’t make the folder at the destination.".to_string())?;
        let rd = fs::read_dir(src).map_err(|_| "This folder can’t be opened.".to_string())?;
        for e in rd {
            let e = e.map_err(|_| "Windows couldn’t read everything in that folder.".to_string())?;
            copy_tree(&e.path(), &dest.join(e.file_name()))?;
        }
        Ok(())
    } else {
        // A file, or a link to one: its contents are copied.
        fs::copy(src, dest).map(|_| ()).map_err(|_| "Windows couldn’t copy it. It may be in use, or the destination may be full.".to_string())
    }
}

/// Move a file or folder into `dest_dir`, across drives too (copy, then the
/// original goes). An item already there is only replaced with `overwrite`,
/// and the replaced one goes to the Recycle Bin first.
pub fn move_item(src: &str, dest_dir: &str, opts: &Value) -> Result<String, String> {
    let src = resolve(src);
    let dest_dir = resolve(dest_dir);
    let meta = fs::symlink_metadata(&src).map_err(|_| "This file or folder isn’t there any more.".to_string())?;
    if !Path::new(&dest_dir).is_dir() {
        return Err("The destination folder isn’t there any more.".into());
    }
    let confirmed = opts["confirmedSystem"] == true;
    check(&src, false, confirmed)?;
    check(&dest_dir, true, confirmed)?;
    let dest = crate::util::join(&[&dest_dir, &crate::util::basename(&src)]);
    if norm(&dest) == norm(&src) {
        return Err("It is already in that folder.".into());
    }
    if meta.is_dir() && at_or_inside(&norm(&dest_dir), &norm(&src)) {
        return Err("A folder can’t be moved into itself.".into());
    }
    if let Ok(existing) = fs::symlink_metadata(&dest) {
        if opts["overwrite"] != true {
            return Err("A file or folder with that name is already there.".into());
        }
        if existing.is_dir() || meta.is_dir() {
            return Err("A folder with that name is already there, so it can’t be replaced.".into());
        }
        trash(&dest)?;
    }
    match fs::rename(&src, &dest) {
        Ok(()) => Ok(dest),
        // ERROR_NOT_SAME_DEVICE: another drive, so copy and then remove.
        Err(e) if e.raw_os_error() == Some(17) => {
            if let Err(err) = copy_tree(Path::new(&src), Path::new(&dest)) {
                let _ = if Path::new(&dest).is_dir() { fs::remove_dir_all(&dest) } else { fs::remove_file(&dest) };
                return Err(err);
            }
            let removed = if meta.is_dir() { fs::remove_dir_all(&src) } else { fs::remove_file(&src) };
            if removed.is_err() {
                return Err("It was copied, but the original couldn’t be removed, so both are there now.".into());
            }
            Ok(dest)
        }
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            Err("Windows wouldn’t allow it. The file may be in use, or need administrator permission.".into())
        }
        Err(_) => Err("Windows couldn’t move it. It may be in use.".into()),
    }
}

/// Copy a file or folder into `dest_dir`, leaving the original where it is.
/// Same protections and overwrite rules as a move; `destName` lets a copy
/// land beside its original ("name - Copy"). A failed copy leaves no
/// half-written destination behind.
pub fn copy_item(src: &str, dest_dir: &str, opts: &Value) -> Result<String, String> {
    let src = resolve(src);
    let dest_dir = resolve(dest_dir);
    let meta = fs::symlink_metadata(&src).map_err(|_| "This file or folder isn’t there any more.".to_string())?;
    if !Path::new(&dest_dir).is_dir() {
        return Err("The destination folder isn’t there any more.".into());
    }
    let confirmed = opts["confirmedSystem"] == true;
    check(&src, false, confirmed)?;
    check(&dest_dir, true, confirmed)?;
    let dest_name = opts["destName"].as_str().filter(|n| !n.is_empty() && !n.contains(['\\', '/', ':'])).map(str::to_string).unwrap_or_else(|| crate::util::basename(&src));
    let dest = crate::util::join(&[&dest_dir, &dest_name]);
    if norm(&dest) == norm(&src) {
        return Err("It is already in that folder.".into());
    }
    if meta.is_dir() && at_or_inside(&norm(&dest_dir), &norm(&src)) {
        return Err("A folder can’t be copied into itself.".into());
    }
    if let Ok(existing) = fs::symlink_metadata(&dest) {
        if opts["overwrite"] != true {
            return Err("A file or folder with that name is already there.".into());
        }
        if existing.is_dir() || meta.is_dir() {
            return Err("A folder with that name is already there, so it can’t be replaced.".into());
        }
        trash(&dest)?;
    }
    if let Err(err) = copy_tree(Path::new(&src), Path::new(&dest)) {
        let _ = if Path::new(&dest).is_dir() { fs::remove_dir_all(&dest) } else { fs::remove_file(&dest) };
        return Err(err);
    }
    Ok(dest)
}
