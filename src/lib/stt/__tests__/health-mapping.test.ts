// ---------------------------------------------------------------------------
// Health mapping + probe result matrix tests
// ---------------------------------------------------------------------------
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mapHealthStatus, STT_HEALTH_PROBE_TTL_MS, type ReportedSttEvent } from '../health';
import { probeAudioCppHealth } from '../audiocpp';
import {
  recordSttClientEvent,
  getReportedSttEvent,
  getProbeCache,
  isProbeCacheFresh,
  probeCacheKey,
  setProbeCache,
  resetHealthStore,
} from '../health-store';
import type { SttProbeResult } from '../types';

const NOW = 1_700_000_000_000;

function reported(kind: ReportedSttEvent['kind'], atOffsetMs: number, message?: string): ReportedSttEvent {
  return { kind, message, at: NOW + atOffsetMs };
}

describe('mapHealthStatus (probe + client events → badge status)', () => {
  it('starts unknown with no evidence at all', () => {
    const mapped = mapHealthStatus({ probe: null, probeAt: null, reported: null, now: NOW });
    expect(mapped.status).toBe('unknown');
    expect(mapped.lastError).toBeNull();
  });

  it('degrades on a client error before any probe ran', () => {
    const mapped = mapHealthStatus({
      probe: null,
      probeAt: null,
      reported: reported('error', 0, 'websocket closed'),
      now: NOW,
    });
    expect(mapped.status).toBe('degraded');
    expect(mapped.lastError).toEqual({ message: 'websocket closed', at: NOW, source: 'client' });
  });

  it('reports ok when a recovery arrives before any probe (realtime connection proves loadability)', () => {
    const mapped = mapHealthStatus({
      probe: null,
      probeAt: null,
      reported: reported('recovered', 0),
      now: NOW,
    });
    expect(mapped.status).toBe('ok');
  });

  it('maps an unreachable server to down', () => {
    const probe: SttProbeResult = { reachable: false, loadable: false, error: 'connection refused' };
    const mapped = mapHealthStatus({ probe, probeAt: NOW, reported: null, now: NOW });
    expect(mapped.status).toBe('down');
    expect(mapped.detail).toBe('connection refused');
    expect(mapped.lastError?.source).toBe('probe');
  });

  it('degrades when the server is reachable but the model is not loadable', () => {
    const probe: SttProbeResult = {
      reachable: true,
      loadable: false,
      error: 'STT inference probe failed: POST /v1/audio/transcriptions → 500',
    };
    const mapped = mapHealthStatus({ probe, probeAt: NOW, reported: null, now: NOW });
    expect(mapped.status).toBe('degraded');
    expect(mapped.lastError?.message).toContain('500');
  });

  it('maps a healthy deep probe to ok', () => {
    const probe: SttProbeResult = {
      reachable: true,
      loadable: true,
      inferenceOk: true,
      detail: 'STT inference probe passed in 210ms.',
    };
    const mapped = mapHealthStatus({ probe, probeAt: NOW, reported: null, now: NOW });
    expect(mapped.status).toBe('ok');
    expect(mapped.detail).toContain('210ms');
  });

  it('degrades when fresh transport errors arrive after a healthy probe', () => {
    const probe = { reachable: true, loadable: true, detail: 'probe ok' } as SttProbeResult;
    const mapped = mapHealthStatus({
      probe,
      probeAt: NOW,
      reported: reported('error', +100, 'Realtime WebSocket error'),
      now: NOW + 200,
    });
    expect(mapped.status).toBe('degraded');
    expect(mapped.lastError).toEqual({
      message: 'Realtime WebSocket error',
      at: NOW + 100,
      source: 'client',
    });
  });

  it('stays ok when the last client error predates the probe (stale evidence)', () => {
    const probe = { reachable: true, loadable: true, detail: 'probe ok' } as SttProbeResult;
    const mapped = mapHealthStatus({
      probe,
      probeAt: NOW,
      reported: reported('error', -100, 'old failure'),
      now: NOW,
    });
    expect(mapped.status).toBe('ok');
    expect(mapped.lastError).toEqual({ message: 'old failure', at: NOW - 100, source: 'client' });
    expect(mapped.detail).toBe('probe ok');
  });

  it('recovers when a recovery event is newer than the probe', () => {
    const probe = { reachable: true, loadable: true, detail: 'probe ok' } as SttProbeResult;
    const mapped = mapHealthStatus({
      probe,
      probeAt: NOW,
      reported: reported('error', -100, 'old failure'),
      now: NOW,
    });
    expect(mapped.status).toBe('ok');
  });

  it('still shows ok when recovery follows a loadable:false probe (client reconnected successfully)', () => {
    const probe: SttProbeResult = { reachable: true, loadable: false, error: 'stale probe glitch' };
    const mapped = mapHealthStatus({
      probe,
      probeAt: NOW,
      reported: reported('recovered', +100),
      now: NOW + 200,
    });
    expect(mapped.status).toBe('ok');
  });

  it('keeps the health surface honest about the last error even when ok', () => {
    const probe: SttProbeResult = {
      reachable: true,
      loadable: true,
      inferenceOk: true,
      error: undefined,
      detail: 'ok now',
    };
    const mapped = mapHealthStatus({
      probe,
      probeAt: NOW - 5000,
      reported: reported('error', -1000, 'transient blip'),
      now: NOW,
    });
    expect(mapped.status).toBe('degraded');
    expect(mapped.lastError?.message).toBe('transient blip');

    const staleProbe = mapHealthStatus({
      probe,
      probeAt: NOW,
      reported: reported('error', -2000, 'transient blip'),
      now: NOW,
    });
    expect(staleProbe.status).toBe('ok');
    expect(staleProbe.lastError?.message).toBe('transient blip');
  });
});

