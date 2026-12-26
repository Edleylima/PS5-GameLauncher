//! The launcher's embedded web pages (Electron's <webview>, see main.js
//! guardWebviews): SteamGridDB, where the user signs in with Steam and the API
//! key is read off its API page, the Discord Developer Portal, Epic's sign-in,
//! the Azure portal and Microsoft's sign-in for Xbox (also the sign-in
//! dialogs of ui/weblogin.js), and Friends and Messages (ui/social.js):
//! Discord Web and Steam Chat on the web, each alive only while that
//! screen is open and destroyed when it closes. Each is a WebView2 of its own (same browser
//! process as the launcher, a profile per partition so its sign-ins stay
//! apart), in a child window with the page box's rounded corners, placed over
//! that box. renderer/js/bridge.js gives the page a <webview> element with
//! the methods setup.js and webpointer.js use, and routes them here.
//!
//! Each page stays on its own sites: links anywhere else open in the default
//! browser, pop-ups open in the same view when allowed, permission requests
//! are turned down, and passkey requests fail quietly (no Windows Security
//! window).

use crate::util::send_to;
use regex::Regex;
use serde_json::{json, Value};
use std::{cell::RefCell, collections::HashMap, sync::LazyLock};
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{AddScriptToExecuteOnDocumentCreatedCompletedHandler, CallDevToolsProtocolMethodCompletedHandler, CapturePreviewCompletedHandler, ClearBrowsingDataCompletedHandler, CreateCoreWebView2ControllerCompletedHandler, DOMContentLoadedEventHandler, ExecuteScriptCompletedHandler, NavigationCompletedEventHandler, NavigationStartingEventHandler, NewWindowRequestedEventHandler, PermissionRequestedEventHandler, SourceChangedEventHandler, WindowCloseRequestedEventHandler};
use windows::core::{Interface, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{CreateRoundRectRgn, CreateSolidBrush, SetWindowRgn, HBRUSH};
use windows::Win32::UI::WindowsAndMessaging::*;

struct Kind {
    start: Regex,
    hosts: Regex,
}

fn kind_of(partition: &str) -> Option<Kind> {
    match partition {
        "persist:sgdb" => Some(Kind {
            start: Regex::new(r"(?i)^https://(www\.)?steamgriddb\.com/").unwrap(),
            hosts: Regex::new(r"(?i)^(?:www\.)?steamgriddb\.com$|^steamcommunity\.com$|^(?:[a-z0-9-]+\.)*steampowered\.com$").unwrap(),
        }),
        // Epic's sign-in page (legendary.rs), with the accounts it lets people sign in with.
        "persist:epic" => Some(Kind {
            start: Regex::new(r"(?i)^https://www\.epicgames\.com/id/").unwrap(),
            hosts: Regex::new(r"(?i)^(?:[a-z0-9-]+\.)*(?:epicgames\.com|epicgames\.dev|unrealengine\.com|google\.com|youtube\.com|apple\.com|live\.com|microsoftonline\.com|microsoft\.com|xbox\.com|steamcommunity\.com|steampowered\.com|facebook\.com|nintendo\.com|nintendo\.net|twitch\.tv|playstation\.com|sony\.com|lego\.com|hcaptcha\.com|arkoselabs\.com)$").unwrap(),
        }),
        // Microsoft's sign-in for the Xbox library (xboxlive.rs), and in the
        // setup the Azure portal's app registrations before it, where the app
        // ID it needs is made (signing up for Azure opens in the browser).
        "persist:xbox" => Some(Kind {
            start: Regex::new(r"(?i)^https://login\.microsoftonline\.com/consumers/oauth2/v2\.0/authorize\?|^https://portal\.azure\.com/").unwrap(),
            hosts: Regex::new(r"(?i)^(?:[a-z0-9-]+\.)*(?:microsoftonline\.com|microsoftonline-p\.com|live\.com|microsoft\.com|msauth\.net|msftauth\.net|xbox\.com|passport\.net|outlook\.com|github\.com|portal\.azure\.com)$").unwrap(),
        }),
        "persist:discord" => Some(Kind { start: Regex::new(r"(?i)^https://discord\.com/developers/").unwrap(), hosts: Regex::new(r"(?i)^(?:www\.)?discord\.com$").unwrap() }),
        // Friends and Messages (ui/social.js): Discord Web itself, signed in
        // once in this profile. It exists only while that screen is open.
        // hCaptcha is Discord's sign-in check.
        "persist:discordchat" => Some(Kind {
            start: Regex::new(r"(?i)^https://discord\.com/(app|login|channels)").unwrap(),
            hosts: Regex::new(r"(?i)^(?:[a-z0-9-]+\.)*(?:discord\.com|discordapp\.com|hcaptcha\.com)$").unwrap(),
        }),
        // Friends and Messages: Steam Chat on the web, same arrangement.
        "persist:steamchat" => Some(Kind {
            start: Regex::new(r"(?i)^https://steamcommunity\.com/chat").unwrap(),
            hosts: Regex::new(r"(?i)^(?:[a-z0-9-]+\.)*(?:steamcommunity\.com|steampowered\.com)$").unwrap(),
        }),
        // YouTube / YouTube Music (ui/mediaweb.js): official pages, own
        // Google sign-in profile each, destroyed on leaving.
        "persist:youtube" => Some(Kind {
            start: Regex::new(r"(?i)^https://www\.youtube\.com/").unwrap(),
            hosts: Regex::new(r"(?i)^(?:[a-z0-9-]+\.)*(?:youtube\.com|google\.com|googlevideo\.com|ytimg\.com|gstatic\.com)$").unwrap(),
        }),
        "persist:ytmusic" => Some(Kind {
            start: Regex::new(r"(?i)^https://music\.youtube\.com/").unwrap(),
            hosts: Regex::new(r"(?i)^(?:[a-z0-9-]+\.)*(?:youtube\.com|google\.com|googlevideo\.com|ytimg\.com|gstatic\.com)$").unwrap(),
        }),
        // The in-launcher browser (ui/browserweb.js): sign-in/settings
        // pages and quick searches, https only, destroyed on leaving.
        "persist:browser" => Some(Kind {
            start: Regex::new(r"(?i)^https://").unwrap(),
            hosts: Regex::new(r"(?i)^[a-z0-9.-]+$").unwrap(),
        }),
        _ => None,
    }
}

fn allowed(hosts: &Regex, url: &str) -> bool {
    tauri::Url::parse(url).is_ok_and(|u| u.scheme() == "https" && u.host_str().is_some_and(|h| hosts.is_match(h)))
}

struct Guest {
    container: HWND,
    controller: Option<ICoreWebView2Controller>,
    core: Option<ICoreWebView2>,
    url: String,
    rect: (i32, i32, i32, i32),
    radius: i32,
    visible: bool,
    pending: Vec<Box<dyn FnOnce(&ICoreWebView2Controller, &ICoreWebView2)>>,
}

thread_local! {
    // UI thread only (WebView2 objects live there).
    static GUESTS: RefCell<HashMap<u32, Guest>> = RefCell::new(HashMap::new());
}

static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

fn event(id: u32, kind: &str, extra: Value) {
    let Some(app) = APP.get() else { return };
    let mut v = json!({ "id": id, "type": kind });
    if let (Value::Object(o), Value::Object(e)) = (&mut v, extra) {
        for (k, x) in e {
            o.insert(k, x);
        }
    }
    send_to(app, "main", "web:event", v);
}

fn take_pwstr(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    let s = unsafe { p.to_string().unwrap_or_default() };
    unsafe { windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as _)) };
    s
}

