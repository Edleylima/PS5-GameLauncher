//! Performance Mode (Settings › System › Performance): free a weak
//! processor for the game in front. Closing the other stores is the
//! renderer's existing close-unused-stores path; this module owns the
//! parts that must follow the running game and be put back afterwards:
//! high process priority and the High performance power plan, plus
//! pausing downloads before a launch (prepare).
//!
//! Everything is best effort and reversible: a failure never stops a
//! game opening, Apps-tab tools are never touched (the monitor's current
//! game is never an app), and the previous power plan is remembered in
//! settings so even a crash leaves a way back on the next start.

use crate::util::truthy;
use crate::{games, launcher, library, overlay, setting, steamdownloads};
use serde_json::{json, Value};
use std::{
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    sync::Mutex,
};
use tauri::AppHandle;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// Windows' built-in High performance scheme.
const HIGH_PERFORMANCE: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";

#[derive(Default)]
struct Inner {
    /// The game process currently given high priority by us.
    high_pid: Option<u32>,
    /// We switched the power plan (and owe the previous one back).
    power_active: bool,
    /// This game already decided the power plan (ours, or the user's own
    /// High performance, or powercfg unavailable): do not ask again
    /// until the game closes.
    power_settled: bool,
    /// Downloads we paused for the game in front (Steam appids and
    /// Legendary app names), owed a resume when the game closes.
    paused_steam: Vec<String>,
    paused_legendary: Vec<String>,
    resuming: bool,
}

#[derive(Default)]
pub struct PerformanceState {
    inner: Mutex<Inner>,
    reconcile_lock: tokio::sync::Mutex<()>,
}

/// Performance Mode and one of its parts (parts default on).
pub fn part(app: &AppHandle, key: &str) -> bool {
    truthy(&setting(app, "performanceMode")) && setting(app, key) != false
}

/// Before a game opens: pause the downloads that can be paused. Steam
/// downloads go through their manifests in one Steam restart (never
/// while a game runs); downloads running through the launcher
/// (Legendary) pause in place. The Epic Games Launcher cannot be paused
/// from outside, so nothing here promises it: the renderer keeps Epic
/// open while it downloads. The game being opened is never paused.
pub async fn prepare(app: &AppHandle, game_id: &str) -> Value {
    // Either Performance Mode's part, or the standalone Games option
    // "Pause Downloads While Playing" (which also resumes afterwards).
    let standalone = truthy(&setting(app, "pauseDownloadsWhilePlaying"));
    if !(standalone || part(app, "performancePauseDownloads")) || !launcher(app).monitor.is_empty() {
        return json!({ "pausedSteamDownloads": false, "pausedLauncherDownloads": 0 });
    }
    let game = library::find(app, game_id);
    if game.as_ref().is_some_and(crate::monitor::is_app_entry) {
        return json!({ "pausedSteamDownloads": false, "pausedLauncherDownloads": 0 });
    }
    let exclude_appid = game.as_ref().map(|g| crate::util::js_str(&g["steamAppId"])).unwrap_or_default();
    // Legendary first: it is instant, Steam's restart is the slow part.
    let mut paused_launcher = 0;
    let mut paused_legendary: Vec<String> = Vec::new();
    for item in steamdownloads::public_state(app)["items"].as_array().cloned().unwrap_or_default() {
        let active = matches!(item["status"].as_str(), Some("starting" | "queued" | "downloading" | "installing"));
        let Some(app_name) = item["appid"].as_str().and_then(|a| a.strip_prefix("legendary:")) else { continue };
        if active && item["gameId"].as_str() != Some(game_id) && crate::legendary::control(app, app_name, "pause").is_ok() {
            paused_launcher += 1;
            paused_legendary.push(app_name.to_string());
        }
    }
    let paused_appids = steamdownloads::pause_active(app, &exclude_appid).await;
    let paused_steam = !paused_appids.is_empty();
    if standalone {
        // Only what we paused is resumed later; a download the user had
        // already paused by hand stays paused.
        let l = launcher(app);
        let mut i = l.performance.inner.lock().unwrap();
        i.paused_steam = paused_appids;
        i.paused_legendary = paused_legendary;
    }
    crate::debug::note("performancePrepare", json!({ "game": game_id, "pausedSteamDownloads": paused_steam, "pausedLauncherDownloads": paused_launcher }));
    json!({ "pausedSteamDownloads": paused_steam, "pausedLauncherDownloads": paused_launcher })
}

