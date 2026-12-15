//! Official Steam trailers in their modern form.
//!
//! Steam's appdetails no longer returns direct mp4/webm files for most
//! games: `movies` now carries `dash_av1`, `dash_h264` and `hls_h264`
//! manifests (verified against live appdetails, 2026-12-15). The old code
//! only accepted mp4/webm, so every trailer was discarded and the page said
//! Steam had none. The HLS form is a master playlist pointing at separate
//! fMP4 video and audio playlists (init segment + 3-second chunks); the
//! renderer plays it through MediaSource, fetching manifests and chunks
//! through this module's protocol proxy because Steam's CDN sends no CORS
//! headers. Nothing is fetched until the user presses Watch Video or
//! Download Trailer, and only the 720p (or lower) H.264 track is used, so
//! decoding stays cheap on the target PC's RX 580 / weak Xeon.
//!
//! A downloaded trailer lives beside the game's artwork
//! (`artwork/<game>/trailer-video.m4s` + `trailer-audio.m4s` +
//! `trailer.json`, or one `trailer.mp4`/`trailer.webm` for the rare direct
//! file) and plays offline through the same MediaSource path.

use crate::util::{now_ms, send};
use crate::{library, metadata};
use serde_json::{json, Value};
use std::{path::PathBuf, time::Duration};
use tauri::AppHandle;
use tokio::io::AsyncWriteExt;

const MAX_MANIFEST: usize = 512 * 1024;
const MAX_SEGMENT: usize = 16 * 1024 * 1024;
const MAX_TRAILER: u64 = 512 * 1024 * 1024;

/// Only Steam's own trailer CDN may be proxied or downloaded: this endpoint
/// must never become a general-purpose fetcher for the page.
pub fn allowed_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else { return false };
    let Some((host, path)) = rest.split_once('/') else { return false };
    let host = host.to_ascii_lowercase();
    if host != "steamstatic.com" && !host.ends_with(".steamstatic.com") {
        return false;
    }
    let path = path.split(['?', '#']).next().unwrap_or("");
    (path.contains("store_trailers/") || path.contains("steam/apps/"))
        && [".m3u8", ".m4s", ".mp4", ".webm"].iter().any(|e| path.to_ascii_lowercase().ends_with(e))
}

fn mime_of(url: &str) -> &'static str {
    let path = url.split(['?', '#']).next().unwrap_or("").to_ascii_lowercase();
    if path.ends_with(".m3u8") {
        "application/vnd.apple.mpegurl"
    } else if path.ends_with(".webm") {
        "video/webm"
    } else {
        "video/mp4"
    }
}

async fn fetch_bytes(url: &str, max: usize) -> Result<Vec<u8>, String> {
    if !allowed_url(url) {
        return Err("That trailer address is not Steam's.".into());
    }
    let res = metadata::client()
        .get(url)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("Steam answered {}", res.status().as_u16()));
    }
    if res.content_length().is_some_and(|n| n > max as u64) {
        return Err("That trailer piece is too large.".into());
    }
    let bytes = res.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > max {
        return Err("That trailer piece is too large.".into());
    }
    Ok(bytes.to_vec())
}

/// One manifest/segment for the protocol proxy (protocol.rs `trailer/` root).
pub async fn proxy(url: &str) -> Result<(Vec<u8>, &'static str), String> {
    let max = if mime_of(url) == "application/vnd.apple.mpegurl" { MAX_MANIFEST } else { MAX_SEGMENT };
    Ok((fetch_bytes(url, max).await?, mime_of(url)))
}

/* ------------------------------------------------------------------ */
/* HLS parsing (Steam's shape: master -> video + audio playlists)      */
/* ------------------------------------------------------------------ */

#[derive(Debug, Clone)]
pub struct Variant {
    pub bandwidth: u64,
    pub height: u32,
    pub codecs: String,
    pub uri: String,
}