describe('health probe cache (health-store)', () => {
  beforeEach(() => {
    resetHealthStore();
  });
  afterEach(() => {
    resetHealthStore();
  });

  it('round-trips recorded client events (the route trims messages before recording)', () => {
    expect(getReportedSttEvent()).toBeNull();

    const recorded = recordSttClientEvent({ kind: 'error', message: 'server 500', now: NOW });
    expect(recorded).toEqual({ kind: 'error', message: 'server 500', at: NOW });
    expect(getReportedSttEvent()).toEqual(recorded);

    const recovered = recordSttClientEvent({ kind: 'recovered', now: NOW + 1 });
    expect(recovered.kind).toBe('recovered');
    expect(getReportedSttEvent()?.kind).toBe('recovered');
  });

  it('keeps client events per endpoint target (primary capture vs failover capture)', () => {
    const primaryError = recordSttClientEvent({
      kind: 'error',
      message: 'primary dropped',
      now: NOW,
      target: 'primary',
    });
    const fallbackRecovered = recordSttClientEvent({
      kind: 'recovered',
      now: NOW + 1,
      target: 'fallback',
    });

    expect(getReportedSttEvent('primary')).toEqual(primaryError);
    expect(getReportedSttEvent('fallback')).toEqual(fallbackRecovered);
    expect(getReportedSttEvent()?.kind).toBe('error'); // default target = primary

    // A recovery on the fallback endpoint must not clear the primary's error.
    recordSttClientEvent({ kind: 'recovered', now: NOW + 2, target: 'fallback' });
    expect(getReportedSttEvent('primary')?.kind).toBe('error');
    expect(getReportedSttEvent('fallback')?.kind).toBe('recovered');
  });

  it('freshness expires after the TTL', () => {
    const probe = { reachable: true, loadable: true } as SttProbeResult;
    const key = probeCacheKey('http://a', 'm', true);
    setProbeCache(key, { baseUrl: 'http://a', model: 'm', deep: true, result: probe, at: NOW });

    expect(getProbeCache(key)?.result).toBe(probe);
    expect(STT_HEALTH_PROBE_TTL_MS).toBe(15_000);
    expect(isProbeCacheFresh(key, NOW + STT_HEALTH_PROBE_TTL_MS - 1)).toBe(true);
    expect(isProbeCacheFresh(key, NOW + STT_HEALTH_PROBE_TTL_MS)).toBe(false);
  });

  it('caches primary and fallback probes in independent slots', () => {
    const keyA = probeCacheKey('http://a', 'm1', true);
    const keyB = probeCacheKey('http://b:10301', 'm2', true);
    setProbeCache(keyA, { baseUrl: 'http://a', model: 'm1', deep: true, result: { reachable: true, loadable: true }, at: NOW });
    setProbeCache(keyB, { baseUrl: 'http://b:10301', model: 'm2', deep: true, result: { reachable: false, loadable: false }, at: NOW });

    expect(getProbeCache(keyA)?.result.reachable).toBe(true);
    expect(getProbeCache(keyB)?.result.reachable).toBe(false);
  });

  it('invalidates the cache when the resolved settings change', () => {
    setProbeCache(
      probeCacheKey('http://a', 'm1', true),
      { baseUrl: 'http://a', model: 'm1', deep: true, result: { reachable: true, loadable: true }, at: NOW },
    );

    expect(isProbeCacheFresh(probeCacheKey('http://other', 'm1', true), NOW + 1)).toBe(false);
    expect(isProbeCacheFresh(probeCacheKey('http://a', 'm2', true), NOW + 1)).toBe(false);
    expect(isProbeCacheFresh(probeCacheKey('http://a', 'm1', false), NOW + 1)).toBe(false);
    expect(isProbeCacheFresh(probeCacheKey('http://a', 'm1', true), NOW + 1)).toBe(true);
  });

  it('returns false when nothing is cached', () => {
    expect(isProbeCacheFresh(probeCacheKey('http://a', 'm', true), NOW)).toBe(false);
  });
});

