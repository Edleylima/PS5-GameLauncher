// Uses the Sound Themes browser's panel, tabs, cards and focus navigation.
import { h, escapeHtml } from '../util.js';
import { icon } from '../icons.js';
import { api, pushNotification, state, setSetting } from '../state.js';
import { sfx } from '../sound.js';
import { mouseActive } from '../input.js';
import { t } from '../i18n.js';
import { mountOverlay, FocusList } from './overlay.js';
import { optionsMenu, textDialog, screenshotViewer } from './dialogs.js';
import { renderHints } from './glyphs.js';
import { matchesResolution, resolutionLabel, resolutionOptions, nearestFallbacks, displaySize } from './sgdbfilter.js';

const COLS = 4;
const KINDS = [
  { value: 'grid', label: 'Tiles' },
  { value: 'capsule', label: 'Covers' },
  { value: 'hero', label: 'Backgrounds' },
  { value: 'logo', label: 'Logos' },
];

/**
 * The artwork picker for a game. With { background: true } the same grid
 * picks background art for the theme/Home background instead
 * (ui/themebackground.js): heroes and wide grids of every size, game is
 * just { name } to search by, and it resolves with { url, name } of the
 * last picture applied, { back: true } when Back steps out of the game
 * list (the caller reopens its menu), or null when none was applied.
 * Back inside the grid steps back to the game list, never closing all.
 */
