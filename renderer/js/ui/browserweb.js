// A simple console-style browser inside the launcher: sign-in and
// settings pages (Discord, Steam, Google) and quick searches without
// leaving the couch. The whole screen is the pad's: the right stick
// moves a pointer that is always on show and cross clicks where it
// is (the bar at the top only shows where you are — every command on
// it is a named button, drawn in the bar at the foot; see
// ui/webcontrols.js). It exists only while open; going back past the
// first page destroys the page and nothing runs behind. It is not for
// heavy browsing on a weak processor.

import { h } from '../util.js';
import { mountOverlay } from './overlay.js';
import { renderHints } from './glyphs.js';
import { WebPointer } from './webpointer.js';
import { BROWSER_HINTS, trackHistory, pageKey, pageReload, holdBack } from './webcontrols.js';
import { repeatWhile } from '../input.js';
import { textDialog } from './dialogs.js';
import { sfx } from '../sound.js';
import { t } from '../i18n.js';

let openCtl = null;

export function openBrowser(startUrl = 'https://www.google.com/') {
  if (openCtl && !openCtl.closed) return openCtl;
  const title = h('div', { class: 'sel-title', text: t('Browser') });
  const urlEl = h('div', { class: 'browser-url', text: startUrl });
  const bar = h('div', { class: 'browser-bar' }, urlEl);
  const box = h('div', { class: 'media-web-box browser-box' });
  const hints = h('div', { class: 'gal-hints media-hints' });
  renderHints(hints, BROWSER_HINTS);
  const root = h('div', { class: 'overlay sel-overlay media-web-overlay' }, title, bar, box, hints);
  const web = document.createElement('webview');
  web.className = 'social-webview media-webview';
  web.setAttribute('partition', 'persist:browser');
  web.setAttribute('allowpopups', '');
  web.setAttribute('useragent', navigator.userAgent.replace(/ (?:Electron|ps5[\w-]*)\/\S+/gi, ''));
  web.setAttribute('src', startUrl);
  box.append(web);
  const history = trackHistory(web, startUrl, (url) => (urlEl.textContent = url));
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

  let zoom = 1;
  const setZoom = (next) => {
    zoom = Math.max(0.5, Math.min(2, Math.round(next * 10) / 10));
    try {
      web.setZoomFactor(zoom);
    } catch {}
    sfx.select();
  };

  // Triangle: the keyboard. A field the page has focused gets the
  // text; otherwise it is the address/search, as a browser's own bar.
  const keyboard = async () => {
    if (pointer.typing) return;
    if (await pointer.typeIfField()) return;
    const v = await textDialog({ title: t('Address or search'), placeholder: 'google.com' });
    pointer.show();
    if (!v || finished) return;
    const url = /^https?:\/\//i.test(v) ? v : /\./.test(v) && !/\s/.test(v) ? `https://${v}` : `https://www.google.com/search?q=${encodeURIComponent(v)}`;
    try {
      web.loadURL(url);
    } catch {
      web.setAttribute('src', url);
    }
  };

  const ctl = mountOverlay(
    root,
    (action, meta) => {
      if (action === 'up' || action === 'down') pointer.scroll(action === 'up' ? -1 : 1);
      else if (action === 'left' || action === 'right') pointer.scrollX(action === 'left' ? -1 : 1);
      else if (action === 'confirm') pointer.click();
      else if (action === 'back') backHold.press(meta);
      else if (action === 'x' || action === 'select') {
        sfx.select();
        pageReload(web);
      } else if (action === 'y') keyboard();
      else if (action === 'l1') {
        if (history.back()) sfx.back();
        else sfx.bump();
      } else if (action === 'r1') {
        if (history.forward()) sfx.select();
        else sfx.bump();
      } else if (action === 'l2') setZoom(zoom - 0.1);
      else if (action === 'r2') setZoom(zoom + 0.1);
      else if (action === 'options') pageKey(web, pointer, 'Enter');
      else sfx.bump();
      return true;
    },
    { closeDelay: 200, onClose: cleanup, webPage: true }
  );
  openCtl = ctl;
  return openCtl;
}
