// ---------------------------------------------------------------------------
// useConversation config-sourcing tests (closes a coverage gap)
// ---------------------------------------------------------------------------
// Regression for the old bypass: this hook used to read NEXT_PUBLIC_SPEACHES_*
// build-time vars and would silently drive the WRONG engine/endpoint. It must
// consume the resolved store config (baseUrl/model/language/backendId) and
// nothing else.
// ---------------------------------------------------------------------------
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

let realtimeOptions: Record<string, unknown> | null = null;

// Mutable state the mocked hooks read at RENDER time, so a test can deliver
// transcript finals / stall TTS while the hook under test is mid-flight.
let hookTranscriptMessages: Array<{ id: string; text: string; timestamp: Date }> = [];

const startTranscription = vi.fn(async () => {});
const stopTranscription = vi.fn();
const recordConversationMistakes = vi.fn(async () => {});
const addConversationXP = vi.fn(async () => {});
const generateAudio = vi.fn(async () => null as ArrayBuffer | null);
const playAudio = vi.fn();
// toApiLearningProfile dereferences every list — a stubbed {} profile used
// to throw INSIDE processUserMessage's try (silent no-send; surfaced only as
// an error banner), so the mock returns the real service shape.
const updateProfile = vi.fn(async () => ({
  id: 'p1',
  language: 'es',
  grammarWeaknesses: [],
  vocabularyGaps: [],
  pronunciationIssues: [],
  confidenceAreas: [],
  overallScore: 80,
  grammarScore: 80,
  vocabularyScore: 80,
  pronunciationScore: 80,
  fluencyScore: 80,
  createdAt: new Date(),
  updatedAt: new Date(),
}));

vi.mock('../useRealtimeTranscription', () => ({
  useRealtimeTranscription: (options: Record<string, unknown>) => {
    realtimeOptions = options;
    return {
      isTranscribing: false,
      startTranscription,
      stopTranscription,
      sendAudioData: vi.fn(),
      transcript: '',
      transcriptMessages: hookTranscriptMessages,
    };
  },
}));

vi.mock('../useTauriAudioCapture', () => ({
  useTauriAudioCapture: () => ({
    isCapturing: false,
    startCapture: vi.fn(async () => {}),
    stopCapture: vi.fn(async () => {}),
    setOnAudioChunk: vi.fn(),
  }),
}));

vi.mock('../useTTS', () => ({
  useTTS: () => ({
    generateAudio,
    playAudio,
    isPlaying: false,
    stopAudio: vi.fn(),
  }),
}));

vi.mock('../useLearningProfile', () => ({
  useLearningProfile: () => ({
    updateProfile,
    recordConversationMistakes,
  }),
}));

vi.mock('../useGamification', () => ({
  useGamification: () => ({ addConversationXP }),
}));

const addItem = vi.fn(async () => {});
const setCurrentDeck = vi.fn();
const createDeck = vi.fn(async (language: string, name: string) => ({
  id: 'new-deck',
  language,
  name,
  createdAt: new Date(),
  stats: { totalWords: 0, wordsLearned: 0, dueToday: 0 },
}));
let hookDecks: Array<{ id: string; name: string }> = [];
let hookCurrentDeck: { id: string } | null = null;

vi.mock('../useVocabulary', () => ({
  useVocabulary: () => ({
    addItem,
    currentDeck: hookCurrentDeck,
    decks: hookDecks,
    setCurrentDeck,
    createDeck,
  }),
}));

vi.mock('@/utils/platform', () => ({ isDesktopMode: () => false }));

// eslint-disable-next-line import/first
import { useConversation } from '../useConversation';
// eslint-disable-next-line import/first
import { useAppStoreInternal } from '@/stores/appStore';

