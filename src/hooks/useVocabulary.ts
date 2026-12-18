'use client';

import { useState, useEffect, useCallback } from 'react';
import { getVocabularyDB } from '@/lib/vocabulary-db';
import type { LanguageDeck, VocabularyItem, Flashcard } from '@/types/vocabulary';
import { initializeNewCard } from '@/lib/srs';
import { announceNewWord } from '@/lib/new-word-events';

interface UseVocabularyReturn {
  decks: LanguageDeck[];
  currentDeck: LanguageDeck | null;
  items: VocabularyItem[];
  isLoading: boolean;
  error: string | null;
  setCurrentDeck: (deck: LanguageDeck | null) => void;
  createDeck: (language: string, name: string) => Promise<LanguageDeck>;
  deleteDeck: (deckId: string) => Promise<void>;
  addItem: (word: string, translation: string, context: string, source: VocabularyItem['source']) => Promise<VocabularyItem | null>;
  updateItem: (item: VocabularyItem) => Promise<VocabularyItem>;
  deleteItem: (itemId: string) => Promise<void>;
  refreshDecks: () => Promise<void>;
  refreshItems: () => Promise<void>;
  recalculateDeckStats: (deckId?: string) => Promise<void>;
}

// Module-level memory (2026-12-14 audit): the selection popup mounts a FRESH
// useVocabulary for EVERY text selection, so
//  - the deck the user picked was forgotten on the next selection (the popup
//    silently reverted to the FIRST deck — cards landed in the wrong deck), and
//  - the mount-time deck-stats repair ran a full IndexedDB scan+rewrite on
//    every drag over text, mid-meeting.
// The repair is now once per page load; the chosen deck is remembered here
// and re-applied by every new instance.
let rememberedDeckId: string | null = null;
let statsRepairedThisPageLoad = false;

