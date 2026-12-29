//! In-game overlay (port of main/overlay.js): a transparent, always-on-top
//! window that shows the quick menu above whatever is in the foreground. It is
//! a normal separate window - nothing is injected into or read from the game.

use crate::util::{now_ms, send_to};
use crate::{games, launcher, winapi};
use serde_json::Value;
use std::{
    sync::{
        atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};

const LABEL: &str = "overlay";

/// Who a window belongs to: pid, process name (stem) and exe path when it
/// could be read. Kept for the window that was in front when the menu
/// opened, so the guard loop can tell "the same app, another of its
/// processes" (Epic's window is often EpicWebHelper's while the recorded
/// foreground was EpicGamesLauncher's, and either pid can die and be
/// replaced while the menu opens) from "somewhere else entirely" (the
/// Xbox switcher / Game Bar, which must never be fought).
#[derive(Clone, Default, Debug, PartialEq)]
pub(crate) struct ProcIdentity {
    pub pid: u32,
    pub name: String,
    pub path: String,
}

impl ProcIdentity {
    pub(crate) fn new(pid: u32, name: &str, path: &str) -> Self {
        let name = if name.is_empty() { crate::stores::proc_stem(path) } else { crate::stores::proc_stem(name) };
        Self { pid, name, path: path.to_string() }
    }

    fn exe_dir(&self) -> Option<String> {
        let p = self.path.trim().replace('/', "\\").to_ascii_lowercase();
        let (dir, _) = p.rsplit_once('\\')?;
        // Two unrelated programs sharing a system folder are not one app.
        if dir.is_empty() || dir.ends_with("\\windows") || dir.ends_with("\\windows\\system32") || dir.ends_with("\\windows\\syswow64") {
            return None;
        }
        Some(dir.to_string())
    }
}

/// Windows shell surfaces (Xbox switcher / Game Bar / Start / desktop):
/// the guard never fights these for focus, family or not.
pub(crate) fn is_shell_name(name: &str) -> bool {
    matches!(
        crate::stores::proc_stem(name).as_str(),
        "explorer" | "gamebar" | "gamebarftserver" | "xboxgamebar" | "shellexperiencehost" | "startmenuexperiencehost" | "searchhost" | "searchui" | "textinputhost" | "applicationframehost" | "lockapp"
    )
}

/// Is `pid` in the ancestor chain of `of` (bounded, cycle-safe), per a
/// process snapshot of (pid, parent pid, name)?
fn is_ancestor(pid: u32, of: u32, procs: &[(u32, u32, String)]) -> bool {
    let mut child = of;
    for _ in 0..16 {
        let Some(parent) = procs.iter().find(|p| p.0 == child).map(|p| p.1) else { return false };
        if parent == 0 || parent == child {
            return false;
        }
        if parent == pid {
            return true;
        }
        child = parent;
    }
    false
}

/// The same app, possibly through another of its processes: same pid, a
/// known store family (EpicGamesLauncher ↔ EpicWebHelper, steam ↔
/// steamwebhelper, …), the same exe folder, or parent/child in the
/// process tree. Pure: the snapshot is passed in.
pub(crate) fn same_app_family(a: &ProcIdentity, b: &ProcIdentity, procs: &[(u32, u32, String)]) -> bool {
    if a.pid == 0 || b.pid == 0 {
        return false;
    }
    if a.pid == b.pid {
        return true;
    }
    if crate::stores::same_store_family(&a.name, &b.name) {
        return true;
    }
    if let (Some(da), Some(db)) = (a.exe_dir(), b.exe_dir()) {
        if da == db {
            return true;
        }
    }
    is_ancestor(a.pid, b.pid, procs) || is_ancestor(b.pid, a.pid, procs)
}

/// Other pids that may own this app's window: its known store-family
/// processes (bounded). Descendants are deliberately not included: a
/// game Epic launched is Epic's descendant, and focusing it is not
/// focusing Epic. Same-folder windows are dirWindows' job (games.rs).
pub(crate) fn family_pids(target: &ProcIdentity, procs: &[(u32, u32, String)]) -> Vec<u32> {
    let mut out: Vec<u32> = Vec::new();
    for (pid, _, name) in procs {
        if *pid == 0 || *pid == target.pid || out.contains(pid) {
            continue;
        }
        if crate::stores::same_store_family(&target.name, name) {
            out.push(*pid);
        }
        if out.len() >= 4 {
            break;
        }
    }
    out
}

/// The stuck decision, pure: a menu the host thinks is up but that never
/// answered, one still "leaving" long after its wave should have ended,
/// or one whose window is not actually on screen. Ages in ms.
fn stuck_decision(visible: bool, opened: bool, shown_age_ms: i64, leaving: bool, leaving_age_ms: i64, window_visible: bool) -> bool {
    visible
        && ((!opened && shown_age_ms > 4000)
            || (leaving && leaving_age_ms > 2000)
            || (!window_visible && shown_age_ms > 1500))
}

/// The guard's opening grace, pure: never close for a foreign or
/// launcher foreground before the page answered overlay:open and ~2 s
/// passed since (multi-process apps swap foreground pids while
/// opening; the page watchdog remains the fail-safe when it never
/// answers). The focus dance before the guard starts can eat those
/// 2 s, so the grace also lasts until the menu has actually held the
/// foreground once — until then whoever is in front is the opening
/// still settling, not the user switching away. Capped from show()
/// so a menu that never lands still hands the screen back.
fn elsewhere_grace(opened: bool, opened_age_ms: i64, shown_age_ms: i64, held_foreground: bool) -> bool {
    !opened || opened_age_ms < 2000 || (!held_foreground && shown_age_ms < 6000)
}

/// Age of the page's answer; opened with no stamp yet (the stamp lands
/// a breath after the flag) counts as just opened, never as ancient.
fn opened_age(o: &OverlayState) -> i64 {
    let at = o.opened_at.load(Ordering::SeqCst);
    if at == 0 { 0 } else { now_ms() - at }
}

#[derive(Default)]
pub struct OverlayState {
    visible: AtomicBool,
    /// 'menu' (quick menu) or 'capture' (capture menu, never pauses the game)
    mode: Mutex<String>,
    prev_foreground: Mutex<Option<i64>>,
    /// Who that previous foreground window belonged to (pid/name/path):
    /// survives its pid dying or the app swapping foreground processes.
    prev_identity: Mutex<Option<ProcIdentity>>,
    /// When the page first answered overlay:open for this menu (the
    /// guard's elsewhere grace runs from here; ack_at keeps moving).
    opened_at: AtomicI64,
    /// When leave() started: a leaving menu still up long after is stuck.
    leaving_at: AtomicI64,
    hide_gen: AtomicU64,
    focus_gen: AtomicU64,
    toast_gen: AtomicU64,
    toast_shown: AtomicBool,
    toast_until: AtomicI64,
    /// Its page has loaded (and listens for the menu and notifications).
    ready: AtomicBool,
    /// The page answered overlay:open for the menu now showing (it is awake
    /// and navigable). The watchdog in show() checks it.
    opened: AtomicBool,
    /// Last time the page answered (overlay:opened, also the ping reply):
    /// a menu open over any app or game whose page stopped answering is
    /// frozen, however good it looks, and gets healed or handed back.
    ack_at: AtomicI64,
    /// When show() started: a menu still unanswered long after is stuck
    /// (visible to the host, nothing navigable on screen, pad swallowed).
    shown_at: AtomicI64,
    /// The user switched to the launcher while this menu was up (Xbox
    /// switcher): closing it stays in the launcher, never back to the game.
    over_launcher: AtomicBool,
    /// Bumped on every show / hide: a pending freeze checks it.
    sleep_gen: AtomicU64,
    /// Something chosen in the menu opens in the launcher: the window stays up
    /// until the launcher has drawn (the page's own close doesn't hide it).
    leaving: AtomicBool,
    /// The page shows the game's picture (overlay:cover answered).
    covered: AtomicBool,
    /// This menu is over a game in exclusive fullscreen, which no window can
    /// be drawn over: the game's picture is under the menu (it minimizes once
    /// the menu has the focus), and it goes back onto its monitor after.
    exclusive: AtomicBool,
    /// The last game window seen in exclusive fullscreen, and its monitor.
    fullscreen: Mutex<Option<(i64, (i32, i32, i32, i32))>>,
    /// That game's picture as the menu opened (a JPEG data URL).
    backdrop: Mutex<Option<String>>,
    /// The page has the picture up (overlay:backdrop answered).
    backdrop_up: AtomicBool,
    /// When the menu last handed the screen back to that game (hide_now):
    /// for a few seconds it may still be on its way back into fullscreen.
    returned_at: AtomicI64,
    /// That game's last good picture (its window, the data URL): a menu opened
    /// while it's on its way back, and Continue while it's minimized (neither
    /// can capture it then), show this one.
    picture: Mutex<Option<(i64, String)>>,
}

fn state(app: &AppHandle) -> &OverlayState {
    &launcher(app).inner().overlay
}

fn mode_now(app: &AppHandle) -> String {
    state(app).mode.lock().unwrap().clone()
}

pub fn visible(app: &AppHandle) -> bool {
    state(app).visible.load(Ordering::SeqCst)
}

pub fn hwnd(app: &AppHandle) -> isize {
    app.get_webview_window(LABEL).map(|w| games::hwnd_of(&w)).unwrap_or(0)
}

/// Release cached exclusive-fullscreen frame data once no games are running.
pub fn clear_picture(app: &AppHandle) {
    let o = state(app);
    *o.picture.lock().unwrap() = None;
    *o.fullscreen.lock().unwrap() = None;
    if !visible(app) {
        *o.backdrop.lock().unwrap() = None;
    }
}

pub fn toast_shown(app: &AppHandle) -> bool {
    state(app).toast_shown.load(Ordering::SeqCst)
}

pub fn mode(app: &AppHandle) -> String {
    state(app).mode.lock().unwrap().clone()
}

/// Create the (hidden) overlay window, so its page is ready before it is needed.
/// (Made at start-up, on the main thread: building it later from another
/// thread got stuck in Tauri.)
pub fn create(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(w) = app.get_webview_window(LABEL) {
        return Some(w);
    }
    let builder = WebviewWindowBuilder::new(app, LABEL, crate::blank_url())
        .title("PS5 Game Launcher Overlay")
        .visible(false)
        .focused(false)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        // Its own page loads; the page can't go anywhere else (will-navigate).
        // This also runs for the first load, so it can't simply say no.
        .on_navigation(|u| crate::stay_in_app(u) && u.path() == "/ui/overlay.html")
        .on_page_load(|w, p| {
            if matches!(p.event(), tauri::webview::PageLoadEvent::Finished) {
                // Its listeners are registered just after the load; then,
                // unless it is already wanted, it sleeps until it is.
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    let app = w.app_handle().clone();
                    state(&app).ready.store(true, Ordering::SeqCst);
                    if !visible(&app) && !toast_shown(&app) {
                        awake_window(&w, false);
                    }
                });
            }
        });
    let win = match crate::browser_args(builder).build() {
        Ok(w) => w,
        Err(e) => {
            eprintln!("[overlay] couldn't be made: {e}");
            return None;
        }
    };
    crate::webview2::tune(&win, false);
    // At the main screen's size from the start, so its page is laid out at
    // the size it will be shown at (it builds the menu once unseen: the first
    // open over a game had to lay everything out anew, a stutter).
    winapi::place_hidden(games::hwnd_of(&win), winapi::monitor_rect(0, 0, 1, 1));
    crate::protocol::map_folders_and_load(app, &win, "overlay.html");
    awake_window(&win, false);
    Some(win)
}