unsafe extern "system" fn host_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    DefWindowProcW(hwnd, msg, wp, lp)
}

fn container_class() -> PCWSTR {
    static CLASS: LazyLock<Vec<u16>> = LazyLock::new(|| "PS5GLWebHost\0".encode_utf16().collect());
    static REGISTERED: std::sync::Once = std::sync::Once::new();
    REGISTERED.call_once(|| unsafe {
        let wc = WNDCLASSW {
            lpfnWndProc: Some(host_proc),
            lpszClassName: PCWSTR(CLASS.as_ptr()),
            hbrBackground: HBRUSH(CreateSolidBrush(windows::Win32::Foundation::COLORREF(0x00261e1b)).0),
            ..Default::default()
        };
        RegisterClassW(&wc);
    });
    PCWSTR(CLASS.as_ptr())
}

fn place(g: &Guest) {
    let (x, y, w, h) = g.rect;
    unsafe {
        let _ = SetWindowPos(g.container, Some(HWND_TOP), x, y, w.max(1), h.max(1), SWP_NOACTIVATE | if g.visible { SWP_SHOWWINDOW } else { SWP_HIDEWINDOW });
        let r = g.radius * 2;
        let rgn = CreateRoundRectRgn(0, 0, w + 1, h + 1, r, r);
        if SetWindowRgn(g.container, Some(rgn), true) == 0 {
            let _ = windows::Win32::Graphics::Gdi::DeleteObject(windows::Win32::Graphics::Gdi::HGDIOBJ(rgn.0));
        }
        if let Some(c) = &g.controller {
            let _ = c.SetBounds(RECT { left: 0, top: 0, right: w, bottom: h });
            let _ = c.SetIsVisible(g.visible);
        }
    }
}

