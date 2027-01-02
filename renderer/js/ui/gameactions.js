// Launching games and the per-game options ("…") menu.

import { h, sleep, fmtBytes } from '../util.js';
import { api, on, emit, artUrl, state, findGame, pushNotification, downloadFor, isInstalled, isAppEntry, isRunningEntry } from '../state.js';
import { sfx } from '../sound.js';
import { optionsMenu, confirmDialog, textDialog, matchDialog, themeTrackDialog, sliderDialog } from './dialogs.js';
import { mountOverlay } from './overlay.js';
import { startUpdate, startInstall, resumable } from './downloads.js';
import { t } from '../i18n.js';
import { deleteGame, offersDelete } from '../views/storage.js';
import { pickImage, pickAudio, showGameLocation, gameExeChoice } from './filebrowser.js';
import { steamGridDBPicker } from './steamgriddb.js';
import { themeHold, themeChanged, themePause, themeVolumeFor, themeVolumeChanged } from '../thememusic.js';
import { trailersEnabled, savedTrailer, downloadTrailer, deleteSavedTrailer } from './gamevideo.js';
import { Ripple, DEGREE, rippleSupported, rippleDuration, rippleSpeed, layer, drawCover, loadImage } from './ripple.js';

let launching = false;
let continuing = false;

/**
 * Stores that must stay open for this game (the optional close-unused-stores
 * setting). A known store game keeps only its own store. Anything local or
 * unknown (a .bat like the FC 26 + EA App shortcut, a folder/manual game, an
 * emulator) keeps Steam and the EA App, because a shortcut can depend on
 * either and there is no reliable way to know; Epic and Ubisoft Connect
 * still close. Xbox keeps the EA App too (EA Play titles can need it).
 */
export function storesToKeepForGame(game) {
  const target = String((game && game.launch && game.launch.target) || '');
  if (game && (game.source === 'steam' || /^steam:/i.test(target))) return ['steam'];
  if (game && (game.source === 'epic' || /^com\.epicgames\.launcher:/i.test(target))) return ['epic'];
  if (game && game.source === 'ubisoft') return ['ubisoft'];
  if (game && game.source === 'ea') return ['ea'];
  if (game && game.source === 'xbox') return ['ea'];
  return ['steam', 'ea'];
}

/**
 * Stores with a download the launcher knows is active (Steam/Epic state).
 * Paused, waiting and failed downloads do not block closing. Ubisoft/EA
 * downloads are not observable here; the setting's description says so.
 */
export function downloadProtectedStores(items) {
  const active = new Set(['starting', 'queued', 'downloading', 'installing']);
  const keep = new Set();
  for (const d of items || []) {
    if (!d || !active.has(d.status)) continue;
    keep.add(d.source === 'epic' ? 'epic' : 'steam');
  }
  return [...keep];
}

const reduced = () => document.body.classList.contains('reduce-motion');

/** Performance Mode and one of its parts (parts default on). */
export function performancePart(settings, key) {
  return !!(settings && settings.performanceMode === true && settings[key] !== false);
}

/**
 * Stores still protected after Performance Mode tried to pause downloads:
 * a Steam download that really paused no longer needs Steam kept open.
 * Epic Launcher downloads cannot be paused from outside, so Epic stays.
 */
export function performanceProtectedStores(items, prepared) {
  const keep = downloadProtectedStores(items);
  return prepared && prepared.pausedSteamDownloads ? keep.filter((store) => store !== 'steam') : keep;
}

/** The launch screen's art: the game's background (unless the ripple draws it), a shade, its logo (or name). */
function launchArt(game, status, { bg = true } = {}) {
  const hero = artUrl(game, 'hero');
  const logo = artUrl(game, 'logo');
  return [
    bg ? h('div', { class: 'launch-bg', style: hero ? { backgroundImage: `url("${hero}")` } : {} }) : null,
    h('div', { class: 'launch-shade' }),
    h(
      'div',
      { class: 'launch-center' },
      logo ? h('img', { class: 'launch-logo', src: logo, alt: '' }) : h('div', { class: 'launch-title', text: game.name }),
      status || null
    ),
  ];
}

/** Where a wave starts: the middle of `from` (else of the screen). */
function wavePoint(el, from) {
  const r = from instanceof Element && from.isConnected ? from.getBoundingClientRect() : null;
  el.style.setProperty('--lx', `${r && r.width ? r.left + r.width / 2 : window.innerWidth / 2}px`);
  el.style.setProperty('--ly', `${r && r.height ? r.top + r.height / 2 : window.innerHeight / 2}px`);
}

/* The PS5's background ripple (ui/ripple.js) ------------------------------
 * Its BG layer under the UI: a game's launch (LaunchingGame) ripples the
 * game's picture in over Home's background while the page's buttons and text
 * fade out above it, then the picture slowly zooms (the game splash). Going
 * back to Home, the game's picture ripples away (CustomImageRipple; RippleBack
 * is the same ripple natively) out of what was pressed. Degree Normal (see
 * docs/ps5-parity.md › Ripple). Without WebGL2 the CSS waves stay. */

/** The middle of `el` as fractions of `box` (a rect), else of the box's middle. */
function rippleOrigin(el, box) {
  const r = el instanceof Element && el.isConnected ? el.getBoundingClientRect() : null;
  if (!r || !r.width || !box.width || !box.height) return [0.5, 0.5];
  return [(r.left + r.width / 2 - box.left) / box.width, (r.top + r.height / 2 - box.top) / box.height];
}

/**
 * A ripple canvas in the launcher's window. under: between the page's
 * background and its views (the views fade above it, as the PS5's UI does
 * above its BG layer); else over everything. pictures(w, h): [old, new] at
 * its size (null: transparent there, what's behind shows). Null without WebGL2.
 */
async function bgRipple(pictures, { under = true } = {}) {
  if (!rippleSupported()) return null;
  const canvas = h('canvas', { class: `bg-ripple${under ? '' : ' over'}`, 'aria-hidden': 'true' });
  if (under) document.getElementById('app').insertBefore(canvas, document.getElementById('views'));
  else document.getElementById('overlays').append(canvas);
  let r = null;
  try {
    r = new Ripple(canvas);
  } catch {}
  if (!r || !r.ok) {
    canvas.remove();
    return null;
  }
  try {
    const [a, b] = await pictures(canvas.width, canvas.height);
    r.set(0, a);
    r.set(1, b);
    if (a instanceof HTMLCanvasElement) a.width = a.height = 0;
    if (b instanceof HTMLCanvasElement) b.width = b.height = 0;
    return r;
  } catch {
    r.destroy();
    canvas.remove();
    return null;
  }
}

