// Downloads: Steam updates and Epic downloads under way, queued and failed,
// laid out like the Epic Games Launcher's Downloads screen (the one Edley
// asked for, 2026-12-20): a big card for the download under way with its
// cover, percent, downloaded/written bytes and time left, pause and cancel
// buttons on the right, the speed graph with Baixar/Escrever under it, the
// drives' free space, and the queue below. Numbers are the stores' own
// (main/steamdownloads.js, main/epicdownloads.js); a figure a store does
// not report (Epic written bytes, say) is left out, never invented.

import { h, clamp } from '../util.js';
import { icon } from '../icons.js';
import { state, on, api, findGame, forgetDownload } from '../state.js';
import { sfx } from '../sound.js';
import { mouseActive } from '../input.js';
import { FocusList } from '../ui/overlay.js';
import { optionsMenu, confirmDialog } from '../ui/dialogs.js';
import { renderHints } from '../ui/glyphs.js';
import { tileArt } from '../ui/tiles.js';
import { ACTIVE, statusText, progressOf, fmtSpeed, fmtDownloadBytes, fmtLeft, startUpdate, pulsing, controlDownload } from '../ui/downloads.js';
import { t } from '../i18n.js';

const SECTIONS = [
  { id: 'downloads', label: 'Downloads' },
  { id: 'errors', label: 'Errors' },
];

const listFor = (id) => (state.downloads.items || []).filter((d) => (id === 'errors' ? d.status === 'error' : ACTIVE.has(d.status)));
const busyOf = (d) => ['downloading', 'installing', 'queued', 'starting'].includes(d.status);
const epicLauncherOf = (d) => d.source === 'epic' && !d.legendary;

