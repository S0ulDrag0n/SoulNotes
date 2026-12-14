// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import { useAdaptivePractice } from '../useAdaptivePractice';
import type { GrammarWeakness, VocabularyGap, PracticeSession } from '@/types/learning-profile';

// ---------------------------------------------------------------------------
// useAdaptivePractice wraps the learning-profile service for the practice
// UI. The load-bearing contract: focus areas fed into a new session are the
// TOP-3 grammar patterns + TOP-5 vocab words (cap order matters — the
// session prompt builder trusts those slices), sessions auto-create the
// profile on first use, and endPracticeSession hands the accumulated
// results to the service before clearing state. Untested until 2026-12-14.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  service: {
    getProfile: vi.fn(),
    createProfile: vi.fn(),
    getPracticeRecommendations: vi.fn(),
    createPracticeSession: vi.fn(),
    endPracticeSession: vi.fn(),
  },
}));

vi.mock('@/lib/learning-profile-service', () => ({
  getLearningProfileService: async () => h.service,
}));

function grammar(pattern: string): GrammarWeakness {
  return {
    pattern,
    category: 'other',
    errorCount: 3,
    correctCount: 1,
    lastOccurred: new Date('2026-01-01T00:00:00Z'),
    examples: [],
    improvement: 0,
  };
}

function vocabGap(word: string): VocabularyGap {
  return {
    word,
    translation: `t-${word}`,
    context: '',
    encounterCount: 2,
    lastEncountered: new Date('2026-01-01T00:00:00Z'),
    priority: 'medium',
    relatedWords: [],
  };
}

function session(id: string): PracticeSession {
  return {
    id,
    profileId: 'profile-1',
    type: 'mixed',
    startedAt: new Date('2026-01-01T00:00:00Z'),
    endedAt: null,
    focusAreas: [],
    results: [],
    overallScore: 0,
  };
}

const recsFixture = {
  grammar: [grammar('subjunctive'), grammar('articles'), grammar('ser-estar'), grammar('第四个-被截断')],
  vocabulary: [vocabGap('casa'), vocabGap('perro'), vocabGap('noche'), vocabGap('llave'), vocabGap('puente'), vocabGap('第六个-被截断')],
  pronunciation: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.service.getProfile.mockResolvedValue({ id: 'profile-1' });
  h.service.createProfile.mockResolvedValue({ id: 'profile-1' });
  h.service.getPracticeRecommendations.mockResolvedValue(recsFixture);
  h.service.createPracticeSession.mockImplementation(async (_l: string, type: string, focusAreas: string[]) => ({
    ...session('session-1'),
    type,
    focusAreas,
  }));
  h.service.endPracticeSession.mockImplementation(async (id: string, results: unknown[]) => ({
    ...session(id),
    endedAt: new Date('2026-01-01T01:00:00Z'),
    results,
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useAdaptivePractice', () => {
  it('getRecommendations stores the service payload', async () => {
    const { result } = renderHook(() => useAdaptivePractice());

    await act(async () => {
      await result.current.getRecommendations('es');
    });

    expect(h.service.getPracticeRecommendations).toHaveBeenCalledWith('es');
    expect(result.current.recommendations).toMatchObject({ grammar: recsFixture.grammar });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('a failed getRecommendations surfaces the friendly error and stays null', async () => {
    h.service.getPracticeRecommendations.mockRejectedValue(new Error('idb gone'));

    const { result } = renderHook(() => useAdaptivePractice());
    await act(async () => {
      await result.current.getRecommendations('es');
    });

    expect(result.current.recommendations).toBeNull();
    expect(result.current.error).toBe('Failed to load practice recommendations. Please try again.');

    act(() => result.current.clearError());
    expect(result.current.error).toBeNull();
  });

  it('startPracticeSession creates the profile when none exists yet', async () => {
    h.service.getProfile.mockResolvedValue(null);

    const { result } = renderHook(() => useAdaptivePractice());
    let created: PracticeSession | undefined;
    await act(async () => {
      created = await result.current.startPracticeSession('es', 'pronunciation_focus');
    });

    expect(h.service.createProfile).toHaveBeenCalledWith('es');
    expect(created!.id).toBe('session-1');
    expect(result.current.currentSession).toMatchObject({ id: 'session-1' });
  });

  it('a mixed session caps focus areas at 3 grammar patterns + 5 words', async () => {
    const { result } = renderHook(() => useAdaptivePractice());

    await act(async () => {
      await result.current.startPracticeSession('es', 'mixed');
    });

    const [, type, focusAreas] = h.service.createPracticeSession.mock.calls[0];
    expect(type).toBe('mixed');
    expect(focusAreas).toEqual([
      'subjunctive', 'articles', 'ser-estar', // grammar capped at 3
      'casa', 'perro', 'noche', 'llave', 'puente', // vocab capped at 5
    ]);
  });

  it('a grammar-only session ignores vocabulary gaps', async () => {
    const { result } = renderHook(() => useAdaptivePractice());

    await act(async () => {
      await result.current.startPracticeSession('es', 'grammar_focus');
    });

    const [, , focusAreas] = h.service.createPracticeSession.mock.calls[0];
    expect(focusAreas).toEqual(['subjunctive', 'articles', 'ser-estar']);
  });

  it('endPracticeSession folds every recorded result into the service and clears state', async () => {
    const { result } = renderHook(() => useAdaptivePractice());
    await act(async () => {
      await result.current.startPracticeSession('es', 'mixed');
    });

    const r1 = { item: 'subjunctive', type: 'grammar' as const, correct: true, responseTime: 900, difficulty: 'medium' as const };
    const r2 = { item: 'casa', type: 'vocabulary' as const, correct: false, responseTime: 2000, difficulty: 'hard' as const };
    act(() => {
      result.current.recordResult(r1);
      result.current.recordResult(r2);
    });

    let ended: PracticeSession | undefined;
    await act(async () => {
      ended = await result.current.endPracticeSession();
    });

    expect(h.service.endPracticeSession).toHaveBeenCalledWith('session-1', [r1, r2]);
    expect(ended!.results).toEqual([r1, r2]);
    expect(result.current.currentSession).toBeNull();
  });

  it('ending without a session throws, and results do not leak into the next session', async () => {
    const { result } = renderHook(() => useAdaptivePractice());
    await expect(result.current.endPracticeSession()).rejects.toThrow('No active session');

    // Record into session #1, end it, start #2 -> #2 must end with no results.
    await act(async () => {
      await result.current.startPracticeSession('es', 'mixed');
    });
    act(() => {
      result.current.recordResult({ item: 'x', type: 'grammar', correct: true, responseTime: 100, difficulty: 'easy' });
    });
    await act(async () => {
      await result.current.endPracticeSession();
    });

    await act(async () => {
      await result.current.startPracticeSession('es', 'mixed');
    });
    await act(async () => {
      await result.current.endPracticeSession();
    });

    expect(h.service.endPracticeSession.mock.calls[0]).toEqual(['session-1', [expect.objectContaining({ item: 'x' })]]);
    expect(h.service.endPracticeSession.mock.calls[1]).toEqual(['session-1', []]);
  });
});
