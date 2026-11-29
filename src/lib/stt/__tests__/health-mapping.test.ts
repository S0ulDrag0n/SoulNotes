// ---------------------------------------------------------------------------
// Health mapping + probe result matrix tests
// ---------------------------------------------------------------------------
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mapHealthStatus, STT_HEALTH_PROBE_TTL_MS, type ReportedSttEvent } from '../health';
import {
  recordSttClientEvent,
  getReportedSttEvent,
  getProbeCache,
  isProbeCacheFresh,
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

  it('freshness expires after the TTL', () => {
    const probe = { reachable: true, loadable: true } as SttProbeResult;
    setProbeCache({ baseUrl: 'http://a', model: 'm', deep: true, result: probe, at: NOW });

    expect(getProbeCache()?.result).toBe(probe);
    expect(STT_HEALTH_PROBE_TTL_MS).toBe(15_000);
    expect(isProbeCacheFresh('http://a', 'm', true, NOW + STT_HEALTH_PROBE_TTL_MS - 1)).toBe(true);
    expect(isProbeCacheFresh('http://a', 'm', true, NOW + STT_HEALTH_PROBE_TTL_MS)).toBe(false);
  });

  it('invalidates the cache when the resolved settings change', () => {
    setProbeCache({ baseUrl: 'http://a', model: 'm1', deep: true, result: { reachable: true, loadable: true }, at: NOW });

    expect(isProbeCacheFresh('http://other', 'm1', true, NOW + 1)).toBe(false);
    expect(isProbeCacheFresh('http://a', 'm2', true, NOW + 1)).toBe(false);
    expect(isProbeCacheFresh('http://a', 'm1', false, NOW + 1)).toBe(false);
    expect(isProbeCacheFresh('http://a', 'm1', true, NOW + 1)).toBe(true);
  });

  it('returns false when nothing is cached', () => {
    expect(isProbeCacheFresh('http://a', 'm', true, NOW)).toBe(false);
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
    // Stubbed fetch fails the /v1/models probe: the route must report a
    // real, reachable: false state instead of pretending the STT is fine.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    vi.stubEnv('STT_BACKEND', 'speaches');
    vi.stubEnv('SPEACHES_BASE_URL', 'http://127.0.0.1:59999');
    vi.stubEnv('SPEACHES_TRANSCRIBE_MODEL', 'Systran/faster-whisper-large-v3');

    const { GET } = await import('../../../app/api/stt/health/route');
    const response = await GET(new Request('http://localhost/api/stt/health?refresh=1'));
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.backend).toBe('speaches');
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
    expect(body.backend).toBe('speaches');
    expect(body.requestedBackend).toBe('does-not-exist');
  }, 15_000);
});