fn with_guest<R>(id: u32, f: impl FnOnce(&mut Guest) -> R) -> Option<R> {
    GUESTS.with(|g| g.borrow_mut().get_mut(&id).map(f))
}

/// Run on the guest's WebView2 once it exists.
fn when_ready(id: u32, f: impl FnOnce(&ICoreWebView2Controller, &ICoreWebView2) + 'static) {
    let mut f = Some(f);
    let ready = with_guest(id, |g| match (&g.controller, &g.core) {
        (Some(c), Some(w)) => Some((c.clone(), w.clone())),
        _ => {
            if let Some(f) = f.take() {
                g.pending.push(Box::new(f));
            }
            None
        }
    })
    .flatten();
    // Called with the list unlocked (the call may come back here).
    if let (Some((c, w)), Some(f)) = (ready, f) {
        f(&c, &w);
    }
}

/// Run on the UI thread and get the result back.
async fn on_ui<R: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> R + Send + 'static) -> Result<R, String> {
    let (tx, rx) = oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

fn rect_of(v: &Value) -> (i32, i32, i32, i32) {
    let n = |i: usize| crate::util::num(&v[i]).round() as i32;
    (n(0), n(1), n(2), n(3))
}

/// A new view: { id, src, partition, ua, rect: [x, y, w, h] (physical px), radius, visible }.
pub async fn create(app: &AppHandle, a: Value) -> Result<Value, String> {
    let _ = APP.set(app.clone());
    let id = a["id"].as_u64().unwrap_or(0) as u32;
    let src = a["src"].as_str().unwrap_or("").to_string();
    let partition = a["partition"].as_str().unwrap_or("").to_string();
    // will-attach-webview: only the known pages, starting where they should.
    let Some(kind) = kind_of(&partition) else { return Ok(json!(false)) };
    if !kind.start.is_match(&src) {
        return Ok(json!(false));
    }
    let main = app.get_webview_window("main").ok_or("no window")?;
    let parent = SendBox(HWND(main.hwnd().map_err(|e| e.to_string())?.0));
    // The launcher's own WebView2 environment (one browser process for all).
    let (etx, erx) = oneshot::channel::<SendBox<Option<ICoreWebView2Environment>>>();
    let mut etx = Some(etx);
    main.with_webview(move |w| unsafe {
        let env = w.controller().CoreWebView2().ok().and_then(|c| c.cast::<ICoreWebView2_2>().ok()).and_then(|c| c.Environment().ok());
        if let Some(t) = etx.take() {
            let _ = t.send(SendBox(env));
        }
    })
    .map_err(|e| e.to_string())?;
    let env = erx.await.map_err(|e| e.to_string())?.get().ok_or("no WebView2 environment")?;
    let env = SendBox(env);
    let ua = a["ua"].as_str().unwrap_or("").to_string();
    let rect = rect_of(&a["rect"]);
    let radius = crate::util::num(&a["radius"]).round() as i32;
    let visible = a["visible"] != false;
    let profile = partition.trim_start_matches("persist:").to_string();
    on_ui(app, move || unsafe {
        let env = env.get();
        let parent = parent.get();
        let Ok(container) = CreateWindowExW(WINDOW_EX_STYLE(0), container_class(), PCWSTR::null(), WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS, rect.0, rect.1, rect.2.max(1), rect.3.max(1), Some(parent), None, None, None) else {
            return;
        };
        GUESTS.with(|g| {
            if let Some(old) = g.borrow_mut().insert(id, Guest { container, controller: None, core: None, url: src.clone(), rect, radius, visible, pending: Vec::new() }) {
                if let Some(c) = old.controller {
                    let _ = c.Close();
                }
                let _ = DestroyWindow(old.container);
            }
        });
        with_guest(id, |g| place(g));
        let hosts = kind.hosts;
        let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |err, controller| {
            if err.is_err() {
                return Ok(());
            }
            let Some(controller) = controller else { return Ok(()) };
            let Ok(core) = controller.CoreWebView2() else { return Ok(()) };
            // Gone already (the setup moved on while it was being made).
            if GUESTS.with(|g| !g.borrow().contains_key(&id)) {
                let _ = controller.Close();
                return Ok(());
            }
            setup_guest(id, &controller, &core, hosts.clone(), &ua, &src);
            let pending = with_guest(id, |g| {
                g.controller = Some(controller.clone());
                g.core = Some(core.clone());
                place(g);
                std::mem::take(&mut g.pending)
            })
            .unwrap_or_default();
            for f in pending {
                f(&controller, &core);
            }
            Ok(())
        }));
        let made = (|| -> windows::core::Result<()> {
            let env10 = env.cast::<ICoreWebView2Environment10>()?;
            let opts = env10.CreateCoreWebView2ControllerOptions()?;
            opts.SetProfileName(&HSTRING::from(profile.as_str()))?;
            if let Ok(o3) = opts.cast::<ICoreWebView2ControllerOptions3>() {
                // The page box's own color until the page paints.
                let _ = o3.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { R: 0x1b, G: 0x1e, B: 0x26, A: 255 });
            }
            env10.CreateCoreWebView2ControllerWithOptions(container, &opts, &handler)
        })();
        if made.is_err() {
            let _ = env.CreateCoreWebView2Controller(container, &handler);
        }
    })
    .await?;
    Ok(json!(true))
}

