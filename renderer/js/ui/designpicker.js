// The Design themes, chosen by seeing them: each theme's own preview
// (game key art, or the design's preview picture when this copy has it)
// as thumbnail and big preview, Confirm applies, Back cancels. The old
// Settings choice listed theme names only.

import { setSetting } from '../state.js';
import { APPEARANCES, appearance, designPreview } from '../appearance.js';
import { openImagePicker } from './imagepicker.js';
import { t } from '../i18n.js';

const GRADIENTS = [
  'linear-gradient(135deg,#334155,#0f172a)',
  'linear-gradient(135deg,#6d28d9,#1e1b4b)',
  'linear-gradient(135deg,#0ea5e9,#172554)',
  'linear-gradient(135deg,#2563eb,#0b1120)',
  'linear-gradient(135deg,#1d4ed8,#020617)',
];

export function designLabel() {
  const cur = APPEARANCES.find((a) => a.value === appearance());
  return cur ? t(cur.label) : '';
}

export function openDesignPicker() {
  const cur = appearance();
  const item = (a) => ({
    id: a.value,
    name: t(a.label),
    sub: a.game ? 'Game theme' : a.value === 'ano-novo' ? 'New Year' : 'PlayStation design',
    src: designPreview(a.value),
    glyph: designPreview(a.value) ? null : 'sparkle',
    bg: GRADIENTS[(a.light || 0) % GRADIENTS.length],
    current: a.value === cur,
    data: a,
  });
  const categories = [
    { id: 'games', label: 'Game Themes', note: 'Official key art behind Home', items: APPEARANCES.filter((a) => a.game).map(item) },
    { id: 'playstation', label: 'PlayStation', note: 'The console designs', items: APPEARANCES.filter((a) => !a.game).map(item) },
  ];
  return openImagePicker({
    title: 'Design',
    categories,
    shape: 'wide',
    cols: 3,
    startCategory: APPEARANCES.find((a) => a.value === cur)?.game ? 'games' : 'playstation',
    onPick: async (picked) => {
      await setSetting('appearance', picked.data.value);
      return true;
    },
  });
}
