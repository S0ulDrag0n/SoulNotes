// ---------------------------------------------------------------------------
// Client-side health reporting — capture pipeline → /api/stt/health
// ---------------------------------------------------------------------------
// Fire-and-forget: a health POST must never block or fail live capture.
// `target` names which endpoint the pipeline is running on ('primary' or the
// failover 'fallback') so the health surface attributes events correctly.
// ---------------------------------------------------------------------------

import { API_ROUTES } from '@/lib/constants';
import type { SttEndpointSource } from '@/lib/stt/failover';
import { AUDIO_CPP_BACKEND, probeAudioCppHealth } from './audiocpp';
import {
  mapHealthStatus,
  STT_HEALTH_PROBE_TTL_MS,
  type SttHealthStatus,
} from './health';
import type { SttProbeResult } from './types';

interface SttEventBody {
  kind: 'error' | 'recovered';
  message?: string;
  backend?: string;
  /** Which endpoint this event describes (default: primary). */
  target?: SttEndpointSource;
}

export async function reportSttEvent(body: SttEventBody): Promise<boolean> {
  try {
    // Web: the server-side health route owns probing + the event store. On the
    // desktop static export this route 404s, so the badge instead calls
    // probeDesktopSttHealth() below (client probe) and `reportSttEvent` stays a
    // harmless fail-silent no-op there (fetch throws → false).
    const response = await fetch(API_ROUTES.sttHealth, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return response.ok;
  } catch {
    // Never let health reporting interfere with capture.
    return false;
  }
}

// ---------------------------------------------------------------------------
// Desktop shallow health probe (static export — no /api/stt/health route)
// ---------------------------------------------------------------------------
// The badge on desktop can't poll a server route that doesn't exist, so it
// runs the SAME pure probe the server uses — but ALWAYS shallow
// (`deep: false`): the audio.cpp model holds a single inference lock, and a
// deep probe would grab it and block real sessions for up to 10 min. Busy is
// therefore NEVER derivable client-side (it needs an inference round-trip);
// we only ever assert reachability + pin presence:
//   GET /health 200 + pin in /v1/models  → ok
//   unreachable                          → down
//   /health ok but pin missing           → degraded
//   401/403                              → degraded + actionable token detail
// The origin fetch is the plugin-http companion (transport seam), so on the
// webview these requests bypass the CORS the LAN host would otherwise deny.
// ---------------------------------------------------------------------------

export interface DesktopSttHealth {
  status: SttHealthStatus;
  detail: string;
  lastError: { message: string; at: number; source: 'probe' | 'client' } | null;
  backend: string;
  backendLabel: string;
  backendKnown: boolean;
  backendWarning: string | null;
  model: string;
  probedAt: string | null;
  probe: {
    reachable: boolean;
    loadable: boolean;
    inferenceOk: boolean | null;
    error: string | null;
    detail: string | null;
  } | null;
}

interface DesktopProbeCache {
  key: string;
  at: number;
  value: DesktopSttHealth;
}

let desktopProbeCache: DesktopProbeCache | null = null;
let desktopProbeInflight: Promise<DesktopSttHealth> | null = null;
let desktopProbeInflightKey: string | null = null;

/** Test helper: drop the cached desktop probe (mirror of resetHealthStore). */
export function resetDesktopHealthProbeCache(): void {
  desktopProbeCache = null;
  desktopProbeInflight = null;
  desktopProbeInflightKey = null;
}

/**
 * Run (or reuse a fresh cached) SHALLOW desktop health probe and map it to a
 * badge-ready status. Never fires deep inference. `fetchImpl` defaults to the
 * seam's origin fetch (via probeAudioCppHealth) and is injectable for tests.
 */
export async function probeDesktopSttHealth(input: {
  baseUrl: string;
  model: string;
  apiToken?: string;
  now?: number;
}): Promise<DesktopSttHealth> {
  const now = input.now ?? Date.now();
  const key = `${input.baseUrl}|${input.model}|${input.apiToken ? 'auth' : 'anon'}`;

  // Fresh cache hit within TTL (mirrors the server route's cache posture).
  if (desktopProbeCache && desktopProbeCache.key === key && now - desktopProbeCache.at < STT_HEALTH_PROBE_TTL_MS) {
    return desktopProbeCache.value;
  }
  // Collapse concurrent identical probes onto one request.
  if (desktopProbeInflight && desktopProbeInflightKey === key) {
    return desktopProbeInflight;
  }

  const run = (async (): Promise<DesktopSttHealth> => {
    let probe: SttProbeResult;
    const probeAt = Date.now();
    try {
      probe = await probeAudioCppHealth({
        baseUrl: input.baseUrl,
        model: input.model,
        ...(input.apiToken ? { apiToken: input.apiToken } : {}),
        deep: false, // desktop NEVER deep-probes (single inference lock)
      });
    } catch (err) {
      // probeAudioCppHealth already guards reachability, but a thrown transport
      // error is still an unreachable server as far as the badge is concerned.
      probe = {
        reachable: false,
        loadable: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    const mapped = mapHealthStatus({ probe, probeAt, reported: null, now: probeAt });
    const value: DesktopSttHealth = {
      status: mapped.status,
      detail: mapped.detail,
      lastError: mapped.lastError,
      backend: AUDIO_CPP_BACKEND.id,
      backendLabel: AUDIO_CPP_BACKEND.label,
      backendKnown: true,
      backendWarning: null,
      model: input.model,
      probedAt: new Date(probeAt).toISOString(),
      probe: {
        reachable: probe.reachable,
        loadable: probe.loadable,
        inferenceOk: probe.inferenceOk ?? null,
        error: probe.error ?? null,
        detail: probe.detail ?? null,
      },
    };
    // Cache good/degraded results, but never cache a "down" probe: the next
    // refresh should retry immediately instead of showing STT down until TTL.
    if (value.status !== 'down') {
      desktopProbeCache = { key, at: probeAt, value };
    } else if (desktopProbeCache?.key === key) {
      desktopProbeCache = null;
    }
    return value;
  })();

  desktopProbeInflight = run;
  desktopProbeInflightKey = key;
  try {
    return await run;
  } finally {
    if (desktopProbeInflight === run) {
      desktopProbeInflight = null;
      desktopProbeInflightKey = null;
    }
  }
}
