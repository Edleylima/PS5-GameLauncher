// The "game hub" content shown under the carousel (and in the stand-alone hub
// view): logo, description, Play / options buttons and activity cards.

import { h, escapeHtml, fmtPlaytime, timeAgo, fmtDate, fmtBytes } from '../util.js';
import { icon } from '../icons.js';
import { api, artUrl, state, on, playtimeOf, lastActive, sourceName, gamesIn, sortGames, findGame, downloadFor, isInstalled, isAppEntry } from '../state.js';
import { FocusList } from './overlay.js';
import { mouseActive } from '../input.js';
import { launchGame, gameOptions, isRunning, exactNameMatch, fuzzyNameMatch } from './gameactions.js';
import { addGameFolder, addGameFiles, showGameLocation } from './filebrowser.js';
import { screenshotViewer, infoDialog } from './dialogs.js';
import { tileArt } from './tiles.js';
import { preparePicture } from './pictures.js';
import { sliderHtml, setSlider, dragSlider } from './slider.js';
import { sys, mediaCommand, mediaPosition, seekLocal, selectSession, appName, fmtTime } from '../system.js';
import { t, language } from '../i18n.js';
import { ACTIVE, statusText, progressOf, fmtLeft, fmtSpeed, fmtDownloadBytes, startUpdate, startInstall, pulsing, resumable } from './downloads.js';
import { ExploreHub } from './explore.js';
import { hasAchievements, cachedAchievements, achievementsFor, trophyBoxHtml, trophyCardHtml, openAchievements } from './achievements.js';
import { openGameVideo, trailersEnabled, localizedDetails } from './gamevideo.js';
import { playersNow, fmtPlayers, ptBrSupport } from './gameinfo.js';

/*
 * Game logos are decoded before they go on screen. A picture the page shows
 * for the first time is otherwise decoded while the frame that shows it waits
 * (traced: a 1280 × 720 logo held a frame for 300 ms), which is a hitch when
 * moving through the games fast. Decoded ones are remembered; the next games'
 * logos are decoded ahead while nothing else happens (warmLogos).
 */
// Decoded into an ImageBitmap at the size it's shown (off the main thread) and
// drawn into a canvas: an <img>, even decoded beforehand, is decoded again by
// the compositor the first time it's drawn, and the frame waits for that.
const decodedLogos = new Map(); // url → Promise<ImageBitmap | null>

function decodeLogo(url) {
  let p = decodedLogos.get(url);
  if (p) {
    // Reusing a logo moves it to the back of the eviction queue.
    decodedLogos.delete(url);
    decodedLogos.set(url, p);
  } else {
    const attempt = (src) => {
      const img = new Image();
      img.src = src;
      return img.decode().then(() => {
        // Never larger than the logo's box (64 × 22rem) at up to twice its pixels.
        const k = Math.min(1, 1000 / img.naturalWidth, 360 / img.naturalHeight);
        return createImageBitmap(img, {
          resizeWidth: Math.max(1, Math.round(img.naturalWidth * k)),
          resizeHeight: Math.max(1, Math.round(img.naturalHeight * k)),
          resizeQuality: 'high',
        });
      });
    };
    p = preparePicture(url, { contain: [1000, 360] }).then((ready) => {
      if (ready) return ready.bmp;
      return attempt(url).catch(() => {
        const alt = window.appFallbackUrl ? window.appFallbackUrl(url) : null;
        return alt ? attempt(alt).catch(() => null) : null;
      });
    });
    p.then((bmp) => {
      if (!bmp && decodedLogos.get(url) === p) decodedLogos.delete(url);
    });
    decodedLogos.set(url, p);
    // Room for the default Home row and a few recent game pages.
    if (decodedLogos.size > 16) {
      const old = decodedLogos.keys().next().value;
      decodedLogos.get(old).then((b) => b && b.close());
      decodedLogos.delete(old);
    }
  }
  return p;
}

on('sleep', (asleep) => {
  if (!asleep) return;
  // Keep only the 6 most recent logos while gaming; close the rest to free VRAM/RAM.
  while (decodedLogos.size > 6) {
    const old = decodedLogos.keys().next().value;
    decodedLogos.get(old).then((b) => b && b.close());
    decodedLogos.delete(old);
  }
});

/** The logo as an element: shown once decoded (the name in its place if it can't be). */
function logoImage(url, name) {
  const wrap = h('div', { class: 'hub-logo-slot' });
  decodeLogo(url).then((bmp) => {
    if (!wrap.isConnected) return;
    let el;
    try {
      el = h('canvas', { class: 'hub-logo', title: name });
      el.width = bmp.width;
      el.height = bmp.height;
      el.getContext('2d').drawImage(bmp, 0, 0);
    } catch {
      el = h('div', { class: 'hub-title', text: name });
    }
    wrap.replaceWith(el);
  });
  return wrap;
}

