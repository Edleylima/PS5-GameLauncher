// System › Appearance: the PS5's own design, or one of the designs its 30th
// Anniversary update brought after the earlier PlayStations (PS1-PS4). As on
// the PS5, a design changes
//   - the background light's colours (ui/ps5light.js has the PS5's table),
//   - the colours of switches, sliders and progress bars (the PS5's design
//     tokens: html[data-appearance] in css/base.css),
//   - the login screen's particles: the PlayStation symbols' colours
//     (ui/ps5particles.js),
//   - and, where scripts/ps5-themes.js has made it from a firmware dump, its
//     art: a band across the top of Home (designBanner can hide it) and the
//     quick menu's two pieces.
// The focus (ring and glint) and the menus stay as in the PS5's design, as on
// the PS5; designFocus colours those too.
// Interface sounds stay as chosen in Sound › Sound Effects.

import { state, emit } from './state.js';
import { setLightTheme } from './ui/ps5light.js';

// Official store key art for the game themes. It is one still picture,
// loaded only when that theme is selected; there is no animated banner.
const steamHero = (appid, high = false) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_hero${high ? '_2x' : ''}.jpg`;

// In the PS5's order, oldest first; the value is the light's theme number.
export const APPEARANCES = [
  { value: 'ps1', label: 'PlayStation', light: 1 },
  { value: 'ps2', label: 'PlayStation 2', light: 2 },
  { value: 'ps3', label: 'PlayStation 3', light: 3 },
  { value: 'ps4', label: 'PlayStation 4', light: 4 },
  { value: 'ps5', label: 'PlayStation 5', light: 0 },
  { value: 'game-god-of-war', label: 'God of War Ragnarök', light: 5, game: true, art: steamHero(2322010), artHigh: steamHero(2322010, true), effect: 'snow', effectColors: ['220,240,255','160,210,255','255,255,255'] },
  { value: 'game-fc26', label: 'EA Sports FC 26', light: 6, game: true, art: steamHero(3405690), artHigh: steamHero(3405690, true), effect: 'confetti', effectColors: ['80,255,150','255,255,255','255,210,80'] },
  { value: 'game-forza', label: 'Forza Horizon 5', light: 7, game: true, art: steamHero(1551360), artHigh: steamHero(1551360, true), effect: 'petals', effectColors: ['255,120,190','255,180,220','120,220,255'] },
  { value: 'game-breakpoint', label: 'Ghost Recon Breakpoint', light: 8, game: true, art: steamHero(2231380), artHigh: steamHero(2231380, true), effect: 'rain', effectColors: ['170,210,255','255,170,90'] },
  { value: 'game-gta', label: 'Grand Theft Auto V', light: 9, game: true, art: steamHero(271590), artHigh: steamHero(271590, true), effect: 'leaves', effectColors: ['120,230,120','255,220,120','255,150,180'] },
  { value: 'game-rdr2', label: 'Red Dead Redemption 2', light: 10, game: true, art: steamHero(1174180), artHigh: steamHero(1174180, true), effect: 'dust', effectColors: ['255,190,120','255,120,70','240,220,190'] },
  { value: 'game-witcher', label: 'The Witcher 3', light: 11, game: true, art: steamHero(292030), artHigh: steamHero(292030, true), effect: 'fireflies', effectColors: ['190,255,170','255,240,170','170,220,255'] },
  { value: 'game-cyberpunk', label: 'Cyberpunk 2077', light: 12, game: true, art: steamHero(1091500), artHigh: steamHero(1091500, true), effect: 'neonrain', effectColors: ['250,230,40','0,240,255','255,60,180'] },
  { value: 'game-elden', label: 'Elden Ring', light: 13, game: true, art: steamHero(1245620), artHigh: steamHero(1245620, true), effect: 'goldleaves', effectColors: ['255,205,90','255,170,60','255,240,190'] },
  { value: 'game-minecraft', label: 'Minecraft', light: 14, game: true, art: 'https://www.minecraft.net/content/dam/minecraftnet/games/minecraft/key-art/NewKeyArt_Header.jpg?v=1721399004773', artHigh: 'https://minecraft.wiki/images/MC_key_art_2024.jpg?d8807', effect: 'pixels', effectColors: ['120,220,90','255,220,120','120,210,255','255,255,255'] },
];

// The interface itself: the PS5's (the default, unchanged) or a recreation
// of the PS4's home screen and system look (css/ps4.css, keyed off
// html[data-interface="ps4"]). Designs/themes above still apply on top.
export const INTERFACES = [
  { value: 'ps5', label: 'PlayStation 5' },
  { value: 'ps4', label: 'PlayStation 4' },
];

/** Only 'ps4' turns the PS4 interface on; anything else is the PS5's. */
export function normalizeInterface(v) {
  return v === 'ps4' ? 'ps4' : 'ps5';
}

/** The chosen interface ('ps5' or 'ps4'). */
export function interfaceMode() {
  return normalizeInterface(state.settings && state.settings.interface);
}

/** The chosen design's id (ps1-ps5, or a game theme). */
export function appearance() {
  const v = state.settings && state.settings.appearance;
  return APPEARANCES.some((a) => a.value === v) ? v : 'ps5';
}

// The art, from media/ps5theme/manifest.json: { ps1: { header, top, bottom }, … }.
let art = {};
fetch('media/ps5theme/manifest.json')
  .then((r) => (r.ok ? r.json() : null))
  .then((m) => {
    art = (m && m.themes) || {};
    if (Object.keys(art).length) emit('appearance-art');
  })
  .catch(() => {});

/** Whether the design's band across the top of Home is shown (System › Appearance). */
export function designBannerOn() {
  return !state.settings || state.settings.designBanner !== false;
}

/**
 * A part of a design's art ('header', 'top' or 'bottom') as { url, w, h }, its
 * size in rem on the PS5's 1080p layout; null when there is none.
 */
export function designArt(part, id = appearance()) {
  // Game themes use their official key art as Home's still background
  // (gameThemeArt below), not as a banner over the selected tile.
  if (id.startsWith('game-')) return null;
  const a = art[id] && art[id][part];
  return a ? { url: `media/ps5theme/${a.file}`, w: a.w, h: a.h } : null;
}

/** The PS5's own preview of a design (its quick menu over the design), or null. */
/** A game theme's official key art, or null for a PlayStation design. */
export function gameThemeArt(id = appearance()) {
  const a = APPEARANCES.find((x) => x.value === id);
  if (!a || !a.art) return null;
  const q = state.settings?.themeQuality || 'high';
  return (q === 'high' || q === 'original') && a.artHigh ? a.artHigh : a.art;
}

export function designPreview(id = appearance()) {
  const gameArt = gameThemeArt(id);
  if (gameArt) return gameArt;
  const a = art[id] && art[id].preview;
  return a ? `media/ps5theme/${a.file}` : null;
}

/** Put the chosen design on (at start, and when the setting changes). */
export function applyAppearance() {
  const id = appearance();
  const root = document.documentElement;
  if (id === 'ps5') delete root.dataset.appearance;
  else root.dataset.appearance = id;
  if (interfaceMode() === 'ps4') root.dataset.interface = 'ps4';
  else delete root.dataset.interface;
  // The PS5 leaves the focus and the menus alone; this colours them too.
  if (state.settings && state.settings.designFocus) root.dataset.designUi = '';
  else delete root.dataset.designUi;
  setLightTheme(APPEARANCES.find((a) => a.value === id).light);
}
