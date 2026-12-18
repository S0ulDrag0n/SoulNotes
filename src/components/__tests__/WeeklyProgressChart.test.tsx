// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { WeeklyProgressChart } from '../WeeklyProgressChart';
import type { WeeklyProgress } from '@/types/learning-profile';

// ---------------------------------------------------------------------------
// WeeklyProgressChart (dashboard) — first suite. Input comes newest-first
// from getWeeklyProgress(); the chart reverses it for display and reads the
// newest row's `improvement` for the week-over-week block (which stayed at
// +0% until the service started computing it — 2026-12-18).
// ---------------------------------------------------------------------------

function week(over: Partial<WeeklyProgress> & { id: string; weekStart: Date }): WeeklyProgress {
  return {
    profileId: 'p1',
    weekEnd: new Date(over.weekStart.getTime() + 6 * 86400000),
    totalMinutes: 10,
    sessionsCompleted: 1,
    wordsLearned: 0,
    wordsReviewed: 0,
    averageScore: 50,
    streakDays: 0,
    improvement: { grammar: 0, vocabulary: 0, pronunciation: 0, fluency: 0 },
    ...over,
  };
}

const older = week({ id: 'w1', weekStart: new Date(2026, 5, 7), totalMinutes: 15, sessionsCompleted: 1, averageScore: 60 });
const newer = week({
  id: 'w2',
  weekStart: new Date(2026, 5, 14),
  totalMinutes: 30,
  sessionsCompleted: 2,
  averageScore: 80,
  improvement: { grammar: 5, vocabulary: -2, pronunciation: 0, fluency: 10 },
});

describe('WeeklyProgressChart', () => {
  it('renders the empty state for no data', () => {
    render(<WeeklyProgressChart data={[]} />);
    expect(screen.getByText(/No progress data available yet/)).toBeInTheDocument();
  });

  it('sums totals and averages the scores across weeks', () => {
    render(<WeeklyProgressChart data={[newer, older]} />);

    expect(screen.getByText('45')).toBeInTheDocument(); // total minutes 30+15
    expect(screen.getByText('3')).toBeInTheDocument(); // sessions 2+1
    expect(screen.getByText('70%')).toBeInTheDocument(); // avg (80+60)/2
    // Week labels are formatted from weekStart.
    expect(screen.getByText('Jun 14')).toBeInTheDocument();
    expect(screen.getByText('Jun 7')).toBeInTheDocument();
  });

  it('renders signed week-over-week improvement from the newest row, with tone classes', () => {
    render(<WeeklyProgressChart data={[newer, older]} />);

    expect(screen.getByText('Week-over-Week Improvement')).toBeInTheDocument();
    const grammar = screen.getByText('+5%');
    const vocab = screen.getByText('-2%');
    expect(grammar.className).toContain('text-green-600');
    expect(vocab.className).toContain('text-red-600');
    expect(screen.getByText('0%').className).toContain('text-[#5c4d39]'); // neutral
    expect(screen.getByText('+10%')).toBeInTheDocument();
  });

  it('hides the improvement block for a single week', () => {
    render(<WeeklyProgressChart data={[newer]} />);
    expect(screen.queryByText('Week-over-Week Improvement')).not.toBeInTheDocument();
  });

  it('never divides by zero for an all-zero week (bars stay finite)', () => {
    const zeroWeek = week({ id: 'w0', weekStart: new Date(2026, 5, 21), totalMinutes: 0, sessionsCompleted: 0 });
    render(<WeeklyProgressChart data={[zeroWeek]} />);
    const bars = Array.from(document.querySelectorAll('div')).filter(
      (d) => (d as HTMLElement).style?.height && (d as HTMLElement).style.height.includes('%')
    );
    for (const bar of bars) {
      expect((bar as HTMLElement).style.height).not.toContain('NaN');
    }
  });
});