/** Decode these logos in idle time, so selecting their games shows them at once. */
let warmGeneration = 0;
export function warmLogos(urls) {
  const generation = ++warmGeneration;
  const todo = urls.filter(Boolean).slice(0, 12).filter((u) => !decodedLogos.has(u));
  const next = () => {
    if (state.asleep || document.hidden || generation !== warmGeneration) return;
    const u = todo.shift();
    if (!u) return;
    decodeLogo(u).finally(() => (window.requestIdleCallback || setTimeout)(next));
  };
  (window.requestIdleCallback || setTimeout)(next);
}

export class HubPanel {
  /**
   * @param {{ onFocusRequest(zone:string, index:number):void, openView(name:string):void }} host
   */
  constructor(host) {
    this.host = host;
    this.item = null;
    this.main = h('div', { class: 'hub-main' });
    this.cardsTrack = h('div', { class: 'hub-cards-track' });
    this.cards = h('div', { class: 'hub-cards' }, this.cardsTrack);
    // Explore's widgets (home only: hosts that can focus them pass onWidgetFocus).
    this.explore = host.onWidgetFocus
      ? new ExploreHub({
          openView: (name, params) => host.openView(name, params),
          focusGame: (id) => host.focusGame(id),
          openQuick: (id, tab) => host.openQuick(id, tab),
          onFocusRequest: (i, how) => host.onWidgetFocus(i, how),
        })
      : null;
    this.el = h('div', { class: 'hub' }, this.main, this.cards, this.explore ? this.explore.el : null);
    this.actions = new FocusList([]);
    this.cardNav = new FocusList([], { onChange: (el) => this.scrollCards(el) });
    this.actionDefs = [];
    this.cardDefs = [];
    // A Steam update starting, moving on or finishing for the game shown.
    on('downloads', () => !state.asleep && this.el.closest('.view.active') && this.onDownloads());
    // Achievements unlocked while the game ran: shown again.
    on('achievements', (e) => {
      if (state.asleep || !this.el.closest('.view.active')) return;
      const g = this.item && this.item.type === 'game' ? this.item.game : null;
      if (g && String(g.steamAppId) === String(e.appId)) this.loadTrophies(g);
    });
  }

  onDownloads() {
    if (!this.item || this.item.type !== 'game') return;
    const g = findGame(this.item.game.id) || this.item.game;
    const d = downloadFor(g);
    // Paused and downloading are different buttons (Resume Download vs
    // View Download): folding both into 'active' left Resume on screen
    // while it was already downloading, and pressing it opened nothing
    // (Edley's PUBG photo, 2026-12-25).
    const mode = d ? (ACTIVE.has(d.status) ? (d.status === 'paused' ? 'active-paused' : 'active') : 'update') : isInstalled(g) ? 'play' : 'download';
    if (mode !== this.dlMode) {
      // Update ↔ Play: rebuild the buttons (focus stays on the same one).
      this.setItem({ ...this.item, game: g }, { animate: false });
      this.host.onDownloadsChanged && this.host.onDownloadsChanged();
      return;
    }
    this.paintDownload(d);
  }

  /** The progress strip under the buttons. */
  paintDownload(d) {
    const el = this.main.querySelector('.hub-dl');
    if (!el) return;
    const active = !!d && ACTIVE.has(d.status);
    el.classList.toggle('show', !!d);
    if (!d) return;
    el.querySelector('.hdl-state').textContent = statusText(d);
    const bits = [];
    if (active && d.total) bits.push(`${Math.floor(progressOf(d) * 100)}%`);
    if (d.status === 'downloading') bits.push(fmtSpeed(d.speed), fmtLeft(d.eta));
    // Store units with the store's own decimal (37,0 GB), not a rounded 37 GB.
    if (!active && d.total) bits.push(t('{size} to download', { size: fmtDownloadBytes(d.total, d.source) }));
    el.querySelector('.hdl-info').textContent = bits.filter(Boolean).join(' · ');
    el.querySelector('.hdl-bar').style.display = active ? '' : 'none';
    el.querySelector('.hdl-bar').classList.toggle('pulse', pulsing(d));
    el.querySelector('.hdl-bar i').style.width = `${Math.max(1, progressOf(d) * 100)}%`;
    el.classList.toggle('error', d.status === 'error');
  }

