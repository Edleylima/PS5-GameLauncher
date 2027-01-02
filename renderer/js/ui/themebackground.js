// A background of the user's own for the theme / Home's first screen
// (Settings › System › Appearance › Home Background): an image already on
// this PC (the launcher's file browser, as for a game's custom art), or
// background art found on SteamGridDB by game name (the same picker as a
// game's artwork, backgrounds of every size). The choice is copied into
// the launcher's artwork folder by the host (background:fromFile /
// background:fromSgdb) and kept in the customBackground setting as
// { url, name, source, fit, zoom, posX, posY }; Home puts it where the
// theme's art would stand, with the theme effect over it, and "Back to
// Default" removes it (and its file).
//
// Back steps out one level at a time, never closing everything: picture
// preview -> image grid -> game list -> this menu -> Appearance. This
// menu therefore loops: cancelling the file browser, the search or the
// SteamGridDB picker lands back here, and only Back here returns to
// Appearance.

import { api, state, setSetting, pushNotification } from '../state.js';
import { customBackground, backgroundFit } from '../appearance.js';
import { openWallpaperPicker, applyCustomBackground } from './wallpaperpicker.js';
import { openImagePicker } from './imagepicker.js';
import { optionsMenu, textDialog } from './dialogs.js';
import { pickImage } from './filebrowser.js';
import { steamGridDBPicker } from './steamgriddb.js';
import { t } from '../i18n.js';

/** What the settings row shows on the right: the chosen picture, or Default. */
export function customBackgroundLabel() {
  const cur = customBackground();
  return cur ? cur.name || t('Custom') : t('Default');
}

const clean = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const apply = applyCustomBackground;

/** Background Fit: how the picture meets the screen, tuned step by step. */
async function chooseBackgroundFit(anchor) {
  for (;;) {
    const cur = customBackground();
    if (!cur) return;
    const f = backgroundFit(cur);
    const choice = await optionsMenu({
      title: 'Background Fit',
      anchor,
      items: [
        { value: 'cover', label: 'Fill Screen', icon: 'image', checked: f.fit === 'cover', hint: 'Fills the screen, cropping the edges' },
        { value: 'contain', label: 'Fit Whole Image', icon: 'image', checked: f.fit === 'contain', hint: 'The whole picture, nothing cropped' },
        { value: 'fill', label: 'Stretch', icon: 'image', checked: f.fit === 'fill', hint: 'Stretches to the screen, may distort' },
        { value: 'zoom-in', label: 'Zoom In', icon: 'search', hint: `${Math.round(f.zoom * 100)}%` },
        { value: 'zoom-out', label: 'Zoom Out', icon: 'search', hint: `${Math.round(f.zoom * 100)}%` },
        { value: 'left', label: 'Move Left', icon: 'chevronLeft' },
        { value: 'right', label: 'Move Right', icon: 'chevronRight' },
        { value: 'up', label: 'Move Up', icon: 'chevronUp' },
        { value: 'down', label: 'Move Down', icon: 'chevronDown' },
        { value: 'reset', label: 'Reset Position', icon: 'refresh' },
      ],
    });
    if (!choice) return; // Back: one step, to the Home Background menu.
    const next = { ...f };
    if (['cover', 'contain', 'fill'].includes(choice.value)) next.fit = choice.value;
    else if (choice.value === 'zoom-in') next.zoom = Math.min(2, +(f.zoom + 0.1).toFixed(2));
    else if (choice.value === 'zoom-out') next.zoom = Math.max(1, +(f.zoom - 0.1).toFixed(2));
    else if (choice.value === 'left') next.posX = Math.max(0, f.posX - 10);
    else if (choice.value === 'right') next.posX = Math.min(100, f.posX + 10);
    else if (choice.value === 'up') next.posY = Math.max(0, f.posY - 10);
    else if (choice.value === 'down') next.posY = Math.min(100, f.posY + 10);
    else if (choice.value === 'reset') Object.assign(next, { zoom: 1, posX: 50, posY: 30 });
    await setSetting('customBackground', { ...cur, ...next });
  }
}

/**
 * Official Steam art: search Steam by game name (the same abbreviation
 * expansion as the SteamGridDB search, so "gta 5" finds Grand Theft
 * Auto V) and use that game's own library hero as the background.
 * Only the chosen picture downloads, in the host.
 */
const STEAM_ALIASES = { gta: 'grand theft auto', cod: 'call of duty', rdr: 'red dead redemption', tlou: 'the last of us', gow: 'god of war', nfs: 'need for speed' };
const STEAM_ROMAN = { 1: 'i', 2: 'ii', 3: 'iii', 4: 'iv', 5: 'v', 6: 'vi' };
const expandSteamTerm = (term) => term.toLowerCase().split(/\s+/).filter(Boolean)
  .map(w => STEAM_ALIASES[w] || STEAM_ROMAN[w] || w).join(' ');

