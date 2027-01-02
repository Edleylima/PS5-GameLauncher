// The launcher's own file browser, instead of Windows' file dialogs and
// Explorer (which open on top of the launcher): pick a file or a folder, or
// look at where something is, all with the controller.
//
//   A window over the screen (which stays in sight, dimmed), on Settings'
//   background: places on the left (This PC, the user's folders, every
//   drive), the folder's contents on the right, the path above. Square goes
//   up a level, Options has Go to a Path…, New Folder, Sort and the way out to
//   File Explorer. Into a folder and back, the contents change as Settings'
//   pages do (css/overlays.css .fb-ghost).

import { h, escapeHtml, fmtDate } from '../util.js';
import { icon } from '../icons.js';
import { api } from '../state.js';
import { sfx } from '../sound.js';
import { mouseActive } from '../input.js';
import { mountOverlay, FocusList } from './overlay.js';
import { renderHints } from './glyphs.js';
import { optionsMenu, textDialog, confirmDialog, infoDialog } from './dialogs.js';
import { toast } from './toast.js';
import { fmtSize } from '../views/storage.js';
import { t } from '../i18n.js';
import { overlayLight } from './ps5light.js';

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i;
const VIDEO = /\.(mp4|mkv|webm|avi|mov|wmv)$/i;
const AUDIO = /\.(mp3|wav|ogg|flac|m4a|aac|opus)$/i;
const ROM = /\.(nsp|xci|nro|nca|iso|cso|chd|rvz|wbfs|cia|3ds|nds|gba|gbc|gb|sfc|smc|nes|n64|z64|bin|cue)$/i;
// Their own icon (what Explorer shows), fetched for the rows on screen.
// Pictures show themselves too (thumbnail + preview), not name-only.
const OWN_ICON = /\.(exe|lnk|url|ico|png|jpe?g|webp|gif|bmp)$/i;
const ROWS_ABOVE = 3;

const join = (dir, name) => (/[\\/]$/.test(dir) ? dir + name : `${dir}\\${name}`);
const baseName = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
const errText = (err) => String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/**
 * How careful a path needs us to be, for managing files: 'free', 'warn'
 * (inside a system folder — an extra explicit warning first) or 'refuse'
 * (Windows' core, a drive or profile root, the launcher's data). The
 * backend checks again and has the last word (it also knows the launcher's
 * own folder); this is so the warning comes before anything is attempted.
 * `dest` is a folder something is being moved into.
 */
export function classifyPath(p, { dest = false, dataDir = null } = {}) {
  const n = String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const segs = n.split('\\').filter(Boolean);
  if (segs.length <= 1 || (n.startsWith('\\\\') && segs.length <= 2)) return dest ? 'free' : 'refuse';
  if (dataDir) {
    const d = String(dataDir).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    if (n === d || n.startsWith(`${d}\\`)) return 'refuse';
  }
  if (segs.length >= 2 && segs[0].endsWith(':')) {
    if (segs[1] === 'windows') return segs.length === 2 || ['system32', 'syswow64', 'winsxs', 'system', 'inf'].includes(segs[2]) ? 'refuse' : 'warn';
    if (['program files', 'program files (x86)', 'programdata'].includes(segs[1])) return segs.length === 2 && !dest ? 'refuse' : 'warn';
    if (segs[1] === 'users' && !dest && segs.length <= 3) return 'refuse';
    if (['$recycle.bin', 'system volume information', 'recovery'].includes(segs[1])) return 'refuse';
  }
  return 'free';
}

function remember(key, dir) {
  if (!key) return;
  try {
    localStorage.setItem(`fb:${key}`, dir || '');
  } catch {}
}
function remembered(key) {
  if (!key) return null;
  try {
    return localStorage.getItem(`fb:${key}`) || null;
  } catch {
    return null;
  }
}

function fileIcon(name) {
  if (IMAGE.test(name)) return icon('image');
  if (VIDEO.test(name)) return icon('camera');
  if (AUDIO.test(name)) return icon('music');
  if (ROM.test(name)) return icon('gamepad');
  return icon('file');
}

/**
 * Open the file browser.
 * @param {object} o
 * @param {string} o.title
 * @param {'file'|'folder'|'view'|'manage'} [o.mode]  pick a file, pick a folder, just look, or manage (open/move/delete)
 * @param {string[]} [o.exts]   file mode: the extensions that can be picked
 * @param {boolean} [o.multi]   file mode: several files (Cross marks them)
 * @param {string} [o.start]    folder to open (else the last one used for `key`, else This PC)
 * @param {string} [o.select]   file to point at in the start folder
 * @param {string} [o.key]      remembers the last folder for this kind of pick
 * @returns {Promise<string|string[]|null>} the pick (null when cancelled; view mode: null)
 */
