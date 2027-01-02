//! Epic Games downloads: installs and updates under way in the Epic Games
//! Launcher (the new one, %LOCALAPPDATA%\com.epicgames.eglv2), for the
//! Downloads screen, the game hub and the tiles' progress bars. Everything is
//! read from the launcher's own log (the newest logs\EpicGamesLauncher_*.log);
//! nothing is sent to Epic and its auth folder isn't read.
//!
//!  - "ProductState transition ... new_state=X ... app_id=ns:item:appName":
//!    Queued, Installing / Updating (downloading), Paused / CanResumeInstall,
//!    CanLaunch (done).
//!  - "(Install|Update) prepared, requesting the first chunk ... bytes=N": how
//!    much this download fetches.
//!  - "event Download.Started / Paused / Ended ... attempt_id=.. bytes_transferred=N".
//!
//! The launcher doesn't log a running byte count. The exact numbers come
//! from its own loopback Install API (api.json in the same folder names the
//! port; GET /operations reports downloadedBytes/downloadSize per running
//! operation — the same numbers its Downloads screen shows). The machine
//! secret from api.json is only ever sent back to 127.0.0.1 and never
//! logged. If the API doesn't answer (an older launcher), progress falls
//! back to EpicGamesLauncher.exe's I/O counters (the helper's procIo, summed
//! over every process with that name, read about once a second while
//! something downloads), as for Steam.

use crate::util::{now_ms, send};
use crate::{launcher, library};
use regex::Regex;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        LazyLock, Mutex,
    },
    time::Duration,
};
use tauri::AppHandle;

const BUSY_POLL: u64 = 500; // twice a second while downloading, like Steam's screen refresh
const IDLE_POLL: u64 = 5000;
/// At most this much of a log is read when the launcher starts looking at it.
const FIRST_READ: u64 = 32 * 1024 * 1024;
/// The launcher's process (lower case, no .exe, as the monitor and procIo name it).
const PROCESS: &str = "epicgameslauncher";

#[derive(Clone, Default)]
struct Product {
    state: String,
    /// Bytes this download fetches ("prepared" line), 0 until then.
    total: f64,
    install: bool,
    prepared_at: i64,
    /// The attempt under way (Download.Started), so its own bytes aren't counted as earlier traffic.
    attempt: String,
    since: i64,
    /// Written ("Gravados") bytes from the log, when it reports them.
    written: f64,
    write_total: f64,
}

#[derive(Clone, Copy)]
struct Io {
    t: i64,
    pid: u64,
    other: f64,
    write: f64,
}

#[derive(Clone, Copy)]
struct Live {
    done: f64,
    other: f64,
    pid: u64,
    total: f64,
    /// Where it had got to the last time we looked.
    last: f64,
}

/// Exact progress from the Install API for one app key.
#[derive(Clone)]
struct Op {
    /// The operation's id in Epic's Install API, for cancelling it there.
    id: String,
    done: f64,
    total: f64,
    /// Written bytes, only when the service reports them (Epic's screen
    /// shows Gravado next to Baixado); 0 hides the line.
    written: f64,
    write_total: f64,
    at: i64,
}

#[derive(Default)]
struct State {
    log: Option<PathBuf>,
    pos: u64,
    products: HashMap<String, Product>,
    /// attempt id -> (app key, bytes it fetched), from Paused / Ended events of this log.
    attempts: HashMap<String, (String, f64)>,
    io: Option<Io>,
    /// pid -> last counters seen, and the monotonic totals across pids.
    io_pids: HashMap<u64, (f64, f64, f64)>,
    io_virtual: Option<(f64, f64, f64)>,
    samples: Vec<Io>,
    speed: f64,
    /// Epic's own disk-write rate, for the Downloads screen's Escrever line.
    write_speed: f64,
    /// app key -> exact progress from the Install API, and its samples for speed.
    ops: HashMap<String, Op>,
    op_samples: HashMap<String, Vec<(i64, f64)>>,
    live: HashMap<String, Live>,
    /// app key -> (status last announced, game id, name, install)
    notified: HashMap<String, (String, Value, Value, bool)>,
    last_sig: String,
}

static STATE: LazyLock<Mutex<State>> = LazyLock::new(|| Mutex::new(State::default()));
static GEN: AtomicU64 = AtomicU64::new(0);
static STOPPED: AtomicBool = AtomicBool::new(false);

fn base() -> PathBuf {
    PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_default()).join("com.epicgames.eglv2")
}

/// The new Epic Games Launcher has been used on this PC.
pub fn available() -> bool {
    base().join("logs").is_dir()
}

