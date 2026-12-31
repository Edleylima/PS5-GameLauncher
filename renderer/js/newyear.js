// New Year (V69): pure date rules for the countdown, the midnight salvo
// and the year review. Nothing here runs on a timer or watches anything:
// every function is called when a surface opens (quick menu, Explore card,
// Home) or once at startup. All dates are the PC's local time, which is
// the time the user turns the year by.

const DAY = 24 * 60 * 60 * 1000;

/**
 * The countdown shown in the quick menu's information panel. Only on
 * December 31 (local), counting to the midnight that starts the next
 * year; null on every other day, so the card simply is not there.
 * Returns { ms, hours, minutes, seconds, nextYear }.
 */
export function newYearCountdown(now = new Date()) {
  if (now.getMonth() !== 11 || now.getDate() !== 31) return null;
  const midnight = new Date(now.getFullYear() + 1, 0, 1, 0, 0, 0, 0);
  const ms = midnight.getTime() - now.getTime();
  if (ms <= 0) return null;
  const totalSeconds = Math.floor(ms / 1000);
  return {
    ms,
    hours: Math.floor(totalSeconds / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
    nextYear: now.getFullYear() + 1,
  };
}

/**
 * Whether the midnight salvo is due and has not been shown yet.
 *
 * Due means: it is January 1 (local) — the turn itself, or the same day
 * when the user was playing at midnight and only comes back to Home
 * later — and `seenYear` (the year already celebrated, kept in settings)
 * is not this year. On December 31 the salvo is never due early; after
 * January 1 it is never due late. Returns the year to celebrate, or 0.
 */
export function newYearSalvoDue(now = new Date(), seenYear = 0) {
  if (now.getMonth() !== 0 || now.getDate() !== 1) return 0;
  const year = now.getFullYear();
  return Number(seenYear) === year ? 0 : year;
}

/**
 * Milliseconds from `now` to the next January 1 midnight, when that
 * midnight is still today (December 31): the one timer the salvo needs,
 * armed only while the launcher is awake on Home. Null on other days.
 */
export function msToNewYearMidnight(now = new Date()) {
  const cd = newYearCountdown(now);
  return cd ? cd.ms : null;
}

/**
 * The year a review card talks about. In January it is the year that
 * just ended (the retrospective moment); the rest of the year it is the
 * current year so far. December 31 already counts as the year ending.
 */
export function reviewYear(now = new Date()) {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
}

function playtimeOf(game) {
  // Same rule as state.js: the larger of the launcher's own counter and
  // Steam's, in minutes.
  return Math.max(Number(game && game.playtime) || 0, Number(game && game.steamPlaytime) || 0);
}

/**
 * The year review, from data the launcher already keeps — no invented
 * numbers:
 *
 * - totalMinutes / mostPlayed: accumulated play time. The launcher keeps
 *   totals, not hours per year, so this is the recorded total, labelled
 *   as such; only when a baseline saved at an earlier year turn exists
 *   (`baseline`, { year, minutes, achievements }) does the review also
 *   carry the real delta of the reviewed year.
 * - achievements: the known unlocked total (what was read on this PC),
 *   or null when nothing was ever read; the year's delta only with a
 *   baseline.
 * - addedInYear: games whose addedAt falls in the reviewed year — when
 *   they entered this launcher's library, which is not always when they
 *   were bought. Games with no addedAt are counted in addedUnknown so
 *   the card can say so instead of pretending.
 * - librarySize: games in the library now (hidden ones excluded, apps
 *   excluded — the review is about games).
 */
export function yearReview(games, achievements, now = new Date(), baseline = null) {
  const year = reviewYear(now);
  const list = (Array.isArray(games) ? games : []).filter((g) => g && !g.app && !g.hidden);
  let totalMinutes = 0;
  let mostPlayed = null;
  let addedInYear = 0;
  let addedUnknown = 0;
  let playedInYear = 0;
  for (const game of list) {
    const minutes = playtimeOf(game);
    totalMinutes += minutes;
    if (minutes > 0 && (!mostPlayed || minutes > mostPlayed.minutes)) {
      mostPlayed = { id: game.id, name: game.name || '', minutes };
    }
    const added = Number(game.addedAt) || 0;
    if (!added) addedUnknown++;
    else if (new Date(added).getFullYear() === year) addedInYear++;
    const last = Math.max(Number(game.lastPlayed) || 0, Number(game.steamLastPlayed) || 0);
    if (last && new Date(last).getFullYear() === year) playedInYear++;
  }
  const ach = achievements && achievements.unlocked !== null && achievements.unlocked !== undefined
    && Number.isFinite(Number(achievements.unlocked))
    ? Number(achievements.unlocked)
    : null;
  const base = baseline && Number(baseline.year) === year ? baseline : null;
  return {
    year,
    librarySize: list.length,
    totalMinutes,
    mostPlayed,
    achievements: ach,
    addedInYear,
    addedUnknown,
    playedInYear,
    // Real per-year deltas, only from a baseline saved at the turn into
    // the reviewed year. Null when there is none: the card shows totals
    // and says why, instead of inventing a year number.
    yearMinutes: base ? Math.max(0, totalMinutes - (Number(base.minutes) || 0)) : null,
    yearAchievements: base && ach !== null && Number.isFinite(Number(base.achievements))
      ? Math.max(0, ach - Number(base.achievements))
      : null,
  };
}

/**
 * The baseline to keep for next year's review: totals at the turn into
 * `year` (saved on the first Home visit of January, or on December 31 —
 * the few hours either way are the honest price of no background watch).
 * Returns null when a baseline for that year already exists.
 */
export function yearBaselineDue(now = new Date(), existing = null) {
  const inWindow = (now.getMonth() === 11 && now.getDate() === 31) || now.getMonth() === 0;
  if (!inWindow) return null;
  const year = now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear();
  if (existing && Number(existing.year) === year) return null;
  return year;
}

export { DAY as NEW_YEAR_DAY_MS };
