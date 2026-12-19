// Friends and messages: one full-screen place for Steam and Discord text
// chat, in both interface modes. Behind the screen is each service's own
// web version (Discord Web, Steam Chat on the web) in an embedded page —
// no Steam or Discord app stays open behind the launcher, and nothing
// polls in the background. The page exists only while this screen is
// open: switching tabs destroys it, and leaving the screen destroys it
// too, so nothing is left running. Signing in happens once inside the
// page; the session is kept in that page's own profile on this PC
// (src-tauri/src/webview.rs, main/main.js guardWebviews), so the next
// visit opens already signed in. Settings › Users and Accounts › Social
// picks the tab it opens on and can sign either service out (the saved
// session is erased).
//
// The controller drives the page with the right-stick pointer
// (ui/webpointer.js): cross clicks, a text field gets the on-screen
// keyboard, and square sends Enter (the send key in both chats).

import { h } from '../util.js';
import { icon } from '../icons.js';
import { api, state } from '../state.js';
import { sfx } from '../sound.js';
import { mountOverlay } from './overlay.js';
import { renderHints } from './glyphs.js';
import { WebPointer } from './webpointer.js';
import { t } from '../i18n.js';

const PAGES = {
  steam: { partition: 'persist:steamchat', start: 'https://steamcommunity.com/chat/' },
  discord: { partition: 'persist:discordchat', start: 'https://discord.com/app' },
};

let openCtl = null;

function makePage(which) {
  const page = PAGES[which];
  const w = document.createElement('webview');
  w.className = 'social-webview';
  w.setAttribute('partition', page.partition);
  // Sign-in pop-ups open in this same view.
  w.setAttribute('allowpopups', '');
  w.setAttribute('useragent', navigator.userAgent.replace(/ (?:Electron|ps5[\w-]*)\/\S+/gi, ''));
  w.setAttribute('src', page.start);
  return w;
}

/**
 * Sign a service out of its web page: the saved session (cookies and site
 * data in that page's profile) is erased, so the next visit asks to sign
 * in again. The page is created hidden just for this and destroyed right
 * after; nothing stays open. Resolves true when it was erased.
 */
export async function clearSocialSession(which) {
  const page = PAGES[which];
  if (!page) return false;
  const box = h('div', { class: 'social-clear-box' });
  const w = makePage(which);
  box.append(w);
  document.body.append(box);
  try {
    await new Promise((resolve) => {
      const done = () => resolve();
      w.addEventListener('dom-ready', done, { once: true });
      w.addEventListener('did-fail-load', done, { once: true });
      setTimeout(done, 8000);
    });
    if (typeof w.clearBrowsingData === 'function') await w.clearBrowsingData();
    else if (api.clearWebSession) await api.clearWebSession(page.partition);
    else return false;
    return true;
  } catch {
    return false;
  } finally {
    w.remove();
    box.remove();
  }
}

/**
 * Open the screen. tab: 'steam' | 'discord' (default: the Social setting).
 * openSettings is kept for the callers; the page signs in by itself, so
 * the screen no longer needs to send anyone to Settings.
 */
