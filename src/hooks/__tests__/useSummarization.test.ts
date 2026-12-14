// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import { useSummarization } from '../useSummarization';

// ---------------------------------------------------------------------------
// useSummarization: the 500ms debounce (re-armed on every transcript tick),
// unchanged-text skip, and unmount cleanup are the whole contract — and all
// were untested until 2026-12-14. DEBOUNCE_DELAY.summarization is 500ms.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({ summarizeMock: vi.fn() }));

vi.mock('@/lib/platform', () => ({
  getPlatform: () => ({
    summarization: { summarize: (...args: unknown[]) => h.summarizeMock(...args) },
  }),
}));

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    // let the summarize() promise chain settle
    await Promise.resolve();
    vi.advanceTimersByTime(0);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  h.summarizeMock.mockImplementation(async (text: string) => `SUM(${text})`);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useSummarization', () => {
  it('debounces: nothing fires before 500ms, then summarizes once', async () => {
    const { result } = renderHook(() => useSummarization());

    act(() => result.current.triggerSummarize('alpha'));
    expect(h.summarizeMock).not.toHaveBeenCalled();

    await advance(499);
    expect(h.summarizeMock).not.toHaveBeenCalled();

    await advance(1);
    expect(h.summarizeMock).toHaveBeenCalledTimes(1);
    expect(h.summarizeMock.mock.calls[0][0]).toBe('alpha');
    await act(async () => {}); // settle the summary state
    expect(result.current.summary).toBe('SUM(alpha)');
    expect(result.current.isSummarizing).toBe(false);
  });

  it('rapid transcript ticks coalesce into one call for the LATEST text', async () => {
    const { result } = renderHook(() => useSummarization());

    act(() => result.current.triggerSummarize('one'));
    await advance(300);
    act(() => result.current.triggerSummarize('one two'));
    await advance(300); // 300ms after the SECOND trigger, not the first
    expect(h.summarizeMock).not.toHaveBeenCalled();

    await advance(200);
    expect(h.summarizeMock).toHaveBeenCalledTimes(1);
    expect(h.summarizeMock.mock.calls[0][0]).toBe('one two');
  });

  it('skips text that was just summarized and ignores blank text', async () => {
    const { result } = renderHook(() => useSummarization());

    act(() => result.current.triggerSummarize('same'));
    await advance(500);
    expect(h.summarizeMock).toHaveBeenCalledTimes(1);

    act(() => result.current.triggerSummarize('same'));
    await advance(1000);
    expect(h.summarizeMock).toHaveBeenCalledTimes(1);

    act(() => result.current.triggerSummarize('   '));
    await advance(1000);
    expect(h.summarizeMock).toHaveBeenCalledTimes(1);
    expect(result.current.summary).toBe('SUM(same)');
  });

  it('a failed summarize leaves the previous summary intact', async () => {
    const { result } = renderHook(() => useSummarization());
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    act(() => result.current.triggerSummarize('good'));
    await advance(500);
    await act(async () => {});
    expect(result.current.summary).toBe('SUM(good)');

    h.summarizeMock.mockRejectedValueOnce(new Error('model down'));
    act(() => result.current.triggerSummarize('bad'));
    await advance(500);
    await act(async () => {});

    expect(result.current.summary).toBe('SUM(good)');
    expect(result.current.isSummarizing).toBe(false);
    spy.mockRestore();
  });

  it('unmounting cancels a pending debounce', async () => {
    const { result, unmount } = renderHook(() => useSummarization());

    act(() => result.current.triggerSummarize('gone'));
    unmount();
    await advance(1000);

    expect(h.summarizeMock).not.toHaveBeenCalled();
  });
});
