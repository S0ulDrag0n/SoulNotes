// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { AchievementsDisplay } from '../AchievementsDisplay';
import type { Achievement } from '@/types/gamification';

// ---------------------------------------------------------------------------
// AchievementsDisplay (dashboard + flashcards pages) — first suite.
// Grid of achievement icons with the unlocked count; clicking one opens its
// detail card (description + progress bar while locked, unlock date when
// unlocked). Untested until 2026-12-18.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  achievements: [] as Achievement[],
}));

vi.mock('@/hooks/useGamification', () => ({
  useGamification: () => ({ achievements: h.achievements }),
}));

function achievement(over: Partial<Achievement> & { id: string; name: string }): Achievement {
  return {
    type: 'streak_7',
    description: 'desc',
    icon: '🏆',
    unlockedAt: null,
    progress: 0,
    requirement: 7,
    ...over,
  };
}

beforeEach(() => {
  h.achievements = [
    achievement({ id: 'a1', name: 'Week Warrior', unlockedAt: new Date('2026-01-02T12:00:00Z'), progress: 100 }),
    achievement({ id: 'a2', name: 'Monthly Master', description: '30 day streak', progress: 40, requirement: 30 }),
  ];
});

describe('AchievementsDisplay', () => {
  it('shows the unlocked / total count', () => {
    render(<AchievementsDisplay />);
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
  });

  it('clicking a locked achievement shows its description and progress bar', () => {
    render(<AchievementsDisplay />);

    fireEvent.click(screen.getByTitle('Monthly Master'));

    expect(screen.getByText('30 day streak')).toBeInTheDocument();
    expect(screen.getByText('Progress')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
    // The progress bar width follows the achievement's progress value.
    const progBar = Array.from(document.querySelectorAll('div')).find(
      (d) => (d as HTMLElement).style?.width === '40%'
    ) as HTMLElement | undefined;
    expect(progBar).toBeTruthy();
  });

  it('clicking an unlocked achievement shows the unlock date instead of a progress bar', () => {
    render(<AchievementsDisplay />);

    fireEvent.click(screen.getByTitle('Week Warrior'));

    expect(screen.getByText(/Unlocked /)).toBeInTheDocument();
    expect(screen.queryByText('Progress')).not.toBeInTheDocument();
  });
});
