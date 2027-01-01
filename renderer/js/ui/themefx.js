// Dynamic-theme effects over a game theme's key art, in the spirit of the
// PS3's waves, the PS4's floating particles and the PS5's light. One small
// canvas, capped at 30 fps (20 on low quality), paused while asleep/hidden.

import { on, state } from '../state.js';
import { appearance, APPEARANCES, derivedGameEffect, gameThemeForGame } from '../appearance.js';
import { Ps5Particles } from './ps5particles.js';

const root = document.getElementById('hero-bg');
const canvas = document.createElement('canvas');
canvas.className = 'theme-fx';
root.append(canvas);
const ctx = canvas.getContext('2d');

let raf = 0;
let timer = 0;
let last = 0;
let particles = [];
let kind = 'off';
let colors = ['255,255,255'];
let selectedGame = null;
let fadeStarted = 0;

const QUALITY = {
  low: { scale: 0.5, fps: 20, count: 28 },
  medium: { scale: 0.75, fps: 30, count: 46 },
  high: { scale: 1, fps: 30, count: 68 },
  original: { scale: 1, fps: 30, count: 68 },
};

function quality() {
  return QUALITY[state.settings?.themeQuality] || QUALITY.high;
}

function theme() {
  return APPEARANCES.find((a) => a.value === appearance()) || null;
}

// Console-signature effects: the classic PS3/PS4/PS5 ones plus the newer
// double/vertical waves, light grid, rings and beams, and the beams/waves
// family after them (crossed beams, beam fan, aurora, spiral, sonar).
// Picked by hand they still follow the selected game's palette, like the
// classics always did.
const CONSOLE = ['ps3', 'ps4', 'ps5', 'waves2', 'vwaves', 'grid', 'rings', 'beams',
  'xbeams', 'fanbeams', 'aurora', 'vortex', 'sonar', 'ps5fx'];

function effectTheme() {
  const t = theme();
  const gameTheme = t && t.game ? t : null;
  const choice = state.settings?.themeEffect || 'auto';
  // New Year (V69): with the theme on and the effect Automatic, the
  // theme's colored fireworks win over the selected game's effect —
  // otherwise picking the theme would show petals/snow of whatever tile
  // is selected and never its own fireworks. A hand-picked effect still
  // wins, and Off still turns everything off.
  if (choice === 'auto' && t && t.value === 'ano-novo') return t;
  // Automatic follows the selected library game: its own theme when it has
  // one, else a derived effect of its own (dark games like Limbo get
  // graphite tones), else the active game theme. Manual natural effects
  // (leaves, snow…) keep their own colours and don't follow the game.
  if (choice === 'auto' || CONSOLE.includes(choice)) {
    return gameThemeForGame(selectedGame) || derivedGameEffect(selectedGame) || gameTheme;
  }
  return gameTheme;
}

// Every effect can also be picked by hand in Settings. A manual pick keeps
// its own natural colours (a leaf is green/autumn, snow is white) whatever
// theme is on and does not follow the selected game; Effect Colour can
// still tint over it. Maple/embers/sparks/golden dust are colour variants
// of the leaf/ember shapes.
const MANUAL = {
  leaves: ['92,160,64', '140,184,72', '196,132,52', '216,164,64', '72,140,72'],
  maple: ['204,72,56', '176,44,44', '220,116,72', '188,60,52'],
  goldleaves: ['216,172,76', '196,140,52', '238,208,132', '224,188,96'],
  snow: ['255,255,255', '238,246,252', '214,232,244', '246,250,253'],
  rain: ['168,190,205', '138,164,184', '196,214,226', '154,176,194'],
  neonrain: ['255,45,170', '0,225,255', '150,70,255', '255,225,45'],
  confetti: ['72,184,104', '232,196,72', '216,92,132', '72,164,204', '232,138,72', '150,116,196'],
  petals: ['244,164,188', '250,205,220', '232,132,164', '255,238,244'],
  embers: ['232,124,52', '204,72,36', '244,176,84', '250,214,150'],
  sparks: ['176,116,220', '232,156,84', '112,196,220', '238,204,128'],
  golddust: ['232,196,132', '216,172,104', '244,224,180', '204,160,96'],
  fireflies: ['196,220,112', '232,220,128', '164,204,116', '220,232,150'],
  spores: ['154,196,132', '116,168,104', '196,220,164', '136,184,116'],
  stars: ['255,255,255', '226,236,248', '244,238,224', '204,220,240'],
  pixels: ['96,172,72', '88,196,190', '224,184,72', '196,72,64', '88,128,196', '238,238,232'],
  fireworks: ['255,214,110', '244,92,84', '92,214,124', '72,200,240', '196,132,246', '248,150,196', '255,255,255'],
};

// The classic PlayStation blues, for the manual effects with no game theme.
const CLASSIC = {
  ps3: ['120,190,255', '70,140,240', '190,225,255', '90,165,250'],
  ps4: ['140,200,255', '200,230,255', '100,170,245', '230,245,255'],
  ps5: ['220,235,255', '160,200,250', '255,255,255', '190,220,255'],
  waves2: ['110,200,240', '80,160,235', '180,230,252', '130,215,245'],
  vwaves: ['150,140,250', '110,105,235', '205,198,252', '175,168,248'],
  grid: ['80,220,230', '255,90,200', '140,240,248', '200,120,250'],
  rings: ['160,210,255', '110,175,250', '215,238,255', '185,225,252'],
  beams: ['200,225,255', '150,195,250', '240,248,255', '175,212,252'],
  xbeams: ['170,150,250', '120,170,250', '215,200,252', '150,130,240'],
  fanbeams: ['250,214,140', '160,200,250', '252,236,196', '200,225,255'],
  aurora: ['96,230,170', '64,200,220', '150,120,250', '140,242,200'],
  vortex: ['190,130,250', '120,160,250', '240,170,220', '160,110,240'],
  sonar: ['80,230,210', '96,200,250', '170,248,232', '64,190,200'],
};

