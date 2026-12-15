//! SteamGridDB (port of main/sgdb.js): browsing in the artwork picker, and
//! the lookups behind the automatic artwork (metadata::sgdb_candidates).
//!
//! The user's own key comes first (Settings › Library › Artwork, or picked
//! up by the first-time setup from SteamGridDB's API page). Without one the
//! launcher uses its built-in access: a small Cloudflare Worker
//! (cloudflare/sgdb-proxy) that holds a key, so nobody has to make one.

use serde_json::{json, Value};
use std::{sync::LazyLock, time::Duration};

const API: &str = "https://www.steamgriddb.com/api/v2";

/// The built-in access: the Worker's address, without a trailing slash
/// (e.g. "https://ps5-launcher-sgdb.example.workers.dev"). Empty = none, and
/// SteamGridDB then needs the user's own key. PS5L_SGDB_PROXY overrides it.
const PROXY: &str = "https://ps5-launcher-sgdb.ps5gamelauncher.workers.dev";

/// One way to reach SteamGridDB.
enum Route {
    /// The user's own API key, straight to SteamGridDB.
    Key(String),
    /// The built-in Worker (its address).
    Proxy(String),
}

/// How the launcher gets to SteamGridDB: the routes to try, in order. The
/// user's own key goes first, but a key SteamGridDB rejects (wrong, old or
/// pasted from somewhere else) must not break all artwork when the
/// built-in access could serve it, so the Worker stays as a fallback.
pub struct Access {
    routes: Vec<Route>,
}

/// The user's key (None when there is none).
fn key_for(user_key: &str) -> Option<String> {
    let k = user_key.trim();
    (!k.is_empty()).then(|| k.to_string())
}

/// The built-in Worker's address, if this build has one.
pub fn proxy() -> Option<String> {
    static P: LazyLock<Option<String>> = LazyLock::new(|| {
        let env = std::env::var("PS5L_SGDB_PROXY").ok().filter(|v| !v.trim().is_empty());
        valid_proxy(env.as_deref().unwrap_or(PROXY))
    });
    P.clone()
}

fn valid_proxy(s: &str) -> Option<String> {
    let s = s.trim().trim_end_matches('/');
    let u = tauri::Url::parse(s).ok()?;
    let local = matches!(u.host_str(), Some("127.0.0.1" | "localhost"));
    let ok = (u.scheme() == "https" || (u.scheme() == "http" && local)) && u.username().is_empty() && u.password().is_none() && u.query().is_none() && u.fragment().is_none();
    ok.then(|| s.to_string())
}

/// The user's key first with the built-in access behind it, else just the
/// built-in access (None: neither).
pub fn access(user_key: &str) -> Option<Access> {
    let mut routes = Vec::new();
    if let Some(key) = key_for(user_key) {
        routes.push(Route::Key(key));
    }
    if let Some(proxy) = proxy() {
        routes.push(Route::Proxy(proxy));
    }
    (!routes.is_empty()).then_some(Access { routes })
}

fn type_for(kind: &str) -> Result<&'static str, String> {
    match kind {
        "grid" | "capsule" => Ok("grids"),
        "hero" | "background" => Ok("heroes"),
        "logo" => Ok("logos"),
        _ => Err("Unsupported artwork type.".into()),
    }
}

fn asset_url(v: &Value) -> Option<String> {
    let u = tauri::Url::parse(v.as_str()?).ok()?;
    let host = u.host_str()?.to_lowercase();
    let cdn = host.strip_prefix("cdn").and_then(|r| r.strip_suffix(".steamgriddb.com")).is_some_and(|d| d.chars().all(|c| c.is_ascii_digit()));
    (u.scheme() == "https" && cdn && u.username().is_empty() && u.password().is_none()).then(|| u.to_string())
}

fn positive_id(v: &Value) -> Result<i64, String> {
    let n = crate::util::num(v);
    if n.fract() != 0.0 || n <= 0.0 || n > 9007199254740991.0 || !(v.is_number() || v.is_string()) {
        return Err("Invalid SteamGridDB ID.".into());
    }
    Ok(n as i64)
}

