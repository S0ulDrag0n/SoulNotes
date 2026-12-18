// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { ReviewSummary } from '../ReviewSummary';
import type { ReviewSession } from '@/types/gamification';

// ---------------------------------------------------------------------------
// ReviewSummary (flashcards session-end modal) — first suite. Pins the four
// tiles (count, accuracy, XP, minutes), the perfect-streak banner threshold,
// and safe handling of a missing endedAt / zero cards.
// ---------------------------------------------------------------------------

function session(over: Partial<ReviewSession> = {}): ReviewSession {
  return {
    id: 's1',
    deckId: 'd1',
    startedAt: new Date('2026-01-01T10:00:00Z'),
    endedAt: new Date('2026-01-01T10:05:00Z'),
    cardsReviewed: 8,
    correctAnswers: 6,
    xpEarned: 120,
    perfectStreak: 3,
    ...over,
  };
}

describe('ReviewSummary', () => {
  it('shows cards reviewed, accuracy, XP earned and minutes', () => {
    render(<ReviewSummary session={session()} onClose={vi.fn()} />);

    expect(screen.getByText('Cards Reviewed')).toBeInTheDocument();
    expect(screen.getByText('8')).toBeInTheDocument();
    expect(screen.getByText('Accuracy')).toBeInTheDocument();
    expect(screen.getByText('75%')).toBeInTheDocument(); // 6 / 8
    expect(screen.getByText('XP Earned')).toBeInTheDocument();
    expect(screen.getByText('120')).toBeInTheDocument();
    expect(screen.getByText('Minutes')).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument(); // 10:00 -> 10:05
  });

  it('zero cards + missing endedAt render cleanly (no NaN)', () => {
    render(
      <ReviewSummary
        session={session({ endedAt: null, cardsReviewed: 0, correctAnswers: 0, xpEarned: 0 })}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('0%')).toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
  });

  it('the perfect-streak banner appears only from 10 in a row', () => {
    const { rerender } = render(
      <ReviewSummary session={session({ perfectStreak: 9 })} onClose={vi.fn()} />
    );
    expect(screen.queryByText(/Perfect Streak/)).not.toBeInTheDocument();

    rerender(<ReviewSummary session={session({ perfectStreak: 10 })} onClose={vi.fn()} />);
    expect(screen.getByText(/Perfect Streak: 10 correct in a row!/)).toBeInTheDocument();
  });

  it('Continue calls onClose', () => {
    const onClose = vi.fn();
    render(<ReviewSummary session={session()} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
