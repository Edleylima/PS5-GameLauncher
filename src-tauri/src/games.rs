//! Running games, the counterpart of the launch / pause / sleep / close parts
//! of main/main.js: game:launch with the "Starting…" cover, continuing and
//! closing games, pausing a game while a menu is in front of it, the
//! launcher's in-game sleep, what happens when a game ends, and quitting.

use crate::util::{now_ms, send, truthy};
use crate::{controller, discord, emulators, launcher, library, monitor, overlay, performance, setting, steamdownloads, winapi};
use regex::Regex;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering},
        LazyLock, Mutex, OnceLock,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewWindow, WindowEvent};

#[derive(Default)]
pub struct GamesState {
    /// The game process suspended while a menu is in front, and the one being closed.
    paused_pid: Mutex<Option<u32>>,
    /// The game process in efficiency mode while the launcher is in front of it.
    eco_pid: Mutex<Option<u32>>,
    closing_pid: Mutex<Option<u32>>,
    pause_gen: AtomicU64,
    pause_lock: tokio::sync::Mutex<()>,
    /// The launch watch (whenGameShows): its token, the game, and when it
    /// exited while still starting.
    launch_watch: AtomicU64,
    launch_watch_id: Mutex<Option<String>>,
    launch_ended_at: AtomicI64,
    cover_on: AtomicBool,
    /// Game ids running at the last monitor change, so a game that just
    /// started (not one already running) can minimize Steam (V46).
    prev_running_games: Mutex<std::collections::HashSet<String>>,
    dl_cover: AtomicBool,
    /// In-game sleep (setSleep).
    asleep: AtomicBool,
    sleep_gen: AtomicU64,
    /// Last focus state the window events were sent for.
    main_focused: AtomicBool,
    last_playtime_refresh: AtomicI64,
    quitting: AtomicBool,
    /// The page was told the window is out of sight (update_occlusion), and
    /// the background re-check's turn.
    occluded: AtomicBool,
    occlusion_gen: AtomicU64,
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

pub fn hwnd_of(win: &WebviewWindow) -> isize {
    win.hwnd().map(|h| h.0 as isize).unwrap_or(0)
}

/// The launcher window's handle, kept once known: asking Tauri for it from
/// another thread waits for the main thread, which the window-event thread
/// must never do.
static MAIN_HWND: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

pub fn main_hwnd(app: &AppHandle) -> isize {
    let h = MAIN_HWND.load(Ordering::Relaxed);
    if h != 0 {
        return h;
    }
    main_window(app).map(|w| hwnd_of(&w)).unwrap_or(0)
}

/// win.isFocused(): the launcher window is the active window.
pub fn main_focused(app: &AppHandle) -> bool {
    let h = main_hwnd(app);
    h != 0 && winapi::foreground_hwnd() == h
}

pub fn main_minimized(app: &AppHandle) -> bool {
    winapi::is_iconic(main_hwnd(app))
}

/// launcherInFront(): visible, not minimized, focused.
pub fn launcher_in_front(app: &AppHandle) -> bool {
    let h = main_hwnd(app);
    h != 0 && winapi::is_visible(h) && !winapi::is_iconic(h) && winapi::foreground_hwnd() == h
}

pub fn is_fullscreen(app: &AppHandle) -> bool {
    main_window(app).is_some_and(|w| w.is_fullscreen().unwrap_or(false))
}

pub fn window_state(app: &AppHandle) -> Value {
    json!({
        "fullscreen": is_fullscreen(app),
        "focused": main_focused(app),
        "maximized": main_window(app).is_some_and(|w| w.is_maximized().unwrap_or(false)),
    })
}

fn push_state(app: &AppHandle) {
    send(app, "window:state", window_state(app));
}

/// isFullScreen() can lag the event on Windows, so re-check shortly after.
fn push_soon(app: &AppHandle) {
    push_state(app);
    for ms in [250u64, 800] {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            push_state(&app);
        });
    }
}

/* ---------------------------------------------------------------- */
/* The launcher window's events                                      */
/* ---------------------------------------------------------------- */

static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn watch_main_window(app: &AppHandle, win: &WebviewWindow) {
    let _ = APP.set(app.clone());
    MAIN_HWND.store(hwnd_of(win), Ordering::Relaxed);
    let a = app.clone();
    win.on_window_event(move |e| match e {
        WindowEvent::Resized(_) => push_soon(&a),
        WindowEvent::Destroyed => {
            // The overlay window keeps the app alive otherwise.
            overlay::destroy(&a);
            quit(&a);
        }
        _ => {}
    });
    // Focus and minimize: Windows' own events (no polling). Tauri's Focused
    // event misses the window coming back (WebView2's child window takes the focus).
    // The hook's thread only passes them on: handling them asks Tauri things
    // (window state), which waits for the main thread, and a hook thread that
    // stops pumping messages can hold up the windows the events come from.
    let (tx, rx) = std::sync::mpsc::channel::<(winapi::WinEvent, isize)>();
    let _ = WIN_EVENTS.set(Mutex::new(tx));
    std::thread::Builder::new()
        .name("win-events-work".into())
        .stack_size(256 * 1024)
        .spawn(move || {
            for (kind, hwnd) in rx {
                on_win_event(kind, hwnd);
            }
        })
        .ok();
    std::thread::Builder::new()
        .name("win-events".into())
        .stack_size(128 * 1024)
        .spawn(|| winapi::run_win_event_hook(pass_win_event))
        .ok();
    // Once more after start-up, whatever the hook saw (see recheck_focus).
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(2500));
        recheck_focus();
    });
}

static WIN_EVENTS: OnceLock<Mutex<std::sync::mpsc::Sender<(winapi::WinEvent, isize)>>> = OnceLock::new();

fn pass_win_event(kind: winapi::WinEvent, hwnd: isize) {
    if let Some(tx) = WIN_EVENTS.get() {
        let _ = tx.lock().unwrap().send((kind, hwnd));
    }
}

/// Look at the launcher's focus as Windows has it now, as if it had just
/// changed. The hook can miss the window's first activation; the focus it
/// then compared against stayed "not focused", so a game taking the
/// foreground later was no change: the page never heard it lost the focus,
/// and the menu music played on into the game's loading screen.
pub fn recheck_focus() {
    pass_win_event(winapi::WinEvent::Foreground, 0);
}

fn on_win_event(kind: winapi::WinEvent, hwnd: isize) {
    let Some(app) = APP.get() else { return };
    update_occlusion(app);
    match kind {
        winapi::WinEvent::Foreground => {
            let focused = main_focused(app);
            let changed = launcher(app).games.main_focused.swap(focused, Ordering::SeqCst) != focused;
            if focused {
                // Every time, not only on a change: coming back from a game
                // through the Xbox switcher can find the remembered state
                // already "focused" (the hook missed the way out), and then
                // nothing woke the page or gave it the keyboard/gamepad
                // focus — the launcher showed but the controller did not
                // move in it until a mouse click. on_focus is idempotent.
                on_focus(app);
            } else if changed {
                on_blur(app);
            }
        }
        winapi::WinEvent::MinimizeStart | winapi::WinEvent::MinimizeEnd => {
            if hwnd == main_hwnd(app) {
                // The event comes before the window counts as minimized (and a
                // minimized window can stay the foreground one).
                if matches!(kind, winapi::WinEvent::MinimizeStart) {
                    set_occluded(app, true);
                    watch_occlusion(app);
                } else {
                    set_occluded(app, false);
                }
                update_sleep(app);
            }
        }
    }
}

fn on_blur(app: &AppHandle) {
    crate::debug::note("focus", serde_json::json!({ "focused": false }));
    watch_occlusion(app);
    {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { controller::update_passthrough_mute(&app) });
    }
    push_state(app);
    schedule_pause(app);
    update_sleep(app);
}

fn on_focus(app: &AppHandle) {
    crate::debug::note("focus", serde_json::json!({ "focused": true }));
    set_occluded(app, false);
    set_sleep(app, false);
    // Said again even when the host thinks nothing changed: a page that
    // was suspended when sleep/occlusion last flipped can still believe
    // it is asleep behind the game, and then it neither polls the
    // controller nor animates. Both are idempotent on the page.
    crate::util::send_to(app, "main", "app:sleep", false);
    crate::util::send_to(app, "main", "window:occluded", false);
    // The window being foreground is not the page having input focus:
    // WebView2's child can sit unfocused after a switch back from a game,
    // and the controller (read by the page) stays dead until a click.
    if let Some(w) = main_window(app) {
        crate::webview2::focus_page(&w);
    }
    controller::update_passthrough_mute(app);
    push_state(app);
    schedule_pause(app);
    let g = &launcher(app).games;
    if now_ms() - g.last_playtime_refresh.load(Ordering::SeqCst) > 30000 {
        g.last_playtime_refresh.store(now_ms(), Ordering::SeqCst);
        let app = app.clone();
        tauri::async_runtime::spawn(async move { library::refresh_steam_playtime(&app).await });
    }
}

