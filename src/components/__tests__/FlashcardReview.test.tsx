// Vitest globals are available - no explicit imports needed
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { FlashcardReview } from '../FlashcardReview';
import type { VocabularyItem, Flashcard } from '@/types/vocabulary';

// Mock the vocabulary-db module
const mockDB = {
  getDueCardsForDeck: vi.fn(),
  updateFlashcard: vi.fn(),
};

vi.mock('@/lib/vocabulary-db', () => ({
  getVocabularyDB: () => Promise.resolve(mockDB),
}));

// Mock the gamification-db module
const mockGamificationDB = {
  getUserProgress: vi.fn(),
  saveUserProgress: vi.fn(),
  getAllLanguageProgress: vi.fn(),
  getLanguageProgress: vi.fn(),
  saveLanguageProgress: vi.fn(),
  getAchievements: vi.fn(),
  saveAchievement: vi.fn(),
  saveAchievements: vi.fn(),
  createSession: vi.fn(),
  updateSession: vi.fn(),
  getSession: vi.fn(),
};

vi.mock('@/lib/gamification-db', () => ({
  getGamificationDB: () => Promise.resolve(mockGamificationDB),
}));

// Mock the NotificationContext
vi.mock('@/contexts/NotificationContext', () => ({
  useNotifications: () => ({
    notifyXP: vi.fn(),
    notifyAchievement: vi.fn(),
    notifyLevelUp: vi.fn(),
    notifyStreak: vi.fn(),
  }),
}));

// Mock the GamificationProvider
vi.mock('@/providers/GamificationProvider', () => ({
  useGamificationInit: () => ({
    isInitialized: true,
    error: null,
  }),
}));

// Mock the SRS module
vi.mock('@/lib/srs', () => ({
  calculateNextReview: vi.fn((card, rating) => ({
    ...card,
    ease: rating === 'again' ? card.ease - 0.2 : rating === 'easy' ? card.ease + 0.15 : card.ease,
    interval: rating === 'again' ? 1 : rating === 'easy' ? 4 : 2,
    dueDate: new Date(),
    reviewCount: card.reviewCount + 1,
    lapseCount: rating === 'again' ? card.lapseCount + 1 : card.lapseCount,
  })),
}));

// The component calls the learning-profile service after every rating; in
// jsdom there is no indexedDB, so the real service rejected on every click
// (caught + console.error) and added nondeterministic async work to the
// heavy session-summary chains (2026-12-18).
vi.mock('@/lib/learning-profile-service', () => ({
  getLearningProfileService: async () => ({
    markVocabularyLearned: vi.fn(async () => {}),
    markVocabularyMastered: vi.fn(async () => {}),
    recordVocabularyGap: vi.fn(async () => {}),
    createPracticeSession: vi.fn(async () => ({ id: 'practice-1' })),
    endPracticeSession: vi.fn(async () => ({ id: 'practice-1' })),
  }),
}));