/// The overlay window with its page ready (made now if it wasn't yet).
async fn window(app: &AppHandle) -> Option<WebviewWindow> {
    let win = app.get_webview_window(LABEL).or_else(|| create(app))?;
    for _ in 0..100 {
        if state(app).ready.load(Ordering::SeqCst) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Some(win)
}

pub fn destroy(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
    }
    state(app).ready.store(false, Ordering::SeqCst);
    state(app).visible.store(false, Ordering::SeqCst);
}

/// Shown: full speed. Hidden: the page counts as hidden (no animation frames),
/// keeps as little memory as it can and, once loaded, is frozen (WebView2's
/// TrySuspend) until it shows again: ~50 MB less while nothing is over a game.
fn awake_window(win: &WebviewWindow, on: bool) {
    let gen = state(win.app_handle()).sleep_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let _ = win.with_webview(move |w| unsafe {
        let _ = w.controller().SetIsVisible(on);
    });
    if on {
        crate::webview2::memory_low(win, false);
        // A TrySuspend from the last close can still be in flight and land
        // after this reopen, freezing the page of a menu that is on screen
        // (it showed, but nothing moved). Saying "visible" again a moment
        // later resumes it either way.
        let w = win.clone();
        tauri::async_runtime::spawn(async move {
            for ms in [350, 1200] {
                tokio::time::sleep(Duration::from_millis(ms)).await;
                if state(w.app_handle()).sleep_gen.load(Ordering::SeqCst) != gen {
                    return; // hidden again meanwhile
                }
                let _ = w.with_webview(move |wv| unsafe {
                    let _ = wv.controller().SetIsVisible(true);
                });
            }
        });
        return;
    }
    // Frozen a moment later, once the closing sound has played: frozen at
    // once, it stopped mid-way and the rest played when the menu next opened.
    let w = win.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        let st = state(w.app_handle());
        if st.sleep_gen.load(Ordering::SeqCst) != gen {
            return; // shown again meanwhile
        }
        crate::webview2::memory_low(&w, true);
        if st.ready.load(Ordering::SeqCst) {
            crate::webview2::suspend(&w);
        }
    });
}

fn awake(app: &AppHandle, on: bool) {
    if let Some(w) = app.get_webview_window(LABEL) {
        awake_window(&w, on);
    }
}

/// The monitor of the current foreground window (the game), else the
/// primary, with that window and who it belongs to (fgGet's pid/name).
async fn target_rect(app: &AppHandle) -> ((i32, i32, i32, i32), Option<i64>, Option<ProcIdentity>) {
    let fg = launcher(app).system.foreground().await;
    let n = |v: &Value, k: &str| crate::util::num(&v[k]) as i32;
    let ident = |f: &Value| {
        let pid = crate::util::num(&f["pid"]) as u32;
        (pid != 0).then(|| ProcIdentity::new(pid, f["name"].as_str().unwrap_or(""), ""))
    };
    match fg {
        Some(f) if n(&f, "w") > 0 => (winapi::monitor_rect(n(&f, "x"), n(&f, "y"), n(&f, "w"), n(&f, "h")), f["hwnd"].as_i64().filter(|h| *h != 0), ident(&f)),
        Some(f) => (winapi::monitor_rect(0, 0, 1, 1), f["hwnd"].as_i64().filter(|h| *h != 0), ident(&f)),
        None => (winapi::monitor_rect(0, 0, 1, 1), None, None),
    }
}