/* ---------------------------------------------------------------- */
/* Out of sight                                                      */
/* ---------------------------------------------------------------- */
// Electron's Chromium stops a page's animation frames while its window is
// minimized or covered by another one (a full-screen game), and the page
// reads as hidden. WebView2 leaves that to the app, and its own switch for it
// (the controller's IsVisible) takes the page's picture away too: coming back
// showed black until the page drew again. So the launcher decides it the way
// Chromium does (winapi::covers) and tells the page, whose bridge holds its
// animation frames and reports it hidden; the picture stays.

pub fn update_occlusion(app: &AppHandle) {
    let h = main_hwnd(app);
    if h == 0 {
        return;
    }
    let out = !winapi::is_visible(h) || winapi::is_iconic(h) || winapi::covers(winapi::foreground_hwnd(), h);
    if launcher(app).games.occluded.load(Ordering::SeqCst) != out {
        set_occluded(app, out);
    }
}

pub fn set_occluded(app: &AppHandle, out: bool) {
    if launcher(app).games.occluded.swap(out, Ordering::SeqCst) != out {
        crate::debug::note("occluded", serde_json::json!({ "out": out }));
        crate::util::send_to(app, "main", "window:occluded", out);
    }
}

/// True while the launcher is in its in-game sleep state.
pub fn asleep(app: &AppHandle) -> bool {
    launcher(app).games.asleep.load(Ordering::SeqCst)
}

/// While the launcher isn't in front, look again periodically: a game can
/// go full screen (or move away) after it took the focus, and minimizing is
/// only seen for sure once it is done. Backs off while already asleep and
/// occluded to avoid waking the process every second during gameplay.
fn watch_occlusion(app: &AppHandle) {
    let g = &launcher(app).games;
    let gen = g.occlusion_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let ms = {
                let g = &launcher(&app).games;
                if g.asleep.load(Ordering::SeqCst) && g.occluded.load(Ordering::SeqCst) { 3000 } else { 1000 }
            };
            tokio::time::sleep(Duration::from_millis(ms)).await;
            let l = launcher(&app);
            if l.games.occlusion_gen.load(Ordering::SeqCst) != gen || l.games.quitting.load(Ordering::SeqCst) {
                return;
            }
            update_occlusion(&app);
            if launcher_in_front(&app) {
                return;
            }
        }
    });
}

/* ---------------------------------------------------------------- */
/* In game: the launcher steps aside                                 */
/* ---------------------------------------------------------------- */
// While a game is in front (launcher minimized or behind it, no menu or
// notification over the game) the launcher's renderer, GPU and service
// processes run in Windows' efficiency mode at a lower priority, all of its
// memory is trimmed, and both pages drop their audio output and polling (the
// hidden overlay page is also frozen). It all comes back the moment the
// launcher, a menu or a notification needs it (set_sleep(false) runs before
// anything shows).

pub fn update_sleep(app: &AppHandle) {
    // Focus/menu changes also decide Performance Mode's high priority.
    performance::reconcile(app);
    let l = launcher(app);
    let gen = l.games.sleep_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let idle = !l.monitor.is_empty() && !launcher_in_front(app) && !overlay::visible(app) && !overlay::toast_shown(app);
    if !idle {
        return set_sleep(app, false);
    }
    // Give the game a moment to take over (and the launcher to minimize) first.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(5000)).await;
        if launcher(&app).games.sleep_gen.load(Ordering::SeqCst) == gen {
            set_sleep(&app, true);
        }
    });
}

/// The quick menu just closed back onto a running game: freeze again at
/// once, not after update_sleep's 5 s grace. The main window minimizes, the
/// page is told it is occluded/asleep (effects, music, polling and CSS
/// animations all stop on that signal), and set_sleep drops the renderer/GPU
/// helpers into efficiency mode with trimmed memory. Focus has already been
/// handed back to the game by the caller.
pub fn refreeze_after_menu(app: &AppHandle) {
    performance::reconcile(app);
    let l = launcher(app);
    if l.monitor.is_empty() || overlay::visible(app) || overlay::toast_shown(app) || launcher_in_front(app) {
        return;
    }
    if let Some(w) = main_window(app) {
        let h = hwnd_of(&w);
        if winapi::is_visible(h) && !winapi::is_iconic(h) {
            let _ = w.minimize();
        }
    }
    set_occluded(app, true);
    // Cancel any pending grace timer and sleep now.
    l.games.sleep_gen.fetch_add(1, Ordering::SeqCst);
    set_sleep(app, true);
    crate::debug::note("sleep", serde_json::json!({ "refreezeAfterMenu": true }));
}

pub fn set_sleep(app: &AppHandle, on: bool) {
    let l = launcher(app);
    if !on {
        l.games.sleep_gen.fetch_add(1, Ordering::SeqCst);
    }
    if l.games.asleep.load(Ordering::SeqCst) != on {
        crate::debug::note("sleep", serde_json::json!({ "asleep": on }));
    }
    if l.games.asleep.swap(on, Ordering::SeqCst) == on {
        return;
    }
    // The page is not asked to keep its memory low (WebView2's memory target):
    // in game that saved next to nothing (115 vs 119 MB private, the same
    // 438 MB of GPU memory; the trimming below does the work), but Chromium
    // dropped its decoded pictures and caches, and coming back rebuilt them
    // while the frames waited: 9 hitches of 21-89 ms in the first seconds,
    // against 2 of 22-36 ms without it (debug mode, 2026-11-29). Testing
    // builds can still try it: PS5GL_SLEEP=low.
    let testing = cfg!(debug_assertions) || std::env::args().any(|x| x == "--remote-debug");
    let depth = if testing { std::env::var("PS5GL_SLEEP").unwrap_or_default() } else { String::new() };
    let trim = depth != "none";
    if depth == "low" {
        if let Some(w) = main_window(app) {
            crate::webview2::memory_low(&w, on);
        }
    }
    // WebView2's browser process (it passes our messages to the pages) and
    // this process keep their priority (the PS button); only their memory is trimmed.
    let (browser, helpers) = winapi::webview_processes(std::process::id());
    let sys = l.system.clone();
    tauri::async_runtime::spawn(async move {
        let _ = sys.request("procQos", json!({ "pids": helpers, "eco": on, "lower": on, "trim": on && trim }), 8000).await;
        if on && trim {
            let mut own = vec![std::process::id()];
            own.extend(browser);
            let _ = sys.request("procQos", json!({ "pids": own, "eco": false, "trim": true }), 8000).await;
        }
    });
    if on {
        crate::steamstore::trim_cache();
        crate::epicstore::trim_cache();
    }
    send(app, "app:sleep", on);
}

/* ---------------------------------------------------------------- */
/* Pausing the game while a menu is in front                         */
/* ---------------------------------------------------------------- */
// Windows has no safe way to stop a game from reading the controller, so
// while the quick menu (or the home screen) is in front of a running game we
// suspend the game process - but only for games without anti-cheat files.
// The helper resumes everything if the launcher ever goes away.

pub fn schedule_pause(app: &AppHandle) {
    schedule_pause_in(app, 120);
}

fn schedule_pause_in(app: &AppHandle, ms: u64) {
    let gen = launcher(app).games.pause_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(ms)).await;
        if launcher(&app).games.pause_gen.load(Ordering::SeqCst) == gen {
            update_pause(&app).await;
        }
    });
}

