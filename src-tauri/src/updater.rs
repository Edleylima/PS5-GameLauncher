//! Launcher updates from OUR fork's GitHub Releases (Edleylima/PS5-GameLauncher;
//! port of main/updater.js;
//! Settings › System › Software Update). The newest published release
//! (pre-releases too, no drafts) is compared with this version.
//! - Installed with the setup: its "…Setup….exe" is downloaded, checked
//!   against the SHA-512 in the release's latest.yml, and run silently once
//!   the launcher has closed: Setup.exe /S --updated --force-run.
//! - Portable (run from the zip): the release's "…-win-x64.zip" is
//!   downloaded, checked the same way and unpacked; once the launcher has
//!   closed, the new files are copied over its folder and it starts again.
//!   (The data lives in %APPDATA%, not in that folder.)
//! Without a matching file in the release, it only opens the download page.

use crate::util::{now_ms, send};
use crate::{launcher, setting};
use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha512};
use std::{path::PathBuf, sync::Mutex, time::Duration};
use tauri::AppHandle;

const REPO: &str = "Edleylima/PS5-GameLauncher";

fn releases_url() -> String {
    // Testing (--remote-debug): a stand-in for GitHub's list.
    if std::env::args().any(|x| x == "--remote-debug") {
        if let Ok(u) = std::env::var("PS5GL_UPDATE_URL") {
            return u;
        }
    }
    format!("https://api.github.com/repos/{REPO}/releases?per_page=10")
}
fn page() -> String {
    format!("https://github.com/{REPO}/releases/latest")
}

/// Edley's numbering for people: internal 2.25.0 is "V25" (the original
/// launcher's 2.0.1 is never shown). Tags stay semver (v2.25.0).
pub fn display_version(v: &str) -> String {
    let t = v.trim().trim_start_matches('v');
    let parts: Vec<&str> = t.split('.').collect();
    if parts.len() == 3 && parts[0] == "2" && parts[2] == "0" {
        if let Ok(n) = parts[1].parse::<u64>() {
            return format!("V{n}");
        }
    }
    v.trim().to_string()
}

/// A game is running: updates never check, download or install then
/// (Apps-tab tools in the background don't count).
fn game_running(app: &AppHandle) -> bool {
    launcher(app).monitor.has_game()
}

/// "v1.2.0-beta" -> (1, 2, 0, "beta"); None when it isn't a version.
fn parse_version(v: &str) -> Option<(u64, u64, u64, String)> {
    let re = regex::Regex::new(r"^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$").unwrap();
    let c = re.captures(v.trim())?;
    Some((c[1].parse().ok()?, c[2].parse().ok()?, c.get(3).map(|m| m.as_str().parse().unwrap_or(0)).unwrap_or(0), c.get(4).map(|m| m.as_str().to_string()).unwrap_or_default()))
}

/// Semver order: 1.1.0 > 1.1.0-beta > 1.0.0.
pub fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering::*;
    let (Some(x), Some(y)) = (parse_version(a), parse_version(b)) else { return Equal };
    let o = (x.0, x.1, x.2).cmp(&(y.0, y.1, y.2));
    if o != Equal {
        return o;
    }
    match (x.3.is_empty(), y.3.is_empty()) {
        (true, true) => Equal,
        (true, false) => Greater,
        (false, true) => Less,
        _ => crate::files::natural_cmp(&x.3, &y.3),
    }
}

/// Notes that say nothing: empty, or the workflow's old fallback when its
/// "what changed" field was left blank ("Versão V26 do nosso launcher.").
fn generic_notes(notes: &str) -> bool {
    let t = notes.trim();
    t.is_empty() || regex::Regex::new(r"(?i)^versão v\d+ do nosso launcher\.?$").unwrap().is_match(t)
}

/// The releaseNotes block build-rust.js embeds in latest.yml (generated
/// from the version's own patchnotes), as markdown; None when absent.
fn yml_release_notes(yml: &str) -> Option<String> {
    let mut lines = Vec::new();
    let mut inside = false;
    for line in yml.replace('\r', "").lines() {
        if !inside {
            inside = line.starts_with("releaseNotes:");
            continue;
        }
        if let Some(rest) = line.strip_prefix("  ") {
            lines.push(rest.to_string());
        } else if line.is_empty() {
            lines.push(String::new());
        } else {
            break;
        }
    }
    let notes = lines.join("\n").trim().to_string();
    if notes.is_empty() { None } else { Some(notes) }
}

