//! "Close stores" (quick menu) and the optional "close unused stores when a
//! game starts" setting. Steam is asked to shut down gracefully through its
//! own executable (read from HKCU\Software\Valve\Steam\SteamExe), but only
//! when it is already running: with Steam closed, `-shutdown` would start it.
//! Epic, Ubisoft Connect and the EA App are asked to close with taskkill,
//! given a few seconds, and only what is still running is forced. Only the
//! store clients named here are touched: never the launcher, never a game.
//! The result's `wasOpen` names the stores that were really open before
//! closing (one tasklist snapshot), so the message can name only those.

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

    /// Every process that means this store is open (its client or a helper
    /// that only runs with it), for reporting which stores were really open
    /// before closing. Detection only: closing still uses graceful/force.
    fn processes(self) -> &'static [&'static str] {
        match self {
            Self::Steam => &["steam.exe"],
            Self::Epic => &["EpicGamesLauncher.exe", "EpicWebHelper.exe"],
            Self::Ubisoft => &["UbisoftConnect.exe", "upc.exe", "UplayWebCore.exe"],
            Self::Ea => &["EADesktop.exe", "EALauncher.exe"],
        }
    }
}

const ALL_STORES: [Store; 4] = [Store::Steam, Store::Epic, Store::Ubisoft, Store::Ea];

/// Process-name families of the store clients (lowercase stems, no `.exe`):
/// a store's window can belong to a helper process while the monitor (or
/// the quick menu's previous-foreground record) holds the main client's
/// pid — Epic's window is often EpicWebHelper's, Steam's is
/// steamwebhelper's. Focus code treats any two names in one row as the
/// same app. Wider than `Store::processes` on purpose (steamwebhelper
/// alone does not prove Steam is open for "close stores", but its window
/// is still Steam's window for focus purposes).
const STORE_FAMILIES: &[&[&str]] = &[
    &["steam", "steamwebhelper"],
    &["epicgameslauncher", "epicwebhelper"],
    &["ubisoftconnect", "upc", "uplaywebcore"],
    &["eadesktop", "ealauncher"],
];

/// Normalize a process name or exe file name to a lowercase stem.
pub(crate) fn proc_stem(name: &str) -> String {
    let base = name.rsplit(['\\', '/']).next().unwrap_or(name).trim();
    base.strip_suffix(".exe").or_else(|| base.strip_suffix(".EXE")).unwrap_or(base).to_ascii_lowercase()
}

/// The known store family `name` belongs to (its process stems), if any.
pub(crate) fn store_family(name: &str) -> Option<&'static [&'static str]> {
    let stem = proc_stem(name);
    STORE_FAMILIES.iter().copied().find(|fam| fam.contains(&stem.as_str()))
}

/// Two process names are the same store client (main process or helper).
pub(crate) fn same_store_family(a: &str, b: &str) -> bool {
    match (store_family(a), store_family(b)) {
        (Some(fa), Some(fb)) => std::ptr::eq(fa, fb),
        _ => false,
    }
}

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

/// One `tasklist` for every store at once, lowercased. None when it fails:
/// then wasOpen is null (the message stays generic rather than claiming no
/// store was open) and Steam is not asked to shut down — the same safe
/// answer the old per-process check gave on failure.
fn running_tasklist() -> Option<String> {
    Command::new("tasklist")
        .arg("/NH")
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).to_ascii_lowercase())
}

/// Was this store open in that tasklist snapshot? The image name starts its
/// line, so a lookalike ("notsteam.exe") never counts as the store.
fn store_was_open(store: Store, tasklist: &str) -> bool {
    tasklist.lines().any(|line| {
        let line = line.trim_start();
        store.processes().iter().any(|image| {
            let image = image.to_ascii_lowercase();
            line.strip_prefix(&image)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(char::is_whitespace))
        })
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

    // Which of them are really open, before anything is closed, so the
    // quick menu can name only those (wasOpen). One tasklist, no polling.
    let was_open: Option<Vec<Store>> = running_tasklist().map(|tasklist| {
        closing
            .iter()
            .copied()
            .filter(|store| store_was_open(*store, &tasklist))
            .collect()
    });

    // Steam first, the graceful way ("%STEAM_EXE%" -shutdown), but only when
    // Steam is already running. It is only started, not waited on, so a Steam
    // dialog cannot hold up closing the other stores.
    let mut steam_asked = false;
    if was_open.as_ref().is_some_and(|open| open.contains(&Store::Steam)) {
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
        // The ones that were really open before closing, in store order
        // (null when the tasklist snapshot failed).
        "wasOpen": was_open.map(|open| open.iter().map(|store| store.name()).collect::<Vec<_>>()),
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
    fn was_open_reads_the_tasklist_snapshot() {
        // As `tasklist /NH` prints it (lowercased by running_tasklist).
        let list = "steam.exe                     1234 console                    1    100.000 k\n\
                    epicwebhelper.exe             2345 console                    1     50.000 k\n\
                    explorer.exe                  3456 console                    1    80.000 k\n";
        assert!(store_was_open(Store::Steam, list));
        // A helper alone still means its store was open.
        assert!(store_was_open(Store::Epic, list));
        assert!(!store_was_open(Store::Ubisoft, list));
        assert!(!store_was_open(Store::Ea, list));
        // A lookalike image name is not the store.
        assert!(!store_was_open(Store::Steam, "notsteam.exe  1 console  1  1 k\n"));
        // An empty snapshot reports nothing open.
        for store in ALL_STORES {
            assert!(!store_was_open(store, ""));
        }
    }

    #[test]
    fn store_families_match_helpers_not_other_stores() {
        assert!(same_store_family("EpicGamesLauncher.exe", "epicwebhelper"));
        assert!(same_store_family("steam", "SteamWebHelper.exe"));
        assert!(same_store_family(r"C:\Program Files\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe", "EpicWebHelper"));
        assert!(!same_store_family("EpicGamesLauncher", "steamwebhelper"));
        assert!(!same_store_family("explorer", "EpicWebHelper"));
        assert!(!same_store_family("", ""));
        assert_eq!(store_family("upc.exe"), Some(&["ubisoftconnect", "upc", "uplaywebcore"][..]));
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