async function chooseSteamArt(anchor) {
  const term = await textDialog({ title: 'Search Steam', value: '' });
  if (!term?.trim()) return;
  const wanted = term.trim();
  const expanded = expandSteamTerm(wanted);
  const seen = new Map();
  for (const query of [...new Set([wanted, expanded])]) {
    for (const hit of await api.searchSteam(query).catch(() => [])) {
      if (hit.appid && !seen.has(hit.appid)) seen.set(hit.appid, hit);
    }
  }
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const results = [...seen.values()]
    .sort((a, b) => (norm(b.name).startsWith(expanded) - norm(a.name).startsWith(expanded))
      || a.name.length - b.name.length)
    .slice(0, 12);
  if (!results.length) {
    pushNotification({ error: true, title: "Can't change background", body: t('No games found. Try another name.'), icon: 'info', template: 'A' });
    return;
  }
  // Seen, not named: each result shows its official Steam background.
  await openImagePicker({
    title: 'Official Steam Art',
    shape: 'wide',
    cols: 3,
    categories: [{
      id: 'steam', label: 'Steam', note: 'Official Steam background',
      items: results.map((hit) => ({
        id: String(hit.appid),
        name: hit.name,
        sub: 'Official Steam background',
        src: `https://cdn.cloudflare.steamstatic.com/steam/apps/${hit.appid}/library_hero.jpg`,
        data: hit,
      })),
    }],
    onPick: async (item) => {
      const saved = await api.backgroundFromSteam(item.data.appid);
      if (!saved || !saved.url) throw new Error('The artwork could not be downloaded. Please try again.');
      await apply({ url: saved.url, name: item.data.name || wanted, source: 'steam' });
      pushNotification({ title: 'Background updated', body: item.data.name || '', icon: 'image', silent: false });
      return true;
    },
  });
}

/** The Home Background row's menu. anchor: the settings row it opens beside. */
export async function chooseCustomBackground(anchor) {
  for (;;) {
    const cur = customBackground();
    const choice = await optionsMenu({
      title: 'Home Background',
      anchor,
      items: [
        { value: 'library', label: 'Wallpapers From My Games…', icon: 'image', hint: 'Background art from the games in your library, seen before choosing' },
        { value: 'explore', label: 'Explore Wallpapers…', icon: 'image', hint: 'Shown behind Explore on Home, seen before choosing' },
        { value: 'file', label: 'Your Own Image…', icon: 'image', hint: 'An image already on this PC' },
        ...(state.settings.sgdbKey?.trim() || state.info?.sgdb
          ? [{ value: 'sgdb', label: 'Choose from SteamGridDB…', icon: 'image', hint: 'Search a game name for its background art' }]
          : []),
        { value: 'steam', label: 'Official Steam Art…', icon: 'image', hint: 'Use the game’s official Steam background' },
        ...(cur ? [{ value: 'fit', label: 'Background Fit…', icon: 'image', hint: 'Fill, fit whole, stretch, zoom and position' }] : []),
        ...(cur ? [{ value: 'default', label: 'Back to Default', icon: 'refresh', hint: 'The theme’s own background again' }] : []),
      ],
    });
    if (!choice) return; // Back: one step, to Appearance.
    try {
      if (choice.value === 'library' || choice.value === 'explore') {
        await openWallpaperPicker(choice.value === 'explore' ? 'explore' : 'games');
        continue;
      }
      if (choice.value === 'fit') {
        await chooseBackgroundFit(anchor);
        continue;
      }
      if (choice.value === 'default') {
        await apply(null);
        pushNotification({ title: 'Background updated', body: t('Default'), icon: 'image', silent: false });
        continue;
      }
      if (choice.value === 'file') {
        const file = await pickImage('Choose a Background Image', 'background');
        if (!file) continue; // Back in the browser: this menu again.
        const saved = await api.backgroundFromFile(file);
        if (!saved || !saved.url) throw new Error('That image could not be used. Choose another image.');
        await apply({ url: saved.url, name: saved.name || file.split(/[\\/]/).pop(), source: 'file' });
        pushNotification({ title: 'Background updated', body: saved.name || '', icon: 'image', silent: false });
        continue;
      }
      if (choice.value === 'steam') {
        await chooseSteamArt(anchor);
        continue;
      }
      // SteamGridDB: ask the game name first, then the artwork grid.
      // Back in the search or the picker lands back on this menu.
      const term = await textDialog({ title: 'Search SteamGridDB', value: '' });
      if (!term?.trim()) continue;
      const picked = await steamGridDBPicker({ name: term.trim() }, { background: true });
      if (picked && picked.url) {
        await apply({ url: picked.url, name: picked.name || term.trim(), source: 'sgdb' });
      }
    } catch (e) {
      pushNotification({ error: true, title: "Can't change background", body: t(clean(e)), icon: 'info', template: 'A' });
    }
  }
}