pub fn start(app: &AppHandle) {
    if !available() {
        return;
    }
    STOPPED.store(false, Ordering::SeqCst);
    let gen = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // Once at start, even with Epic closed: a download paused or
        // queued before the PC/launcher went off (power cut included)
        // is in the previous session's log, and Downloads must list it
        // as resumable instead of forgetting it until Epic is opened
        // by hand. Bounded: the log tail only, then the loop below
        // goes back to skipping scans while Epic is closed.
        let _ = tauri::async_runtime::spawn_blocking(read_log).await;
        publish(&app);
        loop {
            if GEN.load(Ordering::SeqCst) != gen || STOPPED.load(Ordering::SeqCst) {
                return;
            }
            let running = launcher_running(&app);
            let has_active = STATE.lock().unwrap().products.values().any(|p| status_of(&p.state).is_some());
            // Skip log directory scans when Epic Games Launcher isn't running and no download is tracked.
            if running || has_active {
                let _ = tauri::async_runtime::spawn_blocking(read_log).await;
            }
            let busy = running && STATE.lock().unwrap().products.values().any(|p| matches!(status_of(&p.state), Some("downloading" | "installing" | "queued")));
            // The exact numbers also while paused, so the row never goes stale.
            if running && has_active {
                sample_operations().await;
            }
            if busy {
                sample_io(&app).await;
            } else {
                let mut s = STATE.lock().unwrap();
                s.samples.clear();
                s.speed = 0.0;
                s.write_speed = 0.0;
            }
            if running || has_active {
                announce(&app);
                publish(&app);
            }
            let wait_ms = if busy {
                BUSY_POLL
            } else if crate::games::asleep(&app) {
                30_000
            } else {
                IDLE_POLL
            };
            tokio::time::sleep(Duration::from_millis(wait_ms)).await;
        }
    });
}

pub fn stop() {
    STOPPED.store(true, Ordering::SeqCst);
    GEN.fetch_add(1, Ordering::SeqCst);
}

/* ---------------------------------------------------------------- */
/* The log                                                           */
/* ---------------------------------------------------------------- */

fn newest_log() -> Option<PathBuf> {
    fs::read_dir(base().join("logs"))
        .ok()?
        .flatten()
        .filter(|e| {
            let n = e.file_name().to_string_lossy().to_lowercase();
            n.starts_with("epicgameslauncher") && n.ends_with(".log")
        })
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .max_by_key(|(m, _)| *m)
        .map(|(_, p)| p)
}

/// Reads what the launcher wrote since the last look (a new log: its last FIRST_READ bytes),
/// streaming lines with a 64 KB BufReader outside the STATE mutex to avoid large memory spikes.
fn read_log() {
    use std::io::BufRead;
    let Some(file) = newest_log() else { return };
    let len = fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
    let (reset, start_pos) = {
        let s = STATE.lock().unwrap();
        let reset = s.log.as_ref() != Some(&file) || len < s.pos;
        let pos = if reset { len.saturating_sub(FIRST_READ) } else { s.pos };
        (reset, pos)
    };
    if !reset && len <= start_pos {
        return;
    }
    let from = if len.saturating_sub(start_pos) > FIRST_READ { len - FIRST_READ } else { start_pos };
    let Ok(mut f) = fs::File::open(&file) else { return };
    if f.seek(SeekFrom::Start(from)).is_err() {
        return;
    }
    let mut reader = std::io::BufReader::with_capacity(64 * 1024, f.take(len - from));
    let mut lines: Vec<String> = Vec::new();
    let mut raw = Vec::new();
    let mut consumed = 0u64;
    let mut first_line = from > 0 && (reset || from > start_pos);
    loop {
        raw.clear();
        let Ok(n) = reader.read_until(b'\n', &mut raw) else { break };
        if n == 0 || !raw.ends_with(b"\n") {
            break; // partial trailing line stays for next read
        }
        consumed += n as u64;
        if first_line {
            first_line = false;
            continue;
        }
        let line = String::from_utf8_lossy(&raw);
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.contains("category=Library.ProductStateChanged")
            || trimmed.contains("category=Download.InstallPrepared")
            || trimmed.contains("category=Download.UpdatePrepared")
            || trimmed.contains("category=Download.Started")
            || trimmed.contains("category=Download.Paused")
            || trimmed.contains("category=Download.Ended")
        {
            lines.push(trimmed.to_string());
        }
    }
    let mut s = STATE.lock().unwrap();
    if reset {
        s.log = Some(file);
        s.pos = from + consumed;
        s.products.clear();
        s.attempts.clear();
        s.live.clear();
    } else if consumed > 0 {
        s.pos = from + consumed;
    }
    for line in &lines {
        parse_line(&mut s, line);
    }
}

static FIELD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"\b([a-z_]+)=("[^"]*"|\S+)"#).unwrap());

fn fields(line: &str) -> HashMap<&str, &str> {
    FIELD
        .captures_iter(line)
        .filter_map(|c| {
            let k = c.get(1)?.as_str();
            let v = c.get(2)?.as_str();
            Some((k, v.strip_prefix('"').and_then(|v| v.strip_suffix('"')).unwrap_or(v)))
        })
        .collect()
}

