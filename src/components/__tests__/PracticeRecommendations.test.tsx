// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { PracticeRecommendations } from '../PracticeRecommendations';
import type { GrammarWeakness, VocabularyGap, PronunciationIssue } from '@/types/learning-profile';

// ---------------------------------------------------------------------------
// PracticeRecommendations (dashboard) — first suite. The hook is the seam;
// pins: fetch on mount / language change, error + retry, all-empty state,
// tabbed lists with counts, item rendering, and the 2026-12-18 removal of
// the dead "Start Focused Practice" button (it had no onClick).
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  recommendations: null as null | {
    grammar: GrammarWeakness[];
    vocabulary: VocabularyGap[];
    pronunciation: PronunciationIssue[];
  },
  isLoading: false,
  error: null as string | null,
  getRecommendations: vi.fn(),
  clearError: vi.fn(),
}));

vi.mock('@/hooks/useAdaptivePractice', () => ({
  useAdaptivePractice: () => ({
    recommendations: h.recommendations,
    getRecommendations: h.getRecommendations,
    isLoading: h.isLoading,
    error: h.error,
    clearError: h.clearError,
  }),
}));

const grammarItem: GrammarWeakness = {
  pattern: 'verb_conjugation',
  category: 'verb_conjugation',
  errorCount: 4,
  correctCount: 1,
  lastOccurred: new Date(),
  examples: ['yo quiero'],
  improvement: -30,
};
const vocabItem: VocabularyGap = {
  word: 'casa',
  translation: 'house',
  context: '',
  encounterCount: 3,
  lastEncountered: new Date(),
  priority: 'high',
  relatedWords: [],
};
const pronunciationItem: PronunciationIssue = {
  sound: 'rr',
  wordExamples: ['perro', 'carro', 'burro', 'extra'],
  issueCount: 2,
  lastOccurred: new Date(),
  improvement: -10,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.recommendations = null;
  h.isLoading = false;
  h.error = null;
});

describe('PracticeRecommendations', () => {
  it('fetches recommendations for the given language on mount and on language change', () => {
    const { rerender } = render(<PracticeRecommendations language="es" />);
    expect(h.getRecommendations).toHaveBeenCalledWith('es');

    rerender(<PracticeRecommendations language="ja" />);
    expect(h.getRecommendations).toHaveBeenLastCalledWith('ja');
    expect(h.getRecommendations).toHaveBeenCalledTimes(2);
  });

  it('error state: shows the message and Try Again retries after clearing', () => {
    h.error = 'Failed to load practice recommendations. Please try again.';
    render(<PracticeRecommendations language="es" />);

    expect(screen.getByText('Failed to load practice recommendations. Please try again.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));

    expect(h.clearError).toHaveBeenCalledTimes(1);
    expect(h.getRecommendations).toHaveBeenCalledWith('es');
  });

  it('empty state when there are no gaps of any kind', () => {
    h.recommendations = { grammar: [], vocabulary: [], pronunciation: [] };
    render(<PracticeRecommendations language="es" />);

    expect(
      screen.getByText('Complete more practice sessions to get personalized recommendations.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Grammar/ })).not.toBeInTheDocument();
  });

  it('renders tabs with counts and switches between grammar, vocabulary and pronunciation', () => {
    h.recommendations = {
      grammar: [grammarItem],
      vocabulary: [vocabItem],
      pronunciation: [pronunciationItem],
    };
    render(<PracticeRecommendations language="es" />);

    // Default tab: grammar
    expect(screen.getByRole('button', { name: 'Grammar (1)' })).toBeInTheDocument();
    expect(screen.getByText('verb_conjugation')).toBeInTheDocument();
    expect(screen.getByText('verb conjugation')).toBeInTheDocument(); // underscores humanized
    expect(screen.getByText('4 errors')).toBeInTheDocument();
    expect(screen.getByText(/Example: /)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Vocabulary (1)' }));
    expect(screen.getByText('casa')).toBeInTheDocument();
    expect(screen.getByText('house')).toBeInTheDocument();
    expect(screen.getByText('high')).toBeInTheDocument();
    expect(screen.getByText('Seen 3 times')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Pronunciation (1)' }));
    expect(screen.getByText('Sound: rr')).toBeInTheDocument();
    expect(screen.getByText('Words: perro, carro, burro')).toBeInTheDocument(); // first 3 only
    expect(screen.getByText('2 issues')).toBeInTheDocument();
  });

  it('does not render the removed dead "Start Focused Practice" button', () => {
    h.recommendations = {
      grammar: [grammarItem],
      vocabulary: [vocabItem],
      pronunciation: [pronunciationItem],
    };
    render(<PracticeRecommendations language="es" />);
    expect(screen.queryByRole('button', { name: /Start Focused Practice/ })).not.toBeInTheDocument();
  });
});
