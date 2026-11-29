// ---------------------------------------------------------------------------
// STT realtime retry helpers (pure — unit-testable)
// ---------------------------------------------------------------------------
import { WEBSOCKET_CONFIG } from '@/lib/constants';

/**
 * Exponential backoff for the mid-capture reconnect loop, capped so a
 * long outage keeps probing at a modest pace: capture stays in a degraded
 * state and recovers on its own instead of being silently killed.
 */
export function nextRetryDelayMs(attempt: number): number {
  const safeAttempt = Math.max(1, attempt);
  const raw = WEBSOCKET_CONFIG.retryDelay * 2 ** (safeAttempt - 1);
  return Math.min(raw, WEBSOCKET_CONFIG.maxRetryDelay);
}

/**
 * How long to wait before reporting another client-side STT error to
 * /api/stt/health (keeps the POST channel quiet during backoff loops).
 */
export const STT_ERROR_REPORT_THROTTLE_MS = 5000;
