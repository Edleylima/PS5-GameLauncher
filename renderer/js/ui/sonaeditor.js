// The avatar editor (V39, organised V40): dress the figure with the live
// 360sona runtime — clothes, face and body in three tabs, each with its
// subcategories — navigable by controller, in the launcher's language.
// Dressing needs the internet (the items stream from 360sona); saving
// keeps the manifest in settings and exports the GLB model to this PC,
// so Home shows the saved avatar offline afterwards. Only the big figure
// is on screen; X waves and Y plays on him. Powered by 360sona (credit
// in Settings).
//
// Navigation is one step per press: held-direction repeats are ignored
// here, Down in the item grid is the next row in the same column, and
// L1/R1 walks the subcategories of the open tab.
//
// Finding a piece (V41): under the subcategories sits a filter row —
// Search (the launcher's on-screen keyboard, live results), All, and
// quick chips derived from the names actually in the section (long
// sleeves, hooded, boots…). Searching or picking a chip reads the whole
// section, not just the first page, and matches the Portuguese name,
// the original name and the game, accents or not.
//
// Turning him round (V41): the live runtime has no turn call, so LT/RT
// exports the look being dressed as a GLB (cached per look) and stands
// that model in the same spot, turned a step per press. Dressing a new
// piece hands the spot straight back to the live figure, who already
// wears it, and exports nothing (V45: the automatic re-export froze
// the animation for seconds); the next LT/RT press is what exports
// the new look, badge up while it prepares. Options likewise hands
// the spot back to the live figure.
// V42 (Edley's ask): the editor opens straight on that big preview —
// the saved model stands up at once, no fixed live figure behind it —
// and the live frame only shows when Options asks for it.

import { state, setSetting, pushNotification } from '../state.js';
import { h } from '../util.js';
import { t, language } from '../i18n.js';
import { sfx } from '../sound.js';
import { mountOverlay } from './overlay.js';
import { createOSK } from './osk.js';
import { SonaFrame, SONA_TABS, sectionsForTab, itemFitsBody, wardrobeGender, isManifest } from './sona.js';
import { saveAvatarModel } from './sonahost.js';
import { OfflineAvatar } from './sonaoffline.js';
import { translateAvatarItemName, translateAvatarItemNames } from './sonatranslate.js';

const PAGE = 40;
// Searching reads the whole section; this caps a runaway wardrobe so a
// search can never turn into thousands of calls. Sections are far
// smaller than this in practice.
const SEARCH_MAX = 1600;
// Filtered results render a page at a time (thumbnails are the heavy
// part); scrolling near the end renders the next page of matches.
const MATCH_PAGE = 80;
// The Body tab's own rows (not wardrobe sections).
const BODY_ROWS = [
  { id: 'gender', label: 'Body' },
  { id: 'weight', label: 'Weight' },
  { id: 'height', label: 'Height' },
  { id: 'colours', label: 'Colours' },
];
const isBodyRow = (id) => BODY_ROWS.some((r) => r.id === id);

/* ------------------------------------------------------------------ */
/* Search helpers (pure: name matching, no DOM)                        */
/* ------------------------------------------------------------------ */

