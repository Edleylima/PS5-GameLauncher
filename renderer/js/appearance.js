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
  { value: 'game-witcher', label: 'The Witcher 3', light: 11, game: true, art: steamHero(292030), artHigh: steamHero(292030, true), steamAppId: 292030, aliases: ['The Witcher 3','The Witcher 3: Wild Hunt'], effect: 'embers', effectColors: ['232,140,64','196,220,112','244,176,84','164,204,116'] },
  { value: 'game-cyberpunk', label: 'Cyberpunk 2077', light: 12, game: true, art: steamHero(1091500), artHigh: steamHero(1091500, true), steamAppId: 1091500, aliases: ['Cyberpunk 2077'], effect: 'neonrain', effectColors: ['255,45,170','0,225,255','150,70,255','255,225,45'] },
  { value: 'game-elden', label: 'Elden Ring', light: 13, game: true, art: steamHero(1245620), artHigh: steamHero(1245620, true), steamAppId: 1245620, aliases: ['Elden Ring'], effect: 'goldleaves', effectColors: ['216,172,76','196,140,52','238,208,132','224,188,96'] },
  { value: 'game-minecraft', label: 'Minecraft', light: 14, game: true, art: 'https://www.minecraft.net/content/dam/minecraftnet/games/minecraft/key-art/NewKeyArt_Header.jpg?v=1721399004773', artHigh: 'https://minecraft.wiki/images/MC_key_art_2024.jpg?d8807', steamAppId: null, aliases: ['Minecraft','Minecraft Launcher'], effect: 'pixels', effectColors: ['96,172,72','88,196,190','224,184,72','196,72,64','88,128,196','238,238,232'] },
  { value: 'game-tlou', label: 'The Last of Us Part I', light: 15, game: true, art: steamHero(1888930), artHigh: steamHero(1888930, true), steamAppId: 1888930, aliases: ['The Last of Us Part I','The Last of Us Part 1','The Last of Us'], effect: 'spores', effectColors: ['154,196,132','116,168,104','196,220,164','136,184,116'] },
  { value: 'game-spiderman', label: "Marvel's Spider-Man Remastered", light: 16, game: true, art: steamHero(1817070), artHigh: steamHero(1817070, true), steamAppId: 1817070, aliases: ['Marvel’s Spider-Man Remastered',"Marvel's Spider-Man Remastered",'Marvel’s Spider-Man',"Marvel's Spider-Man"], effect: 'rings', effectColors: ['216,72,80','92,132,196','238,240,244','176,52,64'] },
  { value: 'game-ratchet', label: 'Ratchet & Clank: Rift Apart', light: 17, game: true, art: steamHero(1895880), artHigh: steamHero(1895880, true), steamAppId: 1895880, aliases: ['Ratchet & Clank: Rift Apart','Ratchet and Clank: Rift Apart'], effect: 'sparks', effectColors: ['176,116,220','232,156,84','112,196,220','238,204,128'] },
  { value: 'game-tsushima', label: 'Ghost of Tsushima', light: 18, game: true, art: steamHero(2215430), artHigh: steamHero(2215430, true), steamAppId: 2215430, aliases: ['Ghost of Tsushima','Ghost of Tsushima: Director’s Cut',"Ghost of Tsushima: Director's Cut"], effect: 'maple', effectColors: ['204,72,56','176,44,44','220,116,72','188,60,52'] },
  { value: 'game-uncharted', label: 'Uncharted: Legacy of Thieves', light: 19, game: true, art: steamHero(1659420), artHigh: steamHero(1659420, true), steamAppId: 1659420, aliases: ['Uncharted: Legacy of Thieves','Uncharted: Legacy of Thieves Collection'], effect: 'golddust', effectColors: ['232,196,132','216,172,104','244,224,180','204,160,96'] },
  { value: 'game-ac-shadows', label: "Assassin's Creed Shadows", light: 20, game: true, art: steamHero(3159330), artHigh: steamHero(3159330, true), steamAppId: 3159330, aliases: ['Assassin’s Creed Shadows',"Assassin's Creed Shadows"], effect: 'petals', effectColors: ['246,188,204','238,156,184','252,226,234','232,172,196'] },
  { value: 'game-hogwarts', label: 'Hogwarts Legacy', light: 21, game: true, art: steamHero(990080), artHigh: steamHero(990080, true), steamAppId: 990080, aliases: ['Hogwarts Legacy'], effect: 'fireflies', effectColors: ['238,204,128','168,196,232','250,236,196','204,188,232'] },
  { value: 'game-bg3', label: "Baldur's Gate 3", light: 22, game: true, art: steamHero(1086940), artHigh: steamHero(1086940, true), steamAppId: 1086940, aliases: ['Baldur’s Gate 3',"Baldur's Gate 3",'BG3'], effect: 'vortex', effectColors: ['176,128,220','148,100,204','216,184,240','220,148,188'] },
  { value: 'game-re4', label: 'Resident Evil 4', light: 23, game: true, art: steamHero(2050650), artHigh: steamHero(2050650, true), steamAppId: 2050650, aliases: ['Resident Evil 4','Resident Evil 4 Remake'], effect: 'rain', effectColors: ['164,188,204','132,160,180','196,216,228','148,176,196'] },
  { value: 'game-starfield', label: 'Starfield', light: 24, game: true, art: steamHero(1716740), artHigh: steamHero(1716740, true), steamAppId: 1716740, aliases: ['Starfield'], effect: 'stars', effectColors: ['255,255,255','226,236,248','244,238,224','204,220,240'] },
  { value: 'game-horizon', label: 'Horizon Forbidden West', light: 25, game: true, art: 'https://gmedia.playstation.com/is/image/SIEPDC/horizon-forbidden-west-secondary-keyart-3840x2160-desktop-en-04feb22?wid=1920', artHigh: 'https://gmedia.playstation.com/is/image/SIEPDC/horizon-forbidden-west-secondary-keyart-3840x2160-desktop-en-04feb22?wid=3840', steamAppId: 2420110, aliases: ['Horizon Forbidden West','Horizon Forbidden West Complete Edition'], effect: 'waves2', effectColors: ['112,196,188','232,150,96','156,216,208','244,204,152','236,164,172'] },
  // New Year (V69; colored fireworks since V7.0): golden light and slow
  // colored fireworks behind Home — gold, red, green, cyan, purple,
  // pink and white bursts, one colour per burst.
  // No key art — the light and the effect are the theme. Stays in the
  // list all year; only the midnight salvo is date-bound (ui/newyearfx.js).
  { value: 'ano-novo', label: 'New Year', light: 26, effect: 'fireworks', effectColors: ['255,214,110', '244,92,84', '92,214,124', '72,200,240', '196,132,246', '248,150,196', '255,255,255'] },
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