export function browseFiles({ title, mode = 'file', exts = null, multi = false, start = null, select = null, key = null } = {}) {
  return new Promise((resolve) => {
    let dir = null; // null = This PC
    let entries = [];
    let placesList = [];
    let sort = 'name';
    let zone = 'list';
    let done = false;
    let loading = 0;
    const marked = new Set();
    // Copy/Cut clipboard (manage mode), like Windows: marking an item does
    // nothing to it until Paste here; a cut only leaves after the paste
    // succeeds, a copy stays marked for another paste.
    let clip = null; // { path, name, dir, cut }

    const titleEl = h('div', { class: 'fb-title', text: t(title || (mode === 'folder' ? 'Choose a Folder' : mode === 'view' ? 'File Location' : mode === 'manage' ? 'File Explorer' : 'Choose a File')) });
    const crumbs = h('div', { class: 'fb-crumbs' });
    const placesEl = h('div', { class: 'fb-places' });
    const list = h('div', { class: 'fb-list' });
    const listWrap = h('div', { class: 'fb-list-wrap' }, list);
    const empty = h('div', { class: 'fb-empty' });
    const filter = h('div', { class: 'fb-filter' });
    const btnDefs = [];
    if (mode === 'folder') btnDefs.push({ id: 'pick', label: 'Select This Folder', primary: true, disabled: () => !dir });
    if (mode === 'file' && multi) btnDefs.push({ id: 'pick', label: () => (marked.size ? t('Add {n} Selected', { n: marked.size }) : t('Add Selected')), primary: true, disabled: () => !marked.size });
    btnDefs.push({ id: 'cancel', label: mode === 'view' || mode === 'manage' ? 'Close' : 'Cancel' });
    const btns = btnDefs.map((b, i) => {
      const el = h('button', { class: `fb-btn fx${b.primary ? ' primary' : ''}` });
      el.addEventListener('mouseenter', () => mouseActive() && !el.classList.contains('disabled') && focusZone('buttons', i));
      el.addEventListener('click', () => {
        focusZone('buttons', i);
        press(b);
      });
      return el;
    });
    // Picking a picture: a big preview of the focused file beside the
    // list, so it is chosen by seeing it, not by file name alone.
    const pickingImages = mode === 'file' && exts && exts.some((e) => ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(e));
    const previewImg = h('img', { class: 'fb-preview-img', alt: '' });
    const previewName = h('div', { class: 'fb-preview-name' });
    const preview = h('div', { class: 'fb-preview' }, previewImg, previewName);
    preview.hidden = !pickingImages;
    const hints = h('div', { class: 'fb-hints' });
    const foot = h('div', { class: 'fb-foot' }, h('div', { class: 'fb-btns' }, ...btns), hints);
    const win = h('div', { class: `fb-win${pickingImages ? ' fb-images' : ''}` }, titleEl, crumbs, placesEl, listWrap, preview, empty, filter, foot);
    const root = h('div', { class: 'overlay fb-overlay' }, h('div', { class: 'fb-dim' }), win);
    overlayLight.use(win);

    let rowEls = [];
    let placeEls = [];
    const listNav = new FocusList([], { onChange: () => { scroll(); updatePreview(); } });
    const placeNav = new FocusList([], { onChange: (el) => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) });
    const btnNav = new FocusList(btns);

    if (mode === 'file' && exts && exts.length) filter.textContent = t('Shows: {types}', { types: exts.map((e) => `.${e}`).join('  ') });

    /* ---- Loading ------------------------------------------------- */

    async function loadPlaces() {
      try {
        placesList = await api.fsPlaces();
      } catch {
        placesList = [];
      }
      const all = [{ path: null, label: 'This PC', icon: 'system', kind: 'pc' }, ...placesList];
      placeEls = all.map((p, i) => {
        const el = h('button', {
          class: 'fb-place fx fx-in',
          html: `<span class="fb-place-icon">${icon(p.icon)}</span><span class="fb-place-label">${escapeHtml(t(p.label))}</span>`,
        });
        el._place = p;
        el.addEventListener('mouseenter', () => mouseActive() && focusZone('places', i));
        el.addEventListener('click', () => {
          focusZone('places', i);
          openPlace(p);
        });
        return el;
      });
      placesEl.replaceChildren(h('div', { class: 'fb-places-head', text: t('Places') }), ...placeEls);
      placeNav.setItems(placeEls, 0);
      markPlace();
      applyZone();
    }

    /**
     * Open a folder (null: This PC). focusName: the entry to point at. anim:
     * 'in' into a folder, 'out' back up ('' at once).
     */
    async function open(next, focusName = null, anim = '') {
      const token = ++loading;
      if (next == null) {
        dir = null;
        entries = placesList.map((p) => ({ name: p.label, dir: true, place: p }));
        render(focusName, anim);
        return true;
      }
      let res;
      try {
        res = await api.fsList(next, { exts: mode === 'file' ? exts : null, files: mode !== 'folder' });
      } catch (err) {
        if (token !== loading) return false;
        sfx.error();
        toast({ error: true, template: 'A', title: t('Can’t open {name}', { name: baseName(next) }), body: t(String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')), icon: 'info' });
        return false;
      }
      if (token !== loading || done) return false;
      dir = res.dir;
      entries = res.entries;
      if (res.truncated) toast({ title: t('Only the first {n} items are shown', { n: res.entries.length }), icon: 'info' });
      render(focusName, anim);
      return true;
    }

    /** Where a row's middle is, in the list's box (the point a page change zooms about). */
    function rowPoint(el) {
      const w = listWrap.getBoundingClientRect();
      if (!el || !el.isConnected) return `${w.width / 2}px ${w.height / 2}px`;
      const r = el.getBoundingClientRect();
      return `${r.left + r.width / 2 - w.left}px ${r.top + r.height / 2 - w.top}px`;
    }

    function sorted(list) {
      if (sort === 'name' || dir == null) return list;
      const by = sort === 'date' ? (a, b) => (b.mtime || 0) - (a.mtime || 0) : (a, b) => (b.size || 0) - (a.size || 0);
      return [...list].sort((a, b) => (a.dir === b.dir ? by(a, b) : a.dir ? -1 : 1));
    }

    function render(focusName, anim = '') {
      // A folder changing: the one left fades and shrinks (a copy of it), the
      // new one fades in and grows, both about the row chosen (into a folder)
      // or the one come back to (up).
      let ghost = null;
      let origin = null;
      if (anim && list.childElementCount && !document.body.classList.contains('reduce-motion')) {
        ghost = list.cloneNode(true);
        // (Not the last page's fade-in: it would win over the fade-out.)
        ghost.classList.remove('fb-enter');
        ghost.classList.add('fb-ghost');
        ghost.querySelectorAll('.focused').forEach((el) => el.classList.remove('focused'));
        if (anim === 'in' && zone === 'list') origin = rowPoint(listNav.current);
        listWrap.append(ghost);
        setTimeout(() => ghost.remove(), 400);
      }
      const shown = sorted(entries);
      rowEls = shown.map((e, i) => {
        const full = e.place ? e.place.path : e.path || join(dir, e.name);
        let iconHtml;
        if (e.place) iconHtml = icon(e.place.icon);
        else if (e.dir) iconHtml = icon('folder');
        else iconHtml = fileIcon(e.name);
        let meta = '';
        if (e.place && e.place.kind === 'drive' && e.place.total) meta = t('{free} free of {total}', { free: fmtSize(e.place.free), total: fmtSize(e.place.total) });
        else if (!e.place) meta = [e.dir ? '' : e.size != null ? fmtSize(e.size) : '', e.mtime ? fmtDate(e.mtime) : ''].filter(Boolean).join('   ');
        const el = h('button', {
          class: `fb-row fx fx-in${e.dir ? ' is-dir' : ''}`,
          html: `<span class="fb-check">${icon('check')}</span><span class="fb-icon">${iconHtml}</span><span class="fb-name">${escapeHtml(t(e.name))}</span><span class="fb-meta">${escapeHtml(meta)}</span>${
            e.dir ? `<span class="fb-chev">${icon('chevronRight')}</span>` : ''
          }`,
        });
        el._entry = e;
        el._path = full;
        el.addEventListener('mouseenter', () => mouseActive() && focusZone('list', i));
        el.addEventListener('click', () => {
          focusZone('list', i);
          activate();
        });
        return el;
      });
      list.replaceChildren(...rowEls);
      let idx = focusName ? shown.findIndex((e) => e.name.toLowerCase() === String(focusName).toLowerCase()) : 0;
      if (idx < 0) idx = 0;
      listNav.setItems(rowEls, idx);
      empty.textContent = dir == null ? '' : mode === 'file' && exts ? t('No folders or matching files here.') : t('This folder is empty.');
      empty.style.display = rowEls.length ? 'none' : '';
      if (!rowEls.length && zone === 'list') zone = 'places';
      renderCrumbs();
      markPlace();
      paint();
      scroll(true);
      updatePreview();
      loadIcons();
      if (ghost) {
        if (!origin) origin = rowPoint(anim === 'out' ? listNav.current : null);
        ghost.style.transformOrigin = origin;
        list.style.transformOrigin = origin;
        list.classList.remove('fb-enter');
        void list.offsetWidth;
        list.classList.add('fb-enter');
      }
    }

    function renderCrumbs() {
      const parts = [{ label: t('This PC'), path: null }];
      if (dir) {
        const segs = dir.replace(/[\\/]+$/, '').split(/[\\/]/);
        let acc = '';
        segs.forEach((s, i) => {
          acc = i === 0 ? `${s}\\` : join(acc, s);
          parts.push({ label: i === 0 ? s : s, path: acc });
        });
      }
      crumbs.replaceChildren(
        ...parts.flatMap((p, i) => {
          const el = h('button', { class: `fb-crumb${i === parts.length - 1 ? ' last' : ''}`, text: p.label });
          el.addEventListener('click', () => {
            sfx.select();
            open(p.path, null, 'out');
          });
          return i ? [h('span', { class: 'fb-crumb-sep', html: icon('chevronRight') }), el] : [el];
        })
      );
    }

    /** The place the current folder is in, lit in the left column. */
    function markPlace() {
      let best = -1;
      let bestLen = -1;
      placeEls.forEach((el, i) => {
        const p = el._place.path;
        const hit = p == null ? dir == null : dir && (dir.toLowerCase() === p.toLowerCase() || dir.toLowerCase().startsWith(p.toLowerCase().replace(/[\\/]+$/, '') + '\\'));
        const len = p == null ? 0 : p.length;
        if (hit && len > bestLen) {
          best = i;
          bestLen = len;
        }
      });
      placeEls.forEach((el, i) => el.classList.toggle('active', i === best));
    }

    let previewFor = null;
    function updatePreview() {
      if (!pickingImages) return;
      const el = listNav.current;
      const e = el && el._entry;
      if (!e || e.dir || !IMAGE.test(e.name)) {
        previewFor = null;
        previewImg.removeAttribute('src');
        previewName.textContent = '';
        preview.classList.remove('has');
        return;
      }
      previewName.textContent = e.name;
      if (previewFor === el._path) return;
      previewFor = el._path;
      api.fsIcon(el._path).then((url) => {
        if (done || previewFor !== el._path) return;
        if (url) { previewImg.src = url; preview.classList.add('has'); }
        else { previewImg.removeAttribute('src'); preview.classList.remove('has'); }
      }).catch(() => {});
    }

    // The programs' own icons (and pictures' thumbnails), for rows on screen.
    let iconTimer = null;
    function loadIcons() {
      clearTimeout(iconTimer);
      iconTimer = setTimeout(() => {
        const from = Math.max(0, listNav.index - 6);
        for (const el of rowEls.slice(from, from + 24)) {
          const e = el._entry;
          if (e.dir || e.place || el._iconAsked || !OWN_ICON.test(e.name)) continue;
          el._iconAsked = true;
          api
            .fsIcon(el._path)
            .then((url) => {
              if (url && !done) el.querySelector('.fb-icon').innerHTML = `<img src="${url}" alt="">`;
            })
            .catch(() => {});
        }
      }, 60);
    }

    /* ---- Focus ---------------------------------------------------- */

    function paint() {
      rowEls.forEach((el) => {
        el.classList.toggle('on', marked.has(el._path));
        el.classList.toggle('fb-cut', !!(clip && clip.cut && clip.path === el._path));
      });
      root.classList.toggle('multi', mode === 'file' && multi);
      btns.forEach((el, i) => {
        const b = btnDefs[i];
        el.textContent = typeof b.label === 'function' ? b.label() : t(b.label);
        el.classList.toggle('disabled', !!(b.disabled && b.disabled()));
      });
      updateHints();
      applyZone();
    }

    function updateHints() {
      const cur = listNav.current && listNav.current._entry;
      const list = [];
      if (zone === 'list' && cur) {
        if (cur.dir) list.push(['confirm', 'Open']);
        else if (mode === 'file') list.push(['confirm', multi ? (marked.has(listNav.current._path) ? 'Unselect' : 'Select') : 'Select']);
        else if (mode === 'view') list.push(['confirm', 'Select']);
        else if (mode === 'manage') list.push(['confirm', 'Options']);
      } else if (zone !== 'list') list.push(['confirm', 'Select']);
      if (dir) list.push(['x', 'Up One Level']);
      if (mode === 'folder' && dir) list.push(['y', 'Select This Folder']);
      if (mode === 'file' && multi && marked.size) list.push(['y', 'Add Selected']);
      list.push(['options', 'Options']);
      list.push(['back', dir ? 'Back' : mode === 'view' || mode === 'manage' ? 'Close' : 'Cancel']);
      renderHints(hints, list);
    }

    function applyZone() {
      listNav.blur();
      placeNav.blur();
      btnNav.blur();
      if (zone === 'list') listNav.refocus();
      else if (zone === 'places') placeNav.refocus();
      else btnNav.refocus();
      root.dataset.zone = zone;
    }

    function focusZone(z, i) {
      zone = z;
      if (z === 'list') listNav.set(i, { silent: true });
      else if (z === 'places') placeNav.set(i, { silent: true });
      else btnNav.set(i, { silent: true });
      updateHints();
      applyZone();
    }

    function scroll(instant = false) {
      const el = rowEls[listNav.index];
      if (!el) {
        list.style.transform = '';
        return;
      }
      const rowH = el.offsetHeight || 1;
      const visible = Math.floor(listWrap.clientHeight / rowH);
      const max = Math.max(0, rowEls.length - visible + 1);
      const top = Math.min(max, Math.max(0, listNav.index - ROWS_ABOVE));
      list.style.transition = instant ? 'none' : '';
      list.style.transform = `translateY(${-top * rowH}px)`;
      listWrap.classList.toggle('fade-top', top > 0);
      if (instant) {
        void list.offsetWidth;
        list.style.transition = '';
      }
      updateHints();
      loadIcons();
    }

    /* ---- Actions -------------------------------------------------- */

    function finish(value) {
      if (done) return;
      if (dir && mode !== 'view') remember(key, dir);
      ctl.close(value);
    }

    function openPlace(p) {
      sfx.select();
      open(p.path, null, 'in').then((ok) => {
        if (ok && rowEls.length) {
          zone = 'list';
          applyZone();
          updateHints();
        }
      });
    }

    async function up() {
      if (!dir) return sfx.bump();
      sfx.back();
      const parent = dir.replace(/[\\/]+$/, '').split(/[\\/]/).length > 1 ? dir.replace(/[\\/][^\\/]+[\\/]*$/, '') : null;
      const from = baseName(dir);
      // A drive's root goes up to This PC.
      const target = parent && parent.length >= 2 ? (/^[a-z]:$/i.test(parent) ? `${parent}\\` : parent) : null;
      await open(target, target == null ? placesList.find((p) => p.path && p.path.toLowerCase() === dir.toLowerCase())?.label : from, 'out');
    }

    async function activate() {
      const el = listNav.current;
      if (!el) return sfx.bump();
      const e = el._entry;
      if (e.dir) {
        sfx.select();
        await open(el._path, null, 'in');
        return;
      }
      if (mode === 'file') {
        if (multi) {
          if (marked.has(el._path)) marked.delete(el._path);
          else marked.add(el._path);
          sfx.toggle(marked.has(el._path));
          paint();
          return;
        }
        sfx.select();
        finish(el._path);
        return;
      }
      if (mode === 'view' || mode === 'manage') return fileMenu(el);
      sfx.bump();
    }

    /* ---- Managing files (mode 'manage') --------------------------- */

    // The launcher's data folder, so classifyPath can refuse it by name too
    // (the backend refuses it either way).
    let ownDataDir = null;
    if (mode === 'manage') api.dataDir().then((d) => (ownDataDir = d)).catch(() => {});

    function protectedDialog() {
      sfx.error();
      return infoDialog({
        title: 'Protected',
        html: escapeHtml(t('This is a protected system or launcher location, so the launcher won’t move or delete it.')),
      });
    }

    /** The entry to land on after this one leaves: the next, else the one before. */
    function neighborName(el) {
      const shown = sorted(entries);
      const i = shown.findIndex((e) => e.name === el._entry.name);
      const next = shown[i + 1] || shown[i - 1];
      return next ? next.name : null;
    }

    async function refresh(focusName) {
      await open(dir, focusName);
      zone = rowEls.length ? 'list' : 'places';
      applyZone();
      updateHints();
    }

    async function deleteItem(el) {
      const name = el._entry.name;
      const level = classifyPath(el._path, { dataDir: ownDataDir });
      if (level === 'refuse') return protectedDialog();
      const lines = [el._path];
      if (el._entry.dir) {
        const n = await api.fsCount(el._path).catch(() => null);
        if (n === 0) lines.push(t('This empty folder will be deleted for good. It does not go to the Recycle Bin and cannot be brought back.'));
        else if (n != null) lines.push(t('This folder and the {n} items inside it will be deleted for good. They do not go to the Recycle Bin and cannot be brought back.', { n }));
        else lines.push(t('This folder and everything inside it will be deleted for good. It does not go to the Recycle Bin and cannot be brought back.'));
      } else {
        lines.push(t('It will be deleted for good. It does not go to the Recycle Bin and cannot be brought back.'));
      }
      if (level === 'warn') lines.push(t('Warning: this is inside a system folder. Deleting the wrong thing here can stop programs or Windows itself from working.'));
      const ok = await confirmDialog({
        title: t('Delete {name}?', { name }),
        message: lines.join('\n'),
        confirmLabel: level === 'warn' ? 'Delete Anyway' : 'Delete',
        danger: true,
      });
      if (!ok) return;
      const focus = neighborName(el);
      try {
        await api.fsDelete(el._path, { confirmedSystem: level === 'warn' });
        toast({ title: t('{name} deleted', { name }), icon: 'trash' });
        await refresh(focus);
      } catch (err) {
        sfx.error();
        toast({ error: true, template: 'A', title: t('Couldn’t delete {name}', { name }), body: t(errText(err)), icon: 'info' });
      }
    }

    /**
     * Move or copy `item` ({ path, name, dir }) into destDir, with the
     * same protections either way: protected places refused, system
     * folders warned, an existing file only replaced after confirmation
     * (and it goes to the Recycle Bin). Returns true when it landed.
     */
    async function transferItem(item, destDir, { copy = false } = {}) {
      const { name } = item;
      const level = classifyPath(item.path, { dataDir: ownDataDir });
      if (level === 'refuse') {
        protectedDialog();
        return false;
      }
      const norm = (p) => String(p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
      const sameFolder = norm(destDir) === norm(item.path.replace(/[\\/][^\\/]+[\\/]*$/, ''));
      // Pasting a copy beside its original: Windows names it "name - Copy".
      let destName = name;
      if (copy && sameFolder) {
        const dot = item.dir ? -1 : name.lastIndexOf('.');
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : '';
        destName = t('{name} - Copy', { name: stem }) + ext;
        for (let n = 2; await api.fsKind(join(destDir, destName)).catch(() => null); n++) {
          destName = `${t('{name} - Copy', { name: stem })} (${n})${ext}`;
        }
      } else if (!copy && sameFolder) {
        toast({ title: t('It is already in that folder.'), icon: 'info' });
        return false;
      }
      const destLevel = classifyPath(destDir, { dest: true, dataDir: ownDataDir });
      if (destLevel === 'refuse') {
        protectedDialog();
        return false;
      }
      if (item.dir && (norm(destDir) === norm(item.path) || norm(destDir).startsWith(`${norm(item.path)}\\`))) {
        sfx.error();
        toast({ error: true, template: 'A', title: t(copy ? 'Couldn’t copy {name}' : 'Couldn’t move {name}', { name }), body: t(copy ? 'A folder can’t be copied into itself.' : 'A folder can’t be moved into itself.'), icon: 'info' });
        return false;
      }
      let overwrite = false;
      const existing = await api.fsKind(join(destDir, destName)).catch(() => null);
      if (existing) {
        if (existing === 'dir' || item.dir) {
          sfx.error();
          toast({ error: true, template: 'A', title: t(copy ? 'Couldn’t copy {name}' : 'Couldn’t move {name}', { name }), body: t('A folder with that name is already there, so it can’t be replaced.'), icon: 'info' });
          return false;
        }
        const ok = await confirmDialog({
          title: t('Replace {name}?', { name: destName }),
          message: t('A file with that name is already in {folder}. It will go to the Recycle Bin and this one will take its place.', { folder: baseName(destDir) }),
          confirmLabel: 'Replace',
          danger: true,
        });
        if (!ok) return false;
        overwrite = true;
      }
      const warn = level === 'warn' || destLevel === 'warn';
      if (warn) {
        const ok = await confirmDialog({
          title: t(copy ? 'Copy {name}?' : 'Move {name}?', { name }),
          message: `${item.path}\n${t('Warning: this is inside a system folder. Moving the wrong thing here can stop programs or Windows itself from working.')}`,
          confirmLabel: copy ? 'Copy Anyway' : 'Move Anyway',
          danger: true,
        });
        if (!ok) return false;
      }
      try {
        if (copy) await api.fsCopy(item.path, destDir, { overwrite, confirmedSystem: warn, destName });
        else await api.fsMove(item.path, destDir, { overwrite, confirmedSystem: warn });
        toast({ title: t(copy ? 'Copied {name} to {folder}' : 'Moved {name} to {folder}', { name: destName, folder: baseName(destDir) }), icon: copy ? 'copy' : 'folder' });
        return true;
      } catch (err) {
        sfx.error();
        toast({ error: true, template: 'A', title: t(copy ? 'Couldn’t copy {name}' : 'Couldn’t move {name}', { name }), body: t(errText(err)), icon: 'info' });
        return false;
      }
    }

    async function moveItem(el) {
      const level = classifyPath(el._path, { dataDir: ownDataDir });
      if (level === 'refuse') return protectedDialog();
      const destDir = await browseFiles({ title: t('Move {name} to…', { name: el._entry.name }), mode: 'folder', start: dir, key: 'moveDest' });
      if (!destDir) return;
      const focus = neighborName(el);
      if (await transferItem({ path: el._path, name: el._entry.name, dir: el._entry.dir }, destDir)) await refresh(focus);
    }

    /** Copy or Cut: only marks the item; Paste here does the work. */
    function markClip(el, cut) {
      const level = classifyPath(el._path, { dataDir: ownDataDir });
      if (cut && level === 'refuse') return protectedDialog();
      clip = { path: el._path, name: el._entry.name, dir: el._entry.dir, cut };
      sfx.select();
      toast({
        title: t(cut ? '{name} cut — go to the destination and choose Paste here.' : '{name} copied — go to the destination and choose Paste here.', { name: el._entry.name }),
        icon: cut ? 'scissors' : 'copy',
      });
      paint();
    }

    async function pasteHere() {
      if (!clip || !dir) return sfx.bump();
      const item = clip;
      const landed = await transferItem(item, dir, { copy: !item.cut });
      if (!landed) return;
      // A cut is spent once it lands; a copy stays for another paste.
      if (item.cut) clip = null;
      await refresh(item.name);
    }

    async function fileMenu(el) {
      sfx.select();
      if (mode !== 'manage') {
        await optionsMenu({
          title: el._entry.name,
          anchor: el,
          side: 'below-right',
          items: [
            { label: 'Open', icon: 'play', run: () => api.fsOpen(el._path) },
            { label: 'Show in File Explorer', icon: 'external', run: () => api.fsShowInExplorer(el._path) },
          ],
        });
        return;
      }
      await optionsMenu({
        title: el._entry.name,
        anchor: el,
        side: 'below-right',
        items: [
          {
            label: 'Open',
            icon: el._entry.dir ? 'folder' : 'play',
            run: () => (el._entry.dir ? open(el._path, null, 'in') : api.fsOpen(el._path)),
          },
          { label: 'Copy', icon: 'copy', run: () => markClip(el, false) },
          { label: 'Cut', icon: 'scissors', run: () => markClip(el, true) },
          { label: 'Move to…', icon: 'folder', run: () => moveItem(el) },
          { label: 'Delete', icon: 'trash', run: () => deleteItem(el) },
          { label: 'Show in File Explorer', icon: 'external', run: () => api.fsShowInExplorer(el._path) },
          { section: true },
          ...generalItems(true),
        ],
      });
    }

    function press(b) {
      if (b.disabled && b.disabled()) return sfx.bump();
      if (b.id === 'cancel') {
        sfx.back();
        finish(null);
      } else if (b.id === 'pick') {
        sfx.select();
        finish(mode === 'folder' ? dir : [...marked]);
      }
    }

    /** Go to a Path, New Folder, Sort, the way out to File Explorer. */
    function generalItems(forItem = false) {
      const cur = zone === 'list' && listNav.current && !listNav.current._entry.place ? listNav.current._path : null;
      const SORTS = [
        { value: 'name', label: 'Name' },
        { value: 'date', label: 'Date Modified' },
        { value: 'size', label: 'Size' },
      ];
      return [
        mode === 'manage' && clip && dir
          ? {
              label: 'Paste here',
              icon: 'paste',
              hint: clip.name,
              run: () => pasteHere(),
            }
          : null,
        {
          label: 'Go to a Path…',
          icon: 'edit',
          run: async () => {
            const p = await textDialog({ title: 'Go to a Path', value: dir || '', placeholder: 'C:\\Games' });
            if (!p || !p.trim()) return;
            const target = p.trim().replace(/^"|"$/g, '');
            const kind = await api.fsKind(target).catch(() => null);
            if (kind === 'dir') open(target, null, 'in');
            else if (kind === 'file') open(target.replace(/[\\/][^\\/]+$/, '') || target, baseName(target), 'in');
            else {
              sfx.error();
              toast({ template: 'A', title: t('Can’t open {name}', { name: target }), body: t('This folder isn’t there any more.'), icon: 'info' });
            }
          },
        },
        (mode === 'folder' || mode === 'manage') && dir
          ? {
              label: 'New Folder…',
              icon: 'folderPlus',
              run: async () => {
                const name = await textDialog({ title: 'New Folder', value: '' });
                if (!name || !name.trim()) return;
                try {
                  const made = await api.fsMkdir(dir, name.trim());
                  await open(dir, baseName(made));
                } catch (err) {
                  sfx.error();
                  toast({ error: true, template: 'A', title: t('Couldn’t make the folder'), body: t(errText(err)), icon: 'info' });
                }
              },
            }
          : null,
        dir
          ? {
              label: 'Sort by',
              icon: 'sort',
              hint: SORTS.find((s) => s.value === sort).label,
              submenu: true,
              run: async () => {
                const c = await optionsMenu({ title: 'Sort by', anchor: hints, side: 'above', items: SORTS.map((s) => ({ ...s, checked: s.value === sort })) });
                if (c && c.value !== sort) {
                  sort = c.value;
                  render(listNav.current && listNav.current._entry.name);
                }
              },
            }
          : null,
        !forItem && (cur || dir) ? { label: 'Show in File Explorer', icon: 'external', run: () => api.fsShowInExplorer(cur || dir) } : null,
      ].filter(Boolean);
    }

    async function options() {
      // Managing: Options on an item is that item's menu (move, delete…).
      if (mode === 'manage' && zone === 'list' && listNav.current && !listNav.current._entry.place) return fileMenu(listNav.current);
      sfx.select();
      await optionsMenu({ title: t('Options'), anchor: hints, side: 'above', items: generalItems() });
    }


    /* ---- Input ---------------------------------------------------- */

    const ctl = mountOverlay(
      root,
      (action) => {
        if (action === 'back') {
          // One step at a time: Back climbs a folder, and only closes
          // the browser once it is already at the top (This PC) — in the
          // file explorer and in the pickers alike.
          if (dir) up();
          else {
            sfx.back();
            finish(null);
          }
          return true;
        }
        if (action === 'options') {
          options();
          return true;
        }
        if (action === 'x') {
          up();
          return true;
        }
        if (action === 'y') {
          const pick = btnDefs.find((b) => b.id === 'pick');
          if (pick) press(pick);
          else sfx.bump();
          return true;
        }
        if (zone === 'list') {
          if (action === 'up') listNav.move(-1) ? sfx.move() : sfx.bump();
          else if (action === 'down') {
            if (listNav.move(1)) sfx.move();
            else {
              zone = 'buttons';
              sfx.move();
              updateHints();
              applyZone();
            }
          } else if (action === 'l1' || action === 'r1') {
            const i = Math.max(0, Math.min(rowEls.length - 1, listNav.index + (action === 'l1' ? -8 : 8)));
            if (i !== listNav.index) {
              listNav.set(i);
              sfx.move();
            } else sfx.bump();
          } else if (action === 'left') {
            // Onto the place the folder is in.
            const here = placeEls.findIndex((el) => el.classList.contains('active'));
            if (here >= 0) placeNav.set(here, { silent: true });
            zone = 'places';
            sfx.move();
            updateHints();
            applyZone();
          } else if (action === 'confirm' || action === 'right') {
            if (action === 'right' && mode !== 'manage' && !(listNav.current && listNav.current._entry.dir)) sfx.bump();
            else activate();
          } else sfx.bump();
        } else if (zone === 'places') {
          if (action === 'up' || action === 'down') placeNav.move(action === 'up' ? -1 : 1) ? sfx.move() : sfx.bump();
          else if (action === 'right') {
            if (rowEls.length) {
              zone = 'list';
              sfx.move();
              updateHints();
              applyZone();
            } else sfx.bump();
          } else if (action === 'confirm') {
            if (placeNav.current) openPlace(placeNav.current._place);
          } else sfx.bump();
        } else if (zone === 'buttons') {
          if (action === 'left' || action === 'right') {
            let i = btnNav.index;
            do i += action === 'left' ? -1 : 1;
            while (btns[i] && btns[i].classList.contains('disabled'));
            if (btns[i]) {
              btnNav.set(i);
              sfx.move();
            } else sfx.bump();
          } else if (action === 'up') {
            zone = rowEls.length ? 'list' : 'places';
            sfx.move();
            updateHints();
            applyZone();
          } else if (action === 'confirm') press(btnDefs[btnNav.index]);
          else sfx.bump();
        }
        return true;
      },
      {
        // (The window goes in 0.2 s after 0.1 s, as the PS5's pop-ups.)
        closeDelay: 320,
        onClose: (value) => {
          // Also clean up when navigation closes the overlay directly.
          done = true;
          clearTimeout(iconTimer);
          document.body.classList.remove('fb-open');
          setTimeout(() => overlayLight.release(win), 330);
          resolve(value ?? null);
        },
      }
    );

    listWrap.addEventListener('wheel', (e) => {
      if (!rowEls.length) return;
      const i = Math.max(0, Math.min(rowEls.length - 1, listNav.index + (e.deltaY > 0 ? 3 : -3)));
      focusZone('list', i);
      scroll();
    });

    document.body.classList.add('fb-open');
    sfx.open();
    paint();
    (async () => {
      await loadPlaces();
      if (done) return;
      const first = start || remembered(key);
      const kind = first ? await api.fsKind(first).catch(() => null) : null;
      if (done) return;
      if (kind !== 'dir' || !(await open(first, select))) {
        if (!done) await open(null);
      }
    })();
  });
}

/* ------------------------------------------------------------------ */
/* What the launcher picks with it                                      */
/* ------------------------------------------------------------------ */

const IMAGES = ['png', 'jpg', 'jpeg', 'webp', 'gif'];

export function pickImage(title, key = 'image') {
  return browseFiles({ title, mode: 'file', exts: IMAGES, key });
}

const SONGS = ['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'webm'];

/** A game's own theme music (Options › Theme Music › Your Own File). */
export function pickAudio(title) {
  return browseFiles({ title, mode: 'file', exts: SONGS, key: 'music' });
}

/** Library › Add Folder: a folder with game shortcuts. */
export async function addGameFolder() {
  const dir = await browseFiles({ title: 'Choose a Folder With Games', mode: 'folder', key: 'games' });
  return dir ? api.addFolder(dir) : null;
}

/** Library › Add Games from Files: shortcuts and programs. */
export async function addGameFiles() {
  const list = await browseFiles({ title: 'Add Games', mode: 'file', multi: true, exts: ['exe', 'lnk', 'url', 'bat', 'cmd'], key: 'games' });
  return list && list.length ? api.addFiles(list) : 0;
}

/** A game's Open File Location: its folder, with its file picked out. */
export async function showGameLocation(game) {
  const at = await api.gameLocation(game.id).catch(() => null);
  if (!at) {
    sfx.error();
    toast({ error: true, title: game.name, body: t('Its files couldn’t be found.'), icon: 'info', gameId: game.id });
    return;
  }
  await browseFiles({ title: game.name, mode: 'view', start: at.dir, select: at.file });
}

/** A folder to look at (captures, the launcher's data), optionally with one file picked out. */
export function showFolder(title, dir, file = null) {
  return browseFiles({ title, mode: 'view', start: dir, select: file });
}

/** Settings › Storage › Files: browse, move and delete, with the controller. */
export function openFileManager() {
  return browseFiles({ title: 'File Explorer', mode: 'manage', key: 'files' });
}

/**
 * Which program starts a folder game (Options › Manage › Game Program,
 * and Settings › Library › Game Folders for the ones still undecided):
 * the candidates the scan found in its folder, best first, plus Browse
 * for any .exe/.bat in there. The choice is saved on the game
 * (exeChoice) and wins over the scan's guess on every rescan;
 * Automatic hands it back to the scan. Controller-navigable, like
 * every options menu.
 */
export async function pickGameExe(game, anchor) {
  if (!game) return;
  const cands = (Array.isArray(game.exeCandidates) ? game.exeCandidates : []).filter((c) => c && c.file);
  const rel = (file) => {
    const root = String(game.installDir || '').replace(/[\\/]+$/, '');
    return root && file.toLowerCase().startsWith(`${root.toLowerCase()}\\`) ? file.slice(root.length + 1) : file;
  };
  const current = game.exeChoice || null;
  const choice = await optionsMenu({
    title: t('Game Program'),
    anchor,
    wide: true,
    items: [
      {
        value: '',
        label: 'Automatic',
        hint: cands.length ? t('The scan’s pick: {name}', { name: baseName(cands[0].file) }) : undefined,
        checked: !current,
      },
      ...cands.map((c) => ({
        value: c.file,
        label: baseName(c.file),
        hint: rel(c.file),
        icon: 'play',
        checked: !!current && current.toLowerCase() === c.file.toLowerCase(),
      })),
      { section: true },
      { value: '__browse', label: 'Browse for a Program…', icon: 'folder' },
    ],
  });
  if (!choice) return;
  if (choice.value === '__browse') {
    const file = await browseFiles({
      title: t('Choose Game Program'),
      mode: 'file',
      exts: ['exe', 'bat', 'cmd'],
      start: game.installDir || null,
      key: 'gameExe',
    });
    if (file) await api.updateGame(game.id, { exeChoice: file });
    return;
  }
  await api.updateGame(game.id, { exeChoice: choice.value || null });
}

/** A folder game's program as a menu row (null when there is nothing to choose). */
export function gameExeChoice(game, anchor) {
  const cands = Array.isArray(game && game.exeCandidates) ? game.exeCandidates.filter((c) => c && c.file) : [];
  if (!game || game.source !== 'folder' || (cands.length < 2 && !game.exeChoice)) return null;
  const undecided = !!game.exeNeedsChoice && !game.exeChoice;
  return {
    label: undecided ? 'Choose Game Program…' : 'Game Program',
    icon: 'play',
    submenu: true,
    hint: baseName(game.exeChoice || (game.launch && game.launch.target) || game.exe || ''),
    run: () => pickGameExe(game, anchor),
  };
}
