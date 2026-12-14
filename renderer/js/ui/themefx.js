// Dynamic-theme effects over a game theme's key art, in the spirit of the
// PS3's waves, the PS4's floating particles and the PS5's light. One small
// canvas, capped at 30 fps (20 on low quality), paused while asleep/hidden.

import { on, state } from '../state.js';
import { appearance, APPEARANCES, gameThemeForGame } from '../appearance.js';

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

function effectTheme() {
  const t = theme();
  if (!t || !t.game) return null;
  // Automatic follows the selected library game when it has a theme of its
  // own; Explore/stores/Library/unknown games keep the active theme's effect.
  if ((state.settings?.themeEffect || 'auto') === 'auto') return gameThemeForGame(selectedGame) || t;
  return t;
}

// The classic PlayStation blues, for the manual effects with no game theme.
const CLASSIC = {
  ps3: ['120,190,255', '70,140,240', '190,225,255', '90,165,250'],
  ps4: ['140,200,255', '200,230,255', '100,170,245', '230,245,255'],
  ps5: ['220,235,255', '160,200,250', '255,255,255', '190,220,255'],
};

function wanted() {
  if (state.asleep || document.hidden || state.settings?.reduceMotion) return 'off';
  const choice = state.settings?.themeEffect || 'auto';
  if (choice === 'off') return 'off';
  // Manual PS3/PS4/PS5 effects run with or without a game theme (classic
  // blue when there is none); Automatic needs a theme to follow.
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

function drawWaves(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const fade = fadeScale(now);
  ctx.globalCompositeOperation = 'lighter';
  // Ribbons back to front: a filled translucent band under each crest with a
  // soft vertical falloff, then the bright crest line itself.
  for (let band = 4; band >= 0; band--) {
    const c = colors[band % colors.length];
    const depth = 1 - band / 5; // front ribbons brighter
    ctx.beginPath();
    for (let x = 0; x <= w; x += 8) {
      const y = waveY(x / w, t, band, h);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    const crest = ctx.createLinearGradient(0, h * 0.3, 0, h);
    crest.addColorStop(0, `rgba(${c},${0.16 * depth * fade})`);
    crest.addColorStop(0.55, `rgba(${c},${0.07 * depth * fade})`);
    crest.addColorStop(1, `rgba(${c},0)`);
    ctx.save();
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = crest;
    ctx.fill();
    ctx.restore();
    // Wide soft glow under a thin bright crest: light, not a drawn line.
    for (const [width, alpha] of [[h * 0.035, 0.05], [h * 0.014, 0.12], [Math.max(1.2, h * 0.0035), 0.5]]) {
      ctx.beginPath();
      for (let x = 0; x <= w; x += 8) {
        const y = waveY(x / w, t, band, h);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = `rgba(${c},${alpha * depth * fade})`;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
  }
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
  ctx.globalCompositeOperation = 'source-over';
}

function drawParticles(t, dt, now) {
  const w = canvas.width;
  const h = canvas.height;
  const rising = ['ps4', 'ps5', 'fireflies', 'pixels', 'dust', 'spores'].includes(kind);
  const rain = kind === 'rain' || kind === 'neonrain';
  ctx.globalCompositeOperation = ['ps5', 'ps4', 'fireflies', 'neonrain', 'dust', 'spores', 'stars'].includes(kind) ? 'lighter' : 'source-over';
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
    } else if (kind === 'petals' || kind === 'leaves' || kind === 'goldleaves') {
      // Real leaf/petal silhouette: pointed oval from two quadratic curves,
      // fluttering as it falls, with a subtle darker central vein.
      const petal = kind === 'petals';
      const len = p.r * (petal ? 5.2 : 5.9);
      const wid = p.r * (petal ? 1.7 : 1.32);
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
    } else if (kind === 'dust') {
      // Ember spark: short flickering streak rising, brighter at the head.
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
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.9, p.r * 0.5), 0, Math.PI * 2);
      ctx.fill();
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

function frame(now) {
  raf = 0;
  if (kind === 'off') return;
  const dt = Math.min(0.08, Math.max(0.001, (now - last) / 1000));
  last = now;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const t = now / 1000;
  if (kind === 'ps3') drawWaves(t, dt, now);
  else drawParticles(t, dt, now);
  timer = setTimeout(() => {
    timer = 0;
    if (kind !== 'off' && !raf) raf = requestAnimationFrame(frame);
  }, 1000 / quality().fps - 6);
}

function stop() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  clearTimeout(timer);
  timer = 0;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  canvas.classList.remove('on');
}

let palette = '';

export function syncThemeFx() {
  const t = effectTheme();
  const next = wanted();
  colors = (t && t.effectColors) || CLASSIC[next] || ['255,255,255'];
  if (next === 'off') {
    kind = 'off';
    stop();
    return;
  }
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
  if (k === null || ['appearance', 'themeEffect', 'themeQuality', 'reduceMotion'].includes(k)) syncThemeFx();
});
