'use client';

import { useGamification } from '@/hooks/useGamification';
import type { LearningProfile } from '@/types/learning-profile';
import { AudioLinesIcon, MicIcon } from './icons';

export interface PronunciationCardProps {
  profile?: LearningProfile | null;
}

export function PronunciationCard({ profile }: PronunciationCardProps) {
  const { userProgress } = useGamification();
  const attempts = userProgress?.totalPronunciationAttempts ?? 0;
  const mastered = userProgress?.totalPronunciationMastered ?? 0;
  const sessions = userProgress?.totalPronunciationSessions ?? 0;
  const average =
    attempts > 0 ? Math.round(userProgress?.pronunciationAverageScore ?? 0) : null;
  const score = profile?.pronunciationScore ?? average;

  return (
    <div className="sn-card sn-card-pad">
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--sn-accent-bg)] text-[var(--sn-accent)]"
          >
            <AudioLinesIcon size={16} />
          </span>
          <h3 className="sn-h2">Pronunciation</h3>
        </div>
        <a href="/pronunciation" className="sn-btn sn-btn-ghost sn-btn-sm">
          <MicIcon size={14} />
          Practice
        </a>
      </div>

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3">
          <p className="text-2xl font-bold tracking-tight text-[var(--sn-accent)]">
            {score !== undefined && score !== null ? `${score}%` : '—'}
          </p>
          <p className="text-xs sn-faint">Score</p>
        </div>
        <div className="rounded-xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3">
          <p className="text-2xl font-bold tracking-tight text-[var(--sn-ink)]">{attempts}</p>
          <p className="text-xs sn-faint">Attempts</p>
        </div>
        <div className="rounded-xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3">
          <p className="text-2xl font-bold tracking-tight text-[var(--sn-ok)]">{mastered}</p>
          <p className="text-xs sn-faint">Mastered</p>
        </div>
      </div>
      <p className="mt-3 text-xs sn-muted">
        {sessions > 0
          ? `${sessions} pronunciation ${sessions === 1 ? 'session' : 'sessions'} completed.`
          : 'Practice pronunciation to earn XP and build your score.'}
      </p>
    </div>
  );
}
