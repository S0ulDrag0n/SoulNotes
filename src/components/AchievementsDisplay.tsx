'use client';

import { useState } from 'react';
import { useGamification } from '@/hooks/useGamification';
import type { Achievement } from '@/types/gamification';
import { AchievementIcon, CheckIcon } from './icons';

interface AchievementsDisplayProps {
  /** Override the icon-grid columns when the card spans a wider row. */
  gridClassName?: string;
}

export function AchievementsDisplay({ gridClassName = 'grid-cols-5' }: AchievementsDisplayProps = {}) {
  const { achievements } = useGamification();
  const [selectedAchievement, setSelectedAchievement] = useState<Achievement | null>(null);
  
  const unlockedCount = achievements.filter(a => a.unlockedAt).length;
  
  return (
    <div className="sn-card sn-card-pad">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h3 className="sn-h2">Achievements</h3>
        <span className="sn-chip">
          {unlockedCount} / {achievements.length}
        </span>
      </div>
      
      <div className={`grid justify-items-center gap-1 sm:gap-1.5 xl:gap-2 ${gridClassName}`}>
        {achievements.map((achievement) => (
          <button
            key={achievement.id}
            type="button"
            onClick={() => setSelectedAchievement(achievement)}
            className={`relative flex h-10 w-10 items-center justify-center rounded-xl text-xl transition-all duration-200 hover:-translate-y-0.5 sm:h-11 sm:w-11 xl:h-12 xl:w-12 ${
              achievement.unlockedAt
                ? 'bg-[var(--sn-warn-bg)] shadow-[0_0_0_1px_color-mix(in_srgb,var(--sn-warn)_40%,transparent)]'
                : 'bg-[var(--sn-surface-2)] opacity-60 grayscale hover:opacity-90'
            }`}
            title={achievement.name}
          >
            {achievement.unlockedAt ? (
              <AchievementIcon type={achievement.type} size={20} className="text-[var(--sn-warn)]" />
            ) : (
              <AchievementIcon type={achievement.type} size={20} className="text-[var(--sn-faint)]" />
            )}
            {achievement.unlockedAt && (
              <span
                aria-hidden="true"
                className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--sn-ok)] text-white"
              >
                <CheckIcon size={10} strokeWidth={3} />
              </span>
            )}
          </button>
        ))}
      </div>
      
      {selectedAchievement && (
        <div className="sn-pop mt-4 rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3">
          <div className="flex items-center gap-2.5">
            <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--sn-accent-bg)] text-[var(--sn-accent)]">
              <AchievementIcon type={selectedAchievement.type} size={18} />
            </span>
            <div>
              <p className="font-semibold text-[var(--sn-ink)]">
                {selectedAchievement.name}
              </p>
              <p className="text-sm sn-muted">
                {selectedAchievement.description}
              </p>
            </div>
          </div>
          
          {!selectedAchievement.unlockedAt && (
            <div className="mt-3">
              <div className="flex justify-between text-xs sn-muted">
                <span>Progress</span>
                <span>{Math.round(selectedAchievement.progress)}%</span>
              </div>
              <div className="sn-progress mt-1.5">
                <div
                  className="sn-progress-fill"
                  style={{ width: `${selectedAchievement.progress}%` }}
                />
              </div>
            </div>
          )}
          
          {selectedAchievement.unlockedAt && (
            <p className="mt-2 text-xs text-[var(--sn-ok)]">
              Unlocked {new Date(selectedAchievement.unlockedAt).toLocaleDateString()}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
