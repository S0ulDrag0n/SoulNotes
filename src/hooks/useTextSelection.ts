// Hook for detecting text selection within a container and extracting context

import { useState, useEffect, useCallback, useRef } from 'react';

export interface TextSelection {
  selectedText: string;
  context: string;
  position: { x: number; y: number; below?: boolean };
}

export interface UseTextSelectionReturn {
  selection: TextSelection | null;
  selectionRef: React.RefObject<HTMLDivElement | null>;
  clearSelection: () => void;
}

const CONTEXT_WORDS_COUNT = 5; // Number of words to extract before and after selection
const CONTEXT_CHAR_CAP = 200; // Space-less runs (CJK) are ONE "word" to split(/\s+/), so a word-count-only cap let the whole preceding transcript leak into the LLM prompt (and into saved flashcard context).

/**
 * Extracts surrounding context from text based on selection
 */
function extractContext(
  fullText: string,
  selectedText: string,
  selectionStart: number,
  selectedLength: number
): string {
  // Find words before the selection
  const beforeText = fullText.slice(0, selectionStart);
  const beforeWords = beforeText.trim().split(/\s+/).filter(Boolean);
  let contextBefore = beforeWords.slice(-CONTEXT_WORDS_COUNT).join(' ');

  // Find words after the selection
  const afterText = fullText.slice(selectionStart + selectedLength);
  const afterWords = afterText.trim().split(/\s+/).filter(Boolean);
  let contextAfter = afterWords.slice(0, CONTEXT_WORDS_COUNT).join(' ');

  // Hard character caps, keeping the text CLOSEST to the selection.
  if (contextBefore.length > CONTEXT_CHAR_CAP) {
    contextBefore = contextBefore.slice(-CONTEXT_CHAR_CAP);
  }
  if (contextAfter.length > CONTEXT_CHAR_CAP) {
    contextAfter = contextAfter.slice(0, CONTEXT_CHAR_CAP);
  }

  // Build context string — the full sentence AROUND the selection, with the
  // selected text kept in the middle (flashcards store and display this).
  const parts: string[] = [];
  if (contextBefore) parts.push(contextBefore);
  parts.push(selectedText);
  if (contextAfter) parts.push(contextAfter);

  return parts.join(' ');
}

/**
 * Hook for detecting text selection within a container element
 * Returns the selected text, surrounding context, and position for toolbar placement
 */
export function useTextSelection(): UseTextSelectionReturn {
  const [selection, setSelection] = useState<TextSelection | null>(null);
  const selectionRef = useRef<HTMLDivElement>(null);
  const isMouseDownRef = useRef(false);

  const clearSelection = useCallback(() => {
    // Clear the browser's text selection as well
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
    }
    setSelection(null);
  }, []);

  const handleSelectionChange = useCallback(() => {
    // Only process selection on mouseup (not during typing or other events)
    if (!isMouseDownRef.current) {
      const selectionObj = window.getSelection();
      
      if (!selectionObj || selectionObj.isCollapsed || !selectionRef.current) {
        return;
      }

      const selectedText = selectionObj.toString().trim();
      
      if (!selectedText) {
        return;
      }

      // Check if selection is within our container
      const range = selectionObj.getRangeAt(0);
      const containerElement = selectionRef.current;
      
      if (!containerElement.contains(range.commonAncestorContainer)) {
        return;
      }

      // Get the full text content of the container
      const fullText = containerElement.textContent || '';

      // Exact character offset of the selection within the container, measured
      // with a Range (2026-12-14: this used to be the FALLBACK for
      // `fullText.indexOf(selectedText)` — which finds the FIRST occurrence,
      // so selecting a repeated word ("the", a repeated phrase) extracted the
      // context around the wrong sentence, mistranslated it and saved the
      // wrong context onto the flashcard).
      const rawSelectionLength = range.toString().length;
      let selectionStart = -1;
      try {
        const preSelectionRange = document.createRange();
        preSelectionRange.selectNodeContents(containerElement);
        preSelectionRange.setEnd(range.startContainer, range.startOffset);
        selectionStart = preSelectionRange.toString().length;
      } catch {
        // Range measurement failed (e.g. start node outside container)
      }
      if (selectionStart < 0) {
        // Fallback: approximate via first occurrence.
        selectionStart = Math.max(0, fullText.indexOf(selectedText));
      }

      // Extract context (lengths come from the Range itself, not the trimmed
      // display text, so the after-text slice starts at the true end).
      const context = extractContext(
        fullText,
        selectedText,
        selectionStart,
        rawSelectionLength || selectedText.length
      );

      // Get position for toolbar
      const rect = range.getBoundingClientRect();
      const position = {
        x: rect.left + rect.width / 2,
        y: rect.top,
        // The popup renders ABOVE the selection by default; near the top of
        // the viewport that pushed it off-screen entirely (2026-12-14 audit)
        // — flip it below instead.
        below: rect.top < 320,
      };

      setSelection({
        selectedText,
        context,
        position,
      });
    }
  }, []);

  const handleMouseDown = useCallback(() => {
    isMouseDownRef.current = true;
    // Clear previous selection when starting a new one
    setSelection(null);
  }, []);

  const handleMouseUp = useCallback(() => {
    isMouseDownRef.current = false;
    // Small delay to ensure selection is complete
    setTimeout(() => {
      handleSelectionChange();
    }, 10);
  }, [handleSelectionChange]);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    // Clear selection on Escape
    if (e.key === 'Escape') {
      clearSelection();
    }
  }, [clearSelection]);

  useEffect(() => {
    const container = selectionRef.current;
    if (!container) return;

    // Add event listeners
    container.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('mouseup', handleMouseUp);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      container.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [handleMouseDown, handleMouseUp, handleKeyDown]);

  return {
    selection,
    selectionRef,
    clearSelection,
  };
}