// Wallpapers, chosen by seeing them (the old Explore Background list was
// names only): thumbnails of every wallpaper, a big preview of the
// focused one, Confirm applies, Back cancels.
//
// - "My Games": background art the launcher already cached for the games
//   in this PC's library (Steam/Epic official art, SteamGridDB — the
//   routes the library already uses). Picking copies it into the
//   background folder; nothing downloads and no art ships in the release.
//   It stands behind Home's first screen (customBackground), theme
//   effect over it, Home effects untouched.
// - "Explore": the Welcome Hub backgrounds this copy has (media/ps5, on
//   this PC only), behind Explore (exploreBackground). The first tile
//   returns Explore to the theme's background.

import { api, state, setSetting, artUrl, gamesIn, pushNotification } from '../state.js';
import { customBackground, backgroundFit } from '../appearance.js';
import { exploreBackgroundList } from '../ps5media.js';
import { openImagePicker } from './imagepicker.js';
import { t } from '../i18n.js';

/** Apply a Home background (or null for the theme's), keeping the fit. */
export async function applyCustomBackground(next) {
  const prev = customBackground();
  if (next && prev) next = { ...backgroundFit(prev), ...next };
  await setSetting('customBackground', next);
  if (prev && prev.url && (!next || next.url !== prev.url)) api.backgroundRemove(prev.url).catch(() => {});
}

/** What the Explore Background settings row shows on the right. */
export function exploreBackgroundLabel() {
  const cur = exploreBackgroundList().find((b) => b.id === state.settings.exploreBackground);
  return cur ? cur.label : t('Theme Background');
}

function libraryWallpapers() {
  const seen = new Set();
  const items = [];
  const games = gamesIn('game')
    .filter((g) => g && g.id && g.name && !g.hidden)
    .sort((a, b) => (Number(b.installed !== false) - Number(a.installed !== false))
      || ((b.playtime || 0) - (a.playtime || 0))
      || String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base', numeric: true }));
  for (const game of games) {
    const nameKey = String(game.name).trim().toLowerCase();
    if (seen.has(nameKey)) continue;
    const key = ['hero', 'banner', 'capsule'].find((k) => game.art && game.art[k]);
    if (!key) continue;
    const src = artUrl(game, key);
    if (!src) continue;
    seen.add(nameKey);
    items.push({
      id: `game-${game.id}`,
      name: game.name,
      sub: 'Behind Home',
      src,
      data: { kind: 'game', gameId: game.id, file: game.art[key], name: game.name },
    });
  }
  return items;
}

function exploreWallpapers() {
  const items = [{
    id: 'explore-theme',
    name: t('Theme Background'),
    sub: 'Behind Explore',
    glyph: 'sparkle',
    bg: 'linear-gradient(135deg,#1d4ed8,#0f172a)',
    current: !state.settings.exploreBackground,
    data: { kind: 'explore', id: '' },
  }];
  for (const b of exploreBackgroundList()) {
    const file = b.thumb || b.poster || b.image;
    items.push({
      id: `explore-${b.id}`,
      name: b.label,
      sub: 'Behind Explore',
      src: file ? `media/ps5/${file}` : null,
      glyph: file ? null : 'image',
      bg: 'linear-gradient(135deg,#334155,#0f172a)',
      current: state.settings.exploreBackground === b.id,
      data: { kind: 'explore', id: b.id },
    });
  }
  return items;
}

/** start: 'games' (Home background) or 'explore'. */
export function openWallpaperPicker(start = 'games') {
  const categories = [];
  const games = libraryWallpapers();
  if (games.length) {
    categories.push({
      id: 'games', label: 'My Games',
      note: 'Background art from the games in your library',
      items: games,
    });
  }
  if (exploreBackgroundList().length) {
    categories.push({
      id: 'explore', label: 'Explore',
      note: 'Shown behind Explore on Home',
      items: exploreWallpapers(),
    });
  }
  if (!categories.length) {
    pushNotification({ error: true, title: t("Can't change background"), body: t('No wallpaper art on this PC yet. Download a game cover first, or use your own image.'), icon: 'info', template: 'A' });
    return Promise.resolve(null);
  }
  return openImagePicker({
    title: 'Wallpaper',
    categories,
    shape: 'wide',
    cols: 3,
    startCategory: start,
    onPick: async (item) => {
      const data = item.data;
      if (data.kind === 'explore') {
        await setSetting('exploreBackground', data.id);
        pushNotification({ title: 'Background updated', body: item.name, icon: 'image', silent: false });
        return true;
      }
      const saved = await api.backgroundFromArt(data.gameId, data.file).catch(() => null);
      if (!saved || !saved.url) {
        pushNotification({ error: true, title: t("Can't change background"), body: t('That artwork could not be used. Choose another picture.'), icon: 'info', template: 'A' });
        return false;
      }
      await applyCustomBackground({ url: saved.url, name: data.name, source: 'library' });
      pushNotification({ title: 'Background updated', body: data.name, icon: 'image', silent: false });
      return true;
    },
  });
}