/// Read a process's exe path through the helper (bounded; "" when it
/// can't be read — the name/family checks still apply without it).
pub(crate) async fn proc_path(app: &AppHandle, pid: u32) -> String {
    if pid == 0 {
        return String::new();
    }
    let sys = launcher(app).system.clone();
    let req = sys.request("procPath", serde_json::json!({ "pid": pid }), 4000);
    tokio::time::timeout(Duration::from_millis(350), req)
        .await
        .ok()
        .and_then(|r| r.ok())
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default()
}

/// A notification over the game: the window is shown without focus and lets
/// every click through, so the game keeps running as before.
pub async fn popup(app: &AppHandle, n: Value) {
    let Some(win) = window(app).await else { return };
    games::set_sleep(app, false);
    awake(app, true);
    send_to(app, LABEL, "overlay:toast", n.clone());
    let o = state(app);
    let until = now_ms() + n["duration"].as_i64().filter(|d| *d > 0).unwrap_or(5000) + 900;
    o.toast_until.fetch_max(until, Ordering::SeqCst);
    // While a menu is open the toast shows in it; hide_now keeps it up after.
    if visible(app) {
        return;
    }
    if !o.toast_shown.load(Ordering::SeqCst) {
        let (rect, _, _) = target_rect(app).await;
        if visible(app) {
            return; // the menu took over while the helper was answering
        }
        let _ = win.set_ignore_cursor_events(true);
        winapi::show_topmost_at(games::hwnd_of(&win), rect);
        o.toast_shown.store(true, Ordering::SeqCst);
    }
    // Performance Mode gives high priority back while a toast is up.
    crate::performance::reconcile(app);
    hold_for_toasts(app);
}

/// Keep the (click-through) window up until the last toast is gone.
fn hold_for_toasts(app: &AppHandle) {
    let o = state(app);
    let gen = o.toast_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let wait = (o.toast_until.load(Ordering::SeqCst) - now_ms()).max(0) as u64;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(wait)).await;
        let o = state(&app);
        if o.toast_gen.load(Ordering::SeqCst) != gen {
            return;
        }
        o.toast_shown.store(false, Ordering::SeqCst);
        if let Some(win) = app.get_webview_window(LABEL) {
            if !visible(&app) {
                winapi::hide_window(games::hwnd_of(&win));
                awake(&app, false);
            }
            let _ = win.set_ignore_cursor_events(false);
        }
        if !visible(&app) {
            // Toast gone over a running game: freeze again at once.
            games::refreeze_after_menu(&app);
        }
    });
}

/// Is the foreground window the same app the menu opened over, through
/// any of its processes? Returns its identity when it is (so the caller
/// can remember that window). Shell surfaces never count. The cheap
/// checks (same pid, known store family by name) run first; the exe
/// path and a process snapshot are only read when they don't decide.
async fn fg_is_prev_family(app: &AppHandle, fg_hwnd: i64, fg_name: &str) -> Option<ProcIdentity> {
    let prev = state(app).prev_identity.lock().unwrap().clone()?;
    let pid = winapi::window_pid(fg_hwnd as isize);
    if pid == 0 || pid == std::process::id() {
        return None;
    }
    let mut fg = ProcIdentity::new(pid, fg_name, "");
    if is_shell_name(&fg.name) {
        return None;
    }
    if same_app_family(&prev, &fg, &[]) {
        return Some(fg);
    }
    fg.path = proc_path(app, pid).await;
    if fg.name.is_empty() {
        fg.name = crate::stores::proc_stem(&fg.path);
        if is_shell_name(&fg.name) {
            return None;
        }
    }
    if same_app_family(&prev, &fg, &[]) {
        return Some(fg);
    }
    if crate::stores::store_family(&prev.name).is_some() {
        // A store's descendant in front is a game it launched, not the
        // store: name/folder (checked above) decide, never ancestry.
        return None;
    }
    let procs = tauri::async_runtime::spawn_blocking(winapi::processes).await.unwrap_or_default();
    if fg.name.is_empty() {
        if let Some((_, _, name)) = procs.iter().find(|p| p.0 == pid) {
            fg.name = crate::stores::proc_stem(name);
            if is_shell_name(&fg.name) {
                return None;
            }
        }
    }
    same_app_family(&prev, &fg, &procs).then_some(fg)
}