/// The game that should hold high priority right now, if any: Performance
/// Mode on, a real game in front (launcher behind it, no menu over it),
/// not already slowed down behind the launcher, and no anti-cheat files
/// (those processes are left alone, as with pausing).
fn want_high(app: &AppHandle) -> Option<u32> {
    if !part(app, "performanceHighPriority") || games::launcher_in_front(app) || overlay::visible(app) || overlay::toast_shown(app) {
        return None;
    }
    let (id, running) = launcher(app).monitor.current()?;
    if games::eco_pid(app) == Some(running.pid) || launcher(app).monitor.has_anti_cheat(&id) {
        return None;
    }
    Some(running.pid)
}

fn want_power(app: &AppHandle) -> bool {
    part(app, "performancePowerPlan") && launcher(app).monitor.has_game()
}

/// Follow the running game: called when the running list, the focus, the
/// menu or the settings change. Transitions only; steady state costs
/// nothing and nothing polls.
pub fn reconcile(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let l = launcher(&app);
        let _one = l.performance.reconcile_lock.lock().await;
        // Pause Downloads While Playing: the game closed, give the
        // downloads we paused back (Steam via its resume route,
        // Legendary in place). Epic cannot be paused from outside, so
        // nothing of Epic's is ever in these lists.
        if l.monitor.is_empty() && truthy(&setting(&app, "pauseDownloadsWhilePlaying")) {
            let (steam, legendary) = {
                let mut i = l.performance.inner.lock().unwrap();
                if i.resuming || (i.paused_steam.is_empty() && i.paused_legendary.is_empty()) {
                    (Vec::new(), Vec::new())
                } else {
                    i.resuming = true;
                    (std::mem::take(&mut i.paused_steam), std::mem::take(&mut i.paused_legendary))
                }
            };
            if !steam.is_empty() || !legendary.is_empty() {
                for name in &legendary {
                    let _ = crate::legendary::control(&app, name, "resume");
                }
                for appid in &steam {
                    let _ = steamdownloads::update(&app, appid).await;
                }
                crate::debug::note("downloadsResumedAfterGame", json!({ "steam": steam, "legendary": legendary }));
                l.performance.inner.lock().unwrap().resuming = false;
            }
        }
        // Priority first: it is the part the player feels.
        let want = want_high(&app);
        let cur = l.performance.inner.lock().unwrap().high_pid;
        if cur != want {
            if let Some(pid) = cur {
                // Giving high priority back must not undo efficiency mode
                // when the game just went behind the launcher: ask for
                // exactly the state that should remain.
                let eco = games::eco_pid(&app) == Some(pid);
                let _ = l.system.request("procQos", json!({ "pids": [pid], "eco": eco, "lower": eco, "game": true, "high": false }), 3000).await;
            }
            if let Some(pid) = want {
                let _ = l.system.request("procQos", json!({ "pids": [pid], "eco": false, "lower": false, "game": true, "high": true }), 3000).await;
            }
            l.performance.inner.lock().unwrap().high_pid = want;
            crate::debug::note("performancePriority", json!({ "pid": want }));
        }
        // Power plan on a blocking thread: powercfg is quick, but it is
        // still a process start and never belongs on an async worker.
        let want = want_power(&app);
        let (active, settled) = {
            let i = l.performance.inner.lock().unwrap();
            (i.power_active, i.power_settled)
        };
        // A remembered plan with no game running is owed back even when
        // this session never switched it (the launcher crashed last time).
        let owed = !want && previous_plan(&app).is_some();
        if (want && !active && !settled) || (!want && (active || owed)) {
            let a = app.clone();
            let done = tauri::async_runtime::spawn_blocking(move || if want { activate_power(&a) } else { restore_power(&a) }).await.unwrap_or(false);
            let mut i = l.performance.inner.lock().unwrap();
            if want {
                i.power_active = done;
                i.power_settled = true;
            } else if done {
                i.power_active = false;
                i.power_settled = false;
            }
        }
    });
}

