// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import type { TranscriptMessage } from '../useRealtimeTranscription';

const mocks = vi.hoisted(() => {
  const makeApi = () => ({
    isRealtime: false,
    isTranscribing: false,
    transcriptMessages: [] as TranscriptMessage[],
    startTranscription: vi.fn(async () => {}),
    stopTranscription: vi.fn(),
    sendAudioData: vi.fn(async () => {}),
    clearTranscript: vi.fn(),
    warmConnection: vi.fn(),
    sttDegraded: false,
    sttLastError: null as string | null,
    sttOnFallback: false,
  });
  return {
    mic: makeApi(),
    system: makeApi(),
    calls: [] as Record<string, unknown>[],
  };
});

vi.mock('@/hooks/useRealtimeTranscription', () => ({
  useRealtimeTranscription: (opts: Record<string, unknown>) => {
    mocks.calls.push(opts);
    const isSystem =
      opts.source === 'system' ||
      (opts.source === undefined && opts.useExternalAudio === true);
    return isSystem ? mocks.system : mocks.mic;
  },
}));

// eslint-disable-next-line import/first
import { useMultiSourceTranscription } from '../useMultiSourceTranscription';

const baseOpts = {
  baseUrl: 'http://audio.test:10109',
  model: 'nemotron-asr-stream',
  language: 'en',
  backendId: 'audio-cpp',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.calls.length = 0;
  mocks.mic.transcriptMessages = [];
  mocks.system.transcriptMessages = [];
});