/// Markdown of the release notes as plain lines for the UI.
fn plain_notes(md: &str) -> String {
    let s = md.replace('\r', "");
    let s = regex::Regex::new(r"(?m)^#+\s*").unwrap().replace_all(&s, "");
    let s = regex::Regex::new(r"\*\*|__|`").unwrap().replace_all(&s, "");
    let s = regex::Regex::new(r"\[([^\]]+)\]\([^)]+\)").unwrap().replace_all(&s, "$1");
    let s = regex::Regex::new(r"(?m)^\s*[-*]\s+").unwrap().replace_all(&s, "• ");
    s.trim().to_string()
}


fn update_dir() -> PathBuf {
    std::env::temp_dir().join("PS5GameLauncher-update")
}

/// What the install script left behind last time (install-result.json next
/// to install.log): a failed swap must say why on screen instead of the
/// launcher silently coming back on the old version.
fn install_error() -> Value {
    let Ok(text) = std::fs::read_to_string(update_dir().join("install-result.json")) else { return Value::Null };
    let Ok(r) = serde_json::from_str::<Value>(&text) else { return Value::Null };
    let version = r["version"].as_str().unwrap_or("");
    if r["ok"] != false || compare_versions(version, env!("CARGO_PKG_VERSION")) != std::cmp::Ordering::Greater {
        return Value::Null;
    }
    json!({
        "version": version,
        "display": display_version(version),
        "reason": r["reason"].as_str().unwrap_or("unknown"),
        "log": r["log"].as_str().map(str::to_string).unwrap_or_else(|| update_dir().join("install.log").to_string_lossy().to_string()),
    })
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// The portable swap, as a PowerShell script. It does NOT wait for the
/// launcher to close first: closing is what makes the shell (AnyFSE / Xbox
/// mode, where this launcher is the home app) relaunch it straight into the
/// middle of the swap, locking the exe and silently restoring the old
/// version (confirmed on Edley's TV: leaving Xbox mode let it install).
/// Instead the old files are renamed aside while the old launcher keeps
/// running — Windows allows renaming a running exe/DLL — the new files are
/// copied into place and hash-verified, and only then does the old launcher
/// close, with the new exe already at the path the shell relaunches.
/// Backup (hash-verified, user folders excluded both ways) and the visible
/// install-result.json failure report from V28 stay.
fn portable_script(src: &str, dst: &str, version: &str, args: &str) -> String {
    let work = update_dir();
    let template = r##"
$src = __SRC__
$dst = __DST__
$backup = __BACKUP__
$resultPath = __RESULT__
$logPath = __LOG__
$version = __VERSION__
$pidOld = __PID__
$exePath = Join-Path $dst 'PS5 Game Launcher.exe'
$helperPath = Join-Path $dst 'syshelper.exe'
$stamp = Get-Date -Format 'yyyyMMddHHmmss'
$excludeDirs = @('ps5assets', 'artwork', 'avatars', 'soundpacks', 'captures')
function Write-Result($ok, $reason) {
  @{ ok = [bool]$ok; version = $version; reason = $reason; log = $logPath; at = (Get-Date).ToString('o') } |
    ConvertTo-Json | Set-Content -LiteralPath $resultPath -Encoding UTF8
}
function File-Hash($path) {
  if (Test-Path -LiteralPath $path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash } else { '' }
}
function Start-Launcher {
  Start-Process -FilePath $exePath -WorkingDirectory $dst__ARGS__
}
function Test-Excluded($rel) {
  foreach ($seg in ($rel -split '\\')) { if ($excludeDirs -contains $seg) { return $true } }
  return $false
}
function Move-WithRetry($from, $to) {
  for ($i = 0; $i -lt 10; $i++) {
    try { Move-Item -LiteralPath $from -Destination $to -Force -ErrorAction Stop; return $true }
    catch { Start-Sleep -Milliseconds 300 }
  }
  return $false
}
# Leftovers from an earlier update: old program files renamed aside.
Get-ChildItem -LiteralPath $dst -Recurse -File -Filter '*.old-*' -ErrorAction SilentlyContinue |
  Remove-Item -Force -ErrorAction SilentlyContinue
$oldHash = File-Hash $exePath
$newHash = File-Hash (Join-Path $src 'PS5 Game Launcher.exe')
if (-not $newHash) { Write-Result $false 'mismatch'; return }
# Backup first, verified by hash, while the old launcher keeps running
# (copying a running exe is fine). If this fails nothing was touched.
if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue }
robocopy $dst $backup /E /IS /IT /R:1 /W:1 /NJH /NJS /NP /XF *.old-* /XD ps5assets artwork avatars soundpacks captures | Out-Host
if ($LASTEXITCODE -ge 8 -or (File-Hash (Join-Path $backup 'PS5 Game Launcher.exe')) -ne $oldHash) {
  Write-Result $false 'backup'; return
}
# The swap, with the old launcher STILL RUNNING. Windows lets a running
# exe/DLL be renamed, so each old file is renamed aside (.old-<stamp>) and
# the new one copied into its place and hash-checked. The home app never
# exits during the swap, so the shell (AnyFSE / Xbox mode) never relaunches
# it into the middle and locks the files: there is nothing to relaunch.
$placed = @()
$failed = $false
$files = Get-ChildItem -LiteralPath $src -Recurse -File | Where-Object {
  -not (Test-Excluded $_.FullName.Substring($src.Length).TrimStart('\'))
}
foreach ($f in $files) {
  $rel = $f.FullName.Substring($src.Length).TrimStart('\')
  $target = Join-Path $dst $rel
  $parent = Split-Path $target -Parent
  if (-not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Path $parent -Force -ErrorAction SilentlyContinue | Out-Null
  }
  if ((Test-Path -LiteralPath $target) -and (File-Hash $target) -eq (File-Hash $f.FullName)) { continue }
  $old = $null
  if (Test-Path -LiteralPath $target) {
    $old = "$target.old-$stamp"
    if (-not (Move-WithRetry $target $old)) { $failed = $true; break }
  }
  $placed += @{ target = $target; old = $old }
  $copied = $false
  for ($i = 0; $i -lt 10 -and -not $copied; $i++) {
    try { Copy-Item -LiteralPath $f.FullName -Destination $target -Force -ErrorAction Stop; $copied = $true }
    catch { Start-Sleep -Milliseconds 300 }
  }
  if (-not $copied -or (File-Hash $target) -ne (File-Hash $f.FullName)) { $failed = $true; break }
}
if (-not $failed) {
  $failed = (File-Hash $exePath) -ne $newHash -or
    (File-Hash $helperPath) -ne (File-Hash (Join-Path $src 'syshelper.exe'))
}
if ($failed) {
  # Put everything back the same way (renames work while it runs). The old
  # launcher never closed, so it reads the result and shows the reason.
  for ($i = $placed.Count - 1; $i -ge 0; $i--) {
    $p = $placed[$i]
    Remove-Item -LiteralPath $p.target -Force -ErrorAction SilentlyContinue
    if ($p.old) { [void](Move-WithRetry $p.old $p.target) }
  }
  Write-Result $false 'locked'
  return
}
Write-Result $true ''
# Only now does the old launcher close, gracefully first. The new exe is
# already in place, so if the shell relaunches the home app it relaunches
# the NEW version; the single-instance guard sorts out who stays.
$p = Get-Process -Id $pidOld -ErrorAction SilentlyContinue
if ($p) {
  try { [void]$p.CloseMainWindow() } catch {}
  Wait-Process -Id $pidOld -Timeout 15 -ErrorAction SilentlyContinue
}
Stop-Process -Id $pidOld -Force -ErrorAction SilentlyContinue
# Any other copy still running the renamed old files goes too (never a copy
# running the new exe/helper paths: that is the new version already up).
Get-Process -ErrorAction SilentlyContinue |
  Where-Object { try { $_.Path -like "$exePath.old-*" -or $_.Path -like "$helperPath.old-*" } catch { $false } } |
  Stop-Process -Force -ErrorAction SilentlyContinue
Start-Launcher
Remove-Item -LiteralPath (Join-Path $dst 'libVIIPER-licenses.txt'), (Join-Path $dst 'Concentus-license.txt'), (Join-Path $dst 'icon.ico') -ErrorAction SilentlyContinue
for ($i = 0; $i -lt 10; $i++) {
  $left = @(Get-ChildItem -LiteralPath $dst -Recurse -File -Filter '*.old-*' -ErrorAction SilentlyContinue)
  if ($left.Count -eq 0) { break }
  $left | Remove-Item -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 500
}
"##;
    template
        .replace("__SRC__", &ps_quote(src))
        .replace("__DST__", &ps_quote(dst))
        .replace("__BACKUP__", &ps_quote(&work.join("backup").to_string_lossy()))
        .replace("__RESULT__", &ps_quote(&work.join("install-result.json").to_string_lossy()))
        .replace("__LOG__", &ps_quote(&work.join("install.log").to_string_lossy()))
        .replace("__VERSION__", &ps_quote(version))
        .replace("__PID__", &std::process::id().to_string())
        .replace("__ARGS__", args)
}

pub struct Updater {
    state: Mutex<Value>,
    file: Mutex<Option<PathBuf>>,
    busy: tokio::sync::Mutex<()>,
    timer: std::sync::atomic::AtomicU64,
}

impl Default for Updater {
    fn default() -> Self {
        Self {
            state: Mutex::new(json!({
                "current": env!("CARGO_PKG_VERSION"),
                "currentDisplay": display_version(env!("CARGO_PKG_VERSION")),
                "installable": kind() != Kind::None,
                "kind": match kind() { Kind::Setup => "setup", Kind::Portable => "portable", Kind::None => "none" },
                "status": "idle", // idle | checking | none | available | downloading | ready | installing | error
                "latest": null,
                "progress": 0,
                "checked": 0,
                "error": null,
                "installError": install_error(),
            })),
            file: Mutex::new(None),
            busy: tokio::sync::Mutex::new(()),
            timer: std::sync::atomic::AtomicU64::new(0),
        }
    }
}

#[derive(PartialEq, Clone, Copy)]
enum Kind {
    /// Installed with the setup (it left its uninstaller next to the launcher).
    Setup,
    /// A copy from the zip, in a folder it can write to.
    Portable,
    /// A development build, or a folder it can't change.
    None,
}

fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe().ok().and_then(|e| e.parent().map(|p| p.to_path_buf()))
}

fn kind() -> Kind {
    static KIND: std::sync::OnceLock<Kind> = std::sync::OnceLock::new();
    *KIND.get_or_init(find_kind)
}

fn find_kind() -> Kind {
    if cfg!(debug_assertions) {
        return Kind::None;
    }
    let Some(dir) = exe_dir() else { return Kind::None };
    let setup = std::fs::read_dir(&dir).map(|rd| rd.flatten().any(|e| e.file_name().to_string_lossy().to_lowercase().starts_with("uninstall") && e.file_name().to_string_lossy().to_lowercase().ends_with(".exe"))).unwrap_or(false);
    if setup {
        return Kind::Setup;
    }
    // Can the new files go there? (Not in Program Files without rights, say.)
    let probe = dir.join(".update-check");
    let writable = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(&probe);
    if writable {
        Kind::Portable
    } else {
        Kind::None
    }
}

fn up(app: &AppHandle) -> &Updater {
    &launcher(app).inner().updater
}

pub fn public_state(app: &AppHandle) -> Value {
    up(app).state.lock().unwrap().clone()
}

fn set(app: &AppHandle, patch: Value) {
    {
        let mut st = up(app).state.lock().unwrap();
        if let (Value::Object(s), Value::Object(p)) = (&mut *st, patch) {
            for (k, v) in p {
                s.insert(k, v);
            }
        }
    }
    send(app, "update:state", public_state(app));
}

/// Light checks while the launcher is open when Settings › System ›
/// Check Automatically is on: first shortly after startup, then every
/// 90 seconds (Edley's pick, so a just-published version shows up
/// without restarting), pausing while a game runs and once an update
/// is already waiting. 90s is 40 asks/hour, under GitHub's 60/hour
/// unauthenticated limit; hitting it anyway backs off to 10 minutes
/// quietly. Manual checks live in Settings.
pub fn start(app: &AppHandle) {
    // A swap that failed last time says so, instead of silence.
    let failed = public_state(app)["installError"].clone();
    if !failed.is_null() {
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(2500)).await;
            send(&app2, "notify", json!({ "title": "Update failed", "body": "PS5 Game Launcher could not be installed. See Settings \u{203a} System \u{203a} Software Update.", "icon": "download", "kind": "system", "template": "A" }));
        });
    }
    let gen = up(app).timer.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(15000)).await;
        loop {
            if up(&app).timer.load(std::sync::atomic::Ordering::SeqCst) != gen {
                return;
            }
            let mut wait_ms = 90000u64;
            let status = public_state(&app)["status"].as_str().unwrap_or("").to_string();
            if setting(&app, "autoUpdateCheck") != false && !game_running(&app) && !["downloading", "ready", "available", "checking"].contains(&status.as_str()) {
                check(&app).await;
                let st = public_state(&app);
                if st["status"] == "available" {
                    send(&app, "notify", json!({ "title": "Update available", "body": format!("PS5 Game Launcher {}", display_version(&crate::util::js_str(&st["latest"]["version"]))), "icon": "download", "kind": "system", "template": "A" }));
                } else if st["status"] == "error" && crate::util::js_str(&st["error"]).contains("asked to wait") {
                    set(&app, json!({ "status": "none", "error": Value::Null }));
                    wait_ms = 600000;
                }
            }
            tokio::time::sleep(Duration::from_millis(wait_ms)).await;
        }
    });
}

