// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  progress: null as Record<string, unknown> | null,
}));

vi.mock('@/hooks/useGamification', () => ({
  useGamification: () => ({ userProgress: h.progress }),
}));

// eslint-disable-next-line import/first
import { PronunciationCard } from '../PronunciationCard';

describe('PronunciationCard', () => {
  beforeEach(() => {
    h.progress = null;
  });

  it('shows profile score when available and practice link', () => {
    render(
      <PronunciationCard
        profile={{ pronunciationScore: 76 } as never}
      />,
    );
    expect(screen.getByText('Pronunciation')).toBeInTheDocument();
    expect(screen.getByText('76%')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Practice/i })).toHaveAttribute('href', '/pronunciation');
    expect(screen.getByText(/Practice pronunciation to earn XP/i)).toBeInTheDocument();
  });

  it('shows live attempts, mastered words, sessions and average score', () => {
    h.progress = {
      totalPronunciationAttempts: 4,
      totalPronunciationMastered: 3,
      totalPronunciationSessions: 2,
      pronunciationAverageScore: 84,
    };
    render(<PronunciationCard />);
    expect(screen.getByText('84%')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('2 pronunciation sessions completed.')).toBeInTheDocument();
  });
});
