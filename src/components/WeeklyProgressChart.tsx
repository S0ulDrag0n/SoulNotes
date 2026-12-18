'use client';

import type { WeeklyProgress } from '@/types/learning-profile';

interface WeeklyProgressChartProps {
  data: WeeklyProgress[];
}

export function WeeklyProgressChart({ data }: WeeklyProgressChartProps) {
  if (!data || data.length === 0) {
    return (
      <div className="sn-card sn-card-pad">
        <h3 className="sn-h2 mb-4">
          Weekly Progress
        </h3>
        <p className="text-sm sn-muted">
          No progress data available yet. Start practicing to see your progress!
        </p>
      </div>
    );
  }

  // Calculate max values for scaling
  const maxMinutes = Math.max(...data.map(d => d.totalMinutes), 1);
  const maxSessions = Math.max(...data.map(d => d.sessionsCompleted), 1);
  const totalMinutes = data.reduce((sum, d) => sum + d.totalMinutes, 0);
  const totalSessions = data.reduce((sum, d) => sum + d.sessionsCompleted, 0);
  const avgScore = data.length > 0 
    ? Math.round(data.reduce((sum, d) => sum + d.averageScore, 0) / data.length)
    : 0;

  // Format week label
  const formatWeekLabel = (weekStart: Date): string => {
    const date = new Date(weekStart);
    const month = date.toLocaleDateString('en-US', { month: 'short' });
    const day = date.getDate();
    return `${month} ${day}`;
  };

  return (
    <div className="sn-card sn-card-pad">
      <h3 className="sn-h2 mb-4">
        Weekly Progress
      </h3>

      {/* Summary Stats */}
      <div className="mb-5 grid grid-cols-3 gap-3">
        <div className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3 text-center">
          <p className="text-2xl font-bold tracking-tight text-[var(--sn-ink)]">
            {totalMinutes}
          </p>
          <p className="mt-0.5 text-xs sn-muted">Total Minutes</p>
        </div>
        <div className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3 text-center">
          <p className="text-2xl font-bold tracking-tight text-[var(--sn-ink)]">
            {totalSessions}
          </p>
          <p className="mt-0.5 text-xs sn-muted">Sessions</p>
        </div>
        <div className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3 text-center">
          <p className="text-2xl font-bold tracking-tight sn-gradient-text">
            {avgScore}%
          </p>
          <p className="mt-0.5 text-xs sn-muted">Avg Score</p>
        </div>
      </div>

      {/* Bar Chart - Practice Minutes */}
      <div className="mb-5">
        <p className="mb-2 text-xs font-medium sn-muted">
          Practice Minutes
        </p>
        <div className="flex h-28 items-end gap-2">
          {data.slice().reverse().map((week) => {
            const height = (week.totalMinutes / maxMinutes) * 100;
            return (
              <div key={week.id} className="flex h-full flex-1 flex-col items-center justify-end">
                <div
                  className="w-full rounded-t-lg sn-bg-grad transition-all duration-500"
                  style={{ height: `${height}%` }}
                />
                <span className="mt-1 text-xs sn-faint">
                  {formatWeekLabel(week.weekStart)}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Sessions Chart */}
      <div>
        <p className="mb-2 text-xs font-medium sn-muted">
          Sessions Completed
        </p>
        <div className="flex h-20 items-end gap-2">
          {data.slice().reverse().map((week) => {
            const height = (week.sessionsCompleted / maxSessions) * 100;
            return (
              <div key={week.id} className="flex h-full flex-1 flex-col items-center justify-end">
                <div
                  className="w-full rounded-t-lg bg-[var(--sn-accent-2)] opacity-80 transition-all duration-500"
                  style={{ height: `${height}%` }}
                />
                <span className="mt-1 text-xs sn-faint">
                  {week.sessionsCompleted}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Improvement Indicators */}
      {data.length >= 2 && (
        <div className="mt-5 border-t border-[var(--sn-border)] pt-4">
          <p className="mb-2 text-xs font-medium sn-muted">
            Week-over-Week Improvement
          </p>
          <div className="grid grid-cols-4 gap-2">
            <ImprovementIndicator label="Grammar" value={data[0].improvement.grammar} />
            <ImprovementIndicator label="Vocab" value={data[0].improvement.vocabulary} />
            <ImprovementIndicator label="Pronunciation" value={data[0].improvement.pronunciation} />
            <ImprovementIndicator label="Fluency" value={data[0].improvement.fluency} />
          </div>
        </div>
      )}
    </div>
  );
}

function ImprovementIndicator({ label, value }: { label: string; value: number }) {
  const isPositive = value > 0;
  const isNeutral = value === 0;
  const tone = isPositive ? 'sn-imp-pos' : isNeutral ? 'sn-imp-neutral' : 'sn-imp-neg';
  
  return (
    <div className="rounded-xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-2 text-center">
      <p className="text-[11px] sn-faint">{label}</p>
      <p className={`text-sm font-semibold ${tone}`}>
        {isPositive ? '+' : ''}{value}%
      </p>
    </div>
  );
}
