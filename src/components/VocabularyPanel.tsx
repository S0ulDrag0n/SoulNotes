'use client';

import { useState } from 'react';
import type { VocabularyItem } from '@/types/vocabulary';

interface VocabularyPanelProps {
  deck: { id: string; name: string; language: string } | null;
  items: VocabularyItem[];
  onAddItem: (word: string, translation: string, context: string, source: VocabularyItem['source']) => Promise<VocabularyItem | null>;
  onDeleteItem: (itemId: string) => Promise<void>;
}

export function VocabularyPanel({
  deck,
  items,
  onAddItem,
  onDeleteItem,
}: VocabularyPanelProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [newWord, setNewWord] = useState('');
  const [newTranslation, setNewTranslation] = useState('');
  const [newContext, setNewContext] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleAdd = async () => {
    if (!newWord.trim() || !newTranslation.trim()) return;
    
    setIsAdding(true);
    setError(null);
    try {
      const item = await onAddItem(
        newWord.trim(),
        newTranslation.trim(),
        newContext.trim(),
        'manual'
      );
      if (item) {
        setNewWord('');
        setNewTranslation('');
        setNewContext('');
        setShowAddForm(false);
      }
      // null = the hook already recorded its own reason; keep the form open.
    } catch (err) {
      // Previously a rejected onAddItem escaped as an unhandled promise
      // rejection with no feedback at all (2026-12-18 scan).
      setError(`Failed to add word: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsAdding(false);
    }
  };

  const handleDelete = async (itemId: string) => {
    setDeletingId(itemId);
    setError(null);
    try {
      await onDeleteItem(itemId);
    } catch (err) {
      // Same unhandled-rejection gap as handleAdd (2026-12-18 scan).
      setError(`Failed to delete word: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeletingId(null);
    }
  };

  if (!deck) {
    return (
      <div className="sn-card flex min-h-[400px] items-center justify-center p-8">
        <div className="text-center">
          <div className="sn-float mb-4 text-6xl" aria-hidden="true">📚</div>
          <h2 className="mb-2 text-xl font-semibold tracking-tight text-[var(--sn-ink)]">
            No Deck Selected
          </h2>
          <p className="mx-auto max-w-md text-sm sn-muted">
            Create a vocabulary deck to start adding words for review.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="sn-stagger space-y-4">
      {/* Header with Add button */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="sn-h2 text-lg">
            {deck.name}
          </h2>
          <p className="text-sm sn-muted">
            {items.length} words • {deck.language}
          </p>
        </div>
        
        <button
          type="button"
          onClick={() => setShowAddForm(true)}
          className="sn-btn sn-btn-primary sn-btn-sm"
        >
          + Add Word
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="sn-alert sn-alert-error"
        >
          {error}
        </div>
      )}

      {/* Add Word Form */}
      {showAddForm && (
        <div className="sn-card sn-pop">
          <h3 className="sn-h3 mb-3">
            Add New Word
          </h3>
          
          <div className="space-y-3">
            <div>
              <label className="sn-label block">
                Word *
              </label>
              <input
                type="text"
                value={newWord}
                onChange={(e) => setNewWord(e.target.value)}
                placeholder="Enter the word"
                className="sn-input mt-1.5"
              />
            </div>
            
            <div>
              <label className="sn-label block">
                Translation *
              </label>
              <input
                type="text"
                value={newTranslation}
                onChange={(e) => setNewTranslation(e.target.value)}
                placeholder="Enter the translation"
                className="sn-input mt-1.5"
              />
            </div>
            
            <div>
              <label className="sn-label block">
                Context (optional)
              </label>
              <input
                type="text"
                value={newContext}
                onChange={(e) => setNewContext(e.target.value)}
                placeholder="Example sentence or context"
                className="sn-input mt-1.5"
              />
            </div>
            
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="sn-btn sn-btn-ghost flex-1"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleAdd}
                disabled={isAdding || !newWord.trim() || !newTranslation.trim()}
                className="sn-btn sn-btn-primary flex-1"
              >
                {isAdding ? 'Adding...' : 'Add Word'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Word List */}
      {items.length === 0 ? (
        <div className="flex min-h-[200px] items-center justify-center rounded-2xl border border-dashed border-[var(--sn-border-strong)] bg-[var(--sn-surface-2)]">
          <div className="text-center">
            <p className="text-sm sn-muted">
              No words yet. Add your first word to start learning!
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((item) => (
            <div
              key={item.id}
              className="sn-card sn-card-hover flex items-center justify-between gap-3 p-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[var(--sn-ink)]">
                    {item.word}
                  </span>
                  <span className="sn-faint" aria-hidden="true">→</span>
                  <span className="sn-muted">
                    {item.translation}
                  </span>
                </div>
                {item.context && (
                  <p className="mt-1 text-xs sn-faint">
                    {item.context}
                  </p>
                )}
              </div>
              
              <button
                type="button"
                onClick={() => handleDelete(item.id)}
                disabled={deletingId === item.id}
                aria-label={`Delete ${item.word}`}
                title="Delete word"
                className="rounded-xl p-2 text-[var(--sn-faint)] transition hover:bg-[var(--sn-danger-bg)] hover:text-[var(--sn-danger)] disabled:opacity-50"
              >
                {deletingId === item.id ? (
                  <span className="sn-spinner sn-spinner-sm" aria-hidden="true" />
                ) : (
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                )}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