export function useVocabulary(): UseVocabularyReturn {
  const [decks, setDecks] = useState<LanguageDeck[]>([]);
  const [currentDeck, setCurrentDeck] = useState<LanguageDeck | null>(null);
  const [items, setItems] = useState<VocabularyItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refreshDecks = useCallback(async () => {
    try {
      const db = await getVocabularyDB();
      const allDecks = await db.getDecks();
      setDecks(allDecks);
      
      // Set current deck to remembered (or first) deck if not set; if a deck
      // IS selected, swap in the fresh copy from this read so its stats
      // (totalWords/dueToday) stay current after add/delete. The old code
      // only assigned currentDeck when it was null, so the selector's
      // "(N words)" label stayed stale until a deck switch (2026-12-18).
      setCurrentDeck((prev) => {
        if (prev) {
          const fresh = allDecks.find((d) => d.id === prev.id);
          if (fresh) return fresh;
        }
        return allDecks.find((d) => d.id === rememberedDeckId) ?? allDecks[0] ?? null;
      });
    } catch (err) {
      setError(String(err));
    }
  }, []);

  const refreshItems = useCallback(async () => {
    if (!currentDeck) {
      setItems([]);
      return;
    }
    
    try {
      const db = await getVocabularyDB();
      const deckItems = await db.getItems(currentDeck.id);
      setItems(deckItems);
    } catch (err) {
      setError(String(err));
    }
  }, [currentDeck]);

  // Initial load
  useEffect(() => {
    let mounted = true;
    
    async function loadInitialData() {
      try {
        const db = await getVocabularyDB();
        
        // Repair deck stats ONCE per page load, not once per hook mount
        // (2026-12-14 audit — see module comment above)
        if (!statsRepairedThisPageLoad) {
          statsRepairedThisPageLoad = true;
          await db.recalculateAllDeckStats();
        }
        
        const allDecks = await db.getDecks();
        
        if (!mounted) return;
        
        setDecks(allDecks);
        
        if (allDecks.length > 0) {
          const initialDeck =
            allDecks.find((d) => d.id === rememberedDeckId) ?? allDecks[0];
          setCurrentDeck(initialDeck);
          const deckItems = await db.getItems(initialDeck.id);
          if (mounted) {
            setItems(deckItems);
          }
        }
      } catch (err) {
        if (mounted) {
          setError(String(err));
        }
      } finally {
        if (mounted) {
          setIsLoading(false);
        }
      }
    }
    
    loadInitialData();
    
    return () => {
      mounted = false;
    };
  }, []);

  // Any deck change — from this instance or a sibling panel — updates the
  // shared memory so popups that mount later open on the right deck
  // (2026-12-14 audit; see module comment above).
  useEffect(() => {
    if (currentDeck) {
      rememberedDeckId = currentDeck.id;
    }
  }, [currentDeck]);

  // Refresh items when deck changes
  useEffect(() => {
    let mounted = true;
    
    async function loadItems() {
      if (!currentDeck) {
        if (mounted) setItems([]);
        return;
      }
      
      try {
        const db = await getVocabularyDB();
        const deckItems = await db.getItems(currentDeck.id);
        if (mounted) {
          setItems(deckItems);
        }
      } catch (err) {
        if (mounted) {
          setError(String(err));
        }
      }
    }
    
    loadItems();
    
    return () => {
      mounted = false;
    };
  }, [currentDeck]);

  const createDeck = useCallback(async (language: string, name: string): Promise<LanguageDeck> => {
    const db = await getVocabularyDB();
    const deck: LanguageDeck = {
      id: crypto.randomUUID(),
      language,
      name,
      createdAt: new Date(),
      stats: {
        totalWords: 0,
        wordsLearned: 0,
        dueToday: 0,
      },
    };
    
    await db.createDeck(deck);
    await refreshDecks();
    return deck;
  }, [refreshDecks]);

  const deleteDeck = useCallback(async (deckId: string): Promise<void> => {
    const db = await getVocabularyDB();
    
    // Delete all items and flashcards for this deck
    const deckItems = await db.getItems(deckId);
    for (const item of deckItems) {
      await db.deleteFlashcardsForVocabulary(item.id);
      await db.deleteItem(item.id);
    }
    
    await db.deleteDeck(deckId);
    // refreshDecks swaps the selection to another deck (or null) when the
    // selected deck is gone; the old explicit lookup read the closure's
    // pre-delete `decks` array (2026-12-18).
    await refreshDecks();
  }, [refreshDecks]);

  const addItem = useCallback(async (
    word: string,
    translation: string,
    context: string,
    source: VocabularyItem['source']
  ): Promise<VocabularyItem | null> => {
    if (!currentDeck) {
      setError('No deck selected');
      return null;
    }

    const db = await getVocabularyDB();
    
    // Idempotent save (2026-12-14 audit): re-saving the same word in the same
    // deck used to create duplicate rows AND duplicate card pairs, which then
    // surfaced as twins in the review queue.
    const deckItems = await db.getItems(currentDeck.id);
    const existingItem = deckItems.find(
      (candidate) => candidate.word.trim().toLowerCase() === word.trim().toLowerCase()
    );
    if (existingItem) {
      return existingItem;
    }

    const item: VocabularyItem = {
      id: crypto.randomUUID(),
      deckId: currentDeck.id,
      word,
      language: currentDeck.language,
      translation,
      context,
      source,
      createdAt: new Date(),
      tags: [],
    };

    await db.addItem(item);

    // Create flashcards for the item
    const basicCard: Flashcard = {
      id: crypto.randomUUID(),
      vocabularyId: item.id,
      type: 'basic',
      front: word,
      back: translation,
      ...initializeNewCard(),
    };

    const reverseCard: Flashcard = {
      id: crypto.randomUUID(),
      vocabularyId: item.id,
      type: 'reverse',
      front: translation,
      back: word,
      ...initializeNewCard(),
    };

    // Add flashcards
    await db.addFlashcard(basicCard);
    await db.addFlashcard(reverseCard);

    // Update deck stats
    const updatedDeck: LanguageDeck = {
      ...currentDeck,
      stats: {
        ...currentDeck.stats,
        totalWords: currentDeck.stats.totalWords + 1,
      },
    };
    await db.updateDeck(updatedDeck);

    await refreshItems();
    await refreshDecks();

    // Fire the new-word award (XP + word achievements + per-language stats)
    // exactly once per genuinely new word — the seam to useGamification.
    announceNewWord(item.language);

    return item;
  }, [currentDeck, refreshItems, refreshDecks]);

  const updateItem = useCallback(async (item: VocabularyItem): Promise<VocabularyItem> => {
    const db = await getVocabularyDB();
    await db.updateItem(item);
    await refreshItems();
    return item;
  }, [refreshItems]);

  const deleteItem = useCallback(async (itemId: string): Promise<void> => {
    if (!currentDeck) return;
    
    const db = await getVocabularyDB();
    
    // Delete associated flashcards
    await db.deleteFlashcardsForVocabulary(itemId);
    await db.deleteItem(itemId);
    
    // Update deck stats
    const updatedDeck: LanguageDeck = {
      ...currentDeck,
      stats: {
        ...currentDeck.stats,
        totalWords: Math.max(0, currentDeck.stats.totalWords - 1),
      },
    };
    await db.updateDeck(updatedDeck);
    
    await refreshItems();
    await refreshDecks();
  }, [currentDeck, refreshItems, refreshDecks]);

  const recalculateDeckStats = useCallback(async (deckId?: string): Promise<void> => {
    const db = await getVocabularyDB();
    
    if (deckId) {
      // Recalculate stats for a specific deck
      await db.recalculateDeckStats(deckId);
    } else {
      // Recalculate stats for all decks
      await db.recalculateAllDeckStats();
    }
    
    await refreshDecks();
  }, [refreshDecks]);

  return {
    decks,
    currentDeck,
    items,
    isLoading,
    error,
    setCurrentDeck,
    createDeck,
    deleteDeck,
    addItem,
    updateItem,
    deleteItem,
    refreshDecks,
    refreshItems,
    recalculateDeckStats,
  };
}