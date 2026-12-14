// useVocabulary shared-memory tests (2026-12-14 select-text audit)
//
// The selection popup mounts a FRESH useVocabulary per text selection.
// Pins the fixes: the deck the user picked survives across mounts, and the
// full deck-stats repair runs ONCE per page load, not once per selection.

import { renderHook, waitFor, act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { LanguageDeck } from '@/types/vocabulary';

const hdb = vi.hoisted(() => ({
  decks: [] as Array<Record<string, unknown>>,
  recalcAllCount: 0,
}));

vi.mock('@/lib/vocabulary-db', () => ({
  getVocabularyDB: async () => ({
    getDecks: async () => hdb.decks,
    getItems: async () => [],
    recalculateAllDeckStats: async () => {
      hdb.recalcAllCount += 1;
    },
    recalculateDeckStats: async () => undefined,
    createDeck: async () => undefined,
    updateDeck: async () => undefined,
    deleteDeck: async () => undefined,
    addItem: async () => undefined,
    addFlashcard: async () => undefined,
    updateItem: async () => undefined,
    deleteItem: async () => undefined,
    deleteFlashcardsForVocabulary: async () => undefined,
  }),
}));

// eslint-disable-next-line import/first
import { useVocabulary } from '../useVocabulary';

function deck(id: string): LanguageDeck {
  return {
    id,
    language: 'es',
    name: `Deck ${id}`,
    createdAt: new Date(),
    stats: { totalWords: 0, wordsLearned: 0, dueToday: 0 },
  } as LanguageDeck;
}

describe('useVocabulary module-level memory', () => {
  it('remembers the chosen deck across hook instances and repairs stats once per page load', async () => {
    hdb.decks = [deck('d1'), deck('d2')];

    // First popup mount: opens on the first deck, triggers the repair.
    const first = renderHook(() => useVocabulary());
    await waitFor(() => expect(first.result.current.currentDeck?.id).toBe('d1'));
    expect(hdb.recalcAllCount).toBe(1);

    // User switches to deck 2, then closes the popup (unmount).
    act(() => {
      first.result.current.setCurrentDeck(deck('d2'));
    });
    await waitFor(() => expect(first.result.current.currentDeck?.id).toBe('d2'));
    first.unmount();

    // Second popup mount (a NEW text selection): must reopen on deck 2,
    // and must NOT re-run the full IndexedDB stats repair.
    const second = renderHook(() => useVocabulary());
    await waitFor(() => expect(second.result.current.currentDeck?.id).toBe('d2'));
    expect(hdb.recalcAllCount).toBe(1);
    second.unmount();
  });
});
