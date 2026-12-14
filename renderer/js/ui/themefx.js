// Dynamic-theme effects over a game theme's key art, in the spirit of the
// PS3's waves, the PS4's floating particles and the PS5's light. One small
// canvas, capped at 30 fps (20 on low quality), paused while asleep/hidden.

import { on, state } from '../state.js';
import { appearance, APPEARANCES, interfaceMode } from '../appearance.js';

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
  // The PS4 interface's own floating particles over its blue waves, unless
  // another effect was picked by hand. Same capped canvas, no extra cost.
  if (interfaceMode() === 'ps4') return choice === 'auto' ? 'ps4' : choice;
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
    a: 0.25 + Math.random() * 0.65,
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
    ctx.strokeStyle = `rgba(${colors[0]},${0.16 - band * 0.02})`;
    ctx.lineWidth = Math.max(1, h * 0.004);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
}

function drawParticles(t, dt) {
  const w = canvas.width;
  const h = canvas.height;
  const rising = ['ps4', 'ps5', 'fireflies', 'pixels', 'confetti'].includes(kind);
  const rain = kind === 'rain' || kind === 'neonrain';
  ctx.globalCompositeOperation = kind === 'ps5' || kind === 'fireflies' || kind === 'neonrain' ? 'lighter' : 'source-over';
  for (const p of particles) {
    const sway = Math.sin(t * 1.4 + p.ph) * (rain ? 2 : 14);
    p.x += (p.vx + sway) * dt;
    p.y += (rising ? -p.vy : p.vy * (rain ? 5.2 : 1)) * dt;
    p.rot += p.vr * dt;
    if (p.y < -24 || p.y > h + 24 || p.x < -24 || p.x > w + 24) Object.assign(p, spawn(false), { y: rising ? h + 16 : -16 });
    const tw = 0.55 + Math.sin(t * 2 + p.ph) * 0.45;
    ctx.globalAlpha = p.a * tw;
    ctx.fillStyle = `rgb(${p.c})`;
    ctx.strokeStyle = `rgb(${p.c})`;
    if (rain) {
      ctx.lineWidth = Math.max(1, p.r * 0.45);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - 3, p.y + 18 + p.r * 5);
      ctx.stroke();
    } else if (kind === 'pixels' || kind === 'confetti') {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(kind === 'confetti' ? p.rot : 0);
      const s = p.r * (kind === 'pixels' ? 2.2 : 2.8);
      ctx.fillRect(-s / 2, -s / 2, s, kind === 'confetti' ? s * 0.45 : s);
      ctx.restore();
    } else if (kind === 'petals' || kind === 'leaves' || kind === 'goldleaves') {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.beginPath();
      ctx.ellipse(0, 0, p.r * 2.4, p.r * 1.1, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else {
      if (kind === 'ps5' || kind === 'fireflies') {
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 5);
        g.addColorStop(0, `rgba(${p.c},0.85)`);
        g.addColorStop(1, `rgba(${p.c},0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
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

export function syncThemeFx() {
  const t = theme();
  colors = (t && t.effectColors) || (interfaceMode() === 'ps4' ? ['190,225,255', '255,255,255', '120,190,255'] : ['255,255,255']);
  const next = wanted();
  if (next === 'off') {
    kind = 'off';
    stop();
    return;
  }
  const changed = next !== kind;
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
  if (k === null || ['appearance', 'interface', 'themeEffect', 'themeQuality', 'reduceMotion'].includes(k)) syncThemeFx();
});
