//! "Close stores" (quick menu): the same sequence as the tested
//! Fechar-Steam-e-Epic.bat. Steam is asked to shut down gracefully through
//! its own executable (read from HKCU\Software\Valve\Steam\SteamExe);
//! Epic, Ubisoft Connect and the EA App are asked to close with taskkill,
//! given a few seconds, and only what is still running is forced. Only the
//! store clients named here are touched: never the launcher, never a game.

use serde_json::{json, Value};
use std::{os::windows::process::CommandExt, path::Path, process::{Command, Stdio}, time::Duration};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// Asked to close first, then forced only if still running after the wait.
const GRACEFUL: [&str; 6] = [
    "EpicGamesLauncher.exe",
    "UbisoftConnect.exe",
    "upc.exe",
    "EADesktop.exe",
    "EALauncher.exe",
    // Steam's fallback when its registry entry is missing (see below).
    "steam.exe",
];
const FORCE: [&str; 7] = [
    "EpicGamesLauncher.exe",
    "EpicWebHelper.exe",
    "UbisoftConnect.exe",
    "upc.exe",
    "UplayWebCore.exe",
    "EADesktop.exe",
    "EALauncher.exe",
];

fn run_hidden(cmd: &str, args: &[&str]) -> bool {
    Command::new(cmd)
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn taskkill(image: &str, force: bool) -> bool {
    if force {
        run_hidden("taskkill", &["/F", "/IM", image])
    } else {
        run_hidden("taskkill", &["/IM", image])
    }
}

fn process_running(image: &str) -> bool {
    Command::new("tasklist")
        .args(["/FI", &format!("IMAGENAME eq {image}"), "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .is_ok_and(|out| {
            String::from_utf8_lossy(&out.stdout)
                .to_ascii_lowercase()
                .contains(&image.to_ascii_lowercase())
        })
}

fn steam_exe() -> Option<String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Valve\Steam")
        .and_then(|k| k.get_value::<String, _>("SteamExe"))
        .ok()
        .filter(|p| Path::new(p).exists())
}

/// Close Steam, Epic, Ubisoft Connect and the EA App. Runs on a blocking
/// thread (the graceful wait is a few seconds); the quick menu stays usable.
pub async fn close_stores() -> Value {
    tauri::async_runtime::spawn_blocking(|| {
        // Steam first, the graceful way, as in the .bat ("%STEAM_EXE%"
        // -shutdown), but only when Steam is already running: with Steam
        // closed, that command starts it instead of closing anything. It is
        // only started, not waited on, so a Steam dialog cannot hold up
        // closing the other stores. Without the registry entry, taskkill
        // without /F is the fallback the .bat used.
        let steam_running = process_running("steam.exe");
        let steam = steam_exe();
        let steam_asked = match &steam {
            Some(exe) if steam_running => Command::new(exe)
                .arg("-shutdown")
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .is_ok(),
            _ => false,
        };
        for image in GRACEFUL {
            if image == "steam.exe" && (steam_asked || !steam_running) {
                continue;
            }
            taskkill(image, false);
        }
        std::thread::sleep(Duration::from_secs(3));
        let mut forced = Vec::new();
        for image in FORCE {
            if taskkill(image, true) {
                forced.push(image);
            }
        }
        json!({ "ok": true, "steamShutdown": steam_asked, "forced": forced })
    })
    .await
    .unwrap_or_else(|_| json!({ "ok": false }))
}