pub async fn update_pause(app: &AppHandle) {
    let l = launcher(app);
    let _one_at_a_time = l.games.pause_lock.lock().await;
    let cur = l.monitor.current();
    let launcher_front = launcher_in_front(app);
    let mut want: Option<u32> = None;
    let mut want_eco: Option<u32> = None;
    if let Some((id, r)) = &cur {
        let age = now_ms() - r.since;
        let settled = age > 15000; // never pause a game that is still starting
        if !settled {
            schedule_pause_in(app, (15000 - age + 200).max(0) as u64);
        }
        let g = library::find(app, id);
        let real_pad = g.as_ref().is_some_and(|g| g["controllerMode"] == "real") && truthy(&setting(app, "controllerPassthrough"));
        // The capture menu never pauses the game (clips must keep recording).
        let menu_open = overlay::visible(app) && overlay::mode(app) != "capture";
        let closing = *l.games.closing_pid.lock().unwrap();
        let paused = *l.games.paused_pid.lock().unwrap();
        // Freeze on the quick menu (V42, Edley's ask, on by default):
        // opening the menu suspends the game process itself, so it
        // stops behind the menu instead of running on — God of War
        // kept going because the automatic pause lets a game with a
        // network connection run. This road skips that connection
        // check for the menu only; the home screen keeps the old
        // rules. Anti-cheat games are still never touched, a per-game
        // "Never" still wins, and Apps never reach here (current()
        // is games only). Closing the menu, going back to the game
        // or closing the game all resume it (update_pause below,
        // continue_game, close/force_close, quit, and the helper if
        // the launcher ever goes away), so it is never left frozen.
        let pause_mode = g.as_ref().and_then(|g| g["pauseMode"].as_str()).filter(|m| !m.is_empty()).unwrap_or("auto");
        let freeze_menu = menu_open && setting(app, "freezeGameOnQuickMenu") != false && pause_mode != "never";
        if settled && closing != Some(r.pid) && !l.monitor.has_anti_cheat(id) && (freeze_menu || ((setting(app, "pauseGames") != false || real_pad) && (menu_open || launcher_front))) {
            let mode = if real_pad || freeze_menu { "always".to_string() } else { pause_mode.to_string() };
            if mode == "always" {
                want = Some(r.pid);
            } else if mode == "auto" {
                // Connected to a server? Pausing would disconnect it, so let it run.
                let conns = if paused == Some(r.pid) {
                    0.0
                } else {
                    l.system.request("netConns", json!({ "pid": r.pid }), 3000).await.map(|v| crate::util::num(&v)).unwrap_or(1.0)
                };
                if conns == 0.0 {
                    want = Some(r.pid);
                }
            }
        }
        // Not paused (online, say) but behind the home screen: efficiency mode
        // and a lower priority for the game, so the launcher's drawing gets the
        // fast cores. Brawlhalla kept ~3 threads busy behind Home and WebView2's
        // compositor thread then ran 15-50x slower in bursts (Home, Explore and
        // the Library hitched), while HFW, idle in the background, was smooth
        // (debug mode, 2026-12-09). Never behind the quick menu: a match going
        // on behind it must keep its pace. Same rules as pausing otherwise.
        let mode = g.as_ref().and_then(|g| g["pauseMode"].as_str()).unwrap_or("auto");
        if want != Some(r.pid) && launcher_front && settled && closing != Some(r.pid) && setting(app, "pauseGames") != false && mode != "never" && !l.monitor.has_anti_cheat(id) {
            want_eco = Some(r.pid);
        }
    }
    set_game_eco(app, want_eco).await;
    // wait: the helper first waits for all controller buttons to be released,
    // so the game never wakes up with a button stuck down.
    let paused = *l.games.paused_pid.lock().unwrap();
    if let Some(p) = paused.filter(|p| Some(*p) != want) {
        // Only forget the pause once the resume really landed: a
        // failed resume cached as done left the game suspended for
        // good, with the host believing it had resumed.
        let ok = l.system.request("resume", json!({ "pid": p, "wait": true }), 5000).await.is_ok_and(|v| truthy(&v));
        if ok {
            *l.games.paused_pid.lock().unwrap() = None;
        }
    }
    let paused = *l.games.paused_pid.lock().unwrap();
    if let Some(w) = want.filter(|w| Some(*w) != paused) {
        let ok = l.system.request("suspend", json!({ "pid": w, "wait": true }), 5000).await.is_ok_and(|v| truthy(&v));
        if ok {
            *l.games.paused_pid.lock().unwrap() = Some(w);
        }
    }
}

/// Efficiency mode for the game behind the launcher (None: no game in it).
/// Off gives the game back its own priority, and Windows decides its mode again.
async fn set_game_eco(app: &AppHandle, want: Option<u32>) {
    let l = launcher(app);
    let cur = *l.games.eco_pid.lock().unwrap();
    if cur == want {
        return;
    }
    if let Some(p) = cur {
        let _ = l.system.request("procQos", json!({ "pids": [p], "eco": false, "lower": false, "game": true }), 3000).await;
        crate::debug::note("gameEco", json!({ "pid": p, "on": false }));
    }
    if let Some(p) = want {
        let _ = l.system.request("procQos", json!({ "pids": [p], "eco": true, "lower": true, "game": true }), 3000).await;
        crate::debug::note("gameEco", json!({ "pid": p, "on": true }));
    }
    *l.games.eco_pid.lock().unwrap() = want;
    performance::reconcile(app);
}

pub async fn resume_now(app: &AppHandle) {
    let l = launcher(app);
    l.games.pause_gen.fetch_add(1, Ordering::SeqCst);
    // A pause still being applied (the helper first waits for the buttons to
    // be released) must finish before we look, or the game stays frozen.
    let _one_at_a_time = l.games.pause_lock.lock().await;
    // The game comes back at full speed.
    set_game_eco(app, None).await;
    let paused = *l.games.paused_pid.lock().unwrap();
    if let Some(p) = paused {
        let ok = l.system.request("resume", json!({ "pid": p, "wait": true }), 5000).await.is_ok_and(|v| truthy(&v));
        if ok {
            *l.games.paused_pid.lock().unwrap() = None;
        }
    }
}

pub fn paused_pid(app: &AppHandle) -> Option<u32> {
    *launcher(app).games.paused_pid.lock().unwrap()
}

/// The game process currently slowed down behind the launcher, if any
/// (Performance Mode never gives that one high priority at the same time).
pub fn eco_pid(app: &AppHandle) -> Option<u32> {
    *launcher(app).games.eco_pid.lock().unwrap()
}

/* ---------------------------------------------------------------- */

/// After Restart Launcher (--restart-focus): this copy was started by a
/// hidden PowerShell, so Windows gave it no foreground rights and it
/// showed without input focus — controller dead until a mouse click,
/// only on this road (a normal start is the user's, and AnyFSE hands the
/// home app the focus). Claim it the way show_launcher does, through the
/// helper. Landing once is not enough: the window can be foreground
/// while the page is still on the boot screen, and the page focus given
/// then is lost as boot hands over to the first screen — the launcher
/// showed, PS still opened the quick menu, but navigation stayed dead
/// until a mouse click. So keep handing the page its focus for a few
/// seconds while this window stays in front, and stop the moment
/// something else takes the foreground (Xbox switcher, a game), so a
/// later switch away is never fought.
pub fn claim_focus_on_restart(app: &AppHandle) {
    if !std::env::args().any(|a| a == "--restart-focus") {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut landed = false;
        for _ in 0..40 {
            tokio::time::sleep(Duration::from_millis(350)).await;
            let Some(win) = main_window(&app) else { continue };
            let h = hwnd_of(&win);
            if h == 0 || !winapi::is_visible(h) {
                continue; // still loading: not shown yet
            }
            if winapi::foreground_hwnd() == h && !winapi::is_iconic(h) {
                crate::webview2::focus_page(&win);
                if !landed {
                    landed = true;
                    on_focus(&app);
                }
                continue;
            }
            if landed {
                return; // something else took the foreground on purpose
            }
            winapi::restore_and_show(h);
            if !launcher(&app).system.focus_window(h).await {
                let _ = win.set_focus();
            }
            if winapi::foreground_hwnd() == h {
                crate::webview2::focus_page(&win);
                landed = true;
                on_focus(&app);
            }
        }
        // One last hand-over once the boot screen is long gone.
        if landed {
            if let Some(win) = main_window(&app) {
                if winapi::foreground_hwnd() == hwnd_of(&win) {
                    crate::webview2::focus_page(&win);
                    on_focus(&app);
                }
            }
        }
    });
}

/// Bring the launcher to the front, optionally navigating somewhere.
pub async fn show_launcher(app: &AppHandle, nav: Option<Value>) {
    let Some(win) = main_window(app) else { return };
    let h = hwnd_of(&win);
    set_occluded(app, false);
    winapi::restore_and_show(h);
    // Claim focus and verify it landed, like the quick menu does: one
    // refused try used to leave the launcher showing without input focus
    // (controller dead in it until a click) when coming back from a game.
    for _ in 0..5 {
        if winapi::foreground_hwnd() == h {
            break;
        }
        if !launcher(app).system.focus_window(h).await {
            let _ = win.set_focus();
        }
        if winapi::foreground_hwnd() == h {
            break;
        }
        tokio::time::sleep(Duration::from_millis(160)).await;
    }
    crate::webview2::focus_page(&win);
    if let Some(nav) = nav {
        send(app, "navigate", nav);
    }
}

/// Monitor hook: the running list changed.
pub fn on_change(app: &AppHandle, list: Value) {
    send(app, "game:running", list.clone());
    // A game just started: Steam goes minimized, never closed — closing it
    // would take the game it launched down too (V46). Apps never trigger it.
    {
        let now: std::collections::HashSet<String> = list
            .as_array()
            .map(|a| a.iter().filter(|r| r["app"] != true).filter_map(|r| r["id"].as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let started = {
            let l = launcher(app);
            let mut prev = l.games.prev_running_games.lock().unwrap();
            let started = now.iter().any(|id| !prev.contains(id));
            *prev = now;
            started
        };
        if started && setting(app, "minimizeSteamOnGameStart") != false {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { steamdownloads::minimize_steam(&app).await });
        }
        // A game just started: the Discord the launcher opened for
        // Friends and Messages closes too, screen open or not, so
        // nothing of it weighs on the game. A Discord the user opened
        // themselves is never touched (discord.rs keeps ownership).
        // Unconditional: the setting only gates opening, never closing
        // what we opened (V47).
        if started {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { discord::close_owned_app(&app).await });
        }
    }
    performance::reconcile(app);
    schedule_pause(app);
    update_sleep(app);
    if truthy(&setting(app, "controllerPassthrough")) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            controller::apply_passthrough(&app, false).await;
        });
    }
    // A started game's remembered FPS limit goes back onto its RTSS
    // profile if it is not there (chosen while RTSS was closed).
    crate::fpslimit::on_running(app, &list);
    // A Steam game's achievements are watched while it runs (their pop-ups).
    crate::achievements::on_running(app, &list);
    // Recording follows the game: OBS's replay buffer runs while one is open.
    let app = app.clone();
    tauri::async_runtime::spawn(async move { crate::obs::on_running(&app, list).await });
}

