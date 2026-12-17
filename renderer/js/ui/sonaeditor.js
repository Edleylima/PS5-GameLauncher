// The avatar editor (V39, organised V40): dress the figure with the live
// 360sona runtime — clothes, face and body in three tabs, each with its
// subcategories — navigable by controller, in the launcher's language.
// Dressing needs the internet (the items stream from 360sona); saving
// keeps the manifest in settings and exports the GLB model to this PC,
// so Home shows the saved avatar offline afterwards. Only the big figure
// is on screen (the little spin preview is gone); X waves and Y plays on
// him. Powered by 360sona (credit in Settings).
//
// Navigation is one step per press: held-direction repeats are ignored
// here, Down in the item grid is the next row in the same column, and
// L1/R1 walks the subcategories of the open tab.

import { state, setSetting, pushNotification } from '../state.js';
import { h } from '../util.js';
import { t, language } from '../i18n.js';
import { sfx } from '../sound.js';
import { mountOverlay } from './overlay.js';
import { SonaFrame, SONA_TABS, sectionsForTab, itemFitsBody, wardrobeGender, isManifest } from './sona.js';
import { saveAvatarModel } from './sonahost.js';
import { translateAvatarItemName, translateAvatarItemNames } from './sonatranslate.js';

const PAGE = 40;
// The Body tab's own rows (not wardrobe sections).
const BODY_ROWS = [
  { id: 'gender', label: 'Body' },
  { id: 'weight', label: 'Weight' },
  { id: 'height', label: 'Height' },
  { id: 'colours', label: 'Colours' },
];
const isBodyRow = (id) => BODY_ROWS.some((r) => r.id === id);

