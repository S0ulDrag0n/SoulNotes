// ---------------------------------------------------------------------------
// GET /api/tts/voices — enumeration + static fallback contract
// ---------------------------------------------------------------------------
// Phase-0 verified: voices enumerate from GET /v1/audio/voices (the server
// has NO /v1/voices route). When enumeration fails the route must still
// answer with the static four-voice set — the UI can always speak.
// ---------------------------------------------------------------------------
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/load-config', () => ({
  loadConfig: () => ({}),
}));

import { GET } from '../route';
import { STATIC_TTS_VOICES } from '@/lib/constants';

const BASE = 'http://audio.test:10109';

type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
function mockFetch(impl: FetchImpl) {
  const fn = vi.fn(impl);
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('GET /api/tts/voices', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('STT_BASE_URL', BASE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('enumerates live voices from /v1/audio/voices (never /v1/voices)', async () => {
    const fetchMock = mockFetch(async (input) => {
      const url = String(input instanceof URL ? input.href : input);
      if (url.includes('/v1/audio/voices')) {
        return Response.json({ voices: ['demo_1_man', 'demo_2_man', 'demo_3_woman', 'demo_4_woman'] });
      }
      if (url.includes('/v1/models')) {
        return Response.json({ data: [{ id: 'nemotron-asr-stream' }, { id: 'breeze-tts2' }] });
      }
      if (url.includes('/health')) {
        return Response.json({ status: 'ok', version: 'dev', models: [] });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.fallback).toBe(false);
    expect(body.voices).toEqual(['demo_1_man', 'demo_2_man', 'demo_3_woman', 'demo_4_woman']);
    expect(body.defaultModel).toBe('breeze-tts2');
    expect(body.defaultVoice).toBe('alloy');

    // The route never calls /v1/voices (404 on this server).
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => /\/v1\/voices\b/.test(u))).toBe(false);
    expect(urls.some((u) => u.includes('/v1/audio/voices'))).toBe(true);
  });

  it('falls back to the static voice set when the server refuses', async () => {
    mockFetch(async (input) => {
      const url = String(input instanceof URL ? input.href : input);
      if (url.includes('/v1/models')) return new Response('{}', { status: 500 });
      if (url.includes('/v1/audio/voices')) return new Response('{}', { status: 500 });
      if (url.includes('/health')) return Response.json({ status: 'ok', version: 'dev', models: [] });
      throw new Error('unexpected URL');
    });

    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.fallback).toBe(true);
    expect(body.voices).toEqual([...STATIC_TTS_VOICES]);
    expect(body.voices.length).toBe(4);
  });

  it('falls back cleanly when the server is unreachable', async () => {
    mockFetch(async () => {
      throw new Error('ECONNREFUSED');
    });
    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.fallback).toBe(true);
    expect(body.voices.length).toBeGreaterThan(0);
    expect(body.upstreamOk).toBe(false);
  });
});