describe('POST /api/stt/health validation (client event contract)', () => {
  beforeEach(() => resetHealthStore());
  afterEach(() => resetHealthStore());

  it('rejects unknown kinds and empty error messages', async () => {
    const { POST } = await import('../../../app/api/stt/health/route');

    const badKind = await POST(new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({ kind: 'bogus' }),
    }));
    expect(badKind.status).toBe(400);

    const emptyMessage = await POST(new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({ kind: 'error', message: '   ' }),
    }));
    expect(emptyMessage.status).toBe(400);

    const badJson = await POST(new Request('http://x', { method: 'POST', body: 'not json' }));
    expect(badJson.status).toBe(400);
  }, 15_000);

  it('records error events as degraded and recovery as ok', async () => {
    const { POST } = await import('../../../app/api/stt/health/route');
    // Health route module pulls load-config → fine, but it must not probe on POST.

    const errResponse = await POST(new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({ kind: 'error', message: `  ws dropped ${Date.now()}  ` }),
    }));
    expect(errResponse.status).toBe(200);
    const errBody = await errResponse.json();
    expect(errBody.recorded).toBe(true);
    expect(errBody.status).toBe('degraded');
    expect(getReportedSttEvent()?.kind).toBe('error');
    // Trimming happens at the route boundary
    expect(getReportedSttEvent()?.message?.startsWith('ws dropped')).toBe(true);
    expect(getReportedSttEvent()?.message?.endsWith(' ')).toBe(false);

    const recoveredResponse = await POST(new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({ kind: 'recovered' }),
    }));
    expect(recoveredResponse.status).toBe(200);
    const recoveredBody = await recoveredResponse.json();
    expect(recoveredBody.status).toBe('ok');
    expect(getReportedSttEvent()?.kind).toBe('recovered');
  }, 15_000);
});

