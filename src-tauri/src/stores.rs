//! "Close stores" (quick menu) and the optional "close unused stores when a
//! game starts" setting. Steam is asked to shut down gracefully through its
//! own executable (read from HKCU\Software\Valve\Steam\SteamExe), but only
//! when it is already running: with Steam closed, `-shutdown` would start it.
//! Epic, Ubisoft Connect and the EA App are asked to close with taskkill,
//! given a few seconds, and only what is still running is forced. Only the
//! store clients named here are touched: never the launcher, never a game.

use serde_json::{json, Value};
use std::{
    collections::HashSet,
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
enum Store {
    Steam,
    Epic,
    Ubisoft,
    Ea,
}

impl Store {
    fn from_name(name: &str) -> Option<Self> {
        match name {
            "steam" => Some(Self::Steam),
            "epic" => Some(Self::Epic),
            "ubisoft" => Some(Self::Ubisoft),
            "ea" => Some(Self::Ea),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Steam => "steam",
            Self::Epic => "epic",
            Self::Ubisoft => "ubisoft",
            Self::Ea => "ea",
        }
    }

    /// Processes asked to close first. Steam's graceful path is separate;
    /// `steam.exe` here is only the fallback when its registry entry is gone.
    fn graceful(self) -> &'static [&'static str] {
        match self {
            Self::Steam => &["steam.exe"],
            Self::Epic => &["EpicGamesLauncher.exe"],
            Self::Ubisoft => &["UbisoftConnect.exe", "upc.exe"],
            Self::Ea => &["EADesktop.exe", "EALauncher.exe"],
        }
    }

    /// Processes forced only if still running after the graceful wait.
    /// Steam is never forced.
    fn force(self) -> &'static [&'static str] {
        match self {
            Self::Steam => &[],
            Self::Epic => &["EpicGamesLauncher.exe", "EpicWebHelper.exe"],
            Self::Ubisoft => &["UbisoftConnect.exe", "upc.exe", "UplayWebCore.exe"],
            Self::Ea => &["EADesktop.exe", "EALauncher.exe"],
        }
    }
}

const ALL_STORES: [Store; 4] = [Store::Steam, Store::Epic, Store::Ubisoft, Store::Ea];

fn stores_to_close(keep: &HashSet<Store>) -> Vec<Store> {
    ALL_STORES.into_iter().filter(|store| !keep.contains(store)).collect()
}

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

fn close_blocking(keep: HashSet<Store>) -> Value {
    let closing = stores_to_close(&keep);

    // Steam first, the graceful way ("%STEAM_EXE%" -shutdown), but only when
    // Steam is already running. It is only started, not waited on, so a Steam
    // dialog cannot hold up closing the other stores.
    let mut steam_asked = false;
    if closing.contains(&Store::Steam) && process_running("steam.exe") {
        steam_asked = match steam_exe() {
            Some(exe) => Command::new(exe)
                .arg("-shutdown")
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .is_ok(),
            None => false,
        };
        if !steam_asked {
            taskkill("steam.exe", false);
        }
    }

    for store in &closing {
        if *store == Store::Steam {
            continue;
        }
        for image in store.graceful() {
            taskkill(image, false);
        }
    }

    // One short wait for every store together, on this blocking thread only.
    // Nothing polls or runs in the background after this returns.
    std::thread::sleep(Duration::from_secs(3));

    let mut forced = Vec::new();
    for store in &closing {
        for image in store.force() {
            if taskkill(image, true) {
                forced.push(*image);
            }
        }
    }

    json!({
        "ok": true,
        "steamShutdown": steam_asked,
        "kept": keep.iter().map(|store| store.name()).collect::<Vec<_>>(),
        "closed": closing.iter().map(|store| store.name()).collect::<Vec<_>>(),
        "forced": forced,
    })
}

/// Close every store (quick menu).
pub async fn close_stores() -> Value {
    tauri::async_runtime::spawn_blocking(|| close_blocking(HashSet::new()))
        .await
        .unwrap_or_else(|_| json!({ "ok": false }))
}

/// Close every store except the named ones (`steam`, `epic`, `ubisoft`,
/// `ea`). Unknown names are ignored; the renderer decides what to preserve
/// (the launched game's store and stores with a known active download).
pub async fn close_stores_except(keep: &[String]) -> Value {
    let keep: HashSet<Store> = keep.iter().filter_map(|name| Store::from_name(name)).collect();
    tauri::async_runtime::spawn_blocking(move || close_blocking(keep))
        .await
        .unwrap_or_else(|_| json!({ "ok": false }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_launched_games_store_and_protected_downloads() {
        let keep: HashSet<Store> = [Store::Steam, Store::Epic].into_iter().collect();
        assert_eq!(stores_to_close(&keep), vec![Store::Ubisoft, Store::Ea]);
        assert_eq!(stores_to_close(&HashSet::new()), ALL_STORES.to_vec());
        let keep_all: HashSet<Store> = ALL_STORES.into_iter().collect();
        assert!(stores_to_close(&keep_all).is_empty());
    }

    #[test]
    fn store_names_are_the_ipc_names() {
        for store in ALL_STORES {
            assert_eq!(Store::from_name(store.name()), Some(store));
        }
        assert_eq!(Store::from_name("xbox"), None);
        assert!(Store::Steam.force().is_empty(), "Steam is never forced");
    }
}
