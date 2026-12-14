// SelectableText - Reusable wrapper component for text selection with toolbar support

'use client';

import { useState, useCallback, memo } from 'react';
import { useTextSelection } from '@/hooks/useTextSelection';
import { TextSelectionToolbar } from '@/components/TextSelectionToolbar';
import { selectionTranslationPair } from '@/lib/constants';

export interface SelectableTextProps {
  readonly children: React.ReactNode;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly source: 'transcript' | 'translation' | 'conversation';
  readonly onAddToFlashcards?: () => void;
  readonly className?: string;
}

export const SelectableText = memo(function SelectableText({
  children,
  sourceLanguage,
  targetLanguage,
  source,
  onAddToFlashcards,
  className,
}: SelectableTextProps) {
  const { selection, selectionRef, clearSelection } = useTextSelection();

  // Selections in the Translation panel are already in the target language —
  // the popup translates them back toward the capture language.
  const { from: translateFrom, to: translateTo } = selectionTranslationPair(
    source,
    sourceLanguage,
    targetLanguage
  );

  const handleDismiss = useCallback(() => {
    clearSelection();
  }, [clearSelection]);

  const handleAddToFlashcards = useCallback(() => {
    onAddToFlashcards?.();
    clearSelection();
  }, [onAddToFlashcards, clearSelection]);

  return (
    <div ref={selectionRef} className={className}>
      {children}
      {selection && (
        <TextSelectionToolbar
          // Remount per selection: the same toolbar instance survived across
          // selections within a panel, so an editedTranslation (or deck
          // picker state) from selection #1 leaked into selection #2 and
          // overrode its streamed translation (2026-12-14 audit). The chosen
          // deck survives via useVocabulary's module-level memory.
          key={`${source}|${selection.selectedText}|${translateFrom}->${translateTo}`}
          selectedText={selection.selectedText}
          context={selection.context}
          sourceLanguage={translateFrom}
          targetLanguage={translateTo}
          position={selection.position}
          source={source}
          onAddToFlashcards={handleAddToFlashcards}
          onDismiss={handleDismiss}
        />
      )}
    </div>
  );
});