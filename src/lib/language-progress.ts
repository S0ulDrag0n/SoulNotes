/**
 * Per-language progress bookkeeping (2026-12-14 audit).
 *
 * `languageProgress` rows were READ by useGamification (dashboard language
 * list, per-language stats) but WRITTEN by nobody in production code, so
 * per-language XP/reviews/accuracy could never show anything real. The award
 * paths (card reviews, new words, conversations) upsert through here.
 *
 * Best-effort by design: an award must never fail because bookkeeping did.
 */

import { getGamificationDB } from './gamification-db';
import { LEVEL_THRESHOLDS, type LanguageProgress } from '@/types/gamification';

export interface LanguageProgressDelta {
  /** XP earned in this language */
  xp?: number;
  /** A card review happened in this language (correct/incorrect) */
  reviewCorrect?: boolean;
  /** A new word was saved in this language */
  wordLearned?: boolean;
}

// LEVEL_THRESHOLDS is an array: index i is the XP needed for level i + 1
// (mirrors calculateLevel in useGamification).
export function levelForXP(xp: number): number {
  let level = 1;
  LEVEL_THRESHOLDS.forEach((threshold, index) => {
    if (xp >= threshold) level = index + 1;
  });
  return level;
}

export async function applyLanguageProgress(
  language: string | undefined,
  delta: LanguageProgressDelta
): Promise<void> {
  if (!language) return;

  try {
    const db = await getGamificationDB();
    const existing = await db.getLanguageProgress(language);
    const progress: LanguageProgress = existing ?? {
      id: crypto.randomUUID(),
      language,
      wordsLearned: 0,
      totalReviews: 0,
      accuracy: 0,
      averageSessionTime: 0,
      currentStreak: 0,
      longestStreak: 0,
      level: 1,
      xp: 0,
      updatedAt: new Date(),
    };

    if (delta.xp) {
      progress.xp += delta.xp;
    }
    if (delta.wordLearned) {
      progress.wordsLearned += 1;
    }
    if (typeof delta.reviewCorrect === 'boolean') {
      // Running accuracy: recover the previous correct count from the stored
      // percentage (rounding drift is negligible at this scale).
      const previousReviews = progress.totalReviews;
      const previousCorrect = Math.round((progress.accuracy / 100) * previousReviews);
      progress.totalReviews = previousReviews + 1;
      progress.accuracy = Math.round(
        ((previousCorrect + (delta.reviewCorrect ? 1 : 0)) / progress.totalReviews) * 100
      );
    }

    progress.level = levelForXP(progress.xp);
    progress.updatedAt = new Date();

    await db.saveLanguageProgress(progress);
  } catch (error) {
    console.error('Failed to update language progress:', error);
  }
}