/// "2026-12-05T20:19:51.676053Z" (UTC) -> ms since 1970.
fn utc_ms(s: &str) -> Option<i64> {
    let n = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (n(0, 4)?, n(5, 7)?, n(8, 10)?, n(11, 13)?, n(14, 16)?, n(17, 19)?);
    let ms = if s.as_bytes().get(19) == Some(&b'.') { n(20, 23).unwrap_or(0) } else { 0 };
    // Days from 1970-01-01 (proleptic Gregorian).
    let (y2, m2) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * m2 + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(((days * 24 + h) * 60 + mi) * 60_000 + se * 1000 + ms)
}

fn parse_line(s: &mut State, line: &str) {
    let interesting = line.contains("category=Library.ProductStateChanged")
        || line.contains("category=Download.InstallPrepared")
        || line.contains("category=Download.UpdatePrepared")
        || line.contains("category=Download.Started")
        || line.contains("category=Download.Paused")
        || line.contains("category=Download.Ended");
    if !interesting {
        return;
    }
    let at = utc_ms(line).unwrap_or_else(now_ms);
    let f = fields(line);
    if line.contains("category=Library.ProductStateChanged") {
        let (Some(key), Some(state)) = (f.get("app_id"), f.get("new_state")) else { return };
        let p = s.products.entry(key.to_string()).or_default();
        if status_of(&p.state).is_none() {
            // Something new starts: forget the last download's numbers.
            *p = Product { since: at, ..Default::default() };
        }
        p.state = state.to_string();
        if status_of(state).is_none() {
            p.total = 0.0;
            p.attempt.clear();
        }
    } else if line.contains("category=Download.InstallPrepared") || line.contains("category=Download.UpdatePrepared") {
        let Some(key) = f.get("app_id") else { return };
        let p = s.products.entry(key.to_string()).or_default();
        p.total = f.get("bytes").and_then(|b| b.parse().ok()).unwrap_or(0.0);
        for k in ["install_bytes", "install_size", "written_total", "total_written_bytes"] {
            if let Some(n) = f.get(k).and_then(|b| b.parse::<f64>().ok()).filter(|n| *n > 0.0) { p.write_total = n; }
        }
        p.install = line.contains("category=Download.InstallPrepared");
        p.prepared_at = at;
        s.live.remove(*key);
    } else {
        let (Some(ns), Some(item), Some(name), Some(attempt)) = (f.get("namespace_id"), f.get("item_id"), f.get("app_name"), f.get("attempt_id")) else { return };
        let key = format!("{ns}:{item}:{name}");
        if line.contains("category=Download.Started") {
            s.products.entry(key).or_default().attempt = attempt.to_string();
        } else {
            let bytes: f64 = f.get("bytes_transferred").and_then(|b| b.parse().ok()).unwrap_or(0.0);
            if let Some(p) = s.products.get_mut(&key) {
                for k in ["bytes_written", "written_bytes", "bytes_staged", "staged_bytes"] {
                    if let Some(n) = f.get(k).and_then(|b| b.parse::<f64>().ok()).filter(|n| *n > 0.0) { p.written = p.written.max(n); }
                }
                for k in ["install_bytes", "install_size", "written_total", "total_written_bytes"] {
                    if let Some(n) = f.get(k).and_then(|b| b.parse::<f64>().ok()).filter(|n| *n > 0.0) { p.write_total = n; }
                }
            }
            let slot = s.attempts.entry(attempt.to_string()).or_insert((key, 0.0));
            slot.1 = slot.1.max(bytes);
        }
    }
}

/// The launcher's product state -> our status (None: nothing to show).
fn status_of(state: &str) -> Option<&'static str> {
    match state {
        "Queued" | "WaitingForDiskSpace" => Some("queued"),
        "Installing" | "Updating" | "Downloading" => Some("downloading"),
        "Verifying" | "Repairing" | "Moving" => Some("installing"),
        "Paused" | "CanResumeInstall" | "CanResumeUpdate" => Some("paused"),
        _ => None,
    }
}

/* ---------------------------------------------------------------- */
/* Progress                                                          */
/* ---------------------------------------------------------------- */

fn launcher_running(app: &AppHandle) -> bool {
    launcher(app).monitor.program_running(PROCESS)
}