  /** item: { type: 'game'|'library'|'explore'|'add', game? } */
  setItem(item, { animate = true } = {}) {
    const sameItem = !!(this.item && item && this.item.key && this.item.key === item.key);
    this.item = item;
    const keepAction = this.actions.index;
    this.main.innerHTML = '';
    this.cardsTrack.innerHTML = '';
    if (!item) {
      this.el.classList.remove('explore-on');
      return;
    }
    if (item.type === 'game') this.buildGame(item.game);
    else if (item.type === 'library') this.buildLibrary();
    else if (item.type === 'store' || item.type === 'epicstore') this.buildStore(item.type);
    else if (item.type === 'explore') this.buildExplore(animate);
    else if (item.type === 'media-empty') this.buildMediaEmpty();
    else if (item.type === 'nowplaying') this.buildNowPlaying();
    else this.buildWelcome();

    this.el.classList.toggle('explore-on', item.type === 'explore');
    if (animate) {
      this.main.classList.remove('enter');
      void this.main.offsetWidth;
      this.main.classList.add('enter');
    }
    this.renderActions(keepAction);
    this.renderCards(sameItem);
  }

  /* ---------------------------------------------------------------- */

  buildGame(g) {
    const logo = artUrl(g, 'logo');
    const local = this.localized && this.localized.id === g.id ? this.localized : null;
    const desc = (local && (local.short || local.about)) || (g.meta && g.meta.description) || '';
    const running = isRunning(g);
    const titleEl = logo ? logoImage(logo, g.name) : h('div', { class: 'hub-title', text: g.name });
    const pt = playtimeOf(g);
    this.main.append(
      h('div', { class: 'hub-logo-wrap' }, titleEl),
      desc ? h('div', { class: 'hub-desc', text: desc }) : h('div', { class: 'hub-desc dim', text: g.metaStatus === 'pending' ? 'Fetching artwork and details…' : '' }),
      h(
        'div',
        { class: 'hub-stats' },
        running ? h('div', { class: 'pill running', html: `<i class="dot"></i>${escapeHtml(t('Running'))}` }) : null,
        isInstalled(g) ? null : h('div', { class: 'pill', html: `${icon('download')}<span>${escapeHtml(t('Not installed'))}</span>` }),
        pt ? h('div', { class: 'pill hub-pt', html: `${icon('clock')}<span>${fmtPlaytime(pt)}</span>` }) : null
      )
    );
    // Description in the user's language, fuller than the saved one-liner:
    // fetched once per game (cached), after the selection settles so moving
    // through the row never spams Steam. Falls back to the saved text.
    clearTimeout(this.descTimer);
    if (!isAppEntry(g)) {
      // After the selection settles (never while sweeping the row): the
      // localized description, the game-info rows (reviews, genre,
      // controller, Portuguese) from the same cached details, and how
      // many people are playing on Steam right now — one small ask,
      // cached five minutes, omitted when Steam has no answer. Local
      // games without a Steam id simply keep their local rows.
      this.descTimer = setTimeout(() => {
        const cur = () => { const c = this.item && this.item.type === 'game' ? this.item.game : null; return c && c.id === g.id; };
        if (g.steamAppId) {
          playersNow(g.steamAppId).then((n) => {
            if (!cur() || n == null) return;
            this.playersInfo = { id: g.id, n };
            const stats = this.main.querySelector('.hub-stats');
            if (stats && !stats.querySelector('.hub-players')) {
              stats.append(h('div', { class: 'pill hub-players', html: `${icon('qmParty')}<span>${escapeHtml(t('{n} playing now', { n: fmtPlayers(n) }))}</span>` }));
            }
            this.fillGameInfo(g, null);
          }).catch(() => {});
        }
        // Unmatched game (abbreviated/variant name, empty Sobre): one
        // light silent auto-match by name on open, exact/fuzzy only —
        // never a picker out of nowhere, never in background.
        if (!g.steamAppId && !(this.autoMatched ||= new Set()).has(g.id)) {
          this.autoMatched.add(g.id);
          api.searchSteam(g.name).then(async (results) => {
            const hit = exactNameMatch(g.name, results) || fuzzyNameMatch(g.name, results);
            if (hit && hit.appid) await api.setMatch(g.id, String(hit.appid));
          }).catch(() => {});
        }
        // Partial match (Alien: Isolation: text+trailer, no art): one
        // light completion fetch on open when cover/background is
        // missing — art + pt-BR info together, trailer kept.
        const art = g.art || {};
        if ((!art.hero && !art.grid) && !(this.completedArt ||= new Set()).has(g.id)) {
          this.completedArt.add(g.id);
          api.refreshInfo(g.id).catch(() => {});
        }
        localizedDetails(findGame(g.id) || g).then((d) => {
          if (!d) return;
          if (d.about || d.short) this.localized = { id: g.id, about: d.about || '', short: d.short || '', details: d };
          if (!cur()) return;
          if (d.about || d.short) {
            const descEl = this.main.querySelector('.hub-desc');
            if (descEl) { descEl.textContent = d.short || d.about; descEl.classList.remove('dim'); }
            const aboutEl = this.cardsTrack.querySelector('.card-about .about-text');
            if (aboutEl) aboutEl.textContent = d.about || d.short;
          }
          this.fillGameInfo(g, d);
        }).catch(() => {});
      }, 450);
    }
    // Its Steam achievements: the PS5's trophy box. A game with trophies shows
    // that, one without its play time: one or the other.
    const trophies = hasAchievements(g) ? cachedAchievements(g) : null;
    const box = h('button', { class: 'hub-trophy', tabindex: -1, onclick: () => openAchievements(findGame(g.id) || g) });
    // Not read yet: keep the play time back until we know, so it doesn't flash.
    this.fillStatBox(box, trophies, hasAchievements(g) && !trophies);
    if (hasAchievements(g)) this.main.querySelector('.hub-stats').append(box);
    // A Steam update waiting: "Update" instead of "Play" (like the PS5).
    // While it downloads, the button opens Downloads and the strip below shows how far it is.
    const dl = downloadFor(g);
    this.dlMode = dl ? (ACTIVE.has(dl.status) ? (dl.status === 'paused' ? 'active-paused' : 'active') : 'update') : isInstalled(g) ? 'play' : 'download';
    const primary = running
      ? { label: isAppEntry(g) ? 'Open' : 'Continue', icon: 'play', primary: true, run: (el) => launchGame(findGame(g.id) || g, { from: el }) }
      : this.dlMode === 'update'
        ? { label: resumable(dl) && !isInstalled(g) ? 'Resume Download' : dl.status === 'error' ? 'Try Again' : 'Update', icon: 'download', primary: true, run: () => (isInstalled(g) || resumable(dl) ? startUpdate : startInstall)(findGame(g.id) || g) }
        : this.dlMode === 'active' || this.dlMode === 'active-paused'
          ? { label: dl.status === 'paused' ? 'Resume Download' : 'View Download', icon: 'download', primary: true, run: () => (dl.status === 'paused' ? startUpdate(findGame(g.id) || g) : this.host.openView('downloads')) }
          : this.dlMode === 'download'
            ? { label: 'Download', icon: 'download', primary: true, run: () => startInstall(findGame(g.id) || g) }
            : { label: isAppEntry(g) ? 'Open' : 'Play', icon: 'play', primary: true, run: (el) => launchGame(findGame(g.id) || g, { from: el }) };
    this.actionDefs = [primary];
    if (!isAppEntry(g) && trailersEnabled()) {
      this.actionDefs.push({ label: 'Watch Video', icon: 'play', withIcon: true, run: () => openGameVideo(findGame(g.id) || g) });
    }
    this.actionDefs.push({ icon: 'more', round: true, label: 'Options', run: (el) => gameOptions(findGame(g.id) || g, el) });
    if (this.dlMode === 'active-paused' && isInstalled(g)) this.actionDefs.splice(1, 0, { label: 'Play', icon: 'play', run: (el) => launchGame(findGame(g.id) || g, { from: el }) });

    const shots = g.screenshots || [];
    const m = g.meta || {};
    const app = isAppEntry(g);
    this.cardDefs = [
      {
        cls: 'card-progress',
        html: app
          ? `
          <div class="card-head">${icon('bag')}<span>${t('App')}</span></div>
          <div class="stats3 app-stats">
            <div><b>${escapeHtml(t(running ? 'Running' : 'Not running'))}</b><span>${t('Status')}</span></div>
            <div><b>${lastActive(g) ? escapeHtml(timeAgo(lastActive(g))) : '—'}</b><span>${t('Last opened')}</span></div>
            <div><b>${g.launchCount || 0}</b><span>${t('Launches')}</span></div>
          </div>
          <div class="card-foot">${escapeHtml(t('Added {date}', { date: fmtDate(g.addedAt) }))}</div>`
          : `
          <div class="card-head">${icon('clock')}<span>${t('Your Activity')}</span></div>
          <div class="stats3">
            <div><b>${pt ? fmtPlaytime(pt) : '—'}</b><span>${t('Play time')}</span></div>
            <div><b>${lastActive(g) ? escapeHtml(timeAgo(lastActive(g))) : '—'}</b><span>${t('Last played')}</span></div>
            <div><b>${g.launchCount || 0}</b><span>${t('Launches')}</span></div>
          </div>
          <div class="card-foot">${escapeHtml(t('Added {date}', { date: fmtDate(g.addedAt) }))}</div>`,
        run: (el) => launchGame(findGame(g.id) || g, { from: el }),
      },
      trophies && trophies.total ? this.trophyCard(g, trophies) : null,
      {
        cls: 'card-about',
        html: `
          <div class="card-head">${icon('info')}<span>${t('About')}</span></div>
          <div class="about-text">${escapeHtml((local && (local.about || local.short)) || m.description || t('No description yet. Use Options › Find Cover and Information for This Game.'))}</div>
          <div class="card-foot">${escapeHtml([m.developer, m.released ? new Date(m.released).getFullYear() : ''].filter(Boolean).join(' · '))}</div>`,
        run: () => this.showDetails(g),
      },
      !app && trailersEnabled()
        ? {
            cls: 'card-video',
            html: `
          <div class="card-head">${icon('play')}<span>${t('Watch Video')}</span></div>
          <div class="about-text">${escapeHtml(t('The official trailer. It only loads and plays when you press it.'))}</div>
          <div class="card-foot">${escapeHtml(t('Official trailer from Steam'))}</div>`,
            run: () => openGameVideo(findGame(g.id) || g),
          }
        : null,
    ].filter(Boolean);
    if (hasAchievements(g)) this.loadTrophies(g);
    if (shots.length) {
      this.cardDefs.push({
        cls: 'card-media',
        html: `
          <div class="card-head">${icon('camera')}<span>${t('Screenshots')}</span><em>${shots.length}</em></div>
          <div class="shots">${shots
            .slice(0, 4)
            .map((s) => `<div class="shot" style="background-image:url('${s.thumb}')"></div>`)
            .join('')}</div>`,
        run: () => screenshotViewer(shots, 0),
      });
    }
    this.cardDefs.push({
      cls: 'card-details',
      html: `
        <div class="card-head">${icon('folder')}<span>${t(app ? 'App Details' : 'Game Details')}</span></div>
        <dl class="kv">
          <dt>${t('Source')}</dt><dd>${escapeHtml(sourceName(g))}</dd>
          ${m.publisher ? `<dt>${t('Publisher')}</dt><dd>${escapeHtml(m.publisher)}</dd>` : ''}
          ${m.released ? `<dt>${t('Released')}</dt><dd>${escapeHtml(fmtDate(m.released))}</dd>` : ''}
          ${g.sizeOnDisk ? `<dt>${t('Size')}</dt><dd>${escapeHtml(fmtBytes(g.sizeOnDisk))}</dd>` : ''}
          ${g.steamAppId ? `<dt>${t('Steam App')}</dt><dd>${escapeHtml(g.steamAppId)}</dd>` : ''}
        </dl>
        ${isInstalled(g) ? `<div class="card-foot">${icon('external')} ${t('Open file location')}</div>` : ''}`,
      run: () => (isInstalled(g) ? showGameLocation(g) : this.showDetails(g)),
    });
  }

