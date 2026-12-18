'use client';

import type { LearningProfile } from '@/types/learning-profile';

interface LearningProfileCardProps {
  profile: LearningProfile;
}

export function LearningProfileCard({ profile }: LearningProfileCardProps) {
  const scores = [
    { label: 'Grammar', score: profile.grammarScore, color: 'var(--sn-accent-2)' },
    { label: 'Vocabulary', score: profile.vocabularyScore, color: 'var(--sn-ok)' },
    { label: 'Pronunciation', score: profile.pronunciationScore, color: 'var(--sn-accent)' },
    { label: 'Fluency', score: profile.fluencyScore, color: 'var(--sn-warn)' },
  ];

  return (
    <div className="sn-card sn-card-pad">
      <h3 className="sn-h2 mb-4">
        Learning Profile
      </h3>

      {/* Overall Score */}
      <div className="mb-5 flex items-center justify-center">
        <div className="relative h-28 w-28">
          <svg className="h-28 w-28 -rotate-90 transform">
            <circle
              cx="56"
              cy="56"
              r="40"
              stroke="currentColor"
              strokeWidth="8"
              fill="none"
              className="text-[var(--sn-border)]"
            />
            <circle
              cx="56"
              cy="56"
              r="40"
              stroke="currentColor"
              strokeWidth="8"
              fill="none"
              strokeLinecap="round"
              strokeDasharray={`${profile.overallScore * 2.51} 251`}
              className="text-[var(--sn-accent)] transition-all duration-700"
            />
          </svg>
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="text-3xl font-bold tracking-tight text-[var(--sn-ink)]">
              {profile.overallScore}
            </span>
          </div>
        </div>
      </div>

      {/* Score Breakdown */}
      <div className="space-y-3">
        {scores.map(({ label, score, color }) => (
          <div key={label}>
            <div className="mb-1 flex justify-between text-sm">
              <span className="sn-muted">{label}</span>
              <span className="font-medium text-[var(--sn-ink)]">{score}%</span>
            </div>
            <div className="sn-progress">
              <div
                className="h-full rounded-full transition-all duration-700"
                style={{ width: `${score}%`, background: color }}
              />
            </div>
          </div>
        ))}
      </div>

      {/* Stats */}
      <div className="mt-5 grid grid-cols-2 gap-2 border-t border-[var(--sn-border)] pt-4">
        <div className="rounded-xl bg-[var(--sn-surface-2)] p-2 text-center">
          <p className="text-2xl font-bold tracking-tight text-[var(--sn-ink)]">
            {profile.sessionsCompleted}
          </p>
          <p className="text-xs sn-faint">Sessions</p>
        </div>
        <div className="rounded-xl bg-[var(--sn-surface-2)] p-2 text-center">
          <p className="text-2xl font-bold tracking-tight text-[var(--sn-ink)]">
            {profile.totalPracticeMinutes}
          </p>
          <p className="text-xs sn-faint">Minutes</p>
        </div>
        <div className="rounded-xl bg-[var(--sn-surface-2)] p-2 text-center">
          <p className="text-2xl font-bold tracking-tight text-[var(--sn-ink)]">
            {profile.wordsLearned}
          </p>
          <p className="text-xs sn-faint">Words Learned</p>
        </div>
        <div className="rounded-xl bg-[var(--sn-surface-2)] p-2 text-center">
          <p className="text-2xl font-bold tracking-tight text-[var(--sn-ok)]">
            {profile.wordsMastered}
          </p>
          <p className="text-xs sn-faint">Mastered</p>
        </div>
      </div>

      {/* Weak Areas */}
      {profile.grammarWeaknesses.length > 0 && (
        <div className="mt-4 border-t border-[var(--sn-border)] pt-4">
          <p className="mb-2 text-sm font-medium sn-muted">
            Areas to Improve
          </p>
          <div className="flex flex-wrap gap-1.5">
            {profile.grammarWeaknesses.slice(0, 3).map((weakness) => (
              <span
                key={weakness.pattern}
                className="sn-chip sn-chip-danger"
              >
                {weakness.pattern}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Confidence Areas */}
      {profile.confidenceAreas.length > 0 && (
        <div className="mt-4 border-t border-[var(--sn-border)] pt-4">
          <p className="mb-2 text-sm font-medium sn-muted">
            Strengths
          </p>
          <div className="flex flex-wrap gap-1.5">
            {profile.confidenceAreas.slice(0, 5).map((area) => (
              <span
                key={area}
                className="sn-chip sn-chip-ok"
              >
                {area}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
