// /api/stt/health — real transcription (STT) state for the UI badge.
//
// GET  → runs (or replays a cached) backend probe for the primary endpoint,
//        and for the configured CPU fallback endpoint when the
//        GPU-contention fallback posture (stt_fallback_*) is active.
//        Merged with the last event the capture pipeline POSTed on each
//        target ("last error" / recovery), so the badge reflects live state
//        between probes.
// POST → the capture pipeline reports a transient realtime failure or a
//        recovery, optionally naming the endpoint it runs on
//        (`target: "primary" | "fallback"`).
//
// Query params: ?deep=0 runs the shallow (registry-only) probe;
//               ?refresh=1 forces a probe past the cache TTL.

export const runtime = 'nodejs';

import { selectSttBackend, mapHealthStatus, inflightSttCount } from '@/lib/stt';
import type { SttBackend, SttProbeResult } from '@/lib/stt';
import { resolveSttRuntimeConfig } from '@/lib/stt/runtime-config';
import type { SttEndpointSource } from '@/lib/stt/failover';
import type { SttHealthStatus } from '@/lib/stt/health';
import {
  getProbeCache,
  getReportedSttEvent,
  isProbeCacheFresh,
  probeCacheKey,
  recordSttClientEvent,
  setProbeCache,
} from '@/lib/stt/health-store';

interface ProbeBlock {
  reachable: boolean;
  loadable: boolean;
  inferenceOk: boolean | null;
  deep: boolean;
  error: string | null;
  detail: string | null;
  availableModels: string[] | null;
}

function toProbeBlock(probeResult: SttProbeResult, deep: boolean): ProbeBlock {
  return {
    reachable: probeResult.reachable,
    loadable: probeResult.loadable,
    inferenceOk: probeResult.inferenceOk ?? null,
    deep,
    error: probeResult.error ?? null,
    detail: probeResult.detail ?? null,
    availableModels: probeResult.availableModels ?? null,
  };
}

