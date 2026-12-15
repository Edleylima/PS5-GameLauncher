// A background of the user's own for the theme / Home's first screen
// (Settings › System › Appearance › Home Background): an image already on
// this PC (the launcher's file browser, as for a game's custom art), or
// hero art found on SteamGridDB by game name (the same picker as a game's
// artwork, heroes only). The choice is copied into the launcher's artwork
// folder by the host (background:fromFile / background:fromSgdb) and kept
// in the customBackground setting as { url, name, source }; Home puts it
// where the theme's art would stand, with the theme effect over it, and
// "Back to Default" removes it (and its file).

import { api, state, setSetting, pushNotification } from '../state.js';
import { customBackground } from '../appearance.js';
import { optionsMenu, textDialog } from './dialogs.js';
import { pickImage } from './filebrowser.js';
import { steamGridDBPicker } from './steamgriddb.js';
import { t } from '../i18n.js';

/** What the settings row shows on the right: the chosen picture, or Default. */
export function customBackgroundLabel() {
  const cur = customBackground();
  return cur ? cur.name || t('Custom') : t('Default');
}

const clean = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

async function apply(next) {
  const prev = customBackground();
  await setSetting('customBackground', next);
  // The replaced picture's file goes (the setting no longer points at it).
  if (prev && prev.url && (!next || next.url !== prev.url)) api.backgroundRemove(prev.url).catch(() => {});
}

/** The Home Background row's menu. anchor: the settings row it opens beside. */
export async function chooseCustomBackground(anchor) {
  const cur = customBackground();
  const choice = await optionsMenu({
    title: 'Home Background',
    anchor,
    items: [
      { value: 'file', label: 'Your Own Image…', icon: 'image', hint: 'An image already on this PC' },
      ...(state.settings.sgdbKey?.trim() || state.info?.sgdb
        ? [{ value: 'sgdb', label: 'Choose from SteamGridDB…', icon: 'image', hint: 'Search a game name for its background art' }]
        : []),
      ...(cur ? [{ value: 'default', label: 'Back to Default', icon: 'refresh', hint: 'The theme’s own background again' }] : []),
    ],
  });
  if (!choice) return;
  try {
    if (choice.value === 'default') {
      await apply(null);
      pushNotification({ title: 'Background updated', body: t('Default'), icon: 'image', silent: false });
      return;
    }
    if (choice.value === 'file') {
      const file = await pickImage('Choose a Background Image', 'background');
      if (!file) return;
      const saved = await api.backgroundFromFile(file);
      if (!saved || !saved.url) throw new Error('That image could not be used. Choose another image.');
      await apply({ url: saved.url, name: saved.name || file.split(/[\\/]/).pop(), source: 'file' });
      pushNotification({ title: 'Background updated', body: saved.name || '', icon: 'image', silent: false });
      return;
    }
    // SteamGridDB: ask the game name first, then the usual artwork grid,
    // heroes only, applying to the background instead of a game's cover.
    const term = await textDialog({ title: 'Search SteamGridDB', value: '' });
    if (!term?.trim()) return;
    const picked = await steamGridDBPicker({ name: term.trim() }, { background: true });
    if (picked && picked.url) {
      await apply({ url: picked.url, name: picked.name || term.trim(), source: 'sgdb' });
    }
  } catch (e) {
    pushNotification({ error: true, title: "Can't change background", body: t(clean(e)), icon: 'info', template: 'A' });
  }
}
