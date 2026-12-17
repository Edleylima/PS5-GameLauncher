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

/// Current UTC time as an Epic ISO timestamp, for the effectiveDate bound
/// that keeps not-yet-released offers out of the deals row.
fn iso_now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    // Civil-from-days (Howard Hinnant), inverse of metadata::parse_date_ms.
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
            })
        }
        _ => Value::Null,
    }
}

/// Whether a promotions block has a currently-running 100%-off offer
/// (discountPercentage is the share of the price still paid: 0 = free).
fn free_now(item: &Value) -> bool {
    item["promotions"]["promotionalOffers"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|group| group["promotionalOffers"].as_array().into_iter().flatten())
        .any(|offer| offer["discountSetting"]["discountPercentage"].as_i64() == Some(0))
}

/// An item in the same shape the Steam store page uses (views/store.js), so
/// both stores share one UI. `appid` carries the Epic slug.
fn slim(item: &Value) -> Option<Value> {
    if adult_item(item) {
        return None;
    }
    let name = str_of(item, "title")?;
    let slug = slug_of(item)?;
    let tall = image_of(item, &["OfferImageTall", "DieselStoreFrontTall", "DieselGameBoxTall", "CodeRedemption_340x440", "Thumbnail"]);
    let wide = image_of(item, &["OfferImageWide", "DieselStoreFrontWide", "DieselGameBox", "VaultClosed", "Thumbnail"]);
    let logo = image_of(item, &["ProductLogo", "FranchiseLogo"]);
    let header = wide.as_deref().map(|u| resized(u, 616, 353));
    let released = str_of(item, "effectiveDate").and_then(crate::metadata::parse_date_ms);
    Some(json!({
        "appid": slug,
        "store": "epic",
        "epicId": item["id"],
        "epicNamespace": item["namespace"],
        "name": name,
        "type": 0,
        "price": price_of(item),
        "comingSoon": released.is_some_and(|d| d > chrono_now_ms()),
        "released": released,
        "releaseText": Value::Null,
        "releaseShow": Value::Null,
        "review": Value::Null,
        "short": item["description"].as_str().unwrap_or(""),
        "developer": item["seller"]["name"].as_str().unwrap_or(""),
        "publisher": "",
        "tags": [],
        "rating": Value::Null,
        "windows": true,
        "freeNow": free_now(item),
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
        if ["ProductLogo", "FranchiseLogo", "OfferImageTall", "DieselStoreFrontTall", "DieselGameBoxTall", "Thumbnail"]
            .contains(&kind)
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

async fn free_games() -> Result<Value, String> {
    let j = get_json(FREE_PROMOTIONS).await?;
    let elements = j["data"]["Catalog"]["searchStore"]["elements"].as_array();
    // Only offers that are free right now (the feed also carries ordinary
    // sales and upcoming promotions, which do not belong in this row).
    let current: Vec<Value> = elements
        .into_iter()
        .flatten()
        .filter(|item| {
            free_now(item)
                || (item["price"]["totalPrice"]["discountPrice"].as_i64() == Some(0)
                    && item["categories"].as_array().into_iter().flatten().any(|c| c["path"] == "freegames"))
        })
        .cloned()
        .collect();
    let items = slim_list(Some(&current));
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

/// One store list. `kind`: featured | free | deals | new | browse | search.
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
    let key = format!("{kind}|{start}|{count}|{keywords}|{sort}|{price}");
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
            "tag": "",
            "onSale": false,
            "sortBy": "releaseDate",
            "sortDir": "DESC",
            "withPrice": true,
        });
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
        "deals" => search_store(base(json!({ "onSale": true, "sortBy": "effectiveDate", "sortDir": "DESC", "effectiveDate": format!("[,{}]", iso_now()) }))).await?,
        "new" => search_store(base(json!({ "sortBy": "releaseDate", "sortDir": "DESC" }))).await?,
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
            // Browse: newest / name / deals / free, from the filter panel.
            let (sort_by, sort_dir, on_sale) = match (sort, price) {
                ("name", _) => ("title", "ASC", price == "sale"),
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
    let variables = json!({
        "sandboxId": namespace, "offerId": id, "locale": "pt-BR", "country": "BR",
    });
    let j = persisted("getCatalogOffer", &variables, OFFER_HASH).await?;
    let offer = &j["data"]["Catalog"]["catalogOffer"];
    if !offer.is_object() || adult_item(offer) {
        return Err("This game is hidden by the adult-content filter.".into());
    }
    let about = str_of(offer, "longDescription").or_else(|| str_of(offer, "description"));
    let result = json!({
        "item": slim(offer),
        "name": offer["title"],
        "free": price_of(offer)["free"] == true,
        "about": about,
        "short": offer["description"],
        "developers": [offer["seller"]["name"].clone()],
        "publishers": [],
        "genres": offer["tags"].as_array().map(|tags| {
            tags.iter().filter_map(|t| t["name"].as_str()).collect::<Vec<_>>().join(", ")
        }).unwrap_or_default(),
        "released": str_of(offer, "effectiveDate").map(|d| d.chars().take(10).collect::<String>()),
        "comingSoon": false,
        "features": offer["categories"].as_array().map(|cats| {
            cats.iter().filter_map(|c| c["path"].as_str()).filter(|p| !p.starts_with("games")).collect::<Vec<_>>().join(", ")
        }).unwrap_or_default(),
        "screenshots": screenshots_of(offer),
        "movies": [],
        "dlc": [],
        "editions": [],
    });
    store_cache(key, result.clone());
    Ok(result)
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
        assert!(free_now(&item));
        assert!(!free_now(&offer()));
    }
}