/// Show the quick menu (or the capture menu) over the game, on the game's monitor.
pub async fn show(app: &AppHandle, info: Value) {
    let Some(win) = window(app).await else { return };
    let l = launcher(app);
    let o = state(app);
    if o.visible.swap(true, Ordering::SeqCst) {
        return;
    }
    // A close, a game exit or navigation can arrive during any helper call.
    // An older show must never bring a hidden window back or reclaim focus.
    let token = o.focus_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let current = || visible(app) && o.focus_gen.load(Ordering::SeqCst) == token;
    *o.mode.lock().unwrap() = info["mode"].as_str().filter(|m| !m.is_empty()).unwrap_or("menu").to_string();
    games::set_sleep(app, false);
    awake(app, true);
    o.hide_gen.fetch_add(1, Ordering::SeqCst);
    o.toast_gen.fetch_add(1, Ordering::SeqCst);
    o.toast_shown.store(false, Ordering::SeqCst);
    let _ = win.set_ignore_cursor_events(false);
    o.leaving.store(false, Ordering::SeqCst);
    o.leaving_at.store(0, Ordering::SeqCst);
    o.covered.store(false, Ordering::SeqCst);
    o.opened.store(false, Ordering::SeqCst);
    o.opened_at.store(0, Ordering::SeqCst);
    o.ack_at.store(0, Ordering::SeqCst);
    o.over_launcher.store(false, Ordering::SeqCst);
    o.shown_at.store(now_ms(), Ordering::SeqCst);
    let (mut rect, mut prev, mut prev_ident) = target_rect(app).await;
    if !current() {
        return;
    }
    let hwnd = games::hwnd_of(&win);
    // Opened again while an exclusive-fullscreen game is still on its way
    // back from the last menu (this window may still be up, and the game not
    // fullscreen yet): that game is still the one under the menu. (Without
    // this the menu took itself for the game: no picture, and closing it gave
    // the focus to itself, leaving the game frozen behind it.)
    let returning = (*o.fullscreen.lock().unwrap()).filter(|(g, _)| now_ms() - o.returned_at.load(Ordering::SeqCst) < 5000 && winapi::is_window(*g as isize));
    if let Some((g, _)) = returning {
        if prev.is_none_or(|h| h == g || h as isize == hwnd || h as isize == games::main_hwnd(app)) {
            prev = Some(g);
            let pid = winapi::window_pid(g as isize);
            if prev_ident.as_ref().is_none_or(|i| i.pid != pid) {
                prev_ident = (pid != 0).then(|| ProcIdentity::new(pid, "", ""));
            }
        }
    }
    *o.prev_foreground.lock().unwrap() = prev;
    // Who was in front, for the guard loop's family check. Our own
    // windows are not an app to hand focus back to.
    let prev_ident = prev_ident.filter(|i| prev.is_some_and(|h| h as isize != hwnd && h as isize != games::main_hwnd(app)) && i.pid != std::process::id());
    *o.prev_identity.lock().unwrap() = prev_ident.clone();
    if crate::debug::on() {
        crate::debug::note("overlay", serde_json::json!({ "show": true, "prevHwnd": prev, "prevPid": prev_ident.as_ref().map(|i| i.pid), "prevName": prev_ident.as_ref().map(|i| i.name.clone()), "launcherInFront": games::launcher_in_front(app) }));
    }
    // Its exe path (same-folder family check), fetched beside the
    // opening so the menu never waits on it; the name alone already
    // covers the known store families if this lands late or never.
    if let Some(ident) = prev_ident.filter(|i| i.path.is_empty()) {
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            let path = proc_path(&app2, ident.pid).await;
            if path.is_empty() {
                return;
            }
            let o = state(&app2);
            if o.focus_gen.load(Ordering::SeqCst) != token {
                return;
            }
            if let Some(cur) = o.prev_identity.lock().unwrap().as_mut().filter(|c| c.pid == ident.pid) {
                cur.path = path;
                if cur.name.is_empty() {
                    cur.name = crate::stores::proc_stem(&cur.path.clone());
                }
            }
        });
    }
    // A game in exclusive fullscreen: no window shows over it, and it
    // minimizes once the menu has the focus (the desktop showed through the
    // menu). Its picture is taken first and goes under the menu, so the game
    // looks paused; when the menu closes it goes back onto this monitor.
    let mut info = info;
    let game = prev.filter(|h| *h as isize != hwnd && *h as isize != games::main_hwnd(app));
    // Also covers games launched outside the UI or with a late window handoff.
    if let Some(h) = game {
        if crate::monitor::follow_window(app, h as isize).await {
            info["running"] = l.monitor.list();
        }
        if !current() {
            return;
        }
    }
    let fullscreen_now = game.is_some() && winapi::exclusive_fullscreen();
    let on_its_way = game.is_some() && returning.is_some_and(|(g, _)| Some(g) == game);
    let exclusive = fullscreen_now || on_its_way;
    o.exclusive.store(exclusive, Ordering::SeqCst);
    o.backdrop_up.store(false, Ordering::SeqCst);
    *o.backdrop.lock().unwrap() = None;
    if let Some(g) = game.filter(|_| exclusive) {
        // On its way back it may still be minimized or on its windowed place:
        // its own monitor is the one it had.
        match returning.filter(|_| on_its_way) {
            Some((_, r)) => rect = r,
            None => {
                if let Some(m) = winapi::window_monitor_rect(g as isize) {
                    rect = m;
                }
            }
        }
        *o.fullscreen.lock().unwrap() = Some((g, rect));
        // Not fullscreen yet (or minimized): its window has no good picture
        // now, so the last one stands in.
        let fresh = if fullscreen_now && !winapi::is_iconic(g as isize) {
            l.system
                .request("captureWindow", serde_json::json!({ "hwnd": g, "width": rect.2.clamp(640, 3840) }), 900)
                .await
                .ok()
                .and_then(|v| v["data"].as_str().map(|d| format!("data:image/jpeg;base64,{d}")))
        } else {
            None
        };
        if !current() {
            return;
        }
        if let Some(f) = &fresh {
            *o.picture.lock().unwrap() = Some((g, f.clone()));
        }
        let frame = fresh.or_else(|| o.picture.lock().unwrap().as_ref().filter(|(h, _)| *h == g).map(|(_, p)| p.clone()));
        // (Without a picture: black rather than the desktop.)
        info["backdrop"] = frame.clone().map_or(Value::Bool(true), Value::String);
        *o.backdrop.lock().unwrap() = frame;
        crate::debug::note("overlay", serde_json::json!({ "exclusive": true, "picture": o.backdrop.lock().unwrap().is_some() }));
    }
    let info_again = info.clone();
    winapi::show_topmost_at(hwnd, rect);
    winapi::move_top(hwnd);
    // Awake again now the window is really up: resuming a suspended page
    // only counts once it is visible. The open event goes only after this:
    // sent to a still-suspended page it was lost, and the host then held a
    // transparent, focused window over the game — no menu on screen, the
    // pad forwarded to a page with nothing open, the game dead under it.
    awake(app, true);
    // The page must not still believe it is asleep behind the game (that
    // stops its controller polling): said again here, idempotent there.
    crate::util::send_to(app, LABEL, "app:sleep", false);
    // Pad forwarding on before the menu is even asked to open, so the
    // controller works the moment it shows (keyboard working and pad dead
    // was this landing late). Bounded; the focus loop re-asserts it.
    let _ = tokio::time::timeout(Duration::from_millis(800), l.system.set_pad_forward(true)).await;
    if !current() {
        return;
    }
    send_to(app, LABEL, "overlay:open", info);
    if exclusive {
        // The picture goes under the menu before focus is claimed (0.3 s at most).
        for _ in 0..30 {
            if o.backdrop_up.load(Ordering::SeqCst) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
    if !current() {
        return;
    }
    // Watchdog from the moment the menu is asked for, not after the focus
    // dance: the page must answer overlay:open. A menu whose page never
    // woke (suspended, starved behind a game at 100% CPU) looks frozen and
    // swallows the pad; wake it once more, ask again, and if it still does
    // not answer, close it and hand the game back — navigable or not at
    // all, never open and frozen, never invisible with the pad trapped.
    {
        let app = app.clone();
        let info = info_again.clone();
        tauri::async_runtime::spawn(async move {
            for attempt in 0..3 {
                tokio::time::sleep(Duration::from_millis(1200)).await;
                let o = state(&app);
                if !visible(&app) || o.focus_gen.load(Ordering::SeqCst) != token || o.opened.load(Ordering::SeqCst) {
                    return;
                }
                crate::debug::note("overlay", serde_json::json!({ "pageAsleep": attempt }));
                if attempt < 2 {
                    awake(&app, true);
                    let _ = tokio::time::timeout(Duration::from_millis(800), launcher(&app).system.set_pad_forward(true)).await;
                    if let Some(w) = app.get_webview_window(LABEL) {
                        crate::webview2::focus_page(&w);
                    }
                    send_to(&app, LABEL, "overlay:open", info.clone());
                } else {
                    hide_now_reason(&app, !games::launcher_in_front(&app), "page-never-opened").await;
                }
            }
        });
    }
    on_visibility(app, true).await;
    // Ready to take the game's picture (Home's wave starts from it): the
    // capture device is made once, here, rather than when Home is pressed.
    // (A moment later: not while the menu's opening frames are drawn.)
    if mode_now(app) != "capture" {
        let sys = l.system.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(800)).await;
            let _ = sys.request("captureWarm", serde_json::json!({}), 5000).await;
        });
    }
    // Take focus so the game stops reacting to input while the menu is open
    // (games read the controller only while they are the foreground window).
    // Fullscreen games sometimes take it straight back, so keep claiming it.
    if exclusive {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { keep_game_down(&app, token).await });
    }
    // Claim focus and verify it actually landed (fullscreen games and
    // foreground-lock quirks can refuse the first tries). A menu that never
    // gets focus would sit over the game swallowing nothing and navigating
    // nowhere, so after a bounded retry it closes and hands focus back.
    let mut focused = false;
    // Any app or game in front, not only fullscreen games: some apps
    // (Electron launchers and stores among them) take the foreground
    // straight back, so claim it the same bounded number of times and
    // put the page itself in focus on every try.
    for _ in 0..12 {
        if !current() {
            return;
        }
        if l.system.focus_window(hwnd).await || winapi::foreground_hwnd() == hwnd {
            focused = true;
            break;
        }
        let _ = win.set_focus();
        winapi::move_top(hwnd);
        crate::webview2::focus_page(&win);
        tokio::time::sleep(Duration::from_millis(160)).await;
        if winapi::foreground_hwnd() == hwnd {
            focused = true;
            break;
        }
    }
    if !current() {
        return;
    }
    if crate::debug::on() {
        let fg = winapi::foreground_hwnd();
        crate::debug::note("overlay", serde_json::json!({ "focusResult": focused || fg == hwnd, "fgHwnd": fg, "fgPid": winapi::window_pid(fg), "opened": o.opened.load(Ordering::SeqCst) }));
    }
    if !focused && winapi::foreground_hwnd() != hwnd {
        // The app under the menu kept taking the foreground back (a
        // multi-process store swapping windows): if the page answered,
        // the menu is up and navigable by pad, and the guard loop below
        // keeps reclaiming focus from that same app — closing here was
        // the menu "not opening" inside Epic at all. A foreign
        // foreground (switcher/Game Bar) still closes it.
        let fg = winapi::foreground_hwnd() as i64;
        let family = if o.opened.load(Ordering::SeqCst) { fg_is_prev_family(app, fg, "").await } else { None };
        if !current() {
            return;
        }
        // The launcher itself in front here is the same opening dance
        // the guard now gives grace to: the game/app lost the
        // foreground and Windows handed it to the home screen behind.
        // Closing here threw the user onto Home without Home ever
        // being pressed, through the door before the guard. The guard
        // below reclaims during the grace and only treats a settled
        // launcher-in-front as the user's switch.
        let launcher_front = fg == games::main_hwnd(app) as i64;
        let in_grace = elsewhere_grace(o.opened.load(Ordering::SeqCst), opened_age(o), now_ms() - o.shown_at.load(Ordering::SeqCst), false);
        if family.is_none() && !launcher_front && !in_grace {
            hide_now_reason(app, !state(app).over_launcher.load(Ordering::SeqCst), "focus-failed").await;
            return;
        }
    }
    crate::webview2::focus_page(&win);
    let app = app.clone();
    let info_loop = info_again.clone();
    tauri::async_runtime::spawn(async move {
        let mut elsewhere = 0;
        let mut held_foreground = false;
        let mut beat = 0u64;
        let mut healed_at = 0i64;
        // (prev pid, fg pid, same family): a foreign foreground that
        // stays (Game Bar) must not re-read paths/snapshots every beat.
        let mut family_cache: Option<(u32, u32, bool)> = None;
        loop {
            tokio::time::sleep(Duration::from_millis(400)).await;
            beat += 1;
            let l = launcher(&app);
            if !visible(&app) || state(&app).focus_gen.load(Ordering::SeqCst) != token {
                return;
            }
            // Keep the pad forwarded for as long as the menu is up: if the
            // first flip was lost or landed late, this heals it within a
            // beat instead of leaving a menu the controller can't move.
            let _ = tokio::time::timeout(Duration::from_millis(800), l.system.set_pad_forward(true)).await;
            if !visible(&app) || state(&app).focus_gen.load(Ordering::SeqCst) != token {
                return;
            }
            // The page must keep answering while the menu is up over any
            // app or game. A page frozen after opening (a late suspend
            // landing, starved behind the app) shows a menu nothing can
            // move: wake it, focus it and ask again; if it still does not
            // answer, close and hand the controller back — never leave
            // an open, dead menu trapping the pad.
            if beat % 3 == 0 {
                send_to(&app, LABEL, "overlay:ping", Value::Null);
            }
            let ack = state(&app).ack_at.load(Ordering::SeqCst);
            if state(&app).opened.load(Ordering::SeqCst) && ack > 0 && now_ms() - ack > 3600 {
                if now_ms() - ack > 9000 {
                    crate::debug::note("overlay", serde_json::json!({ "pageDead": true }));
                    hide_now_reason(&app, !games::launcher_in_front(&app), "page-dead").await;
                    return;
                }
                if now_ms() - healed_at > 3600 {
                    healed_at = now_ms();
                    crate::debug::note("overlay", serde_json::json!({ "pageHeal": true }));
                    awake(&app, true);
                    send_to(&app, LABEL, "app:sleep", false);
                    if let Some(w) = app.get_webview_window(LABEL) {
                        crate::webview2::focus_page(&w);
                    }
                    send_to(&app, LABEL, "overlay:open", info_loop.clone());
                }
            }
            let fg_info = l.system.foreground().await;
            let Some(fg) = fg_info.as_ref().and_then(|f| f["hwnd"].as_i64()) else { continue };
            let fg_name = fg_info.as_ref().and_then(|f| f["name"].as_str()).unwrap_or("");
            if fg == hwnd as i64 {
                elsewhere = 0;
                held_foreground = true;
                continue;
            }
            if fg == games::main_hwnd(&app) as i64 {
                // The launcher itself in front. Only once the menu has
                // settled is that the user switching to it (Xbox
                // switcher): the menu goes quietly and focus stays in
                // the launcher. During the opening dance it is just as
                // likely the game/app under the menu losing the
                // foreground and Windows handing it to the next window,
                // the launcher full-screen behind — closing then threw
                // the user out of the game onto the home screen without
                // Home ever being pressed, in any game or app, fullscreen
                // or borderless. Same opening grace foreign windows get:
                // reclaim the menu's focus instead, and judge only
                // after the page answered and ~2 s passed.
                let o = state(&app);
                if elsewhere_grace(o.opened.load(Ordering::SeqCst), opened_age(o), now_ms() - o.shown_at.load(Ordering::SeqCst), held_foreground) {
                    elsewhere = 0;
                    l.system.focus_window(hwnd).await;
                    if state(&app).focus_gen.load(Ordering::SeqCst) != token {
                        return;
                    }
                    winapi::move_top(hwnd);
                    if let Some(w) = app.get_webview_window(LABEL) {
                        crate::webview2::focus_page(&w);
                    }
                    continue;
                }
                state(&app).over_launcher.store(true, Ordering::SeqCst);
                hide_now_reason(&app, false, "switched-to-launcher").await;
                return;
            }
            let prev = *state(&app).prev_foreground.lock().unwrap();
            // The same app/game in front again — its own window, a
            // sibling window of the same process, or another process of
            // the same app (EpicGamesLauncher ↔ EpicWebHelper, steam ↔
            // steamwebhelper, a child owning the window; the recorded
            // pid may even be dead): claim focus again for the menu,
            // and remember that window/identity so closing hands focus
            // back to the right place. Any other window is never
            // fought: a held PS belongs to the Xbox switcher, and
            // stealing the foreground back from it would break that.
            let fg_pid = winapi::window_pid(fg as isize);
            let prev_pid = state(&app).prev_identity.lock().unwrap().as_ref().map(|i| i.pid).unwrap_or(0);
            let family = if Some(fg) == prev {
                Some(ProcIdentity::new(fg_pid, fg_name, ""))
            } else if family_cache.is_some_and(|(p, f, same)| p == prev_pid && f == fg_pid && !same) {
                None
            } else {
                let found = fg_is_prev_family(&app, fg, fg_name).await;
                family_cache = Some((prev_pid, fg_pid, found.is_some()));
                found
            };
            if state(&app).focus_gen.load(Ordering::SeqCst) != token {
                return;
            }
            if let Some(ident) = family {
                elsewhere = 0;
                if Some(fg) != prev {
                    *state(&app).prev_foreground.lock().unwrap() = Some(fg);
                    // Keep the richer record: a path already read for
                    // this app beats the bare name fgGet gave.
                    let mut slot = state(&app).prev_identity.lock().unwrap();
                    let keep_path = slot.as_ref().filter(|i| i.pid == ident.pid).map(|i| i.path.clone()).unwrap_or_default();
                    *slot = Some(ProcIdentity { path: if ident.path.is_empty() { keep_path } else { ident.path }, ..ident });
                    family_cache = None;
                }
                l.system.focus_window(hwnd).await;
                if state(&app).focus_gen.load(Ordering::SeqCst) != token {
                    return;
                }
                winapi::move_top(hwnd);
                if let Some(w) = app.get_webview_window(LABEL) {
                    crate::webview2::focus_page(&w);
                }
            } else {
                // Somewhere else entirely (Game Bar, the Xbox switcher):
                // don't fight it for focus. But not in the first
                // moments: until the page answered overlay:open and
                // ~2 s passed, a foreign foreground is just as likely
                // the app under the menu still swapping its processes
                // around — closing then was the menu never appearing.
                // The page watchdog is the fail-safe if it never answers.
                let o = state(&app);
                if elsewhere_grace(o.opened.load(Ordering::SeqCst), opened_age(o), now_ms() - o.shown_at.load(Ordering::SeqCst), held_foreground) {
                    elsewhere = 0;
                    continue;
                }
                elsewhere += 1;
                if elsewhere >= 2 {
                    if crate::debug::on() {
                        let prev_ident = state(&app).prev_identity.lock().unwrap().clone();
                        crate::debug::note("overlay", serde_json::json!({ "guardClose": true, "fgHwnd": fg, "fgPid": fg_pid, "fgName": fg_name, "prevHwnd": prev, "prevPid": prev_ident.as_ref().map(|i| i.pid), "prevName": prev_ident.as_ref().map(|i| i.name.clone()) }));
                    }
                    hide_now_reason(&app, false, "elsewhere").await;
                    return;
                }
            }
        }
    });
}