/** Epic's time-left wording: "29 min 11 s", "1 h 5 min". */
function fmtLeftEpic(sec) {
  if (!(sec > 0) || !Number.isFinite(sec)) return '';
  const s = Math.round(sec);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export class DownloadsView {
  constructor(router) {
    this.router = router;
    this.name = 'downloads';
    this.usesHero = false;
    this.section = 'downloads';
    this.zone = 'nav';
    this.rows = [];
    this.entries = []; // focusable things in the list zone, in pad order
    this.history = new Map(); // appid -> [{ t, down, write }] for the graph
    this.drives = [];
    this.build();
    // Record the speed wave even while this screen is closed (the state
    // events already arrive once a second while something downloads, so
    // this is one array push), or opening Downloads mid-download would
    // show an empty graph that only slowly grows a wave, unlike Epic's.
    this.sampleHistory();
    on('downloads', () => {
      this.sampleHistory();
      if (this.active) this.update();
    });
    on('games', () => this.active && this.render(true));
  }

  build() {
    this.navEls = SECTIONS.map((s, i) =>
      h(
        'button',
        {
          class: 'dl-nav-item fx',
          onclick: () => {
            this.navNav.set(i);
            this.setSection(s.id);
            this.setZone('nav');
          },
          onmouseenter: () => mouseActive() && this.setZone('nav', i),
        },
        h('span', { text: t(s.label) }),
        h('em', { class: 'dl-count' })
      )
    );
    this.navNav = new FocusList(this.navEls);
    this.list = h('div', { class: 'dl-list' });
    this.storageEl = h('div', { class: 'dl-storage-card' });
    this.hints = h('div', { class: 'dl-hints' });
    renderHints(this.hints, [
      ['confirm', 'Select'],
      ['options', 'Options'],
      ['back', 'Back'],
    ]);
    this.el = h(
      'section',
      { class: 'view dl-view' },
      h('div', { class: 'dl-title', text: t('Downloads') }),
      h('nav', { class: 'dl-nav' }, this.navEls[0], this.navEls[1]),
      h('div', { class: 'dl-list-wrap' }, this.list),
      this.hints
    );
    this.navEls[0].after(h('i', { class: 'dl-nav-sep' }));
    this.listNav = new FocusList([]);
  }

  /* ---------------------------------------------------------------- */

  /** The download the big card shows: the one under way, else the first. */
  featuredOf(rows) {
    return rows.find((d) => d.status === 'downloading' || d.status === 'installing') || rows.find((d) => d.status === 'paused') || rows[0] || null;
  }

  render(keep = false) {
    const prevEntry = keep ? this.entries[this.listNav.index] : null;
    const prevKey = prevEntry ? `${prevEntry.kind}:${prevEntry.d.appid}` : null;
    this.rows = listFor(this.section);
    this.sig = this.rows.map((d) => `${d.appid}:${d.status}:${d.gameId}`).join(',');
    this.navEls.forEach((el, i) => {
      el.classList.toggle('active', SECTIONS[i].id === this.section);
      const n = listFor(SECTIONS[i].id).length;
      el.querySelector('.dl-count').textContent = n ? String(n) : '';
    });
    this.entries = [];
    const frag = [];
    const featured = this.section === 'downloads' ? this.featuredOf(this.rows) : null;
    const rest = this.rows.filter((d) => d !== featured);
    if (featured) {
      // Epic's order (his photos, 2026-12-31): current download, then
      // the visible queue right under it, then speed, then storage.
      // The queue used to sit below graph+storage, off-screen.
      const [cardWrap, graphCard] = this.featuredCard(featured);
      frag.push(cardWrap);
      if (rest.length) {
        frag.push(h('div', { class: 'dl-queue-title', text: t('In Queue') }));
        for (const d of rest) frag.push(this.queueRow(d));
      }
      frag.push(graphCard, this.storageEl);
    } else if (rest.length) {
      frag.push(h('div', { class: 'dl-queue-title', text: t(this.section === 'errors' ? 'Errors' : 'In Queue') }));
      for (const d of rest) frag.push(this.queueRow(d));
    }
    if (!this.rows.length) {
      frag.push(
        h('div', { class: 'dl-empty' },
          h('span', { class: 'dl-empty-ic', html: icon('download') }),
          h('span', { text: t(this.section === 'errors' ? 'No errors.' : 'Nothing is downloading. Steam updates and Epic Games downloads show here while they download.') }))
      );
    }
    this.list.replaceChildren(...frag);
    const els = this.entries.map((e) => e.el);
    let idx = prevKey ? this.entries.findIndex((e) => `${e.kind}:${e.d.appid}` === prevKey) : 0;
    if (idx < 0) idx = clamp(this.listNav.index || 0, 0, Math.max(0, els.length - 1));
    this.listNav = new FocusList(els, { index: idx, onChange: (el) => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) });
    if (!els.length && this.zone === 'list') this.zone = 'nav';
    this.paint();
    this.applyZone();
  }

  entry(el, kind, d, action = null) {
    const e = { el, kind, d, action };
    el.addEventListener('mouseenter', () => mouseActive() && this.setZone('list', this.entries.indexOf(e)));
    el.addEventListener('click', () => {
      this.setZone('list', this.entries.indexOf(e));
      this.press(e);
    });
    this.entries.push(e);
    return el;
  }

  coverOf(d, cls) {
    const g = d.gameId ? findGame(d.gameId) : null;
    return g ? h('div', { class: cls }, tileArt(g)) : h('div', { class: `${cls} empty`, html: icon('download') });
  }

  /** Epic's big card + the speed graph under it. */
  featuredCard(d) {
    const g = d.gameId ? findGame(d.gameId) : null;
    const card = h(
      'button',
      { class: 'dl-card fx' },
      // Dark blue-grey card like Epic's (his photo): the art lives
      // only in the left strip, no blurred colour wash over the card.
      this.coverOf(d, 'dl-card-cover'),
      h(
        'div',
        { class: 'dl-card-info' },
        h('div', { class: 'dl-card-name', text: d.name }),
        h('div', { class: 'dl-bar dl-card-bar' }, h('i')),
        h('div', { class: 'dl-card-state' }),
        h('div', { class: 'dl-card-figs' },
          h('span', { class: 'dl-fig dl-fig-down' }, h('span', { class: 'dl-fig-ic', html: icon('download') }), h('em')),
          h('span', { class: 'dl-fig dl-fig-written' }, h('span', { class: 'dl-fig-ic', html: icon('storage') }), h('em')))
      )
    );
    this.entry(card, 'card', d);
    // Pause/resume and cancel, round buttons on the card's right like
    // Epic's. An Epic Games Launcher download can't be touched from
    // outside, so its buttons open Epic instead (and say so in the menu).
    const paused = d.status === 'paused';
    const pauseBtn = h('button', {
      class: 'dl-round fx',
      'aria-label': t(paused ? 'Resume Download' : 'Pause'),
      html: icon(paused ? 'play' : 'pause'),
    });
    const cancelBtn = h('button', {
      class: 'dl-round fx',
      'aria-label': t(d.install ? 'Cancel Download' : 'Cancel Update'),
      html: icon('close'),
    });
    const menuBtn = h('button', { class: 'dl-round dl-round-dots fx', 'aria-label': t('Options'), text: '…' });
    this.entry(pauseBtn, 'btn', d, paused ? 'resume' : 'pause');
    this.entry(cancelBtn, 'btn', d, 'cancel');
    this.entry(menuBtn, 'btn', d, 'menu');
    const wrap = h('div', { class: 'dl-card-wrap' }, card, h('div', { class: 'dl-card-btns' }, pauseBtn, cancelBtn, menuBtn));
    this.cardEl = card;
    // The graph: Baixar and Escrever over the last minute, sampled from
    // the same speeds the numbers show while this screen is open.
    this.graph = h('canvas', { class: 'dl-graph', width: 1400, height: 360 });
    const graphCard = h(
      'div',
      { class: 'dl-graph-card' },
      h('div', { class: 'dl-graph-title', text: t('Download speed') }),
      h('div', { class: 'dl-graph-body' },
        h('div', { class: 'dl-graph-labels' },
          h('span', { class: 'dl-leg dl-leg-down' },
            h('b', {}, h('span', { class: 'dl-fig-ic', html: icon('download') }), t('Download')),
            h('em', { class: 'dl-leg-down-v' })),
          h('span', { class: 'dl-leg dl-leg-write' },
            h('b', {}, h('span', { class: 'dl-fig-ic', html: icon('storage') }), t('Write')),
            h('em', { class: 'dl-leg-write-v' }))),
        this.graph)
    );
    return [wrap, graphCard];
  }

  queueRow(d) {
    const row = h(
      'button',
      { class: 'dl-row fx' },
      this.coverOf(d, 'dl-cover'),
      h(
        'div',
        { class: 'dl-info' },
        h('div', { class: 'dl-name', text: d.name }),
        h('div', { class: 'dl-line' }, h('span', { class: 'dl-state' }), h('span', { class: 'dl-size' })),
        h('div', { class: 'dl-bar' }, h('i'))
      )
    );
    row._appid = d.appid;
    this.entry(row, 'row', d);
    if (this.section !== 'downloads' || d.status === 'error') return row;
    // Epic's queue buttons: Baixe agora (real: asks the store to start
    // this one now), X (cancel, asks first) and … (the row menu).
    const nowBtn = h('button', { class: 'dl-now fx' },
      h('span', { class: 'dl-fig-ic', html: icon('download') }), h('span', { text: t('Download Now') }));
    const cancelBtn = h('button', { class: 'dl-round dl-round-sm fx', 'aria-label': t(d.install ? 'Cancel Download' : 'Cancel Update'), html: icon('close') });
    const menuBtn = h('button', { class: 'dl-round dl-round-sm dl-round-dots fx', 'aria-label': t('Options'), text: '…' });
    this.entry(nowBtn, 'btn', d, 'now');
    this.entry(cancelBtn, 'btn', d, 'cancel');
    this.entry(menuBtn, 'btn', d, 'menu');
    return h('div', { class: 'dl-row-wrap' }, row, h('div', { class: 'dl-row-btns' }, nowBtn, cancelBtn, menuBtn));
  }

  /** Progress, figures and the graph in place (they change every second). */
  paint() {
    const byId = new Map((state.downloads.items || []).map((d) => [d.appid, d]));
    const featured = this.section === 'downloads' ? this.featuredOf(this.rows) : null;
    if (featured && this.cardEl) {
      const d = byId.get(featured.appid) || featured;
      const card = this.cardEl;
      const left = d.status === 'downloading' ? fmtLeftEpic(d.eta) : '';
      const pct = d.total > 0 ? `${Math.floor(progressOf(d) * 100)}%` : '';
      const stateLabel = d.status === 'downloading' ? t('Downloading the game') : statusText(d);
      card.querySelector('.dl-card-state').textContent = [stateLabel, pct, left].filter(Boolean).join('  ');
      const figDown = card.querySelector('.dl-fig-down');
      figDown.querySelector('em').textContent = d.total > 0
        ? `${t('Download complete')}  ${fmtDownloadBytes(d.done, d.source)} / ${fmtDownloadBytes(d.total, d.source)}`
        : '';
      figDown.style.display = d.total > 0 ? '' : 'none';
      // Written only when the store reports it (Steam always, Epic when
      // its service says); otherwise the figure stays out entirely.
      const figWritten = card.querySelector('.dl-fig-written');
      figWritten.querySelector('em').textContent = d.staged > 0
        ? `${t('Written to disk')}  ${fmtDownloadBytes(d.staged, d.source)}${d.stageTotal > 0 ? ` / ${fmtDownloadBytes(d.stageTotal, d.source)}` : ''}`
        : '';
      figWritten.style.display = d.staged > 0 ? '' : 'none';
      card.querySelector('.dl-card-bar i').style.width = `${Math.max(busyOf(d) ? 1 : 0, progressOf(d) * 100)}%`;
      card.querySelector('.dl-card-bar').classList.toggle('pulse', pulsing(d));
      card.classList.toggle('waiting', !busyOf(d));
      this.drawGraph(d);
      const legend = this.list.querySelector('.dl-graph-labels');
      if (legend) {
        legend.querySelector('.dl-leg-down-v').textContent = fmtSpeed(d.speed) || '0 MB/s';
        const write = legend.querySelector('.dl-leg-write');
        write.style.visibility = d.writeSpeed > 0 ? '' : 'hidden';
        legend.querySelector('.dl-leg-write-v').textContent = fmtSpeed(d.writeSpeed);
      }
    }
    for (const e of this.entries) {
      if (e.kind !== 'row') continue;
      const d = byId.get(e.d.appid);
      if (!d) continue;
      const row = e.el;
      row.querySelector('.dl-state').textContent = d.status === 'queued' ? t('In Queue · Waiting for the current download') : statusText(d);
      const pct = d.total > 0 && d.status !== 'error' ? `${Math.floor(progressOf(d) * 100)}%` : '';
      const size = d.total > 0 && d.status !== 'error' ? `${fmtDownloadBytes(d.done, d.source)} / ${fmtDownloadBytes(d.total, d.source)}` : '';
      const speed = d.status === 'downloading' ? fmtSpeed(d.speed) : '';
      row.querySelector('.dl-size').textContent = [size, pct, speed].filter(Boolean).join(' · ');
      row.querySelector('.dl-bar').style.visibility = d.status === 'error' ? 'hidden' : '';
      row.querySelector('.dl-bar i').style.width = `${Math.max(busyOf(d) ? 1 : 0, progressOf(d) * 100)}%`;
      row.querySelector('.dl-bar').classList.toggle('pulse', pulsing(d));
      row.classList.toggle('waiting', !busyOf(d));
      row.classList.toggle('error', d.status === 'error');
    }
  }

  /** One speed sample for the wave, from the download under way. */
  sampleHistory() {
    const items = state.downloads.items || [];
    const d = items.find((x) => x.status === 'downloading' || x.status === 'installing')
      || items.find((x) => x.status === 'paused');
    const now = Date.now();
    // Forget downloads that ended a while ago; keep the rest pruned to
    // the graph window so the map never grows.
    for (const [appid, hist] of this.history) {
      const kept = hist.filter((x) => now - x.t <= 95000);
      if (kept.length) this.history.set(appid, kept);
      else this.history.delete(appid);
    }
    if (!d) return;
    const hist = this.history.get(d.appid) || [];
    if (!hist.length || now - hist[hist.length - 1].t >= 450) {
      hist.push({ t: now, down: d.speed || 0, write: d.writeSpeed || 0 });
    }
    this.history.set(d.appid, hist);
  }

  drawGraph(d) {
    const cv = this.graph;
    if (!cv || !cv.isConnected) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const { width: W, height: H } = cv;
    ctx.clearRect(0, 0, W, H);
    const hist = this.history.get(d.appid) || [];
    if (hist.length < 2) return;
    // Epic's wave (Edley's photo, 2026-12-20): two filled waves that
    // rise and fall with the speed over the last minute and a half,
    // blue Baixar over magenta Escrever, each on its own scale, the
    // newest sample at the right edge. The edge is a smooth curve
    // through the samples (straight segments read as a wedge, which
    // is what he sent back), the fill fades from the bright edge down
    // to nothing at the baseline, and the left end fades in.
    const now = hist[hist.length - 1].t;
    const span = Math.max(28000, Math.min(90000, now - hist[0].t));
    const wave = (key, top, bottom, edge, stops) => {
      const peak = Math.max(2_000_000, ...hist.map((x) => x[key]));
      const scale = peak * 1.22; // headroom, so the wave never clips flat
      const pts = hist.map((p) => ({
        x: W - ((now - p.t) / span) * W,
        y: bottom - Math.min(1, p[key] / scale) * (bottom - top),
      })).filter((p) => p.x >= -40);
      if (pts.length < 2) return;
      // Smooth curve through the points (Catmull-Rom as beziers).
      const trace = () => {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 0; i < pts.length - 1; i++) {
          const p0 = pts[Math.max(0, i - 1)];
          const p1 = pts[i];
          const p2 = pts[i + 1];
          const p3 = pts[Math.min(pts.length - 1, i + 2)];
          ctx.bezierCurveTo(
            p1.x + (p2.x - p0.x) / 6, clamp(p1.y + (p2.y - p0.y) / 6, top, bottom),
            p2.x - (p3.x - p1.x) / 6, clamp(p2.y - (p3.y - p1.y) / 6, top, bottom),
            p2.x, p2.y
          );
        }
      };
      const grad = ctx.createLinearGradient(0, top, 0, bottom);
      for (const [at, color] of stops) grad.addColorStop(at, color);
      trace();
      ctx.lineTo(pts[pts.length - 1].x, bottom);
      ctx.lineTo(pts[0].x, bottom);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
      trace();
      ctx.strokeStyle = edge;
      ctx.lineWidth = 3.5;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
    };
    wave('down', 8, H / 2 - 12, '#5b8cff', [
      [0, 'rgba(60,110,255,0.55)'], [0.55, 'rgba(45,80,220,0.32)'], [1, 'rgba(40,60,180,0.03)'],
    ]);
    wave('write', H / 2 + 14, H - 6, '#e04fd0', [
      [0, 'rgba(220,60,200,0.5)'], [0.55, 'rgba(180,40,170,0.3)'], [1, 'rgba(140,30,150,0.03)'],
    ]);
    // Fade the left end in, like Epic's.
    ctx.globalCompositeOperation = 'destination-in';
    const fade = ctx.createLinearGradient(0, 0, W, 0);
    fade.addColorStop(0, 'rgba(0,0,0,0)');
    fade.addColorStop(0.09, 'rgba(0,0,0,1)');
    fade.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
  }

  paintStorage() {
    const drives = (this.drives || []).filter((d) => d.total > 0).slice(0, 3);
    // Low-space warning with real numbers only: what still has to be
    // written (current + queue, written figure when the store reports
    // it, else download remainder) against the free space read above.
    const remaining = (state.downloads.items || [])
      .filter((d) => ACTIVE.has(d.status))
      .reduce((sum, d) => sum + Math.max(0, d.stageTotal > 0 ? d.stageTotal - d.staged : d.total - d.done), 0);
    const main = drives.find((d) => (d.letter || '').toUpperCase().startsWith('C')) || drives[0];
    const lowSpace = !!(main && remaining > 0 && main.free < remaining);
    this.storageEl.style.display = drives.length ? '' : 'none';
    this.storageEl.replaceChildren(
      h('div', { class: 'dl-storage-title', text: t('Storage') }),
      ...drives.map((d, i) => {
        const usedPct = clamp(((d.total - d.free) / d.total) * 100, 0, 100);
        return h('div', { class: `dl-drive dl-drive-${i}` },
          h('div', { class: 'dl-drive-top' },
            h('span', { text: `${d.label || ''} (${d.letter || ''})`.trim() }),
            h('em', { text: t('{free} free of {total}', { free: fmtDownloadBytes(d.free, 'binary'), total: fmtDownloadBytes(d.total, 'binary') }) })),
          h('div', { class: 'dl-drive-bar' }, h('i', { style: `width:${usedPct}%` })));
      }),
      lowSpace
        ? h('div', { class: 'dl-lowspace', text: t('Low free space on this drive: the download may not fit ({free} free, {need} still to write).', { free: fmtDownloadBytes(main.free, 'binary'), need: fmtDownloadBytes(remaining, 'binary') }) })
        : null
    );
  }

  update() {
    const rows = listFor(this.section);
    const sig = rows.map((d) => `${d.appid}:${d.status}:${d.gameId}`).join(',');
    if (sig !== this.sig) this.render(true);
    else this.paint();
    this.navEls.forEach((el, i) => {
      const n = listFor(SECTIONS[i].id).length;
      el.querySelector('.dl-count').textContent = n ? String(n) : '';
    });
  }

  setSection(id) {
    if (id === this.section) return;
    this.section = id;
    sfx.select();
    this.listNav = new FocusList([]);
    this.render();
  }

  setZone(zone, index = null) {
    if (zone === 'list' && !this.listNav.els.length) return;
    if (zone !== this.zone) sfx.move();
    this.zone = zone;
    if (index !== null) (zone === 'nav' ? this.navNav : this.listNav).set(index, { silent: true });
    this.applyZone();
  }

  applyZone() {
    this.navNav.blur();
    this.listNav.blur();
    if (this.zone === 'nav') this.navNav.refocus();
    else this.listNav.refocus();
  }

  /** The round buttons: pause/resume and cancel, Epic's own controls. */
  async pressButton(e) {
    const d = (state.downloads.items || []).find((x) => x.appid === e.d.appid) || e.d;
    const g = d.gameId ? findGame(d.gameId) : null;
    if (e.action === 'menu') return this.rowMenu(d, e.el);
    if (e.action === 'now') {
      // Baixe agora, for real per store: Legendary downloads are ours,
      // so the job jumps the queue and the running one pauses with its
      // progress kept. Steam takes the update-now route (manifest mark
      // + Steam restart), which starts this one. Epic's own launcher
      // gives other programs no promote/pause route, so say so plainly
      // and open Epic, where its Baixe agora does the swap.
      if (d.legendary) return controlDownload(d, 'now');
      if (epicLauncherOf(d)) {
        const ok = await confirmDialog({
          title: t('Download {name} now?', { name: d.name }),
          message: 'Epic only lets its own Baixe agora button swap the queue. Open the Epic Games Launcher to press it there; neither download loses progress.',
          confirmLabel: 'Open Epic Games Launcher',
          cancelLabel: 'Cancel',
        });
        if (ok) api.downloadsOpenEpic();
        return;
      }
      return g && startUpdate(g);
    }
    if (e.action === 'resume') return g && startUpdate(g);
    // A remembered row the store did not report (closed client, power
    // cut): cancelling here forgets it; the partial files stay the
    // store's, so resuming later still works from the store itself.
    if (e.action === 'cancel' && d.remembered) {
      const ok = await confirmDialog({ title: t('Forget this download?'), message: 'It leaves this list. What was downloaded stays on the PC, and the store can still resume it.', confirmLabel: 'Forget', cancelLabel: 'Keep' });
      if (ok) forgetDownload(d.appid);
      return;
    }
    // Epic gives other programs no way to pause its downloads, so
    // pausing one opens Epic. Cancelling goes through Epic's local
    // Install API when it named the operation (d.epicOp), below.
    if (epicLauncherOf(d) && (e.action === 'pause' || !d.epicOp)) {
      const ok = await confirmDialog({
        title: t('Pause in Epic'),
        message: 'Epic downloads can only be paused in the Epic Games Launcher itself. Open it now?',
        confirmLabel: 'Open Epic Games Launcher',
        cancelLabel: 'Cancel',
      });
      if (ok) api.downloadsOpenEpic();
      return;
    }
    if (e.action === 'pause') return controlDownload(d, 'pause');
    // Cancelling an install deletes the partial download, so it always
    // asks first; cancelling an update keeps the game and its bytes.
    const ok = epicLauncherOf(d)
      ? await confirmDialog({ title: t('Cancel the download of {name}?', { name: d.name }), message: 'Epic keeps what has been downloaded so far, so it can resume later.', confirmLabel: 'Cancel Download', cancelLabel: 'Keep Downloading' })
      : d.install
      ? await confirmDialog({ title: t('Cancel the download of {name}?', { name: d.name }), message: 'What has been downloaded so far is deleted.', confirmLabel: 'Cancel Download', cancelLabel: 'Keep Downloading', danger: true })
      : await confirmDialog({ title: t('Cancel the update of {name}?', { name: d.name }), message: 'The game stays installed. The update can be downloaded again later.', confirmLabel: 'Cancel Update', cancelLabel: 'Keep Downloading' });
    if (ok) controlDownload(d, 'cancel');
  }

  press(e) {
    if (!e) return;
    if (e.kind === 'btn') this.pressButton(e);
    else this.rowMenu(e.d, e.el);
  }

  async rowMenu(d0, anchor) {
    const d = (state.downloads.items || []).find((x) => x.appid === d0.appid) || d0;
    const g = d.gameId ? findGame(d.gameId) : null;
    const epicLauncher = epicLauncherOf(d);
    const controllable = !epicLauncher;
    const busy = busyOf(d);
    await optionsMenu({
      title: d.name,
      anchor,
      items: [
        d.status === 'paused' || d.status === 'error' ? { label: d.status === 'error' ? 'Try Again' : 'Resume Download', icon: 'download', run: () => g && startUpdate(g) } : null,
        controllable && busy ? { label: 'Pause', icon: 'pause', run: () => controlDownload(d, 'pause') } : null,
        controllable && d.status !== 'available'
          ? {
              label: d.install ? 'Cancel Download' : 'Cancel Update',
              icon: 'close',
              run: () => this.pressButton({ d, action: 'cancel' }),
            }
          : null,
        epicLauncher && busy
          ? {
              label: 'Pause in Epic',
              icon: 'external',
              run: () => this.pressButton({ d, action: 'pause' }),
            }
          : null,
        epicLauncher && d.epicOp && d.status !== 'available'
          ? {
              label: d.install ? 'Cancel Download' : 'Cancel Update',
              icon: 'close',
              run: () => this.pressButton({ d, action: 'cancel' }),
            }
          : null,
        g ? { label: 'Go to Game', icon: 'gamepad', run: () => this.router.open('hub', { id: g.id }) } : null,
        d.xbox
          ? { label: 'Open in the Xbox App', icon: 'external', run: () => api.downloadsOpenXbox(d.appid) }
          : d.legendary
          ? null
          : epicLauncher
            ? { label: 'Open Epic Games Launcher', icon: 'external', run: () => api.downloadsOpenEpic() }
            : { label: 'Open Steam Downloads', icon: 'steam', run: () => api.downloadsOpenSteam() },
      ].filter(Boolean),
    });
  }

  handle(action) {
    if (this.zone === 'nav') {
      // The sections are horizontal tabs under the title now.
      if (action === 'left' || action === 'right') {
        if (this.navNav.move(action === 'left' ? -1 : 1)) {
          sfx.move();
          this.setSection(SECTIONS[this.navNav.index].id);
        } else sfx.bump();
      } else if (action === 'down' || action === 'confirm') {
        if (this.listNav.els.length) this.setZone('list');
        else sfx.bump();
      } else if (action === 'up') sfx.bump();
      else return false;
      return true;
    }
    const e = this.entries[this.listNav.index];
    switch (action) {
      case 'up':
      case 'down':
        if (this.listNav.move(action === 'up' ? -1 : 1)) sfx.move();
        else sfx.bump();
        return true;
      case 'left':
        // From a round button, left goes back to its card; from anywhere
        // else, to the sections.
        if (e && e.kind === 'btn') {
          const i = this.entries.findIndex((x) => x.kind === 'card');
          if (i >= 0) this.listNav.set(i);
          sfx.move();
        } else this.setZone('nav');
        return true;
      case 'right': {
        const next = this.entries[this.listNav.index + 1];
        if (e && e.kind === 'card' && next && next.kind === 'btn') {
          this.listNav.move(1);
          sfx.move();
        } else sfx.bump();
        return true;
      }
      case 'confirm':
        this.press(e);
        return true;
      case 'options':
        if (e) this.rowMenu(e.d, e.el);
        return true;
      case 'back':
        sfx.back();
        this.setZone('nav');
        return true;
    }
    return false;
  }

  show(params = {}) {
    this.active = true;
    if (params.section) this.section = params.section;
    this.zone = listFor(this.section).length ? 'list' : 'nav';
    this.navNav.set(Math.max(0, SECTIONS.findIndex((s) => s.id === this.section)), { silent: true });
    this.listNav = new FocusList([]);
    this.render();
    if (params.appid) {
      const i = this.entries.findIndex((e) => e.kind !== 'btn' && e.d.appid === String(params.appid));
      if (i >= 0) this.listNav.set(i, { silent: true });
      this.applyZone();
    }
    // Free space per drive, like Epic's storage block. Read once per
    // visit; nothing polls while the screen is closed.
    api.storageInfo?.().then((st) => {
      if (!this.active) return;
      this.drives = (st && st.drives) || [];
      this.paintStorage();
    }).catch(() => {});
  }

  hide() {
    this.active = false;
  }
}
