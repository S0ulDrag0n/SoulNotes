// Vitest globals are available - no explicit imports needed
import { applyLanguageProgress, levelForXP } from '../language-progress';
import type { LanguageProgress } from '@/types/gamification';

vi.stubGlobal('crypto', {
  randomUUID: () => `uuid-${Math.random().toString(36).slice(2)}`,
});

const mockGetLanguageProgress = vi.fn();
const mockSaveLanguageProgress = vi.fn();

vi.mock('../gamification-db', () => ({
  getGamificationDB: () =>
    Promise.resolve({
      getLanguageProgress: (...args: unknown[]) => mockGetLanguageProgress(...args),
      saveLanguageProgress: (...args: unknown[]) => mockSaveLanguageProgress(...args),
    }),
}));

function existingRow(overrides: Partial<LanguageProgress> = {}): LanguageProgress {
  return {
    id: 'lp-1',
    language: 'es',
    wordsLearned: 0,
    totalReviews: 0,
    accuracy: 0,
    averageSessionTime: 0,
    currentStreak: 0,
    longestStreak: 0,
    level: 1,
    xp: 0,
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('applyLanguageProgress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetLanguageProgress.mockResolvedValue(null);
    mockSaveLanguageProgress.mockResolvedValue(undefined);
  });

  it('no-ops without a language (no phantom row)', async () => {
    await applyLanguageProgress(undefined, { xp: 10 });
    expect(mockGetLanguageProgress).not.toHaveBeenCalled();
    expect(mockSaveLanguageProgress).not.toHaveBeenCalled();
  });

  it('creates a row on first contact and accrues xp/words/reviews', async () => {
    await applyLanguageProgress('es', { xp: 15, wordLearned: true });

    expect(mockSaveLanguageProgress).toHaveBeenCalledTimes(1);
    const saved = mockSaveLanguageProgress.mock.calls[0][0] as LanguageProgress;
    expect(saved.language).toBe('es');
    expect(saved.xp).toBe(15);
    expect(saved.wordsLearned).toBe(1);
    expect(saved.totalReviews).toBe(0);
    expect(saved.level).toBe(levelForXP(15));
  });

  it('accumulates on an existing row', async () => {
    mockGetLanguageProgress.mockResolvedValue(
      existingRow({ xp: 100, totalReviews: 3, accuracy: 67, wordsLearned: 2 })
    );

    await applyLanguageProgress('es', { xp: 20, reviewCorrect: true });

    const saved = mockSaveLanguageProgress.mock.calls[0][0] as LanguageProgress;
    expect(saved.xp).toBe(120);
    expect(saved.totalReviews).toBe(4);
    // previous correct count = round(0.67 * 3) = 2; (2 + 1) / 4 = 75%
    expect(saved.accuracy).toBe(75);
    expect(saved.wordsLearned).toBe(2);
  });

  it('lowers running accuracy on an incorrect review', async () => {
    mockGetLanguageProgress.mockResolvedValue(existingRow({ totalReviews: 1, accuracy: 100 }));

    await applyLanguageProgress('es', { xp: 5, reviewCorrect: false });

    const saved = mockSaveLanguageProgress.mock.calls[0][0] as LanguageProgress;
    expect(saved.totalReviews).toBe(2);
    expect(saved.accuracy).toBe(50);
  });

  it('maps level from the shared threshold ladder', () => {
    expect(levelForXP(0)).toBe(1);
    expect(levelForXP(99)).toBe(1);
    expect(levelForXP(100)).toBe(2);
    expect(levelForXP(250)).toBe(3);
  });

  it('bookkeeping failures never reject the award path', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockGetLanguageProgress.mockRejectedValue(new Error('idb down'));

    await expect(applyLanguageProgress('es', { xp: 10 })).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
