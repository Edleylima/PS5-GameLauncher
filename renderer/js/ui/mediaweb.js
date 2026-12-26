// YouTube and YouTube Music inside the launcher: the official web pages
// in an embedded view with its own saved Google sign-in (webview.rs
// keeps each view on its own sites). The controller drives it with the
// right-stick pointer, like the social pages; going back destroys the
// page, so nothing stays open behind. No Spotify here by the user's
// choice, and phone-app extras (Morphe) do not come with the web page.

import { h } from '../util.js';
import { mountOverlay } from './overlay.js';
import { renderHints } from './glyphs.js';
import { WebPointer } from './webpointer.js';
import { sfx } from '../sound.js';
import { t } from '../i18n.js';

const PAGES = {
  youtube: { partition: 'persist:youtube', start: 'https://www.youtube.com/tv', title: 'YouTube' },
  ytmusic: { partition: 'persist:ytmusic', start: 'https://music.youtube.com/', title: 'YouTube Music' },
};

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
  const hints = h('div', { class: 'gal-hints' });
  renderHints(hints, [
    ['confirm', 'Select'],
    ['back', 'Back'],
  ]);
  const root = h('div', { class: 'overlay sel-overlay media-web-overlay' }, title, box, note, hints);
  const web = document.createElement('webview');
  web.className = 'social-webview media-webview';
  web.setAttribute('partition', page.partition);
  web.setAttribute('allowpopups', '');
  web.setAttribute('useragent', navigator.userAgent.replace(/ (?:Electron|ps5[\w-]*)\/\S+/gi, ''));
  web.setAttribute('src', page.start);
  box.append(web);
  const pointer = new WebPointer(box, { getWeb: () => web, onWake: () => pointer.show(), speed: 0.45 });
  pointer.show();
  sfx.open();
  openCtl = mountOverlay(
    root,
    (action) => {
      if (action === 'back') {
        sfx.back();
        pointer.destroy();
        openCtl.close();
        return true;
      }
      if (action === 'confirm') pointer.click && pointer.click();
      return true;
    },
    { closeDelay: 200, onClose: () => pointer.destroy() }
  );
  return openCtl;
}
