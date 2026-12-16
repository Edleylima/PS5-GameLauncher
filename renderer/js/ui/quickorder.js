// The quick-menu bar's saved order (Customize › L1/R1 moves a shortcut).
// Home and the running game stay at the left end, Power at the right end;
// everything between them can be put wherever the user wants, hidden or not.

export const QM_HEAD = ['home', 'game'];
export const QM_TAIL = ['power'];
const ANCHORED = new Set([...QM_HEAD, ...QM_TAIL]);

export const isAnchored = (id) => ANCHORED.has(id);

/** Items in the saved order; ones the order doesn't know keep their place after the known ones. */
export function applyQuickOrder(items, order) {
  const rank = new Map((Array.isArray(order) ? order : []).map((id, i) => [id, i]));
  // Running apps (app:<id>) stand with the head, after the game: they come
  // and go with the app itself and are never part of the saved order.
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
