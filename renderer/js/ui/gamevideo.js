// A game's official trailer, Steam-style but only on demand: nothing is
// fetched or decoded until Watch Video is pressed, and closing returns to
// the game's page exactly as it was. Theme music pauses while it plays.

import { h, escapeHtml } from '../util.js';
import { icon } from '../icons.js';
import { api, state, isAppEntry } from '../state.js';
import { mountOverlay, FocusList } from './overlay.js';
import { themePause } from '../thememusic.js';
import { t, language } from '../i18n.js';
import { sfx } from '../sound.js';

const STEAM_LANG = { de: 'german', fr: 'french', es: 'spanish', pt: 'brazilian', ru: 'russian', vi: 'vietnamese', zh: 'schinese' };
const lang = () => STEAM_LANG[language()] || 'english';
const https = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : null);

export function trailersEnabled() {
  return state.settings.gameTrailers !== false;
}

/** Movies worth showing, highlight first (backend already sorts; stay safe). */
export function playableMovies(movies) {
  return (Array.isArray(movies) ? movies : [])
    .map((m) => ({ name: m.name || 'Trailer', thumbnail: https(m.thumbnail), mp4: https(m.mp4), webm: https(m.webm), highlight: m.highlight === true }))
    .filter((m) => m.mp4 || m.webm)
    .sort((a, b) => Number(b.highlight) - Number(a.highlight));
}

const fmt = (sec) => {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};

export async function openGameVideo(game) {
  if (!game || isAppEntry(game) || !trailersEnabled()) return;
  themePause(true);
  let closed = false;
  let ctl = null;
  let video = null;
  const finish = () => {
    if (closed) return;
    closed = true;
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      video = null;
    }
    themePause(false);
    if (ctl) ctl.close();
  };
  const body = h('div', { class: 'gv-body' }, h('div', { class: 'gv-loading' }, h('div', { class: 'spinner' }), h('span', { text: t('Loading video…') })));
  const root = h(
    'div',
    { class: 'overlay game-video-overlay' },
    h('div', { class: 'gv-head' }, h('div', { class: 'gv-game', text: game.name }), h('div', { class: 'gv-title', text: t('Watch Video') })),
    body
  );
  let nav = new FocusList([]);
  let actions = [];
  ctl = mountOverlay(
    root,
    (action) => {
      if (action === 'back') {
        sfx.back();
        finish();
      } else if (action === 'left' || action === 'up') nav.move(-1);
      else if (action === 'right' || action === 'down') nav.move(1);
      else if (action === 'confirm') {
        const a = actions[nav.index];
        if (a) a.run();
      } else if (action === 'l1' || action === 'r1') {
        const a = actions.find((x) => x.id === (action === 'l1' ? 'prev' : 'next'));
        if (a) a.run();
      }
      return true;
    },
    { dimApp: true, onClose: finish }
  );

  const showMessage = (message) => {
    body.innerHTML = '';
    body.append(h('div', { class: 'gv-empty', html: `${icon('camera')}<p>${escapeHtml(message)}</p>` }));
    const closeBtn = h('button', { class: 'gv-btn focused', html: `<span>${escapeHtml(t('Close'))}</span>`, onclick: finish });
    body.append(h('div', { class: 'gv-controls' }, closeBtn));
    actions = [{ id: 'close', run: finish }];
    nav = new FocusList([closeBtn]);
  };

  if (!game.steamAppId) {
    showMessage(
      game.source === 'epic'
        ? t('No video here for Epic games yet. Trailers come from Steam, and this copy has no Steam page linked.')
        : t('No video for this game here. Trailers come from Steam, and this game has no Steam page linked.')
    );
    return;
  }
  let movies = [];
  try {
    const data = await api.storeApp(String(game.steamAppId), lang());
    movies = playableMovies(data && data.movies);
  } catch {
    if (!closed) showMessage(t('The video could not be loaded. Check the connection and try again.'));
    return;
  }
  if (closed) return;
  if (!movies.length) {
    showMessage(t('Steam has no trailer for this game.'));
    return;
  }

  let index = 0;
  const title = root.querySelector('.gv-title');
  const stage = h('div', { class: 'gv-stage' });
  const progress = h('div', { class: 'gv-progress' }, h('i'));
  const time = h('div', { class: 'gv-time', text: '0:00 / 0:00' });
  const controls = h('div', { class: 'gv-controls' });
  body.innerHTML = '';
  body.append(stage, progress, time, controls);

  const paint = () => {
    const m = movies[index];
    title.textContent = movies.length > 1 ? `${m.name} · ${index + 1} / ${movies.length}` : m.name;
    if (video) {
      video.pause();
      video.remove();
    }
    video = h('video', { class: 'gv-video', poster: m.thumbnail || '', preload: 'auto', playsinline: true });
    if (m.mp4) video.append(h('source', { src: m.mp4, type: 'video/mp4' }));
    if (m.webm) video.append(h('source', { src: m.webm, type: 'video/webm' }));
    video.addEventListener('timeupdate', () => {
      const d = video.duration || 0;
      progress.firstChild.style.width = d ? `${Math.min(100, (video.currentTime / d) * 100)}%` : '0%';
      time.textContent = `${fmt(video.currentTime)} / ${fmt(d)}`;
    });
    video.addEventListener('loadedmetadata', () => {
      time.textContent = `${fmt(video.currentTime)} / ${fmt(video.duration)}`;
    });
    video.addEventListener('play', renderControls);
    video.addEventListener('pause', renderControls);
    video.addEventListener('ended', renderControls);
    video.addEventListener('error', () => {
      if (!closed) showMessage(t('The video could not be played.'));
    }, { once: true });
    stage.append(video);
    renderControls();
    // The press that opened this is the user's go-ahead; if the browser
    // still refuses autoplay after the fetch, the Play button is focused.
    video.play().catch(() => renderControls());
  };

  function renderControls() {
    if (closed || !video) return;
    const playing = !video.paused && !video.ended;
    actions = [
      {
        id: 'play',
        label: playing ? 'Pause' : 'Play video',
        icon: playing ? 'pause' : 'play',
        run: () => (video.paused || video.ended ? video.play().catch(() => {}) : video.pause()),
      },
      { id: 'back10', label: '-10s', run: () => { video.currentTime = Math.max(0, video.currentTime - 10); } },
      { id: 'fwd10', label: '+10s', run: () => { video.currentTime = Math.min(video.duration || 0, video.currentTime + 10); } },
    ];
    if (movies.length > 1) {
      actions.push(
        { id: 'prev', label: 'Previous Video', run: () => { index = (index - 1 + movies.length) % movies.length; paint(); } },
        { id: 'next', label: 'Next Video', run: () => { index = (index + 1) % movies.length; paint(); } }
      );
    }
    actions.push({ id: 'close', label: 'Close', run: finish });
    const keep = Math.min(Math.max(nav.index, 0), actions.length - 1);
    controls.innerHTML = '';
    const els = actions.map((a, i) =>
      h('button', {
        class: 'gv-btn',
        html: `${a.icon ? icon(a.icon) : ''}<span>${escapeHtml(t(a.label))}</span>`,
        onclick: () => {
          nav.set(i);
          a.run();
        },
      })
    );
    controls.append(...els);
    nav = new FocusList(els, { index: keep });
  }

  paint();
}
