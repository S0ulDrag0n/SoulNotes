// Standalone gamification actions used by practice features that do not mount
// the full useGamification state hook (pronunciation drills).

import { getGamificationDB } from './gamification-db';
import { applyLanguageProgress, levelForXP } from './language-progress';
import { localDateKey, localYesterdayKey } from './local-date';
import { LEVEL_THRESHOLDS, XP_VALUES, type UserProgress } from '@/types/gamification';

export interface PronunciationAttemptAward {
  xp: number;
  level: number;
  leveledUp: boolean;
  streak: number;
}

function defaultProgress(): UserProgress {
  return {
    id: 'default',
    currentStreak: 0,
    longestStreak: 0,
    lastReviewDate: null,
    totalXP: 0,
    currentLevel: 1,
    xpToNextLevel: LEVEL_THRESHOLDS[1],
    totalWordsLearned: 0,
    totalReviews: 0,
    totalConversations: 0,
    totalMinutesPracticed: 0,
    totalPronunciationAttempts: 0,
    totalPronunciationMastered: 0,
    totalPronunciationSessions: 0,
    pronunciationAverageScore: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

/** XP for one pronunciation attempt: base + score quality + mastery bonus. */
export function pronunciationAttemptXP(score: number): number {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const quality = Math.round(clamped / 10);
  const mastery = clamped >= 80 ? XP_VALUES.PRONUNCIATION_MASTERED : 0;
  return XP_VALUES.PRONUNCIATION_ATTEMPT + quality + mastery;
}

/**
 * Award XP + streak + pronunciation stats for one scored attempt, mirroring
 * FlashcardReview's per-card bookkeeping (XP, level, daily streak, language
 * progress).
 */
export async function recordPronunciationAttempt(params: {
  score: number;
  language?: string;
}): Promise<PronunciationAttemptAward> {
  const score = Math.max(0, Math.min(100, Math.round(params.score)));
  const xp = pronunciationAttemptXP(score);
  const db = await getGamificationDB();
  let progress = await db.getUserProgress();
  if (!progress) progress = defaultProgress();

  const previousLevel = progress.currentLevel;
  progress.totalXP += xp;
  const level = levelForXP(progress.totalXP);
  progress.currentLevel = level;
  const nextThreshold = LEVEL_THRESHOLDS[level];
  progress.xpToNextLevel = nextThreshold === undefined ? 0 : Math.max(0, nextThreshold - progress.totalXP);

  const previousAttempts = progress.totalPronunciationAttempts ?? 0;
  const previousAverage = progress.pronunciationAverageScore ?? 0;
  progress.totalPronunciationAttempts = previousAttempts + 1;
  progress.totalPronunciationMastered =
    (progress.totalPronunciationMastered ?? 0) + (score >= 80 ? 1 : 0);
  progress.pronunciationAverageScore = Math.round(
    (previousAverage * previousAttempts + score) / (previousAttempts + 1),
  );

  // Same local-calendar streak rule as useGamification.updateStreak.
  const today = localDateKey();
  const lastDate = progress.lastReviewDate?.slice(0, 10);
  if (lastDate !== today) {
    if (lastDate && lastDate === localYesterdayKey()) {
      progress.currentStreak += 1;
    } else {
      progress.currentStreak = 1;
    }
    progress.longestStreak = Math.max(progress.longestStreak, progress.currentStreak);
    progress.lastReviewDate = today;
  } else if (!progress.lastReviewDate) {
    progress.lastReviewDate = today;
  }

  progress.updatedAt = new Date();
  await db.saveUserProgress(progress);
  await applyLanguageProgress(params.language, { xp });

  return {
    xp,
    level,
    leveledUp: level > previousLevel,
    streak: progress.currentStreak,
  };
}

/** Bookkeeping for a finished pronunciation session (minutes/session count). */
export async function recordPronunciationSession(params: {
  minutes: number;
  language?: string;
}): Promise<void> {
  const db = await getGamificationDB();
  let progress = await db.getUserProgress();
  if (!progress) progress = defaultProgress();
  const minutes = Math.max(0, Math.round(params.minutes));
  progress.totalMinutesPracticed += minutes;
  progress.totalPronunciationSessions = (progress.totalPronunciationSessions ?? 0) + 1;
  progress.updatedAt = new Date();
  await db.saveUserProgress(progress);
  await applyLanguageProgress(params.language, { xp: 0 });
}
