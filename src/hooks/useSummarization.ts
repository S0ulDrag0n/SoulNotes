// Hook for summarization service

import { useState, useRef, useEffect, useCallback } from 'react';
import { getPlatform } from '@/lib/platform';
import { DEBOUNCE_DELAY } from '@/lib/constants';

export interface UseSummarizationReturn {
  summary: string;
  isSummarizing: boolean;
  triggerSummarize: (text: string) => void;
  /** Clear the summary, cancel any pending debounce, and forget the last text. */
  clearSummary: () => void;
}

// ---------------------------------------------------------------------
// Summarization hook
// ---------------------------------------------------------------------
export function useSummarization(): UseSummarizationReturn {
  const [summary, setSummary] = useState('');
  const [isSummarizing, setIsSummarizing] = useState(false);

  const lastSummarizedTextRef = useRef('');
  const summarizeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped by clearSummary so a summarize() that resolves AFTER the clear
  // cannot resurrect the old summary (2026-12-18 scan).
  const summarizeSeqRef = useRef(0);

  // Platform adapter
  const platform = getPlatform();

  // ---------------------------------------------------------------------
  // Perform summarization
  // ---------------------------------------------------------------------
  const summarize = useCallback(async (text: string) => {
    if (!text.trim()) return;

    const seq = ++summarizeSeqRef.current;
    setIsSummarizing(true);
    try {
      const result = await platform.summarization.summarize(text);
      if (summarizeSeqRef.current === seq) setSummary(result);
    } catch (err) {
      console.error('Summarization error:', err);
    } finally {
      if (summarizeSeqRef.current === seq) setIsSummarizing(false);
    }
  }, [platform]);

  // ---------------------------------------------------------------------
  // Trigger summarize with debounce
  // ---------------------------------------------------------------------
  const triggerSummarize = useCallback((text: string) => {
    // Don't summarize while recording
    // Don't summarize empty text
    if (!text.trim()) return;

    // Skip if text hasn't changed
    if (text === lastSummarizedTextRef.current) return;

    // Clear existing debounce
    if (summarizeDebounceRef.current) {
      clearTimeout(summarizeDebounceRef.current);
    }

    // Debounce summarization
    summarizeDebounceRef.current = setTimeout(() => {
      lastSummarizedTextRef.current = text;
      summarize(text);
    }, DEBOUNCE_DELAY.summarization);
  }, [summarize]);

  // Clear the summary and forget the last summarized text, so the SAME
  // text can be summarized again after a reset (2026-12-18 scan: clearing
  // the transcript left the old summary on screen forever).
  const clearSummary = useCallback(() => {
    if (summarizeDebounceRef.current) {
      clearTimeout(summarizeDebounceRef.current);
      summarizeDebounceRef.current = null;
    }
    summarizeSeqRef.current += 1; // invalidate any in-flight summarize()
    lastSummarizedTextRef.current = '';
    setSummary('');
    setIsSummarizing(false);
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (summarizeDebounceRef.current) {
        clearTimeout(summarizeDebounceRef.current);
      }
    };
  }, []);

  return {
    summary,
    isSummarizing,
    triggerSummarize,
    clearSummary,
  };
}