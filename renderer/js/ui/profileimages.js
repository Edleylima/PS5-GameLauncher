// The choices behind the profile-picture picker (ui/profilepicker.js), as
// plain data so they can be tested without a screen.
//
// Where the pictures come from, and why:
// - "Characters" and "Game Covers" are the artwork the launcher already
//   downloaded for the games in this PC's own library (Steam/Epic official
//   art and SteamGridDB, through the routes the library already uses). The
//   files sit in the local artwork cache; picking one copies it into the
//   profile pictures folder, so it stays even if the game leaves. Nothing
//   is downloaded for the picker and no character art is bundled with the
//   launcher or its release.
// - "Classics" are drawn here: the eight colour gradients with the profile
//   initial, plus original glyphs (the launcher's own line icons) over the
//   same gradients. They work offline, always.
// - A picture from a file stays available through the file browser.

/** Original glyphs over the classic gradients: id is an icons.js name. */
export const AVATAR_GLYPHS = [
  { id: 'gamepad', label: 'Controller', color: 0 },
  { id: 'trophy', label: 'Trophy', color: 3 },
  { id: 'star', label: 'Star', color: 5 },
  { id: 'heart', label: 'Heart', color: 7 },
  { id: 'sparkle', label: 'Sparkle', color: 4 },
  { id: 'moon', label: 'Moon', color: 6 },
  { id: 'playSolid', label: 'Play', color: 2 },
  { id: 'camera', label: 'Camera', color: 1 },
  { id: 'music', label: 'Music', color: 4 },
  { id: 'gallery', label: 'Gallery', color: 2 },
  { id: 'explore', label: 'Explore', color: 0 },
  { id: 'globe', label: 'Globe', color: 5 },
];

export function isAvatarGlyph(id) {
  return AVATAR_GLYPHS.some((g) => g.id === id);
}

// Square, character-first art for the round profile picture; wide key art
// for covers. First present key wins.
const CHARACTER_KEYS = ['grid', 'icon', 'capsule'];
const COVER_KEYS = ['capsule', 'banner', 'hero', 'grid'];

function pickArt(game, keys) {
  for (const key of keys) {
    const file = game && game.art && game.art[key];
    if (file) return { key, file };
  }
  return null;
}

/**
 * The picker's categories for a library. `urlFor(game, key)` gives the
 * display URL of a game's cached art (state.artUrl), or null.
 * Returns [{ id, label, items }] with empty game categories left out;
 * Classics is always there, so the picker works with an empty library
 * and offline.
 */
export function profileImageCategories(games, urlFor, { classicCount = 8 } = {}) {
  const list = (Array.isArray(games) ? games : [])
    .filter((g) => g && g.id && g.name && (g.category || 'game') === 'game' && !g.hidden);
  const byPlay = list.slice().sort((a, b) =>
    (Number(b.installed !== false) - Number(a.installed !== false)) ||
    ((b.playtime || 0) - (a.playtime || 0)) ||
    String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base', numeric: true }));

  const fromGames = (keys, kind) => {
    const seen = new Set();
    const items = [];
    for (const game of byPlay) {
      const nameKey = String(game.name).trim().toLowerCase();
      if (seen.has(nameKey)) continue;
      const art = pickArt(game, keys);
      if (!art) continue;
      const src = urlFor(game, art.key);
      if (!src) continue;
      seen.add(nameKey);
      items.push({ kind, gameId: game.id, file: art.file, src, name: game.name, store: game.source || game.store || '' });
    }
    return items;
  };

  const categories = [];
  const characters = fromGames(CHARACTER_KEYS, 'character');
  if (characters.length) categories.push({ id: 'characters', label: 'Characters', items: characters });
  const covers = fromGames(COVER_KEYS, 'cover');
  if (covers.length) categories.push({ id: 'covers', label: 'Game Covers', items: covers });

  const classics = [];
  for (let i = 0; i < classicCount; i++) {
    classics.push({ kind: 'classic', color: i, glyph: null, name: `Color ${i + 1}` });
  }
  for (const glyph of AVATAR_GLYPHS) {
    classics.push({ kind: 'classic', color: glyph.color, glyph: glyph.id, name: glyph.label });
  }
  categories.push({ id: 'classics', label: 'Classics', items: classics });
  return categories;
}
