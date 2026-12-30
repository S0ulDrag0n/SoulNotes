// Call-detection preference + payload helpers (desktop only; localStorage
// keeps this a UI preference without touching the audio.cpp / LLM config).

export const CALL_DETECTION_PREF_KEY = 'soulnotes_call_detection';
export const CALL_DETECTION_CHANGED_EVENT = 'soulnotes-call-detection-changed';

/** Call detection defaults ON (prompt only — nothing records without a click). */
export function isCallDetectionEnabled(): boolean {
  try {
    return typeof localStorage === 'undefined' || localStorage.getItem(CALL_DETECTION_PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setCallDetectionEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CALL_DETECTION_PREF_KEY, enabled ? '1' : '0');
    }
  } catch {
    // storage unavailable — preference lasts this session
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CALL_DETECTION_CHANGED_EVENT, { detail: enabled }));
  }
}

/** Normalize a `call-activity` event payload into a sorted list of app names. */
export function normalizeDetectedApps(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const apps: string[] = [];
  for (const entry of input) {
    if (typeof entry !== 'string') continue;
    const name = entry.trim();
    if (name && !apps.some((existing) => existing.toLowerCase() === name.toLowerCase())) {
      apps.push(name);
    }
  }
  return apps.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())).slice(0, 5);
}
