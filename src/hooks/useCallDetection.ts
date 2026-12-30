// Desktop-only call detection: listens for the Rust call detector's
// `call-activity` events (apps currently using a microphone) and exposes a
// prompt-ready app list. Never captures audio itself.

import { useCallback, useEffect, useState } from 'react';
import { isDesktopMode } from '@/utils/platform';
import {
  CALL_DETECTION_CHANGED_EVENT,
  isCallDetectionEnabled,
  normalizeDetectedApps,
} from '@/lib/call-detection';

export interface CallDetectionState {
  /** Apps using the microphone that should show the "start recording?" prompt. */
  apps: string[];
  dismiss: () => void;
  enabled: boolean;
}

export function useCallDetection(isRecording: boolean): CallDetectionState {
  const [enabled, setEnabled] = useState(true);
  const [apps, setApps] = useState<string[]>([]);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  useEffect(() => {
    setEnabled(isCallDetectionEnabled());
    const onChange = () => setEnabled(isCallDetectionEnabled());
    window.addEventListener(CALL_DETECTION_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CALL_DETECTION_CHANGED_EVENT, onChange);
  }, []);

  useEffect(() => {
    if (!enabled || !isDesktopMode()) {
      setApps([]);
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        if (disposed) return;
        unlisten = await listen<{ apps?: unknown }>('call-activity', (event) => {
          const next = normalizeDetectedApps(event.payload?.apps);
          setApps(next);
          if (next.length === 0) setDismissedKey(null);
        });
        if (disposed) {
          unlisten();
          unlisten = undefined;
        }
      } catch {
        // Not running inside the Tauri shell (or event API unavailable).
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [enabled]);

  const dismiss = useCallback(() => {
    setDismissedKey(apps.join('|'));
  }, [apps]);

  const visible =
    enabled && !isRecording && apps.length > 0 && apps.join('|') !== dismissedKey ? apps : [];

  return { apps: visible, dismiss, enabled };
}
