//! The Steam Store screen's data (renderer/js/views/store.js), from Steam's
//! public store web API: no key, no sign-in, nothing of the user's sent but the
//! language and the PC's region (Windows' Geo setting) for the prices.
//!
//! Pictures aren't fetched here or saved anywhere: the page streams them from
//! Steam's CDN (WebView2's own HTTP cache only), so browsing the store doesn't
//! fill the artwork folder. Buying is Steam's: the page hands the game to the
//! Steam client's store page.
//!
//!  - IStoreQueryService/Query: lists (top sellers, deals, by tag…), with items
//!  - IStoreQueryService/SearchSuggestions: search, with items
//!  - IStoreBrowseService/GetItems: items by app id
//!  - IStoreService/GetTagList: tag names in the language
//!  - store.steampowered.com/api/appdetails: a game's page (editions, about…)
//!  - store.steampowered.com/api/featured: the store's featured games

use crate::util::encode_uri_component;
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

const ASSETS: &str = "https://shared.akamai.steamstatic.com/store_item_assets/";
const TTL: Duration = Duration::from_secs(600);

const CACHE_CAP: usize = 80;
static CACHE: LazyLock<Mutex<HashMap<String, (Instant, Value)>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
static COUNTRY: LazyLock<String> = LazyLock::new(|| {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Control Panel\International\Geo")
        .and_then(|k| k.get_value::<String, _>("Name"))
        .ok()
        .filter(|s| s.len() == 2 && s.chars().all(|c| c.is_ascii_alphabetic()))
        .map(|s| s.to_uppercase())
        .unwrap_or_else(|| "US".into())
});

/// Drop expired/cached store responses when going into in-game sleep to free RAM.
pub fn trim_cache() {
    let mut c = CACHE.lock().unwrap();
    c.clear();
    c.shrink_to_fit();
}

/// A refresh drops Steam's answers, never the translations: a translated
/// headline does not change, and re-translating everything on every
/// "try again" is exactly what kept the free endpoint's rate limit (429)
/// alive and the Game News card empty (V46). Mirror of steamstore.js.
fn clear_store_cache() {
    CACHE.lock().unwrap().retain(|k, _| k.starts_with("https://translate.googleapis.com/"));
}

/// The store's region: Windows' (Settings › Time & language › Region), else the US.
pub fn country() -> String {
    COUNTRY.clone()
}

/// Steam's language name, as the page sends it (english, german…).
/// The store screen's Try Again / Refresh Store asks for a real reload:
/// list queries carry `"refresh": true`, and the calls that take only a
/// language carry a "!refresh" suffix on it. Either way the cached answers
/// are dropped first, so the reload asks Steam again instead of handing
/// back the same ten-minute-old answer. The suffix is stripped here and
/// never reaches Steam.
fn refresh_lang(l: &str) -> (&str, bool) {
    match l.strip_suffix("!refresh") {
        Some(s) => (s, true),
        None => (l, false),
    }
}

fn lang(l: &str) -> String {
    if !l.is_empty() && l.len() < 24 && l.chars().all(|c| c.is_ascii_lowercase() || c == '_') {
        l.to_string()
    } else {
        "english".into()
    }
}

async fn get(url: &str, ttl: Duration) -> Result<Value, String> {
    let now = Instant::now();
    if let Some((exp, v)) = CACHE.lock().unwrap().get(url) {
        if *exp > now {
            return Ok(v.clone());
        }
    }
    let res = crate::metadata::client().get(url).timeout(Duration::from_secs(20)).send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("Steam answered {}", res.status().as_u16()));
    }
    let v = res.json::<Value>().await.map_err(|e| e.to_string())?;
    let now = Instant::now();
    let mut c = CACHE.lock().unwrap();
    if c.len() >= CACHE_CAP {
        c.retain(|_, (exp, _)| *exp > now);
        while c.len() >= CACHE_CAP {
            // Evict the entry expiring soonest so the cache stays strictly bounded.
            let Some(oldest) = c.iter().min_by_key(|(_, (exp, _))| *exp).map(|(k, _)| k.clone()) else { break };
            c.remove(&oldest);
        }
    }
    c.insert(url.to_string(), (now + ttl, v.clone()));
    Ok(v)
}

fn context(l: &str) -> Value {
    json!({ "language": lang(l), "country_code": country() })
}

/// What a tile needs (full: what the game's page needs too).
fn data_request(full: bool) -> Value {
    json!({
        "include_assets": true,
        "include_basic_info": true,
        "include_release": true,
        "include_all_purchase_options": true,
        "include_reviews": true,
        "include_platforms": true,
        "include_ratings": full,
        "include_screenshots": full,
        "include_trailers": full,
        "include_tag_count": 20,
    })
}

fn api_url(method: &str, input: &Value) -> String {
    format!("https://api.steampowered.com/{method}/v1/?input_json={}", encode_uri_component(&input.to_string()))
}

fn str_of<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v[k].as_str().filter(|s| !s.is_empty())
}

// Adult/sexual store content is hidden in this custom build (the launcher is
// used on a living-room TV). Steam's own content descriptors are the signal:
// 3 = adult-only sexual content, 4 = frequent nudity/sexual content, which
// Steam requires adult games to declare. The community tags Sexual Content
// (12095) and Nudity (6650) must NOT block on their own: mainstream games
// carry them too (verified 2026-12-14 against the live API: Grand Theft
// Auto V Enhanced, The Witcher 3, Cyberpunk 2077, Red Dead Redemption 2 and
// Baldur's Gate 3 all have one or both, with descriptors [1, 2, 5] or [5]),
// so blocking on them hid GTA V from search and lists. Only the Hentai tag
// (9130) blocks as a backstop, plus a few unmistakable title words for items
// whose metadata Steam returns empty. Best-effort, not a guarantee.
const ADULT_DESCRIPTOR_IDS: [i64; 2] = [3, 4];
const ADULT_TAG_IDS: [i64; 1] = [9130];

