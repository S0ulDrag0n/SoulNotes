'use client';

import type { ReviewSession } from '@/types/gamification';

interface ReviewSummaryProps {
  session: ReviewSession;
  onClose: () => void;
}

export function ReviewSummary({ session, onClose }: ReviewSummaryProps) {
  const accuracy = session.cardsReviewed > 0
    ? Math.round((session.correctAnswers / session.cardsReviewed) * 100)
    : 0;
  
  const duration = session.endedAt
    ? Math.round((new Date(session.endedAt).getTime() - new Date(session.startedAt).getTime()) / 60000)
    : 0;

  const stats = [
    { label: 'Cards Reviewed', value: session.cardsReviewed, icon: '🃏', tone: 'text-[var(--sn-warn)]' },
    { label: 'Accuracy', value: `${accuracy}%`, icon: '🎯', tone: 'text-[var(--sn-ok)]' },
    { label: 'XP Earned', value: session.xpEarned, icon: '⚡', tone: 'text-[var(--sn-accent-2)]' },
    { label: 'Minutes', value: duration, icon: '⏱️', tone: 'text-[var(--sn-accent)]' },
  ];

  return (
    <div className="sn-backdrop">
      <div className="sn-modal max-w-md p-6">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="text-3xl">🎉</span>
          <h2 className="text-xl font-semibold tracking-tight text-[var(--sn-ink)]">
            Session Complete! 🎉
          </h2>
        </div>
        
        <div className="mt-6 grid grid-cols-2 gap-3">
          {stats.map((stat) => (
            <div
              key={stat.label}
              className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-4 text-center"
            >
              <div className="mb-1 text-lg" aria-hidden="true">{stat.icon}</div>
              <p className={`text-3xl font-bold tracking-tight ${stat.tone}`}>
                {stat.value}
              </p>
              <p className="mt-0.5 text-sm sn-muted">{stat.label}</p>
            </div>
          ))}
        </div>
        
        {session.perfectStreak >= 10 && (
          <div className="mt-4 rounded-2xl border border-[color-mix(in_srgb,var(--sn-warn)_35%,transparent)] bg-[var(--sn-warn-bg)] p-3 text-center">
            <p className="text-sm font-medium text-[var(--sn-warn)]">
              🔥 Perfect Streak: {session.perfectStreak} correct in a row!
            </p>
          </div>
        )}
        
        <button
          type="button"
          onClick={onClose}
          className="sn-btn sn-btn-primary mt-6 w-full"
        >
          Continue
        </button>
      </div>
    </div>
  );
}
