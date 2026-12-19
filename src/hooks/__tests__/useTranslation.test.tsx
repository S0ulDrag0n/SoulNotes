// Vitest globals are available - no explicit imports needed
import { renderHook, act, waitFor } from '@testing-library/react';
import { useTranslation } from '../useTranslation';

// ---------------------------------------------------------------------------
// useTranslation drives the live translation panel: delta tracking against a
// growing transcript, one-in-flight queueing, streaming-partial -> final
// message lifecycle, and reset on language change / transcript rewrite.
// Untested until 2026-12-14. The platform adapter is the seam; the real
// text-chunking utils stay in play (max chunk = 300ms*6 = 1800 chars, far
// above anything these tests send, so one trigger = one request).
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({ translateMock: vi.fn() }));

vi.mock('@/lib/platform', () => ({
  getPlatform: () => ({
    translation: { translate: (...args: unknown[]) => h.translateMock(...args) },
  }),
}));

/** Default adapter behavior: stream one cumulative chunk, then finish. */
function echoAdapter() {
  h.translateMock.mockImplementation(async (text: string, _opts: unknown, onChunk: (c: string) => unknown) => {
    await onChunk(`T[${text}]`);
  });
}

function renderTranslation(opts = { sourceLanguage: 'zh-CN', targetLanguage: 'en' }) {
  return renderHook(() => useTranslation(opts));
}

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  echoAdapter();
});

