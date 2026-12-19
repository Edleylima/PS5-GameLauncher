// The Steam Store screen's data (renderer/js/views/store.js), from Steam's
// public store web API: no key, no sign-in, nothing of the user's sent but the
// language and the PC's region (Windows' Geo setting) for the prices.
// (The Rust build's src-tauri/src/steamstore.rs does the same.)
//
// Pictures aren't fetched here or saved anywhere: the page streams them from
// Steam's CDN (the browser's own HTTP cache only), so browsing the store doesn't
// fill the artwork folder. Buying is Steam's: the page hands the game to the
// Steam client's store page.
//
//  - IStoreQueryService/Query: lists (top sellers, deals, by tag…), with items
//  - IStoreQueryService/SearchSuggestions: search, with items
//  - IStoreBrowseService/GetItems: items by app id
//  - IStoreService/GetTagList: tag names in the language
//  - store.steampowered.com/api/appdetails: a game's page (editions, about…)
//  - store.steampowered.com/api/featured: the store's featured games

const { execFile } = require('child_process');

const ASSETS = 'https://shared.akamai.steamstatic.com/store_item_assets/';
const TTL = 10 * 60 * 1000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) PS5GameLauncher/1.0';

const cache = new Map();

/** The store's region: Windows' (Settings › Time & language › Region), else the US. */
let region = null;
function country() {
  if (!region) {
    region = new Promise((resolve) => {
      execFile('reg', ['query', 'HKCU\\Control Panel\\International\\Geo', '/v', 'Name'], { windowsHide: true }, (err, stdout) => {
        const m = !err && stdout && stdout.match(/REG_\w+\s+([A-Za-z]{2})\s*$/m);
        resolve(m ? m[1].toUpperCase() : 'US');
      });
    });
  }
  return region;
}

/** Steam's language name, as the page sends it (english, german…). */
const lang = (l) => (typeof l === 'string' && l && l.length < 24 && /^[a-z_]+$/.test(l) ? l : 'english');

// Try Again / Refresh Store (views/store.js): list queries carry
// `refresh: true`, language-only calls a "!refresh" suffix. Either way the
// cached answers are dropped first, so the reload really asks Steam again.
// The suffix is stripped here and never reaches Steam. (Mirror of
// steamstore.rs.)
const refreshLang = (l) => {
  const s = typeof l === 'string' && l.endsWith('!refresh') ? l.slice(0, -'!refresh'.length) : null;
  if (s !== null) cache.clear();
  return s !== null ? s : l;
};

async function get(url, ttl = TTL) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Steam answered ${res.status}`);
  const value = await res.json();
  if (cache.size > 400) for (const [k, v] of cache) if (Date.now() - v.at >= ttl) cache.delete(k);
  cache.set(url, { at: Date.now(), value });
  return value;
}

async function context(l) {
  return { language: lang(l), country_code: await country() };
}

/** What a tile needs (full: what the game's page needs too). */
const dataRequest = (full) => ({
  include_assets: true,
  include_basic_info: true,
  include_release: true,
  include_all_purchase_options: true,
  include_reviews: true,
  include_platforms: true,
  include_ratings: full,
  include_screenshots: full,
  include_trailers: full,
  include_tag_count: full ? 12 : 4,
});

const apiUrl = (method, input) => `https://api.steampowered.com/${method}/v1/?input_json=${encodeURIComponent(JSON.stringify(input))}`;

const str = (v) => (typeof v === 'string' && v ? v : null);

/** An item as the page uses it: name, art (Steam CDN URLs), price, rating. */
const adultTitle = (name) => /hentai|porn|nsfw|xxx|adult only/i.test(String(name || ''));
function adultItem(item) {
  const desc = [...(item.content_descriptorids || []), ...((item.content_descriptors && item.content_descriptors.ids) || [])];
  return desc.some((id) => id === 3 || id === 4) || (item.tagids || []).includes(9130) || adultTitle(item.name);
}

