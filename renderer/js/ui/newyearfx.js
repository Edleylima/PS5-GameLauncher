// The New Year salvo (V69): at midnight from December 31 to January 1
// (the PC's local time), a bigger colored fireworks salvo over Home and
// "Happy New Year", once per turn of the year.
//
// Cost rules, same as everything else here: nothing watches the clock
// while a game runs. On December 31, awake, one timer is armed for the
// midnight; going to sleep (a game in front) disarms it. If midnight
// passes while playing, nothing interrupts the game: the salvo is due
// on January 1 and shows on the first return to Home that day, then
// never again that year (newYearSeen in settings). After January 1 it
// is gone until the next turn. Settings › Appearance › New Year
// Fireworks Salvo turns it off; the theme's everyday fireworks are the
// Theme Effect option, not this.
//
// The same Home visits keep the year-review baseline (newyear.js): on
// December 31 / in January, the totals at the turn are saved once, so
// next year's review can show that year's real hours and achievements
// instead of only accumulated totals. One settings write, once a year.

import { state, on, setSetting } from '../state.js';
import { h } from '../util.js';
import { t } from '../i18n.js';
import { newYearSalvoDue, msToNewYearMidnight, yearBaselineDue, yearReview } from '../newyear.js';
import { achievementsKnownTotal } from './achievements.js';

const COLORS = ['255,214,110', '244,92,84', '92,214,124', '72,200,240', '196,132,246', '248,150,196', '255,255,255'];
let timer = 0;
let showing = false;

function homeInFront() {
  return !!document.querySelector('.home-view.active');
}

function awake() {
  return !state.asleep && !document.hidden;
}

function salvoOn() {
  return !state.settings || state.settings.newYearSalvo !== false;
}

/** Save the year-turn baseline once (see header). Kept per year in a
 *  small map, so January's new mark never erases the one last year's
 *  review still needs; only the last few years stay. */
function keepBaseline(now) {
  const all = (state.settings && state.settings.yearBaselines) || {};
  const year = yearBaselineDue(now, all[now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear()] || null);
  if (!year) return;
  const review = yearReview(state.games || [], { unlocked: achievementsKnownTotal() }, now);
  const next = { ...all, [year]: { year, minutes: review.totalMinutes, achievements: review.achievements } };
  for (const key of Object.keys(next)) if (Number(key) < year - 2) delete next[key];
  setSetting('yearBaselines', next).catch(() => {});
}

function disarm() {
  clearTimeout(timer);
  timer = 0;
}

/**
 * Check the salvo and the baseline. Called when Home shows, when the
 * launcher wakes, when it becomes visible again and at startup — never
 * on a polling loop, and never while a game runs (asleep = disarmed).
 */
export function checkNewYear() {
  if (!awake()) {
    disarm();
    return;
  }
  const now = new Date();
  keepBaseline(now);
  if (!salvoOn()) {
    disarm();
    return;
  }
  const due = newYearSalvoDue(now, state.settings?.newYearSeen || 0);
  if (due) {
    disarm();
    // Only over Home: in Settings or a hub it waits for the next Home.
    if (homeInFront() && !showing) showSalvo(due);
    return;
  }
  // December 31: arm the single midnight timer.
  const ms = msToNewYearMidnight(now);
  disarm();
  if (ms !== null) timer = setTimeout(() => { timer = 0; checkNewYear(); }, ms + 250);
}

function showSalvo(year) {
  showing = true;
  // Marked seen before it draws: once per turn, even if the PC sleeps
  // mid-salvo.
  setSetting('newYearSeen', year).catch(() => {});
  const canvas = h('canvas', { class: 'newyear-canvas' });
  const el = h('div', { class: 'newyear-salvo' },
    canvas,
    h('div', { class: 'newyear-text' },
      h('div', { class: 'newyear-title' }, t('Happy New Year')),
      h('div', { class: 'newyear-year' }, String(year)),
    ),
  );
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('on'));

  const reduce = !!state.settings?.reduceMotion;
  const ctx = canvas.getContext('2d');
  const w = (canvas.width = Math.min(1920, window.innerWidth));
  const hh = (canvas.height = Math.min(1080, window.innerHeight));
  const rockets = [];
  const sparks = [];
  const started = performance.now();
  const DURATION = reduce ? 2600 : 7000;
  let last = started;
  let nextLaunch = 0;
  let raf = 0;

  const finish = () => {
    cancelAnimationFrame(raf);
    el.classList.remove('on');
    setTimeout(() => el.remove(), 700);
    showing = false;
  };

  const frame = (nowMs) => {
    // A game taking the front mid-salvo ends it at once: nothing of
    // this ever runs behind a game.
    if (!awake()) { finish(); return; }
    const elapsed = nowMs - started;
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - last) / 1000));
    last = nowMs;
    ctx.clearRect(0, 0, w, hh);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    // Launch through the first seconds, then let the last bursts fade.
    if (!reduce && elapsed < DURATION - 2200 && elapsed >= nextLaunch) {
      rockets.push({
        x: w * (0.06 + Math.random() * 0.88),
        y: hh + 6,
        vy: -(hh * (0.42 + Math.random() * 0.22)),
        burstY: hh * (0.12 + Math.random() * 0.38),
        c: COLORS[Math.floor(Math.random() * COLORS.length)],
      });
      nextLaunch = elapsed + 90 + Math.random() * 200;
    }
    for (let i = rockets.length - 1; i >= 0; i--) {
      const r = rockets[i];
      r.y += r.vy * dt;
      r.vy += hh * 0.10 * dt;
      ctx.strokeStyle = `rgba(${r.c},0.75)`;
      ctx.lineWidth = Math.max(1.4, hh * 0.0026);
      ctx.beginPath();
      ctx.moveTo(r.x, r.y + hh * 0.055);
      ctx.lineTo(r.x, r.y);
      ctx.stroke();
      if (r.y > r.burstY && r.vy < -hh * 0.06) continue;
      rockets.splice(i, 1);
      const count = 60 + Math.floor(Math.random() * 34);
      for (let j = 0; j < count; j++) {
        const ang = (j / count) * Math.PI * 2 + Math.random() * 0.1;
        const speed = hh * (0.16 + Math.random() * 0.12);
        sparks.push({
          x: r.x, y: r.y,
          vx: Math.cos(ang) * speed,
          vy: Math.sin(ang) * speed,
          life: 1.3 + Math.random() * 0.9,
          age: 0,
          // One colour per burst (the rocket's), a few white accents.
          c: Math.random() < 0.82 ? r.c : '255,255,255',
        });
      }
    }
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.age += dt;
      if (s.age >= s.life) { sparks.splice(i, 1); continue; }
      s.vy += hh * 0.07 * dt;
      s.vx *= 1 - dt * 0.7;
      s.vy *= 1 - dt * 0.35;
      const px = s.x;
      const py = s.y;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      const left = 1 - s.age / s.life;
      const tw = 0.65 + 0.35 * Math.sin(nowMs / 110 + s.x * 0.05);
      ctx.strokeStyle = `rgba(${s.c},${left * tw * 0.9})`;
      ctx.lineWidth = Math.max(1.6, hh * 0.0038);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
    if (elapsed >= DURATION && !rockets.length && !sparks.length) { finish(); return; }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
}

on('sleep', (asleep) => { if (asleep) disarm(); else checkNewYear(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkNewYear(); });
on('settings', (k) => { if (k === null || k === 'newYearSalvo') checkNewYear(); });