fn ids_include(v: &Value, blocked: &[i64]) -> bool {
    v.as_array().is_some_and(|a| a.iter().any(|x| x.as_i64().is_some_and(|id| blocked.contains(&id))))
}

fn adult_title(name: &str) -> bool {
    let lower = name.to_lowercase();
    ["hentai", "porn", "nsfw", "xxx", "adult only"].iter().any(|term| lower.contains(term))
}

fn adult_item(item: &Value) -> bool {
    ids_include(&item["content_descriptorids"], &ADULT_DESCRIPTOR_IDS)
        || ids_include(&item["content_descriptors"]["ids"], &ADULT_DESCRIPTOR_IDS)
        || ids_include(&item["tagids"], &ADULT_TAG_IDS)
        || item["name"].as_str().is_some_and(adult_title)
}

/// An item as the page uses it: name, art (Steam CDN URLs), price, rating.
fn slim(item: &Value) -> Option<Value> {
    let appid = item["appid"].as_i64()?;
    if item["success"].as_i64().unwrap_or(1) != 1 {
        return None;
    }
    if adult_item(item) {
        return None;
    }
    let name = str_of(item, "name")?;
    let a = &item["assets"];
    let fmt = str_of(a, "asset_url_format").map(str::to_string).unwrap_or_else(|| format!("steam/apps/{appid}/${{FILENAME}}"));
    let u = |k: &str| str_of(a, k).map(|f| format!("{ASSETS}{}", fmt.replace("${FILENAME}", f)));
    let plain = |f: &str| format!("{ASSETS}steam/apps/{appid}/{f}");
    let b = &item["best_purchase_option"];
    let free = item["is_free"] == true;
    let price = if free {
        json!({ "free": true })
    } else if let Some(fin) = str_of(b, "formatted_final_price") {
        let pct = b["discount_pct"].as_i64().unwrap_or(0);
        let hide = b["hide_discount_pct_for_compliance"] == true;
        json!({
            "final": fin,
            "original": if pct > 0 { str_of(b, "formatted_original_price") } else { None },
            "discount": if pct > 0 && !hide { pct } else { 0 },
            "finalCents": b["final_price_in_cents"].as_i64(),
            "originalCents": b["original_price_in_cents"].as_i64(),
            "ends": b["active_discounts"][0]["discount_end_date"].as_i64().map(|s| s * 1000),
        })
    } else {
        Value::Null
    };
    let r = &item["release"];
    let coming = r["is_coming_soon"] == true || r["coming_soon_display"].is_string();
    let rev = &item["reviews"]["summary_filtered"];
    let names = |k: &str| {
        item["basic_info"][k].as_array().map(|a| a.iter().filter_map(|x| x["name"].as_str()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ")).unwrap_or_default()
    };
    let rating = &item["game_rating"];
    Some(json!({
        "appid": appid.to_string(),
        "name": name,
        // 0 game, 1 software, 4 DLC, 6 music…
        "type": item["type"].as_i64().unwrap_or(0),
        "price": price,
        "comingSoon": coming,
        "released": r["steam_release_date"].as_i64().filter(|d| *d > 0).map(|d| d * 1000),
        // The developer's own words ("Coming soon", "To be announced"), else
        // how to show the planned date: date_full, date_month, date_quarter, date_year, text_comingsoon, text_tba.
        "releaseText": str_of(r, "custom_release_date_message"),
        "releaseShow": str_of(r, "coming_soon_display"),
        "review": if rev["review_count"].as_i64().unwrap_or(0) > 0 {
            json!({ "label": rev["review_score_label"], "percent": rev["percent_positive"], "count": rev["review_count"], "score": rev["review_score"] })
        } else { Value::Null },
        "short": item["basic_info"]["short_description"].as_str().unwrap_or(""),
        "developer": names("developers"),
        "publisher": names("publishers"),
        "tags": item["tagids"].clone(),
        "rating": if rating.is_object() { json!({ "rating": rating["rating"], "image": rating["image_url"].as_str().map(|p| format!("https://store.akamai.steamstatic.com/{p}")) }) } else { Value::Null },
        "windows": item["platforms"]["windows"] != false,
        "art": {
            "capsule": u("library_capsule").unwrap_or_else(|| plain("library_600x900.jpg")),
            "capsule2x": u("library_capsule_2x"),
            "hasCapsule": a["library_capsule"].is_string(),
            "header": u("header").unwrap_or_else(|| plain("header.jpg")),
            "main": u("main_capsule_2x").or_else(|| u("main_capsule")),
            "heroCapsule": u("hero_capsule_2x").or_else(|| u("hero_capsule")),
            "hero": u("library_hero").unwrap_or_else(|| plain("library_hero.jpg")),
            "hero2x": u("library_hero_2x"),
            "hasHero": a["library_hero"].is_string(),
            "logo": plain("logo.png"),
            "logo2x": plain("logo_2x.png"),
            "background": u("raw_page_background").or_else(|| u("page_background")),
        },
        "screenshots": item["screenshots"]["all_ages_screenshots"].as_array().map(|l| l.iter().take(12).filter_map(|s| s["filename"].as_str()).map(|f| json!({
            "full": format!("{ASSETS}{f}"),
            "thumb": format!("{ASSETS}{}", f.replacen(".jpg", ".600x338.jpg", 1)),
        })).collect::<Vec<_>>()),
        "editions": item["purchase_options"].as_array().map(|l| l.iter().filter(|o| o["package_group"] == "default" || o["is_edition"] == true).map(|o| json!({
            "packageid": o["packageid"],
            "bundleid": o["bundleid"],
            "name": o["purchase_option_name"],
            "final": o["formatted_final_price"],
            "original": o["formatted_original_price"],
            "discount": if o["hide_discount_pct_for_compliance"] == true { json!(0) } else { o["discount_pct"].clone() },
        })).collect::<Vec<_>>()),
    }))
}

fn slim_list(items: Option<&Vec<Value>>) -> Vec<Value> {
    items.into_iter().flatten().filter_map(slim).collect()
}

/// A list: { start, count, sort, filters } as IStoreQueryService takes them.
pub async fn query(q: &Value, l: &str) -> Result<Value, String> {
    if q["refresh"] == true {
        clear_store_cache();
    }
    let mut query = Map::new();
    query.insert("start".into(), json!(q["start"].as_u64().unwrap_or(0)));
    query.insert("count".into(), json!(q["count"].as_u64().unwrap_or(24).min(100)));
    query.insert("sort".into(), json!(q["sort"].as_u64().unwrap_or(10)));
    let mut filters = q["filters"].as_object().cloned().unwrap_or_default();
    filters.entry("type_filters").or_insert(json!({ "include_games": true }));
    query.insert("filters".into(), Value::Object(filters));
    let input = json!({ "query": query, "context": context(l), "data_request": data_request(false) });
    let j = get(&api_url("IStoreQueryService/Query", &input), TTL).await?;
    let r = &j["response"];
    Ok(json!({ "total": r["metadata"]["total_matching_records"].as_u64().unwrap_or(0), "items": slim_list(r["store_items"].as_array()) }))
}

/// Items by app id, in that order (ones Steam doesn't know are left out).
pub async fn items(appids: &[String], l: &str) -> Result<Value, String> {
    let mut out = Vec::new();
    let ids: Vec<i64> = appids.iter().filter_map(|a| a.parse::<i64>().ok()).collect();
    for chunk in ids.chunks(50) {
        let input = json!({ "ids": chunk.iter().map(|a| json!({ "appid": a })).collect::<Vec<_>>(), "context": context(l), "data_request": data_request(false) });
        let j = get(&api_url("IStoreBrowseService/GetItems", &input), TTL).await?;
        let mut got: HashMap<String, Value> = HashMap::new();
        for it in slim_list(j["response"]["store_items"].as_array()) {
            got.insert(it["appid"].as_str().unwrap_or("").to_string(), it);
        }
        for a in chunk {
            if let Some(v) = got.remove(&a.to_string()) {
                out.push(v);
            }
        }
    }
    Ok(json!({ "items": out }))
}

/// The store's featured games (its front page's big carousel).
pub async fn featured(l: &str) -> Result<Value, String> {
    let (l, refresh) = refresh_lang(l);
    if refresh {
        clear_store_cache();
    }
    let url = format!("https://store.steampowered.com/api/featured/?cc={}&l={}", country(), lang(l));
    let j = get(&url, TTL).await?;
    let mut ids: Vec<String> = Vec::new();
    for k in ["large_capsules", "featured_win"] {
        for it in j[k].as_array().into_iter().flatten() {
            if let Some(id) = it["id"].as_i64() {
                let id = id.to_string();
                if !ids.contains(&id) {
                    ids.push(id);
                }
            }
        }
    }
    items(&ids, l).await
}

/// A title/term reduced for matching: lowercase, punctuation to spaces,
/// collapsed ("EA SPORTS FC™ 26" -> "ea sports fc 26").
fn normalize(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// How well a search result's title matches the term: exact title first,
/// then a title starting with the term, then one containing every word of
/// it. Steam's own order breaks ties (the sort is stable).
fn title_match(term: &str, name: &str) -> i32 {
    let (term, name) = (normalize(term), normalize(name));
    if term.is_empty() || name.is_empty() {
        return 0;
    }
    if name == term {
        3
    } else if name.starts_with(&term) {
        2
    } else if term.split(' ').all(|w| name.split(' ').any(|n| n == w)) {
        1
    } else {
        0
    }
}

pub async fn search(term: &str, l: &str) -> Result<Value, String> {
    let (l, refresh) = refresh_lang(l);
    if refresh {
        clear_store_cache();
    }
    let term = term.trim();
    if term.is_empty() {
        return Ok(json!({ "items": [] }));
    }
    // 50 suggestions: with 30, a big game's editions/DLC and lookalikes can
    // push the game itself past the cut before the adult filter even runs.
    let input = json!({ "search_term": term, "max_results": 50, "context": context(l), "data_request": data_request(false), "use_spellcheck": true });
    let j = get(&api_url("IStoreQueryService/SearchSuggestions", &input), TTL).await?;
    let mut items = slim_list(j["response"]["store_items"].as_array());
    items.sort_by_key(|it| std::cmp::Reverse(title_match(term, it["name"].as_str().unwrap_or(""))));
    Ok(json!({ "items": items }))
}

/// Tag ids and their names in the language.
pub async fn tags(l: &str) -> Result<Value, String> {
    let (l, refresh) = refresh_lang(l);
    if refresh {
        clear_store_cache();
    }
    let url = format!("https://api.steampowered.com/IStoreService/GetTagList/v1/?language={}", lang(l));
    let j = get(&url, Duration::from_secs(86_400)).await?;
    Ok(j["response"]["tags"].clone())
}

/* ------------------------------------------------------------------ */
/* A game's page                                                       */
/* ------------------------------------------------------------------ */

fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let end = rest.find(';').filter(|e| *e <= 10);
        let Some(end) = end else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let ent = &rest[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" | "#39" => Some('\''),
            "nbsp" => Some(' '),
            "trade" => Some('™'),
            "reg" => Some('®'),
            "copy" => Some('©'),
            "mdash" => Some('—'),
            "ndash" => Some('–'),
            "hellip" => Some('…'),
            "rsquo" => Some('’'),
            "lsquo" => Some('‘'),
            "rdquo" => Some('”'),
            "ldquo" => Some('“'),
            _ if ent.starts_with("#x") => u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32),
            _ if ent.starts_with('#') => ent[1..].parse::<u32>().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Steam's HTML as plain text: paragraphs and list items on their own lines,
/// headings marked with a leading "# ", everything else (images, videos,
/// links) dropped. The page shows it as text, never as HTML.
pub fn html_text(html: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    while let Some(i) = rest.find('<') {
        out.push_str(&rest[..i]);
        let Some(e) = rest[i..].find('>') else {
            rest = "";
            break;
        };
        let tag = rest[i + 1..i + e].trim().to_lowercase();
        let name: String = tag.trim_start_matches('/').chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
        let closing = tag.starts_with('/');
        match name.as_str() {
            "br" => out.push('\n'),
            "p" | "div" | "ul" | "ol" => out.push_str("\n\n"),
            "li" if !closing => out.push_str("\n• "),
            "h1" | "h2" | "h3" | "h4" | "h5" => out.push_str(if closing { "\n" } else { "\n\n# " }),
            _ => {}
        }
        rest = &rest[i + e + 1..];
    }
    out.push_str(rest);
    let text = decode_entities(&out);
    // Tidy the lines: no trailing spaces, at most one empty line in a row.
    let mut lines: Vec<String> = Vec::new();
    for line in text.lines() {
        let l = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if l.is_empty() && lines.last().is_none_or(|p| p.is_empty()) {
            continue;
        }
        if l == "#" || l == "•" {
            continue;
        }
        lines.push(l);
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines.join("\n")
}

fn https_url(v: &Value) -> Option<String> {
    v.as_str().filter(|u| u.starts_with("https://") && u.len() < 2048).map(str::to_string)
}

/// Official trailers from appdetails. Steam's modern answer carries HLS
/// and DASH manifests (`hls_h264`, `dash_h264`, `dash_av1`) and usually no
/// direct mp4/webm at all — accepting only the old fields discarded every
/// trailer (V24 fix). The renderer plays the HLS H.264 track through
/// MediaSource; nothing is fetched until the user presses play.
fn movies_of(d: &Value) -> Vec<Value> {
    let mut out: Vec<Value> = d["movies"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let mp4 = https_url(&m["mp4"]["480"]).or_else(|| https_url(&m["mp4"]["max"]));
            let webm = https_url(&m["webm"]["480"]).or_else(|| https_url(&m["webm"]["max"]));
            let hls = https_url(&m["hls_h264"]);
            let dash = https_url(&m["dash_h264"]);
            if mp4.is_none() && webm.is_none() && hls.is_none() && dash.is_none() {
                return None;
            }
            Some(json!({
                "id": m["id"],
                "name": m["name"].as_str().unwrap_or("Trailer"),
                "thumbnail": https_url(&m["thumbnail"]),
                "highlight": m["highlight"] == true,
                "mp4": mp4,
                "webm": webm,
                "hls": hls,
                "dash": dash,
            }))
        })
        .take(8)
        .collect();
    out.sort_by_key(|m| if m["highlight"] == true { 0 } else { 1 });
    out
}

/// Everything the game's page shows: the item (art, price, rating), the
/// editions with their prices, about, details, requirements, add-ons.
pub async fn app(appid: &str, l: &str) -> Result<Value, String> {
    let (l, refresh) = refresh_lang(l);
    if refresh {
        clear_store_cache();
    }
    if appid.is_empty() || !appid.chars().all(|c| c.is_ascii_digit()) {
        return Err("Not a Steam app id.".into());
    }
    let input = json!({ "ids": [{ "appid": appid.parse::<i64>().unwrap_or(0) }], "context": context(l), "data_request": data_request(true) });
    let details_url = format!("https://store.steampowered.com/api/appdetails?appids={appid}&cc={}&l={}", country(), lang(l));
    let browse_url = api_url("IStoreBrowseService/GetItems", &input);
    let (browse, details) = tokio::join!(get(&browse_url, TTL), get(&details_url, TTL));
    let (browse, details) = match (browse, details) {
        (Err(e), Err(_)) => return Err(e),
        (b, d) => (b, d),
    };
    let item = browse.ok().and_then(|j| j["response"]["store_items"].as_array().and_then(|a| a.first()).and_then(slim));
    let d = details.ok().map(|j| j[appid]["data"].clone()).filter(|d| d.is_object()).unwrap_or(Value::Null);
    if ids_include(&d["content_descriptors"]["ids"], &ADULT_DESCRIPTOR_IDS) || d["name"].as_str().is_some_and(adult_title) {
        return Err("This game is hidden by the adult-content filter.".into());
    }
    if item.is_none() && d.is_null() {
        return Err("This game isn't in the Steam Store.".into());
    }
    let text = |k: &str| d[k].as_str().map(html_text).filter(|s| !s.is_empty());
    // The fuller of Steam's two descriptions, in the requested language
    // (pt-BR when the page asks for brazilian): about_the_game is sometimes
    // a stub while detailed_description carries the whole text.
    let about = [text("about_the_game"), text("detailed_description")]
        .into_iter()
        .flatten()
        .max_by_key(|t| t.chars().count());
    let screenshots: Vec<Value> = d["screenshots"]
        .as_array()
        .into_iter()
        .flatten()
        .take(12)
        .filter_map(|shot| {
            let full = https_url(&shot["path_full"])?;
            Some(json!({ "full": full, "thumb": https_url(&shot["path_thumbnail"]).unwrap_or_else(|| full.clone()) }))
        })
        .collect();
    let req = |k: &str| d["pc_requirements"][k].as_str().map(html_text).filter(|s| !s.is_empty());
    // Editions and their prices, as Steam offers them for this region.
    let mut editions = Vec::new();
    for g in d["package_groups"].as_array().into_iter().flatten() {
        if g["name"] != "default" {
            continue;
        }
        for s in g["subs"].as_array().into_iter().flatten() {
            let option = s["option_text"].as_str().map(html_text).unwrap_or_default();
            editions.push(json!({
                "packageid": s["packageid"],
                "text": option,
                "description": s["option_description"].as_str().map(html_text).unwrap_or_default(),
                "savings": s["percent_savings"],
                "free": s["is_free_license"] == true || s["can_get_free_license"] == "1",
            }));
        }
    }
    let list = |k: &str, f: &str| d[k].as_array().map(|a| a.iter().filter_map(|x| x[f].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
    let review = item.as_ref().map(|i| i["review"].clone()).unwrap_or(Value::Null);
    let rating = item.as_ref().map(|i| i["rating"].clone()).unwrap_or(Value::Null);
    let tag_ids = item.as_ref().map(|i| i["tags"].clone()).unwrap_or(Value::Null);
    Ok(json!({
        "appid": appid,
        "item": item,
        "name": d["name"],
        "type": d["type"],
        "free": d["is_free"] == true,
        "about": about,
        "short": text("short_description"),
        "languages": text("supported_languages"),
        "minimum": req("minimum"),
        "recommended": req("recommended"),
        "legal": text("legal_notice"),
        "developers": d["developers"],
        "publishers": d["publishers"],
        "genres": list("genres", "description"),
        "features": list("categories", "description"),
        "released": d["release_date"]["date"],
        "comingSoon": d["release_date"]["coming_soon"] == true,
        "metacritic": d["metacritic"]["score"],
        "controller": d["controller_support"],
        "dlc": d["dlc"],
        "editions": editions,
        "requiredAge": d["required_age"],
        "achievements": d["achievements"]["total"],
        "movies": movies_of(&d),
        "screenshots": screenshots,
        "review": review,
        "rating": rating,
        "tagIds": tag_ids,
        "price": d["price_overview"].clone(),
    }))
}


/* ------------------------------------------------------------------ */
/* Game news (Explore): real announcements, games owned or not         */
/* ------------------------------------------------------------------ */

/// Big, known games to ask news about: Steam's top sellers (already
/// adult-filtered by slim), reviewed enough to be real releases.
fn news_candidates(items: &[Value]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for it in items {
        let appid = it["appid"].as_str().unwrap_or("");
        if appid.is_empty() || out.iter().any(|x: &Value| x["appid"].as_str() == Some(appid)) {
            continue;
        }
        if it["type"].as_i64().unwrap_or(0) != 0 {
            continue;
        }
        let reviews = it["review"]["count"].as_i64().unwrap_or(0);
        if reviews > 0 && reviews < 5000 {
            continue;
        }
        out.push(it.clone());
        // Thirty games, not twelve (V50): on a quiet day none of the
        // top twelve sellers in the region had posted since yesterday,
        // so the card showed only yesterday's news even though other
        // big games had posted today. The final twelve are still
        // picked by date, so translation cost is unchanged; the extra
        // asks are cached 30 min. (Mirror of steamstore.js.)
        if out.len() >= 30 {
            break;
        }
    }
    out
}

/// Steam announcement markup as plain text: clan-image tokens and BBCode
/// dropped, HTML through html_text, bounded for a card/dialog summary.
fn clean_news_text(raw: &str) -> String {
    let mut text = raw.to_string();
    for token in ["{STEAM_CLAN_LOC_IMAGE}", "{STEAM_CLAN_IMAGE}", "{STEAM_CLAN_LOC_VIDEO}"] {
        while let Some(i) = text.find(token) {
            let rest = &text[i + token.len()..];
            let end = rest.find(|c: char| c.is_whitespace() || c == '[' || c == '<').unwrap_or(rest.len());
            text.replace_range(i..i + token.len() + end, " ");
        }
    }
    // BBCode tags ([b], [url=...], [img]...[/img] content included for img).
    let mut out = String::with_capacity(text.len());
    let mut rest = text.as_str();
    while let Some(i) = rest.find('[') {
        out.push_str(&rest[..i]);
        let Some(e) = rest[i..].find(']') else {
            out.push_str(&rest[i..]);
            rest = "";
            break;
        };
        let tag = rest[i + 1..i + e].to_lowercase();
        rest = &rest[i + e + 1..];
        if tag == "img" || tag == "video" {
            let close = format!("[/{tag}]");
            if let Some(c) = rest.to_lowercase().find(&close) {
                rest = &rest[c + close.len()..];
            }
        } else if tag == "br" || tag == "p" || tag == "/p" {
            out.push('\n');
        }
    }
    out.push_str(rest);
    let cleaned = html_text(&out);
    let mut summary: String = cleaned.chars().take(900).collect();
    if cleaned.chars().count() > 900 {
        summary.push('…');
    }
    summary
}

/// Steam language name -> translation target code. ISteamNews has no
/// language parameter at all (announcements come back in whatever language
/// the publisher posted, almost always English), so a non-English launcher
/// translates the title and summary itself. That endpoint rate-limits by
/// IP (429) — and a shared/CGNAT address can already be limited before
/// the launcher asks once — so translation failure must never empty the
/// card (V46): the last good translated set is held, and failing that
/// the news is shown as the publisher wrote it, flagged `untranslated`
/// so the page says so honestly and retries later. A permanently blue,
/// empty card is worse than a headline in English. Mirror of
/// steamstore.js.
const TRANSLATE_TTL: Duration = Duration::from_secs(6 * 3600);
const TRANSLATE_COOLDOWN: Duration = Duration::from_secs(600);
static TRANSLATE_BLOCKED_UNTIL: LazyLock<Mutex<Option<Instant>>> = LazyLock::new(|| Mutex::new(None));
static LAST_GOOD_NEWS: LazyLock<Mutex<Option<(String, Vec<Value>)>>> = LazyLock::new(|| Mutex::new(None));
fn news_target(l: &str) -> Option<&'static str> {
    match lang(l).as_str() {
        "brazilian" => Some("pt"),
        "german" => Some("de"),
        "french" => Some("fr"),
        "spanish" => Some("es"),
        "russian" => Some("ru"),
        "vietnamese" => Some("vi"),
        "schinese" => Some("zh-CN"),
        _ => None,
    }
}

/// Already in the target language, roughly: accented letters plus a common
/// word. Only used to skip translating a post the publisher already
/// localised; a miss just translates it anyway.
fn looks_localised(text: &str, target: &str) -> bool {
    if target != "pt" {
        return false;
    }
    let lower = format!(" {} ", text.to_lowercase());
    let accented = lower.chars().filter(|c| "áàâãéêíóôõúç".contains(*c)).count();
    accented >= 2 && [" de ", " do ", " da ", " para ", " com ", " uma ", " jogo", " atualização", " novo", " nova"].iter().any(|w| lower.contains(w))
}

/// One text through the free, keyless translation endpoint the Translate
/// web page itself uses (cached six hours and kept across refreshes, so
/// a card refresh usually costs nothing). None on any failure: the
/// caller keeps the item flagged untranslated rather than dropping it.
async fn translate_news(text: &str, target: &str) -> Option<String> {
    let text = text.trim();
    if text.is_empty() {
        return Some(String::new());
    }
    if looks_localised(text, target) {
        return Some(text.to_string());
    }
    // Title and summary travel together under a marker, so one request
    // covers both; the marker survives translation as-is.
    let url = format!(
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl={target}&dt=t&q={}",
        encode_uri_component(text)
    );
    let parse = |v: &Value| -> Option<String> {
        let joined: String = v[0].as_array()?.iter().filter_map(|seg| seg[0].as_str()).collect();
        let joined = joined.trim().to_string();
        (!joined.is_empty()).then_some(joined)
    };
    // A cached translation serves even inside the 429 cooldown; only a
    // real network ask is held back.
    if let Some((exp, v)) = CACHE.lock().unwrap().get(&url) {
        if *exp > Instant::now() {
            return parse(v);
        }
    }
    if TRANSLATE_BLOCKED_UNTIL.lock().unwrap().is_some_and(|until| until > Instant::now()) {
        return None;
    }
    let limited = |e: &String| e.ends_with(" 429");
    let v = match get(&url, TRANSLATE_TTL).await {
        Ok(v) => v,
        Err(e) if limited(&e) => {
            // No quick retry against a rate limit (V46): the old 1.8s
            // retry just re-fired into the block, batch after batch,
            // press after press. Go quiet and let the caller fall back.
            *TRANSLATE_BLOCKED_UNTIL.lock().unwrap() = Some(Instant::now() + TRANSLATE_COOLDOWN);
            return None;
        }
        Err(_) => {
            // Any other failure (a blip, a timeout): one spaced retry.
            tokio::time::sleep(Duration::from_millis(2500)).await;
            match get(&url, TRANSLATE_TTL).await {
                Ok(v) => v,
                Err(e) => {
                    if limited(&e) {
                        *TRANSLATE_BLOCKED_UNTIL.lock().unwrap() = Some(Instant::now() + TRANSLATE_COOLDOWN);
                    }
                    return None;
                }
            }
        }
    };
    parse(&v)
}

/// Real news about games in general (ISteamNews, no key): announcements for
/// current top sellers, newest first. Cached; a dozen small requests at most,
/// and only when Explore asks. On a non-English launcher the title and
/// summary are translated (ISteamNews itself has no language parameter);
/// an item that cannot be translated stays, flagged `untranslated`,
/// rather than emptying the card.
/// How many people are playing this game on Steam right now, from
/// Steam's public keyless ISteamUserStats/GetNumberOfCurrentPlayers.
/// Only the current count exists there (no peak/history), and an
/// unknown app answers 404: both become `players: null`, never an
/// error the page has to show. Cached five minutes; asked only when
/// a game's page opens.
pub async fn players(appid: &str) -> Result<Value, String> {
    if appid.is_empty() || !appid.chars().all(|c| c.is_ascii_digit()) {
        return Ok(json!({ "players": Value::Null }));
    }
    let url = format!("https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid={appid}");
    let count = get(&url, Duration::from_secs(300)).await.ok().and_then(|j| {
        let r = &j["response"];
        if r["result"] == 1 { r["player_count"].as_i64().filter(|n| *n >= 0) } else { None }
    });
    Ok(json!({ "players": count }))
}

pub async fn game_news(l: &str) -> Result<Value, String> {
    // "Press to try again" is a real reload (V43): drop the cached
    // answers first instead of replaying the same empty result.
    let (l, refresh) = refresh_lang(l);
    if refresh {
        clear_store_cache();
    }
    let top = query(&json!({ "start": 0, "count": 100, "sort": 10 }), l).await?;
    let candidates = news_candidates(top["items"].as_array().map(|a| a.as_slice()).unwrap_or(&[]));
    let mut tasks = Vec::new();
    for game in candidates {
        let appid = game["appid"].as_str().unwrap_or("").to_string();
        tasks.push(tokio::spawn(async move {
            let url = format!(
                "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid={appid}&count=2&maxlength=900&feeds=steam_community_announcements&format=json"
            );
            let news = get(&url, Duration::from_secs(1800)).await.ok();
            (game, news)
        }));
    }
    let mut items: Vec<Value> = Vec::new();
    for task in tasks {
        let Ok((game, news)) = task.await else { continue };
        let Some(news) = news else { continue };
        for n in news["appnews"]["newsitems"].as_array().into_iter().flatten() {
            let title = n["title"].as_str().unwrap_or("").trim();
            let date = n["date"].as_i64().unwrap_or(0);
            if title.is_empty() || date <= 0 || adult_title(title) {
                continue;
            }
            items.push(json!({
                "id": n["gid"].as_str().unwrap_or(""),
                "appid": game["appid"],
                "game": game["name"],
                "art": game["art"],
                "title": title,
                "summary": clean_news_text(n["contents"].as_str().unwrap_or("")),
                "date": date * 1000,
                "url": https_url(&n["url"]),
                "author": n["author"].as_str().unwrap_or(""),
            }));
        }
    }
    items.sort_by_key(|n| -n["date"].as_i64().unwrap_or(0));
    let mut seen: Vec<String> = Vec::new();
    items.retain(|n| {
        let key = format!("{}|{}", n["appid"].as_str().unwrap_or(""), n["title"].as_str().unwrap_or(""));
        if seen.contains(&key) {
            false
        } else {
            seen.push(key);
            true
        }
    });
    items.truncate(12);
    if let Some(target) = news_target(l) {
        if !items.is_empty() {
            // Translate in small sequential batches, never all at once
            // (V43): twenty simultaneous requests to the free endpoint
            // tripped its rate limit (429), every item was dropped for
            // failing to translate, and the card said "no news" while
            // each retry re-fired the same burst and kept the block
            // alive. Four items ride one request under markers,
            // summaries excerpted to 600 chars so a batch stays a
            // modest request. And since V46 a failed batch no longer
            // drops its items: they stay in place, flagged
            // untranslated, instead of emptying the card.
            fn excerpt(summary: &str) -> String {
                if summary.chars().count() <= 600 {
                    return summary.to_string();
                }
                let cut: String = summary.chars().take(600).collect();
                let cut = cut.rsplit_once(char::is_whitespace).map(|(head, _)| head).unwrap_or(&cut);
                format!("{cut}…")
            }
            let mut out: Vec<Value> = items
                .iter()
                .map(|item| {
                    let mut item = item.clone();
                    item["untranslated"] = json!(true);
                    item
                })
                .collect();
            let mut translated_count = 0usize;
            for (batch_start, batch) in items.chunks(4).enumerate().map(|(i, b)| (i * 4, b)) {
                let joined_text = batch
                    .iter()
                    .map(|item| {
                        format!(
                            "{}\n@@@\n{}",
                            item["title"].as_str().unwrap_or(""),
                            excerpt(item["summary"].as_str().unwrap_or(""))
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n@@@ITEM@@@\n");
                if let Some(joined) = translate_news(&joined_text, target).await {
                    let parts: Vec<&str> = joined.split("@@@ITEM@@@").collect();
                    if parts.len() == batch.len() {
                        for (j, part) in parts.iter().enumerate() {
                            if let Some((title, summary)) = part.split_once("@@@") {
                                if !title.trim().is_empty() {
                                    let mut item = items[batch_start + j].clone();
                                    item["title"] = json!(title.trim());
                                    item["summary"] = json!(summary.trim());
                                    out[batch_start + j] = item;
                                    translated_count += 1;
                                }
                            }
                        }
                    } else {
                        // The batch markers did not survive: one item at
                        // a time, still sequential, rather than losing
                        // the batch.
                        for (j, item) in batch.iter().enumerate() {
                            let text = format!(
                                "{}\n@@@\n{}",
                                item["title"].as_str().unwrap_or(""),
                                excerpt(item["summary"].as_str().unwrap_or(""))
                            );
                            if let Some(one) = translate_news(&text, target).await {
                                if let Some((title, summary)) = one.split_once("@@@") {
                                    if !title.trim().is_empty() {
                                        let mut item = items[batch_start + j].clone();
                                        item["title"] = json!(title.trim());
                                        item["summary"] = json!(summary.trim());
                                        out[batch_start + j] = item;
                                        translated_count += 1;
                                    }
                                }
                            }
                            tokio::time::sleep(Duration::from_millis(350)).await;
                        }
                    }
                }
                // None: endpoint limited/down. The items keep their
                // original text (flagged); later batches still get
                // their chance from cache, and translate_news itself
                // refuses new network asks inside the cooldown, so
                // this cannot turn into a burst.
                tokio::time::sleep(Duration::from_millis(350)).await;
            }
            if translated_count >= items.len().div_ceil(2) {
                *LAST_GOOD_NEWS.lock().unwrap() = Some((lang(l), out.clone()));
            } else if translated_count == 0 {
                // Nothing translated at all (limited IP, endpoint
                // down): the last good set in the user's language
                // beats a fresh set in English.
                if let Some((good_lang, good)) = LAST_GOOD_NEWS.lock().unwrap().clone() {
                    if good_lang == lang(l) {
                        let untranslated = good.iter().any(|n| n["untranslated"] == true);
                        return Ok(json!({ "items": good, "stale": true, "untranslated": untranslated }));
                    }
                }
            }
            items = out;
        }
    }
    let untranslated = items.iter().any(|n| n["untranslated"] == true);
    Ok(json!({ "items": items, "untranslated": untranslated }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adult_store_items_are_filtered() {
        assert!(adult_item(&json!({ "name": "Game", "content_descriptorids": [1, 3, 4, 5] })));
        assert!(adult_item(&json!({ "name": "Game", "content_descriptorids": [4] })));
        assert!(adult_item(&json!({ "name": "Game", "tagids": [492, 9130] })));
        assert!(adult_item(&json!({ "name": "Hentai Puzzle" })));
        assert!(!adult_item(&json!({ "name": "God of War", "content_descriptorids": [2, 5], "tagids": [19, 21] })));
        // Mainstream games carry the Sexual Content (12095) / Nudity (6650)
        // community tags; those alone must not hide them (GTA V Enhanced,
        // descriptors [1, 2, 5], was missing from search because of this).
        assert!(!adult_item(&json!({ "name": "Grand Theft Auto V Enhanced", "content_descriptorids": [1, 2, 5], "tagids": [1695, 12095, 6650] })));
        assert!(!adult_item(&json!({ "name": "Granblue Fantasy Versus: Rising", "tagids": [12095, 6650] })));
        assert!(slim(&json!({ "appid": 1, "success": 1, "name": "Game", "content_descriptorids": [3] })).is_none());
        assert!(slim(&json!({ "appid": 3240220, "success": 1, "name": "Grand Theft Auto V Enhanced", "content_descriptorids": [1, 2, 5], "tagids": [12095, 6650] })).is_some());
    }

    #[test]
    fn trailers_are_sanitised_and_highlight_first() {
        let d = json!({ "movies": [
            { "id": 2, "name": "Gameplay", "highlight": false, "mp4": { "480": "https://cdn.example/480.mp4", "max": "https://cdn.example/max.mp4" } },
            { "id": 1, "name": "Launch Trailer", "highlight": true, "thumbnail": "https://cdn.example/t.jpg", "webm": { "max": "https://cdn.example/max.webm" } },
            { "id": 3, "name": "Bad", "mp4": { "max": "javascript:alert(1)" } },
            { "id": 4, "name": "Modern", "hls_h264": "https://video.akamai.steamstatic.com/store_trailers/1/2/h/3/hls_264_master.m3u8", "dash_h264": "https://video.akamai.steamstatic.com/store_trailers/1/2/h/3/dash_h264.mpd" },
        ]});
        let movies = movies_of(&d);
        assert_eq!(movies.len(), 3);
        assert!(movies.iter().any(|m| m["name"] == "Modern" && m["hls"].as_str().is_some()));
        assert_eq!(movies[0]["name"], json!("Launch Trailer"));
        assert_eq!(movies[1]["mp4"], json!("https://cdn.example/480.mp4"));
    }

    #[test]
    fn game_news_candidates_and_text() {
        let items = vec![
            json!({ "appid": "1", "name": "Big", "type": 0, "review": { "count": 90000 } }),
            json!({ "appid": "1", "name": "Big again", "type": 0, "review": { "count": 90000 } }),
            json!({ "appid": "2", "name": "Tiny", "type": 0, "review": { "count": 12 } }),
            json!({ "appid": "3", "name": "DLC", "type": 4, "review": { "count": 90000 } }),
            json!({ "appid": "4", "name": "New", "type": 0 }),
        ];
        let picked: Vec<&str> = news_candidates(&items).iter().filter_map(|i| i["appid"].as_str()).collect();
        assert_eq!(picked, vec!["1", "4"]);
        let text = clean_news_text("{STEAM_CLAN_LOC_IMAGE}/abc/def.jpg [b]Update[/b] is live!<br>[img]https://x/y.jpg[/img] See [url=https://example.com]notes[/url].");
        assert_eq!(text, "Update is live!\nSee notes.");
        // News language: brazilian translates, english stays, an already
        // Portuguese post is recognised and left alone.
        assert_eq!(news_target("brazilian"), Some("pt"));
        assert_eq!(news_target("english"), None);
        assert!(looks_localised("Nova atualização do jogo já está disponível", "pt"));
        assert!(!looks_localised("New update is now live for the game", "pt"));
    }

    #[test]
    fn search_title_matching() {
        assert_eq!(title_match("Grand Theft Auto V", "Grand Theft Auto V Enhanced"), 2);
        assert_eq!(title_match("GTA V", "Grand Theft Auto V Enhanced"), 0);
        assert_eq!(title_match("ea sports fc 26", "EA SPORTS FC™ 26"), 3);
        assert_eq!(title_match("witcher 3", "The Witcher 3: Wild Hunt"), 1);
    }
}