/** Fade the ripple's canvas out (ms), then it's gone. */
function rippleOut(r, ms = 0) {
  if (!r) return;
  r.hurry();
  const c = r.canvas;
  const end = () => {
    r.destroy();
    c.remove();
  };
  if (!ms) return end();
  c.style.transition = `opacity ${ms}ms ease`;
  c.style.opacity = '0';
  setTimeout(end, ms);
}

/**
 * Home's background as it is behind the page now; null if it can't be drawn
 * (then the live page shows). (herobg.js only in the launcher's window: the
 * in-game menu's page has no background, and this module is in it too.)
 */
async function homePicture(w, hh) {
  if (!document.getElementById('hero-bg')) return null;
  const { heroBg } = await import('./herobg.js');
  let ok = false;
  const c = layer(w, hh, (ctx) => (ok = heroBg.snapshot(ctx, w, hh)));
  return ok ? c : null;
}

/** A game's launch background framed as .launch-bg is (the screen and 1 % more, cover, 30 % down); black without one. */
async function artPicture(game, w, hh) {
  const img = await loadImage(artUrl(game, 'hero'));
  return layer(w, hh, (ctx) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, hh);
    if (img) drawCover(ctx, img, { x: -0.01 * w, y: -0.01 * hh, w: 1.02 * w, h: 1.02 * hh }, 0.5, 0.3);
  });
}

/** The game's captured screen, full screen (cover). */
async function framePicture(src, w, hh) {
  const img = await loadImage(src);
  if (!img) return null;
  return layer(w, hh, (ctx) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, hh);
    drawCover(ctx, img, { x: 0, y: 0, w, h: hh });
  });
}

