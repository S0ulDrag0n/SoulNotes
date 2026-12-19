'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { getGamificationDB } from '@/lib/gamification-db';
import { applyLanguageProgress } from '@/lib/language-progress';
import { subscribeNewWord } from '@/lib/new-word-events';
import { localDateKey, localYesterdayKey } from '@/lib/local-date';
import { useGamificationInit } from '@/providers/GamificationProvider';
import {
  UserProgress,
  LanguageProgress,
  Achievement,
  AchievementType,
  ReviewSession,
  XP_VALUES,
  LEVEL_THRESHOLDS,
  LEVEL_NAMES,
  ACHIEVEMENT_DEFINITIONS,
} from '@/types/gamification';

export interface GamificationCallbacks {
  onXPEarned?: (amount: number, reason: string) => void;
  onAchievementUnlocked?: (achievement: Achievement) => void;
  onLevelUp?: (newLevel: number, levelName: string) => void;
  onStreakUpdated?: (streak: number) => void;
}

interface UseGamificationReturn {
  userProgress: UserProgress | null;
  languageProgress: LanguageProgress[];
  achievements: Achievement[];
  currentSession: ReviewSession | null;
  isLoading: boolean;
  
  // Actions
  startReviewSession: (deckId: string) => Promise<void>;
  recordReview: (correct: boolean, rating: 'again' | 'hard' | 'good' | 'easy', language?: string) => Promise<number>; // returns XP earned
  endReviewSession: () => Promise<ReviewSession | null>;
  addConversationXP: (minutes: number, language?: string) => Promise<void>;
  addNewWordXP: (language?: string) => Promise<void>;
  checkAchievements: () => Promise<Achievement[]>;
  getLevelName: (level: number) => string;
  getXPProgress: () => { current: number; needed: number; percentage: number; isMaxLevel: boolean };
  refreshProgress: () => Promise<void>;
}

