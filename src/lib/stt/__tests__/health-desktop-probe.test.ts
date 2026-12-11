// ---------------------------------------------------------------------------
// Desktop SHALLOW health probe (Phase 2) — badge status without a server route
// ---------------------------------------------------------------------------
// The static export has no /api/stt/health, so the badge runs probeAudioCppHealth
// itself. Two hard rules this file enforces:
//   1. NEVER a deep inference probe (the audio.cpp model holds ONE inference
//      lock; a busy-contention probe would block a real session up to 10 min).
//   2. Status mapping stays the pure mapHealthStatus semantics: reachable +
//      pin present → ok; unreachable → down; reachable but pin missing →
//      degraded; 401/403 → degraded with an actionable token detail.
// ---------------------------------------------------------------------------
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  probeDesktopSttHealth,
  resetDesktopHealthProbeCache,
} from '../health-client';
import { setDesktopOriginFetch } from '../transport';
import { DEFAULT_REALTIME_CONFIG } from '@/lib/constants';

const BASE = 'http://audio.test:10109';
const PIN = 'nemotron-asr-stream';

/** Origin-fetch stub routed by path; `deepSpy` records any inference POST. */
function stubOrigin(opts: {
  health?: Response | (() => Response);
  models?: Response | (() => Response);
  speech?: Response | (() => Response);
} = {}) {
  const deepSpy = vi.fn();
  const originFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input instanceof URL ? input.href : input);
    const pick = (v?: Response | (() => Response), fallback?: Response) => {
      const chosen = typeof v === 'function' ? v() : v ?? fallback;
      return chosen ?? new Response('{}', { status: 404 });
    };
    if (url.includes('/v1/audio/transcriptions')) {
      deepSpy();
      return pick(opts.speech, new Response('{}', { status: 200 }));
    }
    if (url.includes('/v1/models')) {
      return pick(
        opts.models,
        Response.json({ data: [{ id: PIN }, { id: 'breeze-tts2' }] }),
      );
    }
    if (url.includes('/health')) {
      return pick(
        opts.health,
        Response.json({ status: 'ok', version: 'dev', models: [PIN] }),
      );
    }
    return new Response('{}', { status: 404 });
  });
  setDesktopOriginFetch(originFetch);
  return { originFetch, deepSpy };
}

describe('probeDesktopSttHealth (shallow-only desktop badge probe)', () => {
  beforeEach(() => {
    resetDesktopHealthProbeCache();
  });

  afterEach(() => {
    resetDesktopHealthProbeCache();
    setDesktopOriginFetch(null);
  });

  it('health 200 + pin present in /v1/models → ok', async () => {
    const { deepSpy } = stubOrigin();
    const result = await probeDesktopSttHealth({ baseUrl: BASE, model: PIN });
    expect(result.status).toBe('ok');
    expect(result.probe?.reachable).toBe(true);
    expect(result.probe?.loadable).toBe(true);
    // A shallow probe never claims inference ran.
    expect(result.probe?.inferenceOk).toBeNull();
    expect(result.backendLabel).toBe('audio.cpp (Nemotron ASR)');
    expect(result.model).toBe(PIN);
    expect(result.probedAt).toBeTruthy();
  });

  it('NEVER fires a deep inference POST (single inference lock)', async () => {
    const { deepSpy, originFetch } = stubOrigin();
    await probeDesktopSttHealth({ baseUrl: BASE, model: PIN });
    expect(deepSpy).not.toHaveBeenCalled();
    const urls = originFetch.mock.calls.map((c) => String(c[0] instanceof URL ? c[0].href : c[0]));
    expect(urls.some((u) => u.includes('/v1/audio/transcriptions'))).toBe(false);
  });

  it('unreachable server → down with the URL in the detail', async () => {
    const { originFetch } = stubOrigin();
    originFetch.mockRejectedValue(new Error('ECONNREFUSED'));
    const result = await probeDesktopSttHealth({ baseUrl: BASE, model: PIN });
    expect(result.status).toBe('down');
    expect(result.detail).toMatch(/unreachable/i);
    expect(result.lastError?.source).toBe('probe');
  });

  it('/health ok but the pin is missing from /v1/models → degraded, names the pin', async () => {
    stubOrigin({
      models: () => Response.json({ data: [{ id: 'someone-elses-model' }] }),
      health: () => Response.json({ status: 'ok', version: 'dev', models: ['someone-elses-model'] }),
    });
    const result = await probeDesktopSttHealth({ baseUrl: BASE, model: PIN });
    expect(result.status).toBe('degraded');
    expect(result.detail).toContain(PIN);
    expect(result.probe?.reachable).toBe(true);
    expect(result.probe?.loadable).toBe(false);
  });

  it('401 from /health → degraded with an actionable token detail (never "down")', async () => {
    stubOrigin({ health: () => new Response('{}', { status: 401 }) });
    const result = await probeDesktopSttHealth({ baseUrl: BASE, model: PIN, apiToken: 'wrong' });
    expect(result.status).toBe('degraded');
    expect(result.detail).toMatch(/rejected the API token/i);
    expect(result.probe?.reachable).toBe(true);
  });

  it('falls back to the /health models array when /v1/models is empty', async () => {
    stubOrigin({
      models: () => Response.json({ data: [] }),
      health: () => Response.json({ status: 'ok', version: 'dev', models: [PIN] }),
    });
    const result = await probeDesktopSttHealth({ baseUrl: BASE, model: PIN });
    expect(result.status).toBe('ok');
  });

  it('serves a fresh cached probe without re-hitting the origin', async () => {
    const { originFetch } = stubOrigin();
    await probeDesktopSttHealth({ baseUrl: BASE, model: PIN });
    const callsAfterFirst = originFetch.mock.calls.length;
    const second = await probeDesktopSttHealth({ baseUrl: BASE, model: PIN });
    expect(originFetch.mock.calls.length).toBe(callsAfterFirst);
    expect(second.status).toBe('ok');
  });

  it('re-probes when the endpoint changes (cache keyed per baseUrl/model)', async () => {
    const { originFetch } = stubOrigin();
    await probeDesktopSttHealth({ baseUrl: BASE, model: PIN });
    const callsAfterFirst = originFetch.mock.calls.length;
    await probeDesktopSttHealth({ baseUrl: BASE, model: 'another-model' });
    expect(originFetch.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it('attaches the bearer header when an api token is configured', async () => {
    const { originFetch } = stubOrigin();
    await probeDesktopSttHealth({ baseUrl: BASE, model: PIN, apiToken: 'tok-123' });
    const headers = originFetch.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer tok-123');
  });

  it('uses the built-in default origin shape when probed at the default host', async () => {
    const { originFetch } = stubOrigin();
    await probeDesktopSttHealth({
      baseUrl: DEFAULT_REALTIME_CONFIG.baseUrl,
      model: DEFAULT_REALTIME_CONFIG.transcribeModel,
    });
    const first = String(originFetch.mock.calls[0][0]);
    expect(first).toBe('http://10.61.46.95:10109/health');
  });
});