/** The launch screen as it ends (.arrive-overlay: the art dimmed, the shade, the logo or name), at w x hh. */
async function launchEndPicture(game, w, hh) {
  const [img, logo] = await Promise.all([loadImage(artUrl(game, 'hero')), loadImage(artUrl(game, 'logo'))]);
  const rem = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 10) * (w / window.innerWidth);
  return layer(w, hh, (ctx) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, hh);
    if (img) {
      ctx.save();
      ctx.filter = 'brightness(0.55)';
      const bw = 1.02 * 1.012 * w;
      const bh = 1.02 * 1.012 * hh;
      drawCover(ctx, img, { x: (w - bw) / 2, y: (hh - bh) / 2, w: bw, h: bh }, 0.5, 0.3);
      ctx.restore();
    }
    // .launch-shade: radial-gradient(80% 80% at 50% 50%, rgba(0, 0, 0, 0.1), rgba(0, 0, 0, 0.85)).
    ctx.save();
    ctx.translate(w / 2, hh / 2);
    ctx.scale(0.8 * w, 0.8 * hh);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, 'rgba(0, 0, 0, 0.1)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0.85)');
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
    ctx.shadowOffsetY = rem;
    ctx.shadowBlur = 3 * rem;
    if (logo) {
      // .launch-logo: its own size, no more than 70 x 30 rem.
      const k = Math.min(w / window.innerWidth, (70 * rem) / logo.naturalWidth, (30 * rem) / logo.naturalHeight);
      const lw = logo.naturalWidth * k;
      const lh = logo.naturalHeight * k;
      ctx.drawImage(logo, (w - lw) / 2, (hh - lh) / 2, lw, lh);
    } else {
      ctx.shadowColor = 'transparent';
      ctx.fillStyle = '#fff';
      ctx.font = `600 ${7 * rem}px ${getComputedStyle(document.body).fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(game.name, w / 2, hh / 2, 120 * rem);
    }
    ctx.restore();
  });
}

const openingApps = new Set();

/**
 * Open an Apps-tab tool (DS4Windows, MSI Afterburner, a .bat shortcut…).
 * An app is not a game: no launch screen, no wave, no minimize/freeze, and
 * no error toast when it is already running in the background or the tray
 * with no window to bring forward — that is its normal state. Only a real
 * failure to start it is reported, in app language.
 */
export async function openApp(game) {
  if (!game || openingApps.has(game.id)) return;
  openingApps.add(game.id);
  sfx.select();
  try {
    if (isRunningEntry(game)) {
      // Bring its window forward if it has one; tray/background tools have
      // none, and that is fine — stay silent instead of "can't switch to
      // the game window". But a return that really failed (the app has a
      // window and it never came to the front) says so, instead of the
      // press doing nothing at all on the TV.
      const r = await api.continueGame(game.id).catch(() => null);
      if (r && r.continued === false) {
        sfx.error();
        pushNotification({ error: true, title: t("Couldn't go back to {name}", { name: game.name }), icon: 'info', gameId: game.id });
      }
      return;
    }
    const result = await api.launch(game.id);
    // The host found it already running and tried to focus it: same tray
    // case as above, never an error for an app.
    if (result && typeof result.continued === 'boolean') return;
  } catch (err) {
    sfx.error();
    pushNotification({ error: true, title: t("Can't open {name}", { name: game.name }), body: String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), icon: 'info', gameId: game.id });
  } finally {
    openingApps.delete(game.id);
  }
}

/**
 * Bring a running game back to the front. from: what was pressed (Continue):
 * the launch wave spreads out of it first, as starting a game does, and
 * stays until the launcher is behind the game.
 */
export async function continueGame(game, { from = null } = {}) {
  if (!game) return;
  if (isAppEntry(game)) return openApp(game);
  if (continuing || launching) return;
  continuing = true;
  sfx.select();
  let wave = null;
  let rip = null;
  const app = document.getElementById('app');
  try {
    if (from && !reduced()) {
      // The game's own screen as it is now (its window, captured) is what waves
      // in, as on a PS5; its launch art if there's no picture of it.
      const frame = api.gameFrame ? await Promise.race([api.gameFrame(game.id).catch(() => null), sleep(800).then(() => null)]) : null;
      // The PS5's ripple: Home's background giving way to the game's screen.
      rip = await bgRipple(async (w, hh) => {
        const old = homePicture(w, hh);
        return [await old, (frame && (await framePicture(frame, w, hh))) || (await artPicture(game, w, hh))];
      });
      if (rip) {
        const el = h('div', { class: 'overlay launch-overlay resume ripple' }, ...(frame ? [] : launchArt(game, null, { bg: false })));
        app.classList.add('launching');
        wave = mountOverlay(el, () => true, { closeDelay: 700 });
        rip.play({ origin: rippleOrigin(from, rip.canvas.getBoundingClientRect()), degree: DEGREE.normal, kind: 'game' });
        // The game comes in front once the ripple has all but landed (98 % of
        // the way, 70 % of its time): it looks the same, so the change can't be seen.
        await sleep(0.7 * rippleDuration(DEGREE.normal, 'game') * rippleSpeed());
      } else {
        if (frame) {
          const img = new Image();
          img.src = frame;
          await img.decode().catch(() => {});
        }
        const art = frame ? [h('div', { class: 'launch-frame', style: { backgroundImage: `url("${frame}")` } })] : launchArt(game);
        const el = h('div', { class: 'overlay launch-overlay resume' }, ...art);
        wavePoint(el, from);
        app.classList.add('launching');
        wave = mountOverlay(el, () => true, { closeDelay: 700 });
        // With the game's picture the wave plays out (0.667 s) before the game
        // comes in front: it looks the same, so the change can't be seen.
        await sleep(frame ? 700 : 450);
      }
    }
    let ok = false;
    try {
      const r = await api.continueGame(game.id);
      ok = !!(r && r.continued);
    } catch {}
    // Plain failure with the controller-only way out: hold PS and
    // switch through Xbox (that path always works), or try Continue
    // again. Title stays the game's name.
    if (!ok) pushNotification({ error: true, title: game.name, body: "Couldn't switch to the game window. Hold PS and switch through Xbox, or try Continue again.", icon: 'info', kind: 'game', gameId: game.id });
    if (wave) {
      // Gone once the game is in front (the launcher minimizes 0.3 s after).
      await sleep(ok ? 900 : 0);
    }
  } finally {
    if (wave) {
      app.classList.remove('launching');
      wave.close();
      rippleOut(rip, 700);
    }
    continuing = false;
  }
}

/**
 * Back on Home from a game. From its quick menu's Home (the game still
 * running, `from` = where that button is): the game's picture (`frame`, else
 * its art) over everything, and a wave out of the button brings Home through
 * it. Otherwise, with the game running: its art draws back into its tile
 * (`to`), the launch wave run backwards (the PS5's RippleBack). The game
 * closed: the screen comes up out of black (the PS5's FadeToBlack, reversed).
 * With WebGL2 the game's picture goes in the PS5's ripple (CustomImageRipple,
 * Normal: 633 ms; RippleBack is the same ripple natively), out of the button
 * or the tile; the CSS overlay is then only its cover until it's ready.
 */
export function arriveFromGame(game, { closed = false, to = null, from = null, frame = null, wait = null, under = false } = {}) {
  if (reduced()) return;
  const app = document.getElementById('app');
  if (under) return arriveUnder(app, wait);
  const gone = closed || !game;
  const out = !gone && !!from;
  const ripple = !gone && rippleSupported();
  // From the in-game menu: the game's own picture (its window, captured as
  // the menu went), else its launch art.
  const art = gone ? [] : frame ? [h('div', { class: 'arrive-frame', style: { backgroundImage: `url("${frame}")` } })] : launchArt(game);
  const el = h('div', { class: `arrive-overlay${gone ? ' closed' : ''}${out ? ' out' : ''}${wait || ripple ? ' hold' : ''}`, 'aria-hidden': 'true' }, ...art);
  if (out) {
    // A wave out of the button pressed in the in-game menu (`from`: fractions of the screen).
    el.style.setProperty('--lx', `${from.x * window.innerWidth}px`);
    el.style.setProperty('--ly', `${from.y * window.innerHeight}px`);
  } else wavePoint(el, to);
  document.getElementById('overlays').append(el);
  app.classList.remove('arriving');
  void app.offsetWidth;
  app.classList.add('arriving');
  app.classList.toggle('arrive-hold', !!wait || ripple);
  const done = () => {
    el.remove();
    if (!document.querySelector('.arrive-overlay, .bg-ripple.over')) app.classList.remove('arriving', 'arrive-hold');
  };
  el.addEventListener('animationend', (e) => e.target === el && done());
  // Held still until `wait` (the in-game menu is still over us), then off.
  const go = () => {
    el.classList.remove('hold');
    app.classList.remove('arrive-hold');
    // (Never stuck, should the animation not run in a hidden window.)
    setTimeout(done, 2000);
  };
  if (!ripple) {
    if (wait) Promise.resolve(wait).then(go, go);
    else go();
    return;
  }
  // The ripple: the game's picture (as the cover shows it) over everything,
  // transparent where it has gone (the page behind).
  const made = bgRipple(async (w, hh) => [(frame && (await framePicture(frame, w, hh))) || (await launchEndPicture(game, w, hh)), null], { under: false });
  const ready = Promise.resolve(wait).catch(() => {});
  made.then(async (r) => {
    await ready;
    if (!r) return go();
    // Drawn as the cover is, then the cover goes (in the same frame).
    r.draw(0);
    el.remove();
    app.classList.remove('arrive-hold');
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      clearTimeout(safety);
      rippleOut(r);
      done();
    };
    // (Never stuck, should frames not come in a hidden window.)
    const safety = setTimeout(end, 2500);
    r.play({ origin: out ? [from.x, from.y] : rippleOrigin(to, r.canvas.getBoundingClientRect()), degree: DEGREE.normal, kind: 'image' }).then(end);
  });
}

/**
 * The in-game menu's window plays the wave itself (a hole out of its picture
 * of the game): the page only comes in behind it as it would under ours.
 */
function arriveUnder(app, wait) {
  app.classList.remove('arriving');
  void app.offsetWidth;
  app.classList.add('arriving', 'arrive-hold');
  const go = () => {
    app.classList.remove('arrive-hold');
    setTimeout(() => {
      if (!document.querySelector('.arrive-overlay')) app.classList.remove('arriving');
    }, 700);
  };
  Promise.resolve(wait).then(go, go);
}

/** Close a running game or app (asks first). Resolves true once it has closed. */
export async function closeRunningGame(game, { ask = true } = {}) {
  if (!game) return false;
  const app = isAppEntry(game);
  if (ask) {
    const ok = await confirmDialog({
      title: t('Close {name}?', { name: game.name }),
      message: app ? 'The app will close.' : 'You’ll lose any unsaved progress.',
      confirmLabel: app ? 'Close App' : 'Close Game',
      danger: true,
    });
    if (!ok) return false;
  }
  try {
    await api.closeGame(game.id);
  } catch {}
  return !isRunningEntry(game) || !(await api.gamesRunning()).some((r) => r.id === game.id);
}

/**
 * Dismiss Starting when the game shows or exits. The host can keep watching
 * for a delayed handoff without blocking the UI for its whole grace period.
 */
function watchGameShown(id) {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  // The main process decides (it ignores anti-cheat splash windows), so
  // losing focus to a splash doesn't end the Starting… screen.
  const offStarted = api.on('game:started', (e) => e && e.id === id && done());
  let exitTimer;
  const offExit = on('game-exited', (e) => {
    if (e.id !== id) return;
    clearTimeout(exitTimer);
    // Allow two startup polls (450 ms each) for a replacement process.
    exitTimer = setTimeout(() => {
      if (!state.running.has(id)) done();
    }, 1000);
  });
  function done() {
    clearTimeout(exitTimer);
    offExit();
    offStarted();
    resolve();
  }
  return { promise, cancel: done };
}

/**
 * Start a game. from: the element it was started from (its cover, the Play
 * Game button…): the launch screen fades in out of it.
 */
export async function launchGame(game, { from = null } = {}) {
  if (!game) return;
  // Apps-tab tools open beside the launcher, never through the game path.
  if (isAppEntry(game)) return openApp(game);
  if (launching || continuing) return;
  // Owned on Steam but not on this PC: download it instead.
  if (!isInstalled(game)) return resumable(downloadFor(game)) ? startUpdate(game) : startInstall(game);
  if (isRunningEntry(game)) return continueGame(game, { from });
  // Only one game at a time: offer to close the game that is running.
  // Apps-tab tools are background helpers: they never block a game, and
  // starting one never asks to close the game either.
  const other = isAppEntry(game) ? null : [...state.running].map((id) => findGame(id)).find((g) => g && !isAppEntry(g));
  if (other) {
    const ok = await confirmDialog({
      title: t('Close {name}?', { name: other.name }),
      // (The PS5's words when another streaming game is running.)
      message: `${t('You’re already playing {name}. Do you want to close it and start {game}?', { name: other.name, game: game.name })}
${t('You’ll lose any unsaved progress.')}`,
      confirmLabel: 'Close and Start',
      cancelLabel: 'Cancel',
      danger: true,
    });
    if (!ok) return;
    const closed = await closeRunningGame(other, { ask: false });
    if (!closed) {
      pushNotification({ error: true, title: other.name, body: "The game didn't close, so the new one wasn't started.", icon: 'info', kind: 'game', gameId: other.id });
      return;
    }
  }
  launching = true;
  sfx.launch();
  // The music keeps playing over the "Starting…" screen: it only stops
  // once the game's window is actually on screen (themeHold below), or
  // the launcher minimizes/sleeps behind it. Backing out or a failed
  // start never cuts it at all.
  let shownGame = false;
  const app = document.getElementById('app');
  // The PS5's ripple draws the game's picture (under the page, which fades
  // above it), then its slow zoom; this overlay only adds the shade, the logo
  // and "Starting…". Without WebGL2, the CSS wave and art.
  const ripple = !reduced() && rippleSupported();
  const status = h('div', { class: 'launch-status' }, h('div', { class: 'spinner' }), h('span', { text: t('Starting…') }));
  const el = h('div', { class: `overlay launch-overlay${ripple ? ' ripple' : ''}` }, ...launchArt(game, status, { bg: !ripple }));
  // Where it comes from: the middle of what was pressed (else the screen's).
  wavePoint(el, from);
  let rip = null;
  let ended = false;
  if (ripple) {
    const origin = rippleOrigin(from, app.getBoundingClientRect());
    bgRipple(async (w, hh) => {
      // (Home's picture taken as it is now, while the game's loads.)
      const old = homePicture(w, hh);
      return [await old, await artPicture(game, w, hh)];
    }).then((r) => {
      if (!r) {
        // (No WebGL after all: the CSS wave, from here.)
        el.prepend(launchArt(game, null)[0]);
        el.classList.remove('ripple');
        return;
      }
      if (ended) return rippleOut(r);
      rip = r;
      r.canvas.classList.add('launch');
      r.play({ origin, degree: DEGREE.normal, kind: 'game', splash: true });
    });
  }
  app.classList.add('launching');
  // The launch screen stays up until the game's window is on screen (the
  // launcher then minimizes behind it). Back dismisses it early.
  let dismiss = null;
  const dismissed = new Promise((r) => (dismiss = r));
  const ctl = mountOverlay(
    el,
    (action) => {
      if (action === 'back') dismiss();
      return true;
    },
    { closeDelay: 700, onClose: () => dismiss() }
  );
  const shown = watchGameShown(game.id);
  let timeout;
  try {
    await sleep(650);
    // Performance Mode: pause what can be paused before the game opens
    // (Steam has to restart for that, so it cannot be done afterwards).
    // Best effort only: a failure here never stops the game opening.
    let prepared = null;
    if (!isAppEntry(game) && (state.settings.pauseDownloadsWhilePlaying === true || performancePart(state.settings, 'performancePauseDownloads')) && typeof api.performancePrepare === 'function') {
      prepared = await api.performancePrepare(game.id).catch(() => null);
    }
    const result = await api.launch(game.id);
    // Optional, off by default (or Performance Mode): once the game is
    // starting, close the other store apps in the background (never
    // awaited, so launching never waits on it and nothing polls afterwards).
    if (!isAppEntry(game) && (state.settings.closeUnusedStoresOnLaunch === true || performancePart(state.settings, 'performanceCloseStores')) && !(result && typeof result.continued === 'boolean')) {
      api.closeUnusedStores(storesToKeepForGame(game), performanceProtectedStores(state.downloads.items, prepared)).catch(() => {});
    }
    // The monitor can find an already-running game during the ripple. In
    // that case the host switches to it and never sends game:started.
    if (result && typeof result.continued === 'boolean') {
      if (!result.continued) throw new Error(t("Can't switch to the game window."));
      return;
    }
    const expired = new Promise((resolve) => {
      timeout = setTimeout(() => resolve('timeout'), 120000);
    });
    const how = await Promise.race([shown.promise.then(() => 'shown'), dismissed.then(() => 'back'), expired]);
    if (how === 'shown') {
      // The game is on screen now: the music fades out and stays held
      // until the launcher is back in front with no game running
      // (thememusic.js releases the hold then).
      shownGame = !isAppEntry(game);
      if (shownGame) themeHold(true);
    } else api.launchCancel().catch(() => {});
  } catch (err) {
    sfx.error();
    pushNotification({ error: true, title: t("Can't start {name}", { name: game.name }), body: String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), icon: 'info', kind: 'game', template: 'A', gameId: game.id });
  } finally {
    clearTimeout(timeout);
    shown.cancel();
    app.classList.remove('launching');
    ctl.close();
    // (A ripple still running ends at twice the speed as it fades: EndTransition.)
    ended = true;
    rippleOut(rip, 700);
    launching = false;
    // Shown: keep the hold (released on return). Anything else: the
    // music was never cut, and this just makes sure no hold lingers.
    if (!shownGame) themeHold(false);
  }
}

/** Name comparison for re-matching: case/accents/punctuation ignored. */
export function normalizeGameName(name) {
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
export function exactNameMatch(name, results) {
  const want = normalizeGameName(name);
  const hits = (results || []).filter((r) => normalizeGameName(r.name) === want);
  return hits.length === 1 ? hits[0] : null;
}
/** Token-set match for name variants ("Telltale Batman Season 1" vs
 *  "Batman - The Telltale Series"): same meaningful tokens, season
 *  words dropped. Only when exactly one candidate qualifies. */
export function fuzzyNameMatch(name, results) {
  const drop = new Set(['the', 'season', 'episode', 'series', '1', 'one']);
  const tokens = (n) => new Set(normalizeGameName(n).split(' ').filter((w) => w && !drop.has(w)));
  const want = tokens(name);
  if (!want.size) return null;
  const hits = (results || []).filter((r) => {
    const got = tokens(r.name);
    return got.size === want.size && [...want].every((w) => got.has(w));
  });
  return hits.length === 1 ? hits[0] : null;
}

/** Buscar informações deste jogo (Edley, 2027-01-01): re-match THIS game
 *  only, by its current (corrected) name — an Epic game that arrived
 *  with an abbreviated name never got cover/info, and the only refresh
 *  was "download everything for everyone". Exact match applies at once;
 *  ambiguous opens the picker with covers; no match keeps his name and
 *  everything else. Name, playtime, favorite, hidden, pin and per-game
 *  settings are never touched. */
export async function refreshGameInfo(game) {
  const g = findGame(game.id) || game;
  pushNotification({ title: t('Looking up {name}…', { name: g.name }), icon: 'refresh', silent: true, gameId: g.id });
  let results = [];
  try { results = (await api.searchSteam(g.name)) || []; } catch { results = []; }
  const exact = exactNameMatch(g.name, results) || fuzzyNameMatch(g.name, results);
  if (exact && exact.appid) {
    await api.setMatch(g.id, String(exact.appid));
    pushNotification({ title: t('Cover and information updated'), body: g.name, icon: 'image', gameId: g.id });
    return 'exact';
  }
  if (results.length) {
    const appid = await matchDialog(g);
    if (!appid) return 'cancelled';
    await api.setMatch(g.id, appid === 'none' ? null : appid);
    if (appid !== 'none') pushNotification({ title: t('Cover and information updated'), body: g.name, icon: 'image', gameId: g.id });
    return 'picked';
  }
  // No store match: still retry this game's own art/info fetch with the
  // corrected name (clears the old "no match" mark), keep everything.
  await api.refreshInfo(g.id).catch(() => {});
  pushNotification({ title: t('No match found for {name}', { name: g.name }), body: t('Your name and settings were kept. Try Renomear with the full name, then search again.'), icon: 'info', gameId: g.id });
  return 'none';
}

async function changeArtwork(game, anchor) {
  const custom = (kind) => async () => {
    const file = await pickImage('Choose an Image', 'art');
    if (!file) return;
    const g = await api.customArt(game.id, kind, file);
    if (g) pushNotification({ title: 'Artwork updated', body: game.name, icon: 'image', gameId: game.id, silent: false });
  };
  await optionsMenu({
    title: 'Change Artwork',
    anchor,
    items: [
      ...(state.settings.sgdbKey?.trim() || state.info?.sgdb ? [{ label: 'Choose from SteamGridDB…', icon: 'image', run: () => steamGridDBPicker(game) }] : []),
      {
        label: 'Find on Steam…',
        icon: 'search',
        run: async () => {
          const appid = await matchDialog(game);
          if (!appid) return;
          pushNotification({ title: 'Updating artwork', body: game.name, icon: 'refresh', silent: true });
          await api.setMatch(game.id, appid === 'none' ? null : appid);
        },
      },
      { label: 'Refresh Artwork', icon: 'refresh', run: () => api.refreshArt(game.id) },
      { label: 'Custom Tile Image…', icon: 'image', run: custom('grid') },
      { label: 'Custom Background…', icon: 'image', run: custom('hero') },
      { label: 'Custom Logo…', icon: 'image', run: custom('logo') },
    ],
  });
}

/** Options › Theme Music, in a few words: what plays for this game. */
function themeMusicLabel(game) {
  if (state.settings.themeMusic !== true) return 'Off in Settings';
  const m = game.themeMusic;
  if (!m) return 'Automatic';
  if (m.mode === 'off') return 'Off';
  if (m.mode === 'file') return m.path.split(/[\\/]/).pop();
  return m.title || 'Chosen Track';
}

/** Options › Theme Music: found automatically, a chosen video, a file of one's own, or none. */
async function chooseThemeMusic(game, anchor) {
  const id = game.id;
  const m = game.themeMusic;
  const mode = m ? m.mode : 'auto';
  const youtube = state.settings.themeMusic === true; // yt-dlp is there
  const choice = await optionsMenu({
    title: 'Theme Music',
    anchor,
    items: [
      { value: 'auto', label: 'Automatic', hint: 'Its theme, found on YouTube', checked: mode === 'auto' },
      { value: 'track', label: 'Choose from YouTube…', hint: !youtube ? 'Turn on Game Theme Music in Settings' : mode === 'track' ? m.title : undefined, disabled: !youtube, checked: mode === 'track' },
      { value: 'file', label: 'Your Own File…', hint: mode === 'file' ? themeMusicLabel(game) : undefined, checked: mode === 'file' },
      { value: 'off', label: 'Off for This Game', checked: mode === 'off' },
      { section: true },
      {
        value: 'volume',
        label: 'Music Volume…',
        icon: 'volume',
        hint: typeof game.themeMusicVolume === 'number' ? `${game.themeMusicVolume}%` : t('General ({n}%)', { n: themeVolumeFor(game) }),
      },
    ],
  });
  if (choice && choice.value === 'volume') return chooseThemeVolume(game);
  if (!choice) return;
  let pick = null;
  if (choice.value === 'track') {
    const tr = await themeTrackDialog(game);
    if (!tr) return;
    pick = { mode: 'track', source: 'youtube', id: tr.id, title: tr.title, channel: tr.channel };
  } else if (choice.value === 'file') {
    const file = await pickAudio('Choose Theme Music');
    if (!file) return;
    pick = { mode: 'file', path: file };
  } else if (choice.value === 'off') pick = { mode: 'off' };
  await api.updateGame(id, { themeMusic: pick });
  const g = findGame(id);
  if (g) g.themeMusic = pick || undefined;
  themeChanged(id);
}

/**
 * Options › Theme Music › Music Volume: this game's own volume, 0-100%,
 * saved on the game and heard at once (the menu's pause lifts while the
 * slider is up). Back leaves it as it was.
 */
async function chooseThemeVolume(game) {
  const id = game.id;
  const before = typeof game.themeMusicVolume === 'number' ? game.themeMusicVolume : null;
  const apply = (v) => {
    const g = findGame(id);
    if (g) {
      if (v == null) delete g.themeMusicVolume;
      else g.themeMusicVolume = v;
    }
    themeVolumeChanged(id);
  };
  themePause(false);
  let picked;
  try {
    picked = await sliderDialog({
      title: 'Music Volume',
      value: themeVolumeFor(game),
      min: 0,
      max: 100,
      step: 5,
      unit: '%',
      onChange: (v) => apply(v),
    });
  } finally {
    themePause(true);
  }
  if (picked == null) {
    apply(before);
    return;
  }
  apply(picked);
  await api.updateGame(id, { themeMusicVolume: picked });
}

/**
 * Show the options menu for a game ("…" / the Options button). Its theme
 * music pauses while the menu (or anything opened from it) is up.
 * extra: additional items prepended to the menu.
 */
export async function gameOptions(game, anchor, opts) {
  if (!game) return;
  themePause(true);
  try {
    return await gameOptionsMenu(game, anchor, opts);
  } finally {
    themePause(false);
  }
}

/* Per-game settings shared by installed and not-yet-installed games: what
 * makes sense to choose before downloading (theme music, pausing in
 * menus, the controller) is set here and saved on the library entry, so
 * it is already in place when the game is installed. */

function favoriteItem(game) {
  return {
    label: game.favorite ? 'Remove from Favorites' : 'Add to Favorites',
    icon: game.favorite ? 'starFill' : 'star',
    run: () => api.updateGame(game.id, { favorite: !game.favorite }),
  };
}

function homePinItem(game) {
  return {
    label: game.homePin ? 'Unpin from Home Screen' : 'Pin to Home Screen',
    icon: 'fHome',
    run: () => api.updateGame(game.id, game.homePin ? { homePin: false } : { homePin: true, hidden: false, offHome: false }),
  };
}

function themeMusicItem(game, anchor) {
  return isAppEntry(game) ? null : { label: 'Theme Music', icon: 'music', hint: themeMusicLabel(game), submenu: true, run: () => chooseThemeMusic(game, anchor) };
}

function trailerItems(game, saved) {
  return [
    !isAppEntry(game) && trailersEnabled()
      ? { label: saved ? 'Download Trailer Again' : 'Download Trailer', icon: 'download', hint: saved ? t('Saved · {size}', { size: fmtBytes(saved.size || 0) }) : undefined, run: () => downloadTrailer(findGame(game.id) || game) }
      : null,
    saved ? { label: 'Delete Downloaded Trailer', icon: 'trash', danger: true, run: () => deleteSavedTrailer(findGame(game.id) || game) } : null,
  ];
}

const PAUSE_MODES = [
  { value: 'auto', label: 'Automatic', hint: 'Only while the game is offline' },
  { value: 'always', label: 'Always' },
  { value: 'never', label: 'Never' },
];

function pauseInMenusItem(game, anchor) {
  if (isAppEntry(game)) return null;
  const pauseMode = game.pauseMode || 'auto';
  return {
    label: 'Pause in Menus',
    icon: 'pause',
    hint: (PAUSE_MODES.find((m) => m.value === pauseMode) || PAUSE_MODES[0]).label,
    submenu: true,
    run: async () => {
      const choice = await optionsMenu({
        title: 'Pause While Menus Are Open',
        anchor,
        items: PAUSE_MODES.map((m) => ({ ...m, checked: m.value === pauseMode })),
      });
      if (choice) await api.updateGame(game.id, { pauseMode: choice.value });
    },
  };
}

// Controller passthrough: single-player games that use the DualSense's own
// features (HD haptics, adaptive triggers) can get the real controller and
// are paused while a menu is open instead. With the virtual one, each game
// can have its own kind of controller (an Xbox one for a game that only
// knows Xbox buttons, say).
function controllerItem(game, anchor) {
  if (isAppEntry(game) || !state.settings.controllerPassthrough) return null;
  return { label: 'Controller', icon: 'gamepad', submenu: true, run: () => pickControllerMode(game, anchor) };
}

// Store games can start through their store (kept hidden) or straight from
// their own executable, without the store client. Installed games only:
// how a game starts is no use before it is on the PC.
const STORE_NAMES = { steam: 'Steam', epic: 'Epic Games', ubisoft: 'Ubisoft Connect' };

function launchMethodItem(game, anchor) {
  const store = STORE_NAMES[game.source];
  const canDirect = !!(game.direct && game.direct.target) || (game.source === 'steam' && !!game.installDir);
  if (!store || !canDirect) return null;
  const LAUNCH_MODES = [
    { value: 'auto', label: 'Automatic', hint: t(state.settings.preferDirect && game.directSafe ? 'Directly' : 'Through {store}', { store }) },
    { value: 'direct', label: 'Directly', hint: t('Without {store}', { store }) },
    { value: 'store', label: t('Through {store}', { store }) },
  ];
  const launchMode = game.launchMode || 'auto';
  return {
    label: 'Launch Method',
    icon: 'play',
    hint: (LAUNCH_MODES.find((m) => m.value === launchMode) || LAUNCH_MODES[0]).label,
    submenu: true,
    run: async () => {
      const choice = await optionsMenu({
        title: 'Launch Method',
        anchor,
        items: LAUNCH_MODES.map((m) => ({ ...m, checked: m.value === launchMode })),
      });
      if (!choice || choice.value === launchMode) return;
      if (choice.value === 'direct') {
        const ok = await confirmDialog({
          title: 'Start this game directly?',
          message: t(
            game.source === 'ubisoft'
              ? 'The game starts from its own executable. Ubisoft games still need Ubisoft Connect, which they start in the background themselves. Games with anti-cheat (like BattlEye) may refuse to start this way.'
              : "The game starts from its own executable without {store}. Online games that need a {store} sign-in may not connect, and some games restart themselves through {store}.",
            { store }
          ),
          confirmLabel: 'Start Directly',
        });
        if (!ok) return;
      }
      await api.updateGame(game.id, { launchMode: choice.value });
    },
  };
}

async function gameOptionsMenu(game, anchor, { extra = [] } = {}) {
  const id = game.id;
  const running = isRunningEntry(game);
  const dl = downloadFor(game);
  if (!isInstalled(game)) return notInstalledOptions(game, anchor, dl);
  const saved = !isAppEntry(game) && trailersEnabled() ? await savedTrailer(game) : null;
  // As the PS5's: Close Game first while it runs; no Play (the tile's own button).
  const items = [
    ...extra,
    running ? { label: isAppEntry(game) ? 'Close App' : 'Close Game', icon: 'close', danger: true, run: () => closeRunningGame(findGame(id) || game) } : null,
    // A Steam update waiting (or one that stopped): start it from here too.
    dl && (dl.status === 'available' || dl.status === 'error' || dl.status === 'paused')
      ? { label: dl.status === 'paused' ? 'Resume Download' : 'Update', icon: 'download', run: () => startUpdate(findGame(id) || game) }
      : null,
    favoriteItem(game),
    homePinItem(game),
    { label: 'Change Artwork', icon: 'image', submenu: true, run: () => changeArtwork(game, anchor) },
    { label: 'Find Cover and Information for This Game', icon: 'refresh', run: () => refreshGameInfo(game) },
    themeMusicItem(game, anchor),
    ...trailerItems(game, saved),
    pauseInMenusItem(game, anchor),
    controllerItem(game, anchor),
    launchMethodItem(game, anchor),
    // Its files, name, where it shows, its start arguments and removing it, in
    // a block of its own at the bottom (where the PS5 has Eject Disc).
    { section: true },
    { label: 'Manage', icon: 'sliders', submenu: true, run: () => manageGame(game, anchor) },
  ];
  return optionsMenu({ title: game.name, anchor, wide: true, items: items.filter(Boolean) });
}

/**
 * A game that isn't on this PC yet: download it, and set up everything that
 * makes sense before downloading — the same per-game settings an installed
 * game has, in the same order. They are saved on the library entry, so
 * they are already in place when the game is installed. What only makes
 * sense with the game on disk (closing it, its file location, deleting it)
 * stays out.
 */
async function notInstalledOptions(game, anchor, dl) {
  const id = game.id;
  const saved = !isAppEntry(game) && trailersEnabled() ? await savedTrailer(game) : null;
  return optionsMenu({
    title: game.name,
    anchor,
    items: [
      resumable(dl) ? { label: 'Resume Download', icon: 'download', run: () => startUpdate(findGame(id) || game) } : dl ? null : { label: 'Download', icon: 'download', run: () => startInstall(findGame(id) || game) },
      favoriteItem(game),
      homePinItem(game),
      { label: 'Change Artwork', icon: 'image', submenu: true, run: () => changeArtwork(game, anchor) },
    { label: 'Find Cover and Information for This Game', icon: 'refresh', run: () => refreshGameInfo(game) },
      themeMusicItem(game, anchor),
      ...trailerItems(game, saved),
      pauseInMenusItem(game, anchor),
      controllerItem(game, anchor),
      // No Launch Method here: how the game starts only matters once it is
      // on the PC, so it stays with the installed games.
      // Steam's: the launcher's own Steam Store page; Epic's: its store in the Epic Games Launcher.
      game.source === 'steam' && game.steamAppId ? { label: 'View in Steam Store', icon: 'bag', run: () => emit('open-store', { appid: String(game.steamAppId) }) } : null,
      game.source === 'epic' && game.epicSlug ? { label: 'View in Epic Games Store', icon: 'external', run: () => api.openExternal(`com.epicgames.launcher://store/p/${encodeURIComponent(game.epicSlug)}`) } : null,
      { section: true },
      { label: 'Manage', icon: 'sliders', submenu: true, run: () => manageGame(game, anchor) },
    ].filter(Boolean),
    wide: true,
  });
}

