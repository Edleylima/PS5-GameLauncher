// Start-up, PS5 style: the spotlight stage fades in from black, "Welcome Back"
// and the user row build in over drifting particles. Choosing a user clears
// the scene and the home screen assembles itself (HomeView.playBootIntro).

import { h, sleep } from '../util.js';
import { api, on, emit, state } from '../state.js';
import { sfx, unlockAudio } from '../sound.js';
import { avatarHtml, AVATARS } from '../ui/avatar.js';
import { SonaHost } from '../ui/sonahost.js';
import { glyph } from '../ui/glyphs.js';
import { icon, hasPs5Icons, ps5Icon } from '../icons.js';
import { mouseActive, getPromptStyle } from '../input.js';
import { BootStage } from '../ui/bootstage.js';
import { COLD_START } from '../ui/coldboot.js';
import { WhatsNew } from '../ui/whatsnew.js';
import { optionsMenu, confirmDialog, textDialog } from '../ui/dialogs.js';
import { profiles, activeProfileId, useProfile, addProfile, updateProfile, removeProfile, pickProfileImage } from '../profiles.js';
import { t } from '../i18n.js';
import { powerOptions } from '../power.js';

const STEP = 35.2; // rem between avatar centres

/**
 * The "Press the PS button" screen answers to that button only: Guide/Home
 * on the controller (a PS4 pad through DS4Windows sends it as the Xbox
 * Guide, button 16 or the native helper). Every other controller button
 * does nothing there. Enter on a keyboard and a click stay as the way
 * through with no controller connected, so the screen is never a dead end.
 */
function pressAccepted(action, info) {
  return action === 'guide' || (action === 'confirm' && info && info.source === 'keyboard');
}

/**
 * @param {{ welcome: boolean, setHandler: Function, intro: (stage: BootStage) => Promise<void>, setup?: (stage: BootStage) => Promise<void>, quiet?: boolean }} o
 *   intro plays the home screen's build-in; it resolves once the home screen
 *   can take input. setup: the first-time setup, run over the stage (which
 *   then shows the Settings light rays) before the home screen comes in.
 *   quiet: no start-up sound (the window was only reloaded).
 *   coldBoot: the PS5's cold boot first (Windows started the launcher, or
 *   the first start of a new install or after an update: app.js), ending at
 *   "Press the PS button"; then the setup when there is one.
 *   whatsNew: { notes, version, seen } after an update (patchnotes.js): the
 *   version's notes full screen before the user select; seen() once read.
 *   music: starts the menu music (the PS5's onboarding track with its own
 *   music pack, and always after a cold boot when this PC has it). As on the
 *   PS5 it comes in 6.05 s after the cold boot's chime,
 *   as the light comes up, or with the user select, and plays on through it;
 *   without either screen, Home starts it.
 *   picked: the boot screens are done (a user was picked, or the cold boot's
 *   button pressed with no user select after it): their music fades out at
 *   once; Home's comes with its first tile.
 */
