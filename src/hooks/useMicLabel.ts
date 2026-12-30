// "This is me": the name shown for lines captured from the user's microphone.
// Persisted in localStorage; resolved at render time so changing it relabels
// every transcript, history entry, Markdown export, and saved transcript.

import { useCallback, useEffect, useState } from 'react';

export const MIC_LABEL_PREF_KEY = 'soulnotes_mic_label';

const listeners = new Set<(value: string) => void>();

export function readMicLabel(): string {
  try {
    return typeof localStorage === 'undefined' ? '' : (localStorage.getItem(MIC_LABEL_PREF_KEY) ?? '').trim();
  } catch {
    return '';
  }
}

export function writeMicLabel(name: string): string {
  const trimmed = name.trim();
  try {
    if (typeof localStorage !== 'undefined') {
      if (trimmed) localStorage.setItem(MIC_LABEL_PREF_KEY, trimmed);
      else localStorage.removeItem(MIC_LABEL_PREF_KEY);
    }
  } catch {
    // storage unavailable — still update this session's listeners
  }
  listeners.forEach((listener) => listener(trimmed));
  return trimmed;
}

export function useMicLabel() {
  const [micLabel, setMicLabelState] = useState('');

  useEffect(() => {
    setMicLabelState(readMicLabel());
    const listener = (value: string) => setMicLabelState(value);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const setMicLabel = useCallback((name: string) => {
    setMicLabelState(writeMicLabel(name));
  }, []);

  return { micLabel, setMicLabel };
}
