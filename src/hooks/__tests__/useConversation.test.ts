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

const startTranscription = vi.fn(async () => {});
const stopTranscription = vi.fn();

vi.mock('../useRealtimeTranscription', () => ({
  useRealtimeTranscription: (options: Record<string, unknown>) => {
    realtimeOptions = options;
    return {
      isTranscribing: false,
      startTranscription,
      stopTranscription,
      sendAudioData: vi.fn(),
      transcript: '',
      transcriptMessages: [],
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
    generateAudio: vi.fn(async () => null),
    playAudio: vi.fn(),
    isPlaying: false,
    stopAudio: vi.fn(),
  }),
}));

vi.mock('../useLearningProfile', () => ({
  useLearningProfile: () => ({
    updateProfile: vi.fn(async () => ({})),
    recordConversationMistakes: vi.fn(async () => {}),
  }),
}));

vi.mock('../useGamification', () => ({
  useGamification: () => ({ addConversationXP: vi.fn(async () => {}) }),
}));

vi.mock('../useVocabulary', () => ({
  useVocabulary: () => ({ addItem: vi.fn(async () => {}), currentDeck: null }),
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
    expect(realtimeOptions?.language).toBe('ja');
    vi.unstubAllEnvs();
  });
});