/// Monitor hook: a game (or Apps-tab tool) ended after `minutes`.
pub fn on_ended(app: &AppHandle, id: &str, minutes: i64, is_app: bool, pid: u32) {
    crate::debug::note("gameEnded", serde_json::json!({ "game": id, "minutes": minutes, "app": is_app }));
    if is_app {
        // A background tool closing changes nothing for the game in front:
        // no play time, no overlay hide, no return-to-launcher.
        send(app, "game:exited", json!({ "id": id, "minutes": minutes, "app": true, "shortLived": minutes < 1 }));
        return;
    }
    performance::reconcile(app);
    let l = launcher(app);
    // It quit while still starting: stop keeping the launcher on top for it.
    // The watch itself goes on for a moment, in case a launcher process handed over.
    if l.games.launch_watch_id.lock().unwrap().as_deref() == Some(id) {
        l.games.launch_ended_at.store(now_ms(), Ordering::SeqCst);
        set_cover(app, false);
    }
    controller::clear_launching(app, id);
    if minutes > 0 {
        library::add_playtime(app, id, minutes);
    }
    if l.monitor.is_empty() {
        overlay::clear_picture(app);
    }
    send(app, "game:exited", json!({ "id": id, "minutes": minutes, "shortLived": minutes < 1 }));
    // A game ending in the background must not close a menu that is
    // over something else (Epic, Discord, Home itself) nor drag the
    // user Home: only the game the menu opened over, or no menu and
    // nothing else running, takes the screen back.
    let overlay_open = overlay::visible(app);
    let menu_over_other = overlay_open && overlay::prev_pid(app) != 0 && overlay::prev_pid(app) != pid;
    let overlay_open = overlay_open && !menu_over_other;
    let was_in_launcher = launcher_in_front(app) && !overlay_open;
    let restore = truthy(&setting(app, "restoreOnExit")) && !was_in_launcher && !menu_over_other && l.monitor.is_empty();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if overlay_open {
            overlay::hide_now_reason(&app, false, "game-ended").await;
        }
        if restore {
            show_launcher(&app, Some(json!({ "view": "home" }))).await;
        }
    });
}

/* ---------------------------------------------------------------- */
/* Launching                                                         */
/* ---------------------------------------------------------------- */

/// A running game's window as it is now (a JPEG data URL; null without one):
/// Continue's wave brings it in, as a PS5 does with the game's screen.
pub async fn frame(app: &AppHandle, id: &str) -> Value {
    let l = launcher(app);
    let Some(r) = l.monitor.get(id) else { return Value::Null };
    // A game that was in exclusive fullscreen is minimized now (nothing to
    // capture): the picture taken as its menu opened, as the menu showed it.
    let kept = overlay::picture_of(app, r.pid);
    if let (Some(p), Some((h, _))) = (&kept, overlay::fullscreen_window_of(app, r.pid)) {
        if winapi::is_iconic(h) {
            return json!(p);
        }
    }
    match l.system.request("captureProc", json!({ "pid": r.pid, "width": 1920 }), 900).await {
        Ok(v) => v["data"].as_str().map(|d| json!(format!("data:image/jpeg;base64,{d}"))).or(kept.map(|p| json!(p))).unwrap_or(Value::Null),
        Err(_) => kept.map_or(Value::Null, |p| json!(p)),
    }
}

/// The game under the in-game menu as it is now (a JPEG data URL): the window
/// that was in front when the menu opened if it's a running game's, else the
/// most recent game's own window (never another program's).
pub async fn menu_frame(app: &AppHandle, front: Option<i64>) -> Option<String> {
    let l = launcher(app);
    let list = l.monitor.list();
    let pids: Vec<u64> = list.as_array().map(|a| a.iter().filter(|r| r["app"] != true).filter_map(|r| r["pid"].as_u64()).collect()).unwrap_or_default();
    let req = match front.filter(|h| pids.contains(&(winapi::window_pid(*h as isize) as u64))) {
        Some(h) => ("captureWindow", json!({ "hwnd": h, "width": 1920 })),
        None => {
            let (_, r) = l.monitor.current()?;
            ("captureProc", json!({ "pid": r.pid, "width": 1920 }))
        }
    };
    let v = l.system.request(req.0, req.1, 900).await.ok()?;
    v["data"].as_str().map(|d| format!("data:image/jpeg;base64,{d}"))
}

/// The launcher steps aside for a running app coming back to the front
/// (Running Apps after going Home): any topmost cover comes off and the
/// main window minimizes, so the app is never focused-but-covered by our
/// own full-screen window. Only ever called once the app is verified in
/// front (or known to have a window), never for a tray tool with none.
fn step_aside_for_app(app: &AppHandle) {
    set_cover(app, false);
    // Not downloads_cover(false): that hands the focus back to the launcher.
    launcher(app).games.dl_cover.store(false, Ordering::SeqCst);
    let h = main_hwnd(app);
    if h != 0 {
        winapi::set_topmost(h, false);
    }
    if let Some(w) = main_window(app) {
        if h == 0 || (winapi::is_visible(h) && !winapi::is_iconic(h)) {
            let _ = w.minimize();
        }
    }
}

/// Continue's one success predicate, pure (app and game paths alike):
/// the foreground really is the target app — its own process or family
/// (EpicWebHelper for EpicGamesLauncher, a child owning the window) —
/// visible, not minimized, not cloaked (another desktop / DWM-hidden,
/// which showed as a black screen), and not one of our own windows.
/// "Any foreground that isn't the launcher" used to count, which is how
/// Continue reported success over a black screen.
#[allow(clippy::too_many_arguments)]
fn continue_success(fg_hwnd: isize, fg_pid: u32, visible: bool, iconic: bool, cloaked: bool, family: bool, main_hwnd: isize, overlay_hwnd: isize) -> bool {
    fg_hwnd != 0 && fg_hwnd != main_hwnd && fg_hwnd != overlay_hwnd && fg_pid != 0 && family && visible && !iconic && !cloaked
}

/// DWMWA_CLOAKED: the window is hidden by DWM (another virtual desktop,
/// or a shell-cloaked store window) although it reads visible.
fn window_cloaked(h: isize) -> bool {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(h: isize, attr: u32, out: *mut std::ffi::c_void, size: u32) -> i32;
    }
    let mut cloaked = 0u32;
    h != 0 && unsafe { DwmGetWindowAttribute(h, 14, &mut cloaked as *mut u32 as *mut std::ffi::c_void, 4) == 0 && cloaked != 0 }
}

/// Who the Continue target is (monitor pid + name/path), for family checks.
async fn target_identity(app: &AppHandle, pid: u32) -> overlay::ProcIdentity {
    let path = overlay::proc_path(app, pid).await;
    let mut ident = overlay::ProcIdentity::new(pid, "", &path);
    if ident.name.is_empty() {
        let procs = tauri::async_runtime::spawn_blocking(winapi::processes).await.unwrap_or_default();
        if let Some((_, _, name)) = procs.iter().find(|p| p.0 == pid) {
            ident.name = crate::stores::proc_stem(name);
        }
    }
    ident
}

fn push_dir(dirs: &mut Vec<String>, d: &str) {
    let d = d.trim();
    if !d.is_empty() && !dirs.iter().any(|x| x.eq_ignore_ascii_case(d)) {
        dirs.push(d.to_string());
    }
}

/// The folders that count as the target's own for one Continue: the
/// library entry's installDir and altDirs, its exe's folder, and the
/// target process's own folder. A window whose exe runs from inside one
/// of these is family even when its process is a child in another
/// subfolder of the game (the monitor's pid/name/folder alone missed
/// it, so Continue declared failure over the game already in front).
fn game_dirs(app: &AppHandle, id: &str, target: &overlay::ProcIdentity) -> Vec<String> {
    let mut dirs: Vec<String> = Vec::new();
    if let Some(g) = library::find(app, id) {
        if let Some(d) = g["installDir"].as_str() {
            push_dir(&mut dirs, d);
        }
        if let Some(alt) = g["altDirs"].as_array() {
            for d in alt {
                if let Some(d) = d.as_str() {
                    push_dir(&mut dirs, d);
                }
            }
        }
        if let Some(e) = g["exe"].as_str().filter(|e| !e.is_empty()) {
            push_dir(&mut dirs, &crate::util::dirname(e));
        }
    }
    if !target.path.is_empty() {
        push_dir(&mut dirs, &crate::util::dirname(&target.path));
    }
    dirs
}

fn norm_path(p: &str) -> String {
    p.trim().replace('/', "\\").trim_end_matches('\\').to_ascii_lowercase()
}

/// Is `path` (an exe path) inside one of the target's folders? Folder
/// boundaries only, and broad roots (a drive root, Windows, Program
/// Files itself) never count: half the PC runs from those.
fn path_in_dirs(path: &str, dirs: &[String]) -> bool {
    let p = norm_path(path);
    if p.is_empty() {
        return false;
    }
    dirs.iter().any(|d| {
        let d = norm_path(d);
        if d.len() <= 2
            || d.ends_with("\\windows")
            || d.ends_with("\\windows\\system32")
            || d.ends_with("\\windows\\syswow64")
            || d.ends_with("\\program files")
            || d.ends_with("\\program files (x86)")
        {
            return false;
        }
        p == d || p.starts_with(&format!("{d}\\"))
    })
}