/// An exclusive-fullscreen game that lost the focus to the menu leaves
/// fullscreen: some minimize, some go back to the windowed place they had
/// before (another monitor, even), some keep the screen (and the menu can't be
/// seen). Minimized, all of them stay out of sight until the menu closes
/// (hide_now puts them back onto their monitor). Watched for the first second.
async fn keep_game_down(app: &AppHandle, token: u64) {
    let Some(g) = state(app).fullscreen.lock().unwrap().map(|(g, _)| g as isize) else { return };
    let mut noted = false;
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        if !visible(app) || state(app).focus_gen.load(Ordering::SeqCst) != token || !winapi::is_window(g) {
            return;
        }
        if winapi::foreground_hwnd() != g && !winapi::is_iconic(g) {
            if !noted {
                noted = true;
                crate::debug::note("overlay", serde_json::json!({ "minimized": true }));
            }
            winapi::minimize_quietly(g);
        }
    }
}

/// Who the menu opened over (pid), so a game ending in the
/// background does not close a menu that is over something else.
pub fn prev_pid(app: &AppHandle) -> u32 {
    state(app).prev_identity.lock().unwrap().as_ref().map(|i| i.pid).unwrap_or(0)
}

/// The window that was in front when the menu opened: the game's.
pub fn game_window(app: &AppHandle) -> Option<i64> {
    state(app).prev_foreground.lock().unwrap().filter(|h| *h != 0)
}