function slim(item) {
  if (!item || typeof item.appid !== 'number' || (item.success != null && item.success !== 1)) return null;
  if (adultItem(item)) return null;
  const name = str(item.name);
  if (!name) return null;
  const appid = item.appid;
  const a = item.assets || {};
  const fmt = str(a.asset_url_format) || `steam/apps/${appid}/\${FILENAME}`;
  const u = (k) => (str(a[k]) ? ASSETS + fmt.replace('${FILENAME}', a[k]) : null);
  const plain = (f) => `${ASSETS}steam/apps/${appid}/${f}`;
  const b = item.best_purchase_option || {};
  let price = null;
  if (item.is_free) price = { free: true };
  else if (str(b.formatted_final_price)) {
    const pct = b.discount_pct || 0;
    const end = b.active_discounts && b.active_discounts[0] && b.active_discounts[0].discount_end_date;
    price = {
      final: b.formatted_final_price,
      original: pct > 0 ? str(b.formatted_original_price) : null,
      discount: pct > 0 && !b.hide_discount_pct_for_compliance ? pct : 0,
      ends: end ? end * 1000 : null,
    };
  }
  const r = item.release || {};
  const rev = (item.reviews && item.reviews.summary_filtered) || {};
  const bi = item.basic_info || {};
  const names = (k) => (Array.isArray(bi[k]) ? bi[k].map((x) => x && x.name).filter(Boolean).join(', ') : '');
  const rating = item.game_rating;
  const shots = item.screenshots && item.screenshots.all_ages_screenshots;
  return {
    appid: String(appid),
    name,
    // 0 game, 1 software, 4 DLC, 6 music…
    type: item.type || 0,
    price,
    comingSoon: r.is_coming_soon === true || typeof r.coming_soon_display === 'string',
    released: r.steam_release_date > 0 ? r.steam_release_date * 1000 : null,
    // The developer's own words ("Coming soon", "To be announced"), else how to
    // show the planned date: date_full, date_month, date_quarter, date_year, text_comingsoon, text_tba.
    releaseText: str(r.custom_release_date_message),
    releaseShow: str(r.coming_soon_display),
    review: rev.review_count > 0 ? { label: rev.review_score_label, percent: rev.percent_positive, count: rev.review_count, score: rev.review_score } : null,
    short: bi.short_description || '',
    developer: names('developers'),
    publisher: names('publishers'),
    tags: item.tagids || null,
    rating: rating && typeof rating === 'object' ? { rating: rating.rating, image: str(rating.image_url) ? `https://store.akamai.steamstatic.com/${rating.image_url}` : null } : null,
    windows: !(item.platforms && item.platforms.windows === false),
    art: {
      capsule: u('library_capsule') || plain('library_600x900.jpg'),
      capsule2x: u('library_capsule_2x'),
      hasCapsule: typeof a.library_capsule === 'string',
      header: u('header') || plain('header.jpg'),
      main: u('main_capsule'),
      hero: u('library_hero') || plain('library_hero.jpg'),
      hero2x: u('library_hero_2x'),
      hasHero: typeof a.library_hero === 'string',
      logo: plain('logo.png'),
      background: u('raw_page_background') || u('page_background'),
    },
    screenshots: Array.isArray(shots)
      ? shots
          .slice(0, 12)
          .map((s) => s && s.filename)
          .filter(Boolean)
          .map((f) => ({ full: ASSETS + f, thumb: ASSETS + f.replace('.jpg', '.600x338.jpg') }))
      : null,
    editions: Array.isArray(item.purchase_options)
      ? item.purchase_options
          .filter((o) => o.package_group === 'default' || o.is_edition === true)
          .map((o) => ({
            packageid: o.packageid,
            bundleid: o.bundleid,
            name: o.purchase_option_name,
            final: o.formatted_final_price,
            original: o.formatted_original_price,
            discount: o.hide_discount_pct_for_compliance ? 0 : o.discount_pct,
          }))
      : null,
  };
}

const slimList = (items) => (Array.isArray(items) ? items.map(slim).filter(Boolean) : []);

/** A list: { start, count, sort, filters } as IStoreQueryService takes them. */
async function query(q = {}, l) {
  if (q && q.refresh) cache.clear();
  const filters = { ...(q.filters && typeof q.filters === 'object' ? q.filters : {}) };
  if (!filters.type_filters) filters.type_filters = { include_games: true };
  const input = {
    query: { start: Math.max(0, q.start | 0), count: Math.min(100, q.count > 0 ? q.count | 0 : 24), sort: q.sort > 0 ? q.sort | 0 : 10, filters },
    context: await context(l),
    data_request: dataRequest(false),
  };
  const j = await get(apiUrl('IStoreQueryService/Query', input));
  const r = j.response || {};
  return { total: (r.metadata && r.metadata.total_matching_records) || 0, items: slimList(r.store_items) };
}

