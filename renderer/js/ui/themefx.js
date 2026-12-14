// Dynamic-theme effects over a game theme's key art, in the spirit of the
// PS3's waves, the PS4's floating particles and the PS5's light. One small
// canvas, capped at 30 fps (20 on low quality), paused while asleep/hidden.

import { on, state } from '../state.js';
import { appearance, APPEARANCES } from '../appearance.js';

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

const QUALITY = {
  low: { scale: 0.5, fps: 20, count: 34 },
  medium: { scale: 0.75, fps: 30, count: 58 },
  high: { scale: 1, fps: 30, count: 88 },
  original: { scale: 1, fps: 30, count: 88 },
};

function quality() {
  return QUALITY[state.settings?.themeQuality] || QUALITY.high;
}

function theme() {
  return APPEARANCES.find((a) => a.value === appearance()) || null;
}

function wanted() {
  if (state.asleep || document.hidden || state.settings?.reduceMotion) return 'off';
  const choice = state.settings?.themeEffect || 'auto';
  if (choice === 'off') return 'off';
  const t = theme();
  if (t && t.game) return choice === 'auto' ? t.effect || 'ps5' : choice;
  return 'off';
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
    r: 1 + Math.random() * 3,
    vx: -12 + Math.random() * 24,
    vy: 12 + Math.random() * 34,
    ph: Math.random() * Math.PI * 2,
    rot: Math.random() * Math.PI,
    vr: -1 + Math.random() * 2,
    a: 0.5 + Math.random() * 0.5,
    g: Math.floor(Math.random() * 4),
    c: colors[Math.floor(Math.random() * colors.length)],
  };
}

function seed() {
  particles = Array.from({ length: quality().count }, () => spawn(true));
}

function drawWaves(t) {
  const w = canvas.width;
  const h = canvas.height;
  ctx.globalCompositeOperation = 'lighter';
  for (let band = 0; band < 5; band++) {
    const baseY = h * (0.48 + band * 0.09);
    const amp = h * (0.035 + band * 0.012);
    ctx.beginPath();
    for (let x = 0; x <= w; x += 10) {
      const u = x / w;
      const y = baseY + Math.sin(u * 4.4 + t * 0.35 + band * 0.8) * amp + Math.sin(u * 9 - t * 0.18 + band) * amp * 0.35;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = `rgba(${colors[band % colors.length]},${0.34 - band * 0.045})`;
    ctx.lineWidth = Math.max(1.5, h * 0.007);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
}

function drawParticles(t, dt) {
  const w = canvas.width;
  const h = canvas.height;
  const rising = ['ps4', 'ps5', 'fireflies', 'pixels', 'dust', 'spores'].includes(kind);
  const rain = kind === 'rain' || kind === 'neonrain';
  ctx.globalCompositeOperation = ['ps5', 'ps4', 'fireflies', 'neonrain', 'rain', 'snow', 'dust', 'spores', 'stars'].includes(kind) ? 'lighter' : 'source-over';
  for (const p of particles) {
    const sway = Math.sin(t * 1.4 + p.ph) * (rain ? 2 : kind === 'stars' ? 1.5 : kind === 'spores' ? 9 : 14);
    p.x += (p.vx + sway) * dt;
    p.y += (kind === 'stars' ? p.vy * 0.04 : rising ? -p.vy * (kind === 'spores' ? 0.32 : 1) : p.vy * (rain ? 5.2 : 1)) * dt;
    p.rot += p.vr * dt;
    if (p.y < -24 || p.y > h + 24 || p.x < -24 || p.x > w + 24) Object.assign(p, spawn(false), { y: rising ? h + 16 : -16 });
    const tw = rain ? 1 : 0.78 + Math.sin(t * 2 + p.ph) * 0.22;
    ctx.globalAlpha = Math.min(1, p.a * tw);
    ctx.fillStyle = `rgb(${p.c})`;
    ctx.strokeStyle = `rgb(${p.c})`;
    if (rain) {
      // Elongated slanted streak with a droplet head at the bottom.
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1.6, p.r * 0.75);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - 5, p.y + 28 + p.r * 8);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x - 5, p.y + 28 + p.r * 8, Math.max(1.2, p.r * 0.55), 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'pixels' || kind === 'confetti') {
      ctx.save();
      ctx.translate(p.x, p.y);
      if (kind === 'confetti') {
        // Paper rectangle tumbling as it falls.
        ctx.rotate(p.rot);
        ctx.scale(1, 0.35 + 0.65 * Math.abs(Math.cos(t * 3 + p.ph)));
        const s = p.r * 3.4;
        ctx.fillRect(-s / 2, -s * 0.22, s, s * 0.45);
      } else {
        // Blocky pixel with a darker edge and a light top, like a game block.
        const s = p.r * 2.4;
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
      const len = p.r * (petal ? 5.8 : 6.6);
      const wid = p.r * (petal ? 1.9 : 1.45);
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
      const s = p.r * 2.3;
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
      ctx.globalAlpha = Math.min(1, p.a * flick);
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
      ctx.globalAlpha = Math.min(1, p.a * pulse);
      const glow = p.r * (kind === 'stars' ? 4.2 : 3.4) * (0.7 + 0.5 * pulse);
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
    } else {
      // ps5/ps4 light particles and fireflies: glowing dot; fireflies pulse.
      const pulse = kind === 'fireflies' ? 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * 2.4 + p.ph)) : 1;
      ctx.globalAlpha = Math.min(1, p.a * tw * pulse);
      const glow = p.r * (kind === 'ps4' ? 4 : 5.5) * (kind === 'fireflies' ? 0.7 + 0.5 * pulse : 1);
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
  if (kind === 'ps3') drawWaves(t);
  else drawParticles(t, dt);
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
  const t = theme();
  colors = (t && t.effectColors) || ['255,255,255'];
  const next = wanted();
  if (next === 'off') {
    kind = 'off';
    stop();
    return;
  }
  // Reseed on a palette change too.
  const changed = next !== kind || colors.join() !== palette;
  palette = colors.join();
  kind = next;
  resize();
  if (changed) seed();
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