/// Is the foreground window the Continue target (see continue_success)?
/// Family verdicts are cached per pid for the length of one Continue.
async fn fg_is_target(app: &AppHandle, target: &overlay::ProcIdentity, dirs: &[String], cache: &mut HashMap<u32, bool>) -> bool {
    let fg = winapi::foreground_hwnd();
    let pid = winapi::window_pid(fg);
    let family = if pid == 0 || pid == std::process::id() {
        false
    } else if let Some(v) = cache.get(&pid) {
        *v
    } else {
        // A "not family" verdict reached without ever reading the
        // process path (helper timeout) is not cached: the next round
        // may read it and find the window inside the game's folders.
        let (v, cacheable) = if pid == target.pid {
            (true, true)
        } else {
            let procs = tauri::async_runtime::spawn_blocking(winapi::processes).await.unwrap_or_default();
            let name = procs.iter().find(|p| p.0 == pid).map(|p| p.2.clone()).unwrap_or_default();
            if overlay::is_shell_name(&name) {
                (false, true)
            } else {
                let mut ident = overlay::ProcIdentity::new(pid, &name, "");
                if overlay::same_app_family(target, &ident, &[]) {
                    (true, true)
                } else {
                    ident.path = overlay::proc_path(app, pid).await;
                    let v = if path_in_dirs(&ident.path, dirs) {
                        // A child/helper window running from inside the
                        // game's own folders is the game, whatever its
                        // process name or parent chain says.
                        true
                    // A store target: name/folder only — its descendant
                    // in front is a game it launched, not the store.
                    // Other targets may have a child owning the window.
                    } else if crate::stores::store_family(&target.name).is_some() {
                        overlay::same_app_family(target, &ident, &[])
                    } else {
                        overlay::same_app_family(target, &ident, &procs)
                    };
                    (v, v || !ident.path.is_empty())
                }
            }
        };
        if cacheable {
            cache.insert(pid, v);
        }
        v
    };
    continue_success(fg, pid, winapi::is_visible(fg), winapi::is_iconic(fg), window_cloaked(fg), family, main_hwnd(app), overlay::hwnd(app))
}

/// What a step-aside verification saw on screen.
#[derive(PartialEq)]
enum StepAsideVerify {
    /// The target is in front: Continue worked.
    Target,
    /// The user took the screen themselves (held PS into the Xbox
    /// switcher / Game Bar): never fight that switch.
    UserSwitcher,
    /// Neither, within the budget.
    Timeout,
}

async fn fg_process_name(pid: u32) -> String {
    let procs = tauri::async_runtime::spawn_blocking(winapi::processes).await.unwrap_or_default();
    procs.iter().find(|p| p.0 == pid).map(|p| p.2.clone()).unwrap_or_default()
}

/// The Xbox switcher / Game Bar surfaces a held PS opens. The desktop
/// (explorer) is deliberately not here: landing on it after stepping
/// aside is a failed Continue, not a user switch.
fn is_user_switcher_name(name: &str) -> bool {
    matches!(crate::stores::proc_stem(name).as_str(), "gamebar" | "xboxgamebar" | "shellexperiencehost" | "startmenuexperiencehost")
}

async fn fg_is_user_switcher(app: &AppHandle) -> bool {
    let fg = winapi::foreground_hwnd();
    let pid = winapi::window_pid(fg);
    if fg == 0 || fg == main_hwnd(app) || fg == overlay::hwnd(app) || pid == 0 || pid == std::process::id() {
        return false;
    }
    if !winapi::is_visible(fg) || winapi::is_iconic(fg) || window_cloaked(fg) {
        return false;
    }
    is_user_switcher_name(&fg_process_name(pid).await)
}

/// A real window that is neither ours, nor the target, nor a shell
/// surface: somebody's app is on screen. At the end of a step-aside
/// that means the user switched there on purpose (or it was what the
/// minimize revealed) — either way the launcher must not steal the
/// screen back over it.
async fn fg_is_other_real_window(app: &AppHandle, target: &overlay::ProcIdentity) -> bool {
    let fg = winapi::foreground_hwnd();
    let pid = winapi::window_pid(fg);
    if fg == 0 || fg == main_hwnd(app) || fg == overlay::hwnd(app) || pid == 0 || pid == std::process::id() || pid == target.pid {
        return false;
    }
    if !winapi::is_visible(fg) || winapi::is_iconic(fg) || window_cloaked(fg) {
        return false;
    }
    let name = fg_process_name(pid).await;
    !name.is_empty() && !overlay::is_shell_name(&name)
}

/// After stepping aside (launcher minimized), prove the target is what
/// is on screen, polling in short intervals for up to `budget_ms`
/// (a restoring game can take ~2 s to really land). Only ever runs
/// inside one Continue press — nothing polls while playing. Timeout
/// means the caller must bring the launcher back and report failure —
/// never leave a black screen with a success toast suppressed.
async fn verify_after_step_aside(app: &AppHandle, target: &overlay::ProcIdentity, dirs: &[String], cache: &mut HashMap<u32, bool>, budget_ms: u64) -> StepAsideVerify {
    let mut waited = 0;
    loop {
        tokio::time::sleep(Duration::from_millis(200)).await;
        waited += 200;
        if fg_is_target(app, target, dirs, cache).await {
            return StepAsideVerify::Target;
        }
        if fg_is_user_switcher(app).await {
            return StepAsideVerify::UserSwitcher;
        }
        if waited >= budget_ms {
            return StepAsideVerify::Timeout;
        }
    }
}

/// How a step-aside Continue ended.
#[derive(PartialEq)]
enum StepAsideOutcome {
    Verified,
    /// The user switched away themselves: leave the screen to them.
    UserSwitched,
    /// Nothing of the target's landed: caller brings the launcher back.
    Failed,
}

/// Step aside first, then ask for the target in up to three short
/// rounds, verifying the foreground between them (~2 s of verification
/// in total). Success is the verification, never the focus call's own
/// return: minimizing the launcher alone can hand the foreground to
/// the game while the focus call still reports false, and declaring
/// failure then stole the screen back from a game already in front.
/// Reversible: Failed means the caller restores the launcher.
async fn step_aside_and_verify(app: &AppHandle, target: &overlay::ProcIdentity, dirs: &[String], cache: &mut HashMap<u32, bool>) -> StepAsideOutcome {
    step_aside_for_app(app);
    winapi::allow_foreground_any();
    // Round 1 asks by family/folders, round 2 is the cheap target-only
    // ask while it restores, round 3 asks by family/folders again.
    for attempt in [1u32, 0, 1] {
        if fg_is_target(app, target, dirs, cache).await {
            return StepAsideOutcome::Verified;
        }
        if fg_is_user_switcher(app).await {
            return StepAsideOutcome::UserSwitched;
        }
        let mut saw = false;
        let _ = try_focus_target(app, target, dirs, cache, attempt, &mut saw).await;
        match verify_after_step_aside(app, target, dirs, cache, 600).await {
            StepAsideVerify::Target => return StepAsideOutcome::Verified,
            StepAsideVerify::UserSwitcher => return StepAsideOutcome::UserSwitched,
            StepAsideVerify::Timeout => {}
        }
    }
    if fg_is_target(app, target, dirs, cache).await {
        return StepAsideOutcome::Verified;
    }
    if fg_is_other_real_window(app, target).await {
        return StepAsideOutcome::UserSwitched;
    }
    StepAsideOutcome::Failed
}

/// Focus the target by family: its monitor pid first, then (from the
/// second attempt) its other processes — known store helpers and
/// children — and its folders' windows, which used to wait until the
/// third attempt. True when the foreground verifies as the target.
async fn try_focus_target(app: &AppHandle, target: &overlay::ProcIdentity, dirs: &[String], cache: &mut HashMap<u32, bool>, attempt: u32, saw_window: &mut bool) -> bool {
    let l = launcher(app);
    if l.system.request("focusProc", json!({ "pid": target.pid }), 4000).await.is_ok_and(|v| truthy(&v)) {
        *saw_window = true;
    }
    if fg_is_target(app, target, dirs, cache).await {
        return true;
    }
    if attempt == 1 {
        let procs = tauri::async_runtime::spawn_blocking(winapi::processes).await.unwrap_or_default();
        for pid in overlay::family_pids(target, &procs) {
            if l.system.request("focusProc", json!({ "pid": pid }), 4000).await.is_ok_and(|v| truthy(&v)) {
                *saw_window = true;
            }
            if fg_is_target(app, target, dirs, cache).await {
                return true;
            }
        }
        if focus_game_window_in_dirs(app, target, dirs, cache).await {
            *saw_window = true;
            return true;
        }
    }
    false
}

