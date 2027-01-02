//! The Epic Games Store screen's data (renderer/js/views/store.js), from
//! Epic's public store GraphQL endpoint and free-games promotions feed: no
//! key, no sign-in. Prices and text are requested for Brazil / pt-BR.
//!
//! CPU is the priority on the target PC (Xeon E3-1220 v2): nothing here runs
//! in the background or polls. A request happens only when the store screen
//! is opened, a tab is first shown, or a search is typed; answers are cached
//! in memory for ten minutes in a small bounded cache, lists are capped at
//! 24 items (search asks for 40 so the game itself is not cut), and pictures
//! are streamed by the page from Epic's CDN at tile size (never downloaded
//! or saved here). Buying/claiming is Epic's: the
//! page hands the game to the Epic Games Launcher.

use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

const GRAPHQL: &str = "https://store.epicgames.com/graphql";
// The storefront only answers its own persisted queries. Two known hashes
// for searchStoreQuery are tried in order, so an Epic front-end deploy that
// rotates one does not break the whole store screen.
const SEARCH_HASHES: [&str; 2] = [
    "29d49ab31d438cd90be2d554d2d54704951e4223a8fcd290fcf68308841a1979",
    "7d58e12d9dd8cb14c84a3ff18d360bf9f0caa96bf218f2c5fda68ba88d68a437",
];
const OFFER_HASH: &str = "abafd6e0aa80535c43676f533f0283c7f5214a59e9fae6ebfb37bed1b1bb2e9b";
const FREE_PROMOTIONS: &str =
    "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=pt-BR&country=BR&allowCountries=BR";
const TTL: Duration = Duration::from_secs(600);
const CACHE_CAP: usize = 32;
const MAX_ITEMS: u64 = 24;

static CACHE: LazyLock<Mutex<HashMap<String, (Instant, Value)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Drop cached store responses when going into in-game sleep to free RAM.
pub fn trim_cache() {
    let mut c = CACHE.lock().unwrap();
    c.clear();
    c.shrink_to_fit();
}

fn cached(key: &str) -> Option<Value> {
    let now = Instant::now();
    CACHE.lock().unwrap().get(key).filter(|(exp, _)| *exp > now).map(|(_, v)| v.clone())
}

fn store_cache(key: String, value: Value) {
    let now = Instant::now();
    let mut c = CACHE.lock().unwrap();
    if c.len() >= CACHE_CAP {
        c.retain(|_, (exp, _)| *exp > now);
        while c.len() >= CACHE_CAP {
            let Some(oldest) = c.iter().min_by_key(|(_, (exp, _))| *exp).map(|(k, _)| k.clone()) else { break };
            c.remove(&oldest);
        }
    }
    c.insert(key, (now + TTL, value));
}

/// Civil-from-days (Howard Hinnant), inverse of metadata::parse_date_ms.
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };
    (year, month, day)
}

fn year_of_ms(ms: i64) -> i64 {
    civil_from_days(ms.div_euclid(86_400_000)).0
}

/// Current UTC time as an Epic ISO timestamp, for the effectiveDate bound
/// that keeps not-yet-released offers out of the deals row.
fn iso_now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.000Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// One persisted storefront query over GET, the way store.epicgames.com
/// itself asks. The old graphql.epicgames.com host answers 404 now.
async fn persisted(operation: &str, variables: &Value, hash: &str) -> Result<Value, String> {
    let extensions = json!({ "persistedQuery": { "version": 1, "sha256Hash": hash } });
    let res = crate::metadata::client()
        .get(GRAPHQL)
        .query(&[
            ("operationName", operation),
            ("variables", &variables.to_string()),
            ("extensions", &extensions.to_string()),
        ])
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0")
        .header("Accept", "application/json, text/plain, */*")
        .header("Accept-Language", "pt-BR,pt;q=0.8,en-US;q=0.5")
        .header("Origin", "https://store.epicgames.com")
        .header("Referer", "https://store.epicgames.com/pt-BR/")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("Epic answered {}", res.status().as_u16()));
    }
    let v = res.json::<Value>().await.map_err(|e| e.to_string())?;
    if v["data"].is_null() {
        let msg = v["errors"][0]["message"].as_str().unwrap_or("Epic returned no data");
        return Err(msg.to_string());
    }
    Ok(v)
}

async fn get_json(url: &str) -> Result<Value, String> {
    let res = crate::metadata::client().get(url).timeout(Duration::from_secs(15)).send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("Epic answered {}", res.status().as_u16()));
    }
    res.json::<Value>().await.map_err(|e| e.to_string())
}

fn str_of<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v[k].as_str().filter(|s| !s.is_empty())
}

/// The store page slug: product-home mapping first, then the product slug.
fn slug_of(item: &Value) -> Option<String> {
    let mapping = |v: &Value| {
        v.as_array().into_iter().flatten().find_map(|m| {
            let slug = str_of(m, "pageSlug")?;
            (m["pageType"].as_str().map_or(true, |t| t == "productHome")).then(|| slug.to_string())
        })
    };
    let clean = |s: &str| {
        let s = s.trim().trim_matches('/').trim_end_matches("/home");
        (!s.is_empty() && s != "[]").then(|| s.to_string())
    };
    mapping(&item["offerMappings"])
        .or_else(|| mapping(&item["catalogNs"]["mappings"]))
        .and_then(|s| clean(&s))
        .or_else(|| str_of(item, "productSlug").and_then(clean))
        .or_else(|| str_of(item, "urlSlug").and_then(clean))
}

// Adult/sexual store content is hidden in this custom build (living-room
// TV), as in steamstore.rs. Epic exposes no Steam-style content descriptors
// in this feed, and Epic does not sell adult-only sexual games, so the tag
// signal is kept to unmistakable words only: broader terms like "sexual
// content", "nudity" or "erotic" also tag mainstream games (the same trap
// that hid GTA V on Steam) and must not block them. Titles keep the broader
// list, since a mainstream title does not call itself that. Best-effort,
// not a guarantee: an item Epic does not tag can slip through.
const ADULT_TITLE_TERMS: [&str; 10] = [
    "hentai", "porn", "nsfw", "xxx", "adult only", "sexual content", "nudity", "erotic", "sex game", "adult game",
];
const ADULT_TAG_TERMS: [&str; 7] = ["hentai", "porn", "nsfw", "xxx", "adult only", "sex game", "adult game"];

fn adult_item(item: &Value) -> bool {
    let has_term = |terms: &[&str], text: &str| {
        let lower = text.to_lowercase();
        terms.iter().any(|term| lower.contains(term))
    };
    if str_of(item, "title").is_some_and(|t| has_term(&ADULT_TITLE_TERMS, t)) {
        return true;
    }
    let tagged = item["tags"].as_array().into_iter().flatten().any(|tag| {
        [tag["name"].as_str(), tag["groupName"].as_str()].into_iter().flatten().any(|t| has_term(&ADULT_TAG_TERMS, t))
    });
    let categorized = item["categories"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|c| c["path"].as_str().is_some_and(|p| has_term(&ADULT_TAG_TERMS, &p.replace(['/', '-'], " "))));
    tagged || categorized
}