export function useGamification(callbacks?: GamificationCallbacks): UseGamificationReturn {
  const { isInitialized, error: initError } = useGamificationInit();
  const [userProgress, setUserProgress] = useState<UserProgress | null>(null);
  const [languageProgress, setLanguageProgress] = useState<LanguageProgress[]>([]);
  const [achievements, setAchievements] = useState<Achievement[]>([]);
  const [currentSession, setCurrentSession] = useState<ReviewSession | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Live mirror of currentSession + a setter that updates BOTH synchronously.
  // recordReview / endReviewSession / checkAchievements run inside async
  // handlers in FlashcardReview; those closures captured the session from the
  // render when the click started. On the LAST card of a session that meant
  // the summary and the persisted row used the pre-rating session (last card
  // missing, endedAt null — 2026-12-18 scan). Reading a ref that is updated
  // synchronously fixes every stale-closure path.
  const currentSessionRef = useRef<ReviewSession | null>(null);
  const setSession = useCallback((session: ReviewSession | null) => {
    currentSessionRef.current = session;
    setCurrentSession(session);
  }, []);

  // Callbacks live in a ref: a fresh callbacks object on every render (the
  // FlashcardReview pattern) used to churn addXP/checkAchievements/
  // addNewWordXP identities, re-subscribing the new-word listener on every
  // render (2026-12-18 scan).
  const callbacksRef = useRef<GamificationCallbacks | undefined>(callbacks);
  useEffect(() => {
    callbacksRef.current = callbacks;
  });

  // Create default user progress
  const createDefaultUserProgress = useCallback((): UserProgress => ({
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
  }), []);

  // Calculate level from XP
  const calculateLevel = useCallback((xp: number): { level: number; xpToNext: number } => {
    for (let i = LEVEL_THRESHOLDS.length - 1; i >= 0; i--) {
      if (xp >= LEVEL_THRESHOLDS[i]) {
        const nextThreshold = LEVEL_THRESHOLDS[i + 1];
        // At max level there is no next threshold. The old fallback
        // (LEVEL_THRESHOLDS[i]) made xpToNext negative once totalXP passed
        // the cap (2026-12-18 scan).
        return {
          level: i + 1,
          xpToNext: nextThreshold === undefined ? 0 : Math.max(0, nextThreshold - xp),
        };
      }
    }
    return { level: 1, xpToNext: LEVEL_THRESHOLDS[1] };
  }, []);

  // Initialize data from database
  useEffect(() => {
    // Wait for database initialization
    if (!isInitialized) {
      return;
    }
    
    // Handle initialization error
    if (initError) {
      console.error('Gamification database initialization error:', initError);
      setIsLoading(false);
      return;
    }

    let mounted = true;

    async function loadProgress() {
      try {
        const db = await getGamificationDB();
        
        // Load user progress
        let progress = await db.getUserProgress();
        if (!progress) {
          progress = createDefaultUserProgress();
          await db.saveUserProgress(progress);
        }
        
        if (!mounted) return;
        setUserProgress(progress);
        
        // Load language progress
        const langProgress = await db.getAllLanguageProgress();
        if (!mounted) return;
        setLanguageProgress(langProgress);
        
        // Load or initialize achievements
        let storedAchievements = await db.getAchievements();
        if (storedAchievements.length === 0) {
          storedAchievements = ACHIEVEMENT_DEFINITIONS.map(def => ({
            ...def,
            unlockedAt: null,
            progress: 0,
          }));
          await db.saveAchievements(storedAchievements);
        }
        if (!mounted) return;
        setAchievements(storedAchievements);
      } catch (error) {
        console.error('Failed to load gamification data:', error);
      } finally {
        if (mounted) {
          setIsLoading(false);
        }
      }
    }
    
    loadProgress();
    
    return () => {
      mounted = false;
    };
  }, [createDefaultUserProgress, isInitialized, initError]);

  // Add XP to user progress
  const addXP = useCallback(async (amount: number, reason: string = 'Experience gained'): Promise<void> => {
    const db = await getGamificationDB();
    let progress = await db.getUserProgress();
    if (!progress) progress = createDefaultUserProgress();
    
    const previousLevel = progress.currentLevel;
    
    progress.totalXP += amount;
    const { level, xpToNext } = calculateLevel(progress.totalXP);
    progress.currentLevel = level;
    progress.xpToNextLevel = xpToNext;
    progress.updatedAt = new Date();
    
    await db.saveUserProgress(progress);
    setUserProgress(progress);
    
    // Notify XP earned
    callbacksRef.current?.onXPEarned?.(amount, reason);
    
    // Check for level up
    if (level > previousLevel) {
      const levelName = LEVEL_NAMES[level] || `Level ${level}`;
      callbacksRef.current?.onLevelUp?.(level, levelName);
    }
  }, [createDefaultUserProgress, calculateLevel]);

  // Update streak
  const updateStreak = useCallback(async (): Promise<void> => {
    const db = await getGamificationDB();
    let progress = await db.getUserProgress();
    if (!progress) progress = createDefaultUserProgress();
    
    const previousStreak = progress.currentStreak;
    // LOCAL calendar day keys (was toISOString() = UTC date: at 20:00 in
    // UTC-8 that is already "tomorrow", so evening reviews reset the streak
    // or same-day evening reviews incremented it twice — 2026-12-18 scan).
    const today = localDateKey();
    const lastReview = progress.lastReviewDate;
    
    if (lastReview) {
      // lastReviewDate is a local calendar key; tolerate legacy full-ISO rows.
      const lastDateStr = lastReview.slice(0, 10);
      const yesterdayStr = localYesterdayKey();

      if (lastDateStr === yesterdayStr) {
        // Consecutive day
        progress.currentStreak += 1;
      } else if (lastDateStr !== today) {
        // Streak broken
        progress.currentStreak = 1;
      }
      // Same day - no change
    } else {
      progress.currentStreak = 1;
    }
    
    progress.longestStreak = Math.max(progress.longestStreak, progress.currentStreak);
    progress.lastReviewDate = today;
    progress.updatedAt = new Date();
    
    await db.saveUserProgress(progress);
    setUserProgress(progress);
    
    // Notify streak update if it changed
    if (progress.currentStreak !== previousStreak && progress.currentStreak > 0) {
      callbacksRef.current?.onStreakUpdated?.(progress.currentStreak);
    }
  }, [createDefaultUserProgress]);

  // Start a review session
  const startReviewSession = useCallback(async (deckId: string): Promise<void> => {
    const session: ReviewSession = {
      id: crypto.randomUUID(),
      deckId,
      startedAt: new Date(),
      endedAt: null,
      cardsReviewed: 0,
      correctAnswers: 0,
      xpEarned: 0,
      perfectStreak: 0,
    };
    
    const db = await getGamificationDB();
    await db.createSession(session);
    setSession(session);
  }, [setSession]);

  // Record a review
  const recordReview = useCallback(async (
    correct: boolean,
    rating: 'again' | 'hard' | 'good' | 'easy',
    language?: string
  ): Promise<number> => {
    const session = currentSessionRef.current;
    if (!session) return 0;
    
    // Calculate XP
    let xp = XP_VALUES.CARD_REVIEW;
    if (correct) {
      xp += XP_VALUES.CARD_CORRECT;
      if (rating === 'easy') {
        xp += XP_VALUES.CARD_PERFECT - XP_VALUES.CARD_CORRECT;
      }
    }
    
    // Streak bonus
    if (userProgress && userProgress.currentStreak > 0) {
      xp += XP_VALUES.STREAK_BONUS * Math.min(userProgress.currentStreak, 10);
    }
    
    const db = await getGamificationDB();
    
    // Update session
    const updatedSession = {
      ...session,
      cardsReviewed: session.cardsReviewed + 1,
      correctAnswers: session.correctAnswers + (correct ? 1 : 0),
      xpEarned: session.xpEarned + xp,
      perfectStreak: correct ? session.perfectStreak + 1 : 0,
    };
    await db.updateSession(updatedSession);
    setSession(updatedSession);
    
    // Update user progress
    let progress = await db.getUserProgress();
    if (progress) {
      progress.totalReviews += 1;
      progress.updatedAt = new Date();
      await db.saveUserProgress(progress);
      setUserProgress(progress);
    }
    
    // Add XP
    await addXP(xp);
    
    // Update streak if first review of the day (local calendar key, matching
    // the key updateStreak stores).
    const today = localDateKey();
    if (progress?.lastReviewDate?.slice(0, 10) !== today) {
      await updateStreak();
    }

    // Per-language bookkeeping: the dashboard language list and per-language
    // stats read languageProgress, which production code never wrote (2026-12-14).
    await applyLanguageProgress(language, { xp, reviewCorrect: correct });
    
    return xp;
  }, [userProgress, addXP, updateStreak, setSession]);

  // (endReviewSession lives BELOW checkAchievements: it awaits that callback,
  // and it now returns the ended session so callers don't need to snapshot
  // the possibly-stale currentSession state themselves.)

  // Add conversation XP
  const addConversationXP = useCallback(async (minutes: number, language?: string): Promise<void> => {
    const xp = minutes * XP_VALUES.CONVERSATION_MINUTE;
    await addXP(xp);
    
    const db = await getGamificationDB();
    let progress = await db.getUserProgress();
    if (progress) {
      progress.totalConversations += 1;
      progress.totalMinutesPracticed += minutes;
      await db.saveUserProgress(progress);
      setUserProgress(progress);
    }

    await applyLanguageProgress(language, { xp });
  }, [addXP]);

  // Add new word XP
  const addNewWordXP = useCallback(async (language?: string): Promise<void> => {
    await addXP(XP_VALUES.NEW_WORD);
    
    const db = await getGamificationDB();
    let progress = await db.getUserProgress();
    if (progress) {
      progress.totalWordsLearned += 1;
      await db.saveUserProgress(progress);
      setUserProgress(progress);
    }

    await applyLanguageProgress(language, { xp: XP_VALUES.NEW_WORD, wordLearned: true });
  }, [addXP]);

  // New words are saved through useVocabulary (per-page hook instances), while
  // the XP/achievement engine lives here. Every mounted instance subscribes and
  // the FIRST claimer consumes the event, so the award fires exactly once
  // app-wide no matter how many panels are open (lib/new-word-events).
  useEffect(() => {
    return subscribeNewWord((language) => {
      addNewWordXP(language).catch((error) => {
        console.error('New-word XP award failed:', error);
      });
      return true; // claimed
    });
  }, [addNewWordXP]);

  // Check achievements
  const checkAchievements = useCallback(async (): Promise<Achievement[]> => {
    const db = await getGamificationDB();
    const progress = await db.getUserProgress();
    const currentAchievements = await db.getAchievements();
    const newlyUnlocked: Achievement[] = [];
    // Latest session from the ref, NOT a closure copy (stale on the last card).
    const session = currentSessionRef.current;
    
    for (const achievement of currentAchievements) {
      if (achievement.unlockedAt) continue;
      
      let newProgress = 0;
      let unlocked = false;
      
      switch (achievement.type) {
        case 'streak_7':
        case 'streak_30':
        case 'streak_100':
          newProgress = progress?.currentStreak || 0;
          unlocked = newProgress >= achievement.requirement;
          break;
        case 'words_100':
        case 'words_500':
        case 'words_1000':
          newProgress = progress?.totalWordsLearned || 0;
          unlocked = newProgress >= achievement.requirement;
          break;
        case 'reviews_100':
        case 'reviews_500':
        case 'reviews_1000':
          newProgress = progress?.totalReviews || 0;
          unlocked = newProgress >= achievement.requirement;
          break;
        case 'perfect_10':
        case 'perfect_50':
          newProgress = session?.perfectStreak || 0;
          unlocked = newProgress >= achievement.requirement;
          break;
        case 'conversation_10':
        case 'conversation_50':
          newProgress = progress?.totalConversations || 0;
          unlocked = newProgress >= achievement.requirement;
          break;
        case 'early_bird':
          const hour = new Date().getHours();
          unlocked = hour < 7;
          newProgress = unlocked ? 1 : 0;
          break;
        case 'night_owl':
          const hourNow = new Date().getHours();
          unlocked = hourNow >= 23;
          newProgress = unlocked ? 1 : 0;
          break;
        case 'weekend_warrior':
          const day = new Date().getDay();
          unlocked = day === 0 || day === 6;
          newProgress = unlocked ? 1 : 0;
          break;
        case 'marathon':
          if (session) {
            const minutes = (Date.now() - new Date(session.startedAt).getTime()) / 60000;
            newProgress = Math.floor(minutes);
            unlocked = minutes >= achievement.requirement;
          }
          break;
        case 'sprinter':
          newProgress = session?.cardsReviewed || 0;
          unlocked = newProgress >= achievement.requirement;
          break;
        case 'perfectionist':
          if (session && session.cardsReviewed > 0) {
            const accuracy = (session.correctAnswers / session.cardsReviewed) * 100;
            newProgress = Math.floor(accuracy);
            unlocked = accuracy >= 100 && session.cardsReviewed >= 10;
          }
          break;
        case 'polyglot':
          const languages = await db.getAllLanguageProgress();
          newProgress = languages.length;
          unlocked = languages.length >= achievement.requirement;
          break;
      }
      
      achievement.progress = Math.min(100, (newProgress / achievement.requirement) * 100);
      
      if (unlocked && !achievement.unlockedAt) {
        achievement.unlockedAt = new Date();
        newlyUnlocked.push(achievement);
        await addXP(XP_VALUES.ACHIEVEMENT_BONUS, 'Achievement unlocked!');
        
        // Notify achievement unlocked
        callbacksRef.current?.onAchievementUnlocked?.(achievement);
      }
      
      await db.saveAchievement(achievement);
    }
    
    setAchievements([...currentAchievements]);
    return newlyUnlocked;
  }, [addXP]);

  // End review session — returns the FINAL session (including the last
  // rating + endedAt) so callers can snapshot it without racing state.
  const endReviewSession = useCallback(async (): Promise<ReviewSession | null> => {
    const session = currentSessionRef.current;
    if (!session) return null;

    const db = await getGamificationDB();
    const endedSession: ReviewSession = {
      ...session,
      endedAt: new Date(),
    };
    await db.updateSession(endedSession);

    // Keep the ref pointing at the ENDED session while the achievement check
    // runs (session-based achievements read it), then clear the state.
    setSession(endedSession);

    // Check for session-based achievements
    await checkAchievements();

    setSession(null);
    return endedSession;
  }, [checkAchievements, setSession]);

  // Get level name
  const getLevelName = useCallback((level: number): string => {
    return LEVEL_NAMES[level] || `Level ${level}`;
  }, []);

  // Get XP progress for current level
  const getXPProgress = useCallback((): { current: number; needed: number; percentage: number; isMaxLevel: boolean } => {
    if (!userProgress) return { current: 0, needed: LEVEL_THRESHOLDS[1], percentage: 0, isMaxLevel: false };

    const maxLevel = LEVEL_THRESHOLDS.length;
    const currentLevel = Math.min(Math.max(userProgress.currentLevel, 1), maxLevel);
    const currentLevelThreshold = LEVEL_THRESHOLDS[currentLevel - 1];
    const xpInLevel = Math.max(0, userProgress.totalXP - currentLevelThreshold);

    if (currentLevel >= maxLevel) {
      // Top level: no next threshold to divide by. The old math produced
      // NaN (0/0) at the cap and told max-level users "0 XP to next level"
      // (2026-12-18 scan).
      return { current: xpInLevel, needed: 0, percentage: 100, isMaxLevel: true };
    }

    const nextLevelThreshold = LEVEL_THRESHOLDS[currentLevel];
    const levelSpan = nextLevelThreshold - currentLevelThreshold;

    return {
      current: xpInLevel,
      // Remaining XP to the next level. This used to return the level SPAN
      // (nextThreshold - currentThreshold), so XPDisplay read "50 XP ...
      // 250 XP to next level" when only 200 was actually left.
      needed: Math.max(0, nextLevelThreshold - userProgress.totalXP),
      percentage: levelSpan > 0 ? Math.min(100, (xpInLevel / levelSpan) * 100) : 100,
      isMaxLevel: false,
    };
  }, [userProgress]);

  // Refresh progress from database
  const refreshProgress = useCallback(async (): Promise<void> => {
    const db = await getGamificationDB();
    
    const progress = await db.getUserProgress();
    if (progress) setUserProgress(progress);
    
    const langProgress = await db.getAllLanguageProgress();
    setLanguageProgress(langProgress);
    
    const storedAchievements = await db.getAchievements();
    setAchievements(storedAchievements);
  }, []);

  return {
    userProgress,
    languageProgress,
    achievements,
    currentSession,
    isLoading,
    startReviewSession,
    recordReview,
    endReviewSession,
    addConversationXP,
    addNewWordXP,
    checkAchievements,
    getLevelName,
    getXPProgress,
    refreshProgress,
  };
}