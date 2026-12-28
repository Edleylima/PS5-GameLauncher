// The quick-menu bar's saved order (Customize › L1/R1 moves a shortcut).
// Home, the running game and the running-apps tray stay at the left end,
// Power at the right end; everything between them can be put wherever the
// user wants, hidden or not. The tray is only there while an app runs and
// is never part of the saved order, so Customize can't hide or move it.

export const QM_HEAD = ['home', 'game', 'apptray'];
export const QM_TAIL = ['power'];
const ANCHORED = new Set([...QM_HEAD, ...QM_TAIL]);

// The three quick-menu styles (Settings › Appearance). Classic is the
// long-proven bar and stays the default: a new layout only appears when
// the user picks it, and an unknown saved value falls back to Classic
// instead of leaving the menu in a shape nobody chose.
export const QM_STYLES = ['classic', 'panel', 'info'];
export const sanitizeQuickMenuStyle = (value) => (QM_STYLES.includes(value) ? value : 'classic');

// The large frequent row in the two panel styles, in this order. The
// running game is conditional (absent without one); every other real
// item stays in the grouped bar below, in the user's saved order.
export const QM_FREQUENT = ['home', 'game', 'accessories', 'notifications', 'power'];

// Always shown in every style; Customize can neither hide nor (for the
// anchored ones) move them. Controllers is deliberately not here: it can
// be hidden even from the frequent row. Settings sits in the lower bar in
// the panel styles and is fixed there too.
export const QM_FIXED = ['home', 'game', 'apptray', 'notifications', 'settings', 'power'];
const FIXED = new Set(QM_FIXED);

/**
 * One style's Customize order and hidden set (V64: each style keeps its
 * own). A style that was never customized has no slice saved yet (the
 * defaults hold null), so it seeds from the legacy shared config — the
 * starting point is exactly what the user had — with the frequent row
 * filtered out of a panel style's order, since that row's order is fixed
 * and only the lower bar is the user's to arrange. An empty saved slice
 * is a real choice (nothing hidden) and is never re-seeded.
 */
export function quickConfigForStyle(settings, style) {
  const s = sanitizeQuickMenuStyle(style);
  const clean = (list) => [...new Set((Array.isArray(list) ? list : []).filter((id) => typeof id === 'string' && id))];
  const orderSlice = settings && settings.qmOrderByStyle ? settings.qmOrderByStyle[s] : null;
  const hiddenSlice = settings && settings.qmHiddenByStyle ? settings.qmHiddenByStyle[s] : null;
  let order = clean(Array.isArray(orderSlice) ? orderSlice : settings && settings.qmOrder);
  if (s !== 'classic') order = order.filter((id) => !QM_FREQUENT.includes(id));
  const hidden = clean(Array.isArray(hiddenSlice) ? hiddenSlice : settings && settings.qmHidden).filter((id) => !FIXED.has(id));
  return { order, hidden };
}

/**
 * Split the visible items for a panel style: the frequent row and the
 * grouped bar under it. Nothing is invented or dropped — the two lists
 * together are exactly the items handed in, so Customize's hidden set
 * and saved order survive a style switch untouched.
 */
export function splitQuickPanel(items) {
  const byId = new Map(items.map((it) => [it.id, it]));
  const frequent = QM_FREQUENT.map((id) => byId.get(id)).filter(Boolean);
  const rest = items.filter((it) => !QM_FREQUENT.includes(it.id));
  return { frequent, rest };
}

export const isAnchored = (id) => ANCHORED.has(id);

/** Items in the saved order; ones the order doesn't know keep their place after the known ones. */
export function applyQuickOrder(items, order) {
  const rank = new Map((Array.isArray(order) ? order : []).map((id, i) => [id, i]));
  // The head stands in its own order (Home, game, apps tray); a legacy
  // per-app icon (app:<id>, V39) would still stand with it, after the game.
  const head = [
    ...QM_HEAD.map((id) => items.find((it) => it.id === id)).filter(Boolean),
    ...items.filter((it) => String(it.id).startsWith('app:')),
  ];
  const tail = QM_TAIL.map((id) => items.find((it) => it.id === id)).filter(Boolean);
  const middle = items
    .filter((it) => !ANCHORED.has(it.id) && !String(it.id).startsWith('app:'))
    .map((it, i) => ({ it, i }))
    .sort((a, b) => (rank.get(a.it.id) ?? Infinity) - (rank.get(b.it.id) ?? Infinity) || a.i - b.i)
    .map(({ it }) => it);
  return [...head, ...middle, ...tail];
}

/** The order to save: the movable ids as they stand. */
export function quickOrderIds(items) {
  return items.filter((it) => !ANCHORED.has(it.id) && !String(it.id).startsWith('app:')).map((it) => it.id);
}

/** Swap the item at index with its neighbour; null when it can't go that way. */
export function moveQuickItem(items, index, dir) {
  const it = items[index];
  const other = items[index + dir];
  if (!it || !other || ANCHORED.has(it.id) || ANCHORED.has(other.id) || String(it.id).startsWith('app:') || String(other.id).startsWith('app:')) return null;
  const next = [...items];
  next[index] = other;
  next[index + dir] = it;
  return next;
}
