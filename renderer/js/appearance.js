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
  { value: 'game-god-of-war', label: 'God of War Ragnarök', light: 5, game: true, art: steamHero(2322010), artHigh: steamHero(2322010, true), steamAppId: 2322010, aliases: ['God of War Ragnarök','God of War Ragnarok'], effect: 'snow', effectColors: ['255,255,255','238,246,252','214,232,244','246,250,253'] },
  { value: 'game-fc26', label: 'EA Sports FC 26', light: 6, game: true, art: steamHero(3405690), artHigh: steamHero(3405690, true), steamAppId: 3405690, aliases: ['EA Sports FC 26','FC 26'], effect: 'confetti', effectColors: ['72,184,104','232,196,72','216,92,132','72,164,204','232,138,72','150,116,196'] },
  { value: 'game-forza', label: 'Forza Horizon 5', light: 7, game: true, art: steamHero(1551360), artHigh: steamHero(1551360, true), steamAppId: 1551360, aliases: ['Forza Horizon 5'], effect: 'petals', effectColors: ['244,164,188','250,205,220','232,132,164','255,238,244','238,176,196'] },
  { value: 'game-breakpoint', label: 'Ghost Recon Breakpoint', light: 8, game: true, art: steamHero(2231380), artHigh: steamHero(2231380, true), steamAppId: 2231380, aliases: ['Ghost Recon Breakpoint',"Tom Clancy's Ghost Recon Breakpoint"], effect: 'rain', effectColors: ['168,190,205','138,164,184','196,214,226','154,176,194'] },
  { value: 'game-gta', label: 'Grand Theft Auto V', light: 9, game: true, art: steamHero(271590), artHigh: steamHero(271590, true), steamAppId: 271590, aliases: ['Grand Theft Auto V','GTA V','GTA 5'], effect: 'leaves', effectColors: ['176,72,52','216,124,52','224,176,72','112,144,72','196,92,44'] },
  { value: 'game-rdr2', label: 'Red Dead Redemption 2', light: 10, game: true, art: steamHero(1174180), artHigh: steamHero(1174180, true), steamAppId: 1174180, aliases: ['Red Dead Redemption 2','Red Dead Redemption II','RDR2'], effect: 'dust', effectColors: ['232,124,52','204,72,36','244,176,84','250,214,150'] },
  { value: 'game-witcher', label: 'The Witcher 3', light: 11, game: true, art: steamHero(292030), artHigh: steamHero(292030, true), steamAppId: 292030, aliases: ['The Witcher 3','The Witcher 3: Wild Hunt'], effect: 'fireflies', effectColors: ['196,220,112','232,220,128','164,204,116','220,232,150'] },
  { value: 'game-cyberpunk', label: 'Cyberpunk 2077', light: 12, game: true, art: steamHero(1091500), artHigh: steamHero(1091500, true), steamAppId: 1091500, aliases: ['Cyberpunk 2077'], effect: 'neonrain', effectColors: ['255,45,170','0,225,255','150,70,255','255,225,45'] },
  { value: 'game-elden', label: 'Elden Ring', light: 13, game: true, art: steamHero(1245620), artHigh: steamHero(1245620, true), steamAppId: 1245620, aliases: ['Elden Ring'], effect: 'goldleaves', effectColors: ['216,172,76','196,140,52','238,208,132','224,188,96'] },
  { value: 'game-minecraft', label: 'Minecraft', light: 14, game: true, art: 'https://www.minecraft.net/content/dam/minecraftnet/games/minecraft/key-art/NewKeyArt_Header.jpg?v=1721399004773', artHigh: 'https://minecraft.wiki/images/MC_key_art_2024.jpg?d8807', steamAppId: null, aliases: ['Minecraft','Minecraft Launcher'], effect: 'pixels', effectColors: ['96,172,72','88,196,190','224,184,72','196,72,64','88,128,196','238,238,232'] },
  { value: 'game-tlou', label: 'The Last of Us Part I', light: 15, game: true, art: steamHero(1888930), artHigh: steamHero(1888930, true), steamAppId: 1888930, aliases: ['The Last of Us Part I','The Last of Us Part 1','The Last of Us'], effect: 'spores', effectColors: ['154,196,132','116,168,104','196,220,164','136,184,116'] },
  { value: 'game-spiderman', label: "Marvel's Spider-Man Remastered", light: 16, game: true, art: steamHero(1817070), artHigh: steamHero(1817070, true), steamAppId: 1817070, aliases: ['Marvel’s Spider-Man Remastered',"Marvel's Spider-Man Remastered",'Marvel’s Spider-Man',"Marvel's Spider-Man"], effect: 'fireflies', effectColors: ['216,72,80','92,132,196','238,240,244','176,52,64'] },
  { value: 'game-ratchet', label: 'Ratchet & Clank: Rift Apart', light: 17, game: true, art: steamHero(1895880), artHigh: steamHero(1895880, true), steamAppId: 1895880, aliases: ['Ratchet & Clank: Rift Apart','Ratchet and Clank: Rift Apart'], effect: 'dust', effectColors: ['176,116,220','232,156,84','112,196,220','238,204,128'] },
  { value: 'game-tsushima', label: 'Ghost of Tsushima', light: 18, game: true, art: steamHero(2215430), artHigh: steamHero(2215430, true), steamAppId: 2215430, aliases: ['Ghost of Tsushima','Ghost of Tsushima: Director’s Cut',"Ghost of Tsushima: Director's Cut"], effect: 'leaves', effectColors: ['204,72,56','176,44,44','220,116,72','188,60,52'] },
  { value: 'game-uncharted', label: 'Uncharted: Legacy of Thieves', light: 19, game: true, art: steamHero(1659420), artHigh: steamHero(1659420, true), steamAppId: 1659420, aliases: ['Uncharted: Legacy of Thieves','Uncharted: Legacy of Thieves Collection'], effect: 'dust', effectColors: ['232,196,132','216,172,104','244,224,180','204,160,96'] },
  { value: 'game-ac-shadows', label: "Assassin's Creed Shadows", light: 20, game: true, art: steamHero(3159330), artHigh: steamHero(3159330, true), steamAppId: 3159330, aliases: ['Assassin’s Creed Shadows',"Assassin's Creed Shadows"], effect: 'petals', effectColors: ['246,188,204','238,156,184','252,226,234','232,172,196'] },
  { value: 'game-hogwarts', label: 'Hogwarts Legacy', light: 21, game: true, art: steamHero(990080), artHigh: steamHero(990080, true), steamAppId: 990080, aliases: ['Hogwarts Legacy'], effect: 'fireflies', effectColors: ['238,204,128','168,196,232','250,236,196','204,188,232'] },
  { value: 'game-bg3', label: "Baldur's Gate 3", light: 22, game: true, art: steamHero(1086940), artHigh: steamHero(1086940, true), steamAppId: 1086940, aliases: ['Baldur’s Gate 3',"Baldur's Gate 3",'BG3'], effect: 'dust', effectColors: ['176,128,220','148,100,204','216,184,240','220,148,188'] },
  { value: 'game-re4', label: 'Resident Evil 4', light: 23, game: true, art: steamHero(2050650), artHigh: steamHero(2050650, true), steamAppId: 2050650, aliases: ['Resident Evil 4','Resident Evil 4 Remake'], effect: 'rain', effectColors: ['164,188,204','132,160,180','196,216,228','148,176,196'] },
  { value: 'game-starfield', label: 'Starfield', light: 24, game: true, art: steamHero(1716740), artHigh: steamHero(1716740, true), steamAppId: 1716740, aliases: ['Starfield'], effect: 'stars', effectColors: ['255,255,255','226,236,248','244,238,224','204,220,240'] },
  { value: 'game-horizon', label: 'Horizon Forbidden West', light: 25, game: true, art: 'https://gmedia.playstation.com/is/image/SIEPDC/horizon-forbidden-west-secondary-keyart-3840x2160-desktop-en-04feb22?wid=1920', artHigh: 'https://gmedia.playstation.com/is/image/SIEPDC/horizon-forbidden-west-secondary-keyart-3840x2160-desktop-en-04feb22?wid=3840', steamAppId: 2420110, aliases: ['Horizon Forbidden West','Horizon Forbidden West Complete Edition'], effect: 'petals', effectColors: ['232,150,96','112,196,188','244,204,152','236,164,172','156,216,208'] },
];