pub async fn continue_game(app: &AppHandle, id: &str) -> Value {
    let l = launcher(app);
    let Some(r) = l.monitor.get(id) else { return json!({ "continued": false }) };
    let target = target_identity(app, r.pid).await;
    let dirs = game_dirs(app, id, &target);
    let mut cache: HashMap<u32, bool> = HashMap::new();
    if crate::debug::on() {
        crate::debug::note("continue", json!({ "game": id, "app": l.monitor.is_app(id), "pid": target.pid, "name": target.name, "path": target.path }));
    }
    if l.monitor.is_app(id) {
        // Bring the tool forward only: never resume/hide/minimize around it.
        // Going Home first and then picking the app in Running Apps used to
        // do nothing on the TV (or show black for Epic): the window can
        // belong to another process of the same app (EpicWebHelper, not
        // the monitor's EpicGamesLauncher pid), success counted any
        // foreground that wasn't the launcher, and once the launcher
        // minimized nobody checked what was actually on screen. Now:
        // focus by family, verify with the one predicate, step aside,
        // then re-verify — and if that fails, the launcher comes back
        // and the failure is reported so the toast can show.
        if paused_pid(app) == Some(r.pid) {
            resume_now(app).await;
        }
        let mut saw_window = false;
        for attempt in 0..8 {
            if try_focus_target(app, &target, &dirs, &mut cache, attempt, &mut saw_window).await {
                step_aside_for_app(app);
                if verify_after_step_aside(app, &target, &dirs, &mut cache, 2000).await != StepAsideVerify::Timeout {
                    return json!({ "continued": true });
                }
                if crate::debug::on() {
                    crate::debug::note("continue", json!({ "verifyFailed": true, "game": id, "fgPid": winapi::window_pid(winapi::foreground_hwnd()) }));
                }
                show_launcher(app, None).await;
                return json!({ "continued": false });
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        if saw_window {
            // The app has a window but the launcher kept ending up in
            // front of it: step aside first, then ask again in short
            // rounds — with nothing of ours covering the screen, the
            // app is what shows. Success is the foreground verifying,
            // not the focus call's return, and it stays reversible: a
            // failed check brings the launcher back instead of leaving
            // a black screen. No window at all keeps the tray route
            // below; stepping aside for a tray tool would just strand
            // the user on the desktop.
            if step_aside_and_verify(app, &target, &dirs, &mut cache).await != StepAsideOutcome::Failed {
                return json!({ "continued": true });
            }
            if crate::debug::on() {
                crate::debug::note("continue", json!({ "verifyFailed": true, "game": id, "stepAsideFirst": true, "fgPid": winapi::window_pid(winapi::foreground_hwnd()) }));
            }
            show_launcher(app, None).await;
            return json!({ "continued": false });
        }
        // No visible window: the tool is sitting in the tray (DS4Windows,
        // MSI Afterburner). Starting it again is how those tools show their
        // interface — a second copy hands over to the running one and its
        // window comes up. Still just opening the app: nothing is closed,
        // paused or suspended. If its window does come forward, step
        // aside for it (verified, like above).
        if let Some(g) = library::find(app, id) {
            let opened = crate::launcher::launch_game(app, &l.system, &g, false).await.is_ok();
            if opened {
                for _ in 0..6 {
                    if fg_is_target(app, &target, &dirs, &mut cache).await {
                        step_aside_for_app(app);
                        if verify_after_step_aside(app, &target, &dirs, &mut cache, 2000).await != StepAsideVerify::Timeout {
                            return json!({ "continued": true });
                        }
                        show_launcher(app, None).await;
                        return json!({ "continued": false });
                    }
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
            }
            return json!({ "continued": opened });
        }
        return json!({ "continued": false });
    }
    resume_now(app).await;
    if overlay::visible(app) {
        overlay::hide_now_reason(app, false, "continue-game").await;
    }
    // We hold the foreground rights right now (the user just pressed
    // Continue here): pass them on, so the game's window may take
    // the foreground from the helper's focus try instead of Windows'
    // foreground lock refusing it behind our full-screen window.
    winapi::allow_foreground_any();
    // Back to the game, with retries: after the emergency return the game
    // sits minimized (an exclusive-fullscreen one especially), and one
    // focus try often landed while it was still restoring. A game that
    // was in exclusive fullscreen goes back onto its own monitor first;
    // success is the same predicate as the app path (family, visible,
    // not minimized/cloaked), with family processes and the game's
    // folders' windows tried early (a child process can own the window
    // the monitor's pid doesn't).
    //
    // PUBG on V64 (his report, both modes): in borderless window this
    // loop never verified — the launcher stayed full-screen in front
    // for all eight tries and Continue gave up with the error notice;
    // in fullscreen it returned but focus stayed stuck until he
    // clicked the game or opened the menu twice. The app path already
    // had the missing half (step aside first, then ask again,
    // verified and reversible); the game path now takes it too, and
    // on success the launcher steps aside at once and re-verifies
    // instead of lingering full-screen over the game until an async
    // minimize 300 ms later.
    let mut ok = false;
    let mut saw_window = false;
    for attempt in 0..8 {
        match overlay::fullscreen_window_of(app, r.pid) {
            Some((h, rect)) => {
                if l.system.focus_window_onto(h, rect).await {
                    saw_window = true;
                }
            }
            None => {
                if l.system.request("focusProc", json!({ "pid": r.pid }), 4000).await.is_ok_and(|v| truthy(&v)) {
                    saw_window = true;
                }
            }
        }
        if fg_is_target(app, &target, &dirs, &mut cache).await {
            ok = true;
            break;
        }
        if attempt == 1 {
            // Family processes, then the folders' windows.
            let procs = tauri::async_runtime::spawn_blocking(winapi::processes).await.unwrap_or_default();
            for pid in overlay::family_pids(&target, &procs) {
                if l.system.request("focusProc", json!({ "pid": pid }), 4000).await.is_ok_and(|v| truthy(&v)) {
                    saw_window = true;
                }
                if fg_is_target(app, &target, &dirs, &mut cache).await {
                    ok = true;
                    break;
                }
            }
            if ok {
                break;
            }
            if focus_game_window_in_dirs(app, &target, &dirs, &mut cache).await {
                saw_window = true;
                ok = true;
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    if !ok {
        // The launcher kept ending up in front of the game — or no
        // focus try ever reported a window at all (PUBG from Home on
        // V67: every try failed behind our full-screen window, and
        // gating this on saw_window meant the one move that hands the
        // screen over never ran). A game always gets the step-aside:
        // minimize first, then ask again in short rounds, success by
        // foreground verification alone. Still reversible: if nothing
        // of the game's lands, the launcher comes back and the
        // failure is reported instead of a black screen or dead pad.
        match step_aside_and_verify(app, &target, &dirs, &mut cache).await {
            StepAsideOutcome::Verified => ok = true,
            StepAsideOutcome::UserSwitched => {
                // Held PS / switched away on purpose: their screen.
                if crate::debug::on() {
                    crate::debug::note("continue", json!({ "game": id, "continued": true, "userSwitched": true, "fgPid": winapi::window_pid(winapi::foreground_hwnd()) }));
                }
                return json!({ "continued": true });
            }
            StepAsideOutcome::Failed => {
                if crate::debug::on() {
                    crate::debug::note("continue", json!({ "verifyFailed": true, "game": id, "stepAsideFirst": true, "sawWindow": saw_window, "fgPid": winapi::window_pid(winapi::foreground_hwnd()) }));
                }
                show_launcher(app, None).await;
                return json!({ "continued": false });
            }
        }
    }
    if crate::debug::on() {
        crate::debug::note("continue", json!({ "game": id, "continued": ok, "sawWindow": saw_window, "fgPid": winapi::window_pid(winapi::foreground_hwnd()) }));
    }
    if ok {
        // Step aside at once, verified: minimizing the launcher is
        // what hands the screen (and input focus) fully to the game.
        // If that leaves nothing of the game's on screen — and the
        // user has not switched away to something else on purpose —
        // the launcher comes back and the failure is reported.
        step_aside_for_app(app);
        let verified = verify_after_step_aside(app, &target, &dirs, &mut cache, 2000).await;
        if verified == StepAsideVerify::Timeout {
            // Another real window is on screen: the user switched
            // there on purpose — do not steal it back or poke it.
            // Anything else (desktop, shell, nothing, the game gone
            // minimized/cloaked) brings the launcher back with the
            // failure reported, never a black screen.
            if fg_is_other_real_window(app, &target).await {
                return json!({ "continued": true });
            }
            show_launcher(app, None).await;
            return json!({ "continued": false });
        }
        if verified == StepAsideVerify::UserSwitcher {
            return json!({ "continued": true });
        }
        // One last activation now that nothing of ours covers the
        // game: foreground alone left PUBG in fullscreen without
        // input focus until a click; activating its window again,
        // with the launcher already minimized, is the click's road.
        let fg = winapi::foreground_hwnd();
        if fg != 0 && fg != main_hwnd(app) {
            let _ = l.system.focus_window(fg).await;
        }
    }
    json!({ "continued": ok })
}

/// Continue's fallback: a window running from the game's own folders
/// (installDir, altDirs, its exe's folder, the target process's own
/// folder), minimized ones included, brought forward onto its monitor.
/// Family windows first, then biggest. True only when the foreground
/// verifies as the target (continue_success).
async fn focus_game_window_in_dirs(app: &AppHandle, target: &overlay::ProcIdentity, dirs: &[String], cache: &mut HashMap<u32, bool>) -> bool {
    let l = launcher(app);
    if dirs.is_empty() {
        return false;
    }
    let wins = l
        .system
        .request("dirWindows", json!({ "dirs": dirs, "includeMinimized": true }), 4000)
        .await
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let main = main_hwnd(app) as i64;
    let over = overlay::hwnd(app) as i64;
    let mut wins: Vec<&Value> = wins.iter().filter(|w| w["hwnd"].as_i64().is_some_and(|h| h != 0 && h != main && h != over)).collect();
    wins.sort_by(|a, b| {
        let family = |w: &Value| {
            let pid = crate::util::num(&w["pid"]) as u32;
            pid == target.pid || crate::stores::same_store_family(&target.name, w["name"].as_str().unwrap_or(""))
        };
        let area = |w: &Value| crate::util::num(&w["w"]) * crate::util::num(&w["h"]);
        family(b).cmp(&family(a)).then_with(|| area(b).partial_cmp(&area(a)).unwrap_or(std::cmp::Ordering::Equal))
    });
    for w in wins.into_iter().take(3) {
        let h = w["hwnd"].as_i64().unwrap_or(0) as isize;
        // Running from the target's own folders is family evidence the
        // name/path checks may not have (a child with another name).
        let pid = crate::util::num(&w["pid"]) as u32;
        if pid != 0 && !overlay::is_shell_name(w["name"].as_str().unwrap_or("")) {
            cache.insert(pid, true);
        }
        // The focus call's own return is not the verdict: it can
        // report false while the window is already landing in front.
        // Only the foreground verification decides.
        let _done = match winapi::window_monitor_rect(h) {
            Some(rect) if winapi::is_iconic(h) => l.system.focus_window_onto(h, rect).await,
            _ => l.system.focus_window(h).await,
        };
        if fg_is_target(app, target, dirs, cache).await {
            return true;
        }
    }
    false
}

pub async fn launch(app: &AppHandle, id: &str) -> Result<Value, String> {
    crate::debug::note("launch", serde_json::json!({ "game": id }));
    let l = launcher(app);
    let Some(g) = library::find(app, id) else { return Err("Game not found".into()) };
    // Already running: bring it back instead of starting a second copy.
    if l.monitor.get(id).is_some() {
        return Ok(continue_game(app, id).await);
    }
    let is_app = crate::monitor::is_app_entry(&g);
    l.monitor.note_launch(id);
    if !is_app {
        controller::note_launching(app, id);
        controller::apply_emulation(app);
    }
    if g["source"] == "emulator" && emulators::PLATFORMS.contains(&g["platform"].as_str().unwrap_or("")) {
        let note = match controller::apply_switch_players(app, &g).await {
            Ok(n) => n,
            Err(e) => {
                eprintln!("[switch players] {e}");
                Some("The emulator’s players couldn’t be set up.".to_string())
            }
        };
        if let Some(note) = note {
            send(app, "notify", json!({ "title": g["name"], "body": note, "icon": "gamepad", "kind": "game", "gameId": g["id"] }));
        }
    }
    // The other emulators: the players' controllers, and Kyty's start script.
    if g["source"] == "emulator" && g["emu"].is_string() {
        let note = match controller::prepare_emu_launch(app, &g).await {
            Ok(n) => n,
            Err(e) => {
                eprintln!("[emu launch] {e}");
                Some(e)
            }
        };
        if let Some(note) = note {
            send(app, "notify", json!({ "title": g["name"], "body": note, "icon": "gamepad", "kind": "game", "gameId": g["id"] }));
        }
    }
    if !is_app {
        // It never showed up: back to the usual controller.
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(91000)).await;
            controller::apply_emulation(&app);
        });
    }
    let prefer_direct = truthy(&setting(app, "preferDirect"));
    // Play time, "running" state and returning to the launcher are handled by
    // the game monitor, which also sees games started through Steam / Epic.
    let result = match crate::launcher::launch_game(app, &l.system, &g, prefer_direct).await {
        Ok(v) => v,
        Err(e) => {
            l.monitor.forget_launch(id);
            controller::clear_launching(app, id);
            return Err(e);
        }
    };
    // Only a successful handoff counts as a play. This also saves a newly found direct target.
    library::note_launch(app, id);
    monitor::poke(app, 300);
    if is_app {
        // No cover, no minimize/close-the-launcher, no game window watch:
        // a tool opens beside whatever is running and the launcher stays.
        send(app, "game:started", json!({ "id": id, "app": true }));
        return Ok(result);
    }
    let app2 = app.clone();
    let id2 = id.to_string();
    when_game_shows(app, id, move || {
        send(&app2, "game:started", json!({ "id": id2 }));
        let Some(win) = main_window(&app2) else { return };
        match setting(&app2, "onLaunch").as_str() {
            Some("minimize") => {
                let _ = win.minimize();
            }
            Some("close") => quit(&app2),
            _ => {}
        }
    });
    Ok(result)
}

/* Minimizing (or quitting) waits until the game is actually on screen, so
   the launcher never drops to the desktop while a game is still loading.
   Multiplayer games often show a small anti-cheat window first (Easy
   Anti-Cheat, EA Javelin, BattlEye); those don't count. A game window
   counts once it covers a good part of its screen, or has been up at a
   normal size for a while. Meanwhile the launcher's Starting… screen stays
   on top, so the anti-cheat splash opens behind it and is never seen. */
static BOOTSTRAP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)easyanticheat|^eac|eac_|_eac|start_protected_game|eaanticheat|anticheat|battleye|_be$|^be(service|_)|gamelaunchhelper|crashreport|splash").unwrap()
});

