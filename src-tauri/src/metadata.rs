//! Game artwork and details (port of main/metadata.js): Steam store search
//! and items, SteamGridDB (the user's key or the built-in access), image downloads.

use crate::util::encode_uri_component;
use regex::Regex;
use serde_json::{json, Value};
use std::{collections::HashMap, path::Path, sync::LazyLock, time::Duration};

const STORE_ASSETS: &str = "https://shared.steamstatic.com/store_item_assets/";
const STEAM_CDN: &str = "https://cdn.cloudflare.steamstatic.com/steam/apps/";
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) PS5GameLauncher/1.0";

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| reqwest::Client::builder().user_agent(UA).build().expect("http client"));

/// The shared HTTP client (keeps connections alive between requests).
pub fn client() -> &'static reqwest::Client {
    &CLIENT
}

/// Date.parse for the dates Nintendo's search gives (ISO 8601, e.g. 2017-04-28T00:00:00Z).
pub fn parse_date_ms(s: &str) -> Option<i64> {
    let d = s.trim();
    let num = |a: usize, b: usize| d.get(a..b).and_then(|x| x.parse::<i64>().ok());
    let (y, m, day) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    let (hh, mm, ss) = if d.len() >= 19 { (num(11, 13).unwrap_or(0), num(14, 16).unwrap_or(0), num(17, 19).unwrap_or(0)) } else { (0, 0, 0) };
    // days from civil (Howard Hinnant)
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(((days * 86400) + hh * 3600 + mm * 60 + ss) * 1000)
}

pub async fn sleep(ms: u64) {
    tokio::time::sleep(Duration::from_millis(ms)).await;
}

async fn get_json(url: &str) -> Result<Value, String> {
    let res = CLIENT.get(url).timeout(Duration::from_secs(20)).send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {} for {url}", res.status().as_u16()));
    }
    res.json::<Value>().await.map_err(|e| e.to_string())
}

/* ------------------------------------------------------------------ */
/* Name matching                                                       */
/* ------------------------------------------------------------------ */

