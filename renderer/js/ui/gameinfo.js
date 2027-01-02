// Game information shown on a game's page (owned hub and store page):
// how many people are playing on Steam right now, and whether the game
// speaks Brazilian Portuguese. Asked for 2027-01-01 ("quantas pessoas
// jogando etc").
//
// Players now comes from Steam's own public, keyless
// ISteamUserStats/GetNumberOfCurrentPlayers (backend store:players),
// fetched only when a page opens, cached five minutes here and in the
// backend, never polled and never while a game runs. Steam publishes
// only the current count — no 24h peak — so no peak is shown or
// invented. Epic does not publish a player count, so Epic pages omit
// the row entirely instead of showing a made-up number. Any failure
// (offline, unknown app, no data) returns null and the row is omitted;
// the page stays fully usable.
import { api } from '../state.js';
import { language } from '../i18n.js';

const cache = new Map(); // appid -> { at, value }
const TTL = 5 * 60 * 1000;

/** "12.345" in pt-BR, "12,345" elsewhere; null for no data. */
export function fmtPlayers(n) {
  if (n == null || !Number.isFinite(Number(n)) || Number(n) < 0) return null;
  return Math.round(Number(n)).toLocaleString(language() === 'pt' ? 'pt-BR' : language());
}

/** Current Steam players for an app, or null when Steam has no answer. */
export function playersNow(appid) {
  const id = String(appid || '');
  if (!/^\d+$/.test(id)) return Promise.resolve(null);
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TTL) return Promise.resolve(hit.value);
  return Promise.resolve()
    .then(() => api.storePlayers(id))
    .then((r) => {
      const value = r && Number.isFinite(Number(r.players)) && Number(r.players) >= 0 ? Math.round(Number(r.players)) : null;
      cache.set(id, { at: Date.now(), value });
      return value;
    })
    .catch(() => null);
}

/**
 * Brazilian Portuguese from Steam's supported_languages text, e.g.
 * "English*, Portuguese - Brazil*, Spanish" where * means full audio.
 * Steam's list does not split interface from subtitles, so this only
 * claims what it says: present, and dubbed or not. Returns
 * 'dubbed' | 'text' | 'absent' | null (no language data at all).
 */
export function ptBrSupport(languages) {
  const text = String(languages || '');
  if (!text.trim()) return null;
  const entries = text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  const hit = entries.find((e) => /portuguese\s*-\s*brazil|português\s*\(brasil\)/i.test(e));
  if (!hit) return 'absent';
  return hit.includes('*') ? 'dubbed' : 'text';
}