// "Effect Colour" in Settings: shades of one chosen colour over any
// effect (shape and motion unchanged); Automatic keeps each game's own.
const EFFECT_COLORS = {
  white: ['255,255,255', '238,242,248', '214,224,238', '246,248,252'],
  gold: ['238,196,92', '216,164,56', '250,224,150', '226,182,76'],
  blue: ['96,168,250', '56,128,238', '156,204,255', '76,148,244'],
  red: ['244,92,84', '220,56,56', '252,150,132', '232,72,64'],
  green: ['92,214,124', '52,184,92', '156,236,176', '72,200,108'],
  pink: ['248,150,196', '238,104,168', '252,204,226', '244,128,184'],
  purple: ['184,132,246', '150,92,232', '216,186,252', '166,112,240'],
  orange: ['250,150,64', '238,116,36', '252,196,120', '244,132,52'],
  cyan: ['72,220,240', '36,192,224', '156,240,248', '56,206,232'],
  turquoise: ['64,216,196', '36,188,168', '140,238,224', '52,202,184'],
  lilac: ['208,172,246', '186,140,236', '232,214,252', '198,158,242'],
  silver: ['196,204,216', '160,170,186', '228,234,242', '180,190,204'],
  copper: ['216,140,88', '190,108,60', '238,182,130', '204,124,72'],
  // Black, as graphite shades: dark enough to read as black over a bright
  // cover, light enough to still show over a black one (Limbo's art) —
  // the waves draw additively, so a true 0,0,0 would vanish there.
  black: ['64,68,80', '88,94,110', '44,47,58', '112,118,134'],
};

function wanted() {
  if (state.asleep || document.hidden || state.settings?.reduceMotion) return 'off';
  const choice = state.settings?.themeEffect || 'auto';
  if (choice === 'off') return 'off';
  // Manual effects run with or without a game theme and never follow the
  // selected game; Automatic needs a theme to follow.
  if (choice !== 'auto') return choice;
  const t = effectTheme();
  return t ? t.effect || 'ps5' : 'off';
}

/** The game selected on Home/in a hub (null: a non-game tile or none). */
export function setThemeFxGame(game) {
  const next = game || null;
  if (next === selectedGame || (next && selectedGame && next.id && next.id === selectedGame.id)) return;
  selectedGame = next;
  syncThemeFx();
}

function resize() {
  const q = quality();
  const w = Math.min(1920, Math.round(window.innerWidth * q.scale));
  const h = Math.min(1080, Math.round(window.innerHeight * q.scale));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = Math.max(2, w);
    canvas.height = Math.max(2, h);
    seed();
  }
}

function spawn(anywhere = false) {
  const w = canvas.width;
  const h = canvas.height;
  return {
    x: Math.random() * w,
    y: anywhere ? Math.random() * h : -20,
    r: 0.8 + Math.random() * 2.2,
    vx: -12 + Math.random() * 24,
    vy: 12 + Math.random() * 34,
    ph: Math.random() * Math.PI * 2,
    rot: Math.random() * Math.PI,
    vr: -1 + Math.random() * 2,
    a: 0.34 + Math.random() * 0.42,
    g: Math.floor(Math.random() * 4),
    c: colors[Math.floor(Math.random() * colors.length)],
  };
}

function seed() {
  particles = Array.from({ length: quality().count }, () => spawn(true));
}

function fadeScale(now) {
  return fadeStarted ? Math.min(1, Math.max(0.18, (now - fadeStarted) / 450)) : 1;
}

function waveY(u, t, band, h) {
  // Two slow sines per ribbon, each band drifting at its own pace (parallax),
  // like the XMB wave breathing across the screen.
  const baseY = h * (0.52 + band * 0.075);
  const amp = h * (0.045 + band * 0.014);
  const speed = 0.16 + band * 0.045;
  return baseY
    + Math.sin(u * 3.6 + t * speed + band * 1.15) * amp
    + Math.sin(u * 7.5 - t * speed * 0.6 + band * 2.1) * amp * 0.38
    + Math.sin(u * 1.7 + t * 0.07 + band) * amp * 0.5;
}