/// Opening something in the launcher from the menu (overlay:navigate): the
/// launcher comes up under the menu, which goes once the launcher has drawn
/// (launcher:drawn), or after `ms` at most. Until then the page's own close
/// doesn't hide it: the game must never be in front in between (it would
/// take the ✕ that chose Home, and the virtual controller would unmute).
pub fn leave(app: &AppHandle, ms: u64) {
    let o = state(app);
    o.leaving.store(true, Ordering::SeqCst);
    o.leaving_at.store(now_ms(), Ordering::SeqCst);
    release_focus(app);
    let gen = o.hide_gen.load(Ordering::SeqCst);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(ms)).await;
        if state(&app).hide_gen.load(Ordering::SeqCst) == gen {
            hide_now_reason(&app, false, "leave-timeout").await;
        }
    });
}

/// The launcher has drawn Home behind us. With the game's picture up, this
/// window plays the wave itself (a hole out of the Home button, Home behind
/// it) and goes when it's done (overlay:left): it's on screen throughout, so
/// nothing of the launcher's can show before its time. Without one it goes
/// at once (the launcher plays the wave then).
pub async fn left(app: &AppHandle) {
    if !leaving(app) {
        return;
    }
    if state(app).covered.load(Ordering::SeqCst) {
        send_to(app, LABEL, "overlay:reveal", Value::Null);
    } else {
        hide_now_reason(app, false, "left").await;
    }
}

/// The page's wave is over.
pub async fn done(app: &AppHandle) {
    if leaving(app) {
        hide_now_reason(app, false, "left-done").await;
    }
}

/// Before the launcher comes up behind it: the page puts the game's picture
/// under its closing menu, so what shows through it is the game (frozen, as
/// it is) and never the launcher. `from`: where the Home button is (the
/// wave's start). Waits (0.3 s at most) for the page to say it's up.
pub async fn cover(app: &AppHandle, frame: &str, from: &Value) -> bool {
    let o = state(app);
    o.covered.store(false, Ordering::SeqCst);
    send_to(app, LABEL, "overlay:cover", serde_json::json!({ "frame": frame, "from": from }));
    for _ in 0..30 {
        if o.covered.load(Ordering::SeqCst) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    false
}

pub fn set_covered(app: &AppHandle) {
    state(app).covered.store(true, Ordering::SeqCst);
}

/// The page answered overlay:open: it is awake and the menu navigable.
pub fn set_opened(app: &AppHandle) {
    let o = state(app);
    // First answer only: ping replies also land here, and the guard's
    // elsewhere grace runs from the menu actually opening.
    if !o.opened.swap(true, Ordering::SeqCst) {
        o.opened_at.store(now_ms(), Ordering::SeqCst);
        if crate::debug::on() {
            crate::debug::note("overlay", serde_json::json!({ "opened": true, "shownAgeMs": now_ms() - o.shown_at.load(Ordering::SeqCst) }));
        }
    }
    o.ack_at.store(now_ms(), Ordering::SeqCst);
}

/// The page has the exclusive-fullscreen game's picture up (overlay:backdrop).
pub fn set_backdrop_up(app: &AppHandle) {
    state(app).backdrop_up.store(true, Ordering::SeqCst);
}

/// The exclusive-fullscreen game's picture taken as this menu opened (the
/// game is minimized behind it, so it can't be captured now).
pub fn backdrop(app: &AppHandle) -> Option<String> {
    if !visible(app) {
        return None;
    }
    state(app).backdrop.lock().unwrap().clone()
}

/// The last good picture of `pid`'s exclusive-fullscreen window, taken as a
/// menu opened over it: Continue's wave shows it while the game is minimized.
pub fn picture_of(app: &AppHandle, pid: u32) -> Option<String> {
    let (h, _) = fullscreen_window_of(app, pid)?;
    state(app).picture.lock().unwrap().as_ref().filter(|(g, _)| *g as isize == h).map(|(_, p)| p.clone())
}

/// The emergency return is about to take the screen from this game
/// window: remember it (and its monitor) the way a quick menu over an
/// exclusive-fullscreen game does, so Back to Game / Continue can put it
/// back onto its monitor instead of one blind focus try at a minimized
/// window, which is what failed after the emergency return.
pub fn note_game_window(app: &AppHandle, hwnd: isize) {
    if hwnd == 0 || hwnd == games::main_hwnd(app) || hwnd == self::hwnd(app) || !winapi::is_window(hwnd) {
        return;
    }
    if let Some(rect) = winapi::window_monitor_rect(hwnd) {
        *state(app).fullscreen.lock().unwrap() = Some((hwnd as i64, rect));
    }
}

/// The window of `pid` last seen in exclusive fullscreen, and its monitor:
/// Continue brings it back onto that monitor (see focus_window_onto).
pub fn fullscreen_window_of(app: &AppHandle, pid: u32) -> Option<(isize, (i32, i32, i32, i32))> {
    let (h, rect) = (*state(app).fullscreen.lock().unwrap())?;
    let h = h as isize;
    (winapi::is_window(h) && winapi::window_pid(h) == pid).then_some((h, rect))
}

pub fn leaving(app: &AppHandle) -> bool {
    visible(app) && state(app).leaving.load(Ordering::SeqCst)
}

/// Stop taking the focus back (show's loop): the launcher is coming up in
/// front of the game and keeps it.
pub fn release_focus(app: &AppHandle) {
    state(app).focus_gen.fetch_add(1, Ordering::SeqCst);
}

/// The host thinks the menu is up but its page never answered: nothing
/// navigable is on screen and the pad is trapped. Never treat that as an
/// open menu (the PS button then "closed" it by handing focus back to the
/// game, even from the launcher).
pub fn stuck(app: &AppHandle) -> bool {
    let o = state(app);
    let now = now_ms();
    stuck_decision(
        visible(app),
        o.opened.load(Ordering::SeqCst),
        now - o.shown_at.load(Ordering::SeqCst),
        o.leaving.load(Ordering::SeqCst),
        now - o.leaving_at.load(Ordering::SeqCst),
        winapi::is_visible(hwnd(app)),
    )
}

/// Ask the overlay page to play its closing animation (it calls hide_now after).
pub fn request_close(app: &AppHandle) {
    if !visible(app) {
        return;
    }
    if stuck(app) {
        // Force it down (leaving too long, window not on screen, page
        // never answered) so the next PS opens a fresh menu.
        let app = app.clone();
        tauri::async_runtime::spawn(async move { hide_now_reason(&app, !games::launcher_in_front(&app), "stuck").await });
        return;
    }
    if leaving(app) {
        return;
    }
    send_to(app, LABEL, "overlay:close", Value::Null);
    let gen = state(app).hide_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(900)).await;
        if state(&app).hide_gen.load(Ordering::SeqCst) == gen {
            hide_now_reason(&app, true, "close-timeout").await;
        }
    });
}

