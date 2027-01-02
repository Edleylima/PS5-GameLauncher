// Remembering downloads across a restart (Edley, 2027-01-01: paused a
// download, turned everything off — the house had lost power the night
// before — and wanted to resume it).
//
// The stores are the truth and are re-read on start (Steam manifests,
// Epic's log even while Epic is closed, Legendary, Xbox). This memory
// is the safety net under them: the last-known list (game, store,
// progress, queue order) persisted in settings, so a paused or queued
// download still shows in Downloads with "Retomar download" even if a
// store client is closed or its log tail missed the state. Entries
// reconcile on every downloads update: a game now installed (finished)
// or cancelled here drops off, a live store row always wins over the
// remembered numbers, and nothing here ever starts a download by
// itself or runs while a game plays. The downloaded/written numbers
// are the stores' own, stored as reported — calculation, source, unit
// and rounding unchanged.

export const ACTIVE_STATUSES = ['starting', 'queued', 'downloading', 'installing', 'paused'];

const rank = (s) => ({ downloading: 0, installing: 0, starting: 1, queued: 2, paused: 3 }[s] ?? 4);

export function pctOf(d) {
  return d && d.total > 0 ? Math.max(0, Math.min(100, Math.floor((d.done / d.total) * 100))) : null;
}

function entryOf(d, order) {
  return {
    appid: String(d.appid), source: d.source || '', gameId: d.gameId || '', name: d.name || '',
    status: d.status, total: d.total || 0, done: d.done || 0,
    stageTotal: d.stageTotal || 0, staged: d.staged || 0,
    since: d.since || 0, order,
  };
}

/**
 * Merge the stores' current rows with the remembered list.
 * Returns { display, memory }: display is what Downloads/hub show
 * (live rows plus remembered paused/queued rows the stores did not
 * report, marked remembered), memory is what to persist next.
 * installedIds/cancelledIds drop remembered entries for good.
 */
export function reconcileMemory(current, remembered, installedIds = new Set(), cancelledIds = new Set()) {
  const live = (current || []).filter(Boolean);
  const liveIds = new Set(live.map((d) => String(d.appid)));
  const kept = [];
  for (const m of remembered || []) {
    if (!m || liveIds.has(String(m.appid))) continue;
    if (!['paused', 'queued'].includes(m.status)) continue;
    if (m.gameId && installedIds.has(m.gameId)) continue; // finished while away
    if (cancelledIds.has(String(m.appid))) continue; // cancelled: no ghost
    kept.push(m);
  }
  const display = [
    ...live,
    ...kept.map((m) => ({ ...m, remembered: true, speed: 0, writeSpeed: 0, eta: null, error: '', phase: '' })),
  ].sort((a, b) => rank(a.status) - rank(b.status) || (a.order ?? 99) - (b.order ?? 99) || (a.since || 0) - (b.since || 0));
  const memory = display
    .filter((d) => ACTIVE_STATUSES.includes(d.status))
    .map((d, i) => entryOf(d, i));
  return { display, memory };
}

/** The paused-download notice to show once, or null. The signature
 *  changes when the state does (another game, a different percent
 *  band), so a dismissed notice stays dismissed until then. */
export function noticeFor(display, dismissedSig) {
  const paused = (display || []).filter((d) => d.status === 'paused');
  if (!paused.length) return null;
  const d = paused[0];
  const pct = pctOf(d);
  const sig = `${d.appid}:paused:${pct == null ? '?' : Math.floor(pct / 5)}:${paused.length}`;
  if (sig === dismissedSig) return null;
  return { item: d, pct, sig, more: paused.length - 1 };
}