/// The exact progress from the launcher's loopback Install API: the same
/// downloadedBytes/downloadSize its Downloads screen shows. Only ever
/// talks to 127.0.0.1; the machine secret from api.json goes in the
/// header the API asks for and nowhere else.
/// Written ("Gravados") bytes and their total from an operation's
/// progress object, wherever Epic puts them: any nesting, camelCase
/// or snake_case. Download fields are never mistaken for written.
fn written_of(progress: &Value) -> (f64, f64) {
    fn norm(k: &str) -> String { k.chars().filter(|c| c.is_ascii_alphanumeric()).flat_map(|c| c.to_lowercase()).collect() }
    fn walk(v: &Value, written: &mut f64, total: &mut f64, depth: u32) {
        if depth > 6 { return; }
        match v {
            Value::Object(map) => {
                for (k, val) in map {
                    let n = crate::util::num(val);
                    if n > 0.0 {
                        match norm(k).as_str() {
                            "writtenbytes" | "byteswritten" | "written" | "stagedbytes" | "bytesstaged"
                            | "committedbytes" | "bytescommitted" | "uncompressedbytes" | "bytesuncompressed"
                            | "installedbytes" | "bytesinstalled" | "diskbytes" | "bytesondisk"
                            | "writtenamount" | "amountwritten" => *written = written.max(n),
                            "installsize" | "writtensize" | "writesize" | "stagedsize" | "totalwrittenbytes"
                            | "commitsize" | "installedsize" | "uncompressedsize" | "buildsize"
                            | "totalbuildsize" | "totalsizeondisk" | "writtentotal" | "totalwritten" => *total = total.max(n),
                            _ => {}
                        }
                    }
                    walk(val, written, total, depth + 1);
                }
            }
            Value::Array(a) => { for x in a { walk(x, written, total, depth + 1); } }
            _ => {}
        }
    }
    let (mut written, mut total) = (0.0, 0.0);
    walk(progress, &mut written, &mut total, 0);
    (written, total)
}

async fn sample_operations() {
    let Ok(text) = fs::read_to_string(base().join("api.json")) else { return };
    let Ok(api) = serde_json::from_str::<Value>(&text) else { return };
    let port = crate::util::num(&api["port"]) as u64;
    let Some(secret) = api["machineSecret"].as_str().filter(|s| !s.is_empty()) else { return };
    if port == 0 {
        return;
    }
    let url = format!("http://127.0.0.1:{port}/api/v1/installation/operations");
    let Ok(res) = crate::metadata::client()
        .get(&url)
        .header("x-epic-machine-secret", secret)
        .timeout(Duration::from_millis(2500))
        .send()
        .await
    else {
        return;
    };
    if !res.status().is_success() {
        return;
    }
    let Ok(data) = res.json::<Value>().await else { return };
    let now = now_ms();
    let mut s = STATE.lock().unwrap();
    let mut seen: Vec<String> = Vec::new();
    for bucket in ["running", "queued", "suspended"] {
        let Some(ops) = data[bucket].as_array() else { continue };
        for op in ops {
            let actions = op["request"]["body"]["actions"].as_array().or_else(|| op["actions"].as_array());
            let Some(actions) = actions else { continue };
            let stats = &op["progress"]["bpsOngoingStats"];
            for a in actions {
                let Some(ns) = a["sandboxId"].as_str() else { continue };
                // The log keys a product "namespace:item:appName". The
                // launcher's own operations may omit itemId (its Repair
                // actions do) and artifactId may be a hash, so requiring
                // itemId silently dropped every operation and the screen
                // fell back to the I/O estimate (95 MB shown for a 14.6 GB
                // download on the TV, V51). Match what is there: item or
                // artifact when named, else the only active product in
                // that namespace, else the only active product at all
                // (the launcher fetches one download at a time).
                let item = a["itemId"].as_str().unwrap_or("");
                let artifact = a["artifactId"].as_str().unwrap_or("");
                let parts = |k: &str| {
                    let mut p = k.split(':');
                    (p.next().unwrap_or("").to_string(), p.next().unwrap_or("").to_string(), p.next().unwrap_or("").to_string())
                };
                let active: Vec<String> = s.products.iter().filter(|(_, p)| status_of(&p.state).is_some()).map(|(k, _)| k.clone()).collect();
                let key = active.iter().find(|k| {
                    let (kns, kitem, kapp) = parts(k);
                    kns == ns && ((!item.is_empty() && kitem == item) || (!artifact.is_empty() && kapp == artifact))
                }).cloned().or_else(|| {
                    let in_ns: Vec<&String> = active.iter().filter(|k| parts(k).0 == ns).collect();
                    if in_ns.len() == 1 { Some(in_ns[0].clone()) } else if active.len() == 1 { Some(active[0].clone()) } else { None }
                });
                let Some(key) = key else { continue };
                if seen.contains(&key) {
                    continue;
                }
                seen.push(key.clone());
                let done = crate::util::num(&stats["downloadedBytes"]);
                let total = crate::util::num(&stats["downloadSize"]);
                let progress = &op["progress"];
                // Edley's TV, 2027-01-01: Epic showed "Gravados
                // 4,6 / 10,8 GB" beside the downloaded count and the
                // launcher showed nothing — the written figures were
                // not under the spellings/level guessed in V7.0. The
                // documented bpsOngoingStats carries only the download
                // count, so search the whole progress object, any
                // nesting/spelling, for written/install-size fields.
                // Only Epic's own numbers; absent stays 0 and the
                // screen omits Gravados. The downloaded number above
                // is untouched.
                let (written, write_total) = written_of(progress);
                s.ops.insert(key.clone(), Op { id: op["id"].as_str().unwrap_or("").to_string(), done, total, written, write_total, at: now });
                let samples = s.op_samples.entry(key).or_default();
                samples.retain(|x| now - x.0 <= 30000);
                if samples.last().is_none_or(|x| x.1 != done) {
                    samples.push((now, done));
                }
            }
        }
    }
    s.ops.retain(|k, op| seen.contains(k) || now - op.at <= 15000);
    let kept: Vec<String> = s.ops.keys().cloned().collect();
    s.op_samples.retain(|k, _| kept.contains(k));
}

