// Vitest globals are available - no explicit imports needed
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, renderHook, waitFor, fireEvent, screen } from '@testing-library/react';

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
  captureProps: null as {
    onStartRecording: () => Promise<void> | void;
    onStopRecording: () => void;
    onFileTranscribe?: (file: File) => Promise<void> | void;
  } | null,
  transcriptProps: null as {
    onClear: () => void;
    transcriptMessages?: Array<{ id: string; text: string; timestamp: Date; source?: string }>;
  } | null,
  historyProps: null as {
    sessions: unknown[];
    onLoad?: (session: unknown) => void;
    onDelete?: (id: string) => void;
  } | null,
  transcriptMessages: [] as Array<{ id: string; text: string; timestamp: Date; source?: string }>,
  fileTranscribe: vi.fn(async (..._args: unknown[]) => null as unknown),
  fileState: { isTranscribing: false, progress: null as string | null, error: null as string | null },
  clearFileError: vi.fn(),
  persistSession: vi.fn(async (_input: unknown) => ({})),
  renameSession: vi.fn(async (_id: string, _title: string) => {}),
  removeSession: vi.fn(async (_id: string) => {}),
  clearHistory: vi.fn(async () => {}),
  historySessions: [] as unknown[],
  restoreTranslation: vi.fn(),
  restoreSummary: vi.fn(),
  speakerState: {
    enabled: false,
    status: 'off',
    error: null,
    voiceprints: [] as Array<{ id: string; name: string | null }>,
    speakerLabel: (id: string) => (id === 'voice-1' ? 'Alice' : null),
    speakerName: (id: string) => (id === 'voice-1' ? 'Alice' : null),
    setEnabled: vi.fn(async (_on: boolean) => {}),
    rename: vi.fn(async (_id: string, _name: string) => {}),
    remove: vi.fn(async (_id: string) => {}),
  },
  fullscreenEnter: vi.fn(async () => {}),
  fullscreenExit: vi.fn(async () => {}),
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
      transcript: h.transcriptMessages.map((m) => m.text).join(' '),
      transcriptMessages: h.transcriptMessages,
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
      restoreTranslation: h.restoreTranslation,
    };
  },
}));
vi.mock('@/hooks/useSummarization', () => ({
  useSummarization: () => ({
    summary: '',
    isSummarizing: false,
    triggerSummarize: h.triggerSummarize,
    clearSummary: h.clearSummary,
    restoreSummary: h.restoreSummary,
  }),
}));
vi.mock('@/hooks/useFileTranscription', () => ({
  useFileTranscription: () => ({
    isTranscribing: h.fileState.isTranscribing,
    progress: h.fileState.progress,
    error: h.fileState.error,
    clearError: h.clearFileError,
    transcribe: h.fileTranscribe,
  }),
}));
vi.mock('@/hooks/useSessionHistory', () => ({
  useSessionHistory: () => ({
    sessions: h.historySessions,
    isLoading: false,
    error: null,
    refresh: vi.fn(),
    persist: h.persistSession,
    rename: h.renameSession,
    remove: h.removeSession,
    clear: h.clearHistory,
  }),
}));
vi.mock('@/hooks/useSpeakerIdentity', () => ({
  useSpeakerIdentity: () => h.speakerState,
}));
vi.mock('@/hooks/useCallDetection', () => ({
  useCallDetection: () => ({ apps: [], dismiss: vi.fn(), enabled: true }),
}));
vi.mock('@/hooks/useFullscreenMode', () => ({
  useFullscreenMode: () => ({
    isFullscreen: false,
    enter: h.fullscreenEnter,
    exit: h.fullscreenExit,
    toggle: vi.fn(),
  }),
}));
vi.mock('@/components/SpeakerPanel', () => ({
  SpeakerPanel: () => <div data-testid="speaker-panel" />,
}));
vi.mock('@/components/StatusBar', () => ({ StatusBar: () => null }));
vi.mock('@/components/CapturePanel', () => ({
  CapturePanel: (props: typeof h.captureProps) => {
    h.captureProps = props;
    return null;
  },
}));
vi.mock('@/components/TranscriptPanel', () => ({
  TranscriptPanel: (props: typeof h.transcriptProps) => {
    h.transcriptProps = props;
    return null;
  },
}));
vi.mock('@/components/SessionHistoryPanel', () => ({
  SessionHistoryPanel: (props: typeof h.historyProps) => {
    h.historyProps = props;
    return null;
  },
}));
vi.mock('@/components/TranslationPanel', () => ({ TranslationPanel: () => null }));
vi.mock('@/components/SummaryPanel', () => ({ SummaryPanel: () => null }));

