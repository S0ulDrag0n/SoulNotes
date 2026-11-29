// ---------------------------------------------------------------------------
// Server-side health route state (module singleton, in-process)
// ---------------------------------------------------------------------------
// The /api/stt/health route stores its last probe results here so UI polling
// doesn't hammer the STT servers, plus the last event the capture pipeline
// POSTed (transient realtime failures / recovery) so the badge can surface
// "last error" between probes. Probe results are keyed per endpoint setting
// (primary + fallback each keep their own cache slot); client events are
// kept per endpoint target ('primary' | 'fallback').
// ---------------------------------------------------------------------------

import { STT_HEALTH_PROBE_TTL_MS, type ReportedSttEvent } from './health';
import type { SttEndpointSource } from './failover';
import type { SttProbeResult } from './types';

export { STT_HEALTH_PROBE_TTL_MS };

interface ProbeCache {
  baseUrl: string;
  model: string;
  deep: boolean;
  result: SttProbeResult;
  at: number;
}

const MAX_PROBE_CACHE_ENTRIES = 8;

/** Key one endpoint's probe cache slot by its resolved settings. */
export function probeCacheKey(baseUrl: string, model: string, deep: boolean): string {
  return `${baseUrl}|${model}|${deep ? 'deep' : 'shallow'}`;
}

const probeCaches = new Map<string, ProbeCache>();

const reportedEvents: Record<SttEndpointSource, ReportedSttEvent | null> = {
  primary: null,
  fallback: null,
};

/** Record an event from the capture pipeline (target: which endpoint it runs on). */
export function recordSttClientEvent(input: {
  kind: ReportedSttEvent['kind'];
  message?: string;
  now?: number;
  target?: SttEndpointSource;
}): ReportedSttEvent {
  const target = input.target ?? 'primary';
  const event: ReportedSttEvent = {
    kind: input.kind,
    message: input.message,
    at: input.now ?? Date.now(),
  };
  reportedEvents[target] = event;
  return event;
}

export function getReportedSttEvent(target: SttEndpointSource = 'primary'): ReportedSttEvent | null {
  return reportedEvents[target];
}

/** Cached probe result for one endpoint's settings key. */
export function getProbeCache(key: string): ProbeCache | null {
  return probeCaches.get(key) ?? null;
}

export function isProbeCacheFresh(key: string, now = Date.now()): boolean {
  const cached = probeCaches.get(key);
  if (!cached) return false;
  return now - cached.at < STT_HEALTH_PROBE_TTL_MS;
}

export function setProbeCache(key: string, cache: ProbeCache): void {
  // Bounded slot count so config churn cannot grow the map unbounded.
  if (!probeCaches.has(key) && probeCaches.size >= MAX_PROBE_CACHE_ENTRIES) {
    const oldest = probeCaches.keys().next().value;
    if (oldest !== undefined) probeCaches.delete(oldest);
  }
  probeCaches.set(key, cache);
}

/** Test helper. */
export function resetHealthStore(): void {
  reportedEvents.primary = null;
  reportedEvents.fallback = null;
  probeCaches.clear();
}