/// Speed from the Install API's own byte count over the last few seconds.
fn op_speed(s: &State, key: &str) -> f64 {
    let Some(samples) = s.op_samples.get(key) else { return 0.0 };
    let now = now_ms();
    let mut recent: Vec<&(i64, f64)> = samples.iter().filter(|x| now - x.0 <= 3000).collect();
    // Sparse samples (the API answering slowly): anchor on the newest
    // older one instead of reporting no speed at all.
    if recent.len() < 2 && samples.len() >= 2 {
        recent = samples[samples.len() - 2..].iter().collect();
    }
    if recent.len() < 2 {
        return 0.0;
    }
    let (first, last) = (recent[0], recent[recent.len() - 1]);
    if last.0 - first.0 < 900 || last.1 < first.1 {
        return 0.0;
    }
    (last.1 - first.1) / ((last.0 - first.0) as f64 / 1000.0)
}

async fn sample_io(app: &AppHandle) {
    let sys = launcher(app).system.clone();
    if !sys.available() {
        return;
    }
    let Ok(list) = sys.request("procIo", json!({ "name": PROCESS }), 3000).await else { return };
    let Some(list) = list.as_array().filter(|a| !a.is_empty()) else { return };
    // Sum every EpicGamesLauncher process: picking the one with the
    // biggest counter can land on an idle window while another process
    // does the downloading, and the numbers crawl (95 MB shown for a
    // 14.6 GB download, 2026-12-19). A virtual counter adds each pid's
    // growth, so a process starting or exiting never jumps it backwards.
    let mut s = STATE.lock().unwrap();
    if s.io_virtual.is_none() {
        let mut v = (0.0, 0.0, 0.0);
        for p in list {
            let cur = (crate::util::num(&p["other"]), crate::util::num(&p["write"]), crate::util::num(&p["read"]));
            s.io_pids.insert(crate::util::num(&p["pid"]) as u64, cur);
            v.0 += cur.0;
            v.1 += cur.1;
            v.2 += cur.2;
        }
        s.io_virtual = Some(v);
    } else {
        let mut alive: Vec<u64> = Vec::new();
        let mut v = s.io_virtual.unwrap();
        for p in list {
            let pid = crate::util::num(&p["pid"]) as u64;
            alive.push(pid);
            let cur = (crate::util::num(&p["other"]), crate::util::num(&p["write"]), crate::util::num(&p["read"]));
            if let Some(was) = s.io_pids.get(&pid) {
                v.0 += (cur.0 - was.0).max(0.0);
                v.1 += (cur.1 - was.1).max(0.0);
                v.2 += (cur.2 - was.2).max(0.0);
            }
            s.io_pids.insert(pid, cur);
        }
        s.io_pids.retain(|pid, _| alive.contains(pid));
        s.io_virtual = Some(v);
    }
    // Fallback only (the Install API normally wins): the "other" counter
    // barely moved on the TV while Epic wrote 15.9 MB/s to disk, so the
    // estimate follows whichever counter grows more.
    let v = s.io_virtual.unwrap();
    let now = Io { t: now_ms(), pid: 1, other: v.0.max(v.1), write: v.1 };
    s.samples.retain(|x| now.t - x.t <= 30000);
    s.samples.push(now);
    let recent: Vec<Io> = s.samples.iter().copied().filter(|x| now.t - x.t <= 2500).collect();
    if let Some(first) = recent.first() {
        if now.t - first.t >= 900 {
            s.speed = ((now.other - first.other) / ((now.t - first.t) as f64 / 1000.0)).max(0.0);
            s.write_speed = ((now.write - first.write) / ((now.t - first.t) as f64 / 1000.0)).max(0.0);
        }
    }
    s.io = Some(now);
}

/// The launcher's traffic counter when a download was prepared: from the
/// samples taken around then, or (it started before we looked) everything
/// but what the session's other downloads fetched.
fn anchor(s: &State, key: &str, p: &Product, io: Io) -> Live {
    let before = s.samples.iter().filter(|x| x.pid == io.pid && x.t <= p.prepared_at).next_back();
    let after = s.samples.iter().find(|x| x.pid == io.pid && x.t >= p.prepared_at);
    if let (Some(a), Some(b)) = (before, after) {
        if b.t - a.t <= 10000 {
            let k = if b.t > a.t { (p.prepared_at - a.t) as f64 / (b.t - a.t) as f64 } else { 0.0 };
            return Live { done: 0.0, other: a.other + (b.other - a.other) * k, pid: io.pid, total: p.total, last: 0.0 };
        }
    }
    let others: f64 = s.attempts.iter().filter(|(id, (k, _))| **id != p.attempt || k != key).map(|(_, (_, b))| *b).sum();
    let done = (io.other - others).clamp(0.0, p.total * 0.98);
    Live { done, other: io.other, pid: io.pid, total: p.total, last: done }
}