pub fn set_cover(app: &AppHandle, on: bool) {
    let l = launcher(app);
    let h = main_hwnd(app);
    if h == 0 || l.games.cover_on.load(Ordering::SeqCst) == on {
        return;
    }
    if on {
        if !winapi::is_visible(h) || winapi::is_iconic(h) {
            return;
        }
        l.games.cover_on.store(true, Ordering::SeqCst);
        winapi::set_topmost(h, true);
        winapi::move_top(h);
    } else {
        l.games.cover_on.store(false, Ordering::SeqCst);
        winapi::set_topmost(h, false);
    }
}

pub fn stop_watch(app: &AppHandle) {
    let g = &launcher(app).games;
    g.launch_watch.fetch_add(1, Ordering::SeqCst);
    *g.launch_watch_id.lock().unwrap() = None;
    set_cover(app, false);
}

fn n(v: &Value, k: &str) -> f64 {
    crate::util::num(&v[k])
}

fn when_game_shows(app: &AppHandle, id: &str, then: impl FnOnce() + Send + 'static) {
    let l = launcher(app);
    let token = l.games.launch_watch.fetch_add(1, Ordering::SeqCst) + 1;
    *l.games.launch_watch_id.lock().unwrap() = Some(id.to_string());
    l.games.launch_ended_at.store(0, Ordering::SeqCst);
    let g = library::find(app, id).unwrap_or(Value::Null);
    let exe = g["exe"].as_str().filter(|e| !e.is_empty()).map(str::to_string).or_else(|| (g["launch"]["type"] == "exe").then(|| g["launch"]["target"].as_str().unwrap_or("").to_string()).filter(|e| !e.is_empty()));
    let mut dirs: Vec<String> = std::iter::once(g["installDir"].clone())
        .chain(g["altDirs"].as_array().cloned().unwrap_or_default())
        .filter_map(|d| d.as_str().filter(|s| !s.is_empty()).map(str::to_string))
        .collect();
    if dirs.is_empty() {
        if let Some(e) = exe {
            dirs.push(crate::util::dirname(&e));
        }
    }
    set_cover(app, true);
    let app = app.clone();
    let id = id.to_string();
    tauri::async_runtime::spawn(async move {
        let l = launcher(&app);
        let current = || l.games.launch_watch.load(Ordering::SeqCst) == token;
        let t0 = now_ms();
        let mut first_seen: HashMap<i64, i64> = HashMap::new();
        let (mut big_since, mut foreign_since, mut away_since) = (0i64, 0i64, 0i64);
        let mut then = Some(then);
        let finish = |gave_up: bool| {
            stop_watch(&app);
            if gave_up {
                send(&app, "game:started", json!({ "id": id, "gaveUp": true }));
            }
        };
        tokio::time::sleep(Duration::from_millis(600)).await;
        loop {
            if !current() || main_window(&app).is_none() {
                return;
            }
            let now = now_ms();
            if now - t0 > 180_000 {
                return finish(true); // never showed up: leave the launcher alone
            }
            let ended = l.games.launch_ended_at.load(Ordering::SeqCst);
            if ended != 0 && l.monitor.get(&id).is_none() && now - ended > 15000 {
                return finish(true); // it quit and didn't come back
            }
            if now - t0 > 90_000 {
                set_cover(&app, false);
            }
            let focused = main_focused(&app) && !main_minimized(&app);
            away_since = if focused { 0 } else if away_since == 0 { now } else { away_since };
            let fg = l.system.foreground().await;
            let mut game: Option<Value> = None;
            if !dirs.is_empty() {
                let wins = l.system.request("dirWindows", json!({ "dirs": dirs }), 4000).await.ok().and_then(|v| v.as_array().cloned()).unwrap_or_default();
                let dir_hwnds: Vec<i64> = wins.iter().filter_map(|w| w["hwnd"].as_i64()).collect();
                let real: Vec<Value> = wins.into_iter().filter(|w| !BOOTSTRAP.is_match(w["name"].as_str().unwrap_or("")) && n(w, "w") >= 320.0 && n(w, "h") >= 200.0).collect();
                for w in &real {
                    first_seen.entry(w["hwnd"].as_i64().unwrap_or(0)).or_insert(now);
                }
                let big = real
                    .iter()
                    .find(|w| {
                        let mw = if n(w, "mw") != 0.0 { n(w, "mw") } else { 1920.0 };
                        let mh = if n(w, "mh") != 0.0 { n(w, "mh") } else { 1080.0 };
                        n(w, "w") * n(w, "h") >= 0.35 * mw * mh
                    })
                    .cloned();
                big_since = if big.is_some() { if big_since == 0 { now } else { big_since } } else { 0 };
                // A big window that stays for a moment, or a normal-sized one that stays a while (windowed games).
                game = if big.is_some() && now - big_since >= 900 {
                    big
                } else {
                    real.iter().find(|w| now - first_seen.get(&w["hwnd"].as_i64().unwrap_or(0)).copied().unwrap_or(now) >= 8000 && n(w, "w") >= 640.0 && n(w, "h") >= 360.0).cloned()
                };
                // Something outside the game is asking for attention (a store
                // sign-in, an update, an anti-cheat error): stop covering it.
                // Never treat our own windows, the launching game's own windows,
                // or the Windows desktop/taskbar shell as a foreign prompt.
                let fg_hwnd = fg.as_ref().and_then(|f| f["hwnd"].as_i64()).unwrap_or(0);
                let ours = fg_hwnd == main_hwnd(&app) as i64 || (fg_hwnd != 0 && fg_hwnd == overlay::hwnd(&app) as i64);
                let is_game_win = fg_hwnd != 0 && dir_hwnds.contains(&fg_hwnd);
                let is_desktop = winapi::is_desktop_window(fg_hwnd as isize);
                let foreign = fg.as_ref().is_some_and(|f| !ours && !is_game_win && !is_desktop && game.is_none() && !BOOTSTRAP.is_match(f["name"].as_str().unwrap_or("")) && n(f, "w") >= 300.0 && n(f, "h") >= 200.0);
                foreign_since = if foreign { if foreign_since == 0 { now } else { foreign_since } } else { 0 };
                if foreign_since != 0 && now - foreign_since > 3000 {
                    set_cover(&app, false);
                }
            } else if away_since != 0 && now - away_since > 5000 {
                // Nothing to look for (some store apps): something else has been
                // in front for a while, so that is the game.
                finish(false);
                if let Some(f) = then.take() {
                    f();
                }
                return;
            }
            if !current() {
                return;
            }
            if let Some(w) = game {
                let hwnd = w["hwnd"].as_i64().unwrap_or(0) as isize;
                monitor::follow_window(&app, hwnd).await;
                if !current() {
                    return;
                }
                finish(false);
                l.system.focus_window(hwnd).await;
                if let Some(f) = then.take() {
                    f();
                }
                return;
            }
            monitor::poke(&app, 0);
            tokio::time::sleep(Duration::from_millis(450)).await;
        }
    });
}