describe('useMultiSourceTranscription', () => {
  it('web: keeps a single mic pipeline with no extra source tags or VAD instances', async () => {
    const { result } = renderHook(() =>
      useMultiSourceTranscription({ ...baseOpts, isDesktop: false }),
    );

    // Mic hook uses the web path; system hook is dormant (never started).
    expect(mocks.calls[0].useExternalAudio).toBe(false);
    expect(mocks.calls[0].source).toBeUndefined();
    expect(mocks.calls[0].vadService).toBeUndefined();
    expect(mocks.calls[1].source).toBeUndefined();
    expect(mocks.calls[1].vadService).toBeUndefined();

    await act(async () => {
      await result.current.startTranscription('dual');
    });
    expect(mocks.mic.startTranscription).toHaveBeenCalledTimes(1);
    expect(mocks.system.startTranscription).not.toHaveBeenCalled();

    act(() => result.current.stopTranscription());
    expect(mocks.mic.stopTranscription).toHaveBeenCalledTimes(1);
    expect(mocks.system.stopTranscription).not.toHaveBeenCalled();
  });

  it('desktop: runs separate tagged pipelines with distinct VAD instances', () => {
    renderHook(() =>
      useMultiSourceTranscription({ ...baseOpts, isDesktop: true }),
    );

    const micOpts = mocks.calls.find((o) => o.source === 'mic')!;
    const sysOpts = mocks.calls.find((o) => o.source === 'system')!;
    expect(micOpts.useExternalAudio).toBe(true);
    expect(sysOpts.useExternalAudio).toBe(true);
    expect(micOpts.vadService).toBeDefined();
    expect(sysOpts.vadService).toBeDefined();
    expect(micOpts.vadService).not.toBe(sysOpts.vadService);
  });

  it('desktop: starts only the active capture mode source pipeline(s)', async () => {
    const { result } = renderHook(() =>
      useMultiSourceTranscription({ ...baseOpts, isDesktop: true }),
    );

    await act(async () => {
      await result.current.startTranscription('system');
    });
    expect(mocks.mic.startTranscription).not.toHaveBeenCalled();
    expect(mocks.system.startTranscription).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    await act(async () => {
      await result.current.startTranscription('dual');
    });
    expect(mocks.mic.startTranscription).toHaveBeenCalledTimes(1);
    expect(mocks.system.startTranscription).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    await act(async () => {
      await result.current.startTranscription('microphone');
    });
    expect(mocks.mic.startTranscription).toHaveBeenCalledTimes(1);
    expect(mocks.system.startTranscription).not.toHaveBeenCalled();
  });

  it('desktop: routes chunks by source, merges messages chronologically and joins finals only', () => {
    const { result } = renderHook(() =>
      useMultiSourceTranscription({ ...baseOpts, isDesktop: true }),
    );

    act(() => {
      result.current.sendAudioData(new Int16Array([1]), 'mic');
      result.current.sendAudioData(new Int16Array([2]), 'system');
    });
    expect(mocks.mic.sendAudioData).toHaveBeenCalledWith(new Int16Array([1]));
    expect(mocks.system.sendAudioData).toHaveBeenCalledWith(new Int16Array([2]));

    mocks.mic.transcriptMessages = [
      { id: 'm1', text: 'mic later', timestamp: new Date(2000), source: 'mic' },
      { id: 'm2', text: 'mic partial', timestamp: new Date(3000), source: 'mic', isStreaming: true },
    ];
    mocks.system.transcriptMessages = [
      { id: 's1', text: 'system first', timestamp: new Date(1000), source: 'system' },
    ];
    const { result: rerendered } = renderHook(() =>
      useMultiSourceTranscription({ ...baseOpts, isDesktop: true }),
    );

    expect(rerendered.current.transcriptMessages.map((m) => m.id)).toEqual(['s1', 'm1', 'm2']);
    expect(rerendered.current.transcript).toBe('system first mic later');
    expect(rerendered.current.transcriptMessages.map((m) => m.source)).toEqual(['system', 'mic', 'mic']);
  });

  it('imports an external transcript (file/history) and clears it again', () => {
    const { result } = renderHook(() =>
      useMultiSourceTranscription({ ...baseOpts, isDesktop: false }),
    );

    act(() => {
      result.current.importTranscript([
        {
          id: 'f1',
          text: 'uploaded line',
          timestamp: new Date(5000),
          source: 'file',
        },
      ]);
    });
    expect(result.current.transcriptMessages).toHaveLength(1);
    expect(result.current.transcriptMessages[0].source).toBe('file');
    expect(result.current.transcriptMessages[0].isStreaming).toBe(false);
    expect(result.current.transcript).toBe('uploaded line');
    expect(mocks.mic.clearTranscript).toHaveBeenCalledTimes(1);

    act(() => result.current.clearTranscript());
    expect(result.current.transcriptMessages).toEqual([]);
    expect(result.current.transcript).toBe('');
  });

  it('a fresh live start drops an imported transcript', async () => {
    const { result } = renderHook(() =>
      useMultiSourceTranscription({ ...baseOpts, isDesktop: false }),
    );
    act(() => {
      result.current.importTranscript([
        { id: 'f1', text: 'old file', timestamp: new Date(1), source: 'file' },
      ]);
    });
    expect(result.current.transcriptMessages).toHaveLength(1);
    await act(async () => {
      await result.current.startTranscription('microphone');
    });
    expect(result.current.transcriptMessages).toEqual([]);
  });

  it('desktop: clear and stop cover both source pipelines', () => {
    const { result } = renderHook(() =>
      useMultiSourceTranscription({ ...baseOpts, isDesktop: true }),
    );

    act(() => {
      result.current.clearTranscript();
      result.current.stopTranscription();
      result.current.warmConnection();
    });
    expect(mocks.mic.clearTranscript).toHaveBeenCalledTimes(1);
    expect(mocks.system.clearTranscript).toHaveBeenCalledTimes(1);
    expect(mocks.mic.stopTranscription).toHaveBeenCalledTimes(1);
    expect(mocks.system.stopTranscription).toHaveBeenCalledTimes(1);
    expect(mocks.mic.warmConnection).toHaveBeenCalledTimes(1);
    expect(mocks.system.warmConnection).toHaveBeenCalledTimes(1);
  });
});
