// Xbox Series X|S interface mode (V44): a second skin over the same
// launcher. The motor — library, stores, quick menu/guide, avatar,
// settings, updater — is shared; only the presentation and a few
// navigation mappings change. PS5 mode is untouched: every rule in
// css/xbox.css is scoped under html[data-interface="xbox"].

import { state, on, playtimeOf } from '../state.js';
import { h } from '../util.js';
import { icon } from '../icons.js';
import { avatarHtml } from './avatar.js';
import { t } from '../i18n.js';

/** The chosen interface: 'ps5' (default) or 'xbox'. */
export function interfaceMode() {
  return state.settings && state.settings.interfaceMode === 'xbox' ? 'xbox' : 'ps5';
}

export function isXboxMode() {
  return interfaceMode() === 'xbox';
}

/** Xbox background effect equivalent (Waves / Ribbons / Ripple / Off). */
export function xboxEffect() {
  const v = state.settings && state.settings.xboxEffect;
  return ['waves', 'ribbons', 'ripple', 'off'].includes(v) ? v : 'waves';
}

/**
 * Put the chosen interface on (at start, and when the setting changes).
 * Also mirrors the per-mode choices so each mode keeps its own things:
 * the PS5 design/effect settings are left exactly as saved, and the
 * Xbox accent/effect only apply while Xbox mode is on.
 */
export function applyInterfaceMode() {
  const root = document.documentElement;
  const mode = interfaceMode();
  if (mode === 'xbox') {
    root.dataset.interface = 'xbox';
    root.dataset.xboxEffect = xboxEffect();
    const accent = state.settings && state.settings.xboxAccent;
    if (typeof accent === 'string' && /^#[0-9a-f]{6}$/i.test(accent)) {
      root.style.setProperty('--xbox-accent', accent);
    } else root.style.removeProperty('--xbox-accent');
  } else {
    delete root.dataset.interface;
    delete root.dataset.xboxEffect;
    root.style.removeProperty('--xbox-accent');
  }
  syncXboxChrome();
}

/* ------------------------------------------------------------------ */
/* Home chrome: profile + avatar slot, top-centre icons, shortcuts     */
/* ------------------------------------------------------------------ */

let chrome = null;
let chromeActions = null;

/**
 * Build the Xbox Home chrome once (profile at the top left, the avatar
 * host is repositioned beside it by CSS, shortcut cards under the tile
 * row). Hidden entirely outside Xbox mode / off Home. The shortcut
 * cards are also reachable with the pad: HomeView owns the focus zone
 * and calls activateXboxShortcut(i).
 */
export function initXboxChrome(actions) {
  chromeActions = actions;
  if (chrome) return chrome;
  const shortcut = (id, ic, label, sub, cls = '') =>
    h(
      'button',
      { class: `xbox-shortcut fx ${cls}`, dataset: { shortcut: id }, onclick: () => activateXboxShortcut(id) },
      h('span', { class: 'xs-sub', text: sub }),
      h('span', { class: 'xs-icon', html: icon(ic) }),
      h('span', { class: 'xs-label', text: label })
    );
  chrome = h(
    'div',
    { class: 'xbox-chrome', 'aria-hidden': 'true' },
    h(
      'div',
      { class: 'xbox-profile' },
      h('span', { class: 'xbox-profile-pic' }),
      h(
        'span',
        { class: 'xbox-profile-text' },
        h('span', { class: 'xbox-profile-name' }),
        h('span', { class: 'xbox-profile-stats' })
      )
    ),
    h(
      'div',
      { class: 'xbox-shortcuts' },
      shortcut('library', 'grid', t('My Games and Apps'), ''),
      shortcut('store', 'bag', t('Store'), t('News and offers'), 'wide'),
      shortcut('news', 'sparkle', t('News'), t('Games and offers'), 'wide green'),
      shortcut('social', 'friends', t('Friends and Messages'), t('Steam and Discord'), 'wide'),
      shortcut('personalize', 'image', t('Personalize Home'), t('Background, tiles and shortcuts'), 'wide')
    ),
    h('div', { class: 'xbox-clock' }),
    h('div', { class: 'xbox-search-hint' }, h('span', { class: 'xbox-y', text: 'Y' }), h('span', { text: t('Search') }))
  );
  const app = document.getElementById('app');
  if (app) app.append(chrome);
  on('settings', () => syncXboxChrome());
  setInterval(syncXboxClock, 20000);
  on('games', () => syncXboxChrome());
  syncXboxChrome();
  return chrome;
}

export const XBOX_SHORTCUTS = ['library', 'store', 'news', 'social', 'personalize'];

export function activateXboxShortcut(id) {
  if (chromeActions && chromeActions[id]) chromeActions[id]();
}

/** Mark the pad-focused shortcut card (HomeView's xbox zone). */
export function focusXboxShortcut(index) {
  if (!chrome) return;
  chrome.querySelectorAll('.xbox-shortcut').forEach((el, i) => el.classList.toggle('focused', i === index));
}

function syncXboxClock() {
  if (!chrome) return;
  const el = chrome.querySelector('.xbox-clock');
  if (!el) return;
  const now = new Date();
  const lang = (state.settings && state.settings.language) || 'pt';
  try {
    el.textContent = now.toLocaleDateString(lang === 'auto' ? undefined : lang, { weekday: 'short', day: 'numeric', month: 'short' }) +
      ' · ' + now.toLocaleTimeString(lang === 'auto' ? undefined : lang, { hour: 'numeric', minute: '2-digit', hour12: false });
  } catch {
    el.textContent = now.toLocaleTimeString();
  }
}

function syncXboxChrome() {
  syncXboxClock();
  if (!chrome) return;
  const name = (state.settings && state.settings.profileName) || 'Player';
  const pic = chrome.querySelector('.xbox-profile-pic');
  if (pic) pic.innerHTML = avatarHtml('xbox-avatar-pic');
  const nameEl = chrome.querySelector('.xbox-profile-name');
  if (nameEl) nameEl.textContent = name;
  // Local statistics only — no fake Gamerscore/account. Hours played and
  // library size are real numbers from this PC.
  const statsEl = chrome.querySelector('.xbox-profile-stats');
  if (statsEl) {
    const games = (state.games || []).filter((g) => (g.category || 'game') === 'game');
    const hours = Math.round(games.reduce((sum, g) => sum + playtimeOf(g), 0) / 60);
    statsEl.textContent = `${games.length} ${t('games')} · ${hours}h`;
  }
}
