// Pure selection rules for the quick menu's information centre (the
// "New Panel With Information" style). Everything here only picks from
// data the launcher already read when the menu opened — no fetching, no
// timers, nothing watching while a game runs.

const ACTIVE = new Set(['starting', 'queued', 'downloading', 'installing', 'paused']);

/** Downloads under way (installs and updates), in the stores' own order. */
export function activeDownloadItems(items) {
  return (Array.isArray(items) ? items : []).filter((d) => d && ACTIVE.has(d.status));
}

/**
 * Game updates: one waiting to start, or one already downloading.
 * An install (a game not on the PC yet) is a download, never an update.
 */
export function updateDownloadItems(items) {
  return (Array.isArray(items) ? items : []).filter(
    (d) => d && (d.status === 'available' || (ACTIVE.has(d.status) && d.install === false))
  );
}

/**
 * Free games that can really be claimed right now. The next mystery
 * placeholder and anything merely upcoming stay out: the menu never
 * presents a placeholder as a game.
 */
export function currentFreeGames(items, now = Date.now()) {
  return (Array.isArray(items) ? items : [])
    .filter(
      (g) =>
        g &&
        g.name &&
        g.freeNow === true &&
        g.mystery !== true &&
        g.upcomingFree !== true &&
        (!g.freeUntil || g.freeUntil > now)
    )
    .sort((a, b) => (a.freeUntil || Infinity) - (b.freeUntil || Infinity));
}

/**
 * The latest unlocked achievement and the next visible one still locked,
 * from one game's real list. Hidden locked achievements are never named.
 */
export function achievementInfoSummary(data) {
  const list = data && Array.isArray(data.list) ? data.list : [];
  const recent = list
    .filter((a) => a && a.achieved && a.name)
    .sort((a, b) => (b.time || 0) - (a.time || 0))[0] || null;
  const next = list.find((a) => a && !a.achieved && !a.hidden && a.name) || null;
  return {
    total: Number(data?.total) || list.length,
    unlocked: Number(data?.unlocked) || list.filter((a) => a?.achieved).length,
    percent: Number(data?.percent) || 0,
    known: data?.known === true,
    recent,
    next,
  };
}

/** Free and total space across the real drives storageInfo reported. */
export function storageInfoSummary(info) {
  const drives = info && Array.isArray(info.drives) ? info.drives : [];
  const free = drives.reduce((n, d) => n + (Number(d?.free) || 0), 0);
  const total = drives.reduce((n, d) => n + (Number(d?.total) || 0), 0);
  return { drives: drives.length, free, total };
}