/**
 * Automatic effect for a library game with no theme of its own. Before
 * this, every unknown game kept the active theme's effect — Limbo,
 * Wreckfest and Forza all showed the same petals. Now each game gets its
 * own effect and palette, stable per game (hashed from its name/appid):
 * well-known titles get a fitting one, dark games (Limbo and friends,
 * whose art is near-black) get graphite shades that don't wash the
 * screen out, and the rest spread over the whole effect pool so
 * neighbours rarely repeat. Returns { effect, effectColors, dark }.
 */
const GRAPHITE = ['64,68,80', '88,94,110', '44,47,58', '112,118,134'];
const DARK_TITLES = /\b(limbo|inside|little nightmares|dead space|outlast|amnesia|hollow knight|dark souls|bloodborne|alien isolation|layers of fear|visage|madison|evil within|silent hill|alan wake|resident evil|devil may cry|doom|control|prey|system shock|soma|observer|hellblade|plague tale|stray)\b/;
const KNOWN_EFFECTS = {
  limbo: ['ps3', GRAPHITE],
  inside: ['ps3', GRAPHITE],
  'little nightmares': ['dust', GRAPHITE],
  wreckfest: ['embers', ['232,140,64', '204,92,44', '244,188,110', '180,72,40']],
  'hollow knight': ['spores', ['148,164,180', '104,124,146', '196,208,220', '128,148,168']],
  'dead space': ['sparks', ['96,140,146', '64,104,112', '140,180,182', '80,120,128']],
  outlast: ['rain', GRAPHITE],
  'alan wake': ['beams', ['150,160,178', '104,116,138', '196,204,216', '128,140,160']],
  'silent hill': ['dust', ['140,146,150', '104,110,116', '176,182,186', '122,128,134']],
  'dark souls': ['embers', ['216,120,56', '172,84,40', '240,170,96', '196,104,52']],
  bloodborne: ['embers', ['196,96,72', '150,66,54', '226,150,112', '172,84,64']],
  'alien isolation': ['grid', ['72,160,156', '44,116,114', '124,200,194', '60,140,136']],
  control: ['rings', ['196,72,72', '150,52,58', '226,130,124', '172,64,68']],
  doom: ['embers', ['232,92,44', '196,56,32', '250,150,80', '216,76,40']],
  cuphead: ['confetti', ['232,196,92', '216,92,72', '92,164,204', '244,224,160']],
  'stardew valley': ['petals', ['244,180,196', '168,216,140', '250,220,160', '196,232,180']],
  terraria: ['pixels', ['96,196,120', '88,172,220', '232,200,92', '196,116,72']],
  fortnite: ['confetti', ['120,200,240', '244,150,196', '160,230,140', '250,220,110']],
  'rocket league': ['beams', ['96,168,250', '250,150,64', '160,210,255', '244,120,52']],
  'fall guys': ['confetti', ['248,150,196', '120,220,220', '250,220,110', '170,150,246']],
  'among us': ['stars', ['220,230,244', '180,200,226', '248,240,220', '200,216,238']],
  'the sims': ['petals', ['140,220,160', '120,200,240', '250,220,160', '196,240,200']],
  'need for speed': ['beams', ['250,150,64', '96,200,240', '244,92,120', '250,210,110']],
  'street fighter': ['sparks', ['250,200,72', '232,92,64', '120,180,250', '250,230,160']],
  'mortal kombat': ['embers', ['232,124,52', '204,72,36', '244,176,84', '250,214,150']],
  tekken: ['sparks', ['150,110,240', '96,200,240', '240,150,90', '210,190,250']],
  'final fantasy': ['ps5', ['150,190,250', '200,226,255', '238,214,160', '180,210,248']],
  'persona 5': ['rings', ['232,56,64', '40,40,48', '250,150,150', '200,44,54']],
  'yakuza': ['neonrain', ['255,90,150', '70,220,240', '250,210,90', '170,120,255']],
  'like a dragon': ['neonrain', ['255,90,150', '70,220,240', '250,210,90', '170,120,255']],
  portal: ['vortex', ['96,200,240', '250,150,64', '170,225,250', '244,180,110']],
  returnal: ['vortex', ['120,220,210', '90,160,240', '190,248,238', '150,120,240']],
  celeste: ['aurora', ['120,230,190', '150,140,250', '250,170,200', '170,248,220']],
  'no man s sky': ['aurora', ['96,230,170', '250,170,110', '120,210,250', '240,140,180']],
  halo: ['xbeams', ['140,220,160', '110,190,250', '210,248,220', '160,230,190']],
  destiny: ['fanbeams', ['240,220,190', '140,190,250', '250,240,220', '190,170,240']],
  hades: ['fanbeams', ['250,180,90', '232,92,64', '252,220,150', '200,120,200']],
  'mass effect': ['sonar', ['96,200,250', '250,150,80', '180,228,252', '140,180,240']],
};
const EFFECT_POOL = [
  'leaves', 'snow', 'rain', 'petals', 'embers', 'sparks', 'golddust',
  'fireflies', 'spores', 'stars', 'pixels', 'maple', 'goldleaves', 'dust',
  'ps3', 'ps4', 'ps5', 'waves2', 'vwaves', 'grid', 'rings', 'beams',
  'xbeams', 'fanbeams', 'aurora', 'vortex', 'sonar',
];
const DARK_POOL = ['ps3', 'ps4', 'dust', 'rain', 'embers', 'spores', 'rings', 'beams', 'grid', 'vwaves', 'aurora', 'sonar', 'xbeams'];
const EFFECT_PALETTES = [
  ['120,190,255', '70,140,240', '190,225,255', '90,165,250'],
  ['250,170,90', '232,120,60', '252,210,150', '240,145,80'],
  ['140,220,170', '90,190,140', '200,242,214', '116,206,156'],
  ['248,160,200', '238,110,172', '252,208,230', '244,136,188'],
  ['184,140,246', '150,100,232', '218,192,252', '168,120,242'],
  ['96,220,230', '52,190,214', '168,242,248', '76,206,224'],
  ['240,214,120', '222,182,76', '250,236,180', '232,200,100'],
  ['160,220,120', '116,196,88', '206,242,176', '140,210,106'],
  ['250,130,110', '232,92,80', '252,182,164', '242,112,96'],
  ['170,200,240', '128,168,226', '214,232,252', '150,186,236'],
];

