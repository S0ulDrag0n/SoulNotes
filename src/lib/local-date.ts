/**
 * Local-calendar date keys for day-boundary logic (streaks).
 *
 * `new Date().toISOString().slice(0, 10)` is the UTC calendar date, not the
 * user's: at 20:00 in UTC-8 it is already "tomorrow" in UTC. Comparing that
 * against a locally-derived yesterday broke streaks around the evening /
 * midnight boundary (2026-12-18 scan): an evening review reset the streak,
 * or a same-day evening review incremented it a second time.
 */

/** 'YYYY-MM-DD' in the LOCAL timezone. */
export function localDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Key for the local calendar day before `date` (default: today). */
export function localYesterdayKey(date: Date = new Date()): string {
  const yesterday = new Date(date);
  yesterday.setDate(yesterday.getDate() - 1);
  return localDateKey(yesterday);
}
