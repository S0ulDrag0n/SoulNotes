// Vitest globals are available - no explicit imports needed
import { localDateKey, localYesterdayKey } from '../local-date';

// ---------------------------------------------------------------------------
// Day-boundary keys for the streak logic: local calendar, never UTC.
// (toISOString()'s date is the UTC day — at 20:00 in UTC-8 that is already
// tomorrow, which reset or double-counted streaks around the boundary.)
// ---------------------------------------------------------------------------

describe('localDateKey', () => {
  it('formats the LOCAL calendar date, zero-padded', () => {
    expect(localDateKey(new Date(2026, 0, 5, 23, 59, 59))).toBe('2026-01-05');
    expect(localDateKey(new Date(2026, 11, 31, 0, 30))).toBe('2026-12-31');
    expect(localDateKey(new Date(2026, 5, 9, 12, 0))).toBe('2026-06-09');
  });

  it('defaults to now', () => {
    const now = new Date();
    const expected = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    expect(localDateKey()).toBe(expected);
  });
});

describe('localYesterdayKey', () => {
  it('rolls over month and year boundaries by the local calendar', () => {
    expect(localYesterdayKey(new Date(2026, 0, 1, 0, 30))).toBe('2025-12-31');
    expect(localYesterdayKey(new Date(2026, 2, 1, 23, 0))).toBe('2026-02-28');
    expect(localYesterdayKey(new Date(2026, 5, 10, 20, 0))).toBe('2026-06-09');
  });
});