/** A library game's name, folded for matching a game theme's aliases. */
export function normalizeGameName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * The game theme matching a library game, by Steam appid first and then by
 * exact normalized name/alias (Epic/Ubisoft copies, shortcuts). Null when
 * the game has no theme of its own.
 */
export function gameThemeForGame(game) {
  if (!game) return null;
  const appid = Number(game.steamAppId);
  if (Number.isFinite(appid) && appid > 0) {
    const byAppid = APPEARANCES.find((a) => a.game && a.steamAppId === appid);
    if (byAppid) return byAppid;
  }
  const name = normalizeGameName(game.name);
  if (!name) return null;
  return APPEARANCES.find((a) => a.game && (a.aliases || [a.label]).some((alias) => normalizeGameName(alias) === name)) || null;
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
  // The PS5 leaves the focus and the menus alone; this colours them too.
  if (state.settings && state.settings.designFocus) root.dataset.designUi = '';
  else delete root.dataset.designUi;
  // Theme Icons (default on): off returns the top/quick-menu icons to the
  // original look even with a game theme on; art, colours and effect stay.
  if (!state.settings || state.settings.themeIcons !== false) root.dataset.themeIcons = '';
  else delete root.dataset.themeIcons;
  setLightTheme(APPEARANCES.find((a) => a.value === id).light);
}
