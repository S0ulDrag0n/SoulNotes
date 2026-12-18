'use client';

import { useState } from 'react';
import { useVocabulary } from '@/hooks/useVocabulary';
import { LanguageDeckSelector } from '@/components/LanguageDeckSelector';
import { FlashcardReview } from '@/components/FlashcardReview';
import { VocabularyPanel } from '@/components/VocabularyPanel';
import { StreakDisplay } from '@/components/StreakDisplay';
import { XPDisplay } from '@/components/XPDisplay';
import { AchievementsDisplay } from '@/components/AchievementsDisplay';

export default function FlashcardsPage() {
  const {
    decks, 
    currentDeck, 
    items, 
    isLoading, 
    error, 
    setCurrentDeck, 
    createDeck, 
    addItem,
    deleteItem,
  } = useVocabulary();
  
  const [activeView, setActiveView] = useState<'review' | 'manage'>('review');

  return (
    <div className="sn-page">
      <main className="sn-main">
        <div className="sn-rise mb-6 flex items-center justify-between">
          <div>
            <p className="sn-kicker">SoulNotes · Review</p>
            <h1 className="sn-title-lg mt-2">
              Flashcards
            </h1>
            <p className="sn-subtitle mt-1.5">
              Review vocabulary with spaced repetition
            </p>
          </div>
        </div>

        {/* Gamification Stats */}
        <div className="sn-stagger mb-6 space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <StreakDisplay />
            <XPDisplay />
          </div>
          <AchievementsDisplay gridClassName="grid-cols-5 sm:grid-cols-10" />
        </div>

        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <LanguageDeckSelector
            decks={decks}
            currentDeck={currentDeck}
            onSelect={setCurrentDeck}
            onCreate={createDeck}
          />
          
          <div className="sn-tabs">
            <button
              type="button"
              onClick={() => setActiveView('review')}
              aria-pressed={activeView === 'review'}
              className={`sn-tab ${activeView === 'review' ? 'sn-tab-active' : ''}`}
            >
              Review
            </button>
            <button
              type="button"
              onClick={() => setActiveView('manage')}
              aria-pressed={activeView === 'manage'}
              className={`sn-tab ${activeView === 'manage' ? 'sn-tab-active' : ''}`}
            >
              Manage
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="sn-alert sn-alert-error mb-4">
            {error}
          </div>
        )}

        {isLoading ? (
          <div
            role="status"
            aria-label="Loading flashcards"
            className="flex min-h-[400px] items-center justify-center"
          >
            <span className="sn-spinner" />
          </div>
        ) : activeView === 'review' ? (
          <FlashcardReview deck={currentDeck} items={items} />
        ) : (
          <VocabularyPanel
            deck={currentDeck}
            items={items}
            onAddItem={addItem}
            onDeleteItem={deleteItem}
          />
        )}
      </main>
    </div>
  );
}
