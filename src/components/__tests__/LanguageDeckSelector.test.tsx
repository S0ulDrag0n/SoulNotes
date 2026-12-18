// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { LanguageDeckSelector } from '../LanguageDeckSelector';
import type { LanguageDeck } from '@/types/vocabulary';

// ---------------------------------------------------------------------------
// LanguageDeckSelector (flashcards page + conversation session view) —
// first dedicated suite. Pins: deck list + selection, "+ New Deck" create
// flow, and the 2026-12-18 error-feedback fix (a rejected onCreate used to
// be an unhandled rejection with the Create button silently re-enabled).
// ---------------------------------------------------------------------------

function deck(over: Partial<LanguageDeck> = {}): LanguageDeck {
  return {
    id: 'deck-1',
    language: 'ja',
    name: 'Japanese',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    stats: { totalWords: 3, wordsLearned: 0, dueToday: 0 },
    ...over,
  };
}

describe('LanguageDeckSelector', () => {
  it('lists decks and reports a selection; closes the dropdown', () => {
    const onSelect = vi.fn();
    const decks = [deck(), deck({ id: 'deck-2', language: 'es', name: 'Spanish' })];
    render(
      <LanguageDeckSelector
        decks={decks}
        currentDeck={decks[0]}
        onSelect={onSelect}
        onCreate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Japanese/ }));
    fireEvent.click(screen.getByRole('button', { name: /Spanish/ }));

    expect(onSelect).toHaveBeenCalledWith(decks[1]);
    expect(screen.queryByRole('button', { name: /Spanish/ })).not.toBeInTheDocument();
  });

  it('creates a deck (language + name) and selects it', async () => {
    const onCreate = vi.fn(async (language: string, name: string) =>
      deck({ id: 'new', language, name })
    );
    const onSelect = vi.fn();
    render(
      <LanguageDeckSelector decks={[]} currentDeck={null} onSelect={onSelect} onCreate={onCreate} />
    );

    fireEvent.click(screen.getByRole('button', { name: /Select Deck/ }));
    fireEvent.click(screen.getByRole('button', { name: '+ New Deck' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'fr' } });
    fireEvent.change(screen.getByPlaceholderText('e.g., Spanish Basics'), {
      target: { value: 'French basics' },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    });

    expect(onCreate).toHaveBeenCalledWith('fr', 'French basics');
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ language: 'fr', name: 'French basics' })
    );
  });

  it('a failed create shows an alert, keeps the form open and re-enables Create', async () => {
    const onCreate = vi.fn(async () => {
      throw new Error('quota exceeded');
    });
    render(
      <LanguageDeckSelector decks={[]} currentDeck={null} onSelect={vi.fn()} onCreate={onCreate} />
    );

    fireEvent.click(screen.getByRole('button', { name: /Select Deck/ }));
    fireEvent.click(screen.getByRole('button', { name: '+ New Deck' }));
    fireEvent.change(screen.getByPlaceholderText('e.g., Spanish Basics'), {
      target: { value: 'French basics' },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Failed to create deck: quota exceeded');
    // Form stays open for a retry and Create is clickable again.
    expect(screen.getByPlaceholderText('e.g., Spanish Basics')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled();
  });
});