pub async fn close(app: &AppHandle, id: &str, from_overlay: bool) -> bool {
    let l = launcher(app);
    if l.monitor.is_app(id) {
        return monitor::close(app, id).await;
    }
    *l.games.closing_pid.lock().unwrap() = l.monitor.get(id).map(|r| r.pid);
    if l.games.paused_pid.lock().unwrap().is_some() {
        resume_now(app).await;
    }
    if from_overlay {
        // Put the home screen up in front of the game first and close the game
        // behind it, so the desktop never shows in between. The home screen
        // keeps the focus: the menu took it back from the launcher, and once
        // hidden it went to the window under it, the game (the launcher then
        // sat unfocused and fell asleep when a game didn't close).
        overlay::release_focus(app);
        show_launcher(app, Some(json!({ "view": "home" }))).await;
        tokio::time::sleep(Duration::from_millis(350)).await;
        overlay::hide_now_reason(app, false, "close-game").await;
        let h = main_hwnd(app);
        if h != 0 {
            l.system.focus_window(h).await;
            if let Some(win) = main_window(app) {
                crate::webview2::focus_page(&win);
            }
        }
    }
    let r = monitor::close(app, id).await;
    *l.games.closing_pid.lock().unwrap() = None;
    r
}

/// Emergency force-close (L1 + R1 + Share held for three seconds): the
/// game ends now, without the graceful ask. Only ever called for a real
/// game — Apps-tab tools are never force-closed.
pub async fn force_close(app: &AppHandle, id: &str) -> bool {
    let l = launcher(app);
    if l.monitor.is_app(id) {
        return false;
    }
    *l.games.closing_pid.lock().unwrap() = l.monitor.get(id).map(|r| r.pid);
    if l.games.paused_pid.lock().unwrap().is_some() {
        resume_now(app).await;
    }
    let r = monitor::force_close(app, id).await;
    *l.games.closing_pid.lock().unwrap() = None;
    r
}

/* ---------------------------------------------------------------- */
/* Steam downloads: while Steam is asked to update a game it shows    */
/* its window; the launcher stays in front of it.                     */
/* ---------------------------------------------------------------- */

pub fn downloads_cover(app: &AppHandle, on: bool) {
    let l = launcher(app);
    let h = main_hwnd(app);
    if h == 0 {
        return;
    }
    if on {
        let front = launcher_in_front(app);
        l.games.dl_cover.store(front, Ordering::SeqCst);
        if front {
            winapi::set_topmost(h, true);
        }
    } else if l.games.dl_cover.swap(false, Ordering::SeqCst) {
        if !l.games.cover_on.load(Ordering::SeqCst) {
            winapi::set_topmost(h, false);
        }
        let sys = l.system.clone();
        tauri::async_runtime::spawn(async move {
            sys.focus_window(h).await;
        });
    }
}

/// Steam's install dialog is answered: back to the launcher (if it was the one in use).
pub fn downloads_focus(app: &AppHandle) {
    let l = launcher(app);
    let h = main_hwnd(app);
    if h != 0 && winapi::is_visible(h) && !winapi::is_iconic(h) && l.monitor.is_empty() {
        let sys = l.system.clone();
        tauri::async_runtime::spawn(async move {
            sys.focus_window(h).await;
        });
    }
}

/* ---------------------------------------------------------------- */
/* Quitting                                                          */
/* ---------------------------------------------------------------- */

/// app.quit(): resume a paused game, close OBS cleanly first (it was started
/// by the launcher, in the tray). That can take a while (giving OBS its own
/// profile and scenes back, then waiting for it to exit), so the launcher is
/// gone from the screen at once and the clean-up gets 8 s at most.
pub fn quit(app: &AppHandle) {
    let l = launcher(app);
    if l.games.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(p) = paused_pid(app) {
        let sys = l.system.clone();
        tauri::async_runtime::spawn(async move {
            let _ = sys.request("resume", json!({ "pid": p }), 8000).await;
        });
    }
    performance::restore_power_now(app);
    // (The helper also gives games their own mode back when it exits.)
    if let Some(p) = *l.games.eco_pid.lock().unwrap() {
        let sys = l.system.clone();
        tauri::async_runtime::spawn(async move {
            let _ = sys.request("procQos", json!({ "pids": [p], "eco": false, "lower": false, "game": true }), 8000).await;
        });
    }
    if crate::obs::connected(app) {
        for label in ["main", "overlay"] {
            if let Some(w) = app.get_webview_window(label) {
                let _ = w.hide();
            }
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = tokio::time::timeout(Duration::from_secs(8), crate::obs::shutdown(&app)).await;
            app.exit(0);
        });
    } else {
        app.exit(0);
    }
}

/// RunEvent::ExitRequested: true keeps the app running (quit() finishes it).
pub fn before_quit(app: &AppHandle) -> bool {
    if launcher(app).games.quitting.load(Ordering::SeqCst) {
        return false;
    }
    quit(app);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn continue_success_needs_the_target_family_on_screen() {
        // (fg, pid, visible, iconic, cloaked, family, main, overlay)
        assert!(continue_success(100, 11, true, false, false, true, 1, 2));
        // The old weak checks: any non-launcher foreground counted.
        assert!(!continue_success(100, 99, true, false, false, false, 1, 2));
        // Epic window cloaked / minimized / hidden: black screen, no success.
        assert!(!continue_success(100, 11, true, false, true, true, 1, 2));
        assert!(!continue_success(100, 11, true, true, false, true, 1, 2));
        assert!(!continue_success(100, 11, false, false, false, true, 1, 2));
        // Our own windows and no foreground never count.
        assert!(!continue_success(1, 11, true, false, false, true, 1, 2));
        assert!(!continue_success(2, 11, true, false, false, true, 1, 2));
        assert!(!continue_success(0, 0, true, false, false, true, 1, 2));
        assert!(!continue_success(100, 0, true, false, false, true, 1, 2));
    }
}