export async function runBoot({ welcome, setHandler, intro, setup = null, quiet = false, coldBoot = false, direct = false, whatsNew = null, music = () => {}, picked = () => {} }) {
  // The PS5's background light (ui/ps5light.js) behind the welcome screen too,
  // not the spotlight (the user's choice, 2026-11-29). The particles: the PS5's
  // login preset, or its setup one before a first-time setup.
  // (A new install's first start: the cold boot, then the setup from its
  // language step, as a new PS5's first boot. Its particles are the setup's.)
  // Direct (the everyday start): the sequence from the reference video —
  // the logo on black, golden particles over dark teal, "Press the PS
  // button on your controller." waiting for the press, then the profile
  // select. The stage's particles gather behind the logo meanwhile.
  const stage = new BootStage({ rays: true, particles: setup ? 'spread' : 'bottom', coldBoot, coldStart: direct ? 4.6 : undefined }).mount();
  // One continuous backdrop for the whole everyday sequence (logo -> press
  // -> profile): the golden particles are born around the logo and never
  // go out between screens, so the stages read as a single animation.
  const backdrop = direct && coldBoot ? bootBackdrop() : null;
  if (backdrop) stage.el.append(backdrop);
  // The PS5's start-up sounds: its cold boot's (the PS5's own, whatever the
  // sound theme), else its first boot's (with the setup) or the theme's. The
  // cold boot's comes 1.45 s in (the user, by ear against the PS5,
  // 2026-12-05); its music is timed from it.
  const chimeDelay = coldBoot && !direct ? 1.45 : 0;
  const chimeAt = performance.now() + chimeDelay * 1000;
  // Direct: the chime waits for the mark phase inside runDirect, synced
  // with the icon/particles as in the reference video.
  if (!quiet && !(coldBoot && direct)) coldBoot ? sfx.coldBoot(chimeDelay) : setup ? sfx.initialBoot() : sfx.boot();
  setHandler(() => {});
  if (coldBoot) await new ColdBoot(stage, setHandler, music, chimeAt, direct, backdrop, quiet).run();
  if (setup) {
    await setup(stage);
    // (The intro's music, if it still plays, goes as Home comes in.)
    picked();
    stage.dimParticles();
    await sleep(500);
    await intro(stage);
    return;
  }
  // The first start after an update: what's new in it, over the same stage
  // (ui/whatsnew.js), the boot screens' music playing on.
  if (whatsNew) {
    music();
    await new WhatsNew(stage, setHandler, whatsNew.notes, whatsNew.version).run();
    whatsNew.seen();
  }
  if (!welcome) {
    picked();
    stage.dimParticles();
    await sleep(700);
    await intro(stage);
    return;
  }
  music();
  await new Welcome(stage, setHandler, picked, backdrop).run();
  await intro(stage);
}

/**
 * The PS5's cold boot over the stage's particles (ui/coldboot.js): its
 * photosensitivity warning while they gather, then, with the light up and the
 * login particles in, "Press the PS button on your controller." with the PS5's
 * own button animation (media/ps5boot, scripts/ps5-boot.js) until it's pressed.
 * The moments are the PS5's (a recording of its cold boot, lined up with the
 * preset by the flakes' burst and the light coming up): the warning goes at
 * 4.82 s of the preset, the line fades in from 9.5 s and the button comes at
 * 9.62 s. Its sound, from a second recording (with sound, no picture): the
 * chime (sfx_coldboot; 1.45 s in, by the user's ear), the menu music
 * (bgm_onboarding, from its first note) 6.05 s after it, playing on through
 * the press (enter) into the user select.
 */
/**
 * Our own mark for the start-up, drawn from scratch as vector shapes: the
 * four Windows panes with console-logo volume — perspective (the right
 * column taller, the top edge rising), an extruded shade behind, and a
 * different tone per pane so it reads as a solid emblem, not a flat icon.
 * Deliberately not the PlayStation logo: this fork is public, and the
 * owner chose a Windows mark in the same spirit instead.
 */