#[derive(Debug, Clone)]
pub struct Master {
    pub variants: Vec<Variant>,
    pub audio_uri: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Playlist {
    pub init_uri: Option<String>,
    pub segments: Vec<String>,
    pub duration: f64,
}

/// Resolve a playlist-relative reference against its playlist URL.
pub fn resolve(base: &str, reference: &str) -> String {
    let reference = reference.trim();
    if reference.starts_with("https://") {
        return reference.to_string();
    }
    let base = base.split(['?', '#']).next().unwrap_or(base);
    let Some(slash) = base.rfind('/') else { return reference.to_string() };
    let mut dir = &base[..=slash];
    let mut reference = reference;
    while let Some(rest) = reference.strip_prefix("../") {
        reference = rest;
        if let Some(s) = dir[..dir.len().saturating_sub(1)].rfind('/') {
            dir = &dir[..=s];
        }
    }
    format!("{dir}{}", reference.trim_start_matches("./"))
}

fn attr(line: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=");
    let at = line.find(&needle)? + needle.len();
    let rest = &line[at..];
    if let Some(quoted) = rest.strip_prefix('"') {
        quoted.split('"').next().map(str::to_string)
    } else {
        rest.split(',').next().map(|v| v.trim().to_string())
    }
}

pub fn parse_master(text: &str, base: &str) -> Master {
    let mut variants = Vec::new();
    let mut audio_uri = None;
    let mut pending: Option<Variant> = None;
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if line.starts_with("#EXT-X-MEDIA:") && line.contains("TYPE=AUDIO") {
            if let Some(uri) = attr(line, "URI") {
                audio_uri = Some(resolve(base, &uri));
            }
        } else if line.starts_with("#EXT-X-STREAM-INF:") {
            let resolution = attr(line, "RESOLUTION").unwrap_or_default();
            let height = resolution.split('x').nth(1).and_then(|h| h.parse::<u32>().ok()).unwrap_or(0);
            pending = Some(Variant {
                bandwidth: attr(line, "BANDWIDTH").and_then(|b| b.parse::<u64>().ok()).unwrap_or(0),
                height,
                codecs: attr(line, "CODECS").unwrap_or_default(),
                uri: String::new(),
            });
        } else if !line.starts_with('#') {
            if let Some(mut v) = pending.take() {
                v.uri = resolve(base, line);
                variants.push(v);
            }
        }
    }
    Master { variants, audio_uri }
}

/// The track to play/save: the tallest at or under 720p (plenty on the TV,
/// cheap to decode), else the smallest there is.
pub fn pick_variant(master: &Master) -> Option<Variant> {
    let mut under: Vec<&Variant> = master.variants.iter().filter(|v| v.height > 0 && v.height <= 720).collect();
    under.sort_by_key(|v| v.height);
    if let Some(v) = under.last() {
        return Some((*v).clone());
    }
    master.variants.iter().min_by_key(|v| if v.height == 0 { u32::MAX } else { v.height }).cloned()
}

pub fn parse_playlist(text: &str, base: &str) -> Playlist {
    let mut init_uri = None;
    let mut segments = Vec::new();
    let mut duration = 0.0;
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if line.starts_with("#EXT-X-MAP:") {
            if let Some(uri) = attr(line, "URI") {
                init_uri = Some(resolve(base, &uri));
            }
        } else if let Some(rest) = line.strip_prefix("#EXTINF:") {
            duration += rest.split(',').next().and_then(|d| d.trim().parse::<f64>().ok()).unwrap_or(0.0);
        } else if !line.starts_with('#') {
            segments.push(resolve(base, line));
        }
    }
    Playlist { init_uri, segments, duration }
}

/* ------------------------------------------------------------------ */
/* Saved trailers                                                      */
/* ------------------------------------------------------------------ */

fn dir_of(app: &AppHandle, game_id: &str) -> PathBuf {
    library::art_path(app, game_id)
}

fn read_meta(app: &AppHandle, game_id: &str) -> Option<Value> {
    let dir = dir_of(app, game_id);
    let text = std::fs::read_to_string(dir.join("trailer.json")).ok()?;
    let meta: Value = serde_json::from_str(&text).ok()?;
    // The metadata only counts while its files are really there.
    let files: Vec<&str> = ["videoFile", "audioFile", "file"]
        .iter()
        .filter_map(|k| meta[*k].as_str())
        .collect();
    if files.is_empty() || !files.iter().all(|f| dir.join(f).is_file()) {
        return None;
    }
    let size: u64 = files.iter().filter_map(|f| std::fs::metadata(dir.join(f)).ok()).map(|m| m.len()).sum();
    let mut out = meta;
    out["saved"] = json!(true);
    out["size"] = json!(size);
    Some(out)
}

/// The saved trailer's metadata, or null. Local disk only, no network.
pub fn state(app: &AppHandle, game_id: &str) -> Value {
    if library::find(app, game_id).is_none() {
        return Value::Null;
    }
    read_meta(app, game_id).unwrap_or(Value::Null)
}

pub async fn remove(app: &AppHandle, game_id: &str) -> Value {
    if library::find(app, game_id).is_none() {
        return Value::Null;
    }
    let dir = dir_of(app, game_id);
    for name in ["trailer.json", "trailer-video.m4s", "trailer-audio.m4s", "trailer.mp4", "trailer.webm",
                 "trailer-video.m4s.part", "trailer-audio.m4s.part", "trailer.mp4.part", "trailer.webm.part"] {
        let _ = tokio::fs::remove_file(dir.join(name)).await;
    }
    json!({ "saved": false })
}

