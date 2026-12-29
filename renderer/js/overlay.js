// The in-game overlay window: the same quick menu as the launcher, drawn in a
// transparent always-on-top window above the game. Navigation targets
// (Home, Library, Settings…) are opened in the launcher window instead.

import { state, on, emit, loadState, api } from './state.js';
import { initDualsense } from './dualsense.js';
import { setHandler, setGamepadPolling, useGamepadApi, externalAction, overlayPadRoad } from './input.js';
import { configureSound, unlockAudio, setSoundPacks, resetAudio, withBuiltinPacks } from './sound.js';
import { topOverlay, overlayCount } from './ui/overlay.js';
import { watchFocusRings } from './ui/focusfx.js';
import { QuickMenu } from './views/quickmenu.js';
import { loadDiscord } from './discord.js';
import { startDebug } from './debug.js';
import { loadFriends } from './steamfriends.js';
import { setLanguage } from './i18n.js';
import { fmtClock } from './util.js';
import { toast } from './ui/toast.js';
import { openCaptureBar } from './ui/capturebar.js';
import { applyAppearance } from './appearance.js';
import { Ripple, DEGREE, rippleSupported, rippleMask, layer, drawCover } from './ui/ripple.js';

const router = {
  home: (params, from) => api.overlayNavigate({ view: 'home', params, from: from || null }),
  open: (view, params) => api.overlayNavigate({ view, params }),
  openSearch: () => api.overlayNavigate({ view: 'search' }),
};

let packsKey = null;

function applySettings() {
  const s = state.settings;
  document.documentElement.style.setProperty('--ui-scale', String((s.uiScale || 100) / 100));
  document.body.classList.toggle('reduce-motion', !!s.reduceMotion);
  document.documentElement.classList.toggle('font-sst', s.font === 'sst');
  applyAppearance();
  configureSound(s);
  const key = s.soundPack || '';
  if (key !== packsKey) {
    packsKey = key;
    api
      .soundPacks()
      .then(withBuiltinPacks)
      .then((list) => setSoundPacks(list, s.soundPack, null, undefined, { overlay: true }))
      .catch(() => {});
  }
  updateClock();
  applyPadRoad();
}

/**
 * The menu's controller road follows the passthrough's real state, not
 * the setting alone (see overlayPadRoad in input.js): actually enabled,
 * the helper brings the real pad's presses and this page never touches
 * the Gamepad API (its muted virtual pad would cost CPU behind games);
 * unable to start, this page reads the controller itself, exactly like
 * the launcher page already did. Re-applied on every state change,
 * settings change and menu open, so toggling the option while this page
 * is loaded cannot strand the menu on the wrong road either.
 */
function applyPadRoad() {
  const road = overlayPadRoad(!!state.settings.controllerPassthrough, state.passthrough);
  if (road === 'gamepad') useGamepadApi();
  setGamepadPolling(road !== 'helper');
  return road;
}

function updateClock() {
  const s = state.settings;
  const text = fmtClock(new Date(), s.clock24, s.showDate !== false);
  document.querySelectorAll('[data-clock]').forEach((el) => {
    el.textContent = text;
    el.style.visibility = s.showClock === false ? 'hidden' : '';
  });
}