async fn fetch_json(url: &str) -> Result<Value, String> {
    let res = crate::metadata::client()
        .get(url)
        .header("User-Agent", "PS5GameLauncher")
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "GitHub can’t be reached. Check the internet connection.".to_string())?;
    match res.status().as_u16() {
        403 | 429 => return Err("GitHub asked to wait a moment. Try again later.".into()),
        s if !(200..300).contains(&s) => return Err(format!("GitHub answered {s}.")),
        _ => {}
    }
    res.json().await.map_err(|e| e.to_string())
}

/// Is there a newer release than this version?
pub async fn check(app: &AppHandle) -> Value {
    if game_running(app) {
        set(app, json!({ "status": "error", "error": "Close the game first: updates never run while a game is running." }));
        return public_state(app);
    }
    let Ok(_one) = up(app).busy.try_lock() else {
        let _wait = up(app).busy.lock().await;
        return public_state(app);
    };
    set(app, json!({ "status": "checking", "error": null }));
    match fetch_json(&releases_url()).await {
        Ok(list) => {
            let mut releases: Vec<Value> = list.as_array().cloned().unwrap_or_default().into_iter().filter(|r| r["draft"] != true && parse_version(r["tag_name"].as_str().unwrap_or("")).is_some()).collect();
            releases.sort_by(|a, b| compare_versions(b["tag_name"].as_str().unwrap_or(""), a["tag_name"].as_str().unwrap_or("")));
            let current = public_state(app)["current"].as_str().unwrap_or("").to_string();
            match releases.first().filter(|r| compare_versions(r["tag_name"].as_str().unwrap_or(""), &current) == std::cmp::Ordering::Greater) {
                None => set(app, json!({ "status": "none", "latest": null, "checked": now_ms() })),
                Some(r) => {
                    let assets = r["assets"].as_array().cloned().unwrap_or_default();
                    // Always the portable zip when the release has one: it
                    // replaces only the program files, so ps5assets and the
                    // user's data are never touched (the setup would
                    // overwrite ps5assets with the release's copy).
                    let zip_re = regex::Regex::new(r"(?i)win.*\.zip$").unwrap();
                    let setup_re = regex::Regex::new(r"(?i)setup.*\.exe$").unwrap();
                    let asset = assets.iter().find(|a| zip_re.is_match(a["name"].as_str().unwrap_or(""))).or_else(|| assets.iter().find(|a| setup_re.is_match(a["name"].as_str().unwrap_or(""))));
                    let yml = assets.iter().find(|a| a["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case("latest.yml")));
                    let tag = r["tag_name"].as_str().unwrap_or("");
                    // What's New must say what changed: when the release
                    // body is empty or the old generic fallback, the notes
                    // generated with the build ride in latest.yml.
                    let mut notes = plain_notes(r["body"].as_str().unwrap_or(""));
                    if generic_notes(&notes) {
                        if let Some(url) = yml.and_then(|y| y["browser_download_url"].as_str()) {
                            if let Ok(res) = crate::metadata::client().get(url).timeout(Duration::from_secs(15)).send().await {
                                if res.status().is_success() {
                                    if let Ok(text) = res.text().await {
                                        if let Some(real) = yml_release_notes(&text) {
                                            notes = plain_notes(&real);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    set(
                        app,
                        json!({
                            "status": "available",
                            "checked": now_ms(),
                            "installable": kind() != Kind::None && asset.is_some(),
                            "latest": {
                                "version": tag.strip_prefix('v').unwrap_or(tag),
                                "display": display_version(tag),
                                "tag": tag,
                                "name": r["name"].as_str().filter(|n| !n.is_empty()).unwrap_or(tag),
                                "notes": notes,
                                "url": r["html_url"].as_str().map(str::to_string).unwrap_or_else(page),
                                "published": r["published_at"],
                                "size": asset.map(|a| a["size"].clone()).unwrap_or(json!(0)),
                                "asset": asset.map(|a| json!({ "name": a["name"], "url": a["browser_download_url"], "size": a["size"] })),
                                "yml": yml.map(|y| y["browser_download_url"].clone()),
                            },
                        }),
                    );
                }
            }
        }
        Err(e) => set(app, json!({ "status": "error", "error": e })),
    }
    public_state(app)
}

/// The SHA-512 (base64) latest.yml gives for the setup, if the release has it.
async fn expected_hash(l: &Value) -> Option<String> {
    let url = l["yml"].as_str()?;
    let res = crate::metadata::client().get(url).timeout(Duration::from_secs(15)).send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let text = res.text().await.ok()?;
    let raw = l["asset"]["name"].as_str().unwrap_or("");
    let name = regex::escape(raw);
    // The entry under files: whose url is this file, else (for the setup) the
    // top-level sha512 (electron-builder's own latest.yml lists only the setup).
    let entry = regex::Regex::new(&format!(r"url:\s*{name}\s*\n\s*sha512:\s*(\S+)")).ok()?.captures(&text).map(|c| c[1].to_string());
    if entry.is_some() || raw.to_lowercase().ends_with(".zip") {
        return entry;
    }
    regex::Regex::new(r"(?m)^sha512:\s*(\S+)").unwrap().captures(&text).map(|c| c[1].to_string())
}

/// Unpack the portable zip next to it (Windows' tar, else PowerShell).
async fn unpack(zip: &std::path::Path, to: &std::path::Path) -> Result<(), String> {
    let _ = tokio::fs::remove_dir_all(to).await;
    tokio::fs::create_dir_all(to).await.map_err(|e| e.to_string())?;
    let windir = PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into()));
    let tar = windir.join("System32").join("tar.exe");
    let ok = if tar.exists() {
        tokio::process::Command::new(tar).arg("-xf").arg(zip).arg("-C").arg(to).creation_flags(0x0800_0000).status().await.is_ok_and(|s| s.success())
    } else {
        let q = |p: &std::path::Path| format!("'{}'", p.to_string_lossy().replace('\'', "''"));
        tokio::process::Command::new(windir.join("System32").join("WindowsPowerShell").join("v1.0").join("powershell.exe"))
            .args(["-NoProfile", "-NonInteractive", "-Command", &format!("Expand-Archive -LiteralPath {} -DestinationPath {} -Force", q(zip), q(to))])
            .creation_flags(0x0800_0000)
            .status()
            .await
            .is_ok_and(|s| s.success())
    };
    if !ok || !to.join(EXE).exists() {
        return Err("The update couldn’t be unpacked. Try again.".into());
    }
    Ok(())
}

/// The launcher's file name in the zip.
const EXE: &str = "PS5 Game Launcher.exe";

/// Download the setup (with progress) and check it.
pub async fn download(app: &AppHandle) -> Result<Value, String> {
    if game_running(app) {
        set(app, json!({ "status": "error", "error": "Close the game first: updates never run while a game is running." }));
        return Ok(public_state(app));
    }
    let _guard = match up(app).busy.try_lock() {
        Ok(g) => g,
        Err(_) => return Ok(public_state(app)),
    };
    let st = public_state(app);
    let l = st["latest"].clone();
    if l.is_null() {
        return Err("Check for updates first.".into());
    }
    if st["installable"] != true || l["asset"].is_null() {
        crate::winapi::open_external(l["url"].as_str().map(str::to_string).unwrap_or_else(page).as_str());
        return Ok(public_state(app));
    }
    if st["status"] == "downloading" || st["status"] == "ready" {
        return Ok(public_state(app));
    }
    let dir = std::env::temp_dir().join("PS5GameLauncher-update");
    let raw_name = l["asset"]["name"].as_str().unwrap_or("setup.exe");
    let safe_name = crate::util::basename(raw_name);
    let file = dir.join(if safe_name.is_empty() { "setup.exe" } else { &safe_name });
    set(app, json!({ "status": "downloading", "progress": 0, "error": null }));
    let r: Result<bool, String> = async {
        tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
        let mut res = crate::metadata::client().get(l["asset"]["url"].as_str().unwrap_or("")).timeout(Duration::from_secs(600)).send().await.map_err(|e| e.to_string())?;
        if !res.status().is_success() {
            return Err(format!("The download failed ({}).", res.status().as_u16()));
        }
        let total = res.content_length().map(|n| n as f64).unwrap_or_else(|| crate::util::num(&l["asset"]["size"]));
        let mut hash = Sha512::new();
        let mut out = tokio::fs::File::create(&file).await.map_err(|e| e.to_string())?;
        let (mut done, mut shown) = (0f64, 0f64);
        while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
            hash.update(&chunk);
            tokio::io::AsyncWriteExt::write_all(&mut out, &chunk).await.map_err(|e| e.to_string())?;
            done += chunk.len() as f64;
            let p = if total > 0.0 { done / total } else { 0.0 };
            if p - shown >= 0.01 {
                shown = p;
                set(app, json!({ "progress": p }));
            }
        }
        tokio::io::AsyncWriteExt::flush(&mut out).await.map_err(|e| e.to_string())?;
        drop(out);
        let want = expected_hash(&l).await;
        if want.is_none() {
            // No checksum published: never install an unverified download.
            let _ = tokio::fs::remove_file(&file).await;
            return Err("The release has no checksum (latest.yml), so the update was not installed.".into());
        }
        if let Some(w) = &want {
            if base64::engine::general_purpose::STANDARD.encode(hash.finalize()) != *w {
                let _ = tokio::fs::remove_file(&file).await;
                return Err("The download doesn’t match the release (its checksum differs). Try again.".into());
            }
        }
        Ok(want.is_some())
    }
    .await;
    match r {
        Ok(verified) => {
            // Zip: unpacked now, so installing is only the copy.
            let ready = if file.extension().is_some_and(|e| e.eq_ignore_ascii_case("zip")) {
                let to = dir.join("portable");
                match unpack(&file, &to).await {
                    Ok(()) => {
                        let _ = tokio::fs::remove_file(&file).await;
                        Ok(to)
                    }
                    Err(e) => Err(e),
                }
            } else {
                Ok(file)
            };
            match ready {
                Ok(path) => {
                    *up(app).file.lock().unwrap() = Some(path);
                    set(app, json!({ "status": "ready", "progress": 1, "verified": verified }));
                }
                Err(e) => set(app, json!({ "status": "error", "error": e })),
            }
        }
        Err(e) => set(app, json!({ "status": "error", "error": e })),
    }
    Ok(public_state(app))
}

/// Install: a hidden PowerShell does the work. Portable: it swaps the files
/// by renaming the old ones aside while this launcher keeps running (so the
/// shell never relaunches the home app mid-swap), then closes this launcher
/// and starts the new one; this launcher only watches install-result.json
/// and shows the reason if the swap fails. Setup: it waits for the launcher
/// and its helper to exit, then runs the setup silently.
pub fn install(app: &AppHandle) -> Result<Value, String> {
    if game_running(app) {
        return Err("Close the game first: updates never run while a game is running.".into());
    }
    let file = up(app).file.lock().unwrap().clone().filter(|f| f.exists());
    let Some(file) = file.filter(|_| public_state(app)["status"] == "ready") else { return Err("Download the update first.".into()) };
    let version = public_state(app)["latest"]["version"].as_str().unwrap_or("").to_string();
    set(app, json!({ "status": "installing", "installError": null }));
    let _ = std::fs::create_dir_all(update_dir());
    let _ = std::fs::remove_file(update_dir().join("install-result.json"));
    let q = ps_quote;
    let portable = file.is_dir();
    let script = if portable {
        let dir = exe_dir().ok_or("The launcher's folder isn't known.")?;
        // Started as it was (e.g. with --user-data-dir). Start-Process
        // doesn't quote arguments itself.
        let args: Vec<String> = std::env::args().skip(1).map(|a| q(&if a.contains(' ') { format!("\"{a}\"") } else { a })).collect();
        let with = if args.is_empty() { String::new() } else { format!(" -ArgumentList {}", args.join(",")) };
        portable_script(&file.to_string_lossy(), &dir.to_string_lossy(), &version, &with)
    } else {
        format!(
            "Wait-Process -Id {} -Timeout 60 -ErrorAction SilentlyContinue\r\nWait-Process -Name syshelper -Timeout 15 -ErrorAction SilentlyContinue\r\nStart-Sleep -Milliseconds 500\r\nStart-Process -FilePath {} -ArgumentList '/S','--updated','--force-run'",
            std::process::id(),
            q(&file.to_string_lossy())
        )
    };
    // As a script file next to the download, with a log of its run
    // (install.log there) for when an update doesn't come through.
    let work = update_dir();
    let ps1 = work.join("install.ps1");
    let log = work.join("install.log");
    let body = format!("Start-Transcript -Path {} -Force | Out-Null\r\ntry {{\r\n{}\r\n}} finally {{ Stop-Transcript | Out-Null }}\r\n", q(&log.to_string_lossy()), script);
    // (UTF-8 with a BOM, so Windows PowerShell reads non-English folder names right.)
    std::fs::write(&ps1, [b"\xEF\xBB\xBF".as_slice(), body.as_bytes()].concat()).map_err(|e| e.to_string())?;
    let ps = PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into())).join("System32").join("WindowsPowerShell").join("v1.0").join("powershell.exe");
    // A hidden console of its own (CREATE_NO_WINDOW), its own process group,
    // and out of any job the launcher is in (it must outlive the launcher).
    // Not DETACHED_PROCESS: PowerShell started without a console exited
    // without running a line on Windows 11 26200 (main/updater.js did that).
    use std::os::windows::process::CommandExt;
    const NO_WINDOW: u32 = 0x0800_0000;
    const NEW_GROUP: u32 = 0x0000_0200;
    const BREAKAWAY: u32 = 0x0100_0000;
    let start = |flags: u32| {
        std::process::Command::new(&ps)
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File"])
            .arg(&ps1)
            .creation_flags(flags)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
    };
    // (A job that doesn't allow breaking away refuses the first.)
    start(NO_WINDOW | NEW_GROUP | BREAKAWAY).or_else(|_| start(NO_WINDOW | NEW_GROUP)).map_err(|e| e.to_string())?;
    let app = app.clone();
    if !portable {
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            crate::games::quit(&app);
        });
        return Ok(json!(true));
    }
    // Portable: do NOT quit first — quitting is what makes the shell
    // relaunch the home app into the swap. The script renames the old files
    // aside under this running launcher, verifies the new ones, then closes
    // this launcher and starts the new one. Watch its result: a failure is
    // shown here (status back to ready, so it can be tried again), and if
    // the swap succeeded but this copy is somehow still alive a minute
    // later, quit so the new version (already in place) can start.
    tauri::async_runtime::spawn(async move {
        let mut ok_for = 0u32;
        for _ in 0..900 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let result = std::fs::read_to_string(update_dir().join("install-result.json"))
                .ok()
                .and_then(|t| serde_json::from_str::<Value>(&t).ok());
            match result {
                Some(r) if r["ok"] == false => {
                    set(&app, json!({ "status": "ready", "installError": install_error() }));
                    send(&app, "notify", json!({ "title": "Update failed", "body": "PS5 Game Launcher could not be installed. See Settings \u{203a} System \u{203a} Software Update.", "icon": "download", "kind": "system", "template": "A" }));
                    return;
                }
                Some(r) if r["ok"] == true => {
                    ok_for += 1;
                    if ok_for >= 60 {
                        crate::games::quit(&app);
                        return;
                    }
                }
                _ => {}
            }
        }
        set(
            &app,
            json!({
                "status": "ready",
                "installError": {
                    "version": version,
                    "display": display_version(&version),
                    "reason": "timeout",
                    "log": update_dir().join("install.log").to_string_lossy().to_string(),
                },
            }),
        );
    });
    Ok(json!(true))
}