export function derivedGameEffect(game) {
  if (!game) return null;
  const name = normalizeGameName(game.name);
  if (!name) return null;
  for (const [title, [effect, effectColors]] of Object.entries(KNOWN_EFFECTS)) {
    if (name === title || name.startsWith(title + ' ')) {
      return { effect, effectColors, dark: DARK_TITLES.test(name) };
    }
  }
  // FNV-1a over name + appid: stable per game, spread over the pool.
  let hash = 0x811c9dc5;
  const seed = name + '|' + (game.steamAppId || '');
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const dark = DARK_TITLES.test(name);
  const pool = dark ? DARK_POOL : EFFECT_POOL;
  return {
    effect: pool[hash % pool.length],
    // Dark art keeps graphite tones whatever the shape, so the effect
    // never brightens a near-black background (Limbo's lesson).
    effectColors: dark ? GRAPHITE : EFFECT_PALETTES[(hash >>> 8) % EFFECT_PALETTES.length],
    dark,
  };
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

/**
 * The user's own Home background (System › Appearance › Home Background,
 * ui/themebackground.js): { url, name, source } or null for the theme's own.
 * It stands where the theme's art would (Home's first screen and non-game
 * tiles), with the theme effect still over it; a selected game's own hero
 * still wins on its tile.
 */
export function customBackground() {
  const c = state.settings && state.settings.customBackground;
  return c && typeof c.url === 'string' && c.url ? c : null;
}

export function customBackgroundArt() {
  const c = customBackground();
  return c ? c.url : null;
}

/**
 * How the user's background meets the screen (Home Background › Background
 * Fit): 'cover' fills it cropping, 'contain' shows the whole picture,
 * 'fill' stretches it; zoom 1-2 and the focal point in percent. Saved on
 * the customBackground setting beside the picture; anything malformed
 * falls back to the cover the launcher always used.
 */
export function backgroundFit(c = customBackground()) {
  const clamp = (v, lo, hi, dflt) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
  return {
    fit: ['cover', 'contain', 'fill'].includes(c?.fit) ? c.fit : 'cover',
    zoom: clamp(c?.zoom, 1, 2, 1),
    posX: clamp(c?.posX, 0, 100, 50),
    posY: clamp(c?.posY, 0, 100, 30),
  };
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