/** Lowercase, accents off, punctuation to spaces: "Tênis" -> "tenis". */
export function sonaNorm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Portuguese search words also look for their English originals, so
// "blusa manga longa" finds "Long sleeve top" even before its name is
// translated, and "camiseta" finds the tees.
const SYNONYMS = {
  blusa: ['blouse', 'top', 'shirt'],
  camisa: ['shirt', 'jersey'],
  camiseta: ['t shirt', 'tee'],
  regata: ['tank top', 'sleeveless'],
  moletom: ['hoodie', 'sweatshirt'],
  jaqueta: ['jacket'],
  casaco: ['coat', 'parka'],
  vestido: ['dress'],
  saia: ['skirt'],
  calca: ['trousers', 'pants'],
  bermuda: ['shorts'],
  tenis: ['sneakers', 'trainers'],
  bota: ['boots'],
  botas: ['boots'],
  sapato: ['shoes'],
  sapatos: ['shoes'],
  chapeu: ['hat'],
  bone: ['cap'],
  gorro: ['beanie'],
  capacete: ['helmet'],
  coroa: ['crown'],
  capuz: ['hood', 'hoodie', 'hooded'],
  manga: ['sleeve'],
  mangas: ['sleeves', 'sleeve'],
  longa: ['long'],
  longo: ['long'],
  curta: ['short'],
  curto: ['short'],
  sem: ['sleeveless'],
  oculos: ['glasses', 'sunglasses', 'shades', 'goggles'],
  sol: ['sun', 'sunglasses'],
  luva: ['gloves'],
  luvas: ['gloves'],
  relogio: ['watch'],
  brinco: ['earring'],
  brincos: ['earrings'],
  anel: ['ring'],
  barba: ['beard'],
  bigode: ['moustache', 'mustache'],
  cabelo: ['hair'],
  fantasia: ['costume'],
  mochila: ['backpack'],
  espada: ['sword'],
  escudo: ['shield'],
  guitarra: ['guitar'],
  mascote: ['pet'],
  couro: ['leather'],
  jeans: ['denim', 'jeans'],
  preto: ['black'],
  preta: ['black'],
  branco: ['white'],
  branca: ['white'],
  vermelho: ['red'],
  vermelha: ['red'],
  azul: ['blue', 'navy'],
  verde: ['green'],
  amarelo: ['yellow'],
  amarela: ['yellow'],
  rosa: ['pink'],
  roxo: ['purple'],
  roxa: ['purple'],
  marrom: ['brown'],
  cinza: ['grey', 'gray'],
  dourado: ['gold', 'golden'],
  dourada: ['gold', 'golden'],
  prateado: ['silver'],
  prateada: ['silver'],
  listrado: ['striped'],
  listrada: ['striped'],
  xadrez: ['checked', 'plaid'],
  camuflado: ['camo', 'camouflage'],
  camuflada: ['camo', 'camouflage'],
};
const STOPWORDS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'com', 'para']);

/**
 * Whether a normalised haystack (Portuguese name + original name +
 * game) matches a typed query: every word must be found, as itself or
 * as its English original, accents or not. Partial words match, so
 * results narrow while he is still typing.
 */
export function sonaQueryMatches(haystack, query) {
  const words = sonaNorm(query).split(' ').filter((w) => w && !STOPWORDS.has(w));
  if (!words.length) return true;
  const hay = ` ${haystack} `;
  return words.every((w) => hay.includes(w) || (SYNONYMS[w] || []).some((s) => hay.includes(s)));
}

// Quick chips, in the order they are offered. A chip only appears when
// the section actually holds pieces for it (and not for all of them).
// Terms match whole words in the Portuguese or the original name.
export const SONA_QUICK_FILTERS = [
  { id: 'longSleeve', label: 'Long sleeves', terms: ['manga longa', 'mangas longas', 'long sleeve', 'long sleeves'] },
  { id: 'shortSleeve', label: 'Short sleeves', terms: ['manga curta', 'mangas curtas', 'short sleeve', 'short sleeves'] },
  { id: 'sleeveless', label: 'Sleeveless', terms: ['sem manga', 'sem mangas', 'sleeveless', 'tank top', 'regata'] },
  { id: 'hooded', label: 'With a hood', terms: ['capuz', 'hoodie', 'hooded'] },
  { id: 'jacket', label: 'Jackets and coats', terms: ['jaqueta', 'casaco', 'jacket', 'coat', 'parka'] },
  { id: 'dress', label: 'Dresses', terms: ['vestido', 'dress'] },
  { id: 'skirt', label: 'Skirts', terms: ['saia', 'skirt'] },
  { id: 'jeans', label: 'Jeans', terms: ['jeans', 'denim'] },
  { id: 'shorts', label: 'Shorts', terms: ['bermuda', 'shorts'] },
  { id: 'sneakers', label: 'Trainers', terms: ['tenis', 'sneakers', 'trainers'] },
  { id: 'boots', label: 'Boots', terms: ['bota', 'botas', 'boots'] },
  { id: 'cap', label: 'Caps', terms: ['bone', 'cap'] },
  { id: 'hat', label: 'Hats', terms: ['chapeu', 'hat', 'gorro', 'beanie', 'capacete', 'helmet', 'coroa', 'crown'] },
  { id: 'sunglasses', label: 'Sunglasses', terms: ['oculos de sol', 'oculos escuros', 'sunglasses', 'shades'] },
  { id: 'beard', label: 'Beards', terms: ['barba', 'beard'] },
  { id: 'moustache', label: 'Moustaches', terms: ['bigode', 'moustache', 'mustache'] },
  { id: 'longHair', label: 'Long hair', terms: ['cabelo longo', 'cabelo longa', 'long hair'] },
  { id: 'shortHair', label: 'Short hair', terms: ['cabelo curto', 'cabelo curta', 'short hair'] },
];