async function main() {
  await loadState();
  const lang = state.settings.language || 'auto';
  setLanguage(lang);
  // The launcher changed the language: rebuild this window too.
  on('settings', () => (state.settings.language || 'auto') !== lang && location.reload());
  loadDiscord();
  loadFriends();
  applySettings();
  startDebug('overlay');
  // Controller input comes by two roads: the native helper (always, even
  // unfocused) and this page's own gamepad reading while the menu window
  // has the focus — which it does whenever the menu is up, since the
  // keyboard already works there. Either road alone moves the menu, so
  // one going quiet cannot leave it open with a dead controller; input.js
  // drops the same press arriving by both. Polling stops by itself while
  // the window is hidden or asleep behind a game. Which road is live
  // follows the passthrough's real state (applyPadRoad), never the
  // setting alone: on but unable to start, this page reads the pad
  // itself; actually enabled, the helper brings it and the Gamepad API
  // stays untouched, exactly like the launcher page.
  applyPadRoad();

  let clockTimer = 0;
  const startClock = () => {
    updateClock();
    if (!clockTimer) clockTimer = setInterval(updateClock, 5000);
  };
  const stopClock = () => {
    clearInterval(clockTimer);
    clockTimer = 0;
  };

  const quick = new QuickMenu(router, { overlay: true });
  let menuClosedAt = 0;
  quick.onClosed = () => {
    stopClock();
    menuClosedAt = Date.now();
    // YouTube / YouTube Music / Browser open from the menu live in
    // this same window, above where the menu was: telling the host
    // "closed" while one of them is up hid the window and killed the
    // page 340 ms after it opened. Only an empty stack is closed.
    if (!quick.ctl && overlayCount() === 0) api.overlayClosed();
  };
  // Whatever else this window shows (a web page above all) closing
  // last is what tells the host the window is done, after its way
  // out, and only if nothing reopened meanwhile.
  on('overlay', (n) => {
    if (n !== 0 || quick.ctl || capture) return;
    setTimeout(() => {
      if (!quick.ctl && !capture && overlayCount() === 0) api.overlayClosed();
    }, 340);
  });

  // The capture menu (Create button) is the other thing this window shows.
  let capture = null;
  let captureTimer;
  const closeCapture = () => {
    if (capture) capture.close();
    else api.overlayClosed();
  };

  setHandler((action, meta) => {
    unlockAudio();
    // The PS/Guide button is the host's: a short tap closes our menu, a
    // hold belongs to Xbox. The browser road reports it on the press,
    // which would close the menu before a hold could mean Xbox.
    if (action === 'guide' && meta && meta.source === 'gamepad') return;
    if (action === 'guide' && !capture) {
      if (quick.ctl) quick.close();
      else if (topOverlay()) topOverlay().close();
      else api.overlayClosed();
      return;
    }
    const o = topOverlay();
    if (o) o.handle(action, meta);
  });

  // A game in exclusive fullscreen: no window shows over it, and it minimizes
  // once the menu has the focus. Its picture (taken as the menu opened) goes
  // under the menu instead, so it looks paused rather than showing the
  // desktop; black when there's none. The window shows once it's up.
  let backdrop = null;
  let backdropGen = 0;
  const dropBackdrop = () => {
    backdropGen++;
    if (backdrop) backdrop.remove();
    backdrop = null;
  };
  const showBackdrop = async (src) => {
    dropBackdrop();
    const gen = backdropGen;
    const el = typeof src === 'string' ? new Image() : document.createElement('div');
    el.className = 'ov-backdrop';
    if (typeof src === 'string') {
      el.src = src;
      await el.decode().catch(() => {});
      if (gen !== backdropGen) return; // gone meanwhile
    }
    backdrop = el;
    document.body.prepend(el);
    api.overlayBackdrop().catch(() => {});
  };

  // Controller passthrough (the quick menu's controller rows show it, and
  // its real state picks this page's controller road).
  const setPassthrough = (st) => {
    state.passthrough = st || null;
    applyPadRoad();
    emit('passthrough');
  };
  api.on('passthrough:state', setPassthrough);
  api.passthroughStatus().then(setPassthrough).catch(() => {});

  api.on('overlay:open', (info) => {
    // Awake and navigable, whatever order the host's sleep signal landed
    // in: a menu that shows but cannot move is the failure this prevents.
    state.asleep = false;
    document.body.classList.remove('asleep');
    applyPadRoad();
    // The state as the menu opens, not as this page loaded: the option
    // may have been toggled, or failed to start, since. Asked once per
    // open, never watched while a game runs.
    api.passthroughStatus().then(setPassthrough).catch(() => {});
    clearTimeout(captureTimer);
    clearTimeout(quick.closedTimer);
    quick.endPrewarm();
    if (info && info.backdrop) showBackdrop(info.backdrop);
    else dropBackdrop();
    if (info && info.mode === 'capture') {
      if (!capture && !quick.ctl) {
        capture = openCaptureBar({
          capture: info.capture,
          navigate: (nav) => api.overlayNavigate(nav),
          onClosed: () => {
            capture = null;
            // After the closing animation, like the quick menu.
            captureTimer = setTimeout(() => !quick.ctl && !capture && api.overlayClosed(), 280);
          },
        });
      }
      if (api.overlayOpened) api.overlayOpened().catch(() => {});
      return;
    }
    if (!quick.ctl) quick.open();
    startClock();
    // Tell the host the page is awake and the menu navigable; its watchdog
    // wakes/closes a menu whose page never answers instead of leaving it
    // open and frozen over the game.
    if (api.overlayOpened) api.overlayOpened().catch(() => {});
  });
  // The host checks the page is still alive while the menu is up over any
  // app or game; answering proves navigation can reach it. If the menu
  // somehow is not open, opening it here heals that too.
  api.on('overlay:ping', () => {
    state.asleep = false;
    document.body.classList.remove('asleep');
    applyPadRoad();
    // Heal a menu that never opened, never resurrect one the user
    // just closed (its closed notice is still on its way to the
    // host) or one under a web page this window is showing.
    const justClosed = quick.closedTimer || Date.now() - menuClosedAt < 2500;
    if (!quick.ctl && !capture && !justClosed && overlayCount() === 0) {
      quick.open();
      startClock();
    }
    if (api.overlayOpened) api.overlayOpened().catch(() => {});
  });
  api.on('overlay:toast', (n) => toast({ ...n, sound: true }));
  initDualsense();
  watchFocusRings();
  // In-game sleep: close the audio output until the next menu or notification.
  on('sleep', (asleep) => asleep && resetAudio());
  // Going to the launcher with the game's picture: it goes under our closing
  // menu (the game as it is, frozen), so the launcher coming up behind this
  // window never shows through. Once it has drawn Home, this window plays the
  // wave back to it (a hole out of the Home button, the launcher behind) and
  // only then goes: there's no hand-over for an old picture to show in.
  // With WebGL2 that wave is the PS5's own ripple (ui/ripple.js), the game's
  // picture rippling away (CustomImageRipple, Normal); what's left of the
  // menu over it goes as the ripple passes. Else a CSS mask over all of it.
  let cover = null;
  let rip = null;
  let from = null;
  let revealing = null;
  let revealEnd = null;
  let coverGen = 0;
  const remnants = () => [...document.body.children].filter((el) => el !== cover && el.tagName !== 'SCRIPT');
  const uncover = () => {
    coverGen++;
    if (rip) rip.destroy();
    rip = null;
    if (cover) cover.remove();
    cover = null;
    clearTimeout(revealing);
    revealing = null;
    if (revealEnd) {
      document.body.removeEventListener('animationend', revealEnd);
      revealEnd = null;
    }
    document.body.classList.remove('ov-reveal');
    remnants().forEach((el) => {
      el.style.webkitMaskImage = '';
      el.style.maskImage = '';
    });
  };
  api.on('overlay:cover', async (c) => {
    uncover();
    const my = coverGen;
    const src = c && c.frame;
    from = (c && c.from) || null;
    if (!src) return;
    const img = new Image();
    img.src = src;
    await img.decode().catch(() => {});
    if (my !== coverGen) return;
    if (rippleSupported() && !document.body.classList.contains('reduce-motion')) {
      const canvas = document.createElement('canvas');
      canvas.className = 'ov-cover';
      document.body.prepend(canvas);
      try {
        rip = new Ripple(canvas);
      } catch {}
      if (rip && rip.ok) {
        const w = canvas.width;
        const h = canvas.height;
        const frameCanvas = layer(w, h, (ctx) => drawCover(ctx, img, { x: 0, y: 0, w, h }));
        rip.set(0, frameCanvas);
        frameCanvas.width = 0;
        frameCanvas.height = 0;
        rip.set(1, null);
        rip.draw(0);
        cover = canvas;
      } else {
        rip = null;
        canvas.remove();
      }
    }
    if (!cover) {
      img.className = 'ov-cover';
      cover = img;
      document.body.prepend(img);
    }
    // (The same picture: the cover takes over from it.)
    dropBackdrop();
    requestAnimationFrame(() => requestAnimationFrame(() => my === coverGen && api.overlayCovered()));
  });
  api.on('overlay:reveal', () => {
    const left = () => {
      if (!revealing) return;
      clearTimeout(revealing);
      revealing = null;
      if (revealEnd) {
        document.body.removeEventListener('animationend', revealEnd);
        revealEnd = null;
      }
      api.overlayLeft().catch(() => {});
    };
    const b = document.body;
    const p = from || { x: 0.5, y: 0.5 };
    if (rip) {
      revealing = setTimeout(left, 2000);
      const origin = [p.x, p.y];
      const parts = remnants();
      rip
        .play({
          origin,
          degree: DEGREE.normal,
          kind: 'image',
          onFrame: (P) => {
            const mask = rippleMask(origin, P, DEGREE.normal, window.innerWidth, window.innerHeight);
            parts.forEach((el) => {
              el.style.webkitMaskImage = mask;
              el.style.maskImage = mask;
            });
          },
        })
        .then(left);
      return;
    }
    b.style.setProperty('--lx', `${p.x * window.innerWidth}px`);
    b.style.setProperty('--ly', `${p.y * window.innerHeight}px`);
    revealing = setTimeout(left, 1200);
    if (b.classList.contains('reduce-motion')) return left();
    revealEnd = (e) => {
      if (e.target !== b || e.animationName !== 'arriveOut') return;
      left();
    };
    b.addEventListener('animationend', revealEnd);
    b.classList.add('ov-reveal');
  });
  api.on('overlay:open', uncover);
  // The window was hidden without the page closing its menu (it opened the
  // launcher, or the game ended): close what is left, quietly.
  api.on('overlay:hidden', () => {
    stopClock();
    uncover();
    dropBackdrop();
    if (capture) capture.close();
    if (quick.ctl) quick.close({ quiet: true });
    // Nothing from this showing survives into the next: web pages and
    // dialogs left in the stack reappeared under the next menu.
    while (topOverlay()) topOverlay().close();
    // Already hidden by the host. A delayed close would dismiss a newly opened menu.
    clearTimeout(captureTimer);
    clearTimeout(quick.closedTimer);
  });
  api.on('overlay:close', () => {
    if (capture) closeCapture();
    else if (quick.ctl) quick.close();
    else api.overlayClosed();
  });
  api.on('pad:action', (a) => {
    if (!a) return;
    if (typeof a === 'string') externalAction(a);
    else externalAction(a.action, { repeat: !!a.repeat, kind: a.kind, hd: a.hd });
  });

  on('settings', applySettings);
  on('clock', updateClock);
  // The menu once, unseen, while this window is still hidden (see QuickMenu.prewarm).
  quick.prewarm().catch(() => {});
}

main().catch((err) => console.error(err));
