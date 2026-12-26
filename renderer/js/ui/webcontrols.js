// Shared controller commands for the full-screen web pages (YouTube,
// YouTube Music, Browser): the same buttons everywhere, drawn in the
// hint bar at the foot of each screen. The right stick moves the
// pointer (ui/webpointer.js) and cross clicks where it is; everything
// else a couch user needs is a button, never a mouse or a keyboard:
//
//   left stick / D-pad  navigate (media) or scroll (browser)
//   square              play/pause (media) or reload (browser)
//   triangle            on-screen keyboard: the focused field, else
//                       search (media) or address/search (browser)
//   L1 / R1             scroll a page (media) or previous/next page
//                       (browser)
//   L2 / R2             back/forward 10 s (media) or zoom (browser)
//   Options             Enter in the page (opens the focused item)
//   circle              back in the page, or close the screen at its start

export const MEDIA_HINTS = [
  ['rstick', 'Move pointer'],
  ['confirm', 'Click'],
  ['scroll', 'Navigate'],
  ['x', 'Play / Pause'],
  ['y', 'Search'],
  [['l1', 'r1'], 'Scroll'],
  [['l2', 'r2'], '−10s / +10s'],
  ['options', 'Open (Enter)'],
  ['back', 'Back'],
];

export const BROWSER_HINTS = [
  ['rstick', 'Move pointer'],
  ['confirm', 'Click'],
  ['scroll', 'Scroll'],
  ['x', 'Reload'],
  ['y', 'Address'],
  [['l1', 'r1'], 'Previous / next page'],
  [['l2', 'r2'], 'Zoom'],
  ['options', 'Enter'],
  ['back', 'Back'],
];

const exec = (web, code) => {
  try {
    return Promise.resolve(web.executeJavaScript(code)).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
};

/**
 * The page's own back/forward, tracked from its navigation events
 * (full loads and in-page ones alike, so YouTube's own screens count).
 * Circle goes back inside the page and only closes the screen when
 * there is nowhere left to go back to.
 */
export function trackHistory(web, start, onUrl = () => {}) {
  const stack = [start];
  let index = 0;
  const note = (url) => {
    if (!url || url === stack[index]) return;
    if (url === stack[index - 1]) index--;
    else if (url === stack[index + 1]) index++;
    else {
      stack.length = index + 1;
      stack.push(url);
      index++;
    }
    onUrl(stack[index]);
  };
  for (const type of ['did-start-navigation', 'did-navigate', 'did-navigate-in-page', 'url']) {
    web.addEventListener(type, (e) => {
      if (e.isMainFrame === false) return;
      note(e.url || '');
    });
  }
  return {
    get canBack() {
      return index > 0;
    },
    get canForward() {
      return index < stack.length - 1;
    },
    current: () => stack[index],
    back() {
      if (index <= 0) return false;
      index--;
      exec(web, 'history.back()');
      onUrl(stack[index]);
      return true;
    },
    forward() {
      if (index >= stack.length - 1) return false;
      index++;
      exec(web, 'history.forward()');
      onUrl(stack[index]);
      return true;
    },
  };
}

let releaseTimer = 0;
/** A real key in the page (arrows navigate YouTube's TV screen, Enter opens). */
export function pageKey(web, pointer, keyCode) {
  try {
    web.focus();
    web.sendInputEvent({ type: 'keyDown', keyCode });
    web.sendInputEvent({ type: 'keyUp', keyCode });
  } catch {}
  // The launcher takes the focus (and the pad) back right after.
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => pointer && pointer.release(), 140);
}

/** Square on a media page: play/pause the video or song, wherever focus is. */
export async function mediaToggle(web, pointer) {
  const done = await exec(
    web,
    `(() => { const v = document.querySelector('video'); if (!v) return false;
       if (v.paused || v.ended) v.play().catch(() => {}); else v.pause(); return true; })()`
  );
  if (!done) pageKey(web, pointer, 'Space');
}

/** L2/R2 on a media page: ten seconds back or forward in the video/song. */
export async function mediaSeek(web, seconds) {
  const done = await exec(
    web,
    `(() => { const v = document.querySelector('video'); if (!v || !isFinite(v.duration)) return false;
       v.currentTime = Math.max(0, Math.min(v.duration, v.currentTime + ${seconds})); return true; })()`
  );
  return !!done;
}

export function pageReload(web) {
  exec(web, 'location.reload()');
}