/** Whether a normalised haystack belongs to a quick chip. */
export function sonaQuickMatches(haystack, filterId) {
  const f = SONA_QUICK_FILTERS.find((x) => x.id === filterId);
  if (!f) return true;
  const hay = ` ${haystack} `;
  return f.terms.some((term) => hay.includes(` ${term} `) || hay.includes(` ${term}s `));
}

export function openAvatarEditor() {
  const stage = h('div', { class: 'sona-frame' });
  // The turning model stands exactly where the live figure stands.
  const spinEl = h('div', {
    style: { position: 'absolute', inset: '2rem 0 5rem', display: 'none' },
    onclick: () => spinOffline && spinOffline.interact(),
  });
  const spinBadge = h('div', {
    style: {
      position: 'absolute', left: '4.2rem', bottom: '6.2rem', display: 'none',
      padding: '0.6rem 1.6rem', borderRadius: '999px', fontSize: '1.6rem',
      color: 'rgba(255,255,255,0.9)', background: 'rgba(10,20,14,0.55)',
    },
  });
  const hintEl = h('div', { class: 'sona-ed-hint', text: t('LT / RT spin · X wave · Y play · L1 / R1 changes section') });
  const tabsEl = h('div', { class: 'sona-ed-tabs' });
  const catsEl = h('div', { class: 'sona-ed-cats' });
  // Same chip row as the subcategories, one line under them.
  const filterEl = h('div', { class: 'sona-ed-cats', style: { marginBottom: '0.6rem' } });
  const itemsEl = h('div', { class: 'sona-ed-items' });
  const msgEl = h('div', { class: 'sona-ed-msg', text: t('Loading your avatar…') });
  const saveBtn = h('button', { class: 'sona-ed-btn primary', text: t('Save and Exit') });
  const cancelBtn = h('button', { class: 'sona-ed-btn', text: t('Cancel') });
  // The launcher's on-screen keyboard, docked over the foot of the
  // editor while searching; results stay visible above it.
  const searchInput = h('input', {
    placeholder: t('Search in this section…'),
    spellcheck: 'false',
    style: {
      width: '100%', boxSizing: 'border-box', fontSize: '1.8rem', padding: '0.8rem 1.2rem',
      marginBottom: '1rem', borderRadius: '1rem', border: '2px solid rgba(255,255,255,0.35)',
      background: 'rgba(255,255,255,0.08)', color: '#fff', outline: 'none',
    },
  });
  const oskWrap = h('div', {
    style: {
      position: 'absolute', left: '50%', transform: 'translateX(-50%)', bottom: '2rem',
      width: '90rem', maxWidth: '94%', zIndex: '5', display: 'none',
      padding: '1.4rem', borderRadius: '1.6rem', background: 'rgba(8,18,12,0.94)',
      boxShadow: '0 2.4rem 7rem rgba(0,0,0,0.5)',
    },
  }, searchInput);
  const el = h(
    'div',
    { class: 'sona-editor' },
    h(
      'div',
      { class: 'sona-ed-stage' },
      h('div', { class: 'sona-ed-title', text: t('Avatar') }),
      stage,
      spinEl,
      spinBadge,
      hintEl
    ),
    h('div', { class: 'sona-ed-panel' }, tabsEl, catsEl, filterEl, msgEl, itemsEl, h('div', { class: 'sona-ed-foot' }, cancelBtn, saveBtn)),
    oskWrap
  );

  const frame = new SonaFrame(stage);
  let worn = new Set();
  let figure = { gender: 1, weight: 0, height: 0, colours: [] };
  let tab = 'clothes';
  let section = 'shirt';
  let items = [];
  let rawOffset = 0; // wardrobe rows fetched, before the body filter
  let rawTotal = 0;
  let zone = 'cats'; // tabs | cats | filter | items | foot
  let tabIdx = 0;
  let catIdx = 0;
  let filterIdx = 0;
  let itemIdx = 0;
  let footIdx = 1;
  let busy = false;
  let pendingId = null; // piece being put on right now (V43)
  let closed = false;
  let loadSeq = 0;
  let pickTimer = null;
  // Search / quick filter, per section (reset when the section changes).
  let query = '';
  let quickFilter = null;
  let shown = PAGE; // unfiltered pieces rendered; grows as he scrolls
  let matchShown = MATCH_PAGE; // filtered matches rendered
  let fetchingAll = false;
  let renderSeq = 0;
  let osk = null;
  let oskOpen = false;
  const ptNames = new Map(); // original name -> online-translated name
  const haystacks = new Map(); // item id -> normalised search text
  // Turning preview: the exported model of the look being dressed.
  let spinWanted = false;
  let spinDeg = 0;
  let spinOffline = null;
  let spinSig = null; // look the model on screen is wearing
  let spinBusy = false;
  let spinPromise = null;
  const spinCache = new Map(); // look signature -> GLB blob URL
  const colourChoices = {}; // slot -> hex, for the look signature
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
      if (spinOffline) spinOffline.destroy();
      for (const u of spinCache.values()) URL.revokeObjectURL(u);
      frame.destroy();
      for (const u of thumbs.values()) URL.revokeObjectURL(u);
    },
  });

  /** The subcategories of the open tab for the chosen body. */
  function currentCats() {
    return tab === 'body' ? BODY_ROWS : sectionsForTab(tab, figure.gender);
  }

  const hasFilterRow = () => !isBodyRow(section);
  const filterActive = () => !!(query.trim() || quickFilter);

  /** Normalised Portuguese + original + game text for one piece. */
  function haystack(it) {
    let hay = haystacks.get(it.id);
    if (hay === undefined) {
      hay = sonaNorm(`${ptNames.get(it.name) || translateAvatarItemName(it.name, language())} ${it.name || ''} ${it.game || ''}`);
      haystacks.set(it.id, hay);
    }
    return hay;
  }

  function matches(it) {
    if (quickFilter === 'worn') {
      if (!worn.has(it.id)) return false;
    } else if (quickFilter && !sonaQuickMatches(haystack(it), quickFilter)) return false;
    return sonaQueryMatches(haystack(it), query);
  }

  /** Every match in the section so far (not just the rendered page). */
  const allMatches = () => items.filter(matches);
  /** The pieces on screen right now. */
  const visibleItems = () => (filterActive() ? allMatches().slice(0, matchShown) : items.slice(0, shown));

  function focusables() {
    if (zone === 'tabs') return [...tabsEl.children];
    if (zone === 'cats') return [...catsEl.children];
    if (zone === 'filter') return [...filterEl.children];
    if (zone === 'items') return [...itemsEl.querySelectorAll('button')];
    return [cancelBtn, saveBtn];
  }
  function paintFocus() {
    if (oskOpen) return; // the keyboard paints its own focus
    for (const e of el.querySelectorAll('.focused')) e.classList.remove('focused');
    const list = focusables();
    const idx = zone === 'tabs' ? tabIdx : zone === 'cats' ? catIdx : zone === 'filter' ? filterIdx : zone === 'items' ? itemIdx : footIdx;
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

  /**
   * The filter row: Search, All, what he is wearing, and the quick
   * chips this section actually has pieces for, with their counts.
   * Counts grow as the rest of the section is read.
   */
  function renderFilter() {
    if (!hasFilterRow()) {
      filterEl.style.display = 'none';
      filterEl.replaceChildren();
      return;
    }
    filterEl.style.display = '';
    const chips = [
      { id: 'search', label: query.trim() ? `⌕ ${query.trim()}` : `⌕ ${t('Search')}`, sel: !!query.trim(), run: () => openSearch() },
      { id: 'all', label: t('All'), sel: !filterActive(), run: () => applyFilter(null, '') },
    ];
    const wornHere = items.filter((it) => worn.has(it.id)).length;
    if (wornHere) chips.push({ id: 'worn', label: `${t('Wearing now')} · ${wornHere}`, sel: quickFilter === 'worn', run: () => applyFilter(quickFilter === 'worn' ? null : 'worn') });
    for (const f of SONA_QUICK_FILTERS) {
      const n = items.reduce((acc, it) => acc + (sonaQuickMatches(haystack(it), f.id) ? 1 : 0), 0);
      if (n && n < items.length) {
        chips.push({ id: f.id, label: `${t(f.label)} · ${n}${rawOffset < rawTotal ? '+' : ''}`, sel: quickFilter === f.id, run: () => applyFilter(quickFilter === f.id ? null : f.id) });
      }
    }
    filterIdx = Math.max(0, Math.min(filterIdx, chips.length - 1));
    filterEl.replaceChildren(
      ...chips.map((c, i) =>
        h('button', {
          class: `sona-ed-cat${c.sel ? ' sel' : ''}`,
          text: c.label,
          onclick: () => {
            zone = 'filter';
            filterIdx = i;
            c.run();
          },
        })
      )
    );
    paintFocus();
  }

  /** Pick a quick chip (or All, with an empty query): read it all. */
  function applyFilter(id, q = query) {
    quickFilter = id;
    query = q;
    itemIdx = 0;
    matchShown = MATCH_PAGE;
    sfx.select();
    renderFilter();
    renderItems();
    if (filterActive()) fetchAll();
  }

  function thumb(id, img, seq) {
    if (thumbs.has(id)) {
      img.src = thumbs.get(id);
      return;
    }
    thumbQueue.push(async () => {
      // A newer render replaced this grid (typing narrows it fast):
      // do not spend a thumbnail call on a piece no longer on screen.
      if (seq !== renderSeq && !thumbs.has(id)) return;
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
    filterEl.style.display = '';
    itemsEl.classList.remove('list');
    const visible = visibleItems();
    const seq = ++renderSeq;
    itemsEl.replaceChildren(
      ...visible.map((it, i) => {
        const img = h('img', { alt: '', loading: 'lazy' });
        const btn = h(
          'button',
          {
            class: `sona-ed-item${worn.has(it.id) ? ' worn' : ''}${pendingId === it.id ? ' pending' : ''}`,
            onclick: () => {
              zone = 'items';
              itemIdx = i;
              wear(it);
            },
          },
          img,
          h('span', {}, h('div', { class: 'nm', 'data-item-name': it.name || '', text: ptNames.get(it.name) || translateAvatarItemName(it.name, language()) || t('Item') }), it.game ? h('div', { class: 'src', text: it.game }) : null)
        );
        thumb(it.id, img, seq);
        return btn;
      })
    );
    if (filterActive()) {
      const total = allMatches().length;
      const chip = SONA_QUICK_FILTERS.find((f) => f.id === quickFilter);
      const what = query.trim() || (chip ? t(chip.label) : t('Wearing now'));
      msgEl.textContent = total
        ? t('{n} results', { n: total }) + (fetchingAll ? ` · ${t('Searching the whole section…')}` : '')
        : fetchingAll
          ? t('Searching the whole section…')
          : t('No results for “{q}”', { q: what });
    } else {
      const more = rawOffset < rawTotal || items.length > shown;
      msgEl.textContent = items.length ? t('{n} items', { n: more ? `${visible.length}+` : visible.length }) : t('Nothing here.');
    }
    paintFocus();
    // Names the dictionary could not finish: one online batch, cached on
    // this PC, swapped in place without touching focus or thumbnails.
    // While the whole section is still being read the dictionary names
    // stand; the batch runs once, on the settled list.
    if (fetchingAll) return;
    const shownSection = section;
    translateAvatarItemNames(visible.map((it) => it.name), language()).then((names) => {
      if (closed || section !== shownSection) return;
      let learned = false;
      for (const [name, pt] of names) {
        if (pt && ptNames.get(name) !== pt) {
          ptNames.set(name, pt);
          learned = true;
        }
      }
      if (learned) {
        // A freshly translated name can join the search results (and
        // the chip counts): rebuild the search text and repaint once.
        haystacks.clear();
        renderFilter();
        if (filterActive()) return renderItems();
      }
      for (const el of itemsEl.querySelectorAll('[data-item-name]')) {
        const pt = names.get(el.dataset.itemName);
        if (pt) el.textContent = pt;
      }
    });
  }

  function renderBody() {
    filterEl.style.display = 'none';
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

  /**
   * Read the rest of the section so search and the chips cover every
   * piece, not the first page. Names only — thumbnails still load just
   * for the pieces on screen. Stops the moment the section changes.
   */
  async function fetchAll() {
    if (fetchingAll || isBodyRow(section) || rawOffset >= rawTotal) return;
    fetchingAll = true;
    const seq = loadSeq;
    const sec = section;
    try {
      while (!closed && seq === loadSeq && rawOffset < rawTotal && items.length < SEARCH_MAX) {
        const before = rawOffset;
        if (!(await fetchFiltered(sec, seq, Math.min(SEARCH_MAX, items.length + PAGE * 2)))) break;
        if (rawOffset === before) break; // no progress: do not spin
        renderFilter();
        if (filterActive()) renderItems();
      }
    } catch {
      // Offline mid-search: what is already read still searches.
    } finally {
      fetchingAll = false;
      if (!closed && seq === loadSeq) {
        renderFilter();
        if (filterActive()) renderItems();
      } else if (!closed && filterActive()) {
        fetchAll(); // the section changed mid-read: read the new one
      }
    }
  }

  async function pickSection(id) {
    clearTimeout(pickTimer);
    const seq = ++loadSeq;
    section = id;
    itemIdx = 0;
    // A new section starts unfiltered, from its first page.
    query = '';
    quickFilter = null;
    shown = PAGE;
    matchShown = MATCH_PAGE;
    filterIdx = 0;
    const cats = currentCats();
    const ci = cats.findIndex((s) => s.id === id);
    if (ci >= 0) catIdx = ci;
    renderTabs();
    renderCats();
    renderFilter();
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
      if (await fetchFiltered(id, seq, PAGE)) {
        renderFilter();
        renderItems();
      }
    } catch {
      if (!closed && seq === loadSeq) msgEl.textContent = t('The avatar wardrobe needs the internet. Check the connection and try again.');
    }
  }

  async function moreItems() {
    if (isBodyRow(section)) return;
    if (filterActive()) {
      const total = allMatches().length;
      if (matchShown < total) {
        matchShown += MATCH_PAGE;
        renderItems();
      }
      if (rawOffset < rawTotal) fetchAll();
      return;
    }
    if (shown < items.length) {
      shown += PAGE;
      renderItems();
      return;
    }
    if (busy || fetchingAll || rawOffset >= rawTotal) return;
    busy = true;
    const seq = loadSeq;
    try {
      if (await fetchFiltered(section, seq, items.length + PAGE)) {
        shown += PAGE;
        renderFilter();
        renderItems();
      }
    } catch {} finally {
      busy = false;
    }
  }

  async function wear(it) {
    if (busy) return;
    busy = true;
    pendingId = it.id;
    renderItems();
    try {
      const r = worn.has(it.id) ? await frame.call('remove', { id: it.id }) : await frame.call('wear', { id: it.id });
      await refreshFigure(r);
      sfx.select();
      renderFilter(); // the Wearing now chip follows the look
      renderItems();
      showLiveForNewLook();
    } catch {
      sfx.error();
    } finally {
      busy = false;
      pendingId = null;
      renderItems();
    }
  }
  async function setGender(g) {
    if (g === figure.gender) return;
    try {
      await refreshFigure(await frame.call('gender', { gender: g }));
      figure.gender = g;
      for (const k of Object.keys(colourChoices)) delete colourChoices[k];
      sfx.select();
      // Subcategories of one body only (beards) appear/disappear, and the
      // open list reloads filtered for the new body.
      renderTabs();
      renderCats();
      if (isBodyRow(section)) renderBody();
      else pickSection(section);
      showLiveForNewLook();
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
      showLiveForNewLook();
    } catch {}
  }
  async function setColour(slot, hex) {
    try {
      await refreshFigure(await frame.call('colour', { slot, value: hex }));
      colourChoices[slot] = hex;
      sfx.select();
      showLiveForNewLook();
    } catch {}
  }

  /* ---------------------------------------------------------------- */
  /* Search keyboard                                                   */
  /* ---------------------------------------------------------------- */

  function openSearch() {
    if (!hasFilterRow() || oskOpen) return;
    if (!osk) {
      osk = createOSK({
        input: searchInput,
        onChange: () => applyQuery(searchInput.value),
        onDone: () => closeSearch(true),
      });
      osk.el.style.margin = '0 auto';
      oskWrap.append(osk.el);
      searchInput.addEventListener('input', () => {
        osk.typed();
        applyQuery(searchInput.value);
      });
    }
    oskOpen = true;
    searchInput.value = query;
    oskWrap.style.display = '';
    sfx.kbOpen();
    osk.refocus();
    setTimeout(() => !closed && oskOpen && searchInput.focus(), 50);
    // The whole section, so the first letters already search it all.
    fetchAll();
  }

  function applyQuery(q) {
    query = q;
    itemIdx = 0;
    matchShown = MATCH_PAGE;
    renderItems();
    if (query.trim()) fetchAll();
  }

  /** Done goes to the results; Back returns to the filter row. */
  function closeSearch(toResults) {
    if (!oskOpen) return;
    oskOpen = false;
    oskWrap.style.display = 'none';
    if (osk) osk.blur();
    searchInput.blur();
    renderFilter();
    renderItems();
    zone = toResults && visibleItems().length ? 'items' : 'filter';
    if (zone === 'items') itemIdx = 0;
    else filterIdx = 0;
    paintFocus();
  }

  /* ---------------------------------------------------------------- */
  /* Turning preview (L2 / R2): the exported model, in his spot       */
  /* ---------------------------------------------------------------- */

  /** What the look is, for the export cache. */
  function lookSig() {
    const colours = Object.entries(colourChoices).sort().map(([k, v]) => `${k}=${v}`).join(',');
    return [figure.gender, figure.weight, figure.height, [...worn].sort().join(','), colours].join('|');
  }

  function spinBadgeText(text) {
    spinBadge.textContent = text || '';
    spinBadge.style.display = text ? '' : 'none';
  }

  async function showSpin(url, sig) {
    if (spinOffline) spinOffline.destroy();
    spinEl.replaceChildren();
    const off = new OfflineAvatar(spinEl);
    spinOffline = off;
    spinEl.style.display = '';
    const ok = await off.show(url, { fit: 'editor' }).catch(() => false);
    if (closed || spinOffline !== off) return false;
    if (!spinWanted) {
      spinEl.style.display = 'none';
      spinBadgeText('');
      return false;
    }
    if (!ok) throw new Error('model would not load');
    spinSig = sig;
    off.rotate(spinDeg);
    // No fixed figure behind the preview (V42): the live frame hides
    // while the preview stands; Options brings it back (hideSpin).
    stage.style.visibility = 'hidden';
    spinBadgeText(t('Spin preview · Options for the live avatar'));
    return true;
  }

  /**
   * Stand the current look up turned. A look already exported this
   * session comes straight from the cache; a new one waits on one GLB
   * export, said plainly on the badge while it happens.
   */
  function ensureSpin() {
    if (spinBusy) return spinPromise;
    spinBusy = true;
    spinPromise = (async () => {
      try {
        let sig = lookSig();
        while (!closed && spinWanted && (sig !== spinSig || spinEl.style.display === 'none')) {
          // Only opening the editor or an LT/RT press reaches this
          // heavy export-and-parse now, never dressing, so the badge
          // always says it is preparing while the live figure (or the
          // old model) stays on screen.
          spinBadgeText(t(spinSig && spinSig !== sig ? 'Updating the spin preview…' : 'Preparing the spin preview…'));
          let url = spinCache.get(sig);
          if (!url) {
            const r = await frame.call('glb', {}, 180000);
            const buf = r && r.glb;
            if (!buf || !buf.byteLength) throw new Error('no model');
            url = URL.createObjectURL(new Blob([buf], { type: 'model/gltf-binary' }));
            spinCache.set(sig, url);
            // Keep the last few looks; older exports are let go.
            while (spinCache.size > 6) {
              const [oldSig, oldUrl] = spinCache.entries().next().value;
              if (oldSig === sig) break;
              spinCache.delete(oldSig);
              if (oldSig !== spinSig) URL.revokeObjectURL(oldUrl);
            }
          }
          if (closed || !spinWanted) return;
          await showSpin(url, sig);
          sig = lookSig(); // dressed something else mid-export: follow
        }
      } catch {
        if (!closed && spinWanted) {
          spinWanted = false;
          spinEl.style.display = 'none';
          stage.style.visibility = '';
          spinBadgeText('');
          msgEl.textContent = t('The spin preview needs the internet. Check the connection and try again.');
          sfx.error();
        }
      } finally {
        spinBusy = false;
        spinPromise = null;
      }
    })();
    return spinPromise;
  }

  /**
   * Dressing changed the look (V45): the live figure already wears
   * the new piece the moment the wear/colour/body call lands, so he
   * takes the spot back at once — whatever angle the turning model
   * was at — and stays there. Nothing is exported here: the GLB
   * export plus parsing that model froze the animation for seconds
   * right after dressing (V44 on the TV), so that heavy work waits
   * until LT/RT asks to turn him round (turnSpin -> ensureSpin,
   * badge up while it prepares). spinDeg is kept, so that turn
   * lands at the remembered angle plus its step, and spinSig still
   * names the old model, so ensureSpin knows an export is due.
   * spinWanted going false is also what sends X/Y gestures to the
   * live figure he can see; the permanent hint already says LT/RT
   * spins, so no badge needs to sit over him meanwhile.
   */
  function showLiveForNewLook() {
    if (!spinWanted) return;
    spinWanted = false;
    spinEl.style.display = 'none';
    stage.style.visibility = '';
    spinBadgeText('');
  }

  /** LT/RT: a step round per press; this press is what exports a newly dressed look. */
  function turnSpin(dir) {
    spinDeg += dir * 30;
    sfx.move();
    if (spinWanted && spinOffline && spinSig === lookSig()) {
      spinOffline.turnBy(dir * 30);
      return;
    }
    spinWanted = true;
    ensureSpin();
  }

  /** Options: hand the spot back to the live figure. */
  function hideSpin() {
    spinWanted = false;
    spinEl.style.display = 'none';
    stage.style.visibility = '';
    spinBadgeText('');
    sfx.back();
  }

  async function save() {
    if (busy) return;
    busy = true;
    saveBtn.textContent = t('Saving…');
    try {
      // Never export twice at once: a spin export in flight finishes
      // first, then the save reads the manifest and exports its own.
      if (spinPromise) await spinPromise.catch(() => {});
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
    // The search keyboard owns the controller while it is up (L2 is its
    // shift, R2 its Done). One step per press still holds for moving
    // round the keys; only deleting repeats while held, as everywhere
    // the launcher's keyboard is used.
    if (oskOpen) {
      if (action === 'back') {
        sfx.back();
        closeSearch(false);
        return true;
      }
      if (meta && meta.repeat && action !== 'x' && action !== 'confirm') return true;
      if (meta && meta.source === 'keyboard' && action === 'confirm') {
        closeSearch(true);
        return true;
      }
      if (osk && !osk.handle(action)) sfx.bump();
      return true;
    }
    // One step per press: a held direction repeats (browser, helper and
    // keyboard all send repeats) and used to skip several items at once.
    if (meta && meta.repeat) return true;
    if (action === 'search') {
      openSearch();
      return true;
    }
    if (action === 'options') {
      if (spinWanted) hideSpin();
      else sfx.bump();
      return true;
    }
    if (action === 'x' || action === 'y') {
      // Gestures on the figure he can see: the turning model only
      // once it actually stands there (the live stage hidden behind
      // it), the live figure otherwise — including while a turn
      // export is still preparing over him.
      if (spinOffline && stage.style.visibility === 'hidden') {
        if (action === 'x') spinOffline.wave();
        else spinOffline.interact();
      } else {
        frame.play(action === 'x' ? 'Hello there!' : 'Applause').catch(() => {});
      }
      return true;
    }
    if (action === 'l2' || action === 'r2') {
      turnSpin(action === 'r2' ? 1 : -1);
      return true;
    }
    if (action === 'back') {
      if (zone === 'foot') zone = isBodyRow(section) || visibleItems().length ? 'items' : hasFilterRow() ? 'filter' : 'cats';
      else if (zone === 'items') zone = hasFilterRow() ? 'filter' : 'cats';
      else if (zone === 'filter') zone = 'cats';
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
      } else if (zone === 'filter') {
        const n = focusables().length;
        const next = Math.max(0, Math.min(n - 1, filterIdx + d));
        if (next !== filterIdx) {
          filterIdx = next;
          sfx.move();
          paintFocus();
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
        if (d < 0) zone = 'tabs';
        else {
          zone = hasFilterRow() ? 'filter' : 'items';
          // Landing on the filter row reads the rest of the section,
          // so the chips and their counts cover every piece. A huge
          // section waits until he actually searches or picks a chip.
          if (zone === 'filter' && rawTotal <= SEARCH_MAX) fetchAll();
        }
      } else if (zone === 'filter') {
        if (d < 0) zone = 'cats';
        else if (visibleItems().length) {
          zone = 'items';
          itemIdx = 0;
        } else sfx.bump();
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
        if (next < 0) zone = hasFilterRow() ? 'filter' : 'cats';
        else if (next >= n) {
          if (itemIdx >= n - cols) zone = 'foot';
          else itemIdx = n - 1;
        } else itemIdx = next;
        if (zone === 'items' && itemIdx >= n - 10) moreItems();
        sfx.move();
      }
      paintFocus();
      return true;
    }
    if (action === 'confirm') {
      const list = focusables();
      const idx = zone === 'tabs' ? tabIdx : zone === 'cats' ? catIdx : zone === 'filter' ? filterIdx : zone === 'items' ? itemIdx : footIdx;
      const target = list[idx];
      if (target) target.click();
      return true;
    }
    return true;
  }

  (async () => {
    renderTabs();
    renderCats();
    renderFilter();
    try {
      const manifest = isManifest(state.settings.avatarManifest) ? state.settings.avatarManifest : null;
      await frame.show(manifest, { clip: 'idle' });
      // Mouse drag can spin the live figure; L2/R2 turn the exported
      // model of the same look (the runtime has no turn call).
      await frame.call('drag', { value: true }).catch(() => frame.call('drag', { drag: true }).catch(() => {}));
      await refreshFigure(await frame.call('worn'));
      msgEl.textContent = '';
      // Open straight on the big preview (V42): the saved model of
      // this exact look stands up at once from the cache seed, and
      // dressing re-exports behind it. No saved model yet: the first
      // export is the wait, said on the badge, live figure hidden
      // only once the preview actually stands.
      spinWanted = true;
      const saved = state.settings;
      if (manifest && saved.avatarModel && saved.avatarModelFor === manifest) {
        spinCache.set(lookSig(), window.appUrl ? window.appUrl(saved.avatarModel) : saved.avatarModel);
      }
      ensureSpin();
      await pickSection(section);
    } catch {
      if (!closed) msgEl.textContent = t('The avatar editor needs the internet. Check the connection and try again.');
    }
  })();

  return ctl;
}