  /** Extra rows in the Game Details card, filled when Steam answers:
   *  players now, reviews, genre, controller, Portuguese (Brazil).
   *  Each row appears only with real data; nothing is invented. */
  fillGameInfo(g, d) {
    const kv = this.cardsTrack.querySelector('.card-details dl.kv');
    if (!kv) return;
    const add = (key, label, value) => {
      if (!value || kv.querySelector(`[data-info="${key}"]`)) return;
      const dt = h('dt', { text: t(label) }); dt.dataset.info = key;
      kv.append(dt, h('dd', { text: String(value) }));
    };
    if (this.playersInfo && this.playersInfo.id === g.id) {
      add('players', 'Players Now', t('{n} playing now', { n: fmtPlayers(this.playersInfo.n) }));
    }
    if (!d) return;
    const review = d.review;
    add('reviews', 'Reviews', review && review.label
      ? `${review.label}${review.percent != null ? ` · ${review.percent}%` : ''}${review.count ? ` · ${Number(review.count).toLocaleString(language() === 'pt' ? 'pt-BR' : language())}` : ''}` : '');
    add('genre', 'Genre', d.genres);
    add('controller', 'Controller Support', d.controller === 'full' ? t('controller|Full') : d.controller === 'partial' ? t('controller|Partial') : '');
    const ptbr = ptBrSupport(d.languages);
    add('ptbr', 'Portuguese (Brazil)', ptbr === 'dubbed' ? t('Yes, with dubbing') : ptbr === 'text' ? t('Yes, no dubbing') : ptbr === 'absent' ? t('Not available') : '');
  }