/// Epic games being installed or updated, shaped like steamdownloads' items.
pub fn items(app: &AppHandle) -> Vec<Value> {
    if !available() || !STATE.lock().unwrap().products.values().any(|p| status_of(&p.state).is_some()) {
        return Vec::new();
    }
    // Look up only the lightweight fields of matching Epic games without cloning all of library.json.
    let epic_games: HashMap<String, (String, bool)> = library::with_games(app, |games| {
        games
            .iter()
            .filter(|g| g["source"] == "epic")
            .filter_map(|g| Some((g["id"].as_str()?.to_string(), (g["name"].as_str().unwrap_or("").to_string(), g["installed"] != false))))
            .collect()
    });
    let running = launcher_running(app);
    let mut s = STATE.lock().unwrap();
    let mut out = Vec::new();
    let mut taken = false; // the traffic goes to one download (the launcher fetches one at a time)
    let mut keys: Vec<String> = s.products.keys().cloned().collect();
    // Queue order: under way first, then queued in the order they were
    // prepared, then paused — the order Epic itself shows.
    keys.sort_by_key(|k| {
        let p = &s.products[k];
        let rank = match status_of(&p.state) {
            Some("downloading" | "installing") => 0,
            Some("queued") => 1,
            _ => 2,
        };
        (rank, if p.prepared_at != 0 { p.prepared_at } else { p.since })
    });
    for key in keys {
        let p = s.products[&key].clone();
        let Some(mut status) = status_of(&p.state) else {
            s.live.remove(&key);
            continue;
        };
        let app_name = key.rsplit(':').next().unwrap_or("");
        let id = format!("epic-{app_name}");
        // Add-ons and other parts of a game have no tile of their own.
        let Some((game_name, game_installed)) = epic_games.get(&id) else { continue };
        if !running && status != "paused" {
            status = "paused"; // the launcher closed in the middle: it picks up again when it starts
        }
        let mut done = 0.0;
        let mut bps = 0.0;
        let mut phase = "";
        let mut total = p.total;
        // The Install API's own numbers win over every estimate: they are
        // what the Epic Downloads screen itself shows.
        let op = s.ops.get(&key).cloned().filter(|op| now_ms() - op.at < 10000 && (op.total > 0.0 || op.done > 0.0));
        if let Some(ref op) = op {
            if op.total > 0.0 {
                total = op.total;
            }
            done = op.done.min(if total > 0.0 { total } else { op.done });
            if status == "downloading" {
                bps = op_speed(&s, &key);
            }
            if status == "downloading" && total > 0.0 && done >= total {
                status = "installing";
                phase = "committing";
                bps = 0.0;
            }
            taken = true;
        }
        if status == "downloading" && total == 0.0 {
            phase = "preparing";
        }
        if op.is_none() && status == "downloading" && p.total > 0.0 && !taken {
            if let Some(io) = s.io.filter(|io| now_ms() - io.t < 10000) {
                if !s.live.get(&key).is_some_and(|l| l.pid == io.pid && l.total == p.total) {
                    let lv = anchor(&s, &key, &p, io);
                    s.live.insert(key.clone(), lv);
                }
                let lv = s.live[&key];
                taken = true;
                done = (lv.done + io.other - lv.other).max(0.0);
                bps = s.speed;
                if done >= p.total {
                    // Everything is in: the launcher puts the files together.
                    status = "installing";
                    phase = "committing";
                    bps = 0.0;
                }
                done = done.min(p.total);
                if let Some(l) = s.live.get_mut(&key) {
                    l.last = done;
                }
            }
        } else if op.is_none() {
            if let Some(lv) = s.live.get(&key).filter(|l| l.total == p.total) {
                // Paused or queued again: where it got to.
                done = lv.last.min(p.total);
            }
        }
        let install = p.install || !*game_installed;
        out.push(json!({
            "appid": format!("epic:{app_name}"),
            "source": "epic",
            "gameId": id,
            "name": game_name,
            "status": status,
            "phase": phase,
            "install": install,
            "total": total,
            "done": done,
            "stageTotal": op.as_ref().map(|op| op.write_total).filter(|n| *n > 0.0).unwrap_or(p.write_total),
            "staged": op.as_ref().map(|op| op.written).filter(|n| *n > 0.0).unwrap_or(p.written),
            // The Install API named this download's operation, so Cancel
            // here can stop it there (progress preserved, resumable).
            "epicOp": op.as_ref().is_some_and(|op| !op.id.is_empty()),
            "speed": crate::util::js_round(bps),
            "writeSpeed": if matches!(status, "downloading" | "installing") { crate::util::js_round(s.write_speed) } else { 0 },
            "eta": if bps > 0.0 && total > done { json!(crate::util::js_round((total - done) / bps)) } else { Value::Null },
            "error": "",
            "scheduled": 0,
            "launcherRunning": running,
            "since": if p.prepared_at != 0 { p.prepared_at } else { p.since },
        }));
    }
    out
}

