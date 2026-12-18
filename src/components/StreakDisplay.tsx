'use client';

import { useGamification } from '@/hooks/useGamification';
import { FlameIcon } from './icons';

export function StreakDisplay() {
  const { userProgress } = useGamification();

  if (!userProgress) return null;

  const { currentStreak, longestStreak } = userProgress;

  return (
    <div className="sn-card sn-card-pad flex flex-col justify-between gap-4">
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--sn-warn-bg)] text-[var(--sn-warn)]"
        >
          <FlameIcon size={22} />
        </span>
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wider sn-muted">
            Current Streak
          </p>
          <p className="text-2xl font-bold tracking-tight text-[var(--sn-ink)]">
            {currentStreak} days
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-[var(--sn-border)] pt-3">
        <span className="text-xs font-medium uppercase tracking-wider sn-muted">
          Longest
        </span>
        <span className="text-sm font-semibold text-[var(--sn-ink)]">
          {longestStreak} days
        </span>
      </div>
    </div>
  );
}
