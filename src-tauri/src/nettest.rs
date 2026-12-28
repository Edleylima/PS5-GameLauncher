//! Connection test (Settings › System › Connection): ping, download and
//! upload, only when the user asks for it — nothing polls, and with a game
//! open the Settings screen is not reachable, so it costs nothing while
//! playing. Data use is capped (about 25 MB down, 8 MB up at most) for
//! metered/rural links.
//!
//! More than one test server, tried in order: a single endpoint being
//! unreachable (provider routing, DNS, IPv6, the endpoint itself) used to
//! fail the whole test with a generic message even on a working link.
//! Ping and download fall back to the next server, upload has its own
//! fallback, and whatever could be measured is shown — the note says
//! plainly what could not, and a total failure says what kind of error
//! the last server gave (timeout, connection, HTTP status).

use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

static RUNNING: AtomicBool = AtomicBool::new(false);

const DOWN_CAP: u64 = 25_000_000;
const UP_BYTES: usize = 8_000_000;
const UP_FALLBACK_BYTES: usize = 2_000_000;
const PHASE: Duration = Duration::from_secs(8);

struct Server {
    name: &'static str,
    ping_url: &'static str,
    down_url: &'static str,
    /// Range header for the ping/download of static-file servers, so a
    /// ping never pulls the whole file.
    ranged: bool,
}

const SERVERS: &[Server] = &[
    Server {
        name: "Cloudflare",
        ping_url: "https://speed.cloudflare.com/__down?bytes=0",
        down_url: "https://speed.cloudflare.com/__down?bytes=25000000",
        ranged: false,
    },
    Server {
        name: "OVH",
        ping_url: "https://proof.ovh.net/files/10Mb.dat",
        down_url: "https://proof.ovh.net/files/10Mb.dat",
        ranged: true,
    },
    Server {
        name: "Tele2",
        ping_url: "https://speedtest.tele2.net/10MB.zip",
        down_url: "https://speedtest.tele2.net/10MB.zip",
        ranged: true,
    },
];

fn mbps(bytes: u64, elapsed: Duration) -> f64 {
    if elapsed.as_secs_f64() <= 0.0 {
        return 0.0;
    }
    (bytes as f64 * 8.0 / elapsed.as_secs_f64() / 1_000_000.0 * 10.0).round() / 10.0
}

/// What kind of failure, in a fixed sentence the interface translates —
/// never the raw library error, never a generic shrug either.
fn error_sentence(e: &reqwest::Error) -> &'static str {
    if e.is_timeout() {
        "Could not reach any connection test server: the connection timed out. Check the internet and try again."
    } else if e.is_connect() {
        "Could not reach any connection test server: the connection was refused or the name did not resolve. Check the internet and try again."
    } else if e.status().is_some() {
        "The connection test servers answered with an error. Try again in a few minutes."
    } else {
        "Could not reach any connection test server. Check the internet and try again."
    }
}

pub async fn test() -> Result<Value, String> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("A connection test is already running.".into());
    }
    let out = run().await;
    RUNNING.store(false, Ordering::SeqCst);
    out
}

async fn ping(client: &reqwest::Client, server: &Server) -> Result<u64, reqwest::Error> {
    // Five tiny requests, median wins (the first warms the connection).
    // One success is enough to keep going; only all failing moves on to
    // the next server.
    let mut pings: Vec<u128> = Vec::new();
    let mut last_err: Option<reqwest::Error> = None;
    for _ in 0..5 {
        let t = Instant::now();
        let mut req = client.get(server.ping_url).timeout(Duration::from_secs(4));
        if server.ranged {
            req = req.header(reqwest::header::RANGE, "bytes=0-0");
        }
        match req.send().await {
            Ok(res) if res.status().is_success() || res.status().as_u16() == 206 => {
                let _ = res.bytes().await;
                pings.push(t.elapsed().as_millis());
            }
            Ok(res) => {
                last_err = res.error_for_status().err();
            }
            Err(e) => last_err = Some(e),
        }
    }
    if pings.is_empty() {
        return Err(last_err.expect("a failed ping has an error"));
    }
    pings.sort_unstable();
    Ok(pings[pings.len() / 2] as u64)
}

async fn download(client: &reqwest::Client, server: &Server) -> Result<f64, reqwest::Error> {
    let t = Instant::now();
    let res = client
        .get(server.down_url)
        .timeout(Duration::from_secs(20))
        .send()
        .await?;
    let mut res = res.error_for_status()?;
    let mut down: u64 = 0;
    while down < DOWN_CAP && t.elapsed() < PHASE {
        match res.chunk().await {
            Ok(Some(chunk)) => down += chunk.len() as u64,
            _ => break,
        }
    }
    if down == 0 {
        // Answered but sent nothing: not a measurement, try the next one.
        return Ok(0.0);
    }
    Ok(mbps(down, t.elapsed()))
}

async fn upload(client: &reqwest::Client) -> f64 {
    // Cloudflare first; a plain echo endpoint as the fallback, with a
    // smaller body so the fallback stays light on a slow link.
    for (url, bytes) in [
        ("https://speed.cloudflare.com/__up", UP_BYTES),
        ("https://httpbin.org/post", UP_FALLBACK_BYTES),
    ] {
        let body = vec![0u8; bytes];
        let t = Instant::now();
        let up = client
            .post(url)
            .timeout(PHASE + Duration::from_secs(4))
            .body(body)
            .send()
            .await;
        if let Ok(res) = up {
            if res.status().is_success() {
                return mbps(bytes as u64, t.elapsed());
            }
        }
    }
    0.0
}

async fn run() -> Result<Value, String> {
    // Its own client: a short connect timeout, so a dead route fails in
    // seconds and the next server gets its turn instead of hanging.
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) PS5GameLauncher/1.0")
        .connect_timeout(Duration::from_secs(4))
        .build()
        .map_err(|_| "Could not reach any connection test server. Check the internet and try again.".to_string())?;

    let mut last_err: Option<reqwest::Error> = None;
    for server in SERVERS {
        let ping_ms = match ping(&client, server).await {
            Ok(ms) => ms,
            Err(e) => {
                last_err = Some(e);
                continue;
            }
        };
        // Ping answered on this server; if its download then fails or
        // sends nothing, the next server still gets its turn.
        let down_mbps = match download(&client, server).await {
            Ok(mbps) if mbps > 0.0 => mbps,
            Ok(_) => continue,
            Err(e) => {
                last_err = Some(e);
                continue;
            }
        };
        let up_mbps = upload(&client).await;
        let note = if up_mbps > 0.0 {
            ""
        } else {
            "Upload could not be measured; ping and download above are real."
        };
        return Ok(json!({
            "pingMs": ping_ms,
            "downMbps": down_mbps,
            "upMbps": up_mbps,
            "server": server.name,
            "note": note,
        }));
    }
    Err(match last_err {
        Some(e) => error_sentence(&e).to_string(),
        None => "Could not reach any connection test server. Check the internet and try again.".into(),
    })
}