/// Epic's CDN can resize; ask for tile/hero sizes instead of originals so
/// decoding stays cheap. URLs that already carry a query are left alone.
fn resized(url: &str, w: u32, h: u32) -> String {
    if url.contains('?') {
        url.to_string()
    } else {
        format!("{url}?h={h}&resize=1&w={w}")
    }
}

fn image_of(item: &Value, types: &[&str]) -> Option<String> {
    let images = item["keyImages"].as_array()?;
    for wanted in types {
        if let Some(url) = images.iter().find(|i| i["type"] == *wanted).and_then(|i| str_of(i, "url")) {
            return Some(url.to_string());
        }
    }
    images.iter().find_map(|i| str_of(i, "url").map(str::to_string))
}

fn price_of(item: &Value) -> Value {
    let total = &item["price"]["totalPrice"];
    let discount = total["discountPrice"].as_i64();
    let original = total["originalPrice"].as_i64();
    let fmt = &total["fmtPrice"];
    match (discount, original) {
        (Some(0), _) => json!({ "free": true }),
        (Some(d), Some(o)) if o > 0 => {
            let pct = if o > d { ((o - d) * 100 + o / 2) / o } else { 0 };
            let brl = |cents: i64| format!("R$ {},{:02}", cents / 100, (cents % 100).abs());
            json!({
                "final": str_of(fmt, "discountPrice").map(str::to_string).unwrap_or_else(|| brl(d)),
                "original": if pct > 0 {
                    Some(str_of(fmt, "originalPrice").map(str::to_string).unwrap_or_else(|| brl(o)))
                } else {
                    None
                },
                "discount": pct,
                "finalCents": d,
                "originalCents": o,
            })
        }
        _ => Value::Null,
    }
}

/// The 100%-off promotion window on an offer, if any. discountPercentage
/// is the share of the price still paid: 0 = free. The dates decide whether
/// that window is running now or still upcoming: Epic lists the next free
/// game (often a "Mystery Game" placeholder) before it unlocks, and a
/// future window must not read as free-now / coming-soon.
#[derive(Clone, Copy, Default)]
struct PromoWindow {
    free_now: bool,
    upcoming_free: bool,
    free_from: Option<i64>,
    free_until: Option<i64>,
}

fn promo_window(item: &Value, now: i64) -> PromoWindow {
    let mut current: Option<(Option<i64>, Option<i64>)> = None;
    let mut upcoming: Option<(Option<i64>, Option<i64>)> = None;
    for (key, upcoming_list) in [("promotionalOffers", false), ("upcomingPromotionalOffers", true)] {
        for group in item["promotions"][key].as_array().into_iter().flatten() {
            for offer in group["promotionalOffers"].as_array().into_iter().flatten() {
                if offer["discountSetting"]["discountPercentage"].as_i64() != Some(0) {
                    continue;
                }
                let start = str_of(offer, "startDate").and_then(crate::metadata::parse_date_ms);
                let end = str_of(offer, "endDate").and_then(crate::metadata::parse_date_ms);
                if end.is_some_and(|e| e <= now) {
                    continue; // window already over
                }
                // Without a parseable start, fall back to the old reading:
                // the list the offer sits in says whether it is running.
                let running = match start {
                    Some(s) => s <= now,
                    None => !upcoming_list,
                };
                if running {
                    // Keep the soonest-ending running window.
                    let better = match current {
                        None => true,
                        Some((_, cur_end)) => matches!((end, cur_end), (Some(e), Some(c)) if e < c)
                            || matches!((end, cur_end), (Some(_), None)),
                    };
                    if better {
                        current = Some((start, end));
                    }
                } else {
                    // Keep the earliest upcoming window.
                    let better = match upcoming {
                        None => true,
                        Some((cur_start, _)) => matches!((start, cur_start), (Some(s), Some(c)) if s < c)
                            || matches!((start, cur_start), (Some(_), None)),
                    };
                    if better {
                        upcoming = Some((start, end));
                    }
                }
            }
        }
    }
    if let Some((free_from, free_until)) = current {
        PromoWindow { free_now: true, upcoming_free: false, free_from, free_until }
    } else if let Some((free_from, free_until)) = upcoming {
        PromoWindow { free_now: false, upcoming_free: true, free_from, free_until }
    } else {
        PromoWindow::default()
    }
}

/// Epic's placeholder seller for not-yet-revealed free games; never a real
/// developer to show on the TV.
fn is_test_seller(name: &str) -> bool {
    normalize(name) == "epic dev test account"
}

/// The seller to display: empty for the placeholder test account.
fn seller_of(item: &Value) -> &str {
    item["seller"]["name"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && !is_test_seller(s))
        .unwrap_or("")
}

/// The unrevealed free-game placeholder ("Mystery Game", sometimes with a
/// suffix). Its date/seller/description are placeholders, not the game's.
fn is_mystery_title(title: &str) -> bool {
    let n = normalize(title);
    n == "mystery game" || n.starts_with("mystery game ")
}

/// A description worth showing: non-empty and not just the title repeated
/// (the placeholder offer's description is exactly its title).
fn clean_text(text: Option<&str>, title: &str) -> String {
    match text {
        Some(t) => {
            let cleaned = clean_markup(t);
            if !cleaned.trim().is_empty() && normalize(&cleaned) != normalize(title) {
                cleaned
            } else {
                String::new()
            }
        }
        _ => String::new(),
    }
}

