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
  { value: 'game-god-of-war', label: 'God of War Ragnarök', light: 5, game: true, art: steamHero(2322010), artHigh: steamHero(2322010, true), effect: 'snow', effectColors: ['255,255,255','170,220,255','110,190,255','205,242,255'] },
  { value: 'game-fc26', label: 'EA Sports FC 26', light: 6, game: true, art: steamHero(3405690), artHigh: steamHero(3405690, true), effect: 'confetti', effectColors: ['40,235,120','255,210,40','255,70,170','40,210,255','255,130,40','170,90,255'] },
  { value: 'game-forza', label: 'Forza Horizon 5', light: 7, game: true, art: steamHero(1551360), artHigh: steamHero(1551360, true), effect: 'petals', effectColors: ['255,70,155','255,140,200','255,55,90','255,195,225','255,110,130'] },
  { value: 'game-breakpoint', label: 'Ghost Recon Breakpoint', light: 8, game: true, art: steamHero(2231380), artHigh: steamHero(2231380, true), effect: 'rain', effectColors: ['80,200,255','30,155,255','140,235,255','0,225,255','110,180,255'] },
  { value: 'game-gta', label: 'Grand Theft Auto V', light: 9, game: true, art: steamHero(271590), artHigh: steamHero(271590, true), effect: 'leaves', effectColors: ['55,220,85','165,240,55','255,205,45','255,135,45','90,200,60'] },
  { value: 'game-rdr2', label: 'Red Dead Redemption 2', light: 10, game: true, art: steamHero(1174180), artHigh: steamHero(1174180, true), effect: 'dust', effectColors: ['255,115,25','255,55,20','255,185,55','255,225,140','255,85,35'] },
  { value: 'game-witcher', label: 'The Witcher 3', light: 11, game: true, art: steamHero(292030), artHigh: steamHero(292030, true), effect: 'fireflies', effectColors: ['185,255,55','255,240,85','110,255,165','225,255,120'] },
  { value: 'game-cyberpunk', label: 'Cyberpunk 2077', light: 12, game: true, art: steamHero(1091500), artHigh: steamHero(1091500, true), effect: 'neonrain', effectColors: ['255,35,180','0,240,255','165,55,255','255,230,35','255,80,220'] },
  { value: 'game-elden', label: 'Elden Ring', light: 13, game: true, art: steamHero(1245620), artHigh: steamHero(1245620, true), effect: 'goldleaves', effectColors: ['255,190,35','255,135,15','255,232,140','255,210,75'] },
  { value: 'game-minecraft', label: 'Minecraft', light: 14, game: true, art: 'https://www.minecraft.net/content/dam/minecraftnet/games/minecraft/key-art/NewKeyArt_Header.jpg?v=1721399004773', artHigh: 'https://minecraft.wiki/images/MC_key_art_2024.jpg?d8807', effect: 'pixels', effectColors: ['85,220,65','75,235,230','255,210,55','255,55,55','60,120,255','255,255,255'] },
  { value: 'game-tlou', label: 'The Last of Us Part I', light: 15, game: true, art: steamHero(1888930), artHigh: steamHero(1888930, true), effect: 'spores', effectColors: ['150,255,140','90,220,120','210,255,170','120,200,90'] },
  { value: 'game-spiderman', label: "Marvel's Spider-Man Remastered", light: 16, game: true, art: steamHero(1817070), artHigh: steamHero(1817070, true), effect: 'fireflies', effectColors: ['255,60,70','70,140,255','255,255,255','200,30,50'] },
  { value: 'game-ratchet', label: 'Ratchet & Clank: Rift Apart', light: 17, game: true, art: steamHero(1895880), artHigh: steamHero(1895880, true), effect: 'dust', effectColors: ['190,90,255','255,150,50','90,220,255','255,210,90'] },
  { value: 'game-tsushima', label: 'Ghost of Tsushima', light: 18, game: true, art: steamHero(2215430), artHigh: steamHero(2215430, true), effect: 'leaves', effectColors: ['255,60,45','230,30,35','255,120,60','200,20,40'] },
  { value: 'game-uncharted', label: 'Uncharted: Legacy of Thieves', light: 19, game: true, art: steamHero(1659420), artHigh: steamHero(1659420, true), effect: 'dust', effectColors: ['255,205,110','240,175,80','255,230,170','215,150,70'] },
  { value: 'game-ac-shadows', label: "Assassin's Creed Shadows", light: 20, game: true, art: steamHero(3159330), artHigh: steamHero(3159330, true), effect: 'petals', effectColors: ['255,170,200','255,120,160','255,210,225','240,90,140'] },
  { value: 'game-hogwarts', label: 'Hogwarts Legacy', light: 21, game: true, art: steamHero(990080), artHigh: steamHero(990080, true), effect: 'fireflies', effectColors: ['255,215,110','120,180,255','255,240,190','170,140,255'] },
  { value: 'game-bg3', label: "Baldur's Gate 3", light: 22, game: true, art: steamHero(1086940), artHigh: steamHero(1086940, true), effect: 'dust', effectColors: ['190,110,255','150,70,255','225,180,255','255,120,200'] },
  { value: 'game-re4', label: 'Resident Evil 4', light: 23, game: true, art: steamHero(2050650), artHigh: steamHero(2050650, true), effect: 'rain', effectColors: ['150,180,200','110,150,180','190,215,230','130,165,190'] },
  { value: 'game-starfield', label: 'Starfield', light: 24, game: true, art: steamHero(1716740), artHigh: steamHero(1716740, true), effect: 'stars', effectColors: ['255,255,255','170,210,255','255,230,190','140,180,255'] },
  { value: 'game-horizon', label: 'Horizon Forbidden West', light: 25, game: true, art: 'https://gmedia.playstation.com/is/image/SIEPDC/horizon-forbidden-west-secondary-keyart-3840x2160-desktop-en-04feb22?wid=1920', artHigh: 'https://gmedia.playstation.com/is/image/SIEPDC/horizon-forbidden-west-secondary-keyart-3840x2160-desktop-en-04feb22?wid=3840', effect: 'petals', effectColors: ['255,140,60','40,225,210','255,200,120','255,110,140','120,240,225'] },
];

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
  // The PS5 leaves the focus and the menus alone; this colours them too.
  if (state.settings && state.settings.designFocus) root.dataset.designUi = '';
  else delete root.dataset.designUi;
  // Game themes dress the tiles/buttons too (css/base.css), unless turned off.
  const theme = APPEARANCES.find((a) => a.value === id);
  if (theme && theme.game && (!state.settings || state.settings.themeButtons !== false)) root.dataset.themeButtons = '';
  else delete root.dataset.themeButtons;
  setLightTheme(APPEARANCES.find((a) => a.value === id).light);
}