/** Options › Manage: Open File Location, Rename, Move to Media, Take off Home Screen, Hide Game, Launch Options, Delete, Remove from Library. */
async function manageGame(game, anchor) {
  const id = game.id;
  const installed = isInstalled(game);
  const canDirect = !!(game.direct && game.direct.target) || (game.source === 'steam' && !!game.installDir);
  const hasArgs = installed && game.launch && (game.launch.type === 'exe' || game.launch.type === 'steam' || canDirect);
  await optionsMenu({
    title: 'Manage',
    anchor,
    items: [
      installed ? { label: 'Open File Location', icon: 'folder', run: () => showGameLocation(findGame(id) || game) } : null,
      // Folder games with several candidate programs: which one starts it.
      installed ? gameExeChoice(findGame(id) || game, anchor) : null,
      {
        label: 'Rename…',
        icon: 'edit',
        run: async () => {
          const name = await textDialog({ title: 'Rename', value: game.name, capitalize: true });
          if (name && name.trim() && name.trim() !== game.name) {
            await api.updateGame(id, { name: name.trim() });
            const look = await confirmDialog({
              title: 'Find Cover and Information?',
              message: t('Search for cover and information with the new name “{name}”? Only this game is looked up.', { name: name.trim() }),
              confirmLabel: 'Search',
            });
            if (look) await refreshGameInfo({ ...game, name: name.trim() });
          }
        },
      },
      isAppEntry(game)
        ? { label: 'Move to Games', icon: 'gamepad', run: () => api.updateGame(id, { category: 'game', appTab: false }) }
        : { label: 'Move to Apps', icon: 'bag', run: () => api.updateGame(id, { category: 'app', appTab: true }) },
      game.category === 'media'
        ? { label: 'Move to Games', icon: 'gamepad', run: () => api.updateGame(id, { category: 'game', appTab: false }) }
        : { label: 'Move to Media', icon: 'music', run: () => api.updateGame(id, { category: 'media', appTab: false }) },
      {
        // Off the Home Screen only: the game stays in Your Collection and
        // does not go to the Hidden tab (that is Hide Game, below).
        label: game.offHome ? 'Show on Home Screen' : 'Take off Home Screen',
        icon: 'fHome',
        hint: game.offHome ? 'Off the Home Screen · stays in Your Collection' : 'Stays in Your Collection',
        run: () => api.updateGame(id, game.offHome ? { offHome: false } : { offHome: true, homePin: false }),
      },
      {
        label: game.hidden ? 'Unhide Game' : 'Hide Game',
        icon: game.hidden ? 'eye' : 'eyeOff',
        hint: game.hidden ? 'In the Hidden tab' : 'Goes to the Hidden tab',
        run: () => api.updateGame(id, { hidden: !game.hidden }),
      },
      hasArgs
        ? {
            label: 'Launch Options…',
            icon: 'play',
            run: async () => {
              const current = game.launch.type === 'exe' ? game.launch.args || '' : game.launchArgs || '';
              const args = await textDialog({ title: 'Launch arguments', value: current, placeholder: '-windowed -novid' });
              if (args !== null) await api.updateGame(id, { launchArgs: args });
            },
          }
        : null,
      // Uninstall: the game's files go (Steam's way for Steam games, Epic's
      // record and folder for Epic games), see Settings › Storage.
      installed && offersDelete(game) ? { label: game.source === 'epic' ? 'Uninstall' : 'Delete', icon: 'trash', danger: true, run: () => deleteGame(findGame(id) || game) } : null,
      {
        label: 'Remove from Library',
        icon: 'trash',
        danger: true,
        run: async () => {
          const ok = await confirmDialog({
            title: t('Remove {name}?', { name: game.name }),
            message: game.source === 'manual'
              ? 'It will be removed from the launcher. Your game files are not touched. You can add it again manually.'
              : installed
              ? 'It will be removed from the launcher and ignored by future scans. Your game files are not touched.\nYou can bring removed games back in Settings › Library.'
              : 'It will be removed from the launcher and ignored by future scans. You still own it on Steam.\nYou can bring removed games back in Settings › Library.',
            confirmLabel: 'Remove',
            danger: true,
          });
          if (ok) await api.removeGame(id);
        },
      },
    ].filter(Boolean),
  });
}