struct SendBox<T>(T);
unsafe impl<T> Send for SendBox<T> {}
impl<T> SendBox<T> {
    /// Moves the whole box into a closure (not just its field).
    fn get(self) -> T {
        self.0
    }
}


/// The pad pointer inside every guest document, installed before the
/// page's own scripts run (AddScriptToExecuteOnDocumentCreated), so it is
/// there from the first paint of every navigation — search results, a
/// site entered from them, a video page — without waiting for the
/// launcher to notice the new document and inject it again. It follows
/// the synthetic mouse moves the launcher sends (ui/webpointer.js), puts
/// itself back if the page rebuilds its DOM and wipes it, and is built
/// with createElement only: assigning innerHTML throws on sites that
/// enforce Trusted Types (Google/YouTube), which is how the pointer used
/// to vanish on entering a real site. bridge.js only syncs on/off, press
/// and size through __ps5Pointer.set.
const POINTER_SCRIPT: &str = r##"(() => {
  if (window.__ps5Pointer) return;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
  const sh = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = '.c{--r:16px;position:absolute;left:0;top:0;width:0;height:0;opacity:0;transition:opacity .15s ease}.c.on{opacity:1}.c::before{content:"";position:absolute;left:calc(var(--r)*-2.1);top:calc(var(--r)*-2.1);width:calc(var(--r)*4.2);height:calc(var(--r)*4.2);box-sizing:border-box;border-radius:50%;background:rgba(255,255,255,.28);border:calc(var(--r)*.34) solid #fff;box-shadow:0 0 0 calc(var(--r)*.16) rgba(0,0,0,.65),inset 0 0 0 calc(var(--r)*.12) rgba(0,0,0,.35),0 calc(var(--r)*.5) calc(var(--r)*1.4) rgba(0,0,0,.5)}.c::after{content:"";position:absolute;left:calc(var(--r)*-.35);top:calc(var(--r)*-.35);width:calc(var(--r)*.7);height:calc(var(--r)*.7);border-radius:50%;background:#fff;box-shadow:0 0 0 calc(var(--r)*.14) rgba(0,0,0,.65)}.c.press::before{animation:p .22s ease-out}@keyframes p{40%{transform:scale(.78);background:rgba(255,255,255,.6)}}';
  const c = document.createElement('div');
  c.className = 'c on';
  sh.append(style, c);
  let x = innerWidth / 2, y = innerHeight / 2;
  const place = () => { c.style.transform = 'translate(' + x + 'px,' + y + 'px)'; };
  const ensure = () => {
    if (!host.isConnected && document.documentElement) document.documentElement.appendChild(host);
    place();
  };
  place();
  if (document.documentElement) {
    ensure();
    new MutationObserver(ensure).observe(document.documentElement, { childList: true });
  } else {
    addEventListener('DOMContentLoaded', ensure, { once: true });
  }
  setInterval(ensure, 500);
  addEventListener('mousemove', (e) => { x = e.clientX; y = e.clientY; place(); c.classList.add('on'); }, true);
  addEventListener('mousedown', () => c.classList.add('press'), true);
  addEventListener('mouseup', () => setTimeout(() => c.classList.remove('press'), 180), true);
  window.__ps5Pointer = {
    set(nx, ny, on, press, r) {
      x = nx; y = ny;
      if (r) c.style.setProperty('--r', r + 'px');
      place();
      c.classList.toggle('on', !!on);
      c.classList.toggle('press', !!press);
      ensure();
    },
  };
})()"##;

