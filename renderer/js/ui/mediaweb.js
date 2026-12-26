// YouTube and YouTube Music inside the launcher: the official web pages
// in an embedded view with its own saved Google sign-in (webview.rs
// keeps each view on its own sites). The whole screen is the pad's:
// the right stick moves a pointer that is always on show, cross clicks
// where it is, the left stick/D-pad navigates the page itself (the
// page itself), and every other button does
// one named thing (ui/webcontrols.js, drawn in the bar at the foot).
// YouTube opens on youtube.com itself: the /tv address showed a
// 'we will redirect you' screen first (Edley's TV photo, 2026-12-25).
// Going back past the first page destroys the page, so nothing stays
// open behind. No Spotify here by the user's choice, and phone-app
// extras (Morphe) do not come with the web page.

import { h } from '../util.js';
import { mountOverlay } from './overlay.js';
import { renderHints } from './glyphs.js';
import { WebPointer } from './webpointer.js';
import { MEDIA_HINTS, trackHistory, pageKey, mediaToggle, mediaSeek, pageReload, holdBack } from './webcontrols.js';
import { repeatWhile } from '../input.js';
import { textDialog } from './dialogs.js';
import { sfx } from '../sound.js';
import { t } from '../i18n.js';

const PAGES = {
  youtube: {
    partition: 'persist:youtube',
    start: 'https://www.youtube.com/',
    title: 'YouTube',
    search: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
  },
  ytmusic: {
    partition: 'persist:ytmusic',
    start: 'https://music.youtube.com/',
    title: 'YouTube Music',
    search: (q) => `https://music.youtube.com/search?q=${encodeURIComponent(q)}`,
  },
};

const ARROWS = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };

let openCtl = null;

export function openMediaWeb(which) {
  const page = PAGES[which];
  if (!page || (openCtl && !openCtl.closed)) return openCtl;
  const title = h('div', { class: 'sel-title', text: page.title });
  const box = h('div', { class: 'media-web-box' });
  const note = h('div', {
    class: 'media-web-note',
    text: t(
      which === 'ytmusic'
        ? 'Sign in with your Google account once; the session stays on this PC. Extras from phone apps do not come with the web page.'
        : 'Sign in with your Google account once; the session stays on this PC. Quality follows the TV and this PC — pick 1080p if 4K stutters.'
    ),
  });
  const hints = h('div', { class: 'gal-hints media-hints' });
  renderHints(hints, MEDIA_HINTS);
  const root = h('div', { class: 'overlay sel-overlay media-web-overlay' }, title, box, note, hints);
  const web = document.createElement('webview');
  web.className = 'social-webview media-webview';
  web.setAttribute('partition', page.partition);
  web.setAttribute('allowpopups', '');
  web.setAttribute('useragent', navigator.userAgent.replace(/ (?:Electron|ps5[\w-]*)\/\S+/gi, ''));
  web.setAttribute('src', page.start);
  box.append(web);
  const history = trackHistory(web, page.start);
  const pointer = new WebPointer(box, { getWeb: () => web, onWake: () => pointer.show(), speed: 0.55 });
  pointer.show();
  sfx.open();

  let finished = false;
  // Holding circle/B closes outright; a tap backs one page.
  const backHold = holdBack({
    back: () => {
      sfx.back();
      if (!history.back()) close();
    },
    close: () => {
      sfx.back();
      close();
    },
    alive: () => !finished,
  });
  repeatWhile('back', () => (finished ? 'gone' : true));
  const cleanup = () => {
    if (finished) return;
    finished = true;
    backHold.dispose();
    pointer.destroy();
    web.remove(); // the page is destroyed, not hidden behind
    if (openCtl === ctl) openCtl = null;
  };
  const close = () => {
    cleanup();
    ctl.close();
  };

  // Triangle: the keyboard. A field the page has focused (sign-in,
  // its own search box) gets the text; otherwise it is a search here.
  const keyboard = async () => {
    if (pointer.typing) return;
    if (await pointer.typeIfField()) return;
    const v = await textDialog({ title: t('Search'), placeholder: page.title });
    pointer.show();
    if (!v || finished) return;
    try {
      web.loadURL(page.search(v));
    } catch {
      web.setAttribute('src', page.search(v));
    }
  };

  const ctl = mountOverlay(
    root,
    (action, meta) => {
      if (ARROWS[action]) pageKey(web, pointer, ARROWS[action]);
      else if (action === 'confirm') pointer.click();
      else if (action === 'back') backHold.press(meta);
      else if (action === 'x') {
        sfx.select();
        mediaToggle(web, pointer);
      } else if (action === 'y') keyboard();
      else if (action === 'l1' || action === 'r1') pointer.scroll(action === 'l1' ? -3 : 3);
      else if (action === 'l2' || action === 'r2') {
        sfx.select();
        mediaSeek(web, action === 'l2' ? -10 : 10).then((done) => {
          if (!done) pointer.scroll(action === 'l2' ? -1 : 1);
        });
      } else if (action === 'options') pageKey(web, pointer, 'Enter');
      else if (action === 'select') pageReload(web);
      else sfx.bump();
      return true;
    },
    { closeDelay: 200, onClose: cleanup, webPage: true }
  );
  openCtl = ctl;
  return openCtl;
}
