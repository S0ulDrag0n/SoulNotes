// Elapsed-time timer for an active recording. Ticks while recording, resets
// to 0 when recording stops, and formats as mm:ss (h:mm:ss past an hour).

import { useEffect, useRef, useState } from 'react';

export function formatRecordingDuration(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function useRecordingTimer(isRecording: boolean): number {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isRecording) {
      startedAtRef.current = null;
      setElapsedSeconds(0);
      return;
    }
    const startedAt = Date.now();
    startedAtRef.current = startedAt;
    setElapsedSeconds(0);
    const update = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    };
    // 500ms cadence keeps the displayed seconds from lagging a full tick.
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  }, [isRecording]);

  return elapsedSeconds;
}
