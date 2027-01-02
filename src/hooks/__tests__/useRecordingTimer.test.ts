// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import { formatRecordingDuration, useRecordingTimer } from '../useRecordingTimer';

describe('formatRecordingDuration', () => {
  it('formats seconds as mm:ss and h:mm:ss past an hour', () => {
    expect(formatRecordingDuration(0)).toBe('00:00');
    expect(formatRecordingDuration(9)).toBe('00:09');
    expect(formatRecordingDuration(62)).toBe('01:02');
    expect(formatRecordingDuration(3599)).toBe('59:59');
    expect(formatRecordingDuration(3600)).toBe('1:00:00');
    expect(formatRecordingDuration(3725)).toBe('1:02:05');
    expect(formatRecordingDuration(-5)).toBe('00:00');
  });
});

describe('useRecordingTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts at 0 when recording starts, ticks each second, and resets on stop', () => {
    const { result, rerender } = renderHook(({ on }) => useRecordingTimer(on), {
      initialProps: { on: false },
    });
    expect(result.current).toBe(0);

    rerender({ on: true });
    expect(result.current).toBe(0);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current).toBe(1);

    act(() => {
      vi.advanceTimersByTime(61000);
    });
    expect(result.current).toBe(62);

    rerender({ on: false });
    expect(result.current).toBe(0);
  });
});