export async function steamGridDBPicker(game, { background = false } = {}) {
  const initial = await chooseSteamGridDBGame(game.name);
  if (!initial || initial.back) return background ? { back: true } : null;
  const kinds = background ? [{ value: 'background', label: 'Backgrounds' }] : KINDS;
  return new Promise(resolve => {
    let term = game.name, selected = initial, kind = background ? 'background' : 'grid';
    let page = 0, items = [], allItems = [], loading = false, exhausted = false, error = '';
    // Resolution filter (V7.1): remembered across opens, every tab and
    // the wallpaper surface (same picker). Counts are the loaded
    // results; more pages load while a filter shows too few.
    const tv = displaySize();
    let resFilter = state.settings.sgdbResolutionFilter || 'all';
    let generation = 0, busyId = null, editing = false, result = null;
    const applied = new Map();
    let nav = new FocusList([], { onChange: reveal });
    let navActions = []; // one-press fallbacks in the empty state
    const tabs = kinds.map(k => h('button', { class: 'ss-tab', text: t(k.label), onclick: () => switchTab(k.value) }));
    const status = h('div', { class: 'ss-status', role: 'status', 'aria-live': 'polite' });
    const grid = h('div', { class: 'ss-grid' });
    const scroller = h('div', { class: 'ss-scroll' }, grid);
    const hints = h('div', { class: 'ss-hints' });
    renderHints(hints, background ? [['confirm', 'Select'], ['x', 'Search'], ['y', 'Resolution'], ['back', 'Back']] : [['confirm', 'Select'], ['x', 'Search'], ['y', 'Resolution'], [['l1', 'r1'], 'Switch Tabs'], ['back', 'Close']]);
    const filterBtn = h('button', { class: 'ss-tab sgdb-filter', onclick: () => askResolution() });
    const retry = h('button', { class: 'ss-tab', text: t('Retry'), onclick: () => load(!items.length) });
    const root = h('div', { class: 'overlay sound-store sgdb-store' },
      h('div', { class: 'ss-panel', role: 'dialog', 'aria-label': 'SteamGridDB' },
        h('div', { class: 'ss-head' }, h('div', { class: 'ss-title', text: 'SteamGridDB' }),
          h('div', { class: 'ss-tabs' }, ...tabs, filterBtn), status),
        scroller,
        h('div', { class: 'ss-foot' },
          h('div', { class: 'ss-credit', text: t('Artwork from the SteamGridDB community.') }),
          retry, hints)));
    const ctl = mountOverlay(root, action => {
      if (action === 'back' && background && busyId === null && !editing) stepBack();
      else if (action === 'back') close();
      else if (busyId !== null || editing) return true;
      else if (action === 'left' || action === 'right') {
        nav.move(action === 'left' ? -1 : 1) ? sfx.move() : sfx.bump();
      } else if (action === 'up' || action === 'down') {
        const to = nav.index + (action === 'up' ? -COLS : COLS);
        if (to >= 0 && to < nav.els.length && nav.set(to)) sfx.move();
        else if (action === 'down' && nav.index < nav.els.length - 1 && nav.set(nav.els.length - 1)) sfx.move();
        else { if (action === 'down') more(); sfx.bump(); }
      } else if (action === 'confirm') {
        if (!items.length && error) load(true);
        else choose(nav.index);
      } else if (action === 'x') askSearch();
      else if (action === 'y') askResolution();
      else if (action === 'options' && error) load(!items.length);
      else if (action === 'l1' || action === 'r1') {
        const at = kinds.findIndex(k => k.value === kind);
        switchTab(kinds[(at + (action === 'l1' ? -1 : 1) + kinds.length) % kinds.length].value);
      }
      return true;
    }, { closeDelay: 320, onClose: () => { generation++; resolve(result); } });
    scroller.addEventListener('scroll', () => {
      if (scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 300) more();
    });

    function close() { if (busyId === null && !editing) { sfx.back(); ctl.close(); } }
    // One step back: grid -> game list -> (Back there) out to the caller's
    // Home Background menu, keeping any picture already applied.
    async function stepBack() {
      if (busyId !== null || editing || ctl.closed) return;
      sfx.back();
      editing = true;
      try {
        const choice = await chooseSteamGridDBGame(term);
        if (ctl.closed) return;
        if (!choice || choice.back) { result = result || { back: true }; ctl.close(); return; }
        selected = choice; term = choice.name; load(true);
      } finally { editing = false; }
    }
    function errorText(e) { return t(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
    function reveal(el) {
      if (!el) return;
      const box = scroller.getBoundingClientRect(), r = el.getBoundingClientRect();
      const top = r.top - box.top + scroller.scrollTop, bottom = top + r.height, pad = 28;
      if (nav.index < COLS) scroller.scrollTo({ top: 0, behavior: 'smooth' });
      else if (top < scroller.scrollTop + pad) scroller.scrollTo({ top: top - pad, behavior: 'smooth' });
      else if (bottom > scroller.scrollTop + scroller.clientHeight - pad) scroller.scrollTo({ top: bottom - scroller.clientHeight + pad, behavior: 'smooth' });
      if (nav.index >= items.length - COLS * 2) more();
    }
    function updateStatus() {
      tabs.forEach((b, i) => {
        b.classList.toggle('active', kinds[i].value === kind);
        b.setAttribute('aria-pressed', String(kinds[i].value === kind));
      });
      filterBtn.textContent = `${t('Resolution')}: ${t(resolutionLabel(resFilter, tv))}`;
      filterBtn.classList.toggle('active', resFilter !== 'all');
      status.textContent = error || (loading ? t('Loading…') : selected ? `${selected.name} · ${items.length}/${allItems.length}` : `${t('Choose a game')} · ${term}`);
      retry.hidden = !error;
    }
    function card(it, i) {
      const image = h('div', { class: 'ss-img' });
      if (selected) {
        const img = h('img', { src: it.thumb, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
        img.addEventListener('error', () => { img.hidden = true; image.append(h('span', { html: icon('image') })); });
        image.append(img);
      } else image.append(h('span', { html: icon('gamepad') }));
      const el = h('button', { class: 'ss-card fx' }, image,
        h('div', { class: 'ss-name', text: selected ? it.author : it.name }),
        h('div', { class: 'ss-meta' }, h('span', { text: selected ? `${it.width} × ${it.height}` : t('Browse artwork') })));
      if (busyId === it.id) el.append(h('span', { class: 'ss-tag busy', text: t('Downloading…') }));
      else if (selected && applied.get(kind) === it.id) el.append(h('span', { class: 'ss-tag on', text: t('In Use') }));
      el.addEventListener('mouseenter', () => { if (mouseActive() && busyId === null && !editing) nav.set(i); });
      el.addEventListener('click', () => { if (busyId === null && !editing) { nav.set(i); choose(i); } });
      return el;
    }
    function render(keep = false) {
      const index = keep ? nav.index : 0;
      items = allItems.filter((it) => matchesResolution(it, resFilter, tv));
      grid.replaceChildren();
      grid.dataset.kind = selected ? kind : 'games';
      const els = items.map((it, i) => card(it, i));
      navActions = items.map(() => null);
      grid.append(...els);
      if (!loading && !items.length && selected && resFilter !== 'all' && allItems.length && !error) {
        // Honest empty state naming the filter, with one-press
        // fallbacks: nearest same-aspect/larger sizes, then Todas.
        grid.append(h('div', { class: 'ss-empty', text: t('No {filter} artwork for this game.', { filter: t(resolutionLabel(resFilter, tv)) }) }));
        const fallbacks = [...nearestFallbacks(allItems, resFilter, tv),
          { id: 'all', label: 'All Resolutions', count: allItems.length }];
        fallbacks.forEach((f) => {
          const apply = () => {
            resFilter = f.id;
            setSetting('sgdbResolutionFilter', resFilter).catch(() => {});
            scroller.scrollTop = 0;
            render();
            fillFiltered();
          };
          const el = h('button', { class: 'ss-card fx sgdb-fallback' },
            h('div', { class: 'ss-img', html: icon('image') }),
            h('div', { class: 'ss-name', text: t(f.label) }),
            h('div', { class: 'ss-meta' }, h('span', { text: t('{n} images', { n: f.count }) })));
          const i = els.length;
          el.addEventListener('mouseenter', () => { if (mouseActive() && busyId === null && !editing) nav.set(i); });
          el.addEventListener('click', () => { if (busyId === null && !editing) apply(); });
          els.push(el);
          navActions.push(apply);
          grid.append(el);
        });
      } else if (!loading && !items.length) {
        grid.append(h('div', { class: 'ss-empty', text: error || t(selected ? 'No artwork found.' : 'No games found. Try another name.') }));
      }
      nav.blur();
      nav = new FocusList(els, { index: Math.min(Math.max(0, index), Math.max(0, els.length - 1)), onChange: reveal });
      updateStatus();
    }
    async function askResolution() {
      if (busyId !== null || editing || ctl.closed || !selected) return;
      editing = true;
      try {
        // Counts must not lie: load the remaining pages (bounded)
        // before counting, so a size is not judged on page one.
        while (!exhausted && !ctl.closed && page < 9 && !error) {
          const before = allItems.length;
          await load(false);
          if (allItems.length === before) break;
        }
        if (ctl.closed) return;
        const plus = exhausted ? '' : '+';
        await optionsMenu({ title: 'Resolution', anchor: filterBtn, items: resolutionOptions(allItems, tv).map((o) => ({
          label: `${t(o.label)} (${o.count}${plus})`,
          icon: o.id === resFilter ? 'check' : 'image',
          run: () => {
            resFilter = o.id;
            setSetting('sgdbResolutionFilter', resFilter).catch(() => {});
            scroller.scrollTop = 0;
            render();
            fillFiltered();
          },
        })) });
      } finally { editing = false; fillFiltered(); }
    }
    // A filter showing too few keeps loading pages (bounded) so an
    // exact size is not judged on the first page alone.
    let fillPages = 0;
    function fillFiltered() {
      if (resFilter === 'all' || exhausted || loading || items.length >= 24 || fillPages >= 6) return;
      fillPages++;
      more();
    }
    async function load(reset) {
      if (ctl.closed || busyId !== null || (!reset && (loading || exhausted || !selected))) return;
      const token = reset ? ++generation : generation;
      const nextPage = reset ? 0 : page + 1;
      loading = true; error = '';
      if (reset) { allItems = []; items = []; fillPages = 0; exhausted = false; scroller.scrollTop = 0; render(); }
      else updateStatus();
      try {
        const result = selected ? await api.sgdbList(selected.id, kind, nextPage) : await api.sgdbSearch(term);
        if (ctl.closed || token !== generation) return;
        const ids = new Set(allItems.map(it => it.id));
        const fresh = result.filter(it => !ids.has(it.id));
        allItems = allItems.concat(fresh); page = nextPage;
        exhausted = !selected || !fresh.length;
        loading = false;
        render(!reset);
        // Backgrounds: keep filling the grid (next pages) until there is
        // plenty to choose from, instead of stopping at a handful.
        if (background && !exhausted && items.length < 48) more();
        else fillFiltered();
      } catch (e) {
        if (ctl.closed || token !== generation) return;
        loading = false; error = errorText(e);
        if (!allItems.length) render(); else updateStatus();
      }
    }
    function more() { if (!error && !editing && busyId === null) load(false); }
    function switchTab(value) {
      if (value === kind || busyId !== null || editing || ctl.closed) return;
      kind = value; sfx.tab();
      if (selected) load(true); else updateStatus();
    }
    async function askSearch() {
      if (busyId !== null || editing || ctl.closed) return;
      editing = true;
      try {
        const choice = await chooseSteamGridDBGame(term);
        if (choice && !choice.back && !ctl.closed) { selected = choice; term = choice.name; load(true); }
      } finally { editing = false; }
    }
    async function choose(i) {
      if (navActions[i]) { sfx.select(); navActions[i](); return; }
      const it = items[i];
      if (!it || busyId !== null || editing || ctl.closed) return;
      sfx.select();
      if (!selected) { selected = it; load(true); return; }
      editing = true;
      const chosenKind = kind;
      const applyItem = async () => {
            busyId = it.id; render(true);
            try {
              if (background) {
                const saved = await api.backgroundFromSgdb(it.id, it.kind || 'hero');
                if (!saved || !saved.url) throw new Error('The artwork could not be downloaded. Please try again.');
                result = { url: saved.url, name: selected.name };
                pushNotification({ title: 'Background updated', body: selected.name, icon: 'image', silent: false });
              } else {
                await api.sgdbApply(game.id, chosenKind, it.id);
                pushNotification({ title: 'Artwork updated', body: game.name, icon: 'image', gameId: game.id, silent: false });
              }
              applied.set(chosenKind, it.id);
            } catch (e) {
              sfx.error();
              pushNotification({ error: true, title: "Can't download artwork", body: errorText(e), icon: 'info', template: 'A', gameId: game.id });
            } finally { busyId = null; if (!ctl.closed) render(true); }
      };
      try {
        await optionsMenu({ title: it.author, anchor: nav.current, items: [
          { label: 'Preview', icon: 'image', run: async () => {
            // Full-screen first: Confirm applies, Back returns to the grid.
            if (await screenshotViewer([{ full: it.url }], 0, { onApply: true })) await applyItem();
          } },
          { label: 'Download and Use', icon: 'download', run: applyItem },
        ] });
      } finally { editing = false; }
    }
    sfx.open(); load(true);
  });
}

/** Use the same dialog and result rows as Find on Steam. */
function chooseSteamGridDBGame(name) {
  return new Promise(resolve => {
    let term = name, generation = 0, editing = false;
    let nav = new FocusList([]);
    const list = h('div', { class: 'match-list' });
    const termEl = h('div', { class: 'match-term' });
    const root = h('div', { class: 'overlay dialog-overlay' },
      h('div', { class: 'dialog match-dialog' },
        h('div', { class: 'dlg-title', text: t('Choose from SteamGridDB') }),
        h('div', { class: 'dlg-msg', text: t('Pick the game that matches this entry to browse its artwork.') }),
        termEl, list));
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    const ctl = mountOverlay(root, action => {
      if (editing) return true;
      if (action === 'up' || action === 'down') {
        nav.move(action === 'up' ? -1 : 1) ? sfx.move() : sfx.bump();
      } else if (action === 'confirm') pick(nav.index);
      else if (action === 'back') { sfx.back(); done({ back: true }); ctl.close(); }
      return true;
    }, { dimApp: true, onClose: () => { generation++; done(null); } });

    async function search() {
      const token = ++generation;
      termEl.innerHTML = `${icon('search')}<span>${escapeHtml(term)}</span>`;
      nav = new FocusList([]);
      list.innerHTML = '<div class="match-loading"><div class="spinner"></div></div>';
      let results = [], error = '';
      try { results = await api.sgdbSearch(term); }
      catch (e) { error = t(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
      if (ctl.closed || token !== generation) return;
      const rows = [
        { kind: 'search', label: 'Search for a different name…', icon: 'search' },
        ...results.map(result => ({ ...result, kind: 'result' })),
        ...(error ? [{ kind: 'retry', label: 'Retry', icon: 'refresh' }] : []),
      ];
      const els = rows.map((row, i) => {
        const el = h('button', {
          class: `match-row fx fx-in ${row.kind}`,
          html: row.kind === 'result'
            ? `<span class="mr-ic">${icon('gamepad')}</span><span class="mr-name">${escapeHtml(row.name)}</span><span class="mr-id">${escapeHtml(String(row.id))}</span>`
            : `<span class="mr-ic">${icon(row.icon)}</span><span class="mr-name">${escapeHtml(t(row.label))}</span>`,
          onmouseenter: () => mouseActive() && !editing && nav.set(i),
          onclick: () => pick(i),
        });
        el._row = row;
        return el;
      });
      list.replaceChildren(...els);
      if (!results.length) list.append(h('div', { class: 'match-empty', text: error || t('No games found. Try another name.') }));
      nav = new FocusList(els, { index: results.length ? 1 : 0,
        onChange: el => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) });
      // Thumbnails only for the first screenful of results: the list can
      // hold 30 games now, and fetching art for all of them up front is
      // exactly the weight a weak processor does not need.
      loadThumbnails(els.filter(el => el._row.kind === 'result').slice(0, 12), token);

    }


    async function loadThumbnails(els, token) {
      const current = () => !ctl.closed && token === generation;
      const steamSearches = new Map();
      const normalize = value => String(value).normalize('NFKC').trim().toLowerCase();
      async function steamImage(row) {
        const key = normalize(row.name);
        if (!steamSearches.has(key)) {
          steamSearches.set(key, api.searchSteam(row.name).catch(() => []));
        }
        const matches = (await steamSearches.get(key)).filter(result => normalize(result.name) === key && result.image);
        // Avoid guessing between distinct Steam games with the same title.
        return matches.length === 1 ? matches[0].image : null;
      }
      async function show(el) {
        const row = el._row;
        async function gridImage() {
          try {
            const art = await api.sgdbList(row.id, 'hero', 0);
            return art[0]?.thumb || art[0]?.url;
          } catch { return null; }
        }
        let url = await steamImage(row);
        if (!current()) return;
        let usingGrid = !url;
        if (!url) url = await gridImage();
        if (!url || !current()) return;
        const placeholder = el.querySelector('.mr-ic');
        const img = h('img', { alt: '', decoding: 'async', referrerpolicy: 'no-referrer' });
        img.addEventListener('load', () => {
          if (current() && placeholder.parentNode === el) placeholder.replaceWith(img);
        });
        img.addEventListener('error', async () => {
          if (usingGrid || !current()) return;
          usingGrid = true;
          const fallback = await gridImage();
          if (fallback && current()) img.src = fallback;
        });
        img.src = url;
      }
      // Keep the chooser usable immediately and limit artwork requests.
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(3, els.length) }, async () => {
        while (current() && next < els.length) await show(els[next++]);
      }));
    }

    async function pick(i) {
      const row = nav.els[i]?._row;
      if (!row || editing || ctl.closed) return;
      sfx.select();
      if (row.kind === 'retry') { search(); return; }
      if (row.kind === 'search') {
        editing = true;
        try {
          const value = await textDialog({ title: 'Search SteamGridDB', value: term });
          if (value?.trim() && !ctl.closed) { term = value.trim(); search(); }
        } finally { editing = false; }
        return;
      }
      done({ id: row.id, name: row.name });
      ctl.close();
    }
    sfx.open();
    search();
  });
}