/// Epic descriptions sometimes carry raw markup (seen on the TV:
/// "<!-textBlock-->", "<!-title-->", "<!-text-->", HTML tags, markdown
/// images/links). None of that belongs on screen: strip comments and
/// tags, keep link text, drop images, decode the common entities and
/// collapse the blank lines left behind.
fn clean_markup(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while !rest.is_empty() {
        if let Some(stripped) = rest.strip_prefix("<!--").or_else(|| rest.strip_prefix("<!-")) {
            // Comment / Epic marker: skip to its close (or the next '>').
            let end = stripped.find("-->").map(|i| i + 3).or_else(|| stripped.find('>').map(|i| i + 1));
            match end {
                Some(i) => {
                    rest = &stripped[i..];
                    continue;
                }
                None => break,
            }
        }
        if rest.starts_with('<') {
            if let Some(i) = rest.find('>') {
                let tag = rest[1..i].trim().trim_start_matches('/').to_lowercase();
                if tag.starts_with("br") || tag == "p" || tag == "div" || tag == "li" {
                    out.push('\n');
                }
                rest = &rest[i + 1..];
                continue;
            }
        }
        if rest.starts_with("![") {
            // Markdown image: drop it whole.
            if let Some(i) = rest.find("](") {
                if let Some(j) = rest[i..].find(')') {
                    rest = &rest[i + j + 1..];
                    continue;
                }
            }
        }
        if rest.starts_with('[') {
            // Markdown link: keep the label, drop the target.
            if let Some(i) = rest.find("](") {
                if let Some(j) = rest[i..].find(')') {
                    out.push_str(&rest[1..i]);
                    rest = &rest[i + j + 1..];
                    continue;
                }
            }
        }
        let ch = rest.chars().next().unwrap();
        out.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    let decoded = out
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");
    let mut lines: Vec<String> = Vec::new();
    for line in decoded.lines() {
        let line = line.trim().trim_start_matches('#').trim();
        if line.is_empty() {
            if lines.last().is_some_and(|l: &String| !l.is_empty()) {
                lines.push(String::new());
            }
        } else {
            lines.push(line.to_string());
        }
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines.join("\n")
}

/// Placeholder offers carry a far-future effectiveDate (seen: 2060-12-08),
/// which read as "coming soon" for a game that is free right now. Anything
/// more than five years out is not a real release date here.
fn absurd_date(ms: i64, now: i64) -> bool {
    year_of_ms(ms) > year_of_ms(now) + 5
}

/// The release date to display, dropping placeholder far-future dates.
fn sane_released_ms(item: &Value, now: i64) -> Option<i64> {
    str_of(item, "effectiveDate")
        .and_then(crate::metadata::parse_date_ms)
        .filter(|d| !absurd_date(*d, now))
}

/// An item in the same shape the Steam store page uses (views/store.js), so
/// both stores share one UI. `appid` carries the Epic slug.
fn slim(item: &Value) -> Option<Value> {
    slim_at(item, chrono_now_ms())
}

fn slim_at(item: &Value, now: i64) -> Option<Value> {
    if adult_item(item) {
        return None;
    }
    let name = str_of(item, "title")?;
    let slug = slug_of(item)?;
    let tall = image_of(item, &["OfferImageTall", "DieselStoreFrontTall", "DieselGameBoxTall", "CodeRedemption_340x440", "Thumbnail"]);
    let wide = image_of(item, &["OfferImageWide", "DieselStoreFrontWide", "DieselGameBox", "Thumbnail"]);
    let logo = image_of(item, &["ProductLogo", "FranchiseLogo"]);
    let header = wide.as_deref().map(|u| resized(u, 616, 353));
    // Placeholder sanitizing: a mystery offer's date/seller/description are
    // not the real game's, and a far-future effectiveDate (2060) must not
    // mark a free-now game as coming soon.
    let mystery = is_mystery_title(name);
    let promo = promo_window(item, now);
    // The free-games feed also marks the running offer with a zero price in
    // the freegames category; keep the tile's flag consistent with that.
    let price_free = item["price"]["totalPrice"]["discountPrice"].as_i64() == Some(0)
        && item["categories"].as_array().into_iter().flatten().any(|c| c["path"] == "freegames");
    let free_now_flag = promo.free_now || (price_free && !promo.upcoming_free);
    let released = if mystery { None } else { sane_released_ms(item, now) };
    Some(json!({
        "appid": slug,
        "store": "epic",
        "epicId": item["id"],
        "epicNamespace": item["namespace"],
        "name": name,
        "type": 0,
        "price": price_of(item),
        "comingSoon": !mystery && !free_now_flag && released.is_some_and(|d| d > now),
        "released": released,
        "releaseText": Value::Null,
        "releaseShow": Value::Null,
        "review": Value::Null,
        "short": if mystery { String::new() } else { clean_text(item["description"].as_str(), name) },
        "developer": if mystery { "" } else { seller_of(item) },
        "publisher": "",
        "tags": [],
        "rating": Value::Null,
        "windows": true,
        "freeNow": free_now_flag,
        "upcomingFree": promo.upcoming_free && !free_now_flag,
        "freeFrom": promo.free_from,
        "freeUntil": promo.free_until,
        "mystery": mystery,
        "art": {
            "capsule": tall.as_deref().map(|u| resized(u, 300, 400)).or_else(|| header.clone()),
            "capsule2x": Value::Null,
            "hasCapsule": tall.is_some(),
            "header": header,
            "main": wide.as_deref().map(|u| resized(u, 1232, 706)),
            "heroCapsule": wide.as_deref().map(|u| resized(u, 1232, 706)),
            // The hero covers a TV screen, so ask Epic's CDN for 1080p
            // instead of the soft 720p upscale (one image, GPU-decoded).
            "hero": wide.as_deref().map(|u| resized(u, 1920, 1080)),
            "hero2x": wide.as_deref().map(|u| resized(u, 2560, 1440)),
            "hasHero": wide.is_some(),
            "logo": logo.as_deref().map(|u| resized(u, 600, 300)),
            "logo2x": logo.as_deref().map(|u| resized(u, 1200, 600)),
            "background": wide.as_deref().map(|u| resized(u, 1920, 1080)),
        },
        // Whatever wide key art the offer carries, as the page's gallery
        // (Epic's public feed has no separate screenshot list here).
        "screenshots": screenshots_of(item),
        "editions": [],
    }))
}

/// Gallery pictures from an offer's keyImages: wide art only, logos and
/// tall capsules left out, duplicates dropped, capped like Steam's.
fn screenshots_of(item: &Value) -> Vec<Value> {
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for image in item["keyImages"].as_array().into_iter().flatten() {
        let kind = image["type"].as_str().unwrap_or("");
        // Real screenshots only (V7.0, his TV photos): the free game's
        // gift-wrap art (VaultClosed) and the repeated key art
        // (OfferImageWide / DieselStoreFrontWide / box art) are not
        // screenshots and must not pose as them.
        if [
            "ProductLogo", "FranchiseLogo", "OfferImageTall", "DieselStoreFrontTall",
            "DieselGameBoxTall", "Thumbnail", "VaultClosed", "VaultOpen",
            "OfferImageWide", "DieselStoreFrontWide", "DieselGameBox",
            "CodeRedemption_340x440",
        ]
        .contains(&kind)
            || kind.starts_with("CodeRedemption")
        {
            continue;
        }
        let Some(url) = str_of(image, "url") else { continue };
        if seen.iter().any(|u| u == url) {
            continue;
        }
        seen.push(url.to_string());
        out.push(json!({ "full": resized(url, 1280, 720), "thumb": resized(url, 640, 360) }));
        if out.len() >= 12 {
            break;
        }
    }
    out
}

fn chrono_now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn slim_list(items: Option<&Vec<Value>>) -> Vec<Value> {
    let mut seen = std::collections::HashSet::new();
    items
        .into_iter()
        .flatten()
        .filter_map(slim)
        .filter(|item| seen.insert(item["appid"].as_str().unwrap_or("").to_string()))
        .collect()
}

async fn search_store(variables: Value) -> Result<Value, String> {
    let mut last_err = String::new();
    let mut answer = None;
    for hash in SEARCH_HASHES {
        match persisted("searchStoreQuery", &variables, hash).await {
            Ok(j) => {
                answer = Some(j);
                break;
            }
            Err(e) => last_err = e,
        }
    }
    let j = answer.ok_or(last_err)?;
    let store = &j["data"]["Catalog"]["searchStore"];
    Ok(json!({
        "total": store["paging"]["total"].as_u64().unwrap_or(0),
        "items": slim_list(store["elements"].as_array()),
    }))
}

/// The free row's tiles from the promotions feed: games free right now
/// first (feed order), then the next free game(s) — including the
/// unrevealed mystery placeholder — by unlock date. Ordinary sales the
/// feed also carries stay out.
fn select_free(elements: &[Value], now: i64) -> Vec<Value> {
    let mut current: Vec<&Value> = Vec::new();
    let mut upcoming: Vec<(i64, &Value)> = Vec::new();
    for item in elements {
        let promo = promo_window(item, now);
        let price_free = item["price"]["totalPrice"]["discountPrice"].as_i64() == Some(0)
            && item["categories"].as_array().into_iter().flatten().any(|c| c["path"] == "freegames");
        if promo.free_now || (price_free && !promo.upcoming_free) {
            current.push(item);
        } else if promo.upcoming_free {
            upcoming.push((promo.free_from.unwrap_or(i64::MAX), item));
        }
    }
    upcoming.sort_by_key(|(from, _)| *from);
    let mut seen = std::collections::HashSet::new();
    current
        .into_iter()
        .chain(upcoming.into_iter().map(|(_, item)| item))
        .filter_map(|item| slim_at(item, now))
        .filter(|item| seen.insert(item["appid"].as_str().unwrap_or("").to_string()))
        .collect()
}

async fn free_games() -> Result<Value, String> {
    let j = get_json(FREE_PROMOTIONS).await?;
    let elements = j["data"]["Catalog"]["searchStore"]["elements"].as_array().cloned().unwrap_or_default();
    let items = select_free(&elements, chrono_now_ms());
    Ok(json!({ "total": items.len(), "items": items }))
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

/// How well a result's title matches the term (exact, then prefix, then
/// every word present). Epic's keyword search also matches descriptions,
/// so without this the game itself can sit below newer lookalikes.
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

/// Well-known abbreviations Epic's keyword search does not expand by itself
/// ("GTA V" is not in the title "Grand Theft Auto V"). Returns the expanded
/// term when the search starts with one, else None.
fn expand_alias(keywords: &str) -> Option<String> {
    let words: Vec<&str> = keywords.split_whitespace().collect();
    let first = words.first()?.to_lowercase();
    let expanded = match first.as_str() {
        "gta" => "Grand Theft Auto",
        "rdr" => "Red Dead Redemption",
        "cod" => "Call of Duty",
        "cs2" => "Counter-Strike 2",
        "nfs" => "Need for Speed",
        // "FC 26" -> "EA SPORTS FC 26", but a bare "fc" stays as typed.
        "fc" if words.get(1).is_some_and(|w| w.chars().all(|c| c.is_ascii_digit())) => "EA SPORTS FC",
        _ => return None,
    };
    let rest = words[1..].join(" ");
    Some(if rest.is_empty() { expanded.to_string() } else { format!("{expanded} {rest}") })
}

/// Rank a search answer's items by title match (stable: Epic's relevance
/// order breaks ties), best match against the typed or expanded term.
fn rank_search(result: &mut Value, typed: &str, expanded: Option<&str>) {
    if let Some(items) = result["items"].as_array_mut() {
        items.sort_by_key(|it| {
            let name = it["name"].as_str().unwrap_or("");
            std::cmp::Reverse(title_match(typed, name).max(expanded.map_or(0, |e| title_match(e, name))))
        });
    }
}

/// One store list. `kind`: featured | free | deals | new | upcoming |
/// browse | search. `start` is the page offset for the search-backed kinds
/// (deals/new/upcoming/browse/search); `count` is capped at MAX_ITEMS.
/// Everything is capped and cached; nothing here is called on a timer.
pub async fn query(q: &Value) -> Result<Value, String> {
    // Try Again / Refresh Store: drop the cached answers first, so the
    // reload really asks Epic again (the flag never reaches Epic).
    if q["refresh"] == true {
        trim_cache();
    }
    let kind = q["kind"].as_str().unwrap_or("browse");
    let start = q["start"].as_u64().unwrap_or(0).min(600);
    let count = q["count"].as_u64().unwrap_or(MAX_ITEMS).clamp(1, MAX_ITEMS);
    let keywords = q["keywords"].as_str().unwrap_or("").trim().chars().take(80).collect::<String>();
    let sort = q["sort"].as_str().unwrap_or("newest");
    let price = q["price"].as_str().unwrap_or("all");
    // Genre tag id and price cap (cents) from the filter panel: Epic's
    // own `tag` and `priceRange` search variables. Only plain numbers
    // pass, so nothing else can ride into the query.
    let tag = q["tag"].as_u64().filter(|t| *t > 0).map(|t| t.to_string()).unwrap_or_default();
    let price_cap = q["priceCap"].as_u64().filter(|c| *c > 0);
    let key = format!("{kind}|{start}|{count}|{keywords}|{sort}|{price}|{tag}|{price_cap:?}");
    if let Some(hit) = cached(&key) {
        return Ok(hit);
    }

    let base = |extra: Value| {
        let mut vars = json!({
            "allowCountries": "BR",
            "category": "games/edition/base|bundles/games|games/edition|editors",
            "country": "BR",
            "locale": "pt-BR",
            "count": count,
            "start": start,
            "keywords": "",
            "tag": tag.clone(),
            "onSale": false,
            "sortBy": "releaseDate",
            "sortDir": "DESC",
            "withPrice": true,
        });
        if let Some(cap) = price_cap {
            vars["priceRange"] = json!(format!("[,{cap}]"));
        }
        if let (Some(vars), Some(extra)) = (vars.as_object_mut(), extra.as_object()) {
            vars.extend(extra.clone());
        }
        vars
    };

    let result = match kind {
        "free" => free_games().await?,
        "featured" => {
            // The free games of the week, topped up with current deals.
            // Two small requests, only when the store is opened.
            let mut items = free_games().await.map(|r| r["items"].as_array().cloned().unwrap_or_default()).unwrap_or_default();
            if items.len() < 6 {
                let deals = search_store(base(json!({ "onSale": true, "sortBy": "effectiveDate", "sortDir": "DESC", "effectiveDate": format!("[,{}]", iso_now()) }))).await?;
                for item in deals["items"].as_array().into_iter().flatten() {
                    if !items.iter().any(|i| i["appid"] == item["appid"]) {
                        items.push(item.clone());
                    }
                }
            }
            items.truncate(12);
            json!({ "total": items.len(), "items": items })
        }
        "deals" => {
            // Deals tab: on sale, with the panel's sort (Epic's own
            // currentPrice for lowest price), genre tag and price cap.
            let (sort_by, sort_dir) = match sort {
                "priceAsc" => ("currentPrice", "ASC"),
                "name" => ("title", "ASC"),
                "newest" => ("releaseDate", "DESC"),
                _ => ("effectiveDate", "DESC"),
            };
            search_store(base(json!({ "onSale": true, "sortBy": sort_by, "sortDir": sort_dir, "effectiveDate": format!("[,{}]", iso_now()) }))).await?
        }
        "new" => search_store(base(json!({ "sortBy": "releaseDate", "sortDir": "DESC" }))).await?,
        "upcoming" => {
            // Truly coming soon: release date from now on, soonest first.
            // Placeholder offers (mystery / far-future date, which slim
            // already nulls) do not belong in this row.
            let mut result = search_store(base(json!({ "sortBy": "releaseDate", "sortDir": "ASC", "effectiveDate": format!("[{},]", iso_now()) }))).await?;
            if let Some(items) = result["items"].as_array_mut() {
                items.retain(|i| i["mystery"] != true && i["released"].is_number());
            }
            result
        }
        "search" => {
            if keywords.is_empty() {
                json!({ "total": 0, "items": [] })
            } else {
                // Search must not inherit the lists' release-date order:
                // sorted newest-first and capped at 20, an older big game
                // (GTA V) fell past the cut under newer keyword matches.
                // Ask for relevance and a wider net, expand abbreviations
                // Epic does not ("GTA V"), then rank by title match here.
                let expanded = expand_alias(&keywords);
                let term = expanded.clone().unwrap_or_else(|| keywords.clone());
                let vars = |sort_by: &str| {
                    base(json!({ "keywords": term, "count": 40, "start": 0, "sortBy": sort_by, "sortDir": "DESC" }))
                };
                let mut result = match search_store(vars("relevance")).await {
                    Ok(r) => r,
                    // If Epic ever drops the relevance sort, the old order
                    // plus the title ranking below still finds the game.
                    Err(_) => search_store(vars("releaseDate")).await?,
                };
                if expanded.is_some() && result["items"].as_array().is_none_or(|a| a.is_empty()) {
                    result = search_store(base(json!({ "keywords": keywords, "count": 40, "start": 0, "sortBy": "relevance", "sortDir": "DESC" }))).await?;
                }
                rank_search(&mut result, &keywords, expanded.as_deref());
                result
            }
        }
        _ => {
            // Browse: newest / name / deals / lowest price / free, from
            // the filter panel (genre tag and price cap ride in base).
            let (sort_by, sort_dir, on_sale) = match (sort, price) {
                ("name", _) => ("title", "ASC", price == "sale"),
                ("priceAsc", _) => ("currentPrice", "ASC", price == "sale"),
                ("deals", _) | (_, "sale") => ("effectiveDate", "DESC", true),
                _ => ("releaseDate", "DESC", false),
            };
            if price == "free" {
                free_games().await?
            } else if on_sale {
                search_store(base(json!({ "sortBy": sort_by, "sortDir": sort_dir, "onSale": true }))).await?
            } else {
                search_store(base(json!({ "sortBy": sort_by, "sortDir": sort_dir }))).await?
            }
        }
    };
    store_cache(key, result.clone());
    Ok(result)
}

/// A game's page details by catalog namespace + offer id (from its tile).
/// The tile already carries art and price; this adds the long description
/// and seller. Any failure leaves the page with the tile's data.
pub async fn app(namespace: &str, id: &str) -> Result<Value, String> {
    // A "!refresh" suffix on the id (Try Again / Refresh Store) drops the
    // cached answers first; it is stripped and never reaches Epic.
    let (id, refresh) = match id.strip_suffix("!refresh") {
        Some(s) => (s, true),
        None => (id, false),
    };
    if refresh {
        trim_cache();
    }
    if namespace.is_empty() || id.is_empty() {
        return Err("Not an Epic offer.".into());
    }
    let key = format!("app|{namespace}|{id}");
    if let Some(hit) = cached(&key) {
        return Ok(hit);
    }
    let now = chrono_now_ms();
    let original = catalog_offer(namespace, id).await?;
    if !original.is_object() || adult_item(&original) {
        return Err("This game is hidden by the adult-content filter.".into());
    }
    // The tile can point at Epic's placeholder offer for the free game
    // (test-account seller, 2060 date, description = title, gift art) even
    // when the game itself is revealed and free now. Try to swap in the
    // real offer; any failure keeps the sanitized placeholder page.
    let offer = if offer_poor(&original, now) {
        resolve_real_offer(&original).await.unwrap_or_else(|| original.clone())
    } else {
        original.clone()
    };
    let title = str_of(&offer, "title").unwrap_or("");
    let orig_title = str_of(&original, "title").unwrap_or("");
    let orig_mystery = is_mystery_title(orig_title);
    let mystery = orig_mystery || is_mystery_title(title);
    let orig_promo = promo_window(&original, now);

    let mut item = slim_at(&offer, now);
    if let Some(obj) = item.as_mut().and_then(|i| i.as_object_mut()) {
        // The free window belongs to the tile's offer, not necessarily to
        // the resolved real one: preserve it (and the mystery flag).
        if orig_promo.free_now || orig_promo.upcoming_free || orig_promo.free_from.is_some() || orig_promo.free_until.is_some() {
            obj.insert("freeNow".into(), json!(orig_promo.free_now));
            obj.insert("upcomingFree".into(), json!(orig_promo.upcoming_free && !orig_promo.free_now));
            obj.insert("freeFrom".into(), json!(orig_promo.free_from));
            obj.insert("freeUntil".into(), json!(orig_promo.free_until));
        }
        if mystery {
            obj.insert("mystery".into(), json!(true));
            obj.insert("comingSoon".into(), json!(false));
        }
    }
    // The product's own page content (pt-BR): the free game's placeholder
    // offer carries no description/seller/screenshots, but the product
    // page does — developer, publisher, about text and real carousel
    // screenshots. One request, only when the page opens; any failure
    // keeps the offer data. Claiming still happens in Epic's launcher.
    let content = if mystery {
        None
    } else {
        match slug_of(&offer).or_else(|| slug_of(&original)) {
            Some(slug) => product_content(&slug).await,
            None => None,
        }
    };
    let content_about = content.as_ref().and_then(|c| {
        let t = clean_markup(c["about"]["description"].as_str().unwrap_or(""));
        (!t.is_empty() && normalize(&t) != normalize(title)).then_some(t)
    });
    let content_short = content.as_ref().map(|c| clean_text(c["about"]["shortDescription"].as_str(), title)).unwrap_or_default();
    let content_dev = content.as_ref().and_then(|c| str_of(&c["about"], "developerAttribution")).unwrap_or("");
    let content_pub = content.as_ref().and_then(|c| str_of(&c["about"], "publisherAttribution")).unwrap_or("");
    let content_shots = content.as_ref().map(|c| carousel_screenshots(c)).unwrap_or_default();
    if let (Some(obj), Some(c)) = (item.as_mut().and_then(|i| i.as_object_mut()), content.as_ref()) {
        let shots = carousel_screenshots(c);
        if !shots.is_empty() {
            obj.insert("screenshots".into(), json!(shots));
        }
        if obj.get("developer").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
            if let Some(dev) = str_of(&c["about"], "developerAttribution") {
                obj.insert("developer".into(), json!(dev));
            }
        }
        if let Some(pub_name) = str_of(&c["about"], "publisherAttribution") {
            obj.insert("publisher".into(), json!(pub_name));
        }
    }
    let field = |k: &str| item.as_ref().map(|i| i[k].clone()).unwrap_or(Value::Null);
    let free_now_flag = field("freeNow") == true || orig_promo.free_now;
    let about = if mystery {
        Value::Null
    } else {
        match content_about
            .clone()
            .or_else(|| real_text(&offer, "longDescription", title))
            .or_else(|| real_text(&offer, "description", title))
        {
            Some(text) => json!(text),
            None => Value::Null,
        }
    };
    let seller = if mystery { "" } else { seller_of(&offer) };
    let released = if mystery {
        Value::Null
    } else {
        match str_of(&offer, "effectiveDate") {
            Some(d) if sane_released_ms(&offer, now).is_some() => json!(d.chars().take(10).collect::<String>()),
            _ => Value::Null,
        }
    };
    let result = json!({
        "item": item,
        "name": offer["title"],
        "free": price_of(&offer)["free"] == true || free_now_flag,
        "freeNow": free_now_flag,
        "upcomingFree": field("upcomingFree") == true || (orig_promo.upcoming_free && !free_now_flag),
        "freeFrom": if field("freeFrom").is_null() { json!(orig_promo.free_from) } else { field("freeFrom") },
        "freeUntil": if field("freeUntil").is_null() { json!(orig_promo.free_until) } else { field("freeUntil") },
        "mystery": mystery,
        "about": about,
        "short": if mystery {
            String::new()
        } else if !content_short.is_empty() {
            content_short.clone()
        } else {
            clean_text(offer["description"].as_str(), title)
        },
        "developers": if !content_dev.is_empty() {
            vec![content_dev]
        } else if seller.is_empty() {
            Vec::<&str>::new()
        } else {
            vec![seller]
        },
        "publishers": if content_pub.is_empty() || content_pub == content_dev {
            Vec::<&str>::new()
        } else {
            vec![content_pub]
        },
        "genres": offer["tags"].as_array().map(|tags| {
            tags.iter().filter_map(|t| t["name"].as_str()).collect::<Vec<_>>().join(", ")
        }).unwrap_or_default(),
        "released": released,
        "comingSoon": field("comingSoon") == true,
        "features": offer["categories"].as_array().map(|cats| {
            cats.iter().filter_map(|c| c["path"].as_str()).filter(|p| !p.starts_with("games")).collect::<Vec<_>>().join(", ")
        }).unwrap_or_default(),
        "screenshots": if content_shots.is_empty() {
            screenshots_of(&offer)
        } else {
            content_shots.clone()
        },
        "movies": [],
        "dlc": [],
        "editions": [],
    });
    store_cache(key, result.clone());
    Ok(result)
}

/// The product page content Epic itself shows (about text, developer /
/// publisher attribution, carousel screenshots, requirements), in pt-BR;
/// en-US only when pt-BR carries no about text. Returns the home page's
/// `data` object. Best-effort: None on any failure.
async fn product_content(slug: &str) -> Option<Value> {
    let slug: String = slug.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
    if slug.is_empty() {
        return None;
    }
    for locale in ["pt-BR", "en-US"] {
        let url = format!("https://store-content-ipv4.ak.epicgames.com/api/{locale}/content/products/{slug}");
        let Ok(j) = get_json(&url).await else { continue };
        let pages = j["pages"].as_array().cloned().unwrap_or_default();
        let page = pages
            .iter()
            .find(|p| p["_slug"] == "home")
            .or_else(|| pages.first());
        let Some(data) = page.map(|p| p["data"].clone()).filter(|d| d.is_object()) else { continue };
        let has_about = !clean_markup(data["about"]["description"].as_str().unwrap_or("")).is_empty()
            || !clean_markup(data["about"]["shortDescription"].as_str().unwrap_or("")).is_empty();
        if has_about || locale == "en-US" {
            return Some(data);
        }
    }
    None
}

/// Real screenshots from the product page carousel: image items only
/// (video items carry no image src), duplicates dropped.
fn carousel_screenshots(content: &Value) -> Vec<Value> {
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for item in content["carousel"]["items"].as_array().into_iter().flatten() {
        let Some(url) = str_of(&item["image"], "src") else { continue };
        if seen.iter().any(|u| u == url) {
            continue;
        }
        seen.push(url.to_string());
        out.push(json!({ "full": resized(url, 1280, 720), "thumb": resized(url, 640, 360) }));
        if out.len() >= 12 {
            break;
        }
    }
    out
}

async fn catalog_offer(namespace: &str, id: &str) -> Result<Value, String> {
    let variables = json!({
        "sandboxId": namespace, "offerId": id, "locale": "pt-BR", "country": "BR",
    });
    let j = persisted("getCatalogOffer", &variables, OFFER_HASH).await?;
    Ok(j["data"]["Catalog"]["catalogOffer"].clone())
}

/// A description field that says something beyond repeating the title.
fn real_text(offer: &Value, key: &str, title: &str) -> Option<String> {
    let cleaned = clean_markup(str_of(offer, key)?);
    (!cleaned.trim().is_empty() && normalize(&cleaned) != normalize(title)).then_some(cleaned)
}

/// Whether the fetched offer looks like Epic's free-game placeholder (or is
/// otherwise too poor to fill the page): test-account seller, far-future
/// date, description missing/title-only, or no long description.
fn offer_poor(offer: &Value, now: i64) -> bool {
    let title = str_of(offer, "title").unwrap_or("");
    is_mystery_title(title)
        || offer["seller"]["name"].as_str().is_some_and(is_test_seller)
        || str_of(offer, "effectiveDate")
            .and_then(crate::metadata::parse_date_ms)
            .is_some_and(|d| absurd_date(d, now))
        || real_text(offer, "description", title).is_none()
        || real_text(offer, "longDescription", title).is_none()
}

/// Whether `candidate` fills a page `original` cannot: a real long
/// description, description, or seller where the original has none.
fn richer(candidate: &Value, original: &Value) -> bool {
    let ct = str_of(candidate, "title").unwrap_or("");
    let ot = str_of(original, "title").unwrap_or("");
    (real_text(candidate, "longDescription", ct).is_some() && real_text(original, "longDescription", ot).is_none())
        || (real_text(candidate, "description", ct).is_some() && real_text(original, "description", ot).is_none())
        || (!seller_of(candidate).is_empty() && seller_of(original).is_empty())
}

/// Find the real offer behind a placeholder/poor one: search the store by
/// the exact title and take a same-slug or exact-title candidate with a
/// real seller and a different offer id, if its page data is richer.
/// Best-effort only — None keeps the sanitized original, never an error.
async fn resolve_real_offer(original: &Value) -> Option<Value> {
    let title = str_of(original, "title")?;
    if is_mystery_title(title) {
        return None; // not revealed yet: there is no real game to find
    }
    let slug = slug_of(original);
    let orig_id = original["id"].as_str().unwrap_or("");
    let variables = json!({
        "allowCountries": "BR",
        "category": "games/edition/base|bundles/games|games/edition|editors",
        "country": "BR",
        "locale": "pt-BR",
        "count": 40,
        "start": 0,
        "keywords": title,
        "tag": "",
        "onSale": false,
        "sortBy": "relevance",
        "sortDir": "DESC",
        "withPrice": true,
    });
    let result = search_store(variables).await.ok()?;
    let items = result["items"].as_array()?;
    let same_slug = |c: &Value| slug.as_deref().is_some_and(|s| c["appid"].as_str() == Some(s));
    let exact_title = |c: &Value| normalize(c["name"].as_str().unwrap_or("")) == normalize(title);
    let mut candidates: Vec<&Value> = items
        .iter()
        .filter(|c| {
            c["epicId"].as_str().is_some_and(|id| !id.is_empty() && id != orig_id)
                && c["epicNamespace"].as_str().is_some_and(|n| !n.is_empty())
                // slim already blanks the test-account seller.
                && !c["developer"].as_str().unwrap_or("").is_empty()
                && (same_slug(c) || exact_title(c))
        })
        .collect();
    candidates.sort_by_key(|c| std::cmp::Reverse((same_slug(c), exact_title(c))));
    for candidate in candidates.into_iter().take(3) {
        let (ns, id) = (candidate["epicNamespace"].as_str()?, candidate["epicId"].as_str()?);
        if let Ok(offer) = catalog_offer(ns, id).await {
            if offer.is_object() && !adult_item(&offer) && richer(&offer, original) {
                return Some(offer);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offer() -> Value {
        json!({
            "title": "Example Game",
            "id": "offer-id",
            "namespace": "ns",
            "description": "A game.",
            "effectiveDate": "2026-01-02T00:00:00.000Z",
            "keyImages": [
                { "type": "OfferImageTall", "url": "https://cdn1.epicgames.com/tall.jpg" },
                { "type": "OfferImageWide", "url": "https://cdn1.epicgames.com/wide.jpg" }
            ],
            "seller": { "name": "Studio" },
            "productSlug": "example-game/home",
            "catalogNs": { "mappings": [{ "pageSlug": "example-game", "pageType": "productHome" }] },
            "offerMappings": [],
            "price": { "totalPrice": {
                "discountPrice": 2999, "originalPrice": 5999, "currencyCode": "BRL",
                "fmtPrice": { "originalPrice": "R$ 59,99", "discountPrice": "R$ 29,99" }
            } },
            "categories": [{ "path": "games" }],
            "tags": [{ "id": "1", "name": "Action", "groupName": "genre" }]
        })
    }

    #[test]
    fn slim_maps_an_epic_offer_to_the_store_tile_shape() {
        let item = slim(&offer()).expect("item");
        assert_eq!(item["appid"], "example-game");
        assert_eq!(item["store"], "epic");
        assert_eq!(item["price"]["final"], "R$ 29,99");
        assert_eq!(item["price"]["discount"], 50);
        assert!(item["art"]["capsule"].as_str().unwrap().contains("w=300"));
        assert!(item["art"]["hero"].as_str().unwrap().contains("w=1920"));
    }

    #[test]
    fn adult_epic_items_are_filtered() {
        // Broad content tags also sit on mainstream games and must not hide
        // them; only unmistakable tag/title words block.
        let mut tagged = offer();
        tagged["tags"] = json!([{ "id": "2", "name": "Sexual Content", "groupName": "feature" }]);
        assert!(slim(&tagged).is_some());
        let mut hentai_tagged = offer();
        hentai_tagged["tags"] = json!([{ "id": "3", "name": "Hentai", "groupName": "feature" }]);
        assert!(slim(&hentai_tagged).is_none());
        let mut titled = offer();
        titled["title"] = json!("Hentai Puzzle");
        assert!(slim(&titled).is_none());
        assert!(slim(&offer()).is_some());
    }

    #[test]
    fn search_aliases_and_ranking() {
        assert_eq!(expand_alias("GTA V").as_deref(), Some("Grand Theft Auto V"));
        assert_eq!(expand_alias("gta").as_deref(), Some("Grand Theft Auto"));
        assert_eq!(expand_alias("FC 26").as_deref(), Some("EA SPORTS FC 26"));
        assert_eq!(expand_alias("fc"), None);
        assert_eq!(expand_alias("Hades II"), None);
        assert_eq!(title_match("Grand Theft Auto V", "Grand Theft Auto V"), 3);
        assert_eq!(title_match("Grand Theft Auto V", "Grand Theft Auto V: Premium Edition"), 2);
        let mut result = json!({ "items": [
            { "name": "Some Newer Game About Cars" },
            { "name": "Grand Theft Auto V: Premium Edition" },
            { "name": "Grand Theft Auto V" },
        ] });
        rank_search(&mut result, "GTA V", Some("Grand Theft Auto V"));
        assert_eq!(result["items"][0]["name"], "Grand Theft Auto V");
        assert_eq!(result["items"][1]["name"], "Grand Theft Auto V: Premium Edition");
    }

    #[test]
    fn free_promotions_are_detected() {
        let mut item = offer();
        item["promotions"] = json!({
            "promotionalOffers": [{ "promotionalOffers": [{ "discountSetting": { "discountPercentage": 0 } }] }],
            "upcomingPromotionalOffers": []
        });
        // No parseable dates: the old reading stands (listed = running).
        assert!(promo_window(&item, chrono_now_ms()).free_now);
        assert!(!promo_window(&offer(), chrono_now_ms()).free_now);
    }

    fn ms(s: &str) -> i64 {
        crate::metadata::parse_date_ms(s).expect("date")
    }

    fn promo_offer(start: &str, end: &str, pct: i64) -> Value {
        json!({
            "startDate": start, "endDate": end,
            "discountSetting": { "discountType": "PERCENTAGE", "discountPercentage": pct }
        })
    }

    #[test]
    fn current_free_window_carries_its_dates() {
        let now = ms("2026-12-20T12:00:00.000Z");
        let mut item = offer();
        item["promotions"] = json!({
            "promotionalOffers": [{ "promotionalOffers": [
                promo_offer("2026-12-18T16:00:00.000Z", "2026-12-25T16:00:00.000Z", 0)
            ] }],
            "upcomingPromotionalOffers": []
        });
        let tile = slim_at(&item, now).expect("tile");
        assert_eq!(tile["freeNow"], true);
        assert_eq!(tile["upcomingFree"], false);
        assert_eq!(tile["freeFrom"], ms("2026-12-18T16:00:00.000Z"));
        assert_eq!(tile["freeUntil"], ms("2026-12-25T16:00:00.000Z"));
        assert_eq!(tile["comingSoon"], false);
        assert_eq!(tile["mystery"], false);
        // An expired window is not free anymore.
        let after = ms("2026-12-26T12:00:00.000Z");
        let tile = slim_at(&item, after).expect("tile");
        assert_eq!(tile["freeNow"], false);
        assert_eq!(tile["upcomingFree"], false);
    }

    #[test]
    fn upcoming_mystery_game_is_not_coming_soon_or_free_yet() {
        let now = ms("2026-12-20T12:00:00.000Z");
        let mut item = offer();
        item["title"] = json!("Mystery Game");
        item["description"] = json!("Mystery Game");
        item["seller"] = json!({ "name": "Epic Dev Test Account" });
        item["effectiveDate"] = json!("2060-12-08T00:00:00.000Z");
        item["promotions"] = json!({
            "promotionalOffers": [],
            "upcomingPromotionalOffers": [{ "promotionalOffers": [
                promo_offer("2026-12-25T16:00:00.000Z", "2027-01-01T16:00:00.000Z", 0)
            ] }]
        });
        let tile = slim_at(&item, now).expect("tile");
        assert_eq!(tile["mystery"], true);
        assert_eq!(tile["freeNow"], false);
        assert_eq!(tile["upcomingFree"], true);
        assert_eq!(tile["freeFrom"], ms("2026-12-25T16:00:00.000Z"));
        assert_eq!(tile["freeUntil"], ms("2027-01-01T16:00:00.000Z"));
        assert_eq!(tile["comingSoon"], false);
        assert_eq!(tile["released"], Value::Null);
        assert_eq!(tile["developer"], "");
        assert_eq!(tile["short"], "");
    }

    #[test]
    fn placeholder_offer_is_sanitized() {
        // The revealed free game seen on the TV: real title, but the
        // placeholder's seller, 2060 date and title-only description.
        let now = ms("2026-12-20T12:00:00.000Z");
        let mut item = offer();
        item["seller"] = json!({ "name": "epic dev test account" });
        item["effectiveDate"] = json!("2060-12-08T00:00:00.000Z");
        item["description"] = json!("Example Game");
        let tile = slim_at(&item, now).expect("tile");
        assert_eq!(tile["mystery"], false);
        assert_eq!(tile["developer"], "");
        assert_eq!(tile["short"], "");
        assert_eq!(tile["released"], Value::Null);
        assert_eq!(tile["comingSoon"], false);
        assert!(offer_poor(&item, now));
        // A normal offer with a long description is not poor.
        let mut rich = offer();
        rich["longDescription"] = json!("A much longer description of the game.");
        assert!(!offer_poor(&rich, now));
        assert!(richer(&rich, &item));
    }

    #[test]
    fn free_now_game_with_absurd_date_is_not_coming_soon() {
        let now = ms("2026-12-20T12:00:00.000Z");
        let mut item = offer();
        item["effectiveDate"] = json!("2060-12-08T00:00:00.000Z");
        item["promotions"] = json!({
            "promotionalOffers": [{ "promotionalOffers": [
                promo_offer("2026-12-18T16:00:00.000Z", "2026-12-25T16:00:00.000Z", 0)
            ] }],
            "upcomingPromotionalOffers": []
        });
        let tile = slim_at(&item, now).expect("tile");
        assert_eq!(tile["freeNow"], true);
        assert_eq!(tile["comingSoon"], false);
        assert_eq!(tile["released"], Value::Null);
        assert_eq!(tile["freeUntil"], ms("2026-12-25T16:00:00.000Z"));
    }

    #[test]
    fn free_row_lists_current_then_upcoming_and_skips_sales() {
        let now = ms("2026-12-20T12:00:00.000Z");
        let mut current = offer();
        current["promotions"] = json!({
            "promotionalOffers": [{ "promotionalOffers": [
                promo_offer("2026-12-18T16:00:00.000Z", "2026-12-25T16:00:00.000Z", 0)
            ] }]
        });
        let mut mystery = offer();
        mystery["title"] = json!("Mystery Game");
        mystery["id"] = json!("mystery-id");
        mystery["productSlug"] = json!("mystery-game/home");
        mystery["catalogNs"] = json!({ "mappings": [{ "pageSlug": "mystery-game", "pageType": "productHome" }] });
        mystery["promotions"] = json!({
            "upcomingPromotionalOffers": [{ "promotionalOffers": [
                promo_offer("2026-12-25T16:00:00.000Z", "2027-01-01T16:00:00.000Z", 0)
            ] }]
        });
        let mut sale = offer();
        sale["title"] = json!("On Sale Game");
        sale["id"] = json!("sale-id");
        sale["productSlug"] = json!("on-sale-game/home");
        sale["catalogNs"] = json!({ "mappings": [{ "pageSlug": "on-sale-game", "pageType": "productHome" }] });
        sale["promotions"] = json!({
            "promotionalOffers": [{ "promotionalOffers": [
                promo_offer("2026-12-18T16:00:00.000Z", "2026-12-25T16:00:00.000Z", 50)
            ] }]
        });
        // Feed order puts the mystery first; the row must not.
        let items = select_free(&[mystery, sale, current], now);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["name"], "Example Game");
        assert_eq!(items[0]["freeNow"], true);
        assert_eq!(items[1]["name"], "Mystery Game");
        assert_eq!(items[1]["upcomingFree"], true);
        assert_eq!(items[1]["mystery"], true);
    }

    #[test]
    fn descriptions_are_cleaned_of_raw_markup() {
        let raw = "<!-textBlock--> <!-title--> Monster Truck Online <!-text--> Bring the noise.<br>Second line &amp; more. ![img](https://x/y.jpg) [Site](https://x)";
        let cleaned = clean_markup(raw);
        assert!(!cleaned.contains("<!-"), "{cleaned}");
        assert!(!cleaned.contains("]("), "{cleaned}");
        assert!(cleaned.contains("Monster Truck Online"), "{cleaned}");
        assert!(cleaned.contains("Second line & more."), "{cleaned}");
    }

    #[test]
    fn screenshots_exclude_gift_wrap_and_key_art() {
        let item = json!({ "keyImages": [
            { "type": "OfferImageWide", "url": "https://cdn/wide.jpg" },
            { "type": "DieselStoreFrontWide", "url": "https://cdn/wide.jpg" },
            { "type": "VaultClosed", "url": "https://cdn/gift.jpg" },
            { "type": "Screenshot", "url": "https://cdn/shot1.jpg" }
        ] });
        let shots = screenshots_of(&item);
        assert_eq!(shots.len(), 1);
        assert!(shots[0]["full"].as_str().unwrap().contains("shot1"));
    }
}
