// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { StreakDisplay } from '../StreakDisplay';

// ---------------------------------------------------------------------------
// StreakDisplay (dashboard + flashcards pages) — first suite.
// Renders nothing until the gamification hook has progress, then both streak
// numbers. Untested until 2026-12-18.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  userProgress: null as null | { currentStreak: number; longestStreak: number },
}));

vi.mock('@/hooks/useGamification', () => ({
  useGamification: () => ({ userProgress: h.userProgress }),
}));

beforeEach(() => {
  h.userProgress = null;
});

describe('StreakDisplay', () => {
  it('renders nothing while progress is loading', () => {
    const { container } = render(<StreakDisplay />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the current and longest streak', () => {
    h.userProgress = { currentStreak: 3, longestStreak: 12 };
    render(<StreakDisplay />);

    expect(screen.getByText('Current Streak')).toBeInTheDocument();
    expect(screen.getByText('3 days')).toBeInTheDocument();
    expect(screen.getByText('Longest')).toBeInTheDocument();
    expect(screen.getByText('12 days')).toBeInTheDocument();
  });

  it('handles a zero streak', () => {
    h.userProgress = { currentStreak: 0, longestStreak: 0 };
    render(<StreakDisplay />);
    expect(screen.getAllByText('0 days')).toHaveLength(2);
  });
});
