// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { LearningProfileCard } from '../LearningProfileCard';
import type { LearningProfile } from '@/types/learning-profile';

// ---------------------------------------------------------------------------
// LearningProfileCard (dashboard) — first suite: score ring, per-dimension
// bars, stat tiles, and the conditional weak-areas / strengths sections.
// ---------------------------------------------------------------------------

function profileFixture(over: Partial<LearningProfile> = {}): LearningProfile {
  return {
    id: 'p1',
    language: 'es',
    grammarWeaknesses: [],
    vocabularyGaps: [],
    pronunciationIssues: [],
    confidenceAreas: [],
    overallScore: 72,
    grammarScore: 60,
    vocabularyScore: 80,
    pronunciationScore: 70,
    fluencyScore: 78,
    sessionsCompleted: 4,
    totalPracticeMinutes: 35,
    wordsLearned: 12,
    wordsMastered: 3,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    lastPracticeAt: null,
    ...over,
  };
}

describe('LearningProfileCard', () => {
  it('shows the overall score, the four dimension scores and the stat tiles', () => {
    render(<LearningProfileCard profile={profileFixture()} />);

    expect(screen.getByText('72')).toBeInTheDocument();
    expect(screen.getByText('Grammar')).toBeInTheDocument();
    expect(screen.getByText('60%')).toBeInTheDocument();
    expect(screen.getByText('80%')).toBeInTheDocument();
    expect(screen.getByText('70%')).toBeInTheDocument();
    expect(screen.getByText('78%')).toBeInTheDocument();

    expect(screen.getByText('Sessions')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText('35')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('the ring arc is proportional to the overall score (2π·40 ≈ 251)', () => {
    const { container } = render(<LearningProfileCard profile={profileFixture({ overallScore: 50 })} />);
    const arc = container.querySelector('circle[stroke-dasharray]') as SVGCircleElement;
    expect(arc.getAttribute('stroke-dasharray')).toBe(`${50 * 2.51} 251`);
  });

  it('hides the weak-areas and strengths sections when there is nothing to show', () => {
    render(<LearningProfileCard profile={profileFixture()} />);
    expect(screen.queryByText('Areas to Improve')).not.toBeInTheDocument();
    expect(screen.queryByText('Strengths')).not.toBeInTheDocument();
  });

  it('lists up to 3 grammar weaknesses and up to 5 confidence areas', () => {
    const weakness = (pattern: string) => ({
      pattern,
      category: 'other' as const,
      errorCount: 1,
      correctCount: 0,
      lastOccurred: new Date(),
      examples: [],
      improvement: -50,
    });
    render(
      <LearningProfileCard
        profile={profileFixture({
          grammarWeaknesses: [weakness('w1'), weakness('w2'), weakness('w3'), weakness('w4')],
          confidenceAreas: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'],
        })}
      />
    );

    expect(screen.getByText('Areas to Improve')).toBeInTheDocument();
    expect(screen.getByText('w3')).toBeInTheDocument();
    expect(screen.queryByText('w4')).not.toBeInTheDocument(); // capped at 3
    expect(screen.getByText('Strengths')).toBeInTheDocument();
    expect(screen.getByText('a5')).toBeInTheDocument();
    expect(screen.queryByText('a6')).not.toBeInTheDocument(); // capped at 5
  });
});