/// Cancel this game's download through Epic's loopback Install API
/// (DELETE /operations/{{id}}; progress is preserved, so it can resume
/// later). There is no pause/suspend route in that API — pausing an
/// Epic download still happens in Epic itself.
pub async fn cancel(app_name: &str) -> Result<(), String> {{
    let (key, id) = {{
        let s = STATE.lock().unwrap();
        s.ops
            .iter()
            .find(|(k, op)| k.rsplit(':').next() == Some(app_name) && !op.id.is_empty())
            .map(|(k, op)| (k.clone(), op.id.clone()))
            .ok_or("Epic did not name this download, so it can only be cancelled in Epic.")?
    }};
    let text = fs::read_to_string(base().join("api.json")).map_err(|_| "Epic did not name this download, so it can only be cancelled in Epic.".to_string())?;
    let api: Value = serde_json::from_str(&text).map_err(|_| "Epic did not name this download, so it can only be cancelled in Epic.".to_string())?;
    let port = crate::util::num(&api["port"]) as u64;
    let secret = api["machineSecret"].as_str().filter(|s| !s.is_empty()).ok_or("Epic did not name this download, so it can only be cancelled in Epic.")?;
    if port == 0 {{
        return Err("Epic did not name this download, so it can only be cancelled in Epic.".into());
    }}
    let url = format!("http://127.0.0.1:{{port}}/api/v1/installation/operations/{{id}}");
    let res = crate::metadata::client()
        .delete(&url)
        .header("x-epic-machine-secret", secret)
        .timeout(Duration::from_millis(5000))
        .send()
        .await
        .map_err(|_| "Epic did not cancel this download.".to_string())?;
    if !res.status().is_success() {{
        return Err("Epic did not cancel this download.".into());
    }}
    let mut s = STATE.lock().unwrap();
    s.ops.remove(&key);
    s.op_samples.remove(&key);
    Ok(())
}}

/* ---------------------------------------------------------------- */
/* Telling the interface                                             */
/* ---------------------------------------------------------------- */

fn publish(app: &AppHandle) {
    let list = items(app);
    let busy = list.iter().any(|i| matches!(i["status"].as_str(), Some("downloading" | "installing")));
    let sig = Value::Array(
        list.iter()
            .map(|i| {
                let done = crate::util::num(&i["done"]);
                json!([i["appid"], i["status"], i["phase"], i["total"], i["launcherRunning"], if busy { json!(crate::util::js_round(done / 1e5)) } else { i["done"].clone() }, crate::util::js_round(crate::util::num(&i["staged"]) / 1e5), crate::util::js_round(crate::util::num(&i["speed"]) / 1e5), crate::util::js_round(crate::util::num(&i["writeSpeed"]) / 1e5)])
            })
            .collect(),
    )
    .to_string();
    {
        let mut s = STATE.lock().unwrap();
        if sig == s.last_sig {
            return;
        }
        s.last_sig = sig;
    }
    send(app, "downloads:state", crate::steamdownloads::public_state(app));
}

fn fmt_bytes(n: f64) -> String {
    let u = ["B", "KB", "MB", "GB", "TB"];
    let mut i = 0;
    let mut v = n;
    // Store units: binary GiB labelled GB (V64), so divide by 1024.
    while v >= 1024.0 && i < u.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if v >= 100.0 || i == 0 {
        format!("{} {}", crate::util::js_round(v), u[i])
    } else {
        format!("{:.1} {}", v, u[i])
    }
}

fn notify(app: &AppHandle, n: Value) {
    let mut out = json!({ "icon": "download", "kind": "downloads" });
    if let (Value::Object(o), Value::Object(m)) = (&mut out, n) {
        o.extend(m);
    }
    send(app, "notify", out);
}