#[cfg(test)]
mod display_tests {
    use super::{display_version, generic_notes, plain_notes, portable_script, yml_release_notes};

    #[test]
    fn our_numbering_is_shown() {
        assert_eq!(display_version("2.25.0"), "V25");
        assert_eq!(display_version("v2.26.0"), "V26");
        assert_eq!(display_version("2.0.1"), "2.0.1");
    }

    #[test]
    fn generic_notes_are_recognised() {
        assert!(generic_notes(""));
        assert!(generic_notes("Versão V26 do nosso launcher."));
        assert!(!generic_notes("Novidades da V27\n• Notas de verdade"));
    }

    #[test]
    fn portable_swap_is_verified_and_reports_failure() {
        let script = portable_script("C:\\Temp\\portable", "C:\\Games\\PS5 Game Launcher", "2.29.0", "");
        assert!(script.contains("Get-FileHash"));
        assert!(script.contains("install-result.json"));
        assert!(script.contains("Write-Result $false 'locked'") || script.contains("'locked'"));
        assert!(script.contains("/XD ps5assets artwork"));
        // V29: rename-aside while the old launcher runs, close only after
        // the new exe is in place — never wait for it to exit first, which
        // is what let AnyFSE relaunch it into the swap.
        assert!(script.contains(".old-$stamp"));
        assert!(script.contains("Move-Item"));
        assert!(script.contains("CloseMainWindow"));
        assert!(!script.contains("Wait-Process -Id $pidOld -Timeout 60"));
    }

    #[test]
    fn notes_come_out_of_latest_yml() {
        let yml = "version: 2.27.0\npath: x.zip\nsha512: abc\nreleaseNotes: |-\n  ## Novidades da V27\n\n  - **Notas**: de verdade\n";
        let notes = yml_release_notes(yml).unwrap();
        assert_eq!(plain_notes(&notes), "Novidades da V27\n\n• Notas: de verdade");
        assert!(yml_release_notes("version: 2.26.0\n").is_none());
    }
}