/** Items by app id, in that order (ones Steam doesn't know are left out). */
async function items(appids, l) {
  const ids = (Array.isArray(appids) ? appids : []).map((a) => parseInt(a, 10)).filter((a) => a > 0);
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const input = { ids: chunk.map((appid) => ({ appid })), context: await context(l), data_request: dataRequest(false) };
    const j = await get(apiUrl('IStoreBrowseService/GetItems', input));
    const got = new Map(slimList(j.response && j.response.store_items).map((it) => [it.appid, it]));
    for (const a of chunk) if (got.has(String(a))) out.push(got.get(String(a)));
  }
  return { items: out };
}

/** The store's featured games (its front page's big carousel). */
async function featured(l) {
  l = refreshLang(l);
  const j = await get(`https://store.steampowered.com/api/featured/?cc=${await country()}&l=${lang(l)}`);
  const ids = [];
  for (const k of ['large_capsules', 'featured_win']) for (const it of j[k] || []) if (it && it.id && !ids.includes(String(it.id))) ids.push(String(it.id));
  return items(ids, l);
}

async function search(term, l) {
  l = refreshLang(l);
  term = String(term || '').trim();
  if (!term) return { items: [] };
  const input = { search_term: term, max_results: 30, context: await context(l), data_request: dataRequest(false), use_spellcheck: true };
  const j = await get(apiUrl('IStoreQueryService/SearchSuggestions', input));
  return { items: slimList(j.response && j.response.store_items) };
}

/** Tag ids and their names in the language. */
async function tags(l) {
  l = refreshLang(l);
  const j = await get(`https://api.steampowered.com/IStoreService/GetTagList/v1/?language=${lang(l)}`, 24 * 3600 * 1000);
  return (j.response && j.response.tags) || [];
}