/// The launcher is going away: give the power plan back now (priority is
/// given back by the helper when it exits, like efficiency mode).
pub fn restore_power_now(app: &AppHandle) {
    if launcher(app).performance.inner.lock().unwrap().power_active || previous_plan(app).is_some() {
        restore_power(app);
        launcher(app).performance.inner.lock().unwrap().power_active = false;
    }
}

fn valid_guid(s: &str) -> bool {
    let parts: Vec<&str> = s.split('-').collect();
    parts.len() == 5
        && [8, 4, 4, 4, 12].iter().zip(&parts).all(|(len, part)| part.len() == *len && part.chars().all(|c| c.is_ascii_hexdigit()))
}

/// The scheme GUID in `powercfg /getactivescheme` output, whatever the
/// Windows language: the first GUID-shaped token.
fn parse_active_scheme(output: &str) -> Option<String> {
    output
        .split(|c: char| !(c.is_ascii_hexdigit() || c == '-'))
        .find(|token| valid_guid(token))
        .map(|token| token.to_ascii_lowercase())
}

fn powercfg(args: &[&str]) -> Option<String> {
    let out = Command::new("powercfg")
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).to_string())
}

fn active_scheme() -> Option<String> {
    parse_active_scheme(&powercfg(&["/getactivescheme"])?)
}

fn previous_plan(app: &AppHandle) -> Option<String> {
    setting(app, "performancePreviousPowerPlan").as_str().filter(|s| valid_guid(s)).map(|s| s.to_ascii_lowercase())
}

fn remember_previous(app: &AppHandle, plan: Option<&str>) {
    let l = launcher(app);
    let mut s = l.settings.lock().unwrap();
    s.data["performancePreviousPowerPlan"] = plan.map(|p| json!(p)).unwrap_or(Value::Null);
    let _ = s.save();
}

/// Switch to High performance, remembering the plan in use. True when
/// the plan is ours to restore later; a PC already on High performance
/// by the user's own choice is left exactly as it is (false).
fn activate_power(app: &AppHandle) -> bool {
    let Some(current) = active_scheme() else { return false };
    if current == HIGH_PERFORMANCE {
        // Ours from an earlier session that never restored it (a crash):
        // the remembered plan is still owed back. The user's own choice
        // has nothing remembered and stays untouched.
        return previous_plan(app).is_some_and(|p| p != HIGH_PERFORMANCE);
    }
    remember_previous(app, Some(&current));
    if powercfg(&["/setactive", HIGH_PERFORMANCE]).is_some() {
        crate::debug::note("performancePower", json!({ "from": current, "to": HIGH_PERFORMANCE }));
        true
    } else {
        remember_previous(app, None);
        false
    }
}

/// Give the remembered plan back. If the user picked another plan while
/// playing, theirs wins and nothing is overridden. True when nothing is
/// owed any more.
fn restore_power(app: &AppHandle) -> bool {
    let Some(previous) = previous_plan(app) else { return true };
    if previous == HIGH_PERFORMANCE {
        remember_previous(app, None);
        return true;
    }
    match active_scheme() {
        Some(current) if current == HIGH_PERFORMANCE => {
            if powercfg(&["/setactive", &previous]).is_some() {
                crate::debug::note("performancePower", json!({ "from": HIGH_PERFORMANCE, "to": previous }));
                remember_previous(app, None);
                true
            } else {
                false // keep the memory: next start tries again
            }
        }
        Some(_) => {
            remember_previous(app, None); // the user changed it meanwhile
            true
        }
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn active_scheme_parses_any_language() {
        let en = "Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced)";
        assert_eq!(parse_active_scheme(en).as_deref(), Some("381b4222-f694-41f0-9685-ff5bb260df2e"));
        let pt = "GUID do Esquema de Energia: 8C5E7FDA-E8BF-4A96-9A85-A6E23A8C635C  (Alto desempenho)";
        assert_eq!(parse_active_scheme(pt).as_deref(), Some(HIGH_PERFORMANCE));
        assert_eq!(parse_active_scheme("no guid here"), None);
        assert!(valid_guid(HIGH_PERFORMANCE));
        assert!(!valid_guid("8c5e7fda-e8bf-4a96-9a85"));
        assert!(!valid_guid("not-a-guid-at-all-here-nope-nope"));
    }
}