unsafe fn setup_guest(id: u32, controller: &ICoreWebView2Controller, core: &ICoreWebView2, hosts: Regex, ua: &str, src: &str) {
    let mut token = 0i64;
    if let Ok(settings) = core.Settings() {
        let _ = settings.SetAreDevToolsEnabled(cfg!(debug_assertions));
        let _ = settings.SetIsStatusBarEnabled(false);
        let _ = settings.SetIsZoomControlEnabled(false);
        if let Ok(s2) = settings.cast::<ICoreWebView2Settings2>() {
            if !ua.is_empty() {
                let _ = s2.SetUserAgent(&HSTRING::from(ua));
            }
        }
        if let Ok(s5) = settings.cast::<ICoreWebView2Settings5>() {
            let _ = s5.SetIsPinchZoomEnabled(false);
        }
        if let Ok(s6) = settings.cast::<ICoreWebView2Settings6>() {
            let _ = s6.SetIsSwipeNavigationEnabled(false);
        }
    }
    // The pad pointer, in every document from its first paint (see
    // POINTER_SCRIPT): entering a site never loses it.
    {
        let handler = AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(|_, _| Ok(())));
        let _ = core.AddScriptToExecuteOnDocumentCreated(&HSTRING::from(POINTER_SCRIPT), &handler);
    }
    // will-navigate / will-redirect: only its own sites; links anywhere else
    // open in the default browser (redirects elsewhere just stop).
    let h = hosts.clone();
    let _ = core.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let uri = take_pwstr(uri);
            let mut redirected = windows::core::BOOL::default();
            let _ = args.IsRedirected(&mut redirected);
            if !allowed(&h, &uri) {
                args.SetCancel(true)?;
                if !redirected.as_bool() && (uri.starts_with("http://") || uri.starts_with("https://")) {
                    crate::winapi::open_external(&uri);
                }
                return Ok(());
            }
            with_guest(id, |g| g.url = uri.clone());
            event(id, "did-start-navigation", json!({ "url": uri, "isMainFrame": true, "isInPlace": false }));
            Ok(())
        })),
        &mut token,
    );
    // A page asking for a new window (Steam's sign-in, say): in this same view when allowed.
    let h = hosts.clone();
    let _ = core.add_NewWindowRequested(
        &NewWindowRequestedEventHandler::create(Box::new(move |wv, args| {
            let Some(args) = args else { return Ok(()) };
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let uri = take_pwstr(uri);
            args.SetHandled(true)?;
            if allowed(&h, &uri) {
                if let Some(wv) = wv {
                    let _ = wv.Navigate(&HSTRING::from(uri.as_str()));
                }
            } else if uri.starts_with("http://") || uri.starts_with("https://") {
                crate::winapi::open_external(&uri);
            }
            Ok(())
        })),
        &mut token,
    );
    let _ = core.add_PermissionRequested(
        &PermissionRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
            }
            Ok(())
        })),
        &mut token,
    );
    let _ = core.add_SourceChanged(
        &SourceChangedEventHandler::create(Box::new(move |wv, _| {
            if let Some(wv) = wv {
                let mut s = PWSTR::null();
                if wv.Source(&mut s).is_ok() {
                    let s = take_pwstr(s);
                    with_guest(id, |g| g.url = s.clone());
                    event(id, "url", json!({ "url": s }));
                }
            }
            Ok(())
        })),
        &mut token,
    );
    if let Ok(c2) = core.cast::<ICoreWebView2_2>() {
        let _ = c2.add_DOMContentLoaded(
            &DOMContentLoadedEventHandler::create(Box::new(move |_, _| {
                event(id, "dom-ready", json!({}));
                Ok(())
            })),
            &mut token,
        );
    }
    let _ = core.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let mut ok = windows::core::BOOL::default();
                let _ = args.IsSuccess(&mut ok);
                if ok.as_bool() {
                    event(id, "did-finish-load", json!({ "isMainFrame": true }));
                } else {
                    event(id, "did-fail-load", json!({ "isMainFrame": true }));
                }
            }
            Ok(())
        })),
        &mut token,
    );
    // The page closed itself (window.close(): the end of Steam's sign-in pop-up).
    let _ = core.add_WindowCloseRequested(
        &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
            event(id, "close", json!({}));
            Ok(())
        })),
        &mut token,
    );
    // Passkeys: a page can still ask for one without PublicKeyCredential (see
    // the WebAuth switch). DevTools' virtual authenticators take those requests
    // in its place, and with none added they fail quietly.
    cdp(core, "WebAuthn.enable", r#"{"enableUI":false}"#, |_| {});
    let _ = controller.SetIsVisible(true);
    let _ = core.Navigate(&HSTRING::from(src));
}