export function openSocial({ tab = null, openSettings = null } = {}) {
  void openSettings;
  if (openCtl && !openCtl.closed) return openCtl;

  let current =
    tab === 'steam' || tab === 'discord'
      ? tab
      : state.settings && state.settings.socialStartTab === 'steam'
        ? 'steam'
        : 'discord';
  let web = null;
  let veilTimer = 0;

  const tabBtn = (id, ic, label) =>
    h(
      'button',
      { class: 'social-tab fx', dataset: { tab: id }, onclick: () => setTab(id) },
      h('span', { class: 'social-tab-ic', html: icon(ic) }),
      h('span', { text: label })
    );
  const tabs = { steam: tabBtn('steam', 'steam', 'Steam'), discord: tabBtn('discord', 'discord', 'Discord') };
  const veilText = h('div', { class: 'social-veil-text', text: t('Loading…') });
  const veil = h(
    'div',
    { class: 'social-veil' },
    h('div', { class: 'spinner' }),
    veilText,
    h('div', {
      class: 'social-veil-sub',
      text: t('Sign in once and the session stays saved on this PC. Leaving this screen closes the page for good — nothing stays open behind.'),
    })
  );
  const box = h('div', { class: 'social-web loading' }, veil);
  const hints = h('div', { class: 'social-hints' });
  renderHints(hints, [
    [['l1', 'r1'], 'Switch Tabs'],
    ['rstick', 'Move'],
    ['confirm', 'Click'],
    ['x', 'Send'],
    ['y', 'Refresh'],
    ['back', 'Close'],
  ]);
  const root = h(
    'div',
    { class: 'overlay social-overlay' },
    h(
      'div',
      { class: 'social' },
      h(
        'div',
        { class: 'social-head' },
        h('span', { class: 'social-head-ic', html: icon('friends') }),
        h('div', { class: 'social-title', text: t('Friends and Messages') }),
        h('div', { class: 'social-tabs' }, tabs.steam, tabs.discord)
      ),
      box,
      hints
    )
  );

  const pointer = new WebPointer(box, { getWeb: () => web, onWake: () => pointer.show() });

  function mount(which) {
    // The old page is destroyed, not hidden: one page at a time, and
    // none at all once the screen closes.
    if (web) web.remove();
    const w = makePage(which);
    web = w;
    box.prepend(w);
    box.classList.add('loading');
    veilText.textContent = t('Loading…');
    clearTimeout(veilTimer);
    veilTimer = setTimeout(() => box.classList.remove('loading'), 15000);
    w.addEventListener('dom-ready', () => {
      if (web !== w) return;
      try {
        // Readable on the TV: about 1150 CSS pixels across the box.
        w.setZoomFactor(Math.max(0.75, Math.min(1.3, (box.clientWidth || 1150) / 1150)));
      } catch {}
      clearTimeout(veilTimer);
      veilTimer = setTimeout(() => web === w && box.classList.remove('loading'), 500);
    });
    w.addEventListener('did-fail-load', (e) => {
      if (web !== w || !e.isMainFrame) return;
      clearTimeout(veilTimer);
      veilText.textContent = t('Couldn’t load the page. Check the connection and press triangle to try again.');
    });
  }

  function setTab(id) {
    if (id === current) return;
    current = id;
    sfx.tab();
    tabs.steam.classList.toggle('on', current === 'steam');
    tabs.discord.classList.toggle('on', current === 'discord');
    mount(current);
  }

  function refresh() {
    if (!web) return;
    sfx.select();
    box.classList.add('loading');
    veilText.textContent = t('Loading…');
    clearTimeout(veilTimer);
    veilTimer = setTimeout(() => box.classList.remove('loading'), 15000);
    try {
      web.loadURL(PAGES[current].start).catch(() => {});
    } catch {}
  }

  // Square: Enter in the page — how both chats send the message written
  // with the on-screen keyboard.
  function sendEnter() {
    if (!web) return;
    sfx.select();
    try {
      web.focus();
      web.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      web.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    } catch {}
    setTimeout(() => pointer.release(), 120);
  }

  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    clearTimeout(veilTimer);
    pointer.destroy();
    if (web) web.remove();
    web = null;
    if (openCtl === ctl) openCtl = null;
  };
  const finish = () => {
    cleanup();
    ctl.close();
  };

  const ctl = mountOverlay(
    root,
    (action) => {
      switch (action) {
        case 'back':
          sfx.back();
          finish();
          break;
        case 'l1':
        case 'left':
          setTab('steam');
          break;
        case 'r1':
        case 'right':
          setTab('discord');
          break;
        case 'confirm':
          pointer.click();
          break;
        case 'x':
          sendEnter();
          break;
        case 'y':
          refresh();
          break;
        case 'up':
        case 'down':
          pointer.scroll(action === 'up' ? -1 : 1);
          break;
        default:
          sfx.bump();
      }
      return true;
    },
    { onClose: cleanup, dimApp: true }
  );
  openCtl = ctl;
  sfx.open();
  tabs.steam.classList.toggle('on', current === 'steam');
  tabs.discord.classList.toggle('on', current === 'discord');
  mount(current);
  requestAnimationFrame(() => requestAnimationFrame(() => !finished && pointer.show()));
  return ctl;
}