const LOAD_FAILED: &str = "SteamGridDB could not load this item. Please try again.";
const KEY_REJECTED: &str = "SteamGridDB rejected the API key. Check or paste it again in Settings › Library › Artwork › SteamGridDB API Key. Artwork from Steam and other sources still works.";
const PROXY_DOWN: &str = "The launcher’s SteamGridDB access isn’t working right now. Try again later, or add your own API key in Settings › Library › Artwork.";

/// GET an API endpoint ("/games/steam/620"); its `data` on success. `retries`:
/// how often to wait and try again when SteamGridDB (or the Worker's limit)
/// says it's busy. Background work waits longer than the picker does.
/// A rejected key, an unreachable route or an exhausted rate limit falls
/// through to the next route instead of failing the whole lookup.
pub async fn get(access: &Access, endpoint: &str, retries: u32) -> Result<Value, String> {
    let mut last_err = LOAD_FAILED.to_string();
    for route in &access.routes {
        match get_route(route, endpoint, retries).await {
            Ok(data) => return Ok(data),
            // The key being wrong is the one error the user can fix, so it
            // outranks a fallback route failing for its own reasons.
            Err((true, e)) => {
                if e != KEY_REJECTED && last_err == KEY_REJECTED {
                    // keep KEY_REJECTED
                } else {
                    last_err = e;
                }
            }
            Err((false, e)) => return Err(e),
        }
    }
    Err(last_err)
}

/// One route's answer; the bool says whether another route may still work
/// (rejected key, busy, unreachable) or the answer is final (not found).
async fn get_route(route: &Route, endpoint: &str, retries: u32) -> Result<Value, (bool, String)> {
    let mut attempt = 0;
    loop {
        let req = match route {
            Route::Key(key) => crate::metadata::client().get(format!("{API}{endpoint}")).bearer_auth(key.trim()),
            Route::Proxy(base) => crate::metadata::client().get(format!("{base}/api/v2{endpoint}")),
        };
        let res = match req.timeout(Duration::from_secs(20)).send().await {
            Ok(res) => res,
            Err(_) => return Err((true, "Could not reach SteamGridDB. Check your connection and try again.".into())),
        };
        let status = res.status().as_u16();
        if status == 429 && attempt < retries {
            attempt += 1;
            let after = res.headers().get(reqwest::header::RETRY_AFTER).and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok()).unwrap_or(5);
            let cap = if retries > 1 { 20 } else { 4 };
            tokio::time::sleep(Duration::from_secs(after.clamp(1, cap))).await;
            continue;
        }
        match (route, status) {
            (Route::Key(_), 401 | 403) => return Err((true, KEY_REJECTED.into())),
            (Route::Proxy(_), 401 | 403 | 502 | 503) => return Err((true, PROXY_DOWN.into())),
            (_, 429) => return Err((true, "SteamGridDB is busy. Please wait a moment and try again.".into())),
            (_, s) if !(200..300).contains(&s) => return Err((false, LOAD_FAILED.into())),
            _ => {}
        }
        let j: Value = res.json().await.map_err(|_| (false, LOAD_FAILED.to_string()))?;
        if !crate::util::truthy(&j["success"]) {
            return Err((false, LOAD_FAILED.into()));
        }
        return Ok(j["data"].clone());
    }
}

/// For the picker: the user's key or the built-in access, one short retry.
async fn request(user_key: &str, endpoint: &str) -> Result<Value, String> {
    let Some(access) = access(user_key) else {
        return Err("Add a SteamGridDB API key in Settings › Library › Artwork › SteamGridDB API Key first.".into());
    };
    get(&access, endpoint, 1).await
}

pub async fn search(key: &str, term: &str) -> Result<Value, String> {
    let term: String = term.trim().chars().take(200).collect();
    if term.is_empty() {
        return Ok(json!([]));
    }
    let data = request(key, &format!("/search/autocomplete/{}", crate::util::encode_uri_component(&term))).await?;
    Ok(Value::Array(data.as_array().into_iter().flatten().map(|g| json!({ "id": g["id"], "name": g["name"] })).collect()))
}