describe('useConversation config sourcing', () => {
  beforeEach(() => {
    realtimeOptions = null;
    useAppStoreInternal.getState().resetToDefaults();
    vi.stubEnv('NEXT_PUBLIC_SPEACHES_BASE_URL', 'http://build-time-bug:10300');
    vi.stubEnv('NEXT_PUBLIC_SPEACHES_TRANSCRIBE_MODEL', 'build-time-bug-model');
  });

  it('drives the seam from the resolved store config (never build-time env)', () => {
    const { result } = renderHook(() => useConversation());
    expect(result.current).toBeTruthy();

    const state = useAppStoreInternal.getState();
    expect(realtimeOptions).not.toBeNull();
    expect(realtimeOptions?.baseUrl).toBe(state.realtimeConfig.baseUrl);
    // The old bypass baked a :10300 origin in at build time — the store value
    // (audio.cpp defaults) must win, and no stubbed NEXT_PUBLIC_* leaks in.
    expect(realtimeOptions?.baseUrl).not.toContain('10300');
    expect(realtimeOptions?.baseUrl).toContain('10109');
    expect(realtimeOptions?.model).toBe(state.realtimeConfig.transcribeModel);
    expect(realtimeOptions?.backendId).toBe(state.realtimeConfig.backendId);
    expect(realtimeOptions?.backendId).toBe('audio-cpp');
    expect(realtimeOptions?.relayPath).toBe('/api/stt/transcribe');
    vi.unstubAllEnvs();
  });

  it('follows store updates (server-resolved config is the single source)', () => {
    renderHook(() => useConversation());
    act(() => {
      useAppStoreInternal.getState().updateRealtimeConfig({
        baseUrl: 'http://audio.local:10109',
        transcribeModel: 'other-pin',
      });
    });
    expect(realtimeOptions?.baseUrl).toBe('http://audio.local:10109');
    expect(realtimeOptions?.model).toBe('other-pin');
    vi.unstubAllEnvs();
  });

  it('prefers the live session language over the config default', () => {
    const { result } = renderHook(() => useConversation());
    const state = useAppStoreInternal.getState();
    expect(realtimeOptions?.language).toBe(state.realtimeConfig.defaultLanguage);

    act(() => {
      result.current.startSession('ja', 'casual_chat', 'beginner');
    });
    // Raw 'ja' is NOT on the audio.cpp STT prompt table (measured dead —
    // silent empty transcript), so the seam must receive the mapped form.
    expect(realtimeOptions?.language).toBe('ja-JP');
    vi.unstubAllEnvs();
  });

  // The nemotron_asr table accepts neither all bare nor all region codes;
  // each mapping below was measured live (scripts/stt-live-smoke --direct,
  // 2026-12-14). Wrong shape = 200 with an EMPTY transcript, so the capture
  // panel stays blank with no error anywhere — these pins are the only net.
  it.each([
    ['zh', 'zh-CN'], // bare 'zh' silently yields nothing
    ['fr', 'fr-FR'], // bare 'fr' silently yields nothing
    ['pt', 'pt-BR'],
    ['de', 'de-DE'], // only form this server build accepts for German
    ['es', 'es'], // bare passes; es-ES does NOT
    ['en', 'en'],
  ])('session language %s reaches the seam as %s', (session, expected) => {
    const { result } = renderHook(() => useConversation());
    act(() => {
      result.current.startSession(session, 'casual_chat', 'beginner');
    });
    expect(realtimeOptions?.language).toBe(expected);
    vi.unstubAllEnvs();
  });

  // A throwing IndexedDB step (learning profile / XP) used to reject
  // endSession() itself: the page only logged it, and the user stayed stuck
  // in the session with no summary screen (2026-12-14 audit).
  it('endSession still ends (and reports) when profile/XP persistence fails', async () => {
    const { result } = renderHook(() => useConversation());
    act(() => {
      result.current.startSession('es', 'casual_chat', 'beginner');
    });
    recordConversationMistakes.mockRejectedValueOnce(new Error('IDB down'));
    addConversationXP.mockRejectedValueOnce(new Error('IDB down'));

        let ended: Awaited<ReturnType<typeof result.current.endSession>> | null = null;
    await act(async () => {
      ended = await result.current.endSession();
    });

    expect(ended).not.toBeNull();
    expect(ended?.endedAt).toBeTruthy();
    expect(result.current.currentSession).toBeNull();
    expect(recordConversationMistakes).toHaveBeenCalled();
    expect(addConversationXP).toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});

// ---------------------------------------------------------------------------
// stopRecording finals timing (2026-12-14 audit)
// ---------------------------------------------------------------------------
// The mic finals TRAIL the stop click (the /live relay commits its final when
// the stream closes; a live fault re-submits to batch and trails further).
// The old code read transcriptMessages synchronously right after
// stopTranscription(), so speak-then-click-immediately silently submitted
// NOTHING to the partner — and there was no error anywhere to notice.
// ---------------------------------------------------------------------------
describe('useConversation stopRecording finals timing', () => {
  const okResponse = (content: string) => ({
    ok: true,
    json: async () => ({ content, corrections: [], vocabulary: [] }),
  });

  const transcriptMsg = (id: string, text: string) => ({ id, text, timestamp: new Date() });

  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    hookTranscriptMessages = [];
    generateAudio.mockReset();
    generateAudio.mockResolvedValue(null);
    playAudio.mockClear();
    fetchMock = vi.fn(async () => okResponse('¡Hola! ¿Y tú?'));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const sentUserTexts = () =>
    fetchMock.mock.calls.map((call) => {
      const body = JSON.parse((call[1] as { body: string }).body);
      const users = body.messages.filter((m: { role: string }) => m.role === 'user');
      return users[users.length - 1]?.content;
    });

  it('submits the final that lands AFTER the stop click', async () => {
    // Fake timers: the settle windows (700/2500ms) must not race real-clock
    // drift when the full suite runs this under load (it flaked once at the
    // 2500ms empty-window boundary, then went green alone).
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(() => useConversation());
      act(() => {
        result.current.startSession('es', 'casual_chat', 'beginner');
      });
      await act(async () => {
        await result.current.startRecording();
      });

      let finished = false;
      let stopPromise: Promise<void> | undefined;
      act(() => {
        stopPromise = result.current.stopRecording().finally(() => {
          finished = true;
        });
      });

      // Measured relay behavior: the final of the sentence spoken right up to
      // the click arrives hundreds of ms later — the hook must still wait.
      await vi.advanceTimersByTimeAsync(300);
      expect(finished).toBe(false);

      act(() => {
        hookTranscriptMessages = [transcriptMsg('m1', 'Buenos días, qué tal')];
        rerender();
      });
      await vi.advanceTimersByTimeAsync(1000); // past the 700ms quiet window
      await act(async () => {
        await stopPromise;
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sentUserTexts()).toEqual(['Buenos días, qué tal']);
    } finally {
      vi.useRealTimers();
    }
  }, 15000);

  it('a second take submits only its own utterance, not take one again', async () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(() => useConversation());
      act(() => {
        result.current.startSession('es', 'casual_chat', 'beginner');
      });

      await act(async () => {
        await result.current.startRecording();
      });
      hookTranscriptMessages = [transcriptMsg('m1', 'Primera frase')];
      act(() => rerender());
      let stopPromise: Promise<void> | undefined;
      act(() => {
        stopPromise = result.current.stopRecording();
      });
      await vi.advanceTimersByTimeAsync(1000);
      await act(async () => {
        await stopPromise;
      });

      await act(async () => {
        await result.current.startRecording();
      });
      // Worst case kept on purpose: the mirror still shows take one's entry.
      // The real startTranscription clears the array, but the id-scoping must
      // survive BOTH orderings of that clear.
      hookTranscriptMessages = [
        transcriptMsg('m1', 'Primera frase'),
        transcriptMsg('m2', 'Segunda frase'),
      ];
      act(() => rerender());
      act(() => {
        stopPromise = result.current.stopRecording();
      });
      await vi.advanceTimersByTimeAsync(1000);
      await act(async () => {
        await stopPromise;
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sentUserTexts()).toEqual(['Primera frase', 'Segunda frase']);
    } finally {
      vi.useRealTimers();
    }
  }, 15000);

  it('drops the take when the session ends while finals are still settling', async () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(() => useConversation());
      act(() => {
        result.current.startSession('es', 'casual_chat', 'beginner');
      });
      await act(async () => {
        await result.current.startRecording();
      });

      let stopPromise: Promise<void> | undefined;
      act(() => {
        stopPromise = result.current.stopRecording();
      });
      await vi.advanceTimersByTimeAsync(200);
      act(() => {
        hookTranscriptMessages = [transcriptMsg('m1', 'Me voy a casa')];
        rerender();
      });
      await vi.advanceTimersByTimeAsync(100);

      // The user hits End Session while the settle window is still open.
      await act(async () => {
        await result.current.endSession();
      });
      await vi.advanceTimersByTimeAsync(1500);
      await act(async () => {
        await stopPromise;
      });

      // The text belonged to a finished conversation — never submit it.
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  }, 15000);

  it('does not hold isProcessing hostage to TTS synthesis', async () => {
    generateAudio.mockReturnValueOnce(new Promise<ArrayBuffer>(() => {})); // never resolves
    const { result } = renderHook(() => useConversation());
    act(() => {
      result.current.startSession('es', 'casual_chat', 'beginner');
    });

    await act(async () => {
      await result.current.sendMessage('hola');
    });

    expect(generateAudio).toHaveBeenCalled();
    expect(result.current.isProcessing).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// error surfaces (2026-12-14 audit, last pass)
// ---------------------------------------------------------------------------
// These paths used to die as unhandled rejections in the page's raw awaits
// (onStartRecording={handleStartRecording}, onSaveVocabulary={saveVocabulary}):
// denied mic permission or an IndexedDB fault left the button silently dead —
// the banner below the header is this page's ONLY feedback channel.
// ---------------------------------------------------------------------------
describe('useConversation error surfaces', () => {
  afterEach(() => {
    hookCurrentDeck = null;
    addItem.mockReset();
    addItem.mockResolvedValue(undefined);
  });

  it('surfaces a failed recording start on the banner (no silently dead button)', async () => {
    startTranscription.mockRejectedValueOnce(new Error('Permission denied'));
    const { result } = renderHook(() => useConversation());
    act(() => {
      result.current.startSession('es', 'casual_chat', 'beginner');
    });

    await act(async () => {
      await result.current.startRecording(); // must NOT reject — the page awaits it raw
    });

    expect(result.current.error).toContain('Permission denied');
  });

  it('surfaces a failed flashcard save on the banner', async () => {
    hookCurrentDeck = { id: 'deck-1' };
    addItem.mockRejectedValueOnce(new Error('quota exceeded'));
    const { result } = renderHook(() => useConversation());
    act(() => {
      result.current.startSession('es', 'casual_chat', 'beginner');
    });

    await act(async () => {
      await result.current.saveVocabulary('casa', 'house', 'mi casa');
    });

    expect(result.current.error).toContain('Failed to save "casa"');
  });

  it('without a deck the chip click points at the new deck picker', async () => {
    hookCurrentDeck = null;
    const { result } = renderHook(() => useConversation());
    act(() => {
      result.current.startSession('ja', 'casual_chat', 'beginner');
    });

    await act(async () => {
      await result.current.saveVocabulary('元気', 'energetic', '元気ですか');
    });

    expect(addItem).not.toHaveBeenCalled();
    expect(result.current.error).toContain('No vocabulary deck selected');
    expect(result.current.error).toContain('Save new words to');
  });

  it('exposes the vocabulary deck picker state and callbacks for the session view', () => {
    hookDecks = [{ id: 'deck-1', name: 'Japanese' }];
    hookCurrentDeck = { id: 'deck-1' };
    const { result } = renderHook(() => useConversation());

    expect(result.current.decks).toEqual([{ id: 'deck-1', name: 'Japanese' }]);
    expect(result.current.currentDeck).toEqual({ id: 'deck-1' });

    act(() => {
      result.current.setCurrentDeck({ id: 'deck-1', name: 'Japanese' } as never);
    });
    expect(setCurrentDeck).toHaveBeenCalledWith({ id: 'deck-1', name: 'Japanese' });

    expect(result.current.createDeck).toBe(createDeck);
  });
});

// ---------------------------------------------------------------------------
// Live caption (2026-12-18): while recording, the conversation UI had NO
// transcript feedback — the operator spoke and saw nothing ("I don't see the
// transcription as I speak"). The hook now exposes liveTranscript: the
// current take's transcriptMessages (streaming partial updated in place +
// pending finals), scoped so submitted takes never echo back.
// ---------------------------------------------------------------------------
describe('useConversation liveTranscript (live caption)', () => {
  const transcriptMsg = (id: string, text: string) => ({ id, text, timestamp: new Date() });

  beforeEach(() => {
    hookTranscriptMessages = [];
    generateAudio.mockReset();
    generateAudio.mockResolvedValue(null);
    playAudio.mockClear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ content: 'はい、元気です', corrections: [], vocabulary: [] }),
      })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the streaming partial as it updates and clears once the take is submitted', async () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(() => useConversation());
      act(() => {
        result.current.startSession('ja', 'casual_chat', 'beginner');
      });
      await act(async () => {
        await result.current.startRecording();
      });
      expect(result.current.liveTranscript).toBe('');

      // Streaming partial (id streaming-*) arrives, then updates IN PLACE.
      hookTranscriptMessages = [transcriptMsg('streaming-1', 'こんにちは')];
      act(() => rerender());
      expect(result.current.liveTranscript).toBe('こんにちは');

      hookTranscriptMessages = [transcriptMsg('streaming-1', 'こんにちは、元気ですか')];
      act(() => rerender());
      expect(result.current.liveTranscript).toBe('こんにちは、元気ですか');

      // Final promotes the same entry: still visible until stop consumes it.
      hookTranscriptMessages = [transcriptMsg('streaming-1', 'こんにちは、元気ですか？')];
      act(() => rerender());
      expect(result.current.liveTranscript).toBe('こんにちは、元気ですか？');

      let stopPromise: Promise<void> | undefined;
      act(() => {
        stopPromise = result.current.stopRecording();
      });
      await vi.advanceTimersByTimeAsync(1000);
      await act(async () => {
        await stopPromise;
      });

      // Submitted: the caption empties (the message lives in the thread now).
      expect(result.current.liveTranscript).toBe('');
    } finally {
      vi.useRealTimers();
    }
  }, 15000);

  it('joins a partial with a final that lands in the same take', async () => {
    const { result, rerender } = renderHook(() => useConversation());
    act(() => {
      result.current.startSession('ja', 'casual_chat', 'beginner');
    });
    await act(async () => {
      await result.current.startRecording();
    });

    hookTranscriptMessages = [
      transcriptMsg('m1', 'おはよう'),
      transcriptMsg('streaming-2', 'きょうは'),
    ];
    act(() => rerender());
    expect(result.current.liveTranscript).toBe('おはよう きょうは');
  });

  it('previous takes never reappear in the caption, even if the transcript array keeps them', async () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(() => useConversation());
      act(() => {
        result.current.startSession('ja', 'casual_chat', 'beginner');
      });

      await act(async () => {
        await result.current.startRecording();
      });
      hookTranscriptMessages = [transcriptMsg('m1', '一つ目')];
      act(() => rerender());
      expect(result.current.liveTranscript).toBe('一つ目');

      let stopPromise: Promise<void> | undefined;
      act(() => {
        stopPromise = result.current.stopRecording();
      });
      await vi.advanceTimersByTimeAsync(1000);
      await act(async () => {
        await stopPromise;
      });

      await act(async () => {
        await result.current.startRecording();
      });
      // Worst case kept on purpose: the mirror still carries take one's entry.
      hookTranscriptMessages = [
        transcriptMsg('m1', '一つ目'),
        transcriptMsg('streaming-2', '二つ目'),
      ];
      act(() => rerender());
      expect(result.current.liveTranscript).toBe('二つ目');
    } finally {
      vi.useRealTimers();
    }
  }, 15000);
});