fn progress(app: &AppHandle, game_id: &str, done: u64, total: u64) {
    send(app, "trailer:progress", json!({
        "gameId": game_id,
        "done": done,
        "total": total,
        "percent": if total > 0 { (done as f64 / total as f64 * 100.0).min(100.0) } else { 0.0 },
    }));
}

/// Download one track (init + chunks, in order) into `path`.part, reporting
/// progress against the whole trailer's estimate.
async fn download_track(
    app: &AppHandle,
    game_id: &str,
    playlist: &Playlist,
    path: &PathBuf,
    done: &mut u64,
    total: u64,
) -> Result<(), String> {
    let part = PathBuf::from(format!("{}.part", path.display()));
    let mut file = tokio::fs::File::create(&part).await.map_err(|e| e.to_string())?;
    let mut urls: Vec<&str> = Vec::new();
    if let Some(init) = &playlist.init_uri {
        urls.push(init);
    }
    urls.extend(playlist.segments.iter().map(String::as_str));
    for url in urls {
        let bytes = fetch_bytes(url, MAX_SEGMENT).await?;
        *done += bytes.len() as u64;
        if *done > MAX_TRAILER {
            let _ = tokio::fs::remove_file(&part).await;
            return Err("That trailer is too large to save.".into());
        }
        file.write_all(&bytes).await.map_err(|e| e.to_string())?;
        progress(app, game_id, *done, total);
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    tokio::fs::rename(&part, path).await.map_err(|e| e.to_string())
}

/// Save the chosen trailer beside the game's artwork. `movie` is one entry
/// of steamstore's movies list (hls / mp4 / webm + name + appid).
pub async fn download(app: &AppHandle, game_id: &str, movie: &Value) -> Result<Value, String> {
    if library::find(app, game_id).is_none() {
        return Err("This game is no longer in your library.".into());
    }
    let dir = dir_of(app, game_id);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    let name = movie["name"].as_str().unwrap_or("Trailer").to_string();
    let appid = movie["appid"].as_str().unwrap_or("").to_string();
    let mut meta = json!({
        "name": name,
        "appid": appid,
        "savedAt": now_ms(),
    });

    if let Some(hls) = movie["hls"].as_str().filter(|u| allowed_url(u)) {
        let master_text = String::from_utf8_lossy(&fetch_bytes(hls, MAX_MANIFEST).await?).into_owned();
        let master = parse_master(&master_text, hls);
        let variant = pick_variant(&master).ok_or("Steam's trailer has no playable track.")?;
        let video_text = String::from_utf8_lossy(&fetch_bytes(&variant.uri, MAX_MANIFEST).await?).into_owned();
        let video = parse_playlist(&video_text, &variant.uri);
        let audio = match &master.audio_uri {
            Some(uri) => {
                let text = String::from_utf8_lossy(&fetch_bytes(uri, MAX_MANIFEST).await?).into_owned();
                Some(parse_playlist(&text, uri))
            }
            None => None,
        };
        if video.segments.is_empty() {
            return Err("Steam's trailer has no playable track.".into());
        }
        // Estimate from the declared bandwidth so the dialog can show a size
        // before and during the download; the real size replaces it after.
        let estimate = ((variant.bandwidth as f64 * video.duration) / 8.0) as u64
            + if audio.is_some() { (16_000.0 * video.duration) as u64 } else { 0 };
        progress(app, game_id, 0, estimate);
        let mut done = 0u64;
        download_track(app, game_id, &video, &dir.join("trailer-video.m4s"), &mut done, estimate).await?;
        let codecs: Vec<&str> = variant.codecs.split(',').map(str::trim).collect();
        meta["kind"] = json!("hls");
        meta["videoFile"] = json!("trailer-video.m4s");
        meta["videoCodec"] = json!(codecs.first().copied().unwrap_or("avc1.640029"));
        meta["duration"] = json!(video.duration);
        meta["height"] = json!(variant.height);
        if let Some(audio) = &audio {
            download_track(app, game_id, audio, &dir.join("trailer-audio.m4s"), &mut done, estimate).await?;
            meta["audioFile"] = json!("trailer-audio.m4s");
            meta["audioCodec"] = json!(codecs.get(1).copied().unwrap_or("mp4a.40.2"));
        }
        let _ = tokio::fs::remove_file(dir.join("trailer.mp4")).await;
        let _ = tokio::fs::remove_file(dir.join("trailer.webm")).await;
    } else if let Some(url) = movie["mp4"].as_str().or_else(|| movie["webm"].as_str()).filter(|u| allowed_url(u)) {
        let ext = if url.split(['?', '#']).next().unwrap_or("").to_ascii_lowercase().ends_with(".webm") { "webm" } else { "mp4" };
        let path = dir.join(format!("trailer.{ext}"));
        let part = PathBuf::from(format!("{}.part", path.display()));
        let mut res = metadata::client().get(url).timeout(Duration::from_secs(120)).send().await.map_err(|e| e.to_string())?;
        if !res.status().is_success() {
            return Err(format!("Steam answered {}", res.status().as_u16()));
        }
        let total = res.content_length().unwrap_or(0);
        let mut file = tokio::fs::File::create(&part).await.map_err(|e| e.to_string())?;
        let mut done = 0u64;
        while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
            done += chunk.len() as u64;
            if done > MAX_TRAILER {
                let _ = tokio::fs::remove_file(&part).await;
                return Err("That trailer is too large to save.".into());
            }
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;
            progress(app, game_id, done, total);
        }
        file.flush().await.map_err(|e| e.to_string())?;
        drop(file);
        tokio::fs::rename(&part, &path).await.map_err(|e| e.to_string())?;
        meta["kind"] = json!("file");
        meta["file"] = json!(format!("trailer.{ext}"));
        let _ = tokio::fs::remove_file(dir.join("trailer-video.m4s")).await;
        let _ = tokio::fs::remove_file(dir.join("trailer-audio.m4s")).await;
    } else {
        return Err("Steam has no trailer for this game.".into());
    }

    tokio::fs::write(dir.join("trailer.json"), meta.to_string()).await.map_err(|e| e.to_string())?;
    Ok(read_meta(app, game_id).unwrap_or(meta))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MASTER: &str = "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio\",NAME=\"Default\",URI=\"hls_264_4_audio.m3u8\"\n#EXT-X-STREAM-INF:BANDWIDTH=5800000,CODECS=\"avc1.640029,mp4a.40.2\",RESOLUTION=1920x1080,AUDIO=\"audio\"\nhls_264_0_video.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2600000,CODECS=\"avc1.640029,mp4a.40.2\",RESOLUTION=1280x720,AUDIO=\"audio\"\nhls_264_1_video.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1400000,CODECS=\"avc1.640029,mp4a.40.2\",RESOLUTION=854x480,AUDIO=\"audio\"\nhls_264_2_video.m3u8\n";

    #[test]
    fn master_picks_720p_and_audio() {
        let base = "https://video.akamai.steamstatic.com/store_trailers/1/2/hash/3/hls_264_master.m3u8?t=9";
        let master = parse_master(MASTER, base);
        assert_eq!(master.variants.len(), 3);
        let picked = pick_variant(&master).unwrap();
        assert_eq!(picked.height, 720);
        assert!(picked.uri.ends_with("/hls_264_1_video.m3u8"));
        assert!(master.audio_uri.unwrap().ends_with("/hls_264_4_audio.m3u8"));
    }

    #[test]
    fn playlist_reads_init_segments_and_duration() {
        let base = "https://video.akamai.steamstatic.com/store_trailers/1/2/hash/3/hls_264_1_video.m3u8";
        let text = "#EXTM3U\n#EXT-X-MAP:URI=\"dash_h264/init-stream1.m4s\"\n#EXTINF:3\ndash_h264/chunk-stream1-00001.m4s\n#EXTINF:2.5\ndash_h264/chunk-stream1-00002.m4s\n#EXT-X-ENDLIST\n";
        let list = parse_playlist(text, base);
        assert!(list.init_uri.unwrap().ends_with("/dash_h264/init-stream1.m4s"));
        assert_eq!(list.segments.len(), 2);
        assert_eq!(list.duration, 5.5);
    }

    #[test]
    fn only_steam_trailer_urls_are_allowed() {
        assert!(allowed_url("https://video.akamai.steamstatic.com/store_trailers/1/2/h/3/hls_264_master.m3u8?t=1"));
        assert!(allowed_url("https://cdn.akamai.steamstatic.com/steam/apps/1/movie.mp4"));
        assert!(!allowed_url("https://evil.example/store_trailers/1/x.m3u8"));
        assert!(!allowed_url("http://video.akamai.steamstatic.com/store_trailers/1/x.m3u8"));
        assert!(!allowed_url("https://video.akamai.steamstatic.com/other/x.m3u8"));
        assert!(!allowed_url("javascript:alert(1)"));
    }
}