pub async fn list(key: &str, game_id: &Value, kind: &str, page: &Value) -> Result<Value, String> {
    let ty = type_for(kind)?;
    let page = match page {
        Value::Null => 0,
        v => match v.as_i64() {
            Some(p) if p >= 0 && v.as_f64() == Some(p as f64) => p,
            _ => return Err("Invalid artwork page.".into()),
        },
    };
    let dimensions = match kind {
        "grid" => "&dimensions=512x512,1024x1024",
        "capsule" => "&dimensions=600x900",
        "hero" => "&dimensions=3840x1240,1920x620,1600x650",
        // Backgrounds take every size (the fit options handle the rest):
        // the narrow hero sizes left older games with two or three.
        _ => "",
    };
    // Clean art only in the picker too (living-room TV).
    let id = positive_id(game_id)?;
    let data = request(
        key,
        &format!("/{ty}/game/{id}?types=static&nsfw=false&humor=false&epilepsy=false&page={page}{dimensions}"),
    )
    .await?;
    let mut owned: Vec<Value> = data.as_array().cloned().unwrap_or_default();
    for a in &mut owned {
        a["kind"] = json!(if kind == "background" { "hero" } else { kind });
    }
    if kind == "background" {
        // Wide grids are background art too; together they give older
        // games a real choice instead of a handful of heroes.
        if let Ok(grids) = request(
            key,
            &format!("/grids/game/{id}?types=static&nsfw=false&humor=false&epilepsy=false&page={page}&dimensions=920x430,460x215"),
        )
        .await
        {
            for mut a in grids.as_array().cloned().unwrap_or_default() {
                a["kind"] = json!("grid");
                owned.push(a);
            }
        }
    }
    let mut assets: Vec<&Value> = owned
        .iter()
        .filter(|a| a["nsfw"] != true && a["humor"] != true)
        .collect();
    // Best-loved first within the page, so the pretty art is up front
    // instead of whatever was uploaded most recently.
    assets.sort_by_key(|a| (std::cmp::Reverse(a["score"].as_i64().unwrap_or(0)), std::cmp::Reverse(a["width"].as_i64().unwrap_or(0))));
    Ok(Value::Array(
        assets
            .into_iter()
            .filter_map(|a| {
                let url = asset_url(&a["url"])?;
                Some(json!({
                    "id": a["id"], "kind": a["kind"], "url": url, "thumb": asset_url(&a["thumb"]).unwrap_or_else(|| url.clone()),
                    "width": a["width"], "height": a["height"],
                    "author": a["author"]["name"].as_str().filter(|n| !n.is_empty()).unwrap_or("Unknown artist"),
                }))
            })
            .collect(),
    ))
}

pub async fn artwork(key: &str, kind: &str, id: &Value) -> Result<String, String> {
    let data = request(key, &format!("/{}/{}", type_for(kind)?, positive_id(id)?)).await?;
    asset_url(&data["url"]).ok_or_else(|| "This artwork is unavailable. Choose another image.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxy_addresses() {
        assert_eq!(valid_proxy("https://a.example.workers.dev/").as_deref(), Some("https://a.example.workers.dev"));
        assert_eq!(valid_proxy("http://127.0.0.1:8787").as_deref(), Some("http://127.0.0.1:8787"));
        assert_eq!(valid_proxy("http://a.example.workers.dev"), None);
        assert_eq!(valid_proxy("https://u:p@a.example"), None);
        assert_eq!(valid_proxy("https://a.example/?x=1"), None);
        assert_eq!(valid_proxy(""), None);
    }

    #[test]
    fn own_key_goes_first_with_builtin_behind_it() {
        let access = access(" abc ").expect("access");
        assert!(matches!(&access.routes[0], Route::Key(k) if k == "abc"));
        // This build ships the built-in Worker, so a rejected key can fall
        // through to it instead of breaking all SteamGridDB artwork.
        assert!(matches!(access.routes.get(1), Some(Route::Proxy(_))));
        let builtin_only = access("").expect("builtin access");
        assert!(matches!(&builtin_only.routes[0], Route::Proxy(_)));
    }
}