describe('useTranslation', () => {
  it('sends the first transcript and lands a final message + joined translation', async () => {
    const { result } = renderTranslation();

    act(() => result.current.triggerTranslate('你好'));

    // Wait on the SETTLED state: a bare length-1 check can pass on the
    // streaming message before the final message replaces it.
    await waitFor(() => expect(result.current.translation).toBe('T[你好]'));
    await waitFor(() => expect(result.current.isTranslating).toBe(false));
    expect(h.translateMock).toHaveBeenCalledTimes(1);
    expect(h.translateMock.mock.calls[0][0]).toBe('你好');
    expect(h.translateMock.mock.calls[0][1]).toEqual({ sourceLanguage: 'zh-CN', targetLanguage: 'en' });
    expect(result.current.translationMessages[0].text).toBe('T[你好]');
    expect(result.current.translation).toBe('T[你好]');
    expect(result.current.isTranslating).toBe(false);
  });

  it('translates only the DELTA as the transcript grows', async () => {
    const { result } = renderTranslation();

    act(() => result.current.triggerTranslate('你好'));
    await flush();
    act(() => result.current.triggerTranslate('你好，世界'));
    await flush();

    expect(h.translateMock).toHaveBeenCalledTimes(2);
    expect(h.translateMock.mock.calls[1][0]).toBe('，世界');
    expect(result.current.translationMessages.map(m => m.text)).toEqual(['T[你好]', 'T[，世界]']);
    expect(result.current.translation).toBe('T[你好] T[，世界]');
  });

  it('ignores a repeated identical transcript', async () => {
    const { result } = renderTranslation();

    act(() => result.current.triggerTranslate('你好'));
    await flush();
    act(() => result.current.triggerTranslate('你好'));
    await flush();

    expect(h.translateMock).toHaveBeenCalledTimes(1);
  });

  it('a non-prefix transcript rewrite resets the panel and re-sends in full', async () => {
    const { result } = renderTranslation();

    act(() => result.current.triggerTranslate('你好'));
    await flush();
    act(() => result.current.triggerTranslate('再见'));
    await flush();

    expect(h.translateMock).toHaveBeenCalledTimes(2);
    expect(h.translateMock.mock.calls[1][0]).toBe('再见');
    // Old translation wiped: the panel shows only the new one.
    expect(result.current.translationMessages.map(m => m.text)).toEqual(['T[再见]']);
    expect(result.current.translation).toBe('T[再见]');
  });

  it('switching language wipes state and re-routes subsequent requests', async () => {
    const { result, rerender } = renderHook(
      ({ opts }: { opts: { sourceLanguage: string; targetLanguage: string } }) => useTranslation(opts),
      { initialProps: { opts: { sourceLanguage: 'zh-CN', targetLanguage: 'en' } } }
    );

    act(() => result.current.triggerTranslate('你好'));
    await flush();
    expect(result.current.translationMessages).toHaveLength(1);

    rerender({ opts: { sourceLanguage: 'ja', targetLanguage: 'en' } });
    act(() => result.current.triggerTranslate('さよなら'));
    await flush();

    expect(h.translateMock).toHaveBeenCalledTimes(2);
    expect(h.translateMock.mock.calls[1][1]).toEqual({ sourceLanguage: 'ja', targetLanguage: 'en' });
    expect(result.current.translationMessages.map(m => m.text)).toEqual(['T[さよなら]']);
  });

  it('streams one partial message that the final answer replaces (never stacks)', async () => {
    let release!: () => void;
    h.translateMock.mockImplementation(async (text: string, _o: unknown, onChunk: (c: string) => unknown) => {
      await onChunk('Hel');
      await new Promise<void>((res) => (release = res));
      await onChunk('lo');
    });
    const { result } = renderTranslation();

    act(() => result.current.triggerTranslate('hola'));

    // Deterministically paused mid-stream: exactly ONE (streaming) message.
    await waitFor(() => expect(result.current.translationMessages).toHaveLength(1));
    expect(result.current.translationMessages[0].text).toBe('Hel');
    expect(result.current.isTranslating).toBe(true);

    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 0));
    });
    // ...and it holds the accumulated final text, not two rows.
    expect(result.current.translationMessages).toHaveLength(1);
    expect(result.current.translationMessages[0].text).toBe('Hello');
    expect(result.current.isTranslating).toBe(false);
  });

  it('serializes requests: only one in flight, buffered deltas drain after', async () => {
    const inFlight: string[] = [];
    const release: Array<() => void> = [];
    h.translateMock.mockImplementation(
      (text: string, _o: unknown, onChunk: (c: string) => unknown) => {
        inFlight.push(text);
        return new Promise<void>(async (resolve) => {
          release.push(() => {
            onChunk(`T[${text}]`);
            resolve();
          });
        });
      }
    );
    const { result } = renderTranslation();

    act(() => result.current.triggerTranslate('你好'));
    await act(async () => {});
    expect(inFlight).toEqual(['你好']);

    // Transcript grows while request #1 hangs — delta must BUFFER, not race.
    act(() => result.current.triggerTranslate('你好，世界'));
    await act(async () => {});
    expect(inFlight).toEqual(['你好']);

    // Release #1 -> queue drains request #2 with only the delta.
    await act(async () => {
      release[0]();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(inFlight).toEqual(['你好', '，世界']);

    await act(async () => {
      release[1]();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(result.current.translation).toBe('T[你好] T[，世界]');
  });

  it('a failed request is swallowed (no crash, panel keeps prior output)', async () => {
    h.translateMock.mockRejectedValueOnce(new Error('up down'));
    const { result } = renderTranslation();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    act(() => result.current.triggerTranslate('你好'));
    await flush();

    expect(result.current.translation).toBe('');
    expect(result.current.isTranslating).toBe(false);
    spy.mockRestore();
  });

  it('clearTranslation empties the panel and re-sends fresh on next trigger', async () => {
    const { result } = renderTranslation();

    act(() => result.current.triggerTranslate('你好'));
    await flush();

    act(() => result.current.clearTranslation());
    expect(result.current.translation).toBe('');
    expect(result.current.translationMessages).toEqual([]);

    // Same transcript again is treated as new after a clear.
    act(() => result.current.triggerTranslate('你好'));
    await flush();
    expect(h.translateMock).toHaveBeenCalledTimes(2);
  });

  it('uses the resolved return value when an adapter emits no chunk callbacks', async () => {
    h.translateMock.mockResolvedValue('Resolved without streaming');
    const { result } = renderTranslation();

    act(() => result.current.triggerTranslate('你好'));
    await waitFor(() => expect(result.current.translation).toBe('Resolved without streaming'));
    await waitFor(() => expect(result.current.isTranslating).toBe(false));
    expect(result.current.translationMessages.map(m => m.text)).toEqual(['Resolved without streaming']);
  });

  it('streaming placeholder ids are unique across takes even when Date.now is frozen', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      let release!: () => void;
      h.translateMock.mockImplementation(async (text: string, _o: unknown, onChunk: (c: string) => unknown) => {
        await onChunk(`T[${text}]`);
        await new Promise<void>((res) => {
          release = res;
        });
      });
      const { result } = renderTranslation();

      act(() => result.current.triggerTranslate('one'));
      await waitFor(() => expect(result.current.translationMessages).toHaveLength(1));
      const firstStreamingId = result.current.translationMessages[0].id;
      expect(firstStreamingId).toMatch(/^translating-/);
      await act(async () => {
        release();
        await new Promise((r) => setTimeout(r, 0));
      });

      act(() => result.current.triggerTranslate('one two'));
      await waitFor(() => expect(result.current.translationMessages).toHaveLength(2));
      const secondStreamingId = result.current.translationMessages[1].id;
      expect(secondStreamingId).toMatch(/^translating-/);
      // Old id: `translating-<Date.now()>` — equal here, so updating one
      // placeholder text could hit both entries.
      expect(secondStreamingId).not.toBe(firstStreamingId);
      await act(async () => {
        release();
        await new Promise((r) => setTimeout(r, 0));
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('restoreTranslation hydrates saved text and skips re-translating the same transcript', async () => {
    const { result } = renderTranslation();
    act(() =>
      result.current.restoreTranslation(
        'Saved translation',
        [{ id: 't1', text: 'Saved translation', timestamp: new Date(1000) }],
        'hello world',
        'zh-CN|en',
      ),
    );

    expect(result.current.translation).toBe('Saved translation');
    expect(result.current.translationMessages).toHaveLength(1);

    act(() => result.current.triggerTranslate('hello world'));
    await flush();
    expect(h.translateMock).not.toHaveBeenCalled();

    act(() => result.current.triggerTranslate('hello world again'));
    await flush();
    expect(h.translateMock).toHaveBeenCalledTimes(1);
  });

  it('restoreTranslation with empty text allows the transcript to be translated', async () => {
    const { result } = renderTranslation();
    act(() => result.current.restoreTranslation('', [], 'hello'));
    act(() => result.current.triggerTranslate('hello'));
    await flush();
    expect(h.translateMock).toHaveBeenCalledTimes(1);
  });
});