describe('GET /api/stt/health maps probe results for the badge', () => {
  beforeEach(() => resetHealthStore());
  afterEach(() => {
    resetHealthStore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('maps a probe against an unreachable STT server to status down', async () => {
    // Stubbed fetch fails the GET /health reachability probe: the route must
    // report a real, reachable: false state instead of pretending fine.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    vi.stubEnv('STT_BACKEND', 'audio-cpp');
    vi.stubEnv('STT_BASE_URL', 'http://127.0.0.1:59999');
    vi.stubEnv('STT_TRANSCRIBE_MODEL', 'nemotron-asr-stream');

    const { GET } = await import('../../../app/api/stt/health/route');
    const response = await GET(new Request('http://localhost/api/stt/health?refresh=1'));
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.backend).toBe('audio-cpp');
    expect(body.backendKnown).toBe(true);
    expect(body.probe.reachable).toBe(false);
    expect(body.probe.loadable).toBe(false);
    expect(body.status).toBe('down');
    expect(body.lastError).not.toBeNull();
  }, 15_000);

  it('flags an unknown configured backend without failing the route', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }));
    vi.stubEnv('STT_BACKEND', 'does-not-exist');

    const { GET } = await import('../../../app/api/stt/health/route');
    const response = await GET(new Request('http://localhost/api/stt/health?refresh=1'));
    const body = await response.json();
    expect(body.backendKnown).toBe(false);
    expect(body.backendWarning).toContain('does-not-exist');
    expect(body.backend).toBe('audio-cpp');
    expect(body.requestedBackend).toBe('does-not-exist');
  }, 15_000);

  it('probes the configured fallback alongside an unreachable primary', async () => {
    // Primary (:59999) refuses connections; the second audio.cpp instance
    // (:59998) answers /health, its model registry, and a deep inference.
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : (input as { url?: string })?.url ?? '';
      if (url.includes(':59999')) throw new Error('ECONNREFUSED');
      if (url.includes('/v1/audio/transcriptions')) {
        return new Response(JSON.stringify({ text: '' }), { status: 200 });
      }
      if (url.includes('/v1/audio/voices')) {
        return new Response(JSON.stringify({ voices: ['demo_1_man'] }), { status: 200 });
      }
      if (url.includes('/v1/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'nemotron-asr-stream' }] }), { status: 200 });
      }
      if (url.includes('/health')) {
        return new Response(JSON.stringify({ status: 'ok', version: 'dev', models: ['nemotron-asr-stream'] }), { status: 200 });
      }
      throw new Error(`unexpected probe URL: ${url}`);
    }));
    vi.stubEnv('STT_BACKEND', 'audio-cpp');
    vi.stubEnv('STT_BASE_URL', 'http://127.0.0.1:59999');
    vi.stubEnv('STT_TRANSCRIBE_MODEL', 'nemotron-asr-stream');
    vi.stubEnv('STT_FALLBACK_BASE_URL', 'http://127.0.0.1:59998');
    vi.stubEnv('STT_FALLBACK_MODEL', 'nemotron-asr-stream');
    // Flag unset → defaults to true (contention posture).

    const { GET } = await import('../../../app/api/stt/health/route');
    const response = await GET(new Request('http://localhost/api/stt/health?refresh=1'));
    const body = await response.json();

    expect(body.status).toBe('down'); // primary is genuinely unreachable
    expect(body.baseUrl).toBe('http://127.0.0.1:59999');

    expect(body.fallback.configured).toBe(true);
    expect(body.fallback.enabled).toBe(true);
    expect(body.fallback.backend).toBe('audio-cpp');
    expect(body.fallback.baseUrl).toBe('http://127.0.0.1:59998');
    expect(body.fallback.model).toBe('nemotron-asr-stream');
    expect(body.fallback.status).toBe('ok');
    expect(body.fallback.probe.inferenceOk).toBe(true);
  }, 15_000);

  it('reports a configured-but-disabled fallback without probing it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : (input as { url?: string })?.url ?? '';
      if (url.includes(':59999')) throw new Error('ECONNREFUSED');
      throw new Error(`fallback must not be probed: ${url}`);
    }));
    vi.stubEnv('STT_BACKEND', 'audio-cpp');
    vi.stubEnv('STT_BASE_URL', 'http://127.0.0.1:59999');
    vi.stubEnv('STT_TRANSCRIBE_MODEL', 'nemotron-asr-stream');
    vi.stubEnv('STT_FALLBACK_BASE_URL', 'http://127.0.0.1:59998');
    vi.stubEnv('STT_FALLBACK_ON_GPU_FAILURE', 'false');

    const { GET } = await import('../../../app/api/stt/health/route');
    const response = await GET(new Request('http://localhost/api/stt/health?refresh=1'));
    const body = await response.json();
    expect(body.fallback.configured).toBe(true);
    expect(body.fallback.enabled).toBe(false);
    expect(body.fallback.status).toBeNull();
    expect(body.fallback.warning).toContain('stt_fallback_on_gpu_failure');
  }, 15_000);

  it('reports an unconfigured fallback as configured: false', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    vi.stubEnv('STT_BASE_URL', 'http://127.0.0.1:59999');
    vi.stubEnv('STT_TRANSCRIBE_MODEL', 'nemotron-asr-stream');

    const { GET } = await import('../../../app/api/stt/health/route');
    const response = await GET(new Request('http://localhost/api/stt/health?refresh=1'));
    const body = await response.json();
    expect(body.fallback.configured).toBe(false);
    expect(body.fallback.enabled).toBe(false);
  }, 15_000);

  it('rejects an invalid POST target', async () => {
    const { POST } = await import('../../../app/api/stt/health/route');
    const response = await POST(new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({ kind: 'error', message: 'x', target: 'tertiary' }),
    }));
    expect(response.status).toBe(400);
  }, 15_000);

  it('records POST events against their target endpoint', async () => {
    const { POST } = await import('../../../app/api/stt/health/route');

    await POST(new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({ kind: 'error', message: 'fallback also dropped', target: 'fallback' }),
    }));
    expect(getReportedSttEvent('fallback')?.message).toBe('fallback also dropped');
    expect(getReportedSttEvent('primary')).toBeNull();
  }, 15_000);
});

