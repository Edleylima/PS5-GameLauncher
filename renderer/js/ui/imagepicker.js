// A visual picture picker, console-style: every choice shows its own
// thumbnail with the name under it, the focused one big in the preview,
// Confirm applies and Back cancels without changing anything. Used for
// the profile picture, wallpapers (Home/Explore backgrounds), official
// Steam background art and the Design themes — nowhere a picture is
// chosen by name alone any more.
//
// Items: { id, name, sub, src, bg, glyph, initial, current, data }
//   src     thumbnail/preview image URL (lazy-loaded, local cache first)
//   bg      CSS background for drawn choices (classic gradients)
//   glyph   icons.js name drawn over bg; initial: letter over bg
//   current the choice in use now (badge + starting focus)
// Categories: [{ id, label, items, note }] — L1/R1 switches.
// onPick(item) applies; return false to stay open (it failed), anything
// else closes with the item. Resolves null on Back.

import { h } from '../util.js';
import { icon } from '../icons.js';
import { sfx } from '../sound.js';
import { mouseActive } from '../input.js';
import { t } from '../i18n.js';
import { mountOverlay, FocusList } from './overlay.js';
import { renderHints } from './glyphs.js';

export function openImagePicker({ title, categories, shape = 'wide', cols = 4, startCategory = null, onPick }) {
  const cats = (categories || []).filter((c) => c && c.items && c.items.length);
  if (!cats.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    let cat = Math.max(0, cats.findIndex((c) => c.id === startCategory));
    let busy = false;
    let result = null;
    let nav = new FocusList([]);

    const previewImg = h('img', { class: 'ip-preview-img', alt: '', draggable: 'false' });
    const previewDrawn = h('div', { class: 'ip-preview-drawn' });
    const previewName = h('div', { class: 'ip-preview-name' });
    const previewSub = h('div', { class: 'ip-preview-sub' });
    const preview = h('div', { class: `ip-preview ${shape}` },
      h('div', { class: 'ip-preview-frame' }, previewDrawn, previewImg),
      previewName, previewSub);
    const tabs = cats.map((c, i) => h('button', {
      class: 'ss-tab', text: t(c.label),
      onclick: () => switchCat(i),
    }));
    const note = h('div', { class: 'ip-note' });
    const grid = h('div', { class: `ip-grid ${shape}` });
    grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    const scroller = h('div', { class: 'ip-scroll' }, grid);
    const hints = h('div', { class: 'ss-hints' });
    renderHints(hints, cats.length > 1
      ? [['confirm', 'Select'], [['l1', 'r1'], 'Switch Tabs'], ['back', 'Back']]
      : [['confirm', 'Select'], ['back', 'Back']]);
    const root = h('div', { class: 'overlay sound-store image-picker' },
      h('div', { class: 'ss-panel ip-panel', role: 'dialog', 'aria-label': t(title) },
        h('div', { class: 'ss-head' },
          h('div', { class: 'ss-title', text: t(title) }),
          cats.length > 1 ? h('div', { class: 'ss-tabs' }, ...tabs) : null,
          note),
        h('div', { class: 'ip-body' }, preview, scroller),
        h('div', { class: 'ss-foot' }, hints)));

    const ctl = mountOverlay(root, (action) => {
      if (busy) return true;
      if (action === 'back') { sfx.back(); ctl.close(); }
      else if (action === 'left' || action === 'right') {
        nav.move(action === 'left' ? -1 : 1) ? sfx.move() : sfx.bump();
      } else if (action === 'up' || action === 'down') {
        const to = nav.index + (action === 'up' ? -cols : cols);
        if (to >= 0 && to < nav.els.length && nav.set(to)) sfx.move();
        else if (action === 'down' && nav.index < nav.els.length - 1 && nav.set(nav.els.length - 1)) sfx.move();
        else sfx.bump();
      } else if (action === 'confirm') choose(nav.index);
      else if (action === 'l1' || action === 'r1') {
        if (cats.length > 1) switchCat((cat + (action === 'l1' ? -1 : 1) + cats.length) % cats.length);
      }
      return true;
    }, { closeDelay: 320, onClose: () => resolve(result) });

    function items() { return cats[cat].items; }

    function showPreview(item) {
      if (!item) return;
      previewName.textContent = item.name || '';
      previewSub.textContent = item.sub ? t(item.sub) : '';
      previewDrawn.replaceChildren();
      previewDrawn.style.background = item.bg || '';
      if (item.glyph) previewDrawn.innerHTML = icon(item.glyph);
      else if (item.initial) previewDrawn.textContent = item.initial;
      if (item.src) {
        previewImg.hidden = false;
        if (previewImg.getAttribute('src') !== item.src) previewImg.src = item.src;
      } else {
        previewImg.hidden = true;
        previewImg.removeAttribute('src');
      }
    }
    previewImg.addEventListener('error', () => { previewImg.hidden = true; });

    function reveal(el) {
      if (!el) return;
      const box = scroller.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const top = r.top - box.top + scroller.scrollTop;
      const pad = 24;
      if (nav.index < cols) scroller.scrollTo({ top: 0, behavior: 'smooth' });
      else if (top < scroller.scrollTop + pad) scroller.scrollTo({ top: top - pad, behavior: 'smooth' });
      else if (top + r.height > scroller.scrollTop + scroller.clientHeight - pad) {
        scroller.scrollTo({ top: top + r.height - scroller.clientHeight + pad, behavior: 'smooth' });
      }
      showPreview(items()[nav.index]);
    }

    function card(item, i) {
      const thumb = h('div', { class: `ip-thumb ${shape}` });
      if (item.bg) thumb.style.background = item.bg;
      if (item.glyph) thumb.innerHTML = icon(item.glyph);
      else if (item.initial) thumb.append(h('span', { class: 'ip-initial', text: item.initial }));
      if (item.src) {
        const img = h('img', { src: item.src, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
        img.addEventListener('error', () => {
          img.remove();
          if (!item.glyph && !item.initial) thumb.innerHTML = icon('image');
        });
        thumb.append(img);
      } else if (!item.glyph && !item.initial) thumb.innerHTML = icon('image');
      const el = h('button', { class: 'ip-card fx' }, thumb,
        h('div', { class: 'ip-name', text: item.name || '' }),
        item.sub ? h('div', { class: 'ip-sub', text: t(item.sub) }) : null,
        item.current ? h('span', { class: 'ss-tag on', html: `${icon('check')}${t('In Use')}` }) : null);
      el.addEventListener('mouseenter', () => { if (mouseActive() && !busy) nav.set(i); });
      el.addEventListener('click', () => { if (!busy) { nav.set(i); choose(i); } });
      return el;
    }

    function render() {
      tabs.forEach((b, i) => {
        b.classList.toggle('active', i === cat);
        b.setAttribute('aria-pressed', String(i === cat));
      });
      note.textContent = cats[cat].note ? t(cats[cat].note) : '';
      const els = items().map(card);
      grid.replaceChildren(...els);
      scroller.scrollTop = 0;
      nav.blur();
      const current = items().findIndex((it) => it.current);
      nav = new FocusList(els, { index: Math.max(0, current), onChange: reveal });
      showPreview(items()[nav.index]);
    }

    function switchCat(i) {
      if (busy || i === cat) return;
      cat = i;
      sfx.move();
      render();
    }

    async function choose(i) {
      const item = items()[i];
      if (!item || busy) return;
      busy = true;
      try {
        const ok = onPick ? await onPick(item, cats[cat]) : true;
        if (ok === false) { busy = false; sfx.error(); return; }
        result = item;
        sfx.select();
        ctl.close();
      } catch {
        busy = false;
        sfx.error();
      }
    }

    render();
  });
}