fn normalize(s: &str) -> String {
    let lower = s.to_lowercase().replace(['™', '®', '©'], "").replace('&', " and ");
    let cleaned: String = lower.chars().map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() { c } else { ' ' }).collect();
    cleaned
        .split(' ')
        .filter(|w| !w.is_empty())
        .map(|w| match w {
            "i" => "1",
            "ii" => "2",
            "iii" => "3",
            "iv" => "4",
            "v" => "5",
            "vi" => "6",
            "vii" => "7",
            "viii" => "8",
            "ix" => "9",
            "x" => "10",
            other => other,
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn dice(a: &str, b: &str) -> f64 {
    let x = a.replace(' ', "");
    let y = b.replace(' ', "");
    if x == y {
        return 1.0;
    }
    if x.len() < 2 || y.len() < 2 {
        return 0.0;
    }
    let mut grams: HashMap<&str, i32> = HashMap::new();
    for i in 0..x.len() - 1 {
        *grams.entry(&x[i..i + 2]).or_default() += 1;
    }
    let mut hit = 0;
    for i in 0..y.len() - 1 {
        if let Some(n) = grams.get_mut(&y[i..i + 2]) {
            if *n > 0 {
                *n -= 1;
                hit += 1;
            }
        }
    }
    2.0 * hit as f64 / (x.len() + y.len() - 2) as f64
}

static EXTRA_WORDS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b(soundtrack|ost|dlc|demo|season pass|pack|bundle|artbook|expansion|playtest|dedicated server|sdk|editor|beta)\b").unwrap());

pub fn score_match(query: &str, candidate: &str, rank: usize) -> f64 {
    let q = normalize(query);
    let c = normalize(candidate);
    let mut score = dice(&q, &c);
    if q == c {
        score = 1.2;
    } else if format!(" {c} ").contains(&format!(" {q} ")) {
        score = score.max(0.8);
    } else if format!(" {q} ").contains(&format!(" {c} ")) {
        score = score.max(0.72);
    }
    if EXTRA_WORDS.is_match(candidate) && !EXTRA_WORDS.is_match(query) {
        score -= 0.4;
    }
    if rank == 0 {
        score += 0.05;
    }
    score
}

pub fn search_term(name: &str) -> String {
    static NOISE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\b(launcher|game of the year edition|goty|definitive edition|remastered|x64|dx12|dx11|vulkan)\b").unwrap());
    let s = name.replace(['™', '®', '©'], "");
    let s = NOISE.replace_all(&s, " ");
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Steam store search: [{ appid, name, image }].
pub async fn search_steam(term: &str) -> Result<Vec<Value>, String> {
    let url = format!("https://store.steampowered.com/api/storesearch/?term={}&l=english&cc=US", encode_uri_component(term));
    let j = get_json(&url).await?;
    Ok(j["items"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter(|i| i["type"] == "app")
                .map(|i| json!({ "appid": i["id"].as_i64().map(|n| n.to_string()).unwrap_or_default(), "name": i["name"], "image": i.get("tiny_image").cloned().unwrap_or(Value::Null) }))
                .collect()
        })
        .unwrap_or_default())
}

pub struct Match {
    pub appid: String,
    pub name: String,
}

pub async fn resolve_steam_app_id(name: &str) -> Result<Option<Match>, String> {
    let first = search_term(name);
    static SPLIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s[-–:]\s|:\s").unwrap());
    let short = SPLIT.split(&first).next().unwrap_or("").to_string();
    let mut tries = vec![first.clone()];
    if !short.is_empty() && short != first {
        tries.push(short);
    }
    let mut best: Option<(Match, f64)> = None;
    for term in tries {
        if term.is_empty() {
            continue;
        }
        for (rank, r) in search_steam(&term).await?.iter().enumerate() {
            let cand = r["name"].as_str().unwrap_or("");
            let s = score_match(name, cand, rank);
            if best.as_ref().is_none_or(|(_, b)| s > *b) {
                best = Some((Match { appid: r["appid"].as_str().unwrap_or("").to_string(), name: cand.to_string() }, s));
            }
        }
        if best.as_ref().is_some_and(|(_, s)| *s >= 0.9) {
            break;
        }
        sleep(120).await;
    }
    Ok(best.filter(|(_, s)| *s >= 0.62).map(|(m, _)| m))
}

/* ------------------------------------------------------------------ */
/* Steam store data                                                    */
/* ------------------------------------------------------------------ */

pub async fn fetch_store_items(appids: &[String]) -> HashMap<String, Value> {
    let mut out = HashMap::new();
    let mut ids: Vec<&String> = Vec::new();
    for a in appids {
        if !a.is_empty() && !ids.contains(&a) {
            ids.push(a);
        }
    }
    for chunk in ids.chunks(25) {
        let input = json!({
            "ids": chunk.iter().map(|a| json!({ "appid": a.parse::<i64>().unwrap_or(0) })).collect::<Vec<_>>(),
            "context": { "language": "english", "country_code": "US" },
            "data_request": { "include_assets": true, "include_basic_info": true, "include_release": true, "include_screenshots": true },
        });
        let url = format!("https://api.steampowered.com/IStoreBrowseService/GetItems/v1?input_json={}", encode_uri_component(&input.to_string()));
        match get_json(&url).await {
            Ok(j) => {
                for item in j["response"]["store_items"].as_array().into_iter().flatten() {
                    if let Some(id) = item["appid"].as_i64() {
                        out.insert(id.to_string(), item.clone());
                    }
                }
            }
            Err(e) => eprintln!("[metadata] GetItems failed {e}"),
        }
    }
    out
}

#[derive(Default)]
pub struct Candidates {
    pub hero: Vec<String>,
    pub logo: Vec<String>,
    pub capsule: Vec<String>,
    pub banner: Vec<String>,
    pub backdrop: Vec<String>,
    pub grid: Vec<String>,
}

impl Candidates {
    pub fn get(&self, k: &str) -> &[String] {
        match k {
            "hero" => &self.hero,
            "logo" => &self.logo,
            "capsule" => &self.capsule,
            "banner" => &self.banner,
            "grid" => &self.grid,
            _ => &[],
        }
    }
}

pub fn steam_candidates(appid: &str, item: Option<&Value>) -> Candidates {
    let a = item.map(|i| &i["assets"]).cloned().unwrap_or(Value::Null);
    let fmt = a["asset_url_format"].as_str().map(str::to_string).unwrap_or_else(|| format!("steam/apps/{appid}/${{FILENAME}}"));
    let u = |k: &str| a[k].as_str().filter(|f| !f.is_empty()).map(|f| format!("{STORE_ASSETS}{}", fmt.replace("${FILENAME}", f)));
    let plain = |f: &str| format!("{STORE_ASSETS}steam/apps/{appid}/{f}");
    // First occurrence wins; identical URLs later in a list only waste a
    // download attempt.
    let list = |v: Vec<Option<String>>| {
        let mut out: Vec<String> = Vec::new();
        for url in v.into_iter().flatten() {
            if !out.contains(&url) {
                out.push(url);
            }
        }
        out
    };
    // The store page's own background key art and a screenshot: both are
    // real 16:9 pictures, unlike some games' library hero (EA SPORTS FC
    // 26's is a near-blank black pattern, which download() now skips).
    let page_bg = u("raw_page_background").or_else(|| u("page_background"));
    let shot = item
        .and_then(|i| i["screenshots"]["all_ages_screenshots"].as_array())
        .and_then(|l| l.first())
        .and_then(|s| s["filename"].as_str())
        .map(|f| format!("{STORE_ASSETS}{f}"));
    Candidates {
        // The 2x hero (3840 × 1240) first: the 1x banner (1920 × 620) is
        // stretched soft when it covers a 16:9 screen. The plain CDN path
        // covers games whose store assets carry no library_hero_2x entry.
        // After the library heroes come the page background, the hero
        // capsule and a screenshot, so a missing or near-blank hero still
        // lands on a good-looking official picture.
        hero: list(vec![
            u("library_hero_2x"),
            Some(plain("library_hero_2x.jpg")),
            u("library_hero"),
            Some(plain("library_hero.jpg")),
            Some(format!("{STEAM_CDN}{appid}/library_hero.jpg")),
            page_bg.clone(),
            u("hero_capsule_2x"),
            u("hero_capsule"),
            shot.clone(),
        ]),
        logo: list(vec![u("logo_2x"), u("logo"), Some(plain("logo_2x.png")), Some(plain("logo.png")), Some(format!("{STEAM_CDN}{appid}/logo.png"))]),
        capsule: list(vec![
            u("library_capsule_2x"),
            u("library_capsule"),
            Some(plain("library_600x900_2x.jpg")),
            Some(plain("library_600x900.jpg")),
            Some(format!("{STEAM_CDN}{appid}/library_600x900_2x.jpg")),
            Some(format!("{STEAM_CDN}{appid}/library_600x900.jpg")),
        ]),
        banner: list(vec![
            u("header_2x"),
            u("header"),
            Some(plain("header.jpg")),
            Some(format!("{STEAM_CDN}{appid}/header.jpg")),
            u("main_capsule_2x"),
            u("main_capsule"),
            u("hero_capsule_2x"),
        ]),
        backdrop: list(vec![page_bg, u("hero_capsule_2x"), u("hero_capsule"), shot]),
        grid: Vec::new(),
    }
}

pub fn steam_meta(item: &Value) -> Value {
    let b = &item["basic_info"];
    let names = |k: &str| {
        b[k].as_array()
            .map(|a| a.iter().filter_map(|x| x["name"].as_str()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", "))
            .unwrap_or_default()
    };
    json!({
        "title": item.get("name").filter(|v| v.is_string()).cloned().unwrap_or(Value::Null),
        "description": b["short_description"].as_str().unwrap_or(""),
        "developer": names("developers"),
        "publisher": names("publishers"),
        "franchise": names("franchises"),
        "released": item["release"]["steam_release_date"].as_i64().filter(|d| *d != 0).map(|d| json!(d * 1000)).unwrap_or(Value::Null),
    })
}

pub fn steam_screenshots(item: &Value) -> Value {
    static JPG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\.jpg(\?|$)").unwrap());
    let list = item["screenshots"]["all_ages_screenshots"].as_array().cloned().unwrap_or_default();
    Value::Array(
        list.iter()
            .take(8)
            .filter_map(|s| s["filename"].as_str())
            .map(|f| json!({ "full": format!("{STORE_ASSETS}{f}"), "thumb": format!("{STORE_ASSETS}{}", JPG.replace(f, ".600x338.jpg$1")) }))
            .collect(),
    )
}

/* ------------------------------------------------------------------ */
/* SteamGridDB (the user's key or the launcher's built-in access)     */
/* ------------------------------------------------------------------ */

/// Background lookups wait out a busy SteamGridDB (or the Worker's limit) a few times.
async fn sgdb_get(access: &crate::sgdb::Access, p: &str) -> Result<Value, String> {
    crate::sgdb::get(access, p, 3).await
}

/// Order one kind of SteamGridDB art best-first for automatic use: never
/// nsfw/humor pieces, then the community's score, then a style that suits
/// a PS5-style screen (official/white logos, clean covers over blurred or
/// white-logo ones), then resolution. The API's own order is roughly
/// newest-first, which put arbitrary unvoted art on the home screen.
fn sgdb_urls(data: &Value, kind: &str) -> Vec<String> {
    let style_rank = |style: &str| match (kind, style) {
        ("logo", "official") => 0,
        ("logo", "white") => 1,
        ("logo", "custom") => 2,
        ("logo", _) => 3,
        (_, "alternate") | (_, "no_logo") => 0,
        (_, "white_logo") => 1,
        (_, "material") => 2,
        (_, "blurred") => 3,
        _ => 1,
    };
    let mut assets: Vec<&Value> = data
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| a["nsfw"] != true && a["humor"] != true && a["url"].is_string())
        .collect();
    assets.sort_by_key(|a| {
        (
            std::cmp::Reverse(a["score"].as_i64().unwrap_or(0)),
            style_rank(a["style"].as_str().unwrap_or("")),
            std::cmp::Reverse(a["width"].as_i64().unwrap_or(0)),
        )
    });
    assets.iter().filter_map(|a| a["url"].as_str().map(str::to_string)).collect()
}

pub async fn sgdb_candidates(access: &crate::sgdb::Access, steam_app_id: Option<&str>, name: &str) -> Option<Candidates> {
    let mut game_id = None;
    if let Some(appid) = steam_app_id {
        game_id = sgdb_get(access, &format!("/games/steam/{appid}")).await.ok().and_then(|d| d["id"].as_i64());
    }
    if game_id.is_none() {
        // By name only when a result really matches: taking the first
        // autocomplete hit blindly gave some games another game's art.
        // No confident match means Steam/Epic art stands on its own.
        let results = sgdb_get(access, &format!("/search/autocomplete/{}", encode_uri_component(&search_term(name)))).await.ok();
        game_id = results
            .as_ref()
            .and_then(|d| d.as_array())
            .into_iter()
            .flatten()
            .enumerate()
            .filter_map(|(rank, g)| g["id"].as_i64().map(|id| (id, score_match(name, g["name"].as_str().unwrap_or(""), rank))))
            .filter(|(_, s)| *s >= 0.62)
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(id, _)| id);
    }
    let id = game_id?;
    let grab = |p: String, kind: &'static str| async move {
        sgdb_get(access, &p).await.ok().map(|d| sgdb_urls(&d, kind)).unwrap_or_default()
    };
    // nsfw/humor/epilepsy off at the source too (living-room TV), and hero
    // sizes limited to the wide banners the home screen can actually use.
    let clean = "types=static&nsfw=false&humor=false&epilepsy=false";
    let (grid, capsule, hero, logo) = tokio::join!(
        grab(format!("/grids/game/{id}?dimensions=1024x1024,512x512&{clean}"), "grid"),
        grab(format!("/grids/game/{id}?dimensions=600x900&{clean}"), "capsule"),
        grab(format!("/heroes/game/{id}?dimensions=3840x1240,1920x620,1600x650&{clean}"), "hero"),
        grab(format!("/logos/game/{id}?{clean}"), "logo"),
    );
    Some(Candidates { hero, logo, capsule, grid, ..Default::default() })
}

