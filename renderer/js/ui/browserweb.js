// A simple console-style browser inside the launcher: sign-in and
// settings pages (Discord, Steam, Google) and quick searches without
// leaving the couch. Right-stick pointer, on-screen keyboard for the
// address and for text fields, back/reload/zoom. It exists only while
// open; going back destroys the page and nothing runs behind. It is
// not for heavy browsing on a weak processor.

import { h } from '../util.js';
import { mountOverlay, FocusList } from './overlay.js';
import { renderHints } from './glyphs.js';
import { WebPointer } from './webpointer.js';
import { textDialog } from './dialogs.js';
import { sfx } from '../sound.js';
import { t } from '../i18n.js';

let openCtl = null;

export function openBrowser(startUrl = 'https://www.google.com/') {
  if (openCtl && !openCtl.closed) return openCtl;
  const title = h('div', { class: 'sel-title', text: t('Browser') });
  const bar = h('div', { class: 'browser-bar' });
  const box = h('div', { class: 'media-web-box browser-box' });
  const hints = h('div', { class: 'gal-hints' });
  renderHints(hints, [
    ['confirm', 'Select'],
    ['back', 'Back'],
  ]);
  const root = h('div', { class: 'overlay sel-overlay media-web-overlay' }, title, bar, box, hints);
  const web = document.createElement('webview');
  web.className = 'social-webview media-webview';
  web.setAttribute('partition', 'persist:browser');
  web.setAttribute('allowpopups', '');
  web.setAttribute('useragent', navigator.userAgent.replace(/ (?:Electron|ps5[\w-]*)\/\S+/gi, ''));
  web.setAttribute('src', startUrl);
  box.append(web);
  let zoom = 1;
  const go = async () => {
    const v = await textDialog({ title: t('Address or search'), placeholder: 'google.com' });
    if (!v) return;
    const url = /^https?:\/\//i.test(v) ? v : /\./.test(v) && !/\s/.test(v) ? `https://${v}` : `https://www.google.com/search?q=${encodeURIComponent(v)}`;
    try { web.loadURL ? web.loadURL(url) : web.setAttribute('src', url); } catch { web.setAttribute('src', url); }
  };
  const btn = (label, run) => h('button', { class: 'browser-btn fx', text: t(label), onclick: run });
  const btns = [
    btn('Address', go),
    btn('Back', () => { try { web.goBack && web.goBack(); } catch {} }),
    btn('Reload', () => { try { web.reload && web.reload(); } catch {} }),
    btn('Zoom +', () => { zoom = Math.min(2, zoom + 0.1); try { web.setZoomFactor && web.setZoomFactor(zoom); } catch {} }),
    btn('Zoom −', () => { zoom = Math.max(0.5, zoom - 0.1); try { web.setZoomFactor && web.setZoomFactor(zoom); } catch {} }),
  ];
  bar.append(...btns);
  const nav = new FocusList(btns);
  nav.set(0, { silent: true });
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
      if (action === 'left' || action === 'right') nav.move(action === 'left' ? -1 : 1);
      else if (action === 'confirm') {
        // Pointer over the page clicks there; the bar buttons run when
        // they hold the focus and the pointer is parked at the top.
        if (pointer.y != null && pointer.y < 40) btns[nav.index].click();
        else pointer.click();
      }
      return true;
    },
    { closeDelay: 200, onClose: () => pointer.destroy() }
  );
  return openCtl;
}