export function isRunning(game) {
  return isRunningEntry(game);
}

export function isRunningGame(game) {
  return !!game && state.running.has(game.id) && !isAppEntry(game);
}

/* Controller passthrough, per game ---------------------------------- */

const CONTROLLER_MODES = [
  { value: 'virtual', label: 'Virtual Controller', hint: 'Ignores presses in menus' },
  { value: 'real', label: 'Real Controller', hint: 'The game uses it directly' },
];

/** What the virtual controller is shown to games as (Settings › Controllers sets the default). */
export const PAD_EMULATION = [
  { value: 'dualsense', label: 'DualSense', hint: 'Touchpad, motion, PlayStation buttons' },
  { value: 'dualshock4', label: 'DualShock 4', hint: 'For games that only know PS4 controllers' },
  { value: 'xbox360', label: 'Xbox Controller', hint: 'Xbox buttons; no touchpad or motion' },
];

export function emulationName(value) {
  return (PAD_EMULATION.find((m) => m.value === value) || PAD_EMULATION[0]).label;
}

export function controllerModeLabel(game) {
  return (CONTROLLER_MODES.find((m) => m.value === (game.controllerMode || 'virtual')) || CONTROLLER_MODES[0]).label;
}

/** The game's own emulated controller, or "Default (…)" when it follows the setting. */
export function padEmulationLabel(game) {
  const own = game.padEmulation && game.padEmulation !== 'default' ? game.padEmulation : null;
  return own ? emulationName(own) : t('Default ({name})', { name: t(emulationName(state.settings.passthroughEmulation)) });
}