  trophyCard(g, d) {
    return { cls: 'card-trophies', html: trophyCardHtml(d), run: () => openAchievements(findGame(g.id) || g) };
  }

  /**
   * Steam's answer for the game shown (quick: read from Steam on this PC):
   * the box and the card filled in, the card added or taken away when that
   * changed (focus stays on the same card).
   */
  loadTrophies(g) {
    achievementsFor(g).then((d) => {
      const cur = this.item && this.item.type === 'game' ? this.item.game : null;
      if (!cur || cur.id !== g.id) return;
      const has = !!(d && d.total);
      const box = this.main.querySelector('.hub-trophy');
      if (box) this.fillStatBox(box, d);
      const at = this.cardDefs.findIndex((c) => c.cls === 'card-trophies');
      if (has && at >= 0) {
        this.cardDefs[at] = this.trophyCard(g, d);
        const el = this.cardsTrack.querySelector('.card-trophies');
        if (el) el.innerHTML = this.cardDefs[at].html;
        return;
      }
      if (has === at >= 0) return;
      const focused = !!(this.cardNav.current && this.cardNav.current.classList.contains('focused'));
      const idx = this.cardNav.index;
      if (has) this.cardDefs.splice(1, 0, this.trophyCard(g, d));
      else this.cardDefs.splice(at, 1);
      this.cardsTrack.innerHTML = '';
      this.renderCards(true);
      const next = Math.max(0, Math.min(this.cardDefs.length - 1, has ? (idx >= 1 ? idx + 1 : idx) : idx > at ? idx - 1 : idx));
      if (focused) this.cardNav.set(next, { silent: true });
    });
  }

