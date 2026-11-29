// ---------------------------------------------------------------------------
// STT health mapping — pure functions for the /api/stt/health route
// ---------------------------------------------------------------------------
// Combines a backend probe result with events the live capture pipeline
// POSTs (transient WS failures / recovery) into one health status the UI
// badge can render. Kept dependency-free so unit tests cover the mapping
// matrix directly.
// ---------------------------------------------------------------------------

import type { SttProbeResult } from './types';

export type SttHealthStatus = 'ok' | 'degraded' | 'down' | 'unknown';

export type SttReportedEventKind = 'error' | 'recovered';

/** An event the capture pipeline POSTed to the health route. */
export interface ReportedSttEvent {
  kind: SttReportedEventKind;
  message?: string;
  at: number;
}

export interface MappedSttHealth {
  status: SttHealthStatus;
  /** One-line human explanation for the badge tooltip. */
  detail: string;
  /** Most recent failure we know about, whatever its age. */
  lastError: { message: string; at: number; source: 'probe' | 'client' } | null;
}

const RECOVER_DETAIL = 'Realtime connection re-established after a transient failure.';

/**
 * Map (backend probe, client-reported event) → badge status.
 *
 * Rules:
 * - A deep/shallow probe always wins when it is recent evidence.
 * - Probe unreachable → 'down' (STT server itself).
 * - Probe reachable but model not loadable → 'degraded'.
 * - Client-reported error newer than the probe → 'degraded' (the realtime
 *   transport is broken even if a probe says the server is fine).
 * - Client-reported recovery newer than the probe → 'ok' (a successful
 *   realtime connection proves both reachability and model loadability).
 * - No evidence at all → 'unknown'.
 */
export function mapHealthStatus(input: {
  probe: SttProbeResult | null;
  probeAt: number | null;
  reported: ReportedSttEvent | null;
  now: number;
}): MappedSttHealth {
  const { probe, probeAt, reported, now } = input;

  const lastErrorFromReported = (event: ReportedSttEvent) => ({
    message: event.message ?? 'Unknown STT error reported by the capture pipeline',
    at: event.at,
    source: 'client' as const,
  });

  // --- No probe evidence: rely on client-reported events --------------------
  if (!probe || probeAt === null) {
    if (reported) {
      if (reported.kind === 'recovered') {
        return { status: 'ok', detail: RECOVER_DETAIL, lastError: null };
      }
      return {
        status: 'degraded',
        detail: lastErrorFromReported(reported).message,
        lastError: lastErrorFromReported(reported),
      };
    }
    return { status: 'unknown', detail: 'STT health has not been probed yet.', lastError: null };
  }

  const probeAgeMs = Math.max(0, now - probeAt);
  const errorSeen = probe.error ?? (!probe.reachable ? 'STT server unreachable' : undefined);
  const clientErrorNewer = reported && reported.kind === 'error' && reported.at > probeAt;
  const clientRecoveredNewer = reported && reported.kind === 'recovered' && reported.at > probeAt;

  let status: SttHealthStatus;
  let detail: string;

  if (!probe.reachable) {
    status = 'down';
    detail = errorSeen ?? 'STT server unreachable.';
  } else if (!probe.loadable) {
    status = reported && reported.kind === 'recovered' && reported.at > probeAt - probeAgeMs && clientRecoveredNewer
      ? 'ok'
      : 'degraded';
    detail = errorSeen ?? 'STT model could not be loaded.';
    if (clientRecoveredNewer && status === 'ok') detail = RECOVER_DETAIL;
  } else if (clientErrorNewer) {
    status = 'degraded';
    detail = lastErrorFromReported(reported).message;
  } else {
    status = 'ok';
    detail = probe.detail ?? 'STT model reachable and loadable.';
  }

  const lastError = errorSeen
    ? { message: errorSeen, at: probeAt, source: 'probe' as const }
    : reported && reported.kind === 'error'
      ? lastErrorFromReported(reported)
      : null;

  return { status, detail, lastError };
}

/** Probe-cache TTL for /api/stt/health GET polling. */
export const STT_HEALTH_PROBE_TTL_MS = 15_000;