pub async fn hide_now(app: &AppHandle, restore_focus: bool) {
    hide_now_reason(app, restore_focus, "unspecified").await
}

/// hide_now with the reason recorded (debug mode only): which gate
/// closed the menu is the first thing a "menu didn't open" report needs.
pub async fn hide_now_reason(app: &AppHandle, restore_focus: bool, reason: &str) {
    // Already back in the launcher: closing a menu must never yank focus
    // back into the game from under the user. While the menu is up the
    // overlay itself holds focus, so launcher_in_front() alone misses the
    // launcher sitting right behind it — over_launcher remembers the
    // switch, and a menu opened from the launcher counts too.
    let over_launcher = state(app).over_launcher.load(Ordering::SeqCst)
        || games::launcher_in_front(app)
        || *state(app).prev_foreground.lock().unwrap() == Some(games::main_hwnd(app) as i64);
    // A real foreign window in front (another app the user switched
    // to through Xbox, the switcher itself) keeps the focus: closing
    // routes that restore blindly — close timeout, page dead, the
    // page's own closed — must not yank it back into the game. The
    // menu window itself, the launcher and the window under the menu
    // are not foreign.
    let fg_now = winapi::foreground_hwnd() as i64;
    let prev_now = *state(app).prev_foreground.lock().unwrap();
    let foreign_front = fg_now != 0
        && fg_now != hwnd(app) as i64
        && fg_now != games::main_hwnd(app) as i64
        && Some(fg_now) != prev_now;
    // Leaving through the menu to the launcher (Home, Library,
    // Settings… with the game still open behind): show_launcher
    // claimed the main window's focus while this overlay was still
    // in front covering it, and nobody claimed it again once the
    // overlay hid — Windows handed the foreground elsewhere and the
    // home screen showed without answering the controller until a
    // mouse click (his report, 2026-12-29). The destination is the
    // launcher, so claim its focus after hiding, below. A foreign
    // window in front still wins: switching away through Xbox
    // during the wave is never fought.
    let to_launcher = state(app).leaving.load(Ordering::SeqCst)
        || matches!(reason, "left" | "left-done" | "leave-timeout");
    let restore_focus = restore_focus && !over_launcher && !foreign_front && !to_launcher;
    let l = launcher(app);
    let o = state(app);
    // A late second "closed" must not invalidate an exclusive return already in progress.
    if !o.visible.swap(false, Ordering::SeqCst) {
        return;
    }
    if crate::debug::on() {
        let fg = winapi::foreground_hwnd();
        let prev_ident = o.prev_identity.lock().unwrap().clone();
        crate::debug::note("overlay", serde_json::json!({ "hideNow": reason, "restoreFocus": restore_focus, "overLauncher": over_launcher, "fgHwnd": fg, "fgPid": winapi::window_pid(fg), "prevPid": prev_ident.as_ref().map(|i| i.pid), "prevName": prev_ident.as_ref().map(|i| i.name.clone()), "opened": o.opened.load(Ordering::SeqCst) }));
    }
    let gen = o.hide_gen.fetch_add(1, Ordering::SeqCst) + 1;
    o.leaving.store(false, Ordering::SeqCst);
    o.leaving_at.store(0, Ordering::SeqCst);
    o.covered.store(false, Ordering::SeqCst);
    o.opened.store(false, Ordering::SeqCst);
    let Some(win) = app.get_webview_window(LABEL) else { return };
    o.focus_gen.fetch_add(1, Ordering::SeqCst);
    // The pad goes back now, awaited (bounded), not in a loose spawn that
    // could land after the next menu's "on" or never be seen to land.
    let _ = tokio::time::timeout(Duration::from_millis(800), l.system.set_pad_forward(false)).await;
    // Back to a game that was in exclusive fullscreen: the game first, onto
    // its own monitor, while this window still shows its picture (the
    // desktop never shows in between); this window goes once it's back.
    let exclusive = o.exclusive.swap(false, Ordering::SeqCst);
    let fullscreen = *o.fullscreen.lock().unwrap();
    let prev = *o.prev_foreground.lock().unwrap();
    if let Some((g, rect)) = fullscreen.filter(|(g, _)| exclusive && restore_focus && prev == Some(*g) && winapi::is_window(*g as isize)) {
        o.prev_foreground.lock().unwrap().take();
        o.prev_identity.lock().unwrap().take();
        o.returned_at.store(now_ms(), Ordering::SeqCst);
        // Resume a paused game before it gets focus back.
        on_visibility(app, false).await;
        if o.hide_gen.load(Ordering::SeqCst) != gen {
            return;
        }
        l.system.focus_window_onto(g as isize, rect).await;
        for _ in 0..30 {
            if winapi::foreground_hwnd() == g as isize && !winapi::is_iconic(g as isize) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        // (Its first fullscreen frames.)
        tokio::time::sleep(Duration::from_millis(150)).await;
        if o.hide_gen.load(Ordering::SeqCst) != gen {
            return; // a new menu opened meanwhile
        }
        *o.backdrop.lock().unwrap() = None;
        send_to(app, LABEL, "overlay:hidden", Value::Null);
        if o.toast_until.load(Ordering::SeqCst) > now_ms() {
            let _ = win.set_ignore_cursor_events(true);
            o.toast_shown.store(true, Ordering::SeqCst);
            hold_for_toasts(app);
        } else {
            winapi::hide_window(games::hwnd_of(&win));
            awake(app, false);
        }
        games::refreeze_after_menu(app);
        return;
    }
    // Whatever is still open in the page goes too (it opened the launcher, or
    // the game ended), so it never shows up again with the next menu or toast.
    *o.backdrop.lock().unwrap() = None;
    send_to(app, LABEL, "overlay:hidden", Value::Null);
    if o.toast_until.load(Ordering::SeqCst) > now_ms() {
        // A notification arrived while the menu was open (e.g. "Screenshot
        // saved" right after the capture menu closed): leave it on screen,
        // click-through, until it ends.
        let _ = win.set_ignore_cursor_events(true);
        o.toast_shown.store(true, Ordering::SeqCst);
        hold_for_toasts(app);
    } else {
        winapi::hide_window(games::hwnd_of(&win));
        awake(app, false);
    }
    // Resume a paused game before it gets focus back.
    let prev = o.prev_foreground.lock().unwrap().take().filter(|h| *h as isize != games::hwnd_of(&win));
    let prev_ident = o.prev_identity.lock().unwrap().take();
    on_visibility(app, false).await;
    if restore_focus && o.hide_gen.load(Ordering::SeqCst) == gen {
        let mut restored = false;
        if let Some(h) = prev.filter(|h| winapi::is_window(*h as isize)) {
            restored = l.system.focus_window(h as isize).await && winapi::foreground_hwnd() == h as isize;
        }
        if !restored {
            // That window is gone (or refused): the same app through
            // another of its processes (EpicWebHelper for a dead
            // EpicGamesLauncher window, and the like) still gets the
            // focus back instead of the desktop.
            if let Some(ident) = prev_ident {
                let procs = tauri::async_runtime::spawn_blocking(winapi::processes).await.unwrap_or_default();
                for pid in family_pids(&ident, &procs) {
                    if o.hide_gen.load(Ordering::SeqCst) != gen {
                        break;
                    }
                    if l.system.request("focusProc", serde_json::json!({ "pid": pid }), 4000).await.is_ok_and(|v| crate::util::truthy(&v)) {
                        break;
                    }
                }
            }
        }
        // Back on the game: freeze the launcher completely again, now.
        games::refreeze_after_menu(app);
    } else if (over_launcher || to_launcher) && !foreign_front && o.hide_gen.load(Ordering::SeqCst) == gen {
        // Stay in the launcher: the one the user switched to, or the
        // one he just chose in the menu with the game still open
        // behind. Claim its focus now that this window is hidden —
        // verified, page included, bounded tries — so the home
        // screen answers the controller without a mouse click.
        // Stops the moment a new menu opens (hide_gen moves).
        let main = games::main_hwnd(app);
        for _ in 0..8 {
            if o.hide_gen.load(Ordering::SeqCst) != gen {
                break;
            }
            if winapi::foreground_hwnd() == main {
                if let Some(w) = app.get_webview_window("main") {
                    crate::webview2::focus_page(&w);
                }
                break;
            }
            if !l.system.focus_window(main).await {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.set_focus();
                }
            }
            if winapi::foreground_hwnd() == main {
                if let Some(w) = app.get_webview_window("main") {
                    crate::webview2::focus_page(&w);
                }
                break;
            }
            tokio::time::sleep(Duration::from_millis(120)).await;
        }
    }
}