export function openAvatarEditor() {
  const stage = h('div', { class: 'sona-frame' });
  const tabsEl = h('div', { class: 'sona-ed-tabs' });
  const catsEl = h('div', { class: 'sona-ed-cats' });
  const itemsEl = h('div', { class: 'sona-ed-items' });
  const msgEl = h('div', { class: 'sona-ed-msg', text: t('Loading your avatar…') });
  const saveBtn = h('button', { class: 'sona-ed-btn primary', text: t('Save and Exit') });
  const cancelBtn = h('button', { class: 'sona-ed-btn', text: t('Cancel') });
  const el = h(
    'div',
    { class: 'sona-editor' },
    h(
      'div',
      { class: 'sona-ed-stage' },
      h('div', { class: 'sona-ed-title', text: t('Avatar') }),
      stage,
      h('div', { class: 'sona-ed-hint', text: t('X wave · Y play · L1 / R1 changes section') })
    ),
    h('div', { class: 'sona-ed-panel' }, tabsEl, catsEl, msgEl, itemsEl, h('div', { class: 'sona-ed-foot' }, cancelBtn, saveBtn))
  );

  const frame = new SonaFrame(stage);
  let worn = new Set();
  let figure = { gender: 1, weight: 0, height: 0, colours: [] };
  let tab = 'clothes';
  let section = 'shirt';
  let items = [];
  let rawOffset = 0; // wardrobe rows fetched, before the body filter
  let rawTotal = 0;
  let zone = 'cats'; // tabs | cats | items | foot
  let tabIdx = 0;
  let catIdx = 0;
  let itemIdx = 0;
  let footIdx = 1;
  let busy = false;
  let closed = false;
  let loadSeq = 0;
  let pickTimer = null;
  const thumbs = new Map();
  // Each thumbnail is a few hundred KB from 360sona; four at a time keeps
  // the grid filling without flooding his connection or the CPU.
  let thumbActive = 0;
  const thumbQueue = [];
  function pumpThumbs() {
    while (thumbActive < 4 && thumbQueue.length) {
      const job = thumbQueue.shift();
      thumbActive++;
      job().finally(() => {
        thumbActive--;
        pumpThumbs();
      });
    }
  }

  const ctl = mountOverlay(el, (action, meta) => handle(action, meta), {
    closeDelay: 360,
    onClose: () => {
      closed = true;
      clearTimeout(pickTimer);
      frame.destroy();
      for (const u of thumbs.values()) URL.revokeObjectURL(u);
    },
  });

  /** The subcategories of the open tab for the chosen body. */
  function currentCats() {
    return tab === 'body' ? BODY_ROWS : sectionsForTab(tab, figure.gender);
  }

  function focusables() {
    if (zone === 'tabs') return [...tabsEl.children];
    if (zone === 'cats') return [...catsEl.children];
    if (zone === 'items') return [...itemsEl.querySelectorAll('button')];
    return [cancelBtn, saveBtn];
  }
  function paintFocus() {
    for (const e of el.querySelectorAll('.focused')) e.classList.remove('focused');
    const list = focusables();
    const idx = zone === 'tabs' ? tabIdx : zone === 'cats' ? catIdx : zone === 'items' ? itemIdx : footIdx;
    const target = list[Math.max(0, Math.min(idx, list.length - 1))];
    if (target) {
      target.classList.add('focused');
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function renderTabs() {
    tabsEl.replaceChildren(
      ...SONA_TABS.map((tb, i) =>
        h('button', {
          class: `sona-ed-tab${tb.id === tab ? ' sel' : ''}`,
          text: t(tb.label),
          onclick: () => {
            zone = 'tabs';
            tabIdx = i;
            pickTab(tb.id);
          },
        })
      )
    );
    paintFocus();
  }

  function renderCats() {
    catsEl.replaceChildren(
      ...currentCats().map((s, i) =>
        h('button', {
          class: `sona-ed-cat${s.id === section ? ' sel' : ''}`,
          text: t(s.label),
          onclick: () => {
            zone = 'cats';
            catIdx = i;
            pickSection(s.id);
          },
        })
      )
    );
    paintFocus();
  }

  function thumb(id, img) {
    if (thumbs.has(id)) {
      img.src = thumbs.get(id);
      return;
    }
    thumbQueue.push(async () => {
      if (closed || thumbs.has(id)) {
        if (thumbs.has(id)) img.src = thumbs.get(id);
        return;
      }
      try {
        const r = await frame.call('thumb', { id }, 20000);
        const blob = r && (r.blob instanceof Blob ? r.blob : r.image ? new Blob([r.image], { type: r.mime || 'image/webp' }) : null);
        if (blob instanceof Blob && !closed) {
          const url = URL.createObjectURL(blob);
          thumbs.set(id, url);
          img.src = url;
        }
      } catch {}
    });
    pumpThumbs();
  }

  function renderItems() {
    if (isBodyRow(section)) return renderBody();
    itemsEl.classList.remove('list');
    itemsEl.replaceChildren(
      ...items.map((it, i) => {
        const img = h('img', { alt: '', loading: 'lazy' });
        const btn = h(
          'button',
          {
            class: `sona-ed-item${worn.has(it.id) ? ' worn' : ''}`,
            onclick: () => {
              zone = 'items';
              itemIdx = i;
              wear(it);
            },
          },
          img,
          h('span', {}, h('div', { class: 'nm', 'data-item-name': it.name || '', text: translateAvatarItemName(it.name, language()) || t('Item') }), it.game ? h('div', { class: 'src', text: it.game }) : null)
        );
        thumb(it.id, img);
        return btn;
      })
    );
    const more = rawOffset < rawTotal;
    msgEl.textContent = items.length ? t('{n} items', { n: more ? `${items.length}+` : items.length }) : t('Nothing here.');
    paintFocus();
    // Names the dictionary could not finish: one online batch, cached on
    // this PC, swapped in place without touching focus or thumbnails.
    const shownSection = section;
    translateAvatarItemNames(items.map((it) => it.name), language()).then((names) => {
      if (closed || section !== shownSection) return;
      for (const el of itemsEl.querySelectorAll('[data-item-name]')) {
        const pt = names.get(el.dataset.itemName);
        if (pt) el.textContent = pt;
      }
    });
  }

  function renderBody() {
    itemsEl.classList.add('list');
    const rows = [];
    if (section === 'gender') {
      for (const [g, label] of [[1, 'Male'], [2, 'Female']]) {
        rows.push(
          h('button', { class: `sona-ed-row${figure.gender === g ? ' worn' : ''}`, onclick: () => setGender(g) }, h('span', { text: t(label) }), figure.gender === g ? h('span', { text: '✓' }) : null)
        );
      }
      msgEl.textContent = t('Body');
    } else if (section === 'weight' || section === 'height') {
      const v = section === 'weight' ? figure.weight : figure.height;
      for (const [label, delta] of [['−', -0.2], ['+', 0.2]]) {
        rows.push(h('button', { class: 'sona-ed-row', onclick: () => setShape(section, delta) }, h('span', { text: `${t(section === 'weight' ? 'Weight' : 'Height')} ${label}` })));
      }
      msgEl.textContent = `${t(section === 'weight' ? 'Weight' : 'Height')}: ${Math.round(((v || 0) + 1) * 50)}%`;
    } else if (section === 'colours') {
      msgEl.textContent = t('Colours');
      for (const slot of figure.colours || []) {
        rows.push(h('div', { class: 'sona-ed-msg', text: t(slot.slot) }));
        const sw = h('div', { class: 'sona-ed-swatches' });
        for (const hex of slot.swatches || []) {
          sw.append(
            h('button', {
              class: 'sona-ed-swatch',
              style: { background: hex },
              title: hex,
              onclick: () => setColour(slot.slot, hex),
            })
          );
        }
        rows.push(sw);
      }
    }
    itemsEl.replaceChildren(...rows);
    paintFocus();
  }

  async function refreshFigure(r) {
    if (r && Array.isArray(r.worn)) {
      worn = new Set(r.worn.map((w) => w.id));
      figure = { gender: r.gender || figure.gender, weight: r.weight ?? figure.weight, height: r.height ?? figure.height, colours: figure.colours };
    }
  }

  function pickTab(id) {
    clearTimeout(pickTimer);
    tab = id;
    tabIdx = SONA_TABS.findIndex((tb) => tb.id === id);
    const cats = currentCats();
    catIdx = 0;
    renderTabs();
    if (cats.length) pickSection(cats[0].id);
    else renderCats();
  }

  /**
   * Fetch wardrobe rows until PAGE items that fit the chosen body are in
   * hand (or the wardrobe runs out). The gender word goes with the call —
   * the HTTP wardrobe documents it; the runtime's field list does not, so
   * rows are also filtered here by their own gender field, and rows that
   * say nothing are kept rather than guessed away.
   */
  async function fetchFiltered(id, seq, want) {
    let guard = 0;
    while (items.length < want && rawOffset < rawTotal && guard++ < 8) {
      let r;
      try {
        r = await frame.call('wardrobe', { section: id, gender: wardrobeGender(figure.gender), offset: rawOffset, limit: PAGE });
      } catch {
        // A runtime that rejects the undocumented gender field still
        // answers the plain call; the client filter below does the rest.
        r = await frame.call('wardrobe', { section: id, offset: rawOffset, limit: PAGE });
      }
      if (closed || seq !== loadSeq) return false;
      const raw = r.items || [];
      rawTotal = typeof r.total === 'number' ? r.total : rawOffset + raw.length;
      rawOffset += raw.length;
      if (!raw.length) break;
      items = items.concat(raw.filter((it) => itemFitsBody(it, figure.gender)));
    }
    return true;
  }

  async function pickSection(id) {
    clearTimeout(pickTimer);
    const seq = ++loadSeq;
    section = id;
    itemIdx = 0;
    const cats = currentCats();
    const ci = cats.findIndex((s) => s.id === id);
    if (ci >= 0) catIdx = ci;
    renderTabs();
    renderCats();
    if (isBodyRow(id)) {
      if (id === 'colours' && !(figure.colours || []).length) {
        try {
          const r = await frame.call('colours');
          figure.colours = r.slots || [];
        } catch {}
      }
      if (!closed && seq === loadSeq) renderBody();
      return;
    }
    msgEl.textContent = t('Loading…');
    itemsEl.replaceChildren();
    items = [];
    rawOffset = 0;
    rawTotal = Infinity;
    try {
      if (await fetchFiltered(id, seq, PAGE)) renderItems();
    } catch {
      if (!closed && seq === loadSeq) msgEl.textContent = t('The avatar wardrobe needs the internet. Check the connection and try again.');
    }
  }

  async function moreItems() {
    if (busy || isBodyRow(section) || rawOffset >= rawTotal) return;
    busy = true;
    const seq = loadSeq;
    try {
      if (await fetchFiltered(section, seq, items.length + PAGE)) renderItems();
    } catch {} finally {
      busy = false;
    }
  }

  async function wear(it) {
    if (busy) return;
    busy = true;
    try {
      const r = worn.has(it.id) ? await frame.call('remove', { id: it.id }) : await frame.call('wear', { id: it.id });
      await refreshFigure(r);
      sfx.select();
      renderItems();
    } catch {
      sfx.error();
    } finally {
      busy = false;
    }
  }
  async function setGender(g) {
    if (g === figure.gender) return;
    try {
      await refreshFigure(await frame.call('gender', { gender: g }));
      figure.gender = g;
      sfx.select();
      // Subcategories of one body only (beards) appear/disappear, and the
      // open list reloads filtered for the new body.
      renderTabs();
      renderCats();
      if (isBodyRow(section)) renderBody();
      else pickSection(section);
    } catch {}
  }
  async function setShape(which, delta) {
    const weight = Math.max(-1, Math.min(1, (figure.weight || 0) + (which === 'weight' ? delta : 0)));
    const height = Math.max(-1, Math.min(1, (figure.height || 0) + (which === 'height' ? delta : 0)));
    try {
      await refreshFigure(await frame.call('shape', { weight, height }));
      figure.weight = weight;
      figure.height = height;
      renderBody();
    } catch {}
  }
  async function setColour(slot, hex) {
    try {
      await refreshFigure(await frame.call('colour', { slot, value: hex }));
      sfx.select();
    } catch {}
  }

  async function save() {
    if (busy) return;
    busy = true;
    saveBtn.textContent = t('Saving…');
    try {
      const r = await frame.call('manifest');
      const manifest = r && r.manifest;
      if (!isManifest(manifest)) throw new Error('no manifest');
      await setSetting('avatarManifest', manifest);
      await setSetting('avatar3d', true);
      // The offline copy: exported now, while the editor is online, so
      // Home keeps showing this exact figure with no connection.
      const ok = await saveAvatarModel(frame, manifest);
      pushNotification({
        title: t('Avatar saved'),
        body: ok ? t('It stands on Home now, even without internet.') : t('It stands on Home now. The offline copy could not be made this time.'),
        icon: 'info',
        kind: 'system',
      });
      ctl.close();
    } catch {
      sfx.error();
      saveBtn.textContent = t('Save and Exit');
      msgEl.textContent = t('Saving needs the internet. Check the connection and try again.');
    } finally {
      busy = false;
    }
  }

  saveBtn.addEventListener('click', save);
  cancelBtn.addEventListener('click', () => ctl.close());

  /** Columns of the item area as drawn: grid 2, body rows 1, swatches 6. */
  function itemCols() {
    if (section === 'colours') return 6;
    return isBodyRow(section) ? 1 : 2;
  }

  function handle(action, meta) {
    // One step per press: a held direction repeats (browser, helper and
    // keyboard all send repeats) and used to skip several items at once.
    if (meta && meta.repeat) return true;
    if (action === 'x' || action === 'y') {
      // Gestures on the big figure, through its play call.
      frame.play(action === 'x' ? 'Hello there!' : 'Applause').catch(() => {});
      return true;
    }
    if (action === 'l2' || action === 'r2') {
      // No little preview to spin any more, and the live frame has no
      // turn call to spin the big figure with (mouse drag still can).
      sfx.bump();
      return true;
    }
    if (action === 'back') {
      if (zone === 'items' || zone === 'foot') zone = 'cats';
      else if (zone === 'cats') zone = 'tabs';
      else ctl.close();
      paintFocus();
      return true;
    }
    if (action === 'l1' || action === 'r1') {
      // Walk the subcategories of the open tab, wrapping round.
      const cats = currentCats();
      if (!cats.length) return true;
      const i = cats.findIndex((s) => s.id === section);
      const next = cats[(i + (action === 'r1' ? 1 : -1) + cats.length) % cats.length];
      zone = 'cats';
      sfx.move();
      pickSection(next.id);
      return true;
    }
    if (action === 'left' || action === 'right') {
      const d = action === 'right' ? 1 : -1;
      if (zone === 'tabs') {
        const next = Math.max(0, Math.min(SONA_TABS.length - 1, tabIdx + d));
        if (next !== tabIdx) {
          tabIdx = next;
          sfx.move();
          pickTab(SONA_TABS[next].id);
          zone = 'tabs';
          paintFocus();
        } else sfx.bump();
      } else if (zone === 'cats') {
        const cats = currentCats();
        const next = Math.max(0, Math.min(cats.length - 1, catIdx + d));
        if (next !== catIdx) {
          catIdx = next;
          sfx.move();
          paintFocus();
          // Moving onto a subcategory opens it, after a beat so walking
          // across several chips loads only the one he stops on.
          clearTimeout(pickTimer);
          const id = cats[next].id;
          pickTimer = setTimeout(() => !closed && pickSection(id), 280);
        } else sfx.bump();
      } else if (zone === 'items') {
        const n = focusables().length;
        const next = Math.max(0, Math.min(n - 1, itemIdx + d));
        if (next !== itemIdx) {
          itemIdx = next;
          sfx.move();
          paintFocus();
        } else sfx.bump();
      } else {
        footIdx = Math.max(0, Math.min(1, footIdx + d));
        sfx.move();
        paintFocus();
      }
      return true;
    }
    if (action === 'up' || action === 'down') {
      const d = action === 'down' ? 1 : -1;
      if (zone === 'tabs') {
        if (d > 0) zone = 'cats';
        else sfx.bump();
      } else if (zone === 'cats') {
        zone = d > 0 ? 'items' : 'tabs';
      } else if (zone === 'foot') {
        if (d < 0) {
          zone = 'items';
          itemIdx = Math.max(0, focusables().length - 1);
        } else sfx.bump();
      } else {
        // Items: Down is the next row, same column — one row per press.
        const cols = itemCols();
        const n = focusables().length;
        const next = itemIdx + d * cols;
        if (next < 0) zone = 'cats';
        else if (next >= n) {
          if (itemIdx >= n - cols) zone = 'foot';
          else itemIdx = n - 1;
        } else itemIdx = next;
        if (zone === 'items' && itemIdx >= n - 4) moreItems();
        sfx.move();
      }
      paintFocus();
      return true;
    }
    if (action === 'confirm') {
      const list = focusables();
      const idx = zone === 'tabs' ? tabIdx : zone === 'cats' ? catIdx : zone === 'items' ? itemIdx : footIdx;
      const target = list[idx];
      if (target) target.click();
      return true;
    }
    return true;
  }

  (async () => {
    renderTabs();
    renderCats();
    try {
      const manifest = isManifest(state.settings.avatarManifest) ? state.settings.avatarManifest : null;
      await frame.show(manifest, { clip: 'idle' });
      // Mouse drag can spin the big figure; the controller cannot (the
      // runtime has no turn call), so no preview stands in for it.
      await frame.call('drag', { value: true }).catch(() => frame.call('drag', { drag: true }).catch(() => {}));
      await refreshFigure(await frame.call('worn'));
      msgEl.textContent = '';
      await pickSection(section);
    } catch {
      if (!closed) msgEl.textContent = t('The avatar editor needs the internet. Check the connection and try again.');
    }
  })();

  return ctl;
}
