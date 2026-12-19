// Vitest globals are available - no explicit imports needed
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, renderHook } from '@testing-library/react';

// ---------------------------------------------------------------------------
// src/app/page.tsx (the Live Transcribe page) — first unit coverage for the
// page-level orchestration. The hooks + panels are stubbed; the REAL zustand
// stores and the real unmount-cleanup effect are exercised.
//
// Regression pinned here (2026-12-18 scan): the "stop capture on unmount"
// effect listed isRecording in its deps, so its cleanup also ran on every
// recording toggle — firing a SECOND stopTranscription()/stopCapture() right
// after every Stop click.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  isDesktop: false,
  isTranscribing: false,
  isTranslating: false,
  stopTranscription: vi.fn(),
  startTranscription: vi.fn(async () => {}),
  stopCapture: vi.fn(async () => {}),
  startCapture: vi.fn(async () => {}),
  clearTranscript: vi.fn(),
  clearTranslation: vi.fn(),
  clearSummary: vi.fn(),
  triggerTranslate: vi.fn(),
  triggerSummarize: vi.fn(),
  warmConnection: vi.fn(),
  setOnAudioChunk: vi.fn(),
  realtimeOpts: null as Record<string, unknown> | null,
  translationOpts: null as Record<string, unknown> | null,
  captureProps: null as { onStartRecording: () => Promise<void> | void; onStopRecording: () => void } | null,
  transcriptProps: null as { onClear: () => void } | null,
}));

vi.mock('@/utils/platform', () => ({ isDesktopMode: () => h.isDesktop }));
vi.mock('@/lib/desktop-bootstrap', () => ({ bootstrapDesktopAudio: vi.fn() }));
vi.mock('@/utils/text', () => ({ saveToFile: vi.fn(), formatTranscriptForSave: vi.fn(() => '') }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ isDarkMode: false, toggleDarkMode: vi.fn() }) }));
vi.mock('@/hooks/useAudioDevices', () => ({
  useAudioDevices: () => ({ micDevices: [], systemDevices: [] }),
}));
vi.mock('@/hooks/useTauriAudioCapture', () => ({
  useTauriAudioCapture: () => ({
    startCapture: h.startCapture,
    stopCapture: h.stopCapture,
    setOnAudioChunk: h.setOnAudioChunk,
  }),
}));
vi.mock('@/hooks/useRealtimeTranscription', () => ({
  useRealtimeTranscription: (opts: Record<string, unknown>) => {
    h.realtimeOpts = opts;
    return {
      isRealtime: false,
      isTranscribing: h.isTranscribing,
      transcript: '',
      transcriptMessages: [],
      startTranscription: h.startTranscription,
      stopTranscription: h.stopTranscription,
      sendAudioData: vi.fn(),
      clearTranscript: h.clearTranscript,
      warmConnection: h.warmConnection,
      sttDegraded: false,
      sttLastError: null,
      sttOnFallback: false,
    };
  },
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: (opts: Record<string, unknown>) => {
    h.translationOpts = opts;
    return {
      translation: '',
      translationMessages: [],
      isTranslating: h.isTranslating,
      triggerTranslate: h.triggerTranslate,
      clearTranslation: h.clearTranslation,
    };
  },
}));
vi.mock('@/hooks/useSummarization', () => ({
  useSummarization: () => ({
    summary: '',
    isSummarizing: false,
    triggerSummarize: h.triggerSummarize,
    clearSummary: h.clearSummary,
  }),
}));
vi.mock('@/components/StatusBar', () => ({ StatusBar: () => null }));
vi.mock('@/components/CapturePanel', () => ({
  CapturePanel: (props: { onStartRecording: () => Promise<void> | void; onStopRecording: () => void }) => {
    h.captureProps = props;
    return null;
  },
}));
vi.mock('@/components/TranscriptPanel', () => ({
  TranscriptPanel: (props: { onClear: () => void }) => {
    h.transcriptProps = props;
    return null;
  },
}));
vi.mock('@/components/TranslationPanel', () => ({ TranslationPanel: () => null }));
vi.mock('@/components/SummaryPanel', () => ({ SummaryPanel: () => null }));

// eslint-disable-next-line import/first
import Home from '../page';
// eslint-disable-next-line import/first
import { useTranscribeState } from '@/stores/transcribeStore';
// eslint-disable-next-line import/first
import { useAppStoreInternal } from '@/stores/appStore';

function resetRecordingStore() {
  const { result, unmount } = renderHook(() => useTranscribeState());
  act(() => result.current.reset());
  unmount();
}

