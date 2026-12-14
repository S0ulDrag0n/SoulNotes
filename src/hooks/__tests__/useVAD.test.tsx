// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import { useVAD, filterAudioByVAD } from '../useVAD';
import { downsample24to16 } from '@/lib/vad-service';
import type { VADResult } from '@/lib/vad-service';

// ---------------------------------------------------------------------------
// useVAD is the React wrapper around the VadService singleton used by the
// capture panels. What is pinned here is the WRAPPER contract (the service
// itself has its own frame-accounting suite): pass-through when disabled or
// unsupported-rate, auto-initialize on first processAudio (once), 24k ->
// 16k resampling before the service, transition-only speech callbacks, and
// reset/resetFull delegation. The service factory is mocked; the real
// downsample24to16 stays in play.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  service: null as unknown as Record<string, ReturnType<typeof vi.fn>>,
}));

vi.mock('@/lib/vad-service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/vad-service')>();
  const service = {
    initialize: vi.fn().mockResolvedValue(undefined),
    processInt16: vi.fn(),
    addToPreBuffer: vi.fn(),
    getAndClearPreBuffer: vi.fn(() => new Int16Array([7, 8])),
    reset: vi.fn(),
    resetFull: vi.fn(),
  };
  h.service = service;
  return { ...actual, getVadService: () => service };
});

function vadResult(over: Partial<VADResult> = {}): VADResult {
  return { isSpeech: false, confidence: 0.1, speechStart: false, speechEnd: false, ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.service.initialize.mockResolvedValue(undefined);
  h.service.processInt16.mockResolvedValue(vadResult());
  h.service.getAndClearPreBuffer.mockReturnValue(new Int16Array([7, 8]));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useVAD', () => {
  it('disabled: every chunk passes through as speech without ever touching the service', async () => {
    const { result } = renderHook(() => useVAD({ enabled: false }));
    expect(result.current.isEnabled).toBe(false);

    let res: VADResult | undefined;
    await act(async () => {
      res = await result.current.processAudio(new Int16Array(160), 16000);
    });

    expect(res).toMatchObject({ isSpeech: true, confidence: 1.0, speechStart: false, speechEnd: false });
    expect(h.service.initialize).not.toHaveBeenCalled();
    expect(h.service.processInt16).not.toHaveBeenCalled();
  });

  it('initialize() is idempotent, even when called concurrently', async () => {
    const { result } = renderHook(() => useVAD());

    await act(async () => {
      await Promise.all([result.current.initialize(), result.current.initialize()]);
    });

    expect(h.service.initialize).toHaveBeenCalledTimes(1);
    expect(result.current.isReady).toBe(true);
  });

  it('a failed initialize surfaces, keeps isReady false, and is retriable', async () => {
    h.service.initialize.mockRejectedValueOnce(new Error('onnx glue mismatch'));
    const { result } = renderHook(() => useVAD());

    await expect(
      act(async () => {
        await result.current.initialize();
      })
    ).rejects.toThrow('onnx glue mismatch');
    expect(result.current.isReady).toBe(false);

    // The in-flight guard was released, so a retry can proceed.
    await act(async () => {
      await result.current.initialize();
    });
    expect(result.current.isReady).toBe(true);
  });

  it('processAudio auto-initializes once and resamples 24kHz down to the VAD rate', async () => {
    const { result } = renderHook(() => useVAD());
    const pcm24 = new Int16Array(240).fill(100);

    await act(async () => {
      await result.current.processAudio(pcm24, 24000);
    });
    await act(async () => {
      await result.current.processAudio(pcm24, 24000);
    });

    expect(h.service.initialize).toHaveBeenCalledTimes(1);
    expect(result.current.isReady).toBe(true);

    // Both calls hit the service with the REAL downsampled length (24k->16k).
    const fed = h.service.processInt16.mock.calls[0][0] as Int16Array;
    expect(fed).toHaveLength(downsample24to16(pcm24).length);
    expect(h.service.addToPreBuffer).toHaveBeenCalledTimes(2);

    // 16kHz input reaches the service untouched.
    const pcm16 = new Int16Array(160).fill(50);
    await act(async () => {
      await result.current.processAudio(pcm16, 16000);
    });
    expect(h.service.processInt16.mock.calls[2][0]).toBe(pcm16);
  });

  it('an unsupported sample rate warns and passes the chunk through', async () => {
    const { result } = renderHook(() => useVAD());
    await act(async () => result.current.initialize());
    h.service.processInt16.mockClear();

    let res: VADResult | undefined;
    await act(async () => {
      res = await result.current.processAudio(new Int16Array(80), 48000);
    });

    expect(res!.isSpeech).toBe(true);
    expect(h.service.processInt16).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('Unsupported sample rate 48000'));
  });

  it('speech callbacks fire only on transitions (never twice per utterance)', async () => {
    const onSpeechStart = vi.fn();
    const onSpeechEnd = vi.fn();
    const { result } = renderHook(() => useVAD({ onSpeechStart, onSpeechEnd }));
    await act(async () => result.current.initialize());

    h.service.processInt16.mockResolvedValueOnce(vadResult({ isSpeech: true, speechStart: true, confidence: 0.9 }));
    await act(async () => result.current.processAudio(new Int16Array(160), 16000));
    expect(onSpeechStart).toHaveBeenCalledTimes(1);
    expect(result.current.isSpeech).toBe(true);

    // Speech continuing: no re-fire.
    h.service.processInt16.mockResolvedValueOnce(vadResult({ isSpeech: true, confidence: 0.9 }));
    await act(async () => result.current.processAudio(new Int16Array(160), 16000));
    expect(onSpeechStart).toHaveBeenCalledTimes(1);

    // End: fires once, even if the service repeats speechEnd.
    h.service.processInt16.mockResolvedValue(vadResult({ speechEnd: true }));
    await act(async () => result.current.processAudio(new Int16Array(160), 16000));
    expect(onSpeechEnd).toHaveBeenCalledTimes(1);
    await act(async () => result.current.processAudio(new Int16Array(160), 16000));
    expect(onSpeechEnd).toHaveBeenCalledTimes(1);
  });

  it('reset clears debounce state but keeps the model; resetFull clears both', async () => {
    const { result } = renderHook(() => useVAD());
    await act(async () => result.current.initialize());

    act(() => result.current.reset());
    expect(h.service.reset).toHaveBeenCalledTimes(1);
    expect(h.service.resetFull).not.toHaveBeenCalled();

    act(() => result.current.resetFull());
    expect(h.service.resetFull).toHaveBeenCalledTimes(1);
  });

  it('disabling mid-session resets the service state', async () => {
    const { result } = renderHook(() => useVAD());
    await act(async () => result.current.initialize());

    act(() => result.current.setEnabled(false));
    expect(result.current.isEnabled).toBe(false);
    expect(h.service.reset).toHaveBeenCalledTimes(1);
  });

  it('getPreBuffer hands over (and clears) the service pre-buffer; empty without a service', async () => {
    const fresh = renderHook(() => useVAD());
    expect(fresh.result.current.getPreBuffer()).toHaveLength(0); // pre-init

    const { result } = renderHook(() => useVAD());
    await act(async () => {
      await result.current.initialize();
    });
    expect(Array.from(result.current.getPreBuffer())).toEqual([7, 8]);
    expect(h.service.getAndClearPreBuffer).toHaveBeenCalledTimes(1);
  });

  it('unmount resetFull-s the shared service but never disposes it', async () => {
    const { result, unmount } = renderHook(() => useVAD());
    await act(async () => {
      await result.current.initialize();
    });
    expect(h.service.resetFull).not.toHaveBeenCalled();

    unmount();
    expect(h.service.resetFull).toHaveBeenCalledTimes(1);
  });
});

