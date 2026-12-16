// The avatar editor (V39): dress the figure with the live 360sona runtime
// — clothes, glasses, hats, gloves, shoes, props, colours, face and body —
// navigable by controller, in the launcher's language. Dressing needs the
// internet (the items stream from 360sona); saving keeps the manifest in
// settings and exports the GLB model to this PC, so Home shows the saved
// avatar offline afterwards. Powered by 360sona (credit in Settings).

import { state, setSetting, pushNotification } from '../state.js';
import { h, escapeHtml } from '../util.js';
import { t, language } from '../i18n.js';
import { sfx } from '../sound.js';
import { mountOverlay } from './overlay.js';
import { SonaFrame, SONA_SECTIONS, isManifest } from './sona.js';
import { saveAvatarModel } from './sonahost.js';
import { OfflineAvatar } from './sonaoffline.js';
import { translateAvatarItemName, translateAvatarItemNames } from './sonatranslate.js';

const PAGE = 40;
const BODY_ROWS = [
  { id: 'gender', label: 'Body' },
  { id: 'weight', label: 'Weight' },
  { id: 'height', label: 'Height' },
  { id: 'colours', label: 'Colours' },
];

export function openAvatarEditor() {
  const stage = h('div', { class: 'sona-frame' });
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
      h('div', { class: 'sona-ed-hint', text: t('LT / RT spin preview · X wave · Y play · L1 / R1 changes category') })
    ),
    h('div', { class: 'sona-ed-panel' }, catsEl, msgEl, itemsEl, h('div', { class: 'sona-ed-foot' }, cancelBtn, saveBtn))
  );

  const frame = new SonaFrame(stage);
  let worn = new Set();
  let figure = { gender: 1, weight: 0, height: 0, colours: [] };
  let section = 'glasses';
  let items = [];
  let total = 0;
  let zone = 'cats'; // cats | items | foot
  let catIdx = SONA_SECTIONS.findIndex((s) => s.id === section);
  let itemIdx = 0;
  let footIdx = 1;
  let busy = false;
  let closed = false;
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
  // The spin preview: the figure exported as it stands now, turning with
  // LT/RT. The live editor frame has no turn call, so this is the honest
  // way to see his back before saving. Cached per look.
  let preview = null; // { el, avatar }
  let previewFor = null;
  let previewUrl = null;

  const ctl = mountOverlay(el, (action) => handle(action), {
    closeDelay: 360,
    onClose: () => {
      closed = true;
      closePreview();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      frame.destroy();
      for (const u of thumbs.values()) URL.revokeObjectURL(u);
    },
  });

  function focusables() {
    if (zone === 'cats') return [...catsEl.children];
    if (zone === 'items') return [...itemsEl.children];
    return [cancelBtn, saveBtn];
  }
  function paintFocus() {
    for (const e of el.querySelectorAll('.focused')) e.classList.remove('focused');
    const list = focusables();
    const idx = zone === 'cats' ? catIdx : zone === 'items' ? itemIdx : footIdx;
    const target = list[Math.max(0, Math.min(idx, list.length - 1))];
    if (target) {
      target.classList.add('focused');
      target.scrollIntoView({ block: 'nearest' });
    }
  }

  function renderCats() {
    catsEl.replaceChildren(
      ...SONA_SECTIONS.map((s, i) =>
        h('button', {
          class: `sona-ed-cat${s.id === section ? ' sel' : ''}`,
          text: t(s.label),
          onclick: () => {
            zone = 'cats';
            catIdx = i;
            pickSection(s.id);
          },
        })
      ),
      ...BODY_ROWS.map((r, i) =>
        h('button', {
          class: `sona-ed-cat${section === r.id ? ' sel' : ''}`,
          text: t(r.label),
          onclick: () => {
            zone = 'cats';
            catIdx = SONA_SECTIONS.length + i;
            pickSection(r.id);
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
    if (BODY_ROWS.some((r) => r.id === section)) return renderBody();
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
    msgEl.textContent = items.length ? t('{n} items', { n: total }) : t('Nothing here.');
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

  async function pickSection(id) {
    section = id;
    itemIdx = 0;
    renderCats();
    if (BODY_ROWS.some((r) => r.id === id)) {
      if (id === 'colours' && !(figure.colours || []).length) {
        try {
          const r = await frame.call('colours');
          figure.colours = r.slots || [];
        } catch {}
      }
      renderBody();
      return;
    }
    msgEl.textContent = t('Loading…');
    itemsEl.replaceChildren();
    try {
      const r = await frame.call('wardrobe', { section: id, offset: 0, limit: PAGE });
      if (closed || section !== id) return;
      items = r.items || [];
      total = r.total || items.length;
      renderItems();
    } catch {
      if (!closed) msgEl.textContent = t('The avatar wardrobe needs the internet. Check the connection and try again.');
    }
  }

  async function moreItems() {
    if (items.length >= total || busy) return;
    busy = true;
    try {
      const r = await frame.call('wardrobe', { section, offset: items.length, limit: PAGE });
      items = items.concat(r.items || []);
      renderItems();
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
    try {
      await refreshFigure(await frame.call('gender', { gender: g }));
      renderBody();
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

  function move(dx, dy) {
    const cols = zone === 'items' ? 2 : 1;
    if (zone === 'cats') {
      const n = SONA_SECTIONS.length + BODY_ROWS.length;
      catIdx = Math.max(0, Math.min(n - 1, catIdx + dx + dy * 6));
      sfx.move();
      paintFocus();
    } else if (zone === 'items') {
      const n = itemsEl.children.length;
      itemIdx = Math.max(0, Math.min(n - 1, itemIdx + dx + dy * cols));
      if (itemIdx >= n - 4) moreItems();
      sfx.move();
      paintFocus();
    } else {
      footIdx = Math.max(0, Math.min(1, footIdx + dx));
      sfx.move();
      paintFocus();
    }
  }

  function closePreview() {
    if (!preview) return;
    preview.avatar && preview.avatar.destroy();
    preview.el.remove();
    preview = null;
  }

  /** LT/RT in the editor: open the turning preview (or keep turning it). */
  async function spinPreview(dir) {
    if (preview) {
      if (preview.avatar) preview.avatar.turnBy(dir * 30);
      return;
    }
    const stageEl = h('div', { class: 'sona-preview-stage' });
    const msg = h('div', { class: 'sona-preview-msg', text: t('Preparing the spin preview…') });
    const el2 = h(
      'div',
      { class: 'sona-preview' },
      stageEl,
      msg,
      h('div', { class: 'sona-preview-hint', text: t('LT / RT spin · X wave · Y play · Back closes') })
    );
    el.append(el2);
    preview = { el: el2, avatar: null };
    try {
      const r = await frame.call('manifest');
      const manifest = r && r.manifest;
      if (!previewUrl || previewFor !== manifest) {
        const g = await frame.call('glb', {}, 180000);
        if (!g || !g.glb || !g.glb.byteLength) throw new Error('no glb');
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = URL.createObjectURL(new Blob([g.glb], { type: 'model/gltf-binary' }));
        previewFor = manifest;
      }
      if (closed || !preview || preview.el !== el2) return;
      const avatar = new OfflineAvatar(stageEl);
      preview.avatar = avatar;
      const ok = await avatar.show(previewUrl, { wave: true });
      if (!ok) throw new Error('preview failed');
      msg.textContent = '';
      avatar.turnBy(dir * 30);
    } catch {
      if (preview && preview.el === el2) msg.textContent = t('The spin preview needs the internet. Check the connection and try again.');
    }
  }

  function handle(action) {
    if (preview) {
      if (action === 'back') closePreview();
      else if (action === 'l2' || action === 'r2') preview.avatar && preview.avatar.turnBy(action === 'r2' ? 30 : -30);
      else if (action === 'x') preview.avatar && preview.avatar.wave();
      else if (action === 'y') preview.avatar && preview.avatar.interact();
      return true;
    }
    if (action === 'l2' || action === 'r2') {
      spinPreview(action === 'r2' ? 1 : -1);
      return true;
    }
    if (action === 'x' || action === 'y') {
      // Gestures in the live editor, through its play call.
      frame.call('play', { key: action === 'x' ? 'Hello there!' : 'Applause' }).catch(() => {});
      return true;
    }
    if (action === 'back') {
      if (zone !== 'cats') {
        zone = 'cats';
        paintFocus();
      } else ctl.close();
      return true;
    }
    if (action === 'l1' || action === 'r1') {
      const all = [...SONA_SECTIONS.map((s) => s.id), ...BODY_ROWS.map((r) => r.id)];
      const i = all.indexOf(section);
      const next = all[(i + (action === 'r1' ? 1 : -1) + all.length) % all.length];
      catIdx = all.indexOf(next);
      zone = 'cats';
      sfx.move();
      pickSection(next);
      return true;
    }
    if (action === 'up') {
      if (zone === 'foot') zone = 'items';
      else if (zone === 'items' && itemIdx < 2) zone = 'cats';
      else move(0, -1);
      paintFocus();
      return true;
    }
    if (action === 'down') {
      if (zone === 'cats') zone = 'items';
      else if (zone === 'items' && itemIdx >= itemsEl.children.length - 2) zone = 'foot';
      else move(0, 1);
      paintFocus();
      return true;
    }
    if (action === 'left') return move(-1, 0), true;
    if (action === 'right') return move(1, 0), true;
    if (action === 'confirm') {
      const list = focusables();
      const idx = zone === 'cats' ? catIdx : zone === 'items' ? itemIdx : footIdx;
      const target = list[idx];
      if (target) target.click();
      return true;
    }
    return true;
  }

  (async () => {
    renderCats();
    try {
      const manifest = isManifest(state.settings.avatarManifest) ? state.settings.avatarManifest : null;
      await frame.show(manifest, { clip: 'idle' });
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