function bootLogoSvg(cls, id) {
  const panes = [
    'M31 29 L56 25.5 L56 47 L31 47 Z',
    'M60 25 L90 19 L90 47 L60 47 Z',
    'M31 51 L56 51 L56 74.5 L31 71 Z',
    'M60 51 L90 51 L90 81 L60 75.5 Z',
  ];
  const tones = [0.92, 1, 0.78, 0.86];
  // The extruded shade behind, then the panes themselves, each with its own
  // class so the stylesheet can light them one by one (boot.css). A band of
  // light sweeps across the panes, clipped to their shape: the mark's own
  // shine, on the logo screen and again on the press disc.
  const shade = panes
    .map((d, i) => `<path class="cb-pane-shade" d="${d}" transform="translate(4 3.5)" fill="currentColor" fill-opacity="${(tones[i] * 0.32).toFixed(2)}"/>`)
    .join('');
  const lit = panes.map((d, i) => `<path class="cb-pane p${i}" d="${d}" fill="currentColor" fill-opacity="${tones[i]}"/>`).join('');
  const clip = panes.map((d) => `<path d="${d}"/>`).join('');
  return (
    `<svg class="${cls}" viewBox="0 0 120 100" aria-hidden="true">` +
    `<defs><linearGradient id="cbsheen-${id}" x1="0" y1="0" x2="1" y2="0">` +
    `<stop offset="0" stop-color="#fff" stop-opacity="0"/>` +
    `<stop offset="0.5" stop-color="#fff" stop-opacity="0.9"/>` +
    `<stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
    `<clipPath id="cbclip-${id}">${clip}</clipPath></defs>` +
    shade +
    lit +
    `<g clip-path="url(#cbclip-${id})"><g transform="rotate(18 60 50)">` +
    `<rect class="cb-sheen" x="-85" y="-25" width="60" height="150" fill="url(#cbsheen-${id})"/></g></g>` +
    `</svg>`
  );
}

/**
 * The shared backdrop behind logo, press and profile, so the whole start
 * reads as one animation: the golden field, slow light beams turning
 * behind the centre, sparks born around the mark and drifting out and up
 * (each with its own path, set here), and the four shapes floating.
 * Everything is transform/opacity in boot.css; nothing here moves layout.
 */
function bootBackdrop() {
  const sparks = h('div', { class: 'cb-sparks' });
  // 20 sparks, not 34: on the RX 580 + Xeon the opening ran at a low fps,
  // and every spark is its own animated layer over the gold field.
  for (let i = 0; i < 20; i++) {
    // A fixed spread (golden angle) so every start looks the same and the
    // sparks ring the mark instead of clustering: born near the centre,
    // travelling out along their angle and rising as they fade.
    const a = (i * 137.5 * Math.PI) / 180;
    const dist = 16 + ((i * 29) % 34); // rem out from the centre
    const s = h('span');
    s.style.setProperty('--dx', `${(Math.cos(a) * dist).toFixed(1)}rem`);
    s.style.setProperty('--dy', `${(Math.sin(a) * dist * 0.62 - 7).toFixed(1)}rem`);
    s.style.setProperty('--s', `${(0.34 + ((i * 13) % 5) * 0.16).toFixed(2)}rem`);
    s.style.setProperty('--t', `${(3.4 + ((i * 7) % 6) * 0.55).toFixed(2)}s`);
    s.style.animationDelay = `${(-((i * 11) % 40) / 10).toFixed(1)}s`;
    sparks.append(s);
  }
  const shapes = ['△', '○', '×', '□', '○', '△', '□', '×'];
  return h(
    'div',
    { class: 'cb-backdrop', 'aria-hidden': 'true' },
    h('div', { class: 'cb-gold' }),
    h('div', { class: 'cb-beams' }),
    h('div', { class: 'cb-flare' }),
    sparks,
    h(
      'div',
      { class: 'cb-float' },
      shapes.map((glyphText, i) => {
        const s = h('span', { class: `f${i}`, text: glyphText });
        s.style.animationDelay = `${(-i * 1.7).toFixed(1)}s`;
        return s;
      })
    )
  );
}

class ColdBoot {
  constructor(stage, setHandler, music, chimeAt = performance.now(), direct = false, backdrop = null, quiet = false) {
    this.stage = stage;
    this.setHandler = setHandler;
    this.music = music;
    this.chimeAt = chimeAt;
    this.direct = direct;
    this.backdrop = backdrop;
    this.quiet = quiet;
  }

  /**
   * The everyday start, recreated from the reference video Edley sent
   * (V69): black, the small health notice, sparse white/golden dust over
   * a navy gradient with diffuse light from the top left, then our own
   * Windows mark small and white inside a thin luminous ring at the
   * exact centre with "Press the PS button on your controller." small
   * at the top, waiting for that button only. The press fades to near
   * black and big royal-blue orbs drift toward the camera as the
   * transition into the profile select. Drawn from scratch on one
   * canvas (dust and orbs) plus CSS gradients; no video, frame, sound
   * or asset from the reference. A press during the notice/dust only
   * hurries to the button phase; it never skips it, and the quick menu
   * never opens from this screen (booting owns the handler).
   */
  async runDirect() {
    this.el = h(
      'div',
      { class: 'cold-boot direct intro' },
      h('div', { class: 'cb-intro-shade', 'aria-hidden': 'true' }),
      (this.introCanvas = h('canvas', { class: 'cb-intro-canvas', 'aria-hidden': 'true' })),
      h('div', {
        class: 'cb-intro-warning',
        text: t('Play with care: if you feel discomfort, stop and rest. Flashing lights can affect sensitive people.'),
      }),
      (this.prompt = h('div', { class: 'cb-intro-prompt' })),
      h(
        'div',
        { class: 'cb-intro-mark', 'aria-hidden': 'true' },
        h('div', { class: 'cb-intro-halo' }),
        h('div', { class: 'cb-intro-ring' }),
        h('div', { class: 'cb-intro-logo-wrap', html: bootLogoSvg('cb-intro-logo', 'intro') })
      )
    );
    this.stage.el.append(this.el);
    this.text();
    this.offDevice = on('device', () => this.text());
    // Music follows the chime (below), as in the current flow.
    const intro = this.introCanvasFx();
    // PS during the notice/dust hurries to the button phase only.
    const hurry = new Promise((resolve) => {
      setTimeout(() => {
        this.setHandler((action, info) => { if (pressAccepted(action, info)) resolve(); });
        this.el.addEventListener('click', resolve, { once: true });
      }, 700);
    });
    const phase = async (ms, cls) => {
      if (cls) this.el.classList.add(cls);
      await Promise.race([sleep(ms), hurry]);
    };
    // 0-1s black fading in, 1-3s the notice, 3-7s dust gathering.
    await phase(1000, 'shade');
    await phase(2000, 'notice');
    this.el.classList.remove('notice');
    intro.dust();
    await phase(4000, 'dust');
    // 7s: mark in its ring at the centre, the line small at the top.
    // The start-up chime lands with the mark: the PS5's own when this
    // PC has it in ps5assets (sound.js loadPs5Boot), else the built-in
    // synthesized reserve chord — never a downloaded sound. UI sounds
    // off (or a quiet reload) keeps it silent; the onboarding music
    // follows it as in the current flow.
    unlockAudio();
    if (!this.quiet) {
      sfx.coldBoot(0);
      sleep(2400).then(() => this.music());
    }
    this.el.classList.add('press');
    const pressed = new Promise((resolve) => {
      this.setHandler((action, info) => { if (pressAccepted(action, info)) resolve(); });
      this.el.addEventListener('click', resolve, { once: true });
    });
    await pressed;
    unlockAudio();
    sfx.select();
    this.setHandler(() => {});
    this.offDevice();
    // Fade to near black (~1s), then the blue orbs (~2s) into the
    // profile select over the usual backdrop.
    this.el.classList.add('accepted');
    await sleep(950);
    intro.orbs();
    this.el.classList.add('orbs');
    await sleep(2100);
    if (this.backdrop) this.backdrop.classList.add('gold');
    this.el.classList.add('out');
    await sleep(650);
    intro.stop();
    this.el.remove();
  }

  /**
   * The intro's canvas: sparse dust (dozens of 1-3px white/golden
   * points, a few larger blurred ones near the edges, slow drift and
   * twinkle) and, after the press, the royal-blue orbs. One rAF loop
   * for the opening only; stop() ends it and nothing runs after.
   */
  introCanvasFx() {
    const canvas = this.introCanvas;
    const ctx = canvas.getContext('2d');
    const w = (canvas.width = Math.min(1920, window.innerWidth));
    const hh = (canvas.height = Math.min(1080, window.innerHeight));
    let mode = 'idle'; // idle -> dust -> orbs
    let raf = 0;
    let last = performance.now();
    let dustAt = 0;
    let orbsAt = 0;
    const dust = Array.from({ length: 72 }, (_, i) => ({
      x: Math.random() * w,
      // Denser in the upper half, as in the video.
      y: Math.pow(Math.random(), 1.35) * hh,
      r: i < 8 ? 5 + Math.random() * 9 : 0.7 + Math.random() * 1.6,
      gold: Math.random() < 0.45,
      vx: (Math.random() - 0.5) * 7,
      vy: -(2 + Math.random() * 6),
      ph: Math.random() * Math.PI * 2,
      big: i < 8,
    }));
    const orbs = [
      { x: 0.34, y: 0.52, r: 0.30, dx: -0.05, dy: 0.01 },
      { x: 0.86, y: 0.16, r: 0.17, dx: 0.04, dy: -0.02 },
      { x: 0.94, y: 0.86, r: 0.20, dx: 0.05, dy: 0.03 },
      { x: 0.08, y: 0.92, r: 0.15, dx: -0.03, dy: 0.04 },
      { x: 0.62, y: 0.94, r: 0.12, dx: 0.02, dy: 0.05 },
      { x: 0.10, y: 0.10, r: 0.10, dx: -0.02, dy: -0.03 },
    ];
    const frame = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      ctx.clearRect(0, 0, w, hh);
      if (mode === 'dust') {
        // Dust gathers over the first seconds, then stays sparse.
        const gather = Math.min(1, (now - dustAt) / 3200);
        const count = Math.floor(dust.length * (0.25 + 0.75 * gather));
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < count; i++) {
          const p = dust[i];
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          if (p.y < -16) { p.y = hh + 12; p.x = Math.random() * w; }
          if (p.x < -16) p.x = w + 12;
          if (p.x > w + 16) p.x = -12;
          const tw = 0.55 + 0.45 * Math.sin(now / 900 + p.ph);
          const c = p.gold ? '255,214,140' : '235,242,255';
          if (p.big) {
            const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 2.6);
            g.addColorStop(0, `rgba(${c},${0.20 * tw * gather})`);
            g.addColorStop(1, `rgba(${c},0)`);
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r * 2.6, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.fillStyle = `rgba(${c},${0.75 * tw * gather})`;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.globalCompositeOperation = 'source-over';
      } else if (mode === 'orbs') {
        // Orbs emerge from black, growing/drifting toward the camera.
        const t = Math.min(1, (now - orbsAt) / 2100);
        const ease = 1 - Math.pow(1 - t, 2);
        for (const o of orbs) {
          const cx = (o.x + o.dx * ease) * w;
          const cy = (o.y + o.dy * ease) * hh;
          const r = o.r * hh * (0.55 + 0.75 * ease);
          const g = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.42, r * 0.05, cx, cy, r);
          g.addColorStop(0, `rgba(120,205,255,${0.95 * ease})`);
          g.addColorStop(0.35, `rgba(38,110,240,${0.95 * ease})`);
          g.addColorStop(0.78, `rgba(10,38,150,${0.97 * ease})`);
          g.addColorStop(1, `rgba(3,10,60,${0.98 * ease})`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
          // Cyan rim light along the upper edge.
          ctx.strokeStyle = `rgba(150,225,255,${0.55 * ease})`;
          ctx.lineWidth = Math.max(1.5, r * 0.012);
          ctx.beginPath();
          ctx.arc(cx, cy, r * 0.985, Math.PI * 1.08, Math.PI * 1.72);
          ctx.stroke();
        }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return {
      dust() { mode = 'dust'; dustAt = performance.now(); },
      orbs() { mode = 'orbs'; orbsAt = performance.now(); },
      stop() { cancelAnimationFrame(raf); },
    };
  }

  async run() {
    if (this.direct) return this.runDirect();
    const cold = this.stage.cold;
    const t0 = performance.now();
    // Without the GPU light there is no timeline: the same moments by the clock.
    const at = (s) => (cold ? cold.at(s) : sleep(Math.max(0, (s - COLD_START) * 1000 - (performance.now() - t0))));
    this.el = h(
      'div',
      { class: 'cold-boot' },
      h('div', { class: 'cb-warning', text: t('Photosensitive epilepsy: if you have a history of epilepsy or seizures, consult a doctor before playing. Certain patterns may trigger seizures with no prior history.') }),
      (this.prompt = h('div', { class: 'cb-prompt' })),
      (this.button = h('div', { class: 'cb-button' }))
    );
    this.stage.el.append(this.el);
    const movie = this.loadMovie();
    // (By the clock from the chime: that's what the recording measures.)
    sleep(Math.max(0, this.chimeAt + 6050 - performance.now())).then(() => this.music());
    requestAnimationFrame(() => this.el.classList.add('warn'));
    await at(4.82);
    this.el.classList.remove('warn');

    await at(9.5);
    this.text();
    this.offDevice = on('device', () => this.text());
    this.el.classList.add('ask');
    const pressed = new Promise((resolve) => {
      this.setHandler((action, info) => {
        if (pressAccepted(action, info)) resolve();
      });
      this.el.addEventListener('click', resolve, { once: true });
    });
    await Promise.race([at(9.62), pressed]);
    this.showButton(await Promise.race([movie, sleep(0).then(() => null)]));
    await pressed;
    unlockAudio();
    // The PS5 answers the press with its accept sound (enter).
    sfx.select();
    this.setHandler(() => {});
    this.offDevice();
    // The line and the button fade, then a moment of the light alone.
    this.el.classList.add('out');
    await sleep(300);
    if (this.video) this.video.pause();
    await sleep(500);
    this.el.remove();
    if (this.video) {
      this.video.removeAttribute('src');
      this.video.load();
    }
  }

  /** The PS button line; an Xbox controller's own button when that's what's in use. */
  text() {
    const xbox = getPromptStyle(state.settings.prompts) === 'xbox';
    this.prompt.textContent = t(xbox ? 'Press the Xbox button on your controller.' : 'Press the PS button on your controller.');
  }

  /** The PS5's button animation, ready to play (null without it). */
  async loadMovie() {
    try {
      const m = await fetch('media/ps5boot/manifest.json').then((r) => (r.ok ? r.json() : null));
      if (!m || !m.psButton) return null;
      const v = h('video', { class: 'cb-movie', muted: true, loop: true, playsInline: true, preload: 'auto' });
      v.muted = true;
      v.src = `media/ps5boot/${m.psButton}`;
      await new Promise((ok, fail) => {
        v.addEventListener('canplaythrough', ok, { once: true });
        v.addEventListener('error', fail, { once: true });
      });
      return v;
    } catch {
      return null;
    }
  }

  /** The animation from its start, or a button of our own (looping its pulse) without it. */
  showButton(video) {
    if (video) {
      this.video = video;
      this.button.append(video);
      video.currentTime = 0;
      video.play().catch(() => {});
    } else {
      this.button.classList.add('own');
      this.button.innerHTML = `<div class="cb-ring"></div><div class="cb-disc">${hasPs5Icons ? ps5Icon('psButton') : '<span>PS</span>'}</div>`;
    }
    this.el.classList.add('button');
  }
}

class Welcome {
  constructor(stage, setHandler, picked = () => {}, backdrop = null) {
    this.stage = stage;
    this.setHandler = setHandler;
    this.picked = picked;
    this.backdrop = backdrop;
    this.zone = 'row'; // 'row' | 'power'
    this.busy = false;
  }

  run() {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.el = h(
        'div',
        { class: 'welcome' },
        h('div', { class: 'ws-title', text: t('Welcome Back to PlayStation') }),
        (this.rowEl = h('div', { class: 'ws-row' })),
        (this.powerBtn = h('button', { class: 'ws-power fx', html: icon('power'), title: t('Power'), onclick: () => this.focusPower(true) && this.powerMenu() })),
        h('div', { class: 'ws-select', html: `<span data-glyph="confirm">${glyph('confirm')}</span><span>${t('Select')}</span>` })
      );
      this.powerBtn.addEventListener('mouseenter', () => mouseActive() && this.focusPower());
      // The same golden backdrop, calmer: beams and shapes keep drifting
      // behind the profile instead of the scene changing under it.
      if (this.backdrop) this.backdrop.classList.add('profile');
      // The figure's first moment is here, with the welcome screen —
      // never on the dark logo or press-PS screens before it (the Home
      // host is held back while body.booting, see ui/sonahost.js), and
      // only when "Avatar on Start-Up" is on (avatarShouldShow). He is
      // synced as the screen builds in, not before it.
      this.sona = new SonaHost('welcome');
      this.el.append(this.sona.el);
      this.stage.el.append(this.el);
      emit('clock');
      this.items = this.buildItems();
      this.sel = Math.max(0, this.items.findIndex((it) => it.profile && it.profile.id === activeProfileId()));
      this.render(true);
      this.offSettings = on('settings', () => {
        if (this.leaving) return;
        const key = this.items[this.sel] && this.items[this.sel].key;
        this.items = this.buildItems();
        const i = this.items.findIndex((it) => it.key === key);
        if (i >= 0) this.sel = i;
        this.render(false);
      });
      this.setHandler((action) => this.handle(action));
      // Build-in: title, then the avatars, then everything else. Input waits
      // until the row is in place.
      this.busy = true;
      requestAnimationFrame(() => {
        this.el.classList.add('in');
        this.sona.sync();
      });
      setTimeout(() => this.el.classList.add('ready'), 1000);
      setTimeout(() => (this.busy = false), 1300);
    });
  }

  buildItems() {
    return [{ key: 'add', type: 'add' }, ...profiles().map((p) => ({ key: p.id, type: 'user', profile: p }))];
  }

  render(first) {
    const keep = new Map((this.itemEls || []).map((el) => [el._key, el]));
    this.itemEls = this.items.map((it, i) => {
      let el = keep.get(it.key);
      const sig = it.profile ? `${it.profile.name}|${it.profile.avatar}|${it.profile.image}` : 'add';
      if (!el || el._sig !== sig) {
        if (el) el.remove();
        const av = h('button', {
          class: 'ws-av fx',
          html: it.type === 'add' ? `<div class="ws-plus">${icon('plus')}</div>` : avatarHtml('ws-avatar', it.profile),
        });
        el = h(
          'div',
          { class: `ws-item ws-${it.type}` },
          h('div', { class: 'ws-pad', html: `<span>1</span>${icon('gamepad')}` }),
          av,
          h('div', { class: 'ws-name', text: it.type === 'add' ? t('Add User') : it.profile.name }),
          h('div', { class: 'ws-opt', html: `<span data-glyph="options">${glyph('options')}</span><span>${t('Options')}</span>` })
        );
        el._key = it.key;
        el._sig = sig;
        av.addEventListener('click', () => {
          if (this.busy) return;
          const idx = this.items.findIndex((x) => x.key === el._key);
          if (idx === this.sel && this.zone === 'row') this.choose();
          else {
            this.zone = 'row';
            this.select(idx);
          }
        });
        el.querySelector('.ws-opt').addEventListener('click', () => !this.busy && this.options());
        this.rowEl.append(el);
      }
      el.style.setProperty('--i', i);
      return el;
    });
    for (const [key, el] of keep) if (!this.items.some((it) => it.key === key)) el.remove();
    this.layout(first);
  }

  layout() {
    this.itemEls.forEach((el, i) => {
      el.style.setProperty('--x', `${(i - this.sel) * STEP}rem`);
      el.classList.toggle('sel', i === this.sel);
      el.querySelector('.ws-av').classList.toggle('focused', i === this.sel && this.zone === 'row');
    });
    this.powerBtn.classList.toggle('focused', this.zone === 'power');
  }

  select(i) {
    if (i < 0 || i >= this.items.length) {
      sfx.bump();
      return;
    }
    if (i !== this.sel) sfx.move();
    this.sel = i;
    this.layout();
  }

  focusPower(silent = false) {
    if (this.zone === 'power') return true;
    this.zone = 'power';
    if (!silent) sfx.move();
    this.layout();
    return true;
  }

  handle(action) {
    if (this.busy) return;
    unlockAudio();
    // Avatar interact mode (Y enters, Back leaves) owns the controller
    // while it is on; outside it only Y is his.
    if (this.sona && this.sona.handleAction(action)) return;
    if (this.zone === 'power') {
      if (action === 'up' || action === 'back') {
        this.zone = 'row';
        sfx.move();
        this.layout();
      } else if (action === 'confirm') this.powerMenu();
      else sfx.bump();
      return;
    }
    else if (action === 'left') this.select(this.sel - 1);
    else if (action === 'right') this.select(this.sel + 1);
    else if (action === 'down') this.focusPower();
    else if (action === 'confirm') this.choose();
    else if (action === 'options') this.options();
  }

  async choose() {
    const it = this.items[this.sel];
    if (!it || this.busy) return;
    if (it.type === 'add') {
      sfx.select();
      this.busy = true;
      const name = await textDialog({ title: 'Add User', placeholder: 'Name', okLabel: 'Add', capitalize: true });
      this.busy = false;
      if (name && name.trim()) {
        const p = await addProfile(name.trim());
        this.items = this.buildItems();
        this.sel = this.items.findIndex((x) => x.key === p.id);
        this.render(false);
      }
      return;
    }
    this.busy = true;
    this.leaving = true;
    sfx.select();
    this.picked();
    if (it.profile.id !== activeProfileId()) await useProfile(it.profile.id);
    this.offSettings();
    this.sona.destroy();
    await this.leave();
    this.resolve();
  }

  async options() {
    const it = this.items[this.sel];
    if (!it || it.type !== 'user' || this.busy) return;
    sfx.select();
    this.busy = true;
    const p = it.profile;
    const anchor = this.itemEls[this.sel].querySelector('.ws-av');
    await optionsMenu({
      title: p.name,
      anchor,
      items: [
        {
          label: 'Change Name…',
          icon: 'edit',
          run: async () => {
            const name = await textDialog({ title: 'Profile Name', value: p.name, capitalize: true });
            if (name && name.trim()) await updateProfile(p.id, { name: name.trim() });
          },
        },
        { label: 'Choose Picture…', icon: 'image', run: () => pickProfileImage(p.id) },
        p.image ? { label: 'Remove Picture', icon: 'close', run: () => (api.removeProfileImage(p.image).catch(() => {}), updateProfile(p.id, { image: null })) } : null,
        { label: 'Change Color', icon: 'sliders', run: () => updateProfile(p.id, { avatar: ((p.avatar || 0) + 1) % AVATARS.length }) },
        profiles().length > 1
          ? {
              label: 'Delete User',
              icon: 'trash',
              danger: true,
              run: async () => {
                if (await confirmDialog({ title: t('Delete {name}?', { name: p.name }), message: 'Only the profile is removed. Your games and settings stay.', confirmLabel: 'Delete', danger: true })) {
                  await removeProfile(p.id);
                }
              },
            }
          : null,
      ].filter(Boolean),
    });
    this.busy = false;
  }

  async powerMenu() {
    if (this.busy) return;
    sfx.select();
    this.busy = true;
    await optionsMenu({
      title: 'Power',
      anchor: this.powerBtn,
      side: 'above',
      items: powerOptions().map(({ label, icon: ic, run }) => ({ label, icon: ic, run })),
    });
    this.busy = false;
  }

  /** The other users and the text go first, then the chosen avatar, then the particles. */
  async leave() {
    this.el.classList.add('chosen');
    await sleep(140);
    this.el.classList.add('out');
    await sleep(320);
    this.stage.dimParticles();
    // The backdrop flares once as it goes, so Home builds in out of the
    // same light rather than over a scene that simply switched off.
    if (this.backdrop) this.backdrop.classList.add('surge', 'out');
    await sleep(380);
    this.el.remove();
    if (this.backdrop) this.backdrop.remove();
  }
}