/// "Downloading" when one starts, "Download complete" / "Update complete" when the launcher says it can be played.
fn announce(app: &AppHandle) {
    let list = items(app);
    let gone: Vec<(String, (String, Value, Value, bool))> = {
        let s = STATE.lock().unwrap();
        s.notified.iter().filter(|(k, _)| !list.iter().any(|i| i["appid"] == k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect()
    };
    for (appid, (was, game_id, name, install)) in gone {
        let finished = {
            let mut s = STATE.lock().unwrap();
            s.notified.remove(&appid);
            let app_name = appid.trim_start_matches("epic:");
            s.products.iter().any(|(k, p)| k.rsplit(':').next() == Some(app_name) && (p.state == "CanLaunch" || p.state == "Running"))
        };
        if finished && was != "available" {
            notify(app, json!({ "title": if install { "Download complete" } else { "Update complete" }, "body": name, "gameId": game_id }));
            if install {
                // A game finished installing: the library picks it up as installed.
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    library::scan(&app, true).await;
                });
            }
        }
    }
    for it in &list {
        let appid = crate::util::js_str(&it["appid"]);
        let status = crate::util::js_str(&it["status"]);
        let install = it["install"] == true;
        let was = {
            let mut s = STATE.lock().unwrap();
            let was = s.notified.get(&appid).map(|v| v.0.clone());
            if was.as_deref() == Some(status.as_str()) {
                continue;
            }
            s.notified.insert(appid.clone(), (status.clone(), it["gameId"].clone(), it["name"].clone(), install));
            was
        };
        let busy = |s: &str| s == "downloading" || s == "installing";
        if busy(&status) && !was.as_deref().is_some_and(busy) && was.as_deref() != Some("paused") {
            let name = crate::util::js_str(&it["name"]);
            let total = crate::util::num(&it["total"]);
            let body = if total != 0.0 { format!("{name} · {}", fmt_bytes(total)) } else { name };
            notify(app, json!({ "title": if install { "Downloading" } else { "Downloading update" }, "body": body, "gameId": it["gameId"], "silent": was.is_none() }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_utc_times() {
        assert_eq!(utc_ms("2026-12-05T20:19:51.676053Z  INFO"), Some(1796501991676));
        assert_eq!(utc_ms("1970-01-01T00:00:00Z"), Some(0));
    }

    #[test]
    fn written_bytes_any_spelling_or_nesting() {
        // Edley's numbers, 2027-01-01: downloaded 4,3/10,3 GB,
        // Gravados 4,6/10,8 GB; Farming: 8,0/25,8 + 10,7/38,1.
        let op = json!({"bpsOngoingStats": {"downloadedBytes": 4_300_000_000u64, "downloadSize": 10_300_000_000u64},
                        "disk": {"bytes_written": 4_600_000_000u64, "install_size": 10_800_000_000u64}});
        assert_eq!(written_of(&op), (4_600_000_000.0, 10_800_000_000.0));
        let op2 = json!({"bpsOngoingStats": {"downloadedBytes": 8_000_000_000u64, "downloadSize": 25_800_000_000u64,
                                             "stagedBytes": 10_700_000_000u64, "totalBuildSize": 38_100_000_000u64}});
        assert_eq!(written_of(&op2), (10_700_000_000.0, 38_100_000_000.0));
        // Nothing reported: zeroes, Gravados omitted, never invented.
        assert_eq!(written_of(&json!({"bpsOngoingStats": {"downloadedBytes": 1, "downloadSize": 2}})), (0.0, 0.0));
    }

    #[test]
    fn follows_a_download() {
        let mut s = State::default();
        let lines = [
            "2026-12-05T20:19:29.548327Z  INFO x: ProductState transition old_state=Some(CanLaunch) new_state=Queued category=Library.ProductStateChanged app_id=fn:4fe7:Fortnite",
            "2026-12-05T20:19:51.295133Z  INFO x: ProductState transition old_state=Some(Queued) new_state=Updating category=Library.ProductStateChanged app_id=fn:4fe7:Fortnite",
            r#"2026-12-05T20:19:51.628955Z EVENT x: event Download.Started category=Download.Started app_name="Fortnite" attempt_id="a1" automatic=true item_id="4fe7" namespace_id="fn""#,
            "2026-12-05T20:19:51.676053Z  INFO x: Update prepared, requesting the first chunk category=Download.UpdatePrepared app_id=fn:4fe7:Fortnite duration_ms=22115 chunk_count=20752 bytes=19622220797",
        ];
        for l in lines {
            parse_line(&mut s, l);
        }
        let p = &s.products["fn:4fe7:Fortnite"];
        assert_eq!(p.state, "Updating");
        assert_eq!(p.total, 19622220797.0);
        assert_eq!(p.attempt, "a1");
        assert!(!p.install);
        parse_line(&mut s, r#"2026-12-05T20:30:17.664597Z EVENT x: event Download.Ended category=Download.Ended app_name="Fortnite" attempt_id="a1" bytes_transferred=19622220797 item_id="4fe7" namespace_id="fn" outcome="completed""#);
        parse_line(&mut s, "2026-12-05T20:30:17.663377Z  INFO x: ProductState transition old_state=Some(Updating) new_state=CanLaunch category=Library.ProductStateChanged app_id=fn:4fe7:Fortnite");
        assert_eq!(s.attempts["a1"].1, 19622220797.0);
        assert_eq!(s.products["fn:4fe7:Fortnite"].state, "CanLaunch");
        assert!(status_of("CanLaunch").is_none());
    }
}