pub async fn toggle(app: &AppHandle, info: Value) {
    if visible(app) {
        request_close(app);
    } else {
        show(app, info).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ident(pid: u32, name: &str, path: &str) -> ProcIdentity {
        ProcIdentity::new(pid, name, path)
    }

    #[test]
    fn same_app_family_covers_store_helpers_and_dead_prev() {
        // The Epic case: recorded foreground EpicGamesLauncher (pid 10,
        // since dead), foreground now EpicWebHelper (pid 11).
        let prev = ident(10, "EpicGamesLauncher", "");
        assert!(same_app_family(&prev, &ident(11, "EpicWebHelper", ""), &[]));
        assert!(same_app_family(&ident(20, "steam", ""), &ident(21, "steamwebhelper", ""), &[]));
        assert!(same_app_family(&ident(10, "game", ""), &ident(10, "other", ""), &[]));
        // Another store / the shell is not the same app.
        assert!(!same_app_family(&prev, &ident(30, "steamwebhelper", ""), &[]));
        assert!(!same_app_family(&prev, &ident(40, "explorer", ""), &[]));
        assert!(is_shell_name("GameBar.exe"));
        assert!(!is_shell_name("EpicWebHelper"));
        // No pid, no family (a dead foreground window reads pid 0).
        assert!(!same_app_family(&prev, &ident(0, "EpicWebHelper", ""), &[]));
        assert!(!same_app_family(&ident(0, "", ""), &ident(11, "EpicWebHelper", ""), &[]));
    }

    #[test]
    fn same_app_family_by_folder_and_parent_chain() {
        let a = ident(10, "launcher", r"C:\Games\Foo\launcher.exe");
        let b = ident(11, "foo-game", r"c:\games\foo\foo-game.exe");
        assert!(same_app_family(&a, &b, &[]));
        // Same system folder does not make two programs one app.
        let c = ident(12, "notepad", r"C:\Windows\System32\notepad.exe");
        let d = ident(13, "calc", r"C:\Windows\System32\calc.exe");
        assert!(!same_app_family(&c, &d, &[]));
        // Parent/child through an intermediate, either direction.
        let procs = vec![(10, 1, "launcher.exe".into()), (11, 10, "helper.exe".into()), (12, 11, "game.exe".into())];
        assert!(same_app_family(&ident(10, "launcher", ""), &ident(12, "game", ""), &procs));
        assert!(same_app_family(&ident(12, "game", ""), &ident(10, "launcher", ""), &procs));
        assert!(!same_app_family(&ident(10, "launcher", ""), &ident(99, "game", ""), &procs));
        // A cyclic snapshot terminates.
        let cycle = vec![(10, 11, "a.exe".into()), (11, 10, "b.exe".into())];
        assert!(!same_app_family(&ident(10, "a", ""), &ident(55, "b", ""), &cycle));
    }

    #[test]
    fn family_pids_finds_helpers_not_descendants() {
        let procs = vec![
            (10, 1, "EpicGamesLauncher.exe".into()),
            (11, 10, "EpicWebHelper.exe".into()),
            (12, 10, "child.exe".into()),
            (13, 1, "steamwebhelper.exe".into()),
        ];
        let pids = family_pids(&ident(10, "EpicGamesLauncher", ""), &procs);
        // Helper yes; a descendant (a game Epic launched) and another
        // store's helper no.
        assert!(pids.contains(&11) && !pids.contains(&12) && !pids.contains(&13) && !pids.contains(&10));
    }

    #[test]
    fn stuck_and_grace_decisions() {
        // Never answered.
        assert!(stuck_decision(true, false, 4001, false, 0, true));
        assert!(!stuck_decision(true, false, 3999, false, 0, true));
        // Leaving too long, even though it opened.
        assert!(stuck_decision(true, true, 9000, true, 2001, true));
        assert!(!stuck_decision(true, true, 9000, true, 1500, true));
        // Host says visible, window is not on screen (not while opening).
        assert!(stuck_decision(true, true, 1600, false, 0, false));
        assert!(!stuck_decision(true, true, 900, false, 0, false));
        // Hidden menu is never stuck.
        assert!(!stuck_decision(false, false, 99999, true, 99999, false));
        // Healthy open menu.
        assert!(!stuck_decision(true, true, 60000, false, 0, true));
        // Opening grace: before the ack, ~2 s after it, and until the
        // menu has held the foreground once (capped from show()).
        assert!(elsewhere_grace(false, 99999, 99999, true));
        assert!(elsewhere_grace(true, 1999, 99999, true));
        assert!(!elsewhere_grace(true, 2000, 99999, true));
        assert!(elsewhere_grace(true, 5000, 5999, false));
        assert!(!elsewhere_grace(true, 5000, 6000, false));
    }
}

/// main.js onVisibility: mute the virtual controller, sleep, pause / resume the game.
async fn on_visibility(app: &AppHandle, shown: bool) {
    crate::debug::note("overlay", serde_json::json!({ "shown": shown }));
    crate::controller::update_passthrough_mute(app);
    games::update_sleep(app);
    if shown {
        games::schedule_pause(app);
    } else {
        games::update_pause(app).await;
    }
}
