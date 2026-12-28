//! Connection test (Settings › System › Connection): ping, download and
//! upload against Cloudflare's speed-test endpoints. It runs only when the
//! user asks for it — nothing polls, and with a game open the Settings
//! screen is not reachable, so it costs nothing while playing. Data use is
//! capped (about 25 MB down, 8 MB up at most) for metered/rural links.

use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

static RUNNING: AtomicBool = AtomicBool::new(false);

const DOWN_CAP: u64 = 25_000_000;
const UP_BYTES: usize = 8_000_000;
const PHASE: Duration = Duration::from_secs(8);

fn mbps(bytes: u64, elapsed: Duration) -> f64 {
    if elapsed.as_secs_f64() <= 0.0 {
        return 0.0;
    }
    (bytes as f64 * 8.0 / elapsed.as_secs_f64() / 1_000_000.0 * 10.0).round() / 10.0
}

pub async fn test() -> Result<Value, String> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("A connection test is already running.".into());
    }
    let out = run().await;
    RUNNING.store(false, Ordering::SeqCst);
    out
}

async fn run() -> Result<Value, String> {
    let client = crate::metadata::client();
    // Ping: five tiny requests, median wins (the first warms the connection).
    let mut pings: Vec<u128> = Vec::new();
    for _ in 0..5 {
        let t = Instant::now();
        let res = client
            .get("https://speed.cloudflare.com/__down?bytes=0")
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .map_err(|_| "Could not reach the connection test server.".to_string())?;
        let _ = res.bytes().await;
        pings.push(t.elapsed().as_millis());
    }
    pings.sort_unstable();
    let ping_ms = pings[pings.len() / 2] as u64;

    // Download: stream and discard, capped by bytes and by time.
    let t = Instant::now();
    let mut res = client
        .get(format!("https://speed.cloudflare.com/__down?bytes={DOWN_CAP}"))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|_| "Could not reach the connection test server.".to_string())?;
    if !res.status().is_success() {
        return Err("Could not reach the connection test server.".into());
    }
    let mut down: u64 = 0;
    while down < DOWN_CAP && t.elapsed() < PHASE {
        match res.chunk().await {
            Ok(Some(chunk)) => down += chunk.len() as u64,
            _ => break,
        }
    }
    let down_mbps = mbps(down, t.elapsed());

    // Upload: one capped body; if the link is slow the phase timeout cuts it
    // and the error still leaves ping/download to show.
    let body = vec![0u8; UP_BYTES];
    let t = Instant::now();
    let up = client
        .post("https://speed.cloudflare.com/__up")
        .timeout(PHASE + Duration::from_secs(4))
        .body(body)
        .send()
        .await;
    let up_mbps = match up {
        Ok(res) if res.status().is_success() => mbps(UP_BYTES as u64, t.elapsed()),
        _ => 0.0,
    };

    Ok(json!({ "pingMs": ping_ms, "downMbps": down_mbps, "upMbps": up_mbps }))
}
