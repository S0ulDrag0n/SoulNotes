// /api/stt/health — real transcription (STT) state for the UI badge.
//
// GET  → runs (or replays a cached) backend probe: is the STT server
//        reachable, is the pinned model loadable, and (deep probe) does STT
//        inference actually answer. Merged with the last event the capture
//        pipeline POSTed ("last error" / recovery).
// POST → the capture pipeline reports a transient realtime failure or a
//        recovery, so the badge reflects live state between probes.
//
// Query params: ?deep=0 runs the shallow (registry-only) probe;
//               ?refresh=1 forces a probe past the cache TTL.

export const runtime = 'nodejs';

import { loadConfig } from '@/lib/load-config';
import {
  DEFAULT_REALTIME_CONFIG,
  DEFAULT_LANGUAGE_SETTINGS,
} from '@/lib/constants';
import { DEFAULT_STT_BACKEND_ID, selectSttBackend, mapHealthStatus } from '@/lib/stt';
import type { SttProbeResult } from '@/lib/stt';
import { getProbeCache, getReportedSttEvent, isProbeCacheFresh, recordSttClientEvent, setProbeCache } from '@/lib/stt/health-store';

/** Resolve the effective STT settings: env → config.yml (+config.local.yml) → default. */
function resolveSttRuntimeConfig() {
  const fileConfig = loadConfig();
  return {
    backendId: process.env.STT_BACKEND ?? fileConfig.stt_backend ?? DEFAULT_STT_BACKEND_ID,
    baseUrl: process.env.SPEACHES_BASE_URL
      ?? fileConfig.speaches_base_url
      ?? DEFAULT_REALTIME_CONFIG.baseUrl,
    model: process.env.SPEACHES_TRANSCRIBE_MODEL
      ?? fileConfig.speaches_transcribe_model
      ?? DEFAULT_REALTIME_CONFIG.transcribeModel,
    language: process.env.SPEACHES_TRANSCRIBE_LANGUAGE
      ?? fileConfig.speaches_transcribe_language
      ?? DEFAULT_LANGUAGE_SETTINGS.realtime,
  };
}

export async function GET(request: Request) {
  const { backendId, baseUrl, model } = resolveSttRuntimeConfig();
  const selection = selectSttBackend(backendId);

  const params = new URL(request.url).searchParams;
  const deep = params.get('deep') !== '0';
  const forceRefresh = params.get('refresh') === '1';
  const now = Date.now();

  // Probe cache keeps UI polling from hammering the STT server; it is keyed
  // to the resolved settings so config/env changes take effect immediately.
  let probeResult: SttProbeResult;
  let probedAt: number;
  const cached = getProbeCache();
  if (!forceRefresh && cached && isProbeCacheFresh(baseUrl, model, deep, now)) {
    probeResult = cached.result;
    probedAt = cached.at;
  } else {
    probedAt = now;
    try {
      probeResult = await selection.backend.checkHealth({ baseUrl, model, deep });
    } catch (error) {
      probeResult = {
        reachable: false,
        loadable: false,
        error: `Health probe crashed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    setProbeCache({ baseUrl, model, deep, result: probeResult, at: now });
  }

  const mapped = mapHealthStatus({
    probe: probeResult,
    probeAt: probedAt,
    reported: getReportedSttEvent(),
    now,
  });

  return Response.json({
    status: mapped.status,
    detail: mapped.detail,
    lastError: mapped.lastError,
    backend: selection.resolvedId,
    backendLabel: selection.backend.label,
    requestedBackend: backendId || selection.resolvedId,
    backendKnown: !selection.warning,
    backendWarning: selection.warning ?? null,
    model,
    baseUrl,
    probedAt: probedAt ? new Date(probedAt).toISOString() : null,
    probe: {
      reachable: probeResult.reachable,
      loadable: probeResult.loadable,
      inferenceOk: probeResult.inferenceOk ?? null,
      deep,
      error: probeResult.error ?? null,
      detail: probeResult.detail ?? null,
      availableModels: probeResult.availableModels ?? null,
    },
  });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ recorded: false, error: 'Body must be JSON' }, { status: 400 });
  }

  const { kind, message, backend } = (body ?? {}) as {
    kind?: unknown;
    message?: unknown;
    backend?: unknown;
  };

  if (kind !== 'error' && kind !== 'recovered') {
    return Response.json({ recorded: false, error: 'kind must be "error" or "recovered"' }, { status: 400 });
  }
  if (kind === 'error' && (typeof message !== 'string' || !message.trim())) {
    return Response.json({ recorded: false, error: 'error events require a non-empty message' }, { status: 400 });
  }

  const recorded = recordSttClientEvent({
    kind,
    message: typeof message === 'string' ? message.trim().slice(0, 500) : undefined,
  });

  return Response.json({
    recorded: true,
    status: kind === 'recovered' ? ('ok' as const) : ('degraded' as const),
    reported: { kind: recorded.kind, message: recorded.message ?? null, at: new Date(recorded.at).toISOString() },
    backend: typeof backend === 'string' && backend.trim() ? backend.trim() : null,
  });
}