  /** The trophy box when the game has trophies (and then no play time pill), else the play time pill. */
  fillStatBox(box, d, pending = false) {
    const has = !!(d && d.total);
    if (has) box.innerHTML = trophyBoxHtml(d);
    box.classList.toggle('none', !has);
    const pill = this.main.querySelector('.hub-pt');
    if (pill) pill.style.display = has || pending ? 'none' : '';
  }

  /** The Game Library tile: nothing here; Home shows the library's covers instead (PS5). */
  buildLibrary() {
    this.actionDefs = [];
    this.cardDefs = [];
  }

  /** The Steam Store tile: what it is; ✕ or Down opens it (views/store.js). */
  buildStore(type = 'store') {
    this.actionDefs = [];
    this.cardDefs = [];
    const epic = type === 'epicstore';
    this.main.append(
      h('div', { class: 'hub-logo-wrap' }, h('div', { class: 'hub-title big', text: t(epic ? 'Epic Games Store' : 'Steam Store') })),
      h('div', {
        class: 'hub-desc',
        text: t(epic ? 'Free games, deals and new releases on Epic Games. Buying and claiming happen in the Epic Games Launcher.' : 'Find new games and deals on Steam. Buying happens in Steam; games you own and free games download from here.'),
      })
    );
  }

  /** Explore: no buttons or cards, its widgets instead (ui/explore.js). */
  buildExplore(animate) {
    this.actionDefs = [];
    this.cardDefs = [];
    if (!this.explore) return;
    this.explore.refresh();
    if (animate) {
      this.explore.el.classList.remove('enter');
      void this.explore.el.offsetWidth;
      this.explore.el.classList.add('enter');
    }
  }

  buildNowPlaying() {
    const m = sys.media || {};
    const cover = sys.art ? h('img', { class: 'np-cover', src: sys.art, alt: '' }) : h('div', { class: 'np-cover empty', html: icon('music') });
    this.main.append(
      h(
        'div',
        { class: 'hub-logo-wrap np-head' },
        cover,
        h(
          'div',
          { class: 'np-text' },
          h('div', { class: 'np-app', text: `${appName(m.app)} · ${t(m.status === 'Playing' ? 'Now playing' : m.status || '')}` }),
          h('div', { class: 'np-title', text: m.title || 'Unknown title' }),
          h('div', { class: 'np-artist', text: [m.artist, m.album].filter(Boolean).join(' · ') })
        )
      ),
      h('div', { class: 'np-progress' }, h('span', { class: 'np-t0' }), h('div', { class: 'np-bar', html: sliderHtml(0, 'thin') }), h('span', { class: 'np-t1' }))
    );
    const bar = this.main.querySelector('.np-bar');
    dragSlider(bar, (p) => {
      const cur = sys.media;
      if (!cur || !cur.canSeek || !(cur.duration > 0)) return;
      const sec = (p / 100) * cur.duration;
      seekLocal(sec);
      this.tickNowPlaying();
      clearTimeout(this.seekTimer);
      this.seekTimer = setTimeout(() => mediaCommand('seek', Math.round(sec)), 120);
    });
    const playing = m.status === 'Playing';
    this.actionDefs = [
      { label: playing ? 'Pause' : 'Play', icon: playing ? 'pause' : 'play', primary: true, withIcon: true, run: () => mediaCommand('toggle') },
      { icon: 'skipPrev', round: true, label: 'Previous', run: () => mediaCommand('prev') },
      { icon: 'skipNext', round: true, label: 'Next', run: () => mediaCommand('next') },
    ];
    const sessions = (m.sessions || []).filter((x) => x.app);
    if (sessions.length > 1) {
      this.actionDefs.push({
        icon: 'refresh',
        label: 'Switch Source',
        run: () => {
          const i = sessions.findIndex((x) => x.app === m.app);
          const next = sessions[(i + 1) % sessions.length];
          if (next) selectSession(next.app);
        },
      });
    }
    this.cardDefs = [];
    this.tickNowPlaying();
  }

