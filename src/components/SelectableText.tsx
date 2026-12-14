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