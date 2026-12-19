// Vitest globals are available - no explicit imports needed
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { localDateKey, localYesterdayKey } from '@/lib/local-date';
import type { UserProgress } from '@/types/gamification';

type Actions = typeof import('../gamification-actions');
type GamiDb = typeof import('../gamification-db');

async function fresh(): Promise<{ actions: Actions; gami: GamiDb }> {
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  const actions = await import('../gamification-actions');
  const gami = await import('../gamification-db');
  return { actions, gami };
}

function progress(over: Partial<UserProgress> = {}): UserProgress {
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
    ...over,
  };
}

describe('gamification pronunciation actions', () => {
  it('scores XP with quality + mastery bonus and clamps the score', async () => {
    const { actions } = await fresh();
    expect(actions.pronunciationAttemptXP(85)).toBe(10 + 9 + 10);
    expect(actions.pronunciationAttemptXP(73)).toBe(10 + 7);
    expect(actions.pronunciationAttemptXP(150)).toBe(10 + 10 + 10);
    expect(actions.pronunciationAttemptXP(-5)).toBe(10);
  });

  it('records attempt XP, level, streak, average score, and language progress', async () => {
    const { actions, gami } = await fresh();
    const db = await gami.getGamificationDB();
    await db.saveUserProgress(progress());

    const first = await actions.recordPronunciationAttempt({ score: 90, language: 'es' });
    expect(first).toEqual({ xp: 29, level: 1, leveledUp: false, streak: 1 });
    const afterFirst = (await db.getUserProgress())!;
    expect(afterFirst.totalXP).toBe(29);
    expect(afterFirst.currentStreak).toBe(1);
    expect(afterFirst.lastReviewDate).toBe(localDateKey());
    expect(afterFirst.totalPronunciationAttempts).toBe(1);
    expect(afterFirst.totalPronunciationMastered).toBe(1);
    expect(afterFirst.pronunciationAverageScore).toBe(90);
    const lang = await db.getLanguageProgress('es');
    expect(lang).toMatchObject({ xp: 29, totalReviews: 0 });

    const second = await actions.recordPronunciationAttempt({ score: 70, language: 'es' });
    expect(second.xp).toBe(17);
    expect(second.streak).toBe(1); // same day does not double-increment
    const afterSecond = (await db.getUserProgress())!;
    expect(afterSecond.totalPronunciationAttempts).toBe(2);
    expect(afterSecond.totalPronunciationMastered).toBe(1);
    expect(afterSecond.pronunciationAverageScore).toBe(80);
  });

  it('continues a streak from yesterday and resets an old streak', async () => {
    const { actions, gami } = await fresh();
    const db = await gami.getGamificationDB();
    await db.saveUserProgress(
      progress({ lastReviewDate: localYesterdayKey(), currentStreak: 4, longestStreak: 4 }),
    );
    const continued = await actions.recordPronunciationAttempt({ score: 60 });
    expect(continued.streak).toBe(5);
    expect((await db.getUserProgress())!.longestStreak).toBe(5);

    await db.saveUserProgress(progress({ lastReviewDate: '2020-01-01', currentStreak: 9, longestStreak: 9 }));
    const reset = await actions.recordPronunciationAttempt({ score: 60 });
    expect(reset.streak).toBe(1);
    expect((await db.getUserProgress())!.longestStreak).toBe(9);
  });

  it('records pronunciation session minutes and session count', async () => {
    const { actions, gami } = await fresh();
    const db = await gami.getGamificationDB();
    await db.saveUserProgress(progress({ totalMinutesPracticed: 10 }));
    await actions.recordPronunciationSession({ minutes: 3, language: 'fr' });
    const after = (await db.getUserProgress())!;
    expect(after.totalMinutesPracticed).toBe(13);
    expect(after.totalPronunciationSessions).toBe(1);
  });
});