/** Probe one endpoint (primary or fallback), honoring the per-endpoint cache. */
async function runCachedProbe(input: {
  backend: SttBackend;
  baseUrl: string;
  model: string;
  deep: boolean;
  forceRefresh: boolean;
  now: number;
  apiToken?: string | null;
}): Promise<{ result: SttProbeResult; at: number }> {
  const key = probeCacheKey(input.baseUrl, input.model, input.deep);
  const cached = getProbeCache(key);
  if (!input.forceRefresh && cached && isProbeCacheFresh(key, input.now)) {
    return { result: cached.result, at: cached.at };
  }

  let probeResult: SttProbeResult;
  try {
    probeResult = await input.backend.checkHealth({
      baseUrl: input.baseUrl,
      model: input.model,
      deep: input.deep,
      ...(input.apiToken ? { apiToken: input.apiToken } : {}),
    });
  } catch (error) {
    probeResult = {
      reachable: false,
      loadable: false,
      error: `Health probe crashed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  setProbeCache(key, {
    baseUrl: input.baseUrl,
    model: input.model,
    deep: input.deep,
    result: probeResult,
    at: input.now,
  });
  return { result: probeResult, at: input.now };
}

interface FallbackHealthBlock {
  configured: boolean;
  enabled: boolean;
  backend: string | null;
  backendLabel: string | null;
  baseUrl: string | null;
  model: string | null;
  /** Set when the fallback is configured but inactive (unknown id / flag off). */
  warning: string | null;
  status: SttHealthStatus | null;
  detail: string | null;
  lastError: { message: string; at: number; source: 'probe' | 'client' } | null;
  probedAt: string | null;
  probe: ProbeBlock | null;
}

export async function GET(request: Request) {
  const runtime = resolveSttRuntimeConfig();
  const selection = selectSttBackend(runtime.backendId);

  const params = new URL(request.url).searchParams;
  // Deep probes grab audio.cpp's single per-model inference lock. While the
  // transcribe relay has a batch in flight (live capture mid-utterance) we
  // stay shallow so the badge never contends with (or 503-bounces) a session.
  const deep = params.get('deep') !== '0' && inflightSttCount() === 0;
  const forceRefresh = params.get('refresh') === '1';
  const now = Date.now();

  // Fallback posture: when a sidecar is configured (and the flag is on and
  // the backend id resolves), probe it too — the badge shows whether the
  // failover target is actually usable while the primary is degraded. Both
  // probes run concurrently: a deep probe is bounded by a 5s registry call
  // + 20s inference, so serial probing would double the worst-case badge
  // latency.
  const fbConfig = runtime.fallback;
  const fbSelection = fbConfig ? selectSttBackend(fbConfig.backendId) : null;
  const fbActive = Boolean(fbConfig && fbSelection && fbConfig.enabled && !fbSelection.warning);
  const fbProbePromise: Promise<{ result: SttProbeResult; at: number } | null> =
    fbConfig && fbSelection && fbActive
      ? runCachedProbe({
          backend: fbSelection.backend,
          baseUrl: fbConfig.baseUrl,
          model: fbConfig.model,
          deep,
          forceRefresh,
          now,
          apiToken: runtime.apiToken,
        })
      : Promise.resolve(null);

  const [primary, fbProbe] = await Promise.all([
    runCachedProbe({
      backend: selection.backend,
      baseUrl: runtime.baseUrl,
      model: runtime.model,
      deep,
      forceRefresh,
      now,
      apiToken: runtime.apiToken,
    }),
    fbProbePromise,
  ]);

  const mapped = mapHealthStatus({
    probe: primary.result,
    probeAt: primary.at,
    reported: getReportedSttEvent('primary'),
    now,
  });

  let fallback: FallbackHealthBlock;

  if (fbConfig && fbSelection) {
    if (fbActive && fbProbe) {
      const fbMapped = mapHealthStatus({
        probe: fbProbe.result,
        probeAt: fbProbe.at,
        reported: getReportedSttEvent('fallback'),
        now,
      });
      fallback = {
        configured: true,
        enabled: true,
        backend: fbSelection.resolvedId,
        backendLabel: fbSelection.backend.label,
        baseUrl: fbConfig.baseUrl,
        model: fbConfig.model,
        warning: null,
        status: fbMapped.status,
        detail: fbMapped.detail,
        lastError: fbMapped.lastError,
        probedAt: new Date(fbProbe.at).toISOString(),
        probe: toProbeBlock(fbProbe.result, deep),
      };
    } else {
      const flagWarning = fbConfig.enabled
        ? null
        : 'Fallback posture is present but stt_fallback_on_gpu_failure is off.';
      fallback = {
        configured: true,
        enabled: false,
        backend: fbConfig.backendId,
        backendLabel: fbSelection.backend.label,
        baseUrl: fbConfig.baseUrl,
        model: fbConfig.model,
        warning: fbSelection.warning ?? flagWarning,
        status: null,
        detail: 'Configured fallback is not active.',
        lastError: null,
        probedAt: null,
        probe: null,
      };
    }
  } else {
    fallback = {
      configured: false,
      enabled: false,
      backend: null,
      backendLabel: null,
      baseUrl: null,
      model: null,
      warning: null,
      status: null,
      detail: 'No fallback STT server configured (set stt_fallback_base_url).',
      lastError: null,
      probedAt: null,
      probe: null,
    };
  }

  return Response.json({
    status: mapped.status,
    detail: mapped.detail,
    lastError: mapped.lastError,
    backend: selection.resolvedId,
    backendLabel: selection.backend.label,
    requestedBackend: runtime.backendId || selection.resolvedId,
    backendKnown: !selection.warning,
    backendWarning: selection.warning ?? null,
    model: runtime.model,
    baseUrl: runtime.baseUrl,
    probedAt: primary.at ? new Date(primary.at).toISOString() : null,
    probe: toProbeBlock(primary.result, deep),
    fallback,
  });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ recorded: false, error: 'Body must be JSON' }, { status: 400 });
  }

  const { kind, message, backend, target } = (body ?? {}) as {
    kind?: unknown;
    message?: unknown;
    backend?: unknown;
    target?: unknown;
  };

  if (kind !== 'error' && kind !== 'recovered') {
    return Response.json({ recorded: false, error: 'kind must be "error" or "recovered"' }, { status: 400 });
  }
  if (kind === 'error' && (typeof message !== 'string' || !message.trim())) {
    return Response.json({ recorded: false, error: 'error events require a non-empty message' }, { status: 400 });
  }
  if (target !== undefined && target !== 'primary' && target !== 'fallback') {
    return Response.json(
      { recorded: false, error: 'target must be "primary" or "fallback"' },
      { status: 400 },
    );
  }

  const targetKey: SttEndpointSource = target === 'fallback' ? 'fallback' : 'primary';
  const recorded = recordSttClientEvent({
    kind,
    message: typeof message === 'string' ? message.trim().slice(0, 500) : undefined,
    target: targetKey,
  });

  return Response.json({
    recorded: true,
    status: kind === 'recovered' ? ('ok' as const) : ('degraded' as const),
    target: targetKey,
    reported: { kind: recorded.kind, message: recorded.message ?? null, at: new Date(recorded.at).toISOString() },
    backend: typeof backend === 'string' && backend.trim() ? backend.trim() : null,
  });
}
