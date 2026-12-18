'use client';

import { useGamification } from '@/hooks/useGamification';
import { FlameIcon } from './icons';

export function StreakDisplay() {
  const { userProgress } = useGamification();
  
  if (!userProgress) return null;
  
  const { currentStreak, longestStreak } = userProgress;
  
  return (
    <div className="sn-card sn-card-pad flex items-center justify-between gap-4">
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--sn-warn-bg)] text-[var(--sn-warn)]"
        >
          <FlameIcon size={22} />
        </span>
        <div>
          <p className="text-xs font-medium uppercase tracking-wider sn-muted">Current Streak</p>
          <p className="text-2xl font-bold tracking-tight text-[var(--sn-ink)]">
            {currentStreak} days
          </p>
        </div>
      </div>
      
      <div className="h-10 w-px bg-[var(--sn-border)]" />
      
      <div className="text-right">
        <p className="text-xs font-medium uppercase tracking-wider sn-muted">Longest</p>
        <p className="text-lg font-semibold text-[var(--sn-ink)]">
          {longestStreak} days
        </p>
      </div>
    </div>
  );
}
