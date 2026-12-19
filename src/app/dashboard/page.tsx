'use client';

import { useState, useEffect } from 'react';
import { StreakDisplay } from '@/components/StreakDisplay';
import { XPDisplay } from '@/components/XPDisplay';
import { AchievementsDisplay } from '@/components/AchievementsDisplay';
import { WeeklyProgressChart } from '@/components/WeeklyProgressChart';
import { LearningProfileCard } from '@/components/LearningProfileCard';
import { PronunciationCard } from '@/components/PronunciationCard';
import { PracticeRecommendations } from '@/components/PracticeRecommendations';
import { getLearningProfileService } from '@/lib/learning-profile-service';
import type { LearningProfile, WeeklyProgress } from '@/types/learning-profile';
import { AlertTriangleIcon } from '@/components/icons';

export default function DashboardPage() {
  // (2026-12-18 scan: this page called useGamification() and discarded the
  // result — a third full instance on top of the three inside StreakDisplay,
  // XPDisplay and AchievementsDisplay, doing extra DB loads and default
  // writes for nothing. Removed.)
  const [selectedLanguage, setSelectedLanguage] = useState<string>('en');
  const [currentProfile, setCurrentProfile] = useState<LearningProfile | null>(null);
  const [weeklyProgress, setWeeklyProgress] = useState<WeeklyProgress[]>([]);
  const [availableLanguages, setAvailableLanguages] = useState<string[]>(['en']);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadProfile() {
      setIsLoading(true);
      setError(null);
      try {
        const service = await getLearningProfileService();
        
        // Get all profiles to find available languages
        const allProfiles = await service.getAllProfiles();
        if (cancelled) return;
        if (allProfiles.length > 0) {
          // Sorted + deduped: this list feeds <select> options keyed by
          // language, and duplicate rows used to produce duplicate options.
          const languages = Array.from(new Set(allProfiles.map(p => p.language))).sort();
          setAvailableLanguages(languages);
          // Select the first language if current one doesn't exist
          if (!languages.includes(selectedLanguage)) {
            setSelectedLanguage(languages[0]);
          }
        }
        
        const profile = await service.getProfile(selectedLanguage);
        if (cancelled) return;
        setCurrentProfile(profile);
        
        if (profile) {
          const progress = await service.getWeeklyProgress(selectedLanguage);
          if (cancelled) return;
          setWeeklyProgress(progress);
        } else {
          setWeeklyProgress([]);
        }
      } catch (error) {
        console.error('Failed to load learning profile:', error);
        if (!cancelled) {
          setError('Failed to load your learning profile. Please try refreshing the page.');
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }
    loadProfile();

    // Cancellation guard (2026-12-14 audit): switching languages quickly let
    // an older request for the PREVIOUS language resolve last and overwrite
    // the new selection's profile and weekly chart.
    return () => {
      cancelled = true;
    };
  }, [selectedLanguage]);

  return (
    <div className="sn-page">
      <main className="sn-main">
        <div className="sn-rise mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="sn-kicker">SoulNotes · Insights</p>
            <h1 className="sn-title-lg mt-2">
              Dashboard
            </h1>
            <p className="sn-subtitle mt-1.5">
              Track your language learning progress
            </p>
          </div>

          {availableLanguages.length > 1 && (
            <select
              value={selectedLanguage}
              onChange={(e) => setSelectedLanguage(e.target.value)}
              aria-label="Select language"
              className="sn-input w-auto min-w-[7rem]"
            >
              {availableLanguages.map((lang) => (
                <option key={lang} value={lang}>{lang.toUpperCase()}</option>
              ))}
            </select>
          )}
        </div>

        {isLoading ? (
          <div
            role="status"
            aria-label="Loading dashboard"
            className="flex min-h-[400px] items-center justify-center"
          >
            <span className="sn-spinner" />
          </div>
        ) : error ? (
          <div className="flex min-h-[400px] items-center justify-center">
            <div className="sn-card sn-card-pad max-w-md text-center">
              <div className="sn-float mb-4 flex justify-center text-[var(--sn-warn)]" aria-hidden="true">
                <AlertTriangleIcon size={36} />
              </div>
              <h2 className="mb-2 text-lg font-semibold tracking-tight text-[var(--sn-ink)]">
                Something went wrong
              </h2>
              <p className="mb-4 text-sm sn-muted">
                {error}
              </p>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="sn-btn sn-btn-primary"
              >
                Refresh Page
              </button>
            </div>
          </div>
        ) : (
          <div className="sn-stagger grid gap-6 lg:grid-cols-3">
            {/* Left Column - Stats */}
            <div className="space-y-6">
              <StreakDisplay />
              <XPDisplay />
              <AchievementsDisplay />
            </div>

            {/* Middle Column - Progress */}
            <div className="space-y-6">
              <WeeklyProgressChart data={weeklyProgress} />
              
              {currentProfile && (
                <LearningProfileCard profile={currentProfile} />
              )}

              <PronunciationCard profile={currentProfile} />

              {!currentProfile && (
                <div className="sn-card sn-card-pad">
                  <h3 className="sn-h2 mb-3">
                    Learning Profile
                  </h3>
                  <p className="text-sm sn-muted">
                    Start practicing to build your learning profile. Your strengths and areas for improvement will appear here.
                  </p>
                </div>
              )}
            </div>

            {/* Right Column - Recommendations */}
            <div>
              <PracticeRecommendations language={selectedLanguage} />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
