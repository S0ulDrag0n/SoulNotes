// Vitest globals are available - no explicit imports needed
import { renderHook, act, waitFor } from '@testing-library/react';
import type { UserProgress, Achievement, ReviewSession } from '@/types/gamification';

// Mock crypto.randomUUID
vi.stubGlobal('crypto', {
  randomUUID: () => `uuid-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
});

// Create a shared mock object for database methods
const mockDBMethods = {
  getUserProgress: vi.fn(),
  saveUserProgress: vi.fn(),
  getLanguageProgress: vi.fn(),
  getAllLanguageProgress: vi.fn(),
  saveLanguageProgress: vi.fn(),
  getAchievements: vi.fn(),
  getAchievement: vi.fn(),
  saveAchievement: vi.fn(),
  saveAchievements: vi.fn(),
  createSession: vi.fn(),
  updateSession: vi.fn(),
  getSession: vi.fn(),
  getRecentSessions: vi.fn(),
  getSessionsForDeck: vi.fn(),
  clearAllData: vi.fn(),
  init: vi.fn(),
};

// Mock the gamification-db module
vi.mock('@/lib/gamification-db', () => ({
  getGamificationDB: vi.fn(() => Promise.resolve(mockDBMethods)),
}));

// Mock the GamificationProvider
vi.mock('@/providers/GamificationProvider', () => ({
  useGamificationInit: () => ({
    isInitialized: true,
    error: null,
  }),
}));

// Import after mocks are set up
import { useGamification } from '../useGamification';

// Helper to create default user progress
function createDefaultUserProgress(): UserProgress {
  return {
    id: 'default',
    currentStreak: 0,
    longestStreak: 0,
    lastReviewDate: null,
    totalXP: 0,
    currentLevel: 1,
    xpToNextLevel: 100,
    totalWordsLearned: 0,
    totalReviews: 0,
    totalConversations: 0,
    totalMinutesPracticed: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

// Helper to create default achievements
function createDefaultAchievements(): Achievement[] {
  return [
    { id: 'streak_7', type: 'streak_7', name: 'Week Warrior', description: '7 day streak', icon: '🔥', unlockedAt: null, progress: 0, requirement: 7 },
    { id: 'words_100', type: 'words_100', name: 'Vocabulary Builder', description: 'Learn 100 words', icon: '📚', unlockedAt: null, progress: 0, requirement: 100 },
    { id: 'reviews_100', type: 'reviews_100', name: 'Dedicated Learner', description: 'Complete 100 reviews', icon: '⭐', unlockedAt: null, progress: 0, requirement: 100 },
  ];
}

// Helper to reset all mocks to default state
function resetAllMocks() {
  Object.values(mockDBMethods).forEach(mock => {
    if (vi.isMockFunction(mock)) {
      mock.mockReset();
    }
  });
  // Set default return values
  mockDBMethods.getUserProgress.mockResolvedValue(null);
  mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
  mockDBMethods.getAchievements.mockResolvedValue([]);
  mockDBMethods.saveUserProgress.mockResolvedValue(undefined);
  mockDBMethods.getLanguageProgress.mockResolvedValue(null);
  mockDBMethods.saveLanguageProgress.mockResolvedValue(undefined);
  mockDBMethods.saveAchievement.mockResolvedValue(undefined);
  mockDBMethods.saveAchievements.mockResolvedValue(undefined);
  mockDBMethods.createSession.mockResolvedValue(undefined);
  mockDBMethods.updateSession.mockResolvedValue(undefined);
  mockDBMethods.init.mockResolvedValue(undefined);
}

describe('useGamification', () => {
  beforeEach(() => {
    resetAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('Initial state', () => {
    it('should start with loading state', () => {
      const { result } = renderHook(() => useGamification());

      expect(result.current.isLoading).toBe(true);
      expect(result.current.userProgress).toBeNull();
      expect(result.current.achievements).toEqual([]);
      expect(result.current.currentSession).toBeNull();
    });

    it('should create default user progress when none exists', async () => {
      mockDBMethods.getUserProgress.mockResolvedValue(null);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue([]);
      mockDBMethods.saveUserProgress.mockResolvedValue(undefined);
      mockDBMethods.saveAchievements.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      expect(result.current.userProgress).not.toBeNull();
      expect(result.current.userProgress?.currentLevel).toBe(1);
      expect(result.current.userProgress?.totalXP).toBe(0);
    });

    it('should load existing user progress', async () => {
      const existingProgress: UserProgress = {
        ...createDefaultUserProgress(),
        totalXP: 500,
        currentLevel: 3,
        currentStreak: 5,
        longestStreak: 10,
      };

      mockDBMethods.getUserProgress.mockResolvedValue(existingProgress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      expect(result.current.userProgress?.totalXP).toBe(500);
      expect(result.current.userProgress?.currentLevel).toBe(3);
      expect(result.current.userProgress?.currentStreak).toBe(5);
    });

    it('should initialize achievements if none exist', async () => {
      mockDBMethods.getUserProgress.mockResolvedValue(createDefaultUserProgress());
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue([]);
      mockDBMethods.saveAchievements.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      expect(mockDBMethods.saveAchievements).toHaveBeenCalled();
      expect(result.current.achievements.length).toBeGreaterThan(0);
    });
  });

  describe('startReviewSession', () => {
    it('should create a new review session', async () => {
      mockDBMethods.getUserProgress.mockResolvedValue(createDefaultUserProgress());
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());
      mockDBMethods.createSession.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.startReviewSession('deck-1');
      });

      expect(mockDBMethods.createSession).toHaveBeenCalled();
      expect(result.current.currentSession).not.toBeNull();
      expect(result.current.currentSession?.deckId).toBe('deck-1');
      expect(result.current.currentSession?.cardsReviewed).toBe(0);
    });
  });

  describe('recordReview', () => {
    it('should record a correct review and earn XP', async () => {
      const progress = createDefaultUserProgress();
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());
      mockDBMethods.createSession.mockResolvedValue(undefined);
      mockDBMethods.updateSession.mockResolvedValue(undefined);
      mockDBMethods.saveUserProgress.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      // Start a session first
      await act(async () => {
        await result.current.startReviewSession('deck-1');
      });

      let xpEarned = 0;
      await act(async () => {
        xpEarned = await result.current.recordReview(true, 'good');
      });

      // XP = CARD_REVIEW (5) + CARD_CORRECT (10) = 15
      expect(xpEarned).toBeGreaterThanOrEqual(15);
      expect(result.current.currentSession?.cardsReviewed).toBe(1);
      expect(result.current.currentSession?.correctAnswers).toBe(1);
    });

    it('should record an incorrect review with less XP', async () => {
      const progress = createDefaultUserProgress();
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());
      mockDBMethods.createSession.mockResolvedValue(undefined);
      mockDBMethods.updateSession.mockResolvedValue(undefined);
      mockDBMethods.saveUserProgress.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.startReviewSession('deck-1');
      });

      let xpEarned = 0;
      await act(async () => {
        xpEarned = await result.current.recordReview(false, 'again');
      });

      // XP = CARD_REVIEW (5) only for incorrect
      expect(xpEarned).toBe(5);
      expect(result.current.currentSession?.cardsReviewed).toBe(1);
      expect(result.current.currentSession?.correctAnswers).toBe(0);
    });

    it('should give bonus XP for easy rating', async () => {
      const progress = createDefaultUserProgress();
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());
      mockDBMethods.createSession.mockResolvedValue(undefined);
      mockDBMethods.updateSession.mockResolvedValue(undefined);
      mockDBMethods.saveUserProgress.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.startReviewSession('deck-1');
      });

      let xpEarned = 0;
      await act(async () => {
        xpEarned = await result.current.recordReview(true, 'easy');
      });

      // XP = CARD_REVIEW (5) + CARD_PERFECT (15) = 20
      expect(xpEarned).toBeGreaterThanOrEqual(20);
    });

    it('should return 0 XP if no session is active', async () => {
      mockDBMethods.getUserProgress.mockResolvedValue(createDefaultUserProgress());
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      let xpEarned = 0;
      await act(async () => {
        xpEarned = await result.current.recordReview(true, 'good');
      });

      expect(xpEarned).toBe(0);
    });
  });

  describe('endReviewSession', () => {
    it('should end the current session', async () => {
      mockDBMethods.getUserProgress.mockResolvedValue(createDefaultUserProgress());
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());
      mockDBMethods.createSession.mockResolvedValue(undefined);
      mockDBMethods.updateSession.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.startReviewSession('deck-1');
      });

      expect(result.current.currentSession).not.toBeNull();

      await act(async () => {
        await result.current.endReviewSession();
      });

      expect(result.current.currentSession).toBeNull();
      expect(mockDBMethods.updateSession).toHaveBeenCalled();
    });

    it('returns the FINAL session (last rating included, endedAt set) and persists it last', async () => {
      mockDBMethods.getUserProgress.mockResolvedValue(createDefaultUserProgress());
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());
      mockDBMethods.createSession.mockResolvedValue(undefined);
      mockDBMethods.updateSession.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.startReviewSession('deck-1');
      });
      await act(async () => {
        await result.current.recordReview(true, 'good', 'es');
      });
      await act(async () => {
        await result.current.recordReview(false, 'again', 'es');
      });

      let ended: ReviewSession | null = null;
      await act(async () => {
        ended = await result.current.endReviewSession();
      });

      expect(ended).not.toBeNull();
      expect(ended!.cardsReviewed).toBe(2);
      expect(ended!.correctAnswers).toBe(1);
      expect(ended!.endedAt).toBeInstanceOf(Date);

      // The last DB write is the final session — never a pre-last-card copy.
      const updates = mockDBMethods.updateSession.mock.calls.map(
        (c) => c[0] as ReviewSession
      );
      expect(updates[updates.length - 1].cardsReviewed).toBe(2);
      expect(updates[updates.length - 1].endedAt).toBeInstanceOf(Date);
      expect(result.current.currentSession).toBeNull();
    });

    it('callbacks captured BEFORE a rating still see that rating (stale-closure regression)', async () => {
      // Reproduces FlashcardReview's last-card path: the running click handler
      // holds the function objects from the render before the final
      // recordReview. Previously they read the pre-rating session, so
      // endReviewSession overwrote the row with cardsReviewed = N - 1.
      mockDBMethods.getUserProgress.mockResolvedValue(createDefaultUserProgress());
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());
      mockDBMethods.createSession.mockResolvedValue(undefined);
      mockDBMethods.updateSession.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.startReviewSession('deck-1');
      });

      const staleRecordReview = result.current.recordReview;
      const staleEndReviewSession = result.current.endReviewSession;

      await act(async () => {
        await staleRecordReview(true, 'good', 'es');
      });
      await act(async () => {
        await staleRecordReview(true, 'easy', 'es');
      });

      let ended: ReviewSession | null = null;
      await act(async () => {
        ended = await staleEndReviewSession();
      });

      expect(ended!.cardsReviewed).toBe(2);
      expect(ended!.correctAnswers).toBe(2);
      expect(ended!.endedAt).toBeInstanceOf(Date);
    });
  });

  describe('addConversationXP', () => {
    it('should add XP for conversation minutes', async () => {
      const progress = createDefaultUserProgress();
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());
      mockDBMethods.saveUserProgress.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.addConversationXP(5);
      });

      // 5 minutes * 20 XP = 100 XP
      expect(mockDBMethods.saveUserProgress).toHaveBeenCalled();
    });
  });

  describe('addNewWordXP', () => {
    it('should add XP for new word', async () => {
      const progress = createDefaultUserProgress();
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());
      mockDBMethods.saveUserProgress.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.addNewWordXP();
      });

      // 15 XP for new word
      expect(mockDBMethods.saveUserProgress).toHaveBeenCalled();
    });

    it('upserts per-language progress with the language (2026-12-14: rows were written nowhere)', async () => {
      const progress = createDefaultUserProgress();
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.addNewWordXP('pt');
      });

      expect(mockDBMethods.saveLanguageProgress).toHaveBeenCalledTimes(1);
      const saved = mockDBMethods.saveLanguageProgress.mock.calls[0][0] as {
        language: string;
        xp: number;
        wordsLearned: number;
      };
      expect(saved.language).toBe('pt');
      expect(saved.xp).toBe(15);
      expect(saved.wordsLearned).toBe(1);
    });

    it('awards a funnel-announced new word exactly once app-wide', async () => {
      const { announceNewWord } = await import('@/lib/new-word-events');
      const progress = createDefaultUserProgress();
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAchievements.mockResolvedValue([]);

      // Two mounted instances (e.g. flashcards page + a vocabulary panel):
      // the first claimer consumes, so exactly ONE award runs (2026-12-14).
      const first = renderHook(() => useGamification());
      const second = renderHook(() => useGamification());

      await waitFor(() => {
        expect(first.result.current.isLoading).toBe(false);
        expect(second.result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        announceNewWord('fr');
        // let the claimed award chain drain
        await Promise.resolve();
        await Promise.resolve();
      });

      const frRows = mockDBMethods.saveLanguageProgress.mock.calls
        .map((call) => call[0] as { language: string })
        .filter((row) => row.language === 'fr');
      expect(frRows).toHaveLength(1);
    });
  });

  describe('recordReview language routing', () => {
    it('files review stats under the passed language', async () => {
      const progress = createDefaultUserProgress();
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAchievements.mockResolvedValue([]);

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.startReviewSession('deck-1');
      });
      await act(async () => {
        await result.current.recordReview(true, 'good', 'es');
      });

      expect(mockDBMethods.saveLanguageProgress).toHaveBeenCalledTimes(1);
      const saved = mockDBMethods.saveLanguageProgress.mock.calls[0][0] as {
        language: string;
        totalReviews: number;
        accuracy: number;
      };
      expect(saved.language).toBe('es');
      expect(saved.totalReviews).toBe(1);
      expect(saved.accuracy).toBe(100);
    });
  });

  describe('getLevelName', () => {
    it('should return correct level names', async () => {
      mockDBMethods.getUserProgress.mockResolvedValue(createDefaultUserProgress());
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      expect(result.current.getLevelName(1)).toBe('Beginner');
      expect(result.current.getLevelName(5)).toBe('Apprentice');
      expect(result.current.getLevelName(10)).toBe('Grandmaster');
      expect(result.current.getLevelName(20)).toBe('Omniscient');
    });
  });

  describe('getXPProgress', () => {
    it('should return progress for level 1', async () => {
      mockDBMethods.getUserProgress.mockResolvedValue(createDefaultUserProgress());
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      const progress = result.current.getXPProgress();

      expect(progress.current).toBe(0);
      expect(progress.needed).toBe(100); // Level 1 to Level 2
      expect(progress.percentage).toBe(0);
    });

    it('should calculate progress correctly for higher levels', async () => {
      const progress: UserProgress = {
        ...createDefaultUserProgress(),
        totalXP: 300, // Level 3 (250 threshold), 250 XP into level
        currentLevel: 3,
        xpToNextLevel: 250, // 500 - 250 = 250 to next level
      };

      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      const xpProgress = result.current.getXPProgress();

      // 300 total XP, level 3 threshold is 250
      // Current in level: 300 - 250 = 50
      // Next level (4) threshold: 500, so 200 XP remains (the old code
      // returned the level SPAN, 250, and displayed it as "XP to next level").
      expect(xpProgress.current).toBe(50);
      expect(xpProgress.needed).toBe(200);
      expect(xpProgress.percentage).toBeCloseTo(20); // 50 / 250
      expect(xpProgress.isMaxLevel).toBe(false);
    });

    it('max level: full bar, no NaN, and a max-level flag instead of "0 XP to next level"', async () => {
      const progress: UserProgress = {
        ...createDefaultUserProgress(),
        totalXP: 170000, // LEVEL_THRESHOLDS[19] — final level 20
        currentLevel: 20,
      };
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

      const { result } = renderHook(() => useGamification());
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      const xp = result.current.getXPProgress();
      expect(xp).toEqual({ current: 0, needed: 0, percentage: 100, isMaxLevel: true });
      expect(Number.isNaN(xp.percentage)).toBe(false); // old math: 0/0
    });

    it('beyond the cap keeps a full bar and never stores a negative xpToNextLevel', async () => {
      const progress: UserProgress = {
        ...createDefaultUserProgress(),
        totalXP: 170000,
        currentLevel: 20,
      };
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

      const { result } = renderHook(() => useGamification());
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.addConversationXP(1); // +20 XP past the cap
      });

      expect(result.current.getXPProgress()).toMatchObject({
        current: 20,
        needed: 0,
        percentage: 100,
        isMaxLevel: true,
      });
      const saved = mockDBMethods.saveUserProgress.mock.calls[0][0] as UserProgress;
      expect(saved.currentLevel).toBe(20);
      expect(saved.xpToNextLevel).toBe(0); // was 170000 - 170020 = -20
    });
  });

  describe('streak tracking', () => {
    it('should start streak on first review', async () => {
      const progress = createDefaultUserProgress();
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());
      mockDBMethods.createSession.mockResolvedValue(undefined);
      mockDBMethods.updateSession.mockResolvedValue(undefined);
      mockDBMethods.saveUserProgress.mockResolvedValue(undefined);

      const { result } = renderHook(() => useGamification());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.startReviewSession('deck-1');
      });

      await act(async () => {
        await result.current.recordReview(true, 'good');
      });

      // Streak should be updated
      expect(mockDBMethods.saveUserProgress).toHaveBeenCalled();
    });

    it('evening review (local) continues the streak: day keys are LOCAL, not UTC', async () => {
      // Only Date is faked; fake-indexeddb isn't used here (DB is mocked) but
      // keep the convention. Local 20:00 in a negative-offset timezone is
      // already the NEXT day in UTC.
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date(2026, 5, 10, 20, 0, 0));
        const progress: UserProgress = {
          ...createDefaultUserProgress(),
          currentStreak: 3,
          longestStreak: 5,
          lastReviewDate: '2026-06-09', // yesterday, local
        };
        mockDBMethods.getUserProgress.mockResolvedValue(progress);
        mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
        mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

        const { result } = renderHook(() => useGamification());
        await waitFor(() => {
          expect(result.current.isLoading).toBe(false);
        }, { timeout: 5000 });

        await act(async () => {
          await result.current.startReviewSession('deck-1');
        });
        await act(async () => {
          await result.current.recordReview(true, 'good', 'es');
        });

        expect(progress.currentStreak).toBe(4); // was reset to 1 by the UTC key
        expect(progress.lastReviewDate).toBe('2026-06-10');
      } finally {
        vi.useRealTimers();
      }
    });

    it('a second review on the same LOCAL day does not increment the streak again', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date(2026, 5, 10, 20, 0, 0));
        const progress: UserProgress = {
          ...createDefaultUserProgress(),
          currentStreak: 3,
          longestStreak: 5,
          lastReviewDate: '2026-06-10', // today, local
        };
        mockDBMethods.getUserProgress.mockResolvedValue(progress);
        mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
        mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

        const { result } = renderHook(() => useGamification());
        await waitFor(() => {
          expect(result.current.isLoading).toBe(false);
        }, { timeout: 5000 });

        await act(async () => {
          await result.current.startReviewSession('deck-1');
        });
        await act(async () => {
          await result.current.recordReview(true, 'good', 'es');
        });

        expect(progress.currentStreak).toBe(3); // old UTC key double-counted: 4
      } finally {
        vi.useRealTimers();
      }
    });

    it('a gap of more than one day resets the streak to 1, keeping the longest', async () => {
      const progress: UserProgress = {
        ...createDefaultUserProgress(),
        currentStreak: 6,
        longestStreak: 8,
        lastReviewDate: '2020-01-01',
      };
      mockDBMethods.getUserProgress.mockResolvedValue(progress);
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

      const { result } = renderHook(() => useGamification());
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.startReviewSession('deck-1');
      });
      await act(async () => {
        await result.current.recordReview(true, 'good');
      });

      expect(progress.currentStreak).toBe(1);
      expect(progress.longestStreak).toBe(8);
    });
  });

  describe('callbacks stability (2026-12-18)', () => {
    it('keeps action identities stable when a fresh callbacks object is passed each render', async () => {
      // FlashcardReview builds its callbacks object inline every render.
      // Before the ref fix, addXP/checkAchievements/addNewWordXP changed
      // identity on every render and re-subscribed the new-word listener.
      const { result, rerender } = renderHook(
        ({ cb }: { cb: { onXPEarned?: (amount: number, reason: string) => void } }) =>
          useGamification(cb),
        { initialProps: { cb: { onXPEarned: vi.fn() } } }
      );
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      const addNewWordXP = result.current.addNewWordXP;
      const checkAchievements = result.current.checkAchievements;

      rerender({ cb: { onXPEarned: vi.fn() } });

      expect(result.current.addNewWordXP).toBe(addNewWordXP);
      expect(result.current.checkAchievements).toBe(checkAchievements);
    });

    it('still invokes the latest callbacks (read through the ref)', async () => {
      const onXPEarned = vi.fn();
      mockDBMethods.getUserProgress.mockResolvedValue(createDefaultUserProgress());
      mockDBMethods.getAllLanguageProgress.mockResolvedValue([]);
      mockDBMethods.getAchievements.mockResolvedValue(createDefaultAchievements());

      const { result } = renderHook(() => useGamification({ onXPEarned }));
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      }, { timeout: 5000 });

      await act(async () => {
        await result.current.addConversationXP(1);
      });

      expect(onXPEarned).toHaveBeenCalledWith(20, 'Experience gained');
    });
  });
});