// ---------------------------------------------------------------------------
// audio.cpp health probe policy (§9 of the migration plan)
// ---------------------------------------------------------------------------

/** Fetch stub answering a healthy audio.cpp server (pin registered). */
function healthyServerFetch(overrides?: (url: string) => Response | null) {
  return vi.fn(async (input: unknown) => {
    const url = String(input instanceof URL ? input.href : input);
    const custom = overrides?.(url);
    if (custom) return custom;
    if (url.includes('/health')) {
      return new Response(
        JSON.stringify({ status: 'ok', backend: 'cuda', version: 'dev', models: ['nemotron-asr-stream', 'breeze-tts2'] }),
        { status: 200 },
      );
    }
    if (url.includes('/v1/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'nemotron-asr-stream' }, { id: 'breeze-tts2' }] }), { status: 200 });
    }
    if (url.includes('/v1/audio/transcriptions')) {
      return new Response(JSON.stringify({ text: '' }), { status: 200 });
    }
    if (url.includes('/v1/audio/voices')) {
      return new Response(JSON.stringify({ voices: ['demo_1_man'] }), { status: 200 });
    }
    throw new Error(`unexpected probe URL: ${url}`);
  });
}

describe('probeAudioCppHealth (audio.cpp probe policy)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('echoes the server version in the deep-probe detail (dev-build drift visibility)', async () => {
    vi.stubGlobal('fetch', healthyServerFetch());
    const result = await probeAudioCppHealth({
      baseUrl: 'http://audio.test:10109',
      model: 'nemotron-asr-stream',
      deep: true,
    });
    expect(result.reachable).toBe(true);
    expect(result.loadable).toBe(true);
    expect(result.inferenceOk).toBe(true);
    expect(result.detail).toContain('audio.cpp vdev');
  });

  it('deep 503/server_busy maps to ok-with-busy-detail (never false-degraded red)', async () => {
    vi.stubGlobal('fetch', healthyServerFetch((url) =>
      url.includes('/v1/audio/transcriptions')
        ? new Response(JSON.stringify({ error: { code: 'server_busy' } }), { status: 503 })
        : null,
    ));
    const result = await probeAudioCppHealth({
      baseUrl: 'http://audio.test:10109',
      model: 'nemotron-asr-stream',
      deep: true,
    });
    expect(result.reachable).toBe(true);
    expect(result.loadable).toBe(true); // still ok on the badge…
    expect(result.inferenceOk).toBe(false); // …but the probe knows it bounced
    expect(result.error).toBeUndefined();
    expect(result.detail).toContain('busy');

    // mapHealthStatus renders that shape as ok, not degraded/down.
    const mapped = mapHealthStatus({ probe: result, probeAt: NOW, reported: null, now: NOW });
    expect(mapped.status).toBe('ok');
    expect(mapped.detail).toContain('busy');
  });

  it('401 on reachability answers as a distinct actionable token error', async () => {
    vi.stubGlobal('fetch', healthyServerFetch((url) =>
      url.includes('/health') ? new Response('{}', { status: 401 }) : null,
    ));
    const result = await probeAudioCppHealth({
      baseUrl: 'http://audio.test:10109',
      model: 'nemotron-asr-stream',
      deep: false,
    });
    expect(result.reachable).toBe(true);
    expect(result.loadable).toBe(false);
    expect(result.error).toContain('rejected the API token (401)');

    const mapped = mapHealthStatus({ probe: result, probeAt: NOW, reported: null, now: NOW });
    expect(mapped.status).toBe('degraded');
    expect(mapped.detail).toContain('token');
  });

  it('falls back to the /health models array when /v1/models is empty', async () => {
    vi.stubGlobal('fetch', healthyServerFetch((url) =>
      url.includes('/v1/models')
        ? new Response(JSON.stringify({ data: [] }), { status: 200 })
        : null,
    ));
    const result = await probeAudioCppHealth({
      baseUrl: 'http://audio.test:10109',
      model: 'nemotron-asr-stream',
      deep: false,
    });
    expect(result.loadable).toBe(true);
    expect(result.availableModels).toContain('nemotron-asr-stream');
  });

  it('an unregistered pin is reported loadable:false with the model name', async () => {
    vi.stubGlobal('fetch', healthyServerFetch());
    const result = await probeAudioCppHealth({
      baseUrl: 'http://audio.test:10109',
      model: 'vibevoice-asr', // known-broken pin
      deep: false,
    });
    expect(result.reachable).toBe(true);
    expect(result.loadable).toBe(false);
    expect(result.error).toContain('vibevoice-asr');
  });

  it('shallow probes never touch the inference endpoint', async () => {
    const fetchMock = healthyServerFetch((url) => {
      if (url.includes('/v1/audio/transcriptions')) throw new Error('deep probe must not fire');
      return null;
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await probeAudioCppHealth({
      baseUrl: 'http://audio.test:10109',
      model: 'nemotron-asr-stream',
      deep: false,
    });
    expect(result.loadable).toBe(true);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/v1/audio/transcriptions'))).toBe(false);
  });
});

describe('GET /api/stt/health deep-probe gate (in-flight contention policy)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('stays shallow while the transcribe relay has a batch in flight', async () => {
    vi.stubEnv('STT_BASE_URL', 'http://audio.test:10109');
    vi.stubEnv('STT_TRANSCRIBE_MODEL', 'nemotron-asr-stream');
    vi.stubGlobal('fetch', healthyServerFetch((url) => {
      if (url.includes('/v1/audio/transcriptions')) throw new Error('deep probe must not fire during live capture');
      return null;
    }));

    const { trackInflightStt } = await import('../server-inflight');
    const { GET } = await import('../../../app/api/stt/health/route');

    // Hold an "in-flight" batch while the health route runs.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const inflight = trackInflightStt(() => gate);

    const response = await GET(new Request('http://localhost/api/stt/health?refresh=1'));
    const body = await response.json();
    release();
    await inflight;

    expect(body.probe.deep).toBe(false); // gated despite no deep=0 param
    expect(body.probe.inferenceOk).toBeNull();
    expect(body.status).toBe('ok');
  }, 15_000);
});