beforeEach(() => {
  vi.clearAllMocks();
  h.isDesktop = false;
  h.isTranscribing = false;
  h.isTranslating = false;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
  useAppStoreInternal.getState().resetToDefaults();
  resetRecordingStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Home (Live Transcribe page)', () => {
  it('toggling recording does NOT run the unmount cleanup (no double stop)', () => {
    const { unmount } = render(<Home />);
    const store = renderHook(() => useTranscribeState());

    act(() => store.result.current.setRecording(true));
    // The Stop button path calls stopTranscription() itself; the state toggle
    // must not trigger a second stop from the cleanup effect.
    act(() => store.result.current.setRecording(false));

    expect(h.stopTranscription).not.toHaveBeenCalled();
    expect(h.stopCapture).not.toHaveBeenCalled();

    // Idle unmount: nothing to clean up.
    unmount();
    expect(h.stopTranscription).not.toHaveBeenCalled();
  });

  it('unmounting WHILE recording resets the store and stops capture exactly once', () => {
    const { unmount } = render(<Home />);
    const store = renderHook(() => useTranscribeState());

    act(() => store.result.current.setRecording(true));
    expect(store.result.current.isRecording).toBe(true);

    unmount();

    expect(h.stopTranscription).toHaveBeenCalledTimes(1);
    expect(store.result.current.isRecording).toBe(false);
    expect(h.stopCapture).not.toHaveBeenCalled(); // web: no Tauri capture
  });

  it('desktop: unmounting while recording also stops the Tauri capture', () => {
    h.isDesktop = true;
    const { unmount } = render(<Home />);
    const store = renderHook(() => useTranscribeState());

    act(() => store.result.current.setRecording(true));
    unmount();

    // Desktop runs two source pipelines (mic + system), each stops its transport.
    expect(h.stopTranscription).toHaveBeenCalledTimes(2);
    expect(h.stopCapture).toHaveBeenCalledTimes(1);
  });

  it('passes the resolved source locale to the transcription + translation hooks', () => {
    useAppStoreInternal.getState().setSourceLanguage('zh', 'simplified');
    render(<Home />);

    expect(h.realtimeOpts?.language).toBe('zh-CN');
    expect(h.translationOpts?.sourceLanguage).toBe('zh-CN');

    act(() => useAppStoreInternal.getState().setSourceLanguage('ja'));
    // (the page re-renders on the store change via useAppState)
  });

  it('passes the selected target language to the translation hook', () => {
    useAppStoreInternal.getState().setTargetLanguage('ja');
    render(<Home />);
    expect(h.translationOpts?.targetLanguage).toBe('ja');
  });

  it('publishes processing state into the transcribe store (CapturePanel "Processing…")', () => {
    const store = renderHook(() => useTranscribeState());
    const { rerender } = render(<Home />);
    expect(store.result.current.isProcessing).toBe(false);

    h.isTranslating = true;
    rerender(<Home />);
    expect(store.result.current.isProcessing).toBe(true);

    h.isTranslating = false;
    h.isTranscribing = true;
    rerender(<Home />);
    expect(store.result.current.isProcessing).toBe(true);

    h.isTranscribing = false;
    rerender(<Home />);
    expect(store.result.current.isProcessing).toBe(false);
  });

  it('Clear transcript cascades to translation and summary', () => {
    render(<Home />);
    // Baseline: with source==target the mount effect already cleared translation.
    const translationBefore = h.clearTranslation.mock.calls.length;
    const summaryBefore = h.clearSummary.mock.calls.length;

    act(() => h.transcriptProps!.onClear());

    expect(h.clearTranscript).toHaveBeenCalledTimes(1);
    expect(h.clearTranslation.mock.calls.length - translationBefore).toBe(1);
    expect(h.clearSummary.mock.calls.length - summaryBefore).toBe(1);
  });

  it('starting a recording drops stale translation + summary alongside the transcript wipe', async () => {
    render(<Home />);
    const translationBefore = h.clearTranslation.mock.calls.length;
    const summaryBefore = h.clearSummary.mock.calls.length;

    await act(async () => {
      await h.captureProps!.onStartRecording();
    });

    expect(h.startTranscription).toHaveBeenCalledTimes(1);
    expect(h.clearTranslation.mock.calls.length - translationBefore).toBe(1);
    expect(h.clearSummary.mock.calls.length - summaryBefore).toBe(1);
  });

  it('starting a recording + desktop chunk wiring logs nothing to console.error', async () => {
    h.isDesktop = true;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<Home />);

    await act(async () => {
      await h.captureProps!.onStartRecording();
    });
    // The desktop audio callback fires ~6×/s in real capture — it must stay silent.
    const onChunk = h.setOnAudioChunk.mock.calls[0][0] as (
      chunk: Int16Array,
      rate: number,
      source: string
    ) => void;
    onChunk(new Int16Array(4), 24000, 'mic');

    expect(errorSpy).not.toHaveBeenCalled();
  });
});
