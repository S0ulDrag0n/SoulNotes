'use client';

import { useGamification } from '@/hooks/useGamification';
import { ZapIcon } from './icons';

export function XPDisplay() {
  const { userProgress, getLevelName, getXPProgress } = useGamification();
  
  if (!userProgress) return null;
  
  const { current, needed, percentage, isMaxLevel } = getXPProgress();
  const levelName = getLevelName(userProgress.currentLevel);
  
  return (
    <div className="sn-card sn-card-pad flex flex-col">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--sn-accent-bg)] text-[var(--sn-accent)]"
          >
            <ZapIcon size={22} />
          </span>
          <div>
            <p className="text-xs font-medium uppercase tracking-wider sn-muted">
              Level {userProgress.currentLevel}
            </p>
            <p className="text-lg font-semibold tracking-tight text-[var(--sn-ink)]">
              {levelName}
            </p>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-sm font-medium sn-muted">
            {userProgress.totalXP.toLocaleString()} XP
          </p>
        </div>
      </div>
      
      <div className="mt-auto pt-4">
        <div className="flex justify-between text-xs sn-muted">
          <span>{current} XP</span>
          <span>{isMaxLevel ? 'Max level reached' : `${needed} XP to next level`}</span>
        </div>
        <div className="sn-progress mt-2">
          <div
            className="sn-progress-fill"
            style={{ width: `${percentage}%` }}
          />
        </div>
      </div>
    </div>
  );
}