/**
 * Controller for this game: the real one, or the virtual one, whose kind
 * (DualSense, DualShock 4, Xbox, or the default) is chosen in a menu beside it.
 */
export async function pickControllerMode(game, anchor) {
  const cur = game.controllerMode || 'virtual';
  const choice = await optionsMenu({
    title: 'Controller for This Game',
    anchor,
    index: Math.max(0, CONTROLLER_MODES.findIndex((m) => m.value === cur)),
    items: CONTROLLER_MODES.map((m) =>
      m.value === 'virtual'
        ? { ...m, checked: cur === 'virtual', submenu: true, run: () => pickPadEmulation(game, anchor, { virtual: true }) }
        : { ...m, checked: m.value === cur }
    ),
  });
  if (!choice || choice.value !== 'real' || cur === 'real') return;
  game.controllerMode = 'real'; // shown right away; the library update follows
  await api.updateGame(game.id, { controllerMode: 'real' });
}

/** virtual: chosen from Controller › Virtual Controller, so the virtual one is the game's controller now too. */
export async function pickPadEmulation(game, anchor, { virtual = false } = {}) {
  const cur = game.padEmulation && game.padEmulation !== 'default' ? game.padEmulation : 'default';
  const items = [
    { value: 'default', label: t('Default ({name})', { name: t(emulationName(state.settings.passthroughEmulation)) }), hint: 'Settings › Controllers' },
    ...PAD_EMULATION,
  ];
  const choice = await optionsMenu({
    title: 'Emulated Controller',
    anchor,
    index: Math.max(0, items.findIndex((m) => m.value === cur)),
    items: items.map((m) => ({ ...m, checked: m.value === cur })),
  });
  if (!choice) return;
  const change = {};
  if (choice.value !== cur) change.padEmulation = choice.value;
  if (virtual && game.controllerMode === 'real') change.controllerMode = 'virtual';
  if (!Object.keys(change).length) return;
  Object.assign(game, change);
  await api.updateGame(game.id, change);
}

