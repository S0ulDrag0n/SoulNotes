// ---------------------------------------------------------------------------
// Server-side health route state (module singleton, in-process)
// ---------------------------------------------------------------------------
// The /api/stt/health route stores its last probe result here so UI polling
// doesn't hammer the STT server, plus the last event the capture pipeline
// POSTed (transient realtime failures / recovery) so the badge can surface
// "last error" between probes.
// ---------------------------------------------------------------------------

import { STT_HEALTH_PROBE_TTL_MS, type ReportedSttEvent } from './health';
import type { SttProbeResult } from './types';

export { STT_HEALTH_PROBE_TTL_MS };

interface ProbeCache {
  baseUrl: string;
  model: string;
  deep: boolean;
  result: SttProbeResult;
  at: number;
}

let reportedEvent: ReportedSttEvent | null = null;
let probeCache: ProbeCache | null = null;

/** Record an event from the capture pipeline. */
export function recordSttClientEvent(input: {
  kind: ReportedSttEvent['kind'];
  message?: string;
  now?: number;
}): ReportedSttEvent {
  reportedEvent = {
    kind: input.kind,
    message: input.message,
    at: input.now ?? Date.now(),
  };
  return reportedEvent;
}

export function getReportedSttEvent(): ReportedSttEvent | null {
  return reportedEvent;
}

export function getProbeCache(): ProbeCache | null {
  return probeCache;
}

export function isProbeCacheFresh(baseUrl: string, model: string, deep: boolean, now = Date.now()): boolean {
  if (!probeCache) return false;
  if (probeCache.baseUrl !== baseUrl || probeCache.model !== model || probeCache.deep !== deep) return false;
  return now - probeCache.at < STT_HEALTH_PROBE_TTL_MS;
}

export function setProbeCache(cache: ProbeCache): void {
  probeCache = cache;
}

/** Test helper. */
export function resetHealthStore(): void {
  reportedEvent = null;
  probeCache = null;
}
