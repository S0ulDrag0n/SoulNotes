// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';

// ---------------------------------------------------------------------------
// flashcards/page.tsx — first unit coverage. The vocabulary hook + heavy
// children are stubbed; pins view toggling (Review/Manage + aria-pressed),
// the loading status, the error banner, and prop wiring.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  vocab: {
    decks: [] as unknown[],
    currentDeck: null as unknown,
    items: [] as unknown[],
    isLoading: false,
    error: null as string | null,
    setCurrentDeck: vi.fn(),
    createDeck: vi.fn(),
    addItem: vi.fn(),
    deleteItem: vi.fn(),
  },
}));

vi.mock('@/hooks/useVocabulary', () => ({ useVocabulary: () => h.vocab }));
vi.mock('@/components/LanguageDeckSelector', () => ({
  LanguageDeckSelector: (props: { decks: unknown[] }) => (
    <div data-testid="deck-selector">{props.decks.length}</div>
  ),
}));
vi.mock('@/components/FlashcardReview', () => ({
  FlashcardReview: ({ deck, items }: { deck: { name: string } | null; items: unknown[] }) => (
    <div data-testid="review">
      {deck?.name ?? 'none'}:{items.length}
    </div>
  ),
}));
vi.mock('@/components/VocabularyPanel', () => ({
  VocabularyPanel: ({ deck, items }: { deck: { name: string } | null; items: unknown[] }) => (
    <div data-testid="manage">
      {deck?.name ?? 'none'}:{items.length}
    </div>
  ),
}));
vi.mock('@/components/StreakDisplay', () => ({ StreakDisplay: () => null }));
vi.mock('@/components/XPDisplay', () => ({ XPDisplay: () => null }));
vi.mock('@/components/AchievementsDisplay', () => ({ AchievementsDisplay: () => null }));

// eslint-disable-next-line import/first
import FlashcardsPage from '../page';

beforeEach(() => {
  vi.clearAllMocks();
  h.vocab = {
    decks: [{ id: 'd1', name: 'Japanese' }],
    currentDeck: { id: 'd1', name: 'Japanese', language: 'ja' },
    items: [{ id: 'i1' }, { id: 'i2' }],
    isLoading: false,
    error: null,
    setCurrentDeck: vi.fn(),
    createDeck: vi.fn(),
    addItem: vi.fn(),
    deleteItem: vi.fn(),
  };
});

describe('FlashcardsPage', () => {
  it('review view by default with the current deck + items; aria-pressed tracks the toggle', () => {
    render(<FlashcardsPage />);

    expect(screen.getByTestId('review')).toHaveTextContent('Japanese:2');
    expect(screen.queryByTestId('manage')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Manage' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('deck-selector')).toHaveTextContent('1');
  });

  it('switches to the manage view and back', () => {
    render(<FlashcardsPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    expect(screen.getByTestId('manage')).toHaveTextContent('Japanese:2');
    expect(screen.queryByTestId('review')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Manage' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(screen.getByTestId('review')).toBeInTheDocument();
  });

  it('announces loading with a status role and hides the views', () => {
    h.vocab.isLoading = true;
    render(<FlashcardsPage />);

    expect(screen.getByRole('status', { name: 'Loading flashcards' })).toBeInTheDocument();
    expect(screen.queryByTestId('review')).not.toBeInTheDocument();
  });

  it('shows the error banner from the vocabulary hook', () => {
    h.vocab.error = 'Failed to load vocabulary';
    render(<FlashcardsPage />);
    expect(screen.getByText('Failed to load vocabulary')).toBeInTheDocument();
  });
});