describe('filterAudioByVAD', () => {
  const chunk = new Int16Array([1, 2, 3]);
  const pre = new Int16Array([9, 9]);

  it('speech start prepends the pre-buffered lead-in', () => {
    const out = filterAudioByVAD(vadResult({ isSpeech: true, speechStart: true }), chunk, pre, []);
    expect(Array.from(out!)).toEqual([9, 9, 1, 2, 3]);
  });

  it('ongoing speech forwards the chunk unchanged', () => {
    const out = filterAudioByVAD(vadResult({ isSpeech: true }), chunk, pre, [chunk]);
    expect(out).toBe(chunk); // same reference — no copying during speech
  });

  it('speech end flushes the whole accumulated buffer', () => {
    const out = filterAudioByVAD(
      vadResult({ speechEnd: true }),
      new Int16Array([4, 5]),
      pre,
      [new Int16Array([1, 2]), new Int16Array([3])]
    );
    expect(Array.from(out!)).toEqual([1, 2, 3]);
  });

  it('speech end with an empty buffer yields nothing to send', () => {
    expect(filterAudioByVAD(vadResult({ speechEnd: true }), chunk, pre, [])).toBeNull();
  });

  it('silence yields nothing (and speechStart wins over the isSpeech branch)', () => {
    expect(filterAudioByVAD(vadResult(), chunk, pre, [])).toBeNull();
    // A result carrying BOTH flags takes the pre-buffer path, not the raw
    // chunk — pins the branch order of the function.
    const both = filterAudioByVAD(vadResult({ isSpeech: true, speechStart: true, speechEnd: true }), chunk, pre, [chunk]);
    expect(Array.from(both!)).toEqual([9, 9, 1, 2, 3]);
  });
});
