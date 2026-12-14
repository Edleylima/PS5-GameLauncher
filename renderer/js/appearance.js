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

// The PS4's own themes, recreated in css/ps4.css (keyed off
// html[data-ps4-theme]) with their floating particles in ui/themefx.js.
// Flow is the PS4's default; the seven colours after it are the system
// colours firmware 2.0 added (blue is Flow); the rest are the classic
// free/dynamic themes. No Sony art or music: CSS/SVG/canvas of our own.
// `fx` is the themefx particle kind, `colors` its palette.
export const PS4_THEMES = [
  { value: 'flow', label: 'Flow (default)', fx: 'ps4', colors: ['190,225,255', '255,255,255', '120,190,255'] },
  { value: 'rosa', label: 'Pink', fx: 'ps4', colors: ['255,190,220', '255,255,255', '255,130,190'] },
  { value: 'vermelho', label: 'Red', fx: 'ps4', colors: ['255,180,160', '255,255,255', '255,110,90'] },
  { value: 'marinho', label: 'Navy Blue', fx: 'ps4', colors: ['150,180,255', '255,255,255', '90,130,255'] },
  { value: 'cinza', label: 'Dark Grey', fx: 'ps4', colors: ['210,215,225', '255,255,255', '150,160,180'] },
  { value: 'dourado', label: 'Gold', fx: 'ps4', colors: ['255,225,160', '255,255,255', '255,195,90'] },
  { value: 'aco', label: 'Light Steel Blue', fx: 'ps4', colors: ['200,230,255', '255,255,255', '150,200,240'] },
  { value: 'roxo', label: 'Purple', fx: 'ps4', colors: ['215,190,255', '255,255,255', '175,130,255'] },
  { value: 'aniversario20', label: 'PlayStation 20th Anniversary', fx: 'symbols', colors: ['0,160,220', '230,60,80', '0,170,110', '240,180,0'] },
  { value: 'papel', label: 'Paper Sculpture', fx: 'paper', colors: ['255,170,140', '140,200,190', '250,215,150', '180,170,230'] },
  { value: 'espiral', label: 'Spiral', fx: 'spiral', colors: ['170,240,235', '255,255,255', '110,210,220'] },
  { value: 'retangulos', label: 'Rectangular', fx: 'rects', colors: ['120,200,255', '255,190,120', '160,230,190', '230,160,200'] },
  { value: 'firewatch', label: 'Firewatch', fx: 'embers', colors: ['255,190,120', '255,150,90', '255,230,190'] },
  { value: 'journey', label: 'Journey', fx: 'sand', colors: ['255,240,200', '255,255,255', '255,215,150'] },
  { value: 'legacy', label: 'Legacy Dashboard', fx: 'symbols', colors: ['140,180,255', '200,215,255', '110,150,230'] },
];

/** A known PS4 theme id, or Flow for anything else. */
export function normalizePs4Theme(v) {
  return PS4_THEMES.some((t) => t.value === v) ? v : 'flow';
}

/** The chosen PS4 theme's id (only affects the PS4 interface). */
export function ps4Theme() {
  return normalizePs4Theme(state.settings && state.settings.ps4Theme);
}

/** The chosen PS4 theme's entry from PS4_THEMES. */
export function ps4ThemeDef() {
  return PS4_THEMES.find((t) => t.value === ps4Theme());
}

/**
 * Firewatch's time of day, as its dynamic theme followed the clock:
 * dawn, day, dusk or night, from a local hour (0-23).
 */
export function firewatchPhase(hour = new Date().getHours()) {
  if (hour >= 5 && hour < 8) return 'dawn';
  if (hour >= 8 && hour < 17) return 'day';
  if (hour >= 17 && hour < 20) return 'dusk';
  return 'night';
}

/** Keep Firewatch's palette on the local time (cheap; called by the clock). */
export function refreshFirewatchPhase() {
  const root = document.documentElement;
  if (root.dataset.ps4Theme !== 'firewatch') return;
  const phase = firewatchPhase();
  if (root.dataset.ps4Phase !== phase) root.dataset.ps4Phase = phase;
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
  if (interfaceMode() === 'ps4') {
    root.dataset.interface = 'ps4';
    root.dataset.ps4Theme = ps4Theme();
    if (root.dataset.ps4Theme === 'firewatch') root.dataset.ps4Phase = firewatchPhase();
    else delete root.dataset.ps4Phase;
  } else {
    delete root.dataset.interface;
    delete root.dataset.ps4Theme;
    delete root.dataset.ps4Phase;
  }
  // The PS5 leaves the focus and the menus alone; this colours them too.
  if (state.settings && state.settings.designFocus) root.dataset.designUi = '';
  else delete root.dataset.designUi;
  setLightTheme(APPEARANCES.find((a) => a.value === id).light);
}
