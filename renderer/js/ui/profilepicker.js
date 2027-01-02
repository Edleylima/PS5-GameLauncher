// Profile picture, chosen by seeing it: Characters and Game Covers from
// this PC's own library artwork (already cached locally — nothing is
// downloaded and no character art ships with the launcher), Classics
// drawn in the launcher, or a picture file of the user's own. The old
// screen listed "Color 1…8" by name only; every choice here shows its
// thumbnail and a big round preview, Confirm applies, Back cancels.

import { api, state, artUrl, gamesIn, pushNotification } from '../state.js';
import { profiles, applyProfilePicture, pickProfileImage } from '../profiles.js';
import { AVATARS } from './avatar.js';
import { profileImageCategories } from './profileimages.js';
import { openImagePicker } from './imagepicker.js';
import { t } from '../i18n.js';

export async function openProfilePicturePicker(profileId) {
  const profile = profiles().find((p) => p.id === profileId) || profiles()[0];
  const initial = (profile.name || 'P').trim().charAt(0).toUpperCase() || 'P';
  const categories = profileImageCategories(gamesIn('game'), artUrl, { classicCount: AVATARS.length })
    .map((cat) => ({
      ...cat,
      note: cat.id === 'characters' || cat.id === 'covers'
        ? 'From the games in your library'
        : 'Drawn by the launcher, works offline',
      items: cat.items.map((item) => item.kind === 'classic'
        ? {
            id: `classic-${item.color}-${item.glyph || 'initial'}`,
            name: item.glyph ? t(item.name) : t('Color {n}', { n: item.color + 1 }),
            sub: item.glyph ? 'Classic' : 'Initial',
            bg: AVATARS[item.color % AVATARS.length],
            glyph: item.glyph,
            initial: item.glyph ? null : initial,
            current: !profile.image && (profile.glyph || null) === item.glyph
              && (item.glyph || (profile.avatar || 0) % AVATARS.length === item.color),
            data: item,
          }
        : {
            id: `${item.kind}-${item.gameId}`,
            name: item.name,
            sub: item.store === 'epic' ? 'Epic' : item.store === 'steam' ? 'Steam' : 'Your library',
            src: item.src,
            data: item,
          }),
    }));
  // A picture file of their own, first tile of Classics.
  const classics = categories.find((c) => c.id === 'classics');
  classics.items.unshift({
    id: 'file',
    name: t('Your Own Picture…'),
    sub: 'An image already on this PC',
    glyph: 'image',
    bg: 'linear-gradient(135deg,#334155,#0f172a)',
    current: !!profile.image,
    data: { kind: 'file' },
  });

  return openImagePicker({
    title: 'Profile Picture',
    categories,
    shape: 'round',
    cols: 4,
    onPick: async (item) => {
      const data = item.data;
      if (data.kind === 'file') {
        const url = await pickProfileImage(profile.id);
        return !!url; // Back in the file browser: stay in the picker.
      }
      if (data.kind === 'classic') {
        await applyProfilePicture(profile.id, { avatar: data.color, glyph: data.glyph, image: null });
      } else {
        const url = await api.pickProfileArt(data.gameId, data.file).catch(() => null);
        if (!url) {
          pushNotification({ error: true, title: t("Can't change picture"), body: t('That artwork could not be used. Choose another picture.'), icon: 'info', template: 'A' });
          return false;
        }
        await applyProfilePicture(profile.id, { image: url, glyph: null });
      }
      pushNotification({ title: 'Profile picture updated', body: item.name, icon: 'image', silent: false });
      return true;
    },
  });
}