function drawMotes(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  // XMB light motes rising gently through the ribbons.
  for (const p of particles) {
    p.x += (p.vx * 0.35 + Math.sin(t * 0.7 + p.ph) * 5) * dt;
    p.y -= p.vy * 0.42 * dt;
    if (p.y < -16 || p.x < -16 || p.x > w + 16) Object.assign(p, spawn(false), { y: h + 12 });
    const tw = 0.6 + 0.4 * Math.sin(t * 1.6 + p.ph);
    const glow = p.r * 3.4;
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glow);
    g.addColorStop(0, `rgba(${p.c},${0.75 * tw * fade})`);
    g.addColorStop(1, `rgba(${p.c},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, glow, 0, Math.PI * 2);
    ctx.fill();
  }
}

// One XMB ribbon family. flip mirrors it to the top of the screen (double
// waves: two families breathing toward each other), vertical turns the
// ribbons upright along the sides.
function drawRibbons(t, now, { bands = 5, flip = false, vertical = false } = {}) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  const span = vertical ? h : w;
  const depth0 = vertical ? w : h;
  const point = (u, band) => {
    let d = waveY(u, t, band, depth0);
    if (flip) d = depth0 - d;
    return vertical ? [d, u * span] : [u * span, d];
  };
  // Ribbons back to front: a filled translucent band under each crest with
  // a soft falloff, then the bright crest line itself.
  for (let band = bands - 1; band >= 0; band--) {
    const c = colors[(band + (flip ? 2 : 0)) % colors.length];
    const depth = 1 - band / bands; // front ribbons brighter
    const path = () => {
      ctx.beginPath();
      for (let i = 0; i <= span; i += 8) {
        const [x, y] = point(i / span, band);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    };
    const edge = flip ? 0 : depth0;
    const crest = vertical
      ? ctx.createLinearGradient(flip ? w : w * 0.55, 0, edge, 0)
      : ctx.createLinearGradient(0, flip ? h * 0.7 : h * 0.3, 0, edge);
    crest.addColorStop(0, `rgba(${c},${0.16 * depth * fade})`);
    crest.addColorStop(0.55, `rgba(${c},${0.07 * depth * fade})`);
    crest.addColorStop(1, `rgba(${c},0)`);
    ctx.save();
    path();
    if (vertical) { ctx.lineTo(edge, h); ctx.lineTo(edge, 0); }
    else { ctx.lineTo(w, edge); ctx.lineTo(0, edge); }
    ctx.closePath();
    ctx.fillStyle = crest;
    ctx.fill();
    ctx.restore();
    // Wide soft glow under a thin bright crest: light, not a drawn line.
    for (const [width, alpha] of [[h * 0.035, 0.05], [h * 0.014, 0.12], [Math.max(1.2, h * 0.0035), 0.5]]) {
      path();
      ctx.strokeStyle = `rgba(${c},${alpha * depth * fade})`;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
  }
}

function drawWaves(t, dt, now) {
  ctx.globalCompositeOperation = 'lighter';
  if (kind === 'waves2') {
    // Double waves: the XMB family below and its mirror above, meeting in
    // the middle of the screen.
    drawRibbons(t, now, { bands: 4 });
    drawRibbons(t, now, { bands: 4, flip: true });
  } else if (kind === 'vwaves') {
    // Vertical waves: ribbons standing upright, drifting in from both
    // sides like curtains of light.
    drawRibbons(t, now, { bands: 4, vertical: true });
    drawRibbons(t, now, { bands: 4, vertical: true, flip: true });
  } else {
    drawRibbons(t, now, { bands: 5 });
  }
  drawMotes(t, dt, now);
  ctx.globalCompositeOperation = 'source-over';
}

// Light grid: a perspective floor of glowing lines running to a horizon,
// like a retro console dashboard, scrolling slowly toward the viewer.
function drawGrid(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  const horizon = h * 0.64;
  ctx.globalCompositeOperation = 'lighter';
  // Horizon glow.
  const glow = ctx.createLinearGradient(0, horizon - h * 0.16, 0, horizon + h * 0.05);
  glow.addColorStop(0, `rgba(${colors[0]},0)`);
  glow.addColorStop(0.8, `rgba(${colors[0]},${0.16 * fade})`);
  glow.addColorStop(1, `rgba(${colors[0]},0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, horizon - h * 0.16, w, h * 0.21);
  ctx.lineCap = 'round';
  // Rails converging to the vanishing point.
  for (let i = -10; i <= 10; i++) {
    const c = colors[Math.abs(i) % colors.length];
    ctx.beginPath();
    ctx.moveTo(w / 2 + i * w * 0.012, horizon);
    ctx.lineTo(w / 2 + i * w * 0.14, h);
    ctx.strokeStyle = `rgba(${c},${0.30 * fade})`;
    ctx.lineWidth = Math.max(1, h * 0.0022);
    ctx.stroke();
  }
  // Cross lines rushing toward the viewer (exponential spacing).
  const rows = 14;
  for (let i = 0; i < rows; i++) {
    const u = ((i / rows) + (t * 0.055) % (1 / rows)) ** 2.1;
    const y = horizon + u * (h - horizon);
    const c = colors[i % colors.length];
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.strokeStyle = `rgba(${c},${(0.06 + u * 0.4) * fade})`;
    ctx.lineWidth = Math.max(1, h * (0.0015 + u * 0.004));
    ctx.stroke();
  }
  drawMotes(t, dt, now);
  ctx.globalCompositeOperation = 'source-over';
}

// Light rings: soft ellipses expanding from low centre, like ripples of
// light on a console home screen, each fading as it grows.
function drawRings(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  const cx = w / 2;
  const cy = h * 0.60;
  ctx.globalCompositeOperation = 'lighter';
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, h * 0.30);
  core.addColorStop(0, `rgba(${colors[0]},${0.14 * fade})`);
  core.addColorStop(1, `rgba(${colors[0]},0)`);
  ctx.fillStyle = core;
  ctx.fillRect(cx - h * 0.3, cy - h * 0.3, h * 0.6, h * 0.6);
  const rings = 6;
  for (let i = 0; i < rings; i++) {
    const u = ((t * 0.07) + i / rings) % 1;
    const rx = (0.06 + u * 0.62) * w;
    const c = colors[i % colors.length];
    const alpha = Math.sin(u * Math.PI) * 0.5 * fade;
    for (const [width, a] of [[h * 0.016, alpha * 0.25], [Math.max(1.2, h * 0.003), alpha]]) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, rx * 0.40, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${c},${a})`;
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }
  drawMotes(t, dt, now);
  ctx.globalCompositeOperation = 'source-over';
}

// Light beams: broad diagonal shafts sweeping slowly across the art, like
// stage light over a console dashboard.
function drawBeams(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  ctx.globalCompositeOperation = 'lighter';
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-0.42);
  const span = w * 1.7;
  for (let i = 0; i < 5; i++) {
    const u = (((t * 0.016) + i / 5) % 1.25) - 0.125;
    const x = (u - 0.5) * span;
    const bw = w * (0.05 + (i % 3) * 0.035);
    const c = colors[i % colors.length];
    const beam = ctx.createLinearGradient(x - bw, 0, x + bw, 0);
    beam.addColorStop(0, `rgba(${c},0)`);
    beam.addColorStop(0.5, `rgba(${c},${0.13 * fade})`);
    beam.addColorStop(1, `rgba(${c},0)`);
    ctx.fillStyle = beam;
    ctx.fillRect(x - bw, -h, bw * 2, h * 2);
  }
  ctx.restore();
  drawMotes(t, dt, now);
  ctx.globalCompositeOperation = 'source-over';
}

// Crossed beams: two beam families sweeping against each other, crossing
// in a slow X over the art — Light Beams with a second, mirrored stage.
function drawCrossedBeams(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  ctx.globalCompositeOperation = 'lighter';
  for (const [angle, phase, dir] of [[-0.42, 0, 1], [0.42, 0.37, -1]]) {
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(angle);
    const span = w * 1.7;
    for (let i = 0; i < 4; i++) {
      const u = ((((t * 0.014 * dir) + phase + i / 4) % 1.25) + 1.25) % 1.25 - 0.125;
      const x = (u - 0.5) * span;
      const bw = w * (0.04 + (i % 3) * 0.03);
      const c = colors[(i + (dir < 0 ? 2 : 0)) % colors.length];
      const beam = ctx.createLinearGradient(x - bw, 0, x + bw, 0);
      beam.addColorStop(0, `rgba(${c},0)`);
      beam.addColorStop(0.5, `rgba(${c},${0.145 * fade})`);
      beam.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = beam;
      ctx.fillRect(x - bw, -h, bw * 2, h * 2);
    }
    ctx.restore();
  }
  drawMotes(t, dt, now);
  ctx.globalCompositeOperation = 'source-over';
}

// Beam fan: shafts of light fanning out of the bottom-left corner, each
// swaying at its own pace like searchlights over a console dashboard.
function drawBeamFan(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  const ox = -w * 0.04;
  const oy = h * 1.04;
  const reach = Math.hypot(w, h) * 1.15;
  ctx.globalCompositeOperation = 'lighter';
  const core = ctx.createRadialGradient(ox, oy, 0, ox, oy, h * 0.55);
  core.addColorStop(0, `rgba(${colors[0]},${0.20 * fade})`);
  core.addColorStop(1, `rgba(${colors[0]},0)`);
  ctx.fillStyle = core;
  ctx.fillRect(0, h * 0.45, w * 0.6, h * 0.55);
  for (let i = 0; i < 7; i++) {
    const sway = Math.sin(t * (0.10 + i * 0.017) + i * 1.3) * 0.045;
    const a = -1.42 + i * 0.185 + sway; // from near-vertical to shallow
    const half = 0.030 + (i % 3) * 0.012;
    const c = colors[i % colors.length];
    const beam = ctx.createRadialGradient(ox, oy, 0, ox, oy, reach);
    beam.addColorStop(0, `rgba(${c},${0.16 * fade})`);
    beam.addColorStop(0.55, `rgba(${c},${0.07 * fade})`);
    beam.addColorStop(1, `rgba(${c},0)`);
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.arc(ox, oy, reach, a - half, a + half);
    ctx.closePath();
    ctx.fillStyle = beam;
    ctx.fill();
  }
  drawMotes(t, dt, now);
  ctx.globalCompositeOperation = 'source-over';
}

// Aurora: wavy curtains of light hanging from the top of the screen,
// their lower edge rippling and vertical streaks shimmering through them,
// like a dynamic theme's northern lights.
function drawAurora(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  ctx.globalCompositeOperation = 'lighter';
  const topY = (u, band) => h * (0.02 + band * 0.075)
    + Math.sin(u * 4.2 + t * (0.14 + band * 0.04) + band * 1.6) * h * 0.035
    + Math.sin(u * 9.0 - t * 0.09 + band) * h * 0.014;
  const depth = (u, band) => h * (0.30 - band * 0.045)
    * (0.72 + 0.28 * Math.sin(u * 5.5 - t * 0.11 + band * 2.2));
  for (let band = 2; band >= 0; band--) {
    const c = colors[band % colors.length];
    const curtain = ctx.createLinearGradient(0, 0, 0, h * 0.52);
    curtain.addColorStop(0, `rgba(${c},${0.05 * fade})`);
    curtain.addColorStop(0.35, `rgba(${c},${0.15 * fade})`);
    curtain.addColorStop(1, `rgba(${c},0)`);
    ctx.beginPath();
    for (let x = 0; x <= w; x += 10) {
      const y = topY(x / w, band);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    for (let x = w; x >= 0; x -= 10) ctx.lineTo(x, topY(x / w, band) + depth(x / w, band));
    ctx.closePath();
    ctx.fillStyle = curtain;
    ctx.fill();
    // Bright rippling lower edge, the aurora's signature line.
    ctx.beginPath();
    for (let x = 0; x <= w; x += 10) {
      const y = topY(x / w, band) + depth(x / w, band);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = `rgba(${c},${0.30 * fade})`;
    ctx.lineWidth = Math.max(1.2, h * 0.003);
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  // Vertical streaks shimmering down through the front curtain.
  ctx.lineCap = 'round';
  for (let x = 6; x < w; x += Math.max(12, w / 110)) {
    const u = x / w;
    const shimmer = 0.5 + 0.5 * Math.sin(u * 46 - t * 1.7 + Math.sin(u * 7 + t * 0.3) * 2.4);
    const c = colors[Math.floor(u * 9) % colors.length];
    ctx.beginPath();
    ctx.moveTo(x, topY(u, 0));
    ctx.lineTo(x, topY(u, 0) + depth(u, 0) * (0.55 + shimmer * 0.45));
    ctx.strokeStyle = `rgba(${c},${0.10 * shimmer * fade})`;
    ctx.lineWidth = Math.max(1, w * 0.0022);
    ctx.stroke();
  }
  drawMotes(t, dt, now);
  ctx.globalCompositeOperation = 'source-over';
}

// Spiral waves: three glowing arms turning slowly out of a bright core,
// like a galaxy/vortex dynamic theme, flattened a little to sit on the art.
function drawVortex(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  const cx = w * 0.66;
  const cy = h * 0.44;
  ctx.globalCompositeOperation = 'lighter';
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, h * 0.34);
  core.addColorStop(0, `rgba(${colors[0]},${0.18 * fade})`);
  core.addColorStop(1, `rgba(${colors[0]},0)`);
  ctx.fillStyle = core;
  ctx.fillRect(cx - h * 0.34, cy - h * 0.34, h * 0.68, h * 0.68);
  ctx.lineCap = 'round';
  for (let arm = 0; arm < 3; arm++) {
    const c = colors[arm % colors.length];
    const path = () => {
      ctx.beginPath();
      for (let th = 0; th <= Math.PI * 4.4; th += 0.14) {
        const r = 10 + th * h * 0.052;
        const a = th + arm * (Math.PI * 2 / 3) + t * 0.07;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r * 0.62;
        if (th === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    };
    for (const [width, alpha] of [[h * 0.030, 0.045], [h * 0.012, 0.11], [Math.max(1.2, h * 0.0032), 0.42]]) {
      path();
      ctx.strokeStyle = `rgba(${c},${alpha * fade})`;
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }
  drawMotes(t, dt, now);
  ctx.globalCompositeOperation = 'source-over';
}

// Sonar waves: full circles pinging out of a point low on the art, with a
// rotating sweep and blips that flare as it passes — a radar dashboard.
function drawSonar(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  const cx = w * 0.72;
  const cy = h * 0.80;
  ctx.globalCompositeOperation = 'lighter';
  const rings = 5;
  for (let i = 0; i < rings; i++) {
    const u = ((t * 0.055) + i / rings) % 1;
    const r = (0.04 + u * 0.78) * w;
    const c = colors[i % colors.length];
    const alpha = Math.sin(u * Math.PI) * 0.42 * fade;
    for (const [width, a] of [[h * 0.014, alpha * 0.25], [Math.max(1.2, h * 0.003), alpha]]) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${c},${a})`;
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }
  // The sweep: a soft wedge with a bright leading edge, turning slowly.
  const sweep = t * 0.32;
  const reach = w * 0.82;
  const wedge = ctx.createRadialGradient(cx, cy, 0, cx, cy, reach);
  wedge.addColorStop(0, `rgba(${colors[0]},${0.13 * fade})`);
  wedge.addColorStop(1, `rgba(${colors[0]},0)`);
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, reach, sweep - 0.55, sweep);
  ctx.closePath();
  ctx.fillStyle = wedge;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(sweep) * reach, cy + Math.sin(sweep) * reach);
  ctx.strokeStyle = `rgba(${colors[0]},${0.35 * fade})`;
  ctx.lineWidth = Math.max(1.2, h * 0.003);
  ctx.lineCap = 'round';
  ctx.stroke();
  // Blips flare when the sweep crosses them, then fade until the next pass.
  const blips = [[0.30, -2.4], [0.52, -1.5], [0.40, -0.6], [0.66, -2.9], [0.24, 2.6], [0.58, 1.9]];
  blips.forEach(([dist, ang], i) => {
    let behind = (sweep - ang) % (Math.PI * 2);
    if (behind < 0) behind += Math.PI * 2;
    const flare = Math.max(0, 1 - behind / 2.2);
    if (flare <= 0.02) return;
    const x = cx + Math.cos(ang) * dist * w;
    const y = cy + Math.sin(ang) * dist * w;
    const c = colors[(i + 1) % colors.length];
    const glow = h * 0.022 * (0.6 + flare);
    const g = ctx.createRadialGradient(x, y, 0, x, y, glow);
    g.addColorStop(0, `rgba(${c},${0.8 * flare * fade})`);
    g.addColorStop(1, `rgba(${c},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, glow, 0, Math.PI * 2);
    ctx.fill();
  });
  drawMotes(t, dt, now);
  ctx.globalCompositeOperation = 'source-over';
}

function drawParticles(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const rising = ['ps4', 'ps5', 'fireflies', 'pixels', 'dust', 'embers', 'sparks', 'golddust', 'spores'].includes(kind);
  const rain = kind === 'rain' || kind === 'neonrain';
  ctx.globalCompositeOperation = ['ps5', 'ps4', 'fireflies', 'neonrain', 'dust', 'embers', 'sparks', 'golddust', 'spores', 'stars'].includes(kind) ? 'lighter' : 'source-over';
  for (const p of particles) {
    const sway = Math.sin(t * 1.4 + p.ph) * (rain ? 2 : kind === 'stars' ? 1.5 : kind === 'spores' ? 9 : 14);
    p.x += (p.vx + sway) * dt;
    const depthSpeed = kind === 'ps4' ? 0.35 + (p.g / 3) * 0.9 : kind === 'ps5' ? 0.22 + (p.g / 3) * 0.4 : 1;
    p.y += (kind === 'stars' ? p.vy * 0.04 : rising ? -p.vy * (kind === 'spores' ? 0.32 : depthSpeed) : p.vy * (rain ? 5.2 : 1)) * dt;
    p.rot += p.vr * dt;
    if (p.y < -24 || p.y > h + 24 || p.x < -24 || p.x > w + 24) Object.assign(p, spawn(false), { y: rising ? h + 16 : -16 });
    const tw = rain ? 1 : 0.78 + Math.sin(t * 2 + p.ph) * 0.22;
    ctx.globalAlpha = Math.min(1, p.a * tw * fadeScale(now));
    ctx.fillStyle = `rgb(${p.c})`;
    ctx.strokeStyle = `rgb(${p.c})`;
    if (rain) {
      // Elongated slanted streak with a droplet head at the bottom.
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1.2, p.r * 0.58);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - 4, p.y + 20 + p.r * 6);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x - 4, p.y + 20 + p.r * 6, Math.max(1, p.r * 0.45), 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'pixels' || kind === 'confetti') {
      ctx.save();
      ctx.translate(p.x, p.y);
      if (kind === 'confetti') {
        // Paper rectangle tumbling as it falls.
        ctx.rotate(p.rot);
        ctx.scale(1, 0.35 + 0.65 * Math.abs(Math.cos(t * 3 + p.ph)));
        const s = p.r * 2.9;
        ctx.fillRect(-s / 2, -s * 0.22, s, s * 0.45);
      } else {
        // Blocky pixel with a darker edge and a light top, like a game block.
        const s = p.r * 2.1;
        ctx.fillRect(-s / 2, -s / 2, s, s);
        ctx.strokeStyle = 'rgba(0,0,0,0.35)';
        ctx.lineWidth = Math.max(0.8, p.r * 0.3);
        ctx.strokeRect(-s / 2, -s / 2, s, s);
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.fillRect(-s / 2, -s / 2, s, s * 0.28);
      }
      ctx.restore();
    } else if (kind === 'maple') {
      // Lobed maple leaf: five pointed lobes fanning from a stem.
      const s = p.r * 4.6;
      ctx.globalAlpha = Math.min(1, p.a * 1.5 * fadeScale(now));
      ctx.save(); ctx.translate(p.x, p.y);
      ctx.rotate(p.rot + Math.sin(t * 1.4 + p.ph) * 0.6);
      ctx.scale(1, 0.6 + 0.4 * Math.abs(Math.cos(t * 2 + p.ph)));
      ctx.beginPath();
      const lobes = [[0,-1],[0.55,-0.75],[0.95,-0.15],[0.6,0.35],[0.18,0.28],[0.1,0.75],[-0.1,0.75],[-0.18,0.28],[-0.6,0.35],[-0.95,-0.15],[-0.55,-0.75]];
      lobes.forEach(([lx,ly],i)=> i?ctx.lineTo(lx*s,ly*s):ctx.moveTo(lx*s,ly*s));
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle='rgba(60,0,0,0.3)'; ctx.lineWidth=Math.max(0.8,p.r*0.3);
      ctx.beginPath(); ctx.moveTo(0,s*0.7); ctx.lineTo(0,s*1.15); ctx.stroke();
      ctx.restore();
    } else if (kind === 'petals' || kind === 'leaves' || kind === 'goldleaves') {
      // Real leaf/petal silhouette: pointed oval from two quadratic curves,
      // fluttering as it falls, with a subtle darker central vein.
      const petal = kind === 'petals';
      const len = p.r * (petal ? 5.2 : 8.2);
      const wid = p.r * (petal ? 1.7 : 1.9);
      if (!petal) ctx.globalAlpha = Math.min(1, p.a * 1.5 * fadeScale(now));
      const bulge = petal ? len * 0.16 : 0; // petals rounder, leaves pointed
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot + Math.sin(t * 1.4 + p.ph) * 0.6);
      ctx.scale(1, 0.55 + 0.45 * Math.abs(Math.cos(t * 2 + p.ph)));
      ctx.beginPath();
      ctx.moveTo(len / 2, 0);
      ctx.quadraticCurveTo(bulge, -wid, -len / 2, 0);
      ctx.quadraticCurveTo(bulge, wid, len / 2, 0);
      ctx.fill();
      ctx.strokeStyle = petal ? 'rgba(90,0,40,0.16)' : 'rgba(0,40,0,0.24)';
      ctx.lineWidth = Math.max(0.8, p.r * 0.26);
      ctx.beginPath();
      ctx.moveTo(-len / 2 + p.r * 0.5, 0);
      ctx.lineTo(len / 2 - p.r * 0.5, 0);
      ctx.stroke();
      ctx.restore();
    } else if (kind === 'snow') {
      // Six-arm flake, slowly turning, instead of a plain dot.
      const s = p.r * 2.0;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot * 0.5);
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1, p.r * 0.42);
      ctx.beginPath();
      for (let arm = 0; arm < 6; arm++) {
        const a = (arm * Math.PI) / 3;
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * s, Math.sin(a) * s);
        const bx = Math.cos(a) * s * 0.62;
        const by = Math.sin(a) * s * 0.62;
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(a + 0.7) * s * 0.34, by + Math.sin(a + 0.7) * s * 0.34);
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(a - 0.7) * s * 0.34, by + Math.sin(a - 0.7) * s * 0.34);
      }
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(0.9, p.r * 0.45), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (kind === 'dust' || kind === 'golddust') {
      // Dust: soft round motes drifting, no streaks — golden dust glows
      // warm and round, plain dust is a faint tan haze mote.
      const pulse = 0.6 + 0.4 * Math.sin(t * 1.8 + p.ph);
      const glow = p.r * (kind === 'golddust' ? 4.2 : 3.2) * pulse;
      ctx.globalAlpha = Math.min(1, p.a * (kind === 'golddust' ? 0.95 : 0.6) * fadeScale(now));
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glow);
      g.addColorStop(0, `rgba(${p.c},0.95)`);
      g.addColorStop(0.35, `rgba(${p.c},0.45)`);
      g.addColorStop(1, `rgba(${p.c},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, glow, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = `rgb(${p.c})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(1, p.r * 0.62), 0, Math.PI * 2); ctx.fill();
    } else if (kind === 'sparks') {
      // Sparks: sharp four-ray starburst flickering, not a streak or dot.
      const flick = 0.5 + 0.5 * Math.abs(Math.sin(t * 7 + p.ph * 4));
      const s = p.r * 3.4 * (0.6 + 0.6 * flick);
      ctx.globalAlpha = Math.min(1, p.a * (0.5 + flick) * fadeScale(now));
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.lineCap = 'round'; ctx.lineWidth = Math.max(1, p.r * 0.42);
      ctx.beginPath();
      for (let ray = 0; ray < 4; ray++) {
        const a = ray * Math.PI / 2;
        ctx.moveTo(Math.cos(a) * s * 0.25, Math.sin(a) * s * 0.25);
        ctx.lineTo(Math.cos(a) * s, Math.sin(a) * s);
      }
      ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, Math.max(0.9, p.r * 0.5), 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    } else if (kind === 'embers') {
      // Ember: short flickering streak rising, brighter at the head.
      const flick = 0.65 + 0.35 * Math.sin(t * 9 + p.ph * 3);
      ctx.globalAlpha = Math.min(1, p.a * flick * fadeScale(now));
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1.1, p.r * 0.55);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y + p.r * 2.6);
      ctx.lineTo(p.x + Math.sin(t * 3 + p.ph) * 2, p.y - p.r * 1.6);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x, p.y - p.r * 1.6, Math.max(0.9, p.r * 0.5), 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'spores' || kind === 'stars') {
      // Spores: soft green motes drifting up. Stars: a twinkling four-point
      // sparkle with a solid core, hanging almost still.
      const pulse = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * (kind === 'stars' ? 2.8 : 1.1) + p.ph));
      ctx.globalAlpha = Math.min(1, p.a * pulse * fadeScale(now));
      const glow = p.r * (kind === 'stars' ? 3.6 : 3.0) * (0.7 + 0.5 * pulse);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glow);
      g.addColorStop(0, `rgba(${p.c},0.9)`);
      g.addColorStop(1, `rgba(${p.c},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, glow, 0, Math.PI * 2);
      ctx.fill();
      if (kind === 'stars') {
        const s2 = p.r * 3.2 * (0.6 + 0.6 * pulse);
        ctx.strokeStyle = `rgba(${p.c},0.85)`;
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(0.8, p.r * 0.34);
        ctx.beginPath();
        ctx.moveTo(p.x - s2, p.y); ctx.lineTo(p.x + s2, p.y);
        ctx.moveTo(p.x, p.y - s2); ctx.lineTo(p.x, p.y + s2);
        ctx.stroke();
      }
      ctx.fillStyle = `rgb(${p.c})`;
      if (kind === 'spores') {
        // Cluster of three tiny fuzzy motes, unlike a single glow dot.
        for (const [ox, oy, orr] of [[0,0,0.55],[p.r*1.1,p.r*0.5,0.38],[-p.r*0.9,p.r*0.7,0.32]]) {
          ctx.beginPath(); ctx.arc(p.x + ox, p.y + oy, Math.max(0.8, p.r * orr), 0, Math.PI * 2); ctx.fill();
        }
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.9, p.r * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (kind === 'ps4' || kind === 'ps5') {
      // PS4: light points floating up with real depth — far ones small and
      // sharp, near ones big, soft and faint, like the stock PS4 backdrop.
      // PS5: the same field as slow, wide, gently pulsing orbs of light.
      const depth = p.g / 3; // 0 far .. 1 near
      const pulse = kind === 'ps5'
        ? 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(t * 0.9 + p.ph))
        : 0.8 + 0.2 * Math.sin(t * 1.3 + p.ph);
      const glow = p.r * (kind === 'ps5' ? 6.5 + depth * 5 : 2.6 + depth * 4.6) * (0.8 + 0.35 * pulse);
      ctx.globalAlpha = Math.min(1, p.a * (kind === 'ps5' ? 0.5 : 0.95 - depth * 0.45) * pulse * fadeScale(now));
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glow);
      g.addColorStop(0, `rgba(${p.c},${kind === 'ps5' ? 0.55 : 0.95 - depth * 0.5})`);
      g.addColorStop(0.4, `rgba(${p.c},${kind === 'ps5' ? 0.22 : 0.4 - depth * 0.2})`);
      g.addColorStop(1, `rgba(${p.c},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, glow, 0, Math.PI * 2);
      ctx.fill();
      if (kind === 'ps4' && depth < 0.7) {
        // Only the far/mid points keep a solid core; near ones stay bokeh.
        ctx.globalAlpha = Math.min(1, p.a * pulse * fadeScale(now));
        ctx.fillStyle = `rgb(${p.c})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.8, p.r * (0.34 + depth * 0.3)), 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // Fireflies: glowing dot with a pulsing halo.
      const pulse = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * 2.4 + p.ph));
      ctx.globalAlpha = Math.min(1, p.a * tw * pulse * fadeScale(now));
      const glow = p.r * 4.8 * (0.7 + 0.5 * pulse);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glow);
      g.addColorStop(0, `rgba(${p.c},0.95)`);
      g.addColorStop(1, `rgba(${p.c},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, glow, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgb(${p.c})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.9, p.r * 0.55), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

// Colored fireworks (New Year theme, V69, colored since V7.0; also
// pickable by hand as "Colored Fireworks"): rockets rise slowly from
// the bottom edge leaving a short trail in their own colour, then
// burst into a ring of sparks of that colour (a few white/gold
// accents) that drift
// down and fade. Same canvas, same 30 fps cap, same pause asleep/hidden
// as every effect — the counts follow the quality setting like the
// particle fields do. The midnight salvo (ui/newyearfx.js) is its own
// short overlay; this is the quiet everyday effect behind Home.
let rockets = [];
let bursts = [];
let nextRocket = 0;

function launchRocket(w, h) {
  return {
    x: w * (0.08 + Math.random() * 0.84),
    y: h + 6,
    vy: -(h * (0.30 + Math.random() * 0.10)), // slow rise, ~2-3 s
    burstY: h * (0.14 + Math.random() * 0.34),
    c: colors[Math.floor(Math.random() * colors.length)],
    trail: [],
  };
}

function drawFireworks(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  const maxRockets = Math.max(3, Math.round(quality().count / 11));
  // First frame: rockets already climbing and a burst already open, so
  // the theme never starts from an empty sky.
  if (!rockets.length && !bursts.length && !drawFireworks.seeded) {
    drawFireworks.seeded = true;
    for (let i = 0; i < maxRockets; i++) {
      const r = launchRocket(w, h);
      r.y = h * (0.35 + Math.random() * 0.55);
      rockets.push(r);
    }
    for (let b = 0; b < 2; b++) {
      const cx = w * (0.25 + Math.random() * 0.5);
      const cy = h * (0.22 + Math.random() * 0.25);
      const burstColor = colors[Math.floor(Math.random() * colors.length)];
      for (let i = 0; i < 46; i++) {
        const ang = (i / 46) * Math.PI * 2;
        const speed = h * (0.13 + Math.random() * 0.09);
        bursts.push({ x: cx + Math.cos(ang) * speed * 0.45, y: cy + Math.sin(ang) * speed * 0.45, vx: Math.cos(ang) * speed * 0.55, vy: Math.sin(ang) * speed * 0.55, life: 1.6, age: 0.45, c: Math.random() < 0.82 ? burstColor : '255,255,255' });
      }
    }
  }
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  if (t >= nextRocket && rockets.length < maxRockets) {
    rockets.push(launchRocket(w, h));
    nextRocket = t + 0.35 + Math.random() * 0.75;
  }
  rockets = rockets.filter((r) => {
    r.y += r.vy * dt;
    r.vy += h * 0.045 * dt; // eases off as it climbs
    r.trail.push({ x: r.x, y: r.y, a: 0.8 });
    if (r.trail.length > 14) r.trail.shift();
    for (const s of r.trail) {
      s.a -= dt * 1.6;
      if (s.a <= 0) continue;
      ctx.strokeStyle = `rgba(${r.c},${s.a * 0.55 * fade})`;
      ctx.lineWidth = Math.max(1, h * 0.0022);
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x, s.y + h * 0.012);
      ctx.stroke();
    }
    const glow = h * 0.016;
    const g = ctx.createRadialGradient(r.x, r.y, 0, r.x, r.y, glow);
    g.addColorStop(0, `rgba(${r.c},${0.9 * fade})`);
    g.addColorStop(1, `rgba(${r.c},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(r.x, r.y, glow, 0, Math.PI * 2);
    ctx.fill();
    if (r.y > r.burstY && r.vy < -h * 0.05) return true;
    // Burst: a ring of sparks with a few slower ones inside it.
    const sparks = 42 + Math.floor(Math.random() * 20);
    for (let i = 0; i < sparks; i++) {
      const ang = (i / sparks) * Math.PI * 2 + Math.random() * 0.12;
      const speed = h * (0.13 + Math.random() * 0.09);
      bursts.push({
        x: r.x, y: r.y,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed,
        life: 1.4 + Math.random() * 0.9,
        age: 0,
        // One colour per burst (the rocket's), a few white accents —
        // real fireworks, not confetti.
        c: Math.random() < 0.82 ? r.c : '255,255,255',
      });
    }
    return false;
  });
  bursts = bursts.filter((s) => {
    s.age += dt;
    if (s.age >= s.life) return false;
    s.vy += h * 0.055 * dt; // gentle gravity, sparks rain down slowly
    s.vx *= 1 - dt * 0.7;
    s.vy *= 1 - dt * 0.35;
    const px = s.x;
    const py = s.y;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    const left = 1 - s.age / s.life;
    const tw = 0.65 + 0.35 * Math.sin(t * 9 + s.x * 0.05);
    ctx.strokeStyle = `rgba(${s.c},${left * tw * 0.9 * fade})`;
    ctx.lineWidth = Math.max(1.4, h * 0.0034);
    ctx.beginPath();
    ctx.moveTo(px - s.vx * 0.045, py - s.vy * 0.045);
    ctx.lineTo(s.x, s.y);
    ctx.stroke();
    const glow = h * 0.011 * left;
    const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, glow);
    g.addColorStop(0, `rgba(${s.c},${0.5 * left * tw * fade})`);
    g.addColorStop(1, `rgba(${s.c},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(s.x, s.y, glow, 0, Math.PI * 2);
    ctx.fill();
    return true;
  });
  ctx.globalCompositeOperation = 'source-over';
}

function frame(now) {
  raf = 0;
  if (kind === 'off') return;
  const dt = Math.min(0.08, Math.max(0.001, (now - last) / 1000));
  last = now;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const t = now / 1000;
  if (kind === 'ps3' || kind === 'waves2' || kind === 'vwaves') drawWaves(t, dt, now);
  else if (kind === 'grid') drawGrid(t, dt, now);
  else if (kind === 'rings') drawRings(t, dt, now);
  else if (kind === 'beams') drawBeams(t, dt, now);
  else if (kind === 'xbeams') drawCrossedBeams(t, dt, now);
  else if (kind === 'fanbeams') drawBeamFan(t, dt, now);
  else if (kind === 'aurora') drawAurora(t, dt, now);
  else if (kind === 'vortex') drawVortex(t, dt, now);
  else if (kind === 'sonar') drawSonar(t, dt, now);
  else if (kind === 'fireworks') drawFireworks(t, dt, now);
  else drawParticles(t, dt, now);
  timer = setTimeout(() => {
    timer = 0;
    if (kind !== 'off' && !raf) raf = requestAnimationFrame(frame);
  }, 1000 / quality().fps - 6);
}

function stop() {
  rockets = [];
  bursts = [];
  drawFireworks.seeded = false;
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  clearTimeout(timer);
  timer = 0;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  canvas.classList.remove('on');
}

// The manual "PS5 Effect": the console's own background particles
// (ui/ps5particles.js, the login preset, golden/blue flakes rising and
// tumbling out of focus), picked by hand over any theme or background —
// the same ones Home's Explore stage shows, without its light, so the
// art underneath stays. All GPU; paused asleep/hidden like every effect.
let ps5Fx = null; // { canvas, particles } once made; false without WebGL2
function syncPs5Fx(on, autoColors = null) {
  if (on && ps5Fx === null) {
    const el = document.createElement('canvas');
    el.className = 'theme-fx-ps5';
    root.append(el);
    const particles = new Ps5Particles(el, 'bottom');
    if (!particles.ok) {
      particles.destroy?.();
      el.remove();
      ps5Fx = false;
    } else { particles.gain = 2.6; ps5Fx = { el, particles }; }
  }
  if (!ps5Fx) return false;
  if (on) {
    // A hand-picked Effect Colour wins; Automatic (no colour picked)
    // tints in the selected game's/theme's palette, like every other
    // console effect, and only with no game or theme colour at all do
    // the particles keep the console's own golden/blue.
    const shades = EFFECT_COLORS[state.settings?.themeEffectColor] || autoColors;
    ps5Fx.particles.setTint(shades
      ? shades.map((c) => c.split(',').map((v) => Number(v) / 255))
      : null);
    ps5Fx.el.classList.add('on');
    ps5Fx.particles.start();
  } else {
    ps5Fx.el.classList.remove('on');
    ps5Fx.particles.stop();
  }
  return true;
}

let palette = '';

export function syncThemeFx() {
  const t = effectTheme();
  let next = wanted();
  const manual = (state.settings?.themeEffect || 'auto') !== 'auto';
  colors = EFFECT_COLORS[state.settings?.themeEffectColor]
    || (manual && MANUAL[next])
    || (t && t.effectColors) || CLASSIC[next] || ['255,255,255'];
  if (next === 'off') {
    kind = 'off';
    stop();
    syncPs5Fx(false);
    return;
  }
  if (next === 'ps5fx') {
    // The console's particles replace the 2D field; without WebGL2 the
    // PS5 Light below is the closest thing, so fall through to it.
    if (syncPs5Fx(true, t && t.effectColors)) {
      kind = 'ps5fx';
      stop();
      return;
    }
    next = 'ps5';
    if (!EFFECT_COLORS[state.settings?.themeEffectColor] && !(t && t.effectColors)) colors = CLASSIC.ps5;
  } else syncPs5Fx(false);
  const changed = next !== kind || colors.join() !== palette;
  const wasOn = kind !== 'off' && canvas.classList.contains('on');
  palette = colors.join();
  kind = next;
  resize();
  if (changed) {
    if (particles.length && wasOn) {
      // Keep every particle where it is and only change its shape/colour:
      // the effect morphs over ~0.45 s instead of blinking to a new field.
      for (const p of particles) p.c = colors[Math.floor(Math.random() * colors.length)];
      fadeStarted = performance.now();
    } else {
      seed();
      fadeStarted = 0;
    }
  }
  canvas.classList.add('on');
  if (!raf && !timer) {
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }
}

window.addEventListener('resize', () => {
  resize();
  syncThemeFx();
});
document.addEventListener('visibilitychange', syncThemeFx);
on('sleep', syncThemeFx);
on('settings', (k) => {
  if (k === null || ['appearance', 'themeEffect', 'themeEffectColor', 'themeQuality', 'reduceMotion'].includes(k)) syncThemeFx();
});
