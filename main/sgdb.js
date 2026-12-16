// Interactive SteamGridDB browsing. Credentials stay in the main process.
// The key is the user's own (Settings › Library › Artwork, or picked up by the
// first-time setup from SteamGridDB's API page).

const API = 'https://www.steamgriddb.com/api/v2';

/** The user's key ('' when there is none). */
function keyFor(userKey) {
  return (typeof userKey === 'string' && userKey.trim()) || '';
}
const TYPES = { grid: 'grids', capsule: 'grids', hero: 'heroes', background: 'heroes', logo: 'logos' };

function assetUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && /^cdn\d*\.steamgriddb\.com$/i.test(u.hostname) && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

function positiveId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid SteamGridDB ID.');
  return id;
}

function typeFor(kind) {
  if (!Object.hasOwn(TYPES, kind)) throw new Error('Unsupported artwork type.');
  return TYPES[kind];
}

async function request(key, endpoint) {
  key = keyFor(key);
  if (!key) throw new Error('Add a SteamGridDB API key in Settings first.');
  let response;
  try {
    response = await fetch(API + endpoint, {
      headers: { Authorization: `Bearer ${key.trim()}` },
      signal: AbortSignal.timeout(20000),
    });
  } catch { throw new Error('Could not reach SteamGridDB. Check your connection and try again.'); }
  if (response.status === 401 || response.status === 403) throw new Error('SteamGridDB rejected the API key. Check it in Settings.');
  if (response.status === 429) throw new Error('SteamGridDB is busy. Please wait a moment and try again.');
  if (!response.ok) throw new Error('SteamGridDB could not load this item. Please try again.');
  const json = await response.json();
  if (!json.success) throw new Error('SteamGridDB could not load this item. Please try again.');
  return json.data;
}

// Smarter search (mirrored in sgdb.rs): "gta 5" must find Grand Theft
// Auto V, not a pile of mods. The term is expanded (known abbreviations,
// numbers to roman numerals) and every variant is asked; results merge,
// dedupe and rank exact/main games first, mods and fangames last.
const ALIASES = {
  gta: 'grand theft auto', cod: 'call of duty', rdr: 'red dead redemption',
  tlou: 'the last of us', gow: 'god of war', nfs: 'need for speed',
  ff: 'final fantasy', mk: 'mortal kombat', sf: 'street fighter',
  cs: 'counter strike', lol: 'league of legends', wow: 'world of warcraft',
  dbd: 'dead by daylight', ow: 'overwatch', re: 'resident evil',
  ac: 'assassins creed', dmc: 'devil may cry', kh: 'kingdom hearts',
  botw: 'breath of the wild', totk: 'tears of the kingdom',
};
const ROMAN = { 1: 'i', 2: 'ii', 3: 'iii', 4: 'iv', 5: 'v', 6: 'vi', 7: 'vii', 8: 'viii', 9: 'ix', 10: 'x', 11: 'xi', 12: 'xii', 13: 'xiii', 14: 'xiv', 15: 'xv', 16: 'xvi' };

function normalize(value) {
  return String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}

function expandTerm(term, roman = false) {
  return normalize(term).split(' ').filter(Boolean)
    .map(w => ALIASES[w] || (roman && ROMAN[w]) || w).join(' ');
}

function searchTerms(term) {
  const out = [];
  for (const variant of [term, expandTerm(term), expandTerm(term, true), expandTerm(term, true).replace(/^grand theft auto/, 'gta')]) {
    const clean = String(variant || '').trim();
    if (clean && !out.some(v => normalize(v) === normalize(clean))) out.push(clean);
  }
  return out.slice(0, 4);
}

function rankScore(name, queries, verified, order) {
  const n = normalize(name);
  const words = new Set(n.split(' '));
  let best = 0;
  for (const q of queries) {
    const tokens = q.split(' ').filter(Boolean);
    let score = tokens.filter(w => words.has(w)).length * 80;
    if (tokens.length && tokens.every(w => words.has(w))) score += 500;
    if (n === q) score += 1000;
    else if (n.startsWith(q)) score += 700;
    best = Math.max(best, score);
  }
  best -= Math.max(0, words.size - 4) * 8;
  if (verified) best += 120;
  if (/\b(mod|fangame|fan game|unofficial|fan-made|fanmade)\b/.test(n) || /\(mod\)/.test(String(name).toLowerCase())) best -= 350;
  return best - Math.min(order, 20);
}

function rankResults(results, term) {
  const queries = [...new Set([normalize(term), expandTerm(term), expandTerm(term, true)])].filter(Boolean);
  return results
    .map((g, order) => ({ g, score: rankScore(g.name, queries, g.verified, order) }))
    .sort((a, b) => b.score - a.score)
    .map(({ g }) => g);
}

async function search(key, term) {
  term = String(term || '').trim().slice(0, 200);
  if (!term) return [];
  const byId = new Map();
  let lastError = null;
  for (const variant of searchTerms(term)) {
    try {
      const data = await request(key, `/search/autocomplete/${encodeURIComponent(variant)}`);
      for (const g of data || []) {
        if (g && g.id && g.name && !byId.has(g.id)) {
          byId.set(g.id, { id: g.id, name: g.name, verified: g.verified === true });
        }
      }
    } catch (e) { lastError = e; }
  }
  if (!byId.size && lastError) throw lastError;
  return rankResults([...byId.values()], term).slice(0, 30);
}

async function list(key, gameId, kind, page = 0) {
  const type = typeFor(kind);
  if (!Number.isSafeInteger(page) || page < 0) throw new Error('Invalid artwork page.');
  const id = positiveId(gameId);
  // Backgrounds take every hero size plus wide grids: the narrow hero
  // sizes left older games with two or three options (see sgdb.rs).
  const dimensions = kind === 'grid' ? '&dimensions=512x512,1024x1024' : kind === 'capsule' ? '&dimensions=600x900' : kind === 'hero' ? '&dimensions=3840x1240,1920x620,1600x650' : '';
  const clean = '&nsfw=false&humor=false&epilepsy=false';
  let data = (await request(key, `/${type}/game/${id}?types=static${clean}&page=${page}${dimensions}`) || [])
    .map(a => ({ ...a, kind: kind === 'background' ? 'hero' : kind }));
  if (kind === 'background') {
    const grids = await request(key, `/grids/game/${id}?types=static${clean}&page=${page}&dimensions=920x430,460x215`).catch(() => []);
    data = data.concat((grids || []).map(a => ({ ...a, kind: 'grid' })));
  }
  return data.filter(a => assetUrl(a.url) && a.nsfw !== true && a.humor !== true)
    .sort((a, b) => (b.score || 0) - (a.score || 0) || (b.width || 0) - (a.width || 0))
    .map(a => ({
      id: a.id, kind: a.kind, url: assetUrl(a.url), thumb: assetUrl(a.thumb) || assetUrl(a.url),
      width: a.width, height: a.height, author: a.author?.name || 'Unknown artist',
    }));
}

async function artwork(key, kind, id) {
  const data = await request(key, `/${typeFor(kind)}/${positiveId(id)}`);
  const url = assetUrl(data?.url);
  if (!url) throw new Error('This artwork is unavailable. Choose another image.');
  return url;
}

module.exports = { search, list, artwork, keyFor, searchTerms, rankResults, expandTerm };