describe('FlashcardReview', () => {
  const mockDeck = {
    id: 'deck-1',
    name: 'Japanese Vocabulary',
  };

  const mockItems: VocabularyItem[] = [
    {
      id: 'item-1',
      deckId: 'deck-1',
      word: 'こんにちは',
      language: 'ja',
      translation: 'Hello',
      context: 'A greeting',
      source: 'manual',
      createdAt: new Date(),
      tags: [],
    },
    {
      id: 'item-2',
      deckId: 'deck-1',
      word: 'さようなら',
      language: 'ja',
      translation: 'Goodbye',
      context: '',
      source: 'manual',
      createdAt: new Date(),
      tags: [],
    },
  ];

  const mockDueCards: Flashcard[] = [
    {
      id: 'card-1',
      vocabularyId: 'item-1',
      type: 'basic',
      front: 'こんにちは',
      back: 'Hello',
      ease: 2.5,
      interval: 1,
      dueDate: new Date(),
      reviewCount: 0,
      lapseCount: 0,
    },
    {
      id: 'card-2',
      vocabularyId: 'item-1',
      type: 'reverse',
      front: 'Hello',
      back: 'こんにちは',
      ease: 2.5,
      interval: 1,
      dueDate: new Date(),
      reviewCount: 0,
      lapseCount: 0,
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockDB.getDueCardsForDeck.mockResolvedValue(mockDueCards);
    mockDB.updateFlashcard.mockResolvedValue(undefined);
    
    // Mock gamification database defaults
    mockGamificationDB.getUserProgress.mockResolvedValue(null);
    mockGamificationDB.getAllLanguageProgress.mockResolvedValue([]);
    mockGamificationDB.getAchievements.mockResolvedValue([]);
    mockGamificationDB.saveUserProgress.mockResolvedValue(undefined);
    mockGamificationDB.saveAchievement.mockResolvedValue(undefined);
    mockGamificationDB.saveAchievements.mockResolvedValue(undefined);
    mockGamificationDB.createSession.mockResolvedValue(undefined);
    mockGamificationDB.updateSession.mockResolvedValue(undefined);
    mockGamificationDB.getLanguageProgress.mockResolvedValue(null);
    mockGamificationDB.saveLanguageProgress.mockResolvedValue(undefined);
  });

  describe('when no deck is selected', () => {
    it('should show "No Deck Selected" message', () => {
      render(
        <FlashcardReview
          deck={null}
          items={mockItems}
        />
      );

      expect(screen.getByText('No Deck Selected')).toBeDefined();
      expect(screen.getByText(/Select a vocabulary deck/)).toBeDefined();
    });

    it('should show themed book icon', () => {
      const { container } = render(
        <FlashcardReview
          deck={null}
          items={mockItems}
        />
      );

      expect(container.querySelector('svg')).toBeTruthy();
      expect(container.textContent).not.toContain('📚');
    });
  });

  describe('when no cards are due', () => {
    it('should show "All Caught Up" message', async () => {
      mockDB.getDueCardsForDeck.mockResolvedValue([]);

      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('All Caught Up!')).toBeDefined();
      });

      expect(screen.getByText(/No cards due for review/)).toBeDefined();
    });

    it('should show themed celebration icon', async () => {
      mockDB.getDueCardsForDeck.mockResolvedValue([]);

      const { container } = render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('All Caught Up!')).toBeDefined();
      });
      expect(container.querySelector('svg')).toBeTruthy();
      expect(container.textContent).not.toContain('🎉');
    });
  });

  describe('when cards are due', () => {
    it('should show the first card', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('こんにちは')).toBeDefined();
      });
    });

    it('should show card type label', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Word')).toBeDefined();
      });
    });

    it('should show progress indicator', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('1 / 2')).toBeDefined();
      });
    });

    it('should show context when available', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('A greeting')).toBeDefined();
      });
    });

    it('should show "Click to reveal answer" hint', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Click to reveal answer')).toBeDefined();
      });
    });
  });

  describe('flipping cards', () => {
    it('should show answer when card is clicked', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('こんにちは')).toBeDefined();
      });

      // Click to flip
      fireEvent.click(screen.getByText('こんにちは'));

      await waitFor(() => {
        expect(screen.getByText('Hello')).toBeDefined();
      });
    });

    it('should show rating buttons after flip', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('こんにちは')).toBeDefined();
      });

      // Click to flip
      fireEvent.click(screen.getByText('こんにちは'));

      await waitFor(() => {
        expect(screen.getByText('Again')).toBeDefined();
        expect(screen.getByText('Hard')).toBeDefined();
        expect(screen.getByText('Good')).toBeDefined();
        expect(screen.getByText('Easy')).toBeDefined();
      });
    });
  });

  describe('rating cards', () => {
    it('should move to next card after rating', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('こんにちは')).toBeDefined();
      });

      // Flip card
      fireEvent.click(screen.getByText('こんにちは'));

      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });

      // Rate as Good
      fireEvent.click(screen.getByText('Good'));

      // Should show next card
      await waitFor(() => {
        expect(screen.getByText('Hello')).toBeDefined(); // Second card front
      });
    });

    it('should update progress indicator', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('1 / 2')).toBeDefined();
      });

      // Flip and rate first card
      fireEvent.click(screen.getByText('こんにちは'));
      
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });

      fireEvent.click(screen.getByText('Good'));

      await waitFor(() => {
        expect(screen.getByText('2 / 2')).toBeDefined();
      });
    });

    it('should call updateFlashcard with correct data', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('こんにちは')).toBeDefined();
      });

      // Flip and rate
      fireEvent.click(screen.getByText('こんにちは'));
      
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });

      fireEvent.click(screen.getByText('Good'));

      await waitFor(() => {
        expect(mockDB.updateFlashcard).toHaveBeenCalled();
      });

      const updatedCard = mockDB.updateFlashcard.mock.calls[0][0];
      expect(updatedCard.reviewCount).toBe(1);
    });
  });

  describe('session summary', () => {
    it('should show summary after all cards are reviewed', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      // Review first card
      await waitFor(() => {
        expect(screen.getByText('こんにちは')).toBeDefined();
      });
      fireEvent.click(screen.getByText('こんにちは'));
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Good'));

      // Review second card
      await waitFor(() => {
        expect(screen.getByText('Hello')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Hello'));
      await waitFor(() => {
        expect(screen.getByText('Again')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Again'));

      // Should show ReviewSummary (deterministic now that the gamification
      // session is started before cards render)
      await waitFor(() => {
        expect(screen.getByText('Session Complete!')).toBeDefined();
        expect(screen.getByText('Continue')).toBeDefined();
      });
    }, 15000);

    it('should show review count in summary', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      // Review all cards
      await waitFor(() => {
        expect(screen.getByText('こんにちは')).toBeDefined();
      });
      fireEvent.click(screen.getByText('こんにちは'));
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Good'));

      await waitFor(() => {
        expect(screen.getByText('Hello')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Hello'));
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Good'));

      // ReviewSummary shows the gamification session's card count
      await waitFor(() => {
        expect(screen.getByText('Session Complete!')).toBeDefined();
        expect(screen.getByText('Cards Reviewed')).toBeDefined();
      });
    }, 15000);

    it('summary reflects the FINAL rating (count + persisted endedAt) — no stale-session snapshot', async () => {
      mockGamificationDB.updateSession.mockClear();
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      // Card 1
      await waitFor(() => {
        expect(screen.getByText(mockDueCards[0].front)).toBeDefined();
      });
      fireEvent.click(screen.getByText(mockDueCards[0].front));
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Good'));

      // Card 2 (the last card)
      await waitFor(() => {
        expect(screen.getByText(mockDueCards[1].front)).toBeDefined();
      });
      fireEvent.click(screen.getByText(mockDueCards[1].front));
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Good'));

      await waitFor(() => {
        expect(screen.getByText('Cards Reviewed')).toBeDefined();
      });

      // ReviewSummary shows the real final count (was N-1 via the stale snapshot).
      expect(screen.getByText('Cards Reviewed').previousElementSibling).toHaveTextContent('2');

      // The LAST persisted session includes the final card and an end time
      // (previously overwritten by endReviewSession's stale closure).
      const updates = mockGamificationDB.updateSession.mock.calls.map(
        (c) => c[0] as { cardsReviewed: number; correctAnswers: number; endedAt: unknown }
      );
      const final = updates[updates.length - 1];
      expect(final.cardsReviewed).toBe(2);
      expect(final.correctAnswers).toBe(2);
      expect(final.endedAt).toBeInstanceOf(Date);
    }, 15000);

    it('should restart session when "Continue" is clicked in summary', async () => {
      render(
        <FlashcardReview
          deck={mockDeck}
          items={mockItems}
        />
      );

      // Review all cards
      await waitFor(() => {
        expect(screen.getByText('こんにちは')).toBeDefined();
      });
      fireEvent.click(screen.getByText('こんにちは'));
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Good'));

      await waitFor(() => {
        expect(screen.getByText('Hello')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Hello'));
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Good'));

      // Should show session complete (ReviewSummary with session data)
      await waitFor(() => {
        expect(screen.getByText('Session Complete!')).toBeDefined();
      });

      // Click "Continue" to restart (ReviewSummary component)
      fireEvent.click(screen.getByText('Continue'));

      // Should show first card again (or "All Caught Up" if no cards due)
      await waitFor(() => {
        expect(screen.getByText('こんにちは')).toBeDefined();
      });
    }, 15000);
  });

  // 2026-12-14 audit: queue churn, double-click XP, and profile language.
  describe('review-session integrity', () => {
    const threeCards: Flashcard[] = [
      { id: 'c1', vocabularyId: 'w1', type: 'basic', front: 'One', back: 'Uno', ease: 2.5, interval: 1, dueDate: new Date(), reviewCount: 0, lapseCount: 0 },
      { id: 'c2', vocabularyId: 'w2', type: 'basic', front: 'Two', back: 'Dos', ease: 2.5, interval: 1, dueDate: new Date(), reviewCount: 0, lapseCount: 0 },
      { id: 'c3', vocabularyId: 'w3', type: 'basic', front: 'Three', back: 'Tres', ease: 2.5, interval: 1, dueDate: new Date(), reviewCount: 0, lapseCount: 0 },
    ];

    async function showFirstCard() {
      await waitFor(() => {
        expect(screen.getByText('One')).toBeDefined();
      });
    }

    it('keeps the queued cards stable across a rating (no card skipping)', async () => {
      // DB reality after rating c1: it is now future-due, so a re-query would
      // return only [c2, c3]. Before the fix the component re-queried on every
      // rating (currentSession churn) and silently skipped c2.
      mockDB.getDueCardsForDeck
        .mockResolvedValueOnce(threeCards)
        .mockResolvedValue([threeCards[1], threeCards[2]]);

      render(<FlashcardReview deck={mockDeck} items={[]} />);
      await showFirstCard();

      fireEvent.click(screen.getByText('One'));
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Good'));

      await waitFor(() => {
        expect(screen.getByText('Two')).toBeDefined();
      });
      expect(screen.getByText('2 / 3')).toBeDefined();
      expect(screen.queryByText('Three')).toBeNull();
    });

    it('ignores a double-click on the rating buttons (no doubled XP/session)', async () => {
      mockDB.getDueCardsForDeck.mockResolvedValue(threeCards);

      render(<FlashcardReview deck={mockDeck} items={[]} />);
      await showFirstCard();

      fireEvent.click(screen.getByText('One'));
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });

      // Both clicks land in the same tick, before the async rating settles.
      fireEvent.click(screen.getByText('Good'));
      fireEvent.click(screen.getByText('Good'));

      await waitFor(() => {
        expect(mockDB.updateFlashcard).toHaveBeenCalledTimes(1);
      });
      expect(mockGamificationDB.updateSession).toHaveBeenCalledTimes(1);
    });

    it('files the review under the deck language (not the "en" fallback)', async () => {
      mockDB.getDueCardsForDeck.mockResolvedValue(threeCards);

      render(<FlashcardReview deck={{ ...mockDeck, language: 'es' }} items={[]} />);
      await showFirstCard();

      fireEvent.click(screen.getByText('One'));
      await waitFor(() => {
        expect(screen.getByText('Good')).toBeDefined();
      });
      fireEvent.click(screen.getByText('Good'));

      await waitFor(() => {
        expect(mockGamificationDB.saveLanguageProgress).toHaveBeenCalled();
      });
      const saved = mockGamificationDB.saveLanguageProgress.mock.calls[0][0] as {
        language: string;
        totalReviews: number;
      };
      expect(saved.language).toBe('es');
      expect(saved.totalReviews).toBe(1);
    });
  });

  describe('item context linkage', () => {
    it('shows the item context even when items arrive AFTER the due-cards load', async () => {
      // useVocabulary sets currentDeck before its getItems() resolves, so the
      // first render has items=[] and the items prop arrives on a later
      // render. The card must pick up its item link then (2026-12-18 scan).
      mockDB.getDueCardsForDeck.mockResolvedValue([mockDueCards[0]]);
      const { rerender } = render(<FlashcardReview deck={mockDeck} items={[]} />);

      await waitFor(() => {
        expect(screen.getByText(mockDueCards[0].front)).toBeDefined();
      });
      expect(screen.queryByText('A greeting')).toBeNull(); // no item linked yet

      rerender(<FlashcardReview deck={mockDeck} items={mockItems} />);
      expect(screen.getByText('A greeting')).toBeDefined();
    });
  });
});