unsafe fn cdp(core: &ICoreWebView2, method: &str, params: &str, done: impl FnOnce(String) + 'static) {
    let mut done = Some(done);
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, res: String| {
        if let Some(d) = done.take() {
            d(res);
        }
        Ok(())
    }));
    let _ = core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params), &handler);
}

/// Where the box is now, and whether the live page shows there.
pub async fn bounds(app: &AppHandle, a: Value) -> Result<Value, String> {
    let id = a["id"].as_u64().unwrap_or(0) as u32;
    let rect = rect_of(&a["rect"]);
    let radius = crate::util::num(&a["radius"]).round() as i32;
    let visible = a["visible"] != false;
    on_ui(app, move || {
        with_guest(id, |g| {
            g.rect = rect;
            g.radius = radius;
            g.visible = visible;
            place(g);
        });
    })
    .await?;
    Ok(Value::Null)
}

pub async fn destroy(app: &AppHandle, id: u32) -> Result<Value, String> {
    on_ui(app, move || {
        if let Some(g) = GUESTS.with(|g| g.borrow_mut().remove(&id)) {
            unsafe {
                if let Some(c) = &g.controller {
                    let _ = c.Close();
                }
                let _ = DestroyWindow(g.container);
            }
        }
    })
    .await?;
    Ok(Value::Null)
}

pub async fn navigate(app: &AppHandle, id: u32, url: String) -> Result<Value, String> {
    on_ui(app, move || {
        when_ready(id, move |_, core| unsafe {
            let _ = core.Navigate(&HSTRING::from(url.as_str()));
        });
    })
    .await?;
    Ok(Value::Null)
}

/// executeJavaScript: the script's value (JSON).
pub async fn exec(app: &AppHandle, id: u32, code: String) -> Result<Value, String> {
    let (tx, rx) = oneshot::channel::<String>();
    let tx = SendBox(Some(tx));
    on_ui(app, move || {
        let mut tx = tx;
        let found = with_guest(id, |_| ()).is_some();
        if !found {
            return;
        }
        when_ready(id, move |_, core| unsafe {
            let mut tx = tx.0.take();
            let handler = ExecuteScriptCompletedHandler::create(Box::new(move |_, res: String| {
                if let Some(t) = tx.take() {
                    let _ = t.send(res);
                }
                Ok(())
            }));
            let _ = core.ExecuteScript(&HSTRING::from(code.as_str()), &handler);
        });
    })
    .await?;
    let res = tokio::time::timeout(std::time::Duration::from_secs(10), rx).await.map_err(|_| "The page didn't answer.".to_string())?.map_err(|_| "The page is gone.".to_string())?;
    Ok(serde_json::from_str(&res).unwrap_or(Value::Null))
}

pub async fn zoom(app: &AppHandle, id: u32, factor: f64) -> Result<Value, String> {
    on_ui(app, move || {
        when_ready(id, move |c, _| unsafe {
            let _ = c.SetZoomFactor(factor);
        });
    })
    .await?;
    Ok(Value::Null)
}