/* ------------------------------------------------------------------ */
/* Downloads                                                           */
/* ------------------------------------------------------------------ */

/// A JPEG's pixel size from its SOF marker, without decoding it.
fn jpeg_size(buf: &[u8]) -> Option<(u32, u32)> {
    if buf.len() < 4 || buf[0] != 0xFF || buf[1] != 0xD8 {
        return None;
    }
    let mut i = 2;
    while i + 9 < buf.len() {
        if buf[i] != 0xFF {
            return None;
        }
        let marker = buf[i + 1];
        // SOF0/SOF1/SOF2 carry height then width after the segment length
        // and sample precision.
        if matches!(marker, 0xC0 | 0xC1 | 0xC2) {
            let h = u16::from_be_bytes([buf[i + 5], buf[i + 6]]) as u32;
            let w = u16::from_be_bytes([buf[i + 7], buf[i + 8]]) as u32;
            return (w > 0 && h > 0).then_some((w, h));
        }
        if marker == 0xD9 || marker == 0xDA {
            return None;
        }
        let len = u16::from_be_bytes([buf[i + 2], buf[i + 3]]) as usize;
        if len < 2 {
            return None;
        }
        i += 2 + len;
    }
    None
}

/// A near-blank background: a big JPEG squeezed to almost nothing per
/// pixel is a flat pattern, not a picture. EA SPORTS FC 26's official
/// library hero is exactly that (3840×1240, 230 KB, 0.048 bytes/pixel: a
/// black pattern), while real heroes measured 0.09–0.42 bytes/pixel
/// (Stardew Valley and Black Myth: Wukong lowest). Only backgrounds are
/// judged this way, and only to move on to the next candidate.
fn near_blank_hero(buf: &[u8]) -> bool {
    jpeg_size(buf).is_some_and(|(w, h)| w >= 1280 && (buf.len() as f64) < 0.07 * f64::from(w) * f64::from(h))
}

