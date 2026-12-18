// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { XPDisplay } from '../XPDisplay';

// ---------------------------------------------------------------------------
// XPDisplay (dashboard + flashcards pages) — first suite. Pins the level
// card, the XP bar width and the 2026-12-18 max-level fix: the hook's old
// math produced NaN and rendered "0 XP to next level" at level 20.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  userProgress: null as null | { currentLevel: number; totalXP: number },
  xp: { current: 0, needed: 100, percentage: 0, isMaxLevel: false },
}));

vi.mock('@/hooks/useGamification', () => ({
  useGamification: () => ({
    userProgress: h.userProgress,
    getLevelName: () => 'Learner',
    getXPProgress: () => h.xp,
  }),
}));

beforeEach(() => {
  h.userProgress = null;
  h.xp = { current: 0, needed: 100, percentage: 0, isMaxLevel: false };
});

describe('XPDisplay', () => {
  it('renders nothing while progress is loading', () => {
    const { container } = render(<XPDisplay />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows level, level name, total XP and the remaining-XP label', () => {
    h.userProgress = { currentLevel: 3, totalXP: 12345 };
    h.xp = { current: 50, needed: 200, percentage: 20, isMaxLevel: false };
    render(<XPDisplay />);

    expect(screen.getByText('Level 3')).toBeInTheDocument();
    expect(screen.getByText('Learner')).toBeInTheDocument();
    expect(screen.getByText(/12.?345 XP/)).toBeInTheDocument();
    expect(screen.getByText('50 XP')).toBeInTheDocument();
    expect(screen.getByText('200 XP to next level')).toBeInTheDocument();

    // Bar width tracks the percentage from the hook.
    const bar = document.querySelector('.bg-gradient-to-r') as HTMLElement;
    expect(bar.style.width).toBe('20%');
  });

  it('max level: says "Max level reached" instead of "0 XP to next level"', () => {
    h.userProgress = { currentLevel: 20, totalXP: 170000 };
    h.xp = { current: 0, needed: 0, percentage: 100, isMaxLevel: true };
    render(<XPDisplay />);

    expect(screen.getByText('Max level reached')).toBeInTheDocument();
    expect(screen.queryByText(/to next level/)).not.toBeInTheDocument();
    const bar = document.querySelector('.bg-gradient-to-r') as HTMLElement;
    expect(bar.style.width).toBe('100%');
  });
});