/// sendInputEvent (mouseMove, mouseDown, mouseUp, mouseWheel at view
/// coordinates), through the DevTools protocol.
pub async fn input(app: &AppHandle, id: u32, ev: Value, zoom: f64) -> Result<Value, String> {
    let z = if zoom > 0.0 { zoom } else { 1.0 };
    let x = crate::util::num(&ev["x"]) / z;
    let y = crate::util::num(&ev["y"]) / z;
    let (method, params) = match ev["type"].as_str().unwrap_or("") {
        "mouseMove" => ("Input.dispatchMouseEvent", json!({ "type": "mouseMoved", "x": x, "y": y })),
        "mouseDown" => ("Input.dispatchMouseEvent", json!({ "type": "mousePressed", "x": x, "y": y, "button": ev["button"].as_str().unwrap_or("left"), "buttons": 1, "clickCount": ev["clickCount"].as_i64().unwrap_or(1) })),
        "mouseUp" => ("Input.dispatchMouseEvent", json!({ "type": "mouseReleased", "x": x, "y": y, "button": ev["button"].as_str().unwrap_or("left"), "clickCount": ev["clickCount"].as_i64().unwrap_or(1) })),
        // Electron's wheel delta is the other way round (negative scrolls down).
        "mouseWheel" => ("Input.dispatchMouseEvent", json!({ "type": "mouseWheel", "x": x, "y": y, "deltaX": -crate::util::num(&ev["deltaX"]), "deltaY": -crate::util::num(&ev["deltaY"]) })),
        // The pad's keys in the page: Enter (the send key in the social
        // chats, and Options on the web screens), the arrows (YouTube's
        // TV screen navigates by them), Space (play/pause), Escape and
        // the paging keys. Nothing else is let through.
        "keyDown" | "keyUp" if key_event(ev["keyCode"].as_str().unwrap_or("")).is_some() => {
            let (key, code, vk) = key_event(ev["keyCode"].as_str().unwrap_or("")).unwrap();
            (
                "Input.dispatchKeyEvent",
                json!({ "type": if ev["type"] == "keyDown" { "keyDown" } else { "keyUp" }, "key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk }),
            )
        }
        _ => return Ok(Value::Null),
    };
    cdp_call(app, id, method, params.to_string()).await
}

/// The keys the pad may send into a page (see input()): the DOM key,
/// its code and the Windows virtual-key code, by the name the renderer
/// sends. A closed list, so a page never receives arbitrary keys.
fn key_event(name: &str) -> Option<(&'static str, &'static str, i64)> {
    Some(match name {
        "Enter" => ("Enter", "Enter", 13),
        "Space" => (" ", "Space", 32),
        "Escape" => ("Escape", "Escape", 27),
        "ArrowUp" => ("ArrowUp", "ArrowUp", 38),
        "ArrowDown" => ("ArrowDown", "ArrowDown", 40),
        "ArrowLeft" => ("ArrowLeft", "ArrowLeft", 37),
        "ArrowRight" => ("ArrowRight", "ArrowRight", 39),
        "PageUp" => ("PageUp", "PageUp", 33),
        "PageDown" => ("PageDown", "PageDown", 34),
        "Home" => ("Home", "Home", 36),
        "End" => ("End", "End", 35),
        _ => return None,
    })
}

pub async fn insert_text(app: &AppHandle, id: u32, text: String) -> Result<Value, String> {
    cdp_call(app, id, "Input.insertText", json!({ "text": text }).to_string()).await
}

async fn cdp_call(app: &AppHandle, id: u32, method: &'static str, params: String) -> Result<Value, String> {
    let (tx, rx) = oneshot::channel::<String>();
    let tx = SendBox(Some(tx));
    on_ui(app, move || {
        when_ready(id, move |_, core| unsafe {
            let mut tx = tx;
            cdp(core, method, &params, move |r| {
                if let Some(t) = tx.0.take() {
                    let _ = t.send(r);
                }
            });
        });
    })
    .await?;
    let _ = tokio::time::timeout(std::time::Duration::from_secs(5), rx).await;
    Ok(Value::Null)
}

/// focus(): keyboard focus into the page; blur(): back to the launcher.
pub async fn focus(app: &AppHandle, id: u32, on: bool) -> Result<Value, String> {
    if on {
        on_ui(app, move || {
            when_ready(id, |c, _| unsafe {
                let _ = c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            });
        })
        .await?;
    } else if let Some(w) = app.get_webview_window("main") {
        let _ = w.with_webview(|w| unsafe {
            let _ = w.controller().MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        });
    }
    Ok(Value::Null)
}

/// A picture of the page as it is now (PNG data URL): shown in its place
/// while something of the launcher's is drawn over it.
pub async fn snapshot(app: &AppHandle, id: u32) -> Result<Value, String> {
    use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
    let (tx, rx) = oneshot::channel::<Option<Vec<u8>>>();
    let tx = SendBox(Some(tx));
    on_ui(app, move || {
        let mut tx = tx;
        let ok = with_guest(id, |g| g.core.clone()).flatten();
        let Some(core) = ok else {
            if let Some(t) = tx.0.take() {
                let _ = t.send(None);
            }
            return;
        };
        unsafe {
            let Ok(stream) = CreateStreamOnHGlobal(Default::default(), true) else {
                if let Some(t) = tx.0.take() {
                    let _ = t.send(None);
                }
                return;
            };
            let s2 = stream.clone();
            let handler = CapturePreviewCompletedHandler::create(Box::new(move |err| {
                let bytes = if err.is_ok() { read_stream(&s2) } else { None };
                if let Some(t) = tx.0.take() {
                    let _ = t.send(bytes);
                }
                Ok(())
            }));
            let _ = core.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &handler);
        }
    })
    .await?;
    let bytes = tokio::time::timeout(std::time::Duration::from_secs(5), rx).await.ok().and_then(|r| r.ok()).flatten();
    Ok(bytes.map(|b| json!(format!("data:image/png;base64,{}", crate::util::base64(&b)))).unwrap_or(Value::Null))
}

unsafe fn read_stream(stream: &windows::Win32::System::Com::IStream) -> Option<Vec<u8>> {
    use windows::Win32::System::Com::{STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};
    let mut st = STATSTG::default();
    stream.Stat(&mut st, STATFLAG_NONAME).ok()?;
    let len = st.cbSize as usize;
    stream.Seek(0, STREAM_SEEK_SET, None).ok()?;
    let mut buf = vec![0u8; len];
    let mut read = 0u32;
    let _ = stream.Read(buf.as_mut_ptr() as *mut _, len as u32, Some(&mut read));
    buf.truncate(read as usize);
    Some(buf)
}

/// Erase the page's whole profile (cookies and site data): signing the
/// service out of Friends and Messages (Settings › Social). The renderer
/// makes the page hidden just for this and destroys it right after.
pub async fn clear(app: &AppHandle, id: u32) -> Result<Value, String> {
    let (tx, rx) = oneshot::channel::<bool>();
    let tx = SendBox(Some(tx));
    on_ui(app, move || {
        let mut tx = tx;
        if with_guest(id, |_| ()).is_none() {
            if let Some(t) = tx.0.take() {
                let _ = t.send(false);
            }
            return;
        }
        when_ready(id, move |_, core| unsafe {
            let mut tx = tx;
            let done = move |ok: bool, tx: &mut Option<oneshot::Sender<bool>>| {
                if let Some(t) = tx.take() {
                    let _ = t.send(ok);
                }
            };
            let profile = core
                .cast::<ICoreWebView2_13>()
                .ok()
                .and_then(|c| c.Profile().ok())
                .and_then(|p| p.cast::<ICoreWebView2Profile2>().ok());
            let Some(profile) = profile else {
                done(false, &mut tx.0);
                return;
            };
            let handler = ClearBrowsingDataCompletedHandler::create(Box::new(move |err| {
                done(err.is_ok(), &mut tx.0);
                Ok(())
            }));
            // On error the handler may never run; the wait below times
            // out and answers false.
            let _ = profile.ClearBrowsingDataAll(&handler);
        });
    })
    .await?;
    let ok = tokio::time::timeout(std::time::Duration::from_secs(15), rx).await.ok().and_then(|r| r.ok()).unwrap_or(false);
    Ok(json!(ok))
}

/// What the renderer's <webview> asks for (channel "web:*").
pub async fn dispatch(app: &AppHandle, op: &str, a: Value) -> Result<Value, String> {
    let id = a["id"].as_u64().unwrap_or(0) as u32;
    match op {
        "create" => create(app, a).await,
        "bounds" => bounds(app, a).await,
        "destroy" => destroy(app, id).await,
        "navigate" => navigate(app, id, a["url"].as_str().unwrap_or("").to_string()).await,
        "exec" => exec(app, id, a["code"].as_str().unwrap_or("").to_string()).await,
        "zoom" => zoom(app, id, crate::util::num(&a["factor"])).await,
        "input" => input(app, id, a["ev"].clone(), crate::util::num(&a["zoom"])).await,
        "insertText" => insert_text(app, id, a["text"].as_str().unwrap_or("").to_string()).await,
        "focus" => focus(app, id, a["on"] != false).await,
        "snapshot" => snapshot(app, id).await,
        "clear" => clear(app, id).await,
        _ => Err(format!("Unknown web request {op}")),
    }
}

#[allow(dead_code)]
fn _unused() -> LRESULT {
    LRESULT(0)
}