  tickNowPlaying() {
    if (!this.item || this.item.type !== 'nowplaying') return;
    const m = sys.media;
    if (!m || !m.active) return;
    // Playback changes update existing controls so tab-entry animations keep running.
    const playing = m.status === 'Playing';
    const label = playing ? 'Pause' : 'Play';
    const app = this.main.querySelector('.np-app');
    if (app) app.textContent = `${appName(m.app)} · ${t(playing ? 'Now playing' : m.status || '')}`;
    const action = this.actionDefs[0];
    if (action) {
      action.label = label;
      action.icon = playing ? 'pause' : 'play';
      const button = this.main.querySelector('.hub-actions .hub-btn.primary');
      if (button && button.title !== t(label)) {
        button.title = t(label);
        button.innerHTML = `${icon(action.icon)}<span>${escapeHtml(t(label))}</span>`;
      }
    }
    const pos = mediaPosition();
    setSlider(this.main.querySelector('.np-bar'), m.duration > 0 ? (pos / m.duration) * 100 : 0);
    const t0 = this.main.querySelector('.np-t0');
    const t1 = this.main.querySelector('.np-t1');
    if (t0) t0.textContent = fmtTime(pos);
    if (t1) t1.textContent = m.duration > 0 ? fmtTime(m.duration) : '';
  }

  buildMediaEmpty() {
    this.main.append(
      h('div', { class: 'hub-logo-wrap' }, h('div', { class: 'hub-title big', text: t('Media') })),
      h('div', {
        class: 'hub-desc',
        text: t('Keep apps like music, video and streaming services here. Open the options menu on any entry and choose “Move to Media”.'),
      })
    );
    this.actionDefs = [{ label: 'Open Library', icon: 'library', primary: true, run: () => this.host.openView('library', { tab: 'media' }) }];
    this.cardDefs = [];
  }

  buildWelcome() {
    this.main.append(
      h('div', { class: 'hub-logo-wrap' }, h('div', { class: 'hub-title big', text: t('Welcome') })),
      h('div', {
        class: 'hub-desc',
        text: t('Add your games to get started. Choose a folder that contains game shortcuts, or scan Steam and Epic Games. Banners, hero art and logos are downloaded automatically.'),
      })
    );
    this.actionDefs = [
      { label: 'Add Game Folder', icon: 'folderPlus', primary: true, run: () => addGameFolder() },
      { label: 'Scan for Games', icon: 'refresh', run: () => api.scan() },
    ];
    this.cardDefs = [];
  }

  /* ---------------------------------------------------------------- */

  renderActions(keep = 0) {
    const row = h('div', { class: 'hub-actions' });
    const els = this.actionDefs.map((a, i) => {
      const el = h('button', {
        class: `hub-btn${a.primary ? ' primary' : ''}${a.round ? ' round' : ''} fx`,
        html: `${a.round ? icon(a.icon) : `${a.primary && !a.withIcon ? '' : icon(a.icon)}<span>${escapeHtml(t(a.label))}</span>`}`,
        title: t(a.label),
        onmouseenter: () => mouseActive() && this.host.onFocusRequest('actions', i, 'hover'),
        onclick: () => {
          this.host.onFocusRequest('actions', i, 'click');
          this.activateAction(i);
        },
      });
      return el;
    });
    row.append(...els);
    this.main.append(row);
    if (this.item && this.item.type === 'game') {
      this.main.append(
        h('div', { class: 'hub-dl' }, h('div', { class: 'hdl-text' }, h('span', { class: 'hdl-state' }), h('span', { class: 'hdl-info' })), h('div', { class: 'hdl-bar' }, h('i')))
      );
      this.paintDownload(downloadFor(findGame(this.item.game.id) || this.item.game));
    }
    const wasFocused = this.actions.current && this.actions.current.classList.contains('focused');
    this.actions = new FocusList(els, { index: Math.min(Math.max(keep, 0), els.length - 1) });
    if (!wasFocused) this.actions.blur();
  }