// eslint-disable-next-line import/first
import Home from '../page';
// eslint-disable-next-line import/first
import { __resetLanguageSeedForTests } from '@/lib/language-seed';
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
  __resetLanguageSeedForTests();
  h.isDesktop = false;
  h.isTranscribing = false;
  h.isTranslating = false;
  h.transcriptMessages = [];
  h.fileState = { isTranscribing: false, progress: null, error: null };
  h.fileTranscribe.mockReset();
  h.fileTranscribe.mockResolvedValue(null);
  h.clearFileError.mockReset();
  h.persistSession.mockReset();
  h.persistSession.mockResolvedValue({});
  h.renameSession.mockReset();
  h.renameSession.mockResolvedValue(undefined);
  h.removeSession.mockReset();
  h.removeSession.mockResolvedValue(undefined);
  h.clearHistory.mockReset();
  h.clearHistory.mockResolvedValue(undefined);
  h.restoreTranslation.mockReset();
  h.restoreSummary.mockReset();
  h.fullscreenEnter.mockReset();
  h.fullscreenEnter.mockResolvedValue(undefined);
  h.fullscreenExit.mockReset();
  h.fullscreenExit.mockResolvedValue(undefined);
  h.historyProps = null;
  h.historySessions = [];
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

  it('transcribing a file imports the result and autosaves it to history', async () => {
    h.fileTranscribe.mockResolvedValue([
      { id: 'file-1', text: 'from the uploaded file', timestamp: new Date(1000), source: 'file' },
    ]);
    render(<Home />);

    const file = new File(['x'], 'meeting.mp3', { type: 'audio/mpeg' });
    await act(async () => {
      await h.captureProps!.onFileTranscribe!(file);
    });

    expect(h.fileTranscribe).toHaveBeenCalledWith(
      file,
      expect.objectContaining({ language: 'en', model: expect.any(String), baseUrl: expect.any(String) }),
    );
    expect(h.transcriptProps?.transcriptMessages).toHaveLength(1);
    expect(h.transcriptProps?.transcriptMessages?.[0].text).toBe('from the uploaded file');

    await waitFor(() => expect(h.persistSession).toHaveBeenCalled());
    expect(h.persistSession).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'file',
        transcriptMessages: expect.arrayContaining([
          expect.objectContaining({ text: 'from the uploaded file', source: 'file' }),
        ]),
      }),
    );
  });

  it('loads a history session back into the workspace and restores its languages', async () => {
    render(<Home />);
    fireEvent.click(screen.getByRole('button', { name: /History/ })); // opens the drawer
    const session = {
      id: 's-old',
      title: 'Old meeting',
      kind: 'live',
      createdAt: '2026-12-19T10:00:00.000Z',
      updatedAt: '2026-12-19T10:01:00.000Z',
      sourceLanguage: 'zh-CN',
      targetLanguage: 'ja',
      transcript: '旧会议',
      transcriptMessages: [
        { id: 'm1', text: '旧会议', timestamp: '2026-12-19T10:00:01.000Z', source: 'mic' },
      ],
      translation: '',
      translationMessages: [],
      summary: '',
    };

    act(() => h.historyProps!.onLoad?.(session));

    expect(useAppStoreInternal.getState()).toMatchObject({
      sourceLanguage: 'zh',
      chineseVariant: 'simplified',
      targetLanguage: 'ja',
    });
    expect(h.transcriptProps?.transcriptMessages).toEqual([
      expect.objectContaining({ id: 'm1', text: '旧会议', source: 'mic' }),
    ]);
    expect(h.restoreTranslation).toHaveBeenCalled();
    expect(h.restoreSummary).toHaveBeenCalled();
  });

  it('auto-reopens the most recent saved session after history loads', async () => {
    h.historySessions = [
      {
        id: 's-latest',
        title: 'Latest',
        kind: 'file',
        createdAt: '2026-12-19T11:00:00.000Z',
        updatedAt: '2026-12-19T11:00:00.000Z',
        sourceLanguage: 'en',
        targetLanguage: 'ja',
        transcript: 'latest text',
        transcriptMessages: [
          { id: 'm-latest', text: 'latest text', timestamp: '2026-12-19T11:00:01.000Z', source: 'file' },
        ],
        translation: 'latest translation',
        translationMessages: [
          { id: 't1', text: 'latest translation', timestamp: '2026-12-19T11:00:02.000Z' },
        ],
        summary: 'latest summary',
      },
    ];
    render(<Home />);
    await waitFor(() =>
      expect(h.transcriptProps?.transcriptMessages).toEqual([
        expect.objectContaining({ id: 'm-latest', text: 'latest text', source: 'file' }),
      ]),
    );
    expect(h.restoreTranslation).toHaveBeenCalledWith(
      'latest translation',
      [expect.objectContaining({ text: 'latest translation' })],
      'latest text',
      'en|ja',
    );
    expect(h.restoreSummary).toHaveBeenCalledWith('latest summary', 'latest translation');
  });

  it('deleting the active history session removes it and clears the workspace', async () => {
    render(<Home />);
    fireEvent.click(screen.getByRole('button', { name: /History/ })); // opens the drawer
    const session = {
      id: 's-active',
      title: 'Active',
      kind: 'live',
      createdAt: '2026-12-19T10:00:00.000Z',
      updatedAt: '2026-12-19T10:01:00.000Z',
      sourceLanguage: 'en',
      targetLanguage: 'ja',
      transcript: 'live text',
      transcriptMessages: [
        { id: 'm1', text: 'live text', timestamp: '2026-12-19T10:00:01.000Z' },
      ],
      translation: '',
      translationMessages: [],
      summary: '',
    };
    act(() => h.historyProps!.onLoad?.(session));
    expect(h.transcriptProps?.transcriptMessages).toHaveLength(1);

    await act(async () => {
      h.historyProps!.onDelete?.('s-active');
      await Promise.resolve();
    });
    expect(h.removeSession).toHaveBeenCalledWith('s-active');
    expect(h.clearTranscript).toHaveBeenCalled();
  });

  it('has a Full screen button that enters the presentation mode', () => {
    render(<Home />);
    fireEvent.click(screen.getByRole('button', { name: 'Enter full screen' }));
    expect(h.fullscreenEnter).toHaveBeenCalledTimes(1);
  });

  it('history and speaker tools open in a drawer instead of adding to the page', () => {
    h.historySessions = [
      {
        id: 's1',
        title: 'One saved session',
        kind: 'live',
        createdAt: '2026-12-30T09:00:00.000Z',
        updatedAt: '2026-12-30T09:01:00.000Z',
        sourceLanguage: 'en',
        targetLanguage: 'ja',
        transcript: 'hello',
        transcriptMessages: [{ id: 'm1', text: 'hello', timestamp: '2026-12-30T09:00:01.000Z' }],
        translation: '',
        translationMessages: [],
        summary: '',
      },
    ];
    render(<Home />);

    // Nothing is rendered inline: the page itself stays as short as it was.
    expect(h.historyProps).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: /History/ }).textContent).toContain('1');
    expect(screen.getByRole('button', { name: /Speakers/ }).textContent).toContain('Off');

    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    expect(screen.getByRole('dialog', { name: 'Session History' })).not.toBeNull();
    expect(h.historyProps).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Speakers/ }));
    expect(screen.getByRole('dialog', { name: 'Speaker Labels' })).not.toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