/// Try the URLs in order; save the first real image as <dest_no_ext>.<ext>
/// and return its file name. A near-blank hero is held back as a last
/// resort instead of winning over later, better candidates; artwork the
/// user picked by hand (custom-*) is never second-guessed.
pub async fn download(urls: &[String], dest_no_ext: &Path) -> Option<String> {
    let judge_hero = dest_no_ext.file_stem().is_some_and(|s| s == "hero");
    let mut fallback: Option<(Vec<u8>, &'static str)> = None;
    for url in urls {
        let Ok(res) = CLIENT.get(url).timeout(Duration::from_secs(30)).send().await else { continue };
        if !res.status().is_success() {
            continue;
        }
        let ct = res.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        if !ct.starts_with("image/") {
            continue;
        }
        let Ok(buf) = res.bytes().await else { continue };
        if buf.len() < 800 {
            continue;
        }
        let ext = if ct.contains("png") {
            "png"
        } else if ct.contains("webp") {
            "webp"
        } else if ct.contains("gif") {
            "gif"
        } else {
            "jpg"
        };
        if judge_hero && ext == "jpg" && near_blank_hero(&buf) {
            if fallback.is_none() {
                fallback = Some((buf.to_vec(), ext));
            }
            continue;
        }
        let file = dest_no_ext.with_extension(ext);
        if tokio::fs::write(&file, &buf).await.is_ok() {
            return file.file_name().map(|n| n.to_string_lossy().into_owned());
        }
    }
    if let Some((buf, ext)) = fallback {
        let file = dest_no_ext.with_extension(ext);
        if tokio::fs::write(&file, &buf).await.is_ok() {
            return file.file_name().map(|n| n.to_string_lossy().into_owned());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn near_blank_hero_detection() {
        // A minimal JPEG header: SOI, then SOF0 saying 3840×1240.
        let mut buf = vec![0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x04, 0xD8, 0x0F, 0x00];
        buf.resize(230_506, 0); // EA SPORTS FC 26's hero, byte for byte in size
        assert_eq!(jpeg_size(&buf), Some((3840, 1240)));
        assert!(near_blank_hero(&buf));
        buf.resize(900_000, 0); // a real hero's weight at the same size
        assert!(!near_blank_hero(&buf));
        assert!(!near_blank_hero(b"not a jpeg at all, just some bytes"));
    }

    #[test]
    fn sgdb_art_is_ranked_and_cleaned() {
        let data = json!([
            { "url": "https://cdn2.steamgriddb.com/hero/new.jpg", "score": 0, "style": "alternate", "width": 3840, "nsfw": false, "humor": false },
            { "url": "https://cdn2.steamgriddb.com/hero/loved.jpg", "score": 42, "style": "alternate", "width": 1920, "nsfw": false, "humor": false },
            { "url": "https://cdn2.steamgriddb.com/hero/nsfw.jpg", "score": 99, "style": "alternate", "width": 3840, "nsfw": true, "humor": false },
        ]);
        let urls = sgdb_urls(&data, "hero");
        assert_eq!(urls.len(), 2);
        assert!(urls[0].ends_with("loved.jpg"));
        let logos = json!([
            { "url": "https://cdn2.steamgriddb.com/logo/black.png", "score": 5, "style": "black", "width": 2000 },
            { "url": "https://cdn2.steamgriddb.com/logo/official.png", "score": 5, "style": "official", "width": 1000 },
        ]);
        assert!(sgdb_urls(&logos, "logo")[0].ends_with("official.png"));
    }
}