  renderCards(keepScroll = false) {
    const els = this.cardDefs.map((c, i) => {
      const el = h('button', {
        class: `hub-card fx ${c.cls || ''}`,
        html: c.html || '',
        onmouseenter: () => mouseActive() && this.host.onFocusRequest('cards', i, 'hover'),
        onclick: () => {
          this.host.onFocusRequest('cards', i, 'click');
          this.activateCard(i);
        },
      });
      if (c.build) el.append(c.build());
      el.style.animationDelay = `${0.05 * i}s`;
      return el;
    });
    this.cardsTrack.append(...els);
    this.cards.classList.toggle('empty', !els.length);
    const wasFocused = this.cardNav.current && this.cardNav.current.classList.contains('focused');
    const keepIdx = keepScroll && this.cardNav.index > 0 ? this.cardNav.index : 0;
    this.cardNav = new FocusList(els, { index: Math.min(keepIdx, Math.max(0, els.length - 1)), onChange: (el) => this.scrollCards(el) });
    if (!wasFocused) this.cardNav.blur();
    if (!keepScroll) this.cardsTrack.style.transform = '';
    else if (this.cardNav.current) this.scrollCards(this.cardNav.current);
  }

  scrollCards(el) {
    if (!el) return;
    const vw = this.cards.clientWidth;
    const left = el.offsetLeft;
    const right = left + el.offsetWidth;
    const cur = -(parseFloat((this.cardsTrack.style.transform.match(/-?[\d.]+/) || [0])[0]) || 0);
    let next = cur;
    const pad = vw * 0.09;
    if (right - cur > vw - pad) next = right - vw + pad;
    if (left - cur < pad) next = Math.max(0, left - pad);
    this.cardsTrack.style.transform = `translateX(${-next}px)`;
  }

  /** from: what was pressed instead of the button (a game's cover on the home screen). */
  activateAction(i, from = null) {
    const a = this.actionDefs[i];
    if (a && a.run) a.run(from || this.actions.els[i]);
  }

  activateCard(i) {
    const c = this.cardDefs[i];
    if (c && c.run) c.run(this.cardNav.els[i]);
  }

  hasCards() {
    return this.cardDefs.length > 0;
  }

  showDetails(g) {
    const m = g.meta || {};
    const local = this.localized && this.localized.id === g.id ? this.localized : null;
    const d = (local && local.details) || {};
    const rows = [
      ['Developer', (d.developers || []).join(', ') || m.developer],
      ['Publisher', (d.publishers || []).join(', ') || m.publisher],
      ['Franchise', m.franchise],
      ['Genre', d.genres],
      ['Players Now', this.playersInfo && this.playersInfo.id === g.id ? t('{n} playing now', { n: fmtPlayers(this.playersInfo.n) }) : ''],
      ['Reviews', d.review && d.review.label ? `${d.review.label}${d.review.percent != null ? ` · ${d.review.percent}%` : ''}` : ''],
      ['Controller Support', d.controller === 'full' ? t('controller|Full') : d.controller === 'partial' ? t('controller|Partial') : ''],
      ['Portuguese (Brazil)', (() => { const s = ptBrSupport(d.languages); return s === 'dubbed' ? t('Yes, with dubbing') : s === 'text' ? t('Yes, no dubbing') : s === 'absent' ? t('Not available') : ''; })()],
      ['Features', d.features],
      ['Released', d.released || (m.released ? fmtDate(m.released) : '')],
      ['Source', sourceName(g)],
      ['Steam App ID', g.steamAppId],
      ['Title ID', g.titleId],
      ['Install folder', g.installDir],
      [g.source === 'emulator' ? 'Game File' : 'Shortcut', g.path],
      ['Launch', g.launch ? g.launch.target : ''],
    ].filter(([, v]) => v);
    infoDialog({
      title: g.name,
      html: `${(local && (local.about || local.short)) || m.description ? `<p>${escapeHtml((local && (local.about || local.short)) || m.description).replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>')}</p>` : ''}<dl class="kv big">${rows.map(([k, v]) => `<dt>${escapeHtml(t(k))}</dt><dd>${escapeHtml(v)}</dd>`).join('')}</dl>`,
    });
  }
}

function shortAgo(ts) {
  const days = Math.floor((Date.now() - ts) / 86400000);
  if (days < 1) return t('Today');
  if (days === 1) return t('Yesterday');
  if (days < 30) return t('{n}d ago', { n: days });
  return new Date(ts).toLocaleDateString(language(), { month: 'short', day: 'numeric' });
}

export async function addGamesMenu(anchor, beforeBrowse = () => {}) {
  const { optionsMenu } = await import('./dialogs.js');
  return optionsMenu({
    title: 'Add Games',
    anchor,
    items: [
      { label: 'Add Game Folder…', icon: 'folderPlus', run: () => { beforeBrowse(); return addGameFolder(); } },
      { label: 'Add Games from Files…', icon: 'file', run: () => { beforeBrowse(); return addGameFiles(); } },
      { label: 'Scan for Games Now', icon: 'refresh', run: () => api.scan() },
    ],
  });
}

export { timeAgo };