/* ------------------------------------------------------------------ */
/* A game's page                                                       */
/* ------------------------------------------------------------------ */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ', trade: '™', reg: '®', copy: '©', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (ENTITIES[e] != null) return ENTITIES[e];
    const n = e[0] === '#' ? (e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : NaN;
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

/**
 * Steam's HTML as plain text: paragraphs and list items on their own lines,
 * headings marked with a leading "# ", everything else (images, videos,
 * links) dropped. The page shows it as text, never as HTML.
 */
function htmlText(html) {
  const out = String(html || '').replace(/<([^>]*)>/g, (_m, inner) => {
    const tag = inner.trim().toLowerCase();
    const closing = tag.startsWith('/');
    const name = (tag.replace(/^\//, '').match(/^[a-z0-9]+/) || [''])[0];
    if (name === 'br') return '\n';
    if (name === 'p' || name === 'div' || name === 'ul' || name === 'ol') return '\n\n';
    if (name === 'li' && !closing) return '\n• ';
    if (/^h[1-5]$/.test(name)) return closing ? '\n' : '\n\n# ';
    return '';
  });
  // Tidy the lines: no trailing spaces, at most one empty line in a row.
  const lines = [];
  for (const line of decodeEntities(out).split(/\r?\n/)) {
    const l = line.split(/\s+/).filter(Boolean).join(' ');
    if (!l && (!lines.length || !lines[lines.length - 1])) continue;
    if (l === '#' || l === '•') continue;
    lines.push(l);
  }
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines.join('\n');
}

/**
 * Everything the game's page shows: the item (art, price, rating), the
 * editions with their prices, about, details, requirements, add-ons.
 */
const httpsUrl = (u) => (typeof u === 'string' && u.startsWith('https://') && u.length < 2048 ? u : null);
function moviesOf(d) {
  // Steam's modern answer: HLS/DASH manifests, usually no direct mp4/webm.
  return (Array.isArray(d && d.movies) ? d.movies : [])
    .map((m) => {
      const mp4 = httpsUrl(m && m.mp4 && (m.mp4['480'] || m.mp4.max));
      const webm = httpsUrl(m && m.webm && (m.webm['480'] || m.webm.max));
      const hls = httpsUrl(m && m.hls_h264);
      const dash = httpsUrl(m && m.dash_h264);
      if (!mp4 && !webm && !hls && !dash) return null;
      return { id: m.id, name: m.name || 'Trailer', thumbnail: httpsUrl(m.thumbnail), highlight: m.highlight === true, mp4, webm, hls, dash };
    })
    .filter(Boolean)
    .slice(0, 8)
    .sort((a, b) => Number(b.highlight) - Number(a.highlight));
}

async function app(appid, l) {
  l = refreshLang(l);
  appid = String(appid || '');
  if (!/^\d+$/.test(appid)) throw new Error('Not a Steam app id.');
  const input = { ids: [{ appid: Number(appid) }], context: await context(l), data_request: dataRequest(true) };
  const [browse, details] = await Promise.allSettled([get(apiUrl('IStoreBrowseService/GetItems', input)), get(`https://store.steampowered.com/api/appdetails?appids=${appid}&cc=${await country()}&l=${lang(l)}`)]);
  const first = browse.status === 'fulfilled' && browse.value.response && browse.value.response.store_items && browse.value.response.store_items[0];
  const item = first ? slim(first) : null;
  const d = (details.status === 'fulfilled' && details.value[appid] && details.value[appid].data) || null;
  // Both sources failing: surface the real (transient) error so the page
  // can retry, instead of claiming the game isn't in the store.
  if (!item && !d && browse.status === 'rejected' && details.status === 'rejected') throw browse.reason;
  if (!item && !d) throw new Error('This game isn’t in the Steam Store.');
  const D = d || {};
  const text = (k) => (typeof D[k] === 'string' ? htmlText(D[k]) || null : null);
  const req = (k) => (D.pc_requirements && typeof D.pc_requirements[k] === 'string' ? htmlText(D.pc_requirements[k]) || null : null);
  // Editions and their prices, as Steam offers them for this region.
  const editions = [];
  for (const g of D.package_groups || []) {
    if (g.name !== 'default') continue;
    for (const s of g.subs || []) {
      editions.push({
        packageid: s.packageid,
        text: typeof s.option_text === 'string' ? htmlText(s.option_text) : '',
        description: typeof s.option_description === 'string' ? htmlText(s.option_description) : '',
        savings: s.percent_savings,
        free: s.is_free_license === true || s.can_get_free_license === '1',
      });
    }
  }
  const list = (k, f) => (Array.isArray(D[k]) ? D[k].map((x) => x && x[f]).filter((x) => typeof x === 'string').join(', ') : '');
  return {
    appid,
    item,
    name: D.name,
    type: D.type,
    free: D.is_free === true,
    about: [text('about_the_game'), text('detailed_description')].filter(Boolean).sort((a, b) => b.length - a.length)[0] || null,
    short: text('short_description'),
    languages: text('supported_languages'),
    minimum: req('minimum'),
    recommended: req('recommended'),
    legal: text('legal_notice'),
    developers: D.developers,
    publishers: D.publishers,
    genres: list('genres', 'description'),
    features: list('categories', 'description'),
    released: D.release_date && D.release_date.date,
    comingSoon: !!(D.release_date && D.release_date.coming_soon === true),
    metacritic: D.metacritic && D.metacritic.score,
    controller: D.controller_support,
    dlc: D.dlc,
    editions,
    requiredAge: D.required_age,
    achievements: D.achievements && D.achievements.total,
    movies: moviesOf(D),
    screenshots: (Array.isArray(D.screenshots) ? D.screenshots : []).slice(0, 12)
      .map((shot) => ({ full: httpsUrl(shot && shot.path_full), thumb: httpsUrl(shot && shot.path_thumbnail) }))
      .filter((shot) => shot.full)
      .map((shot) => ({ full: shot.full, thumb: shot.thumb || shot.full })),
    review: item ? item.review : null,
    rating: item ? item.rating : null,
    tagIds: item ? item.tags : null,
    price: D.price_overview || null,
  };
}


function newsCandidates(items) {
  const out = [];
  for (const it of items || []) {
    if (!it || !it.appid || out.some((x) => x.appid === it.appid)) continue;
    if ((it.type || 0) !== 0) continue;
    const reviews = (it.review && it.review.count) || 0;
    if (reviews > 0 && reviews < 5000) continue;
    out.push(it);
    if (out.length >= 12) break;
  }
  return out;
}

function cleanNewsText(raw) {
  let text = String(raw || '');
  for (const token of ['{STEAM_CLAN_LOC_IMAGE}', '{STEAM_CLAN_IMAGE}', '{STEAM_CLAN_LOC_VIDEO}']) {
    text = text.split(token).map((part, i) => (i === 0 ? part : part.replace(/^\S+/, ' '))).join('');
  }
  text = text.replace(/\[(img|video)\][\s\S]*?\[\/\1\]/gi, ' ').replace(/\[(br|p|\/p)\]/gi, '\n').replace(/\[[^\]]*\]/g, '');
  const cleaned = htmlText(text);
  return cleaned.length > 900 ? cleaned.slice(0, 900) + '…' : cleaned;
}

// ISteamNews has no language parameter (announcements come back in
// whatever language the publisher posted, almost always English), so a
// non-English launcher translates title and summary itself through the
// free, keyless endpoint the Translate web page uses, cached like every
// other store answer. An item that cannot be translated is dropped,
// never shown in English.
const NEWS_TARGETS = { brazilian: 'pt', german: 'de', french: 'fr', spanish: 'es', russian: 'ru', vietnamese: 'vi', schinese: 'zh-CN' };
function looksLocalised(text, target) {
  if (target !== 'pt') return false;
  const lower = ` ${String(text || '').toLowerCase()} `;
  const accented = [...lower].filter((c) => 'áàâãéêíóôõúç'.includes(c)).length;
  return accented >= 2 && [' de ', ' do ', ' da ', ' para ', ' com ', ' uma ', ' jogo', ' atualização', ' novo', ' nova'].some((w) => lower.includes(w));
}
async function translateNews(text, target) {
  const clean = String(text || '').trim();
  if (!clean) return '';
  if (looksLocalised(clean, target)) return clean;
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${target}&dt=t&q=${encodeURIComponent(clean)}`;
  // One retry after a wait: the free endpoint rate-limits bursts
  // with 429, and a single spaced retry usually lands (V43).
  let v = await get(url, 30 * 60 * 1000).catch(() => null);
  if (!v) {
    await new Promise((r) => setTimeout(r, 1800));
    v = await get(url, 30 * 60 * 1000).catch(() => null);
  }
  const joined = ((v && v[0]) || []).map((seg) => (seg && seg[0]) || '').join('').trim();
  return joined || null;
}

/** Real news about games in general (ISteamNews, no key), newest first. */
async function gameNews(l) {
  // "Press to try again" is a real reload (V43), mirror of steamstore.rs.
  l = refreshLang(l);
  const top = await query({ start: 0, count: 40, sort: 10 }, l);
  const candidates = newsCandidates(top.items);
  const perGame = await Promise.all(candidates.map(async (game) => {
    const url = `https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${game.appid}&count=2&maxlength=900&feeds=steam_community_announcements&format=json`;
    const news = await get(url, 30 * 60 * 1000).catch(() => null);
    return ((news && news.appnews && news.appnews.newsitems) || [])
      .filter((n) => n && n.title && n.date > 0 && !adultTitle(n.title))
      .map((n) => ({
        id: n.gid || '',
        appid: game.appid,
        game: game.name,
        art: game.art,
        title: String(n.title).trim(),
        summary: cleanNewsText(n.contents),
        date: n.date * 1000,
        url: httpsUrl(n.url),
        author: n.author || '',
      }));
  }));
  const seen = new Set();
  let items = perGame.flat()
    .sort((a, b) => b.date - a.date)
    .filter((n) => {
      const key = `${n.appid}|${n.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 12);
  const target = NEWS_TARGETS[lang(l)];
  if (target) {
    // Small sequential batches, never all at once (V43): twenty
    // simultaneous requests tripped the free endpoint's rate limit
    // (429), every item dropped, and each retry re-fired the burst.
    // Four items ride one request under numbered markers; a failed
    // batch drops only its own items.
    const translated = [];
    for (let i = 0; i < items.length; i += 4) {
      const batch = items.slice(i, i + 4);
      const joined = await translateNews(batch.map((n) => `${n.title}\n@@@\n${n.summary}`).join('\n@@@ITEM@@@\n'), target);
      const parts = joined ? joined.split('@@@ITEM@@@') : [];
      if (parts.length === batch.length) {
        batch.forEach((n, j) => {
          const [title, summary] = parts[j].split('@@@');
          if (title && summary !== undefined) translated.push({ ...n, title: title.trim(), summary: summary.trim() });
        });
      } else if (joined) {
        // The batch markers did not survive: one item at a time,
        // still sequential, rather than losing the batch.
        for (const n of batch) {
          const one = await translateNews(`${n.title}\n@@@\n${n.summary}`, target);
          const [title, summary] = one ? one.split('@@@') : [];
          if (title && summary !== undefined) translated.push({ ...n, title: title.trim(), summary: summary.trim() });
          await new Promise((r) => setTimeout(r, 350));
        }
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    items = translated;
  }
  return { items };
}

module.exports = { query, items, featured, search, tags, app, htmlText, moviesOf, gameNews, newsCandidates, cleanNewsText, looksLocalised, NEWS_TARGETS };
