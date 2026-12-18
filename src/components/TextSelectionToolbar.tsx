// TextSelectionToolbar - Floating popup for text selection with translation and flashcard addition

'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useVocabularySelection } from '@/hooks/useVocabularySelection';
import { ChevronDownIcon } from '@/components/icons';
import type { LanguageDeck } from '@/types/vocabulary';

export interface TextSelectionToolbarProps {
  readonly selectedText: string;
  readonly context: string;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly position: { x: number; y: number; below?: boolean };
  readonly source: 'transcript' | 'translation' | 'conversation';
  readonly onAddToFlashcards?: () => void;
  readonly onDismiss: () => void;
}

export function TextSelectionToolbar({
  selectedText,
  context,
  sourceLanguage,
  targetLanguage,
  position,
  source,
  onAddToFlashcards,
  onDismiss,
}: TextSelectionToolbarProps) {
  const {
    translation,
    isTranslating,
    decks,
    currentDeck,
    setCurrentDeck,
    translateText,
    addToFlashcards,
    error,
    clearError,
  } = useVocabularySelection({ sourceLanguage, targetLanguage });

  const [editedTranslation, setEditedTranslation] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [showDeckSelector, setShowDeckSelector] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);

  // Use edited translation if user has modified it, otherwise use the translation from API
  const displayTranslation = editedTranslation ?? translation;

  // Translate on mount / when the selected text or language pair changes.
  // `context` is deliberately NOT a dependency: during live capture the
  // panel text mutates with every incoming word, which used to re-run this
  // effect and re-translate the same selection on every stream update
  // (2026-12-14 audit — wasted LLM calls while a popup sat open).
  useEffect(() => {
    translateText(selectedText, context);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedText, translateText]);

  // Handle click outside to dismiss
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(event.target as Node)) {
        onDismiss();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onDismiss]);

  // Handle escape key to dismiss
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onDismiss();
      }
    };

    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [onDismiss]);

  const handleAddToFlashcards = useCallback(async () => {
    if (!currentDeck) {
      setShowDeckSelector(true);
      return;
    }

    setIsAdding(true);
    clearError();

    try {
      const success = await addToFlashcards(
        selectedText,
        displayTranslation,
        context,
        source
      );

      if (success) {
        onAddToFlashcards?.();
        onDismiss();
      }
    } catch (error) {
      console.error('Failed to add to flashcards:', error);
    } finally {
      setIsAdding(false);
    }
  }, [currentDeck, selectedText, displayTranslation, context, source, addToFlashcards, clearError, onAddToFlashcards, onDismiss]);

  const handleDeckSelect = useCallback((deck: LanguageDeck) => {
    setCurrentDeck(deck);
    setShowDeckSelector(false);
  }, [setCurrentDeck]);

  // Calculate position to keep toolbar in viewport. w-80 = 320px; clamp BOTH
  // edges (2026-12-14 audit: only the right edge was clamped, so a selection
  // near the left edge on a narrow window pulled the popup off-screen), and
  // honour the hook's `below` flag instead of clipping off the top.
  const halfWidth = 172;
  const left = Math.min(
    Math.max(position.x, halfWidth),
    Math.max(halfWidth, window.innerWidth - halfWidth)
  );
  const toolbarStyle: React.CSSProperties = {
    position: 'fixed',
    left,
    top: position.below ? position.y + 34 : Math.max(position.y - 10, 10),
    transform: position.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
    zIndex: 50, // Reasonable z-index since portal escapes stacking contexts
  };

  // Render toolbar in a portal to escape stacking contexts
  return createPortal(
    <div
      ref={toolbarRef}
      style={toolbarStyle}
      className="w-[min(20rem,calc(100vw-1.5rem))] rounded-2xl border border-[var(--sn-border-strong)] bg-[var(--sn-surface-solid)] p-4 text-[var(--sn-ink)] shadow-[0_24px_70px_-24px_rgba(0,0,0,0.55)]"
      role="dialog"
      aria-label="Text selection toolbar"
    >
      {/* Selected Text */}
      <div className="mb-3">
        <label className="mb-1 block text-xs font-medium sn-muted">
          Selected Text
        </label>
        <p className="rounded-xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] px-3 py-2 text-sm text-[var(--sn-ink)]">
          {selectedText}
        </p>
      </div>

      {/* Translation */}
      <div className="mb-3">
        <label className="mb-1 block text-xs font-medium sn-muted">
          Translation
        </label>
        {isTranslating ? (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] px-3 py-2 text-sm sn-muted">
            <span className="sn-spinner sn-spinner-sm" aria-hidden="true" />
            Translating...
          </div>
        ) : (
          <input
            type="text"
            value={displayTranslation}
            onChange={(e) => setEditedTranslation(e.target.value)}
            className="sn-input"
            placeholder="Enter translation"
          />
        )}
      </div>

      {/* Deck Selector (shown when needed) */}
      {showDeckSelector && (
        <div className="mb-3">
          <label className="mb-1 block text-xs font-medium sn-muted">
            Select Deck
          </label>
          <div className="sn-scroll max-h-32 overflow-y-auto rounded-xl border border-[var(--sn-border)] bg-[var(--sn-surface-solid)]">
            {decks.length === 0 ? (
              <p className="p-2 text-sm sn-muted">
                No decks available. Create one first.
              </p>
            ) : (
              decks.map((deck) => (
                <button
                  key={deck.id}
                  onClick={() => handleDeckSelect(deck)}
                  className="w-full px-3 py-2 text-left text-sm text-[var(--sn-ink)] transition hover:bg-[var(--sn-accent-bg)]"
                >
                  {deck.name} ({deck.language})
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* Error Message */}
      {error && (
        <div className="sn-alert sn-alert-error mb-3 p-2 text-xs">
          {error}
        </div>
      )}

      {/* Current Deck Info - clickable to change */}
      {currentDeck && !showDeckSelector && (
        <button
          type="button"
          onClick={() => setShowDeckSelector(true)}
          className="mb-3 flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] px-3 py-2 text-left text-xs sn-muted transition hover:border-[var(--sn-border-strong)]"
        >
          <span>Adding to:</span>
          <span className="font-medium text-[var(--sn-ink)]">{currentDeck.name} ({currentDeck.language})</span>
          <ChevronDownIcon size={14} className="shrink-0 sn-faint" />
        </button>
      )}

      {/* Actions */}
      <div className="flex gap-2">
        <button
          onClick={onDismiss}
          className="sn-btn sn-btn-ghost flex-1"
        >
          Cancel
        </button>
        <button
          onClick={handleAddToFlashcards}
          disabled={isTranslating || isAdding || !displayTranslation.trim()}
          className="sn-btn sn-btn-primary flex-1"
        >
          {isAdding ? 'Adding...' : 'Add to Flashcards'}
        </button>
      </div>
    </div>,
    document.body
  );
}