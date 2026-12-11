// ---------------------------------------------------------------------------
// /api/tts relay contract (audio.cpp /v1/audio/speech — always WAV)
// ---------------------------------------------------------------------------
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/load-config', () => ({
  loadConfig: () => ({}),
}));

import { POST } from '../route';

const BASE = 'http://audio.test:10109';

function jsonRequest(body: unknown): Request {
  return new Request('http://localhost/api/tts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Typed fetch mock so mock.calls carries [RequestInfo|URL, RequestInit]. */
type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
function mockFetch(impl: FetchImpl) {
  const fn = vi.fn(impl);
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('POST /api/tts', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('STT_BASE_URL', BASE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('fills model/voice from resolved config and returns the upstream WAV bytes', async () => {
    const fetchMock = mockFetch(async () =>
      new Response(new Uint8Array([82, 73, 70, 70]), {
        status: 200,
        headers: { 'content-type': 'audio/wav' },
      }),
    );

    const response = await POST(jsonRequest({ input: '你好，世界' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('audio/wav');
    const audio = await response.arrayBuffer();
    expect(audio.byteLength).toBe(4);

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url instanceof URL ? url.href : url)).toBe(`${BASE}/v1/audio/speech`);
    const payload = JSON.parse(String(init?.body));
    expect(payload.model).toBe('breeze-tts2'); // config default (Phase-0 pin)
    expect(payload.voice).toBe('alloy');
    expect(payload.input).toBe('你好，世界');
    // Server ignores response_format — the relay must not send one.
    expect(payload.response_format).toBeUndefined();
  });

  it('caller-selected model/voice win over config (UI combo selection)', async () => {
    const fetchMock = mockFetch(async () =>
      new Response(new Uint8Array([1]), { status: 200, headers: { 'content-type': 'audio/wav' } }),
    );

    await POST(jsonRequest({ input: 'hi', model: 'higgs-audio-v3-tts', voice: 'demo_3_woman' }));
    const payload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(payload.model).toBe('higgs-audio-v3-tts');
    expect(payload.voice).toBe('demo_3_woman');
  });

  it('tts_base_url overrides the STT origin for split deployments', async () => {
    vi.stubEnv('TTS_BASE_URL', 'http://tts-only:10999');
    const fetchMock = mockFetch(async () =>
      new Response(new Uint8Array([1]), { status: 200, headers: { 'content-type': 'audio/wav' } }),
    );
    await POST(jsonRequest({ input: 'x' }));
    expect(String(fetchMock.mock.calls[0][0])).toBe('http://tts-only:10999/v1/audio/speech');
  });

  it('attaches the bearer when configured and forwards 401 as tts_auth_failed (no token leak)', async () => {
    vi.stubEnv('STT_API_TOKEN', 'sekret');
    const fetchMock = mockFetch(async () => new Response('denied', { status: 401 }));

    const response = await POST(jsonRequest({ input: 'x' }));
    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body.error).toBe('tts_auth_failed');
    expect(JSON.stringify(body)).not.toContain('sekret');
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ authorization: 'Bearer sekret' });
  });

  it('upstream failure forwards a shaped error (502), not empty audio', async () => {
    mockFetch(async () => new Response('model load failed', { status: 500 }));
    const response = await POST(jsonRequest({ input: 'x' }));
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.error).toBe('tts_failed');
    expect(body.message).toContain('500');
  });

  it('rejects missing/blank input with 400', async () => {
    const missing = await POST(jsonRequest({}));
    expect(missing.status).toBe(400);
    const blank = await POST(jsonRequest({ input: '   ' }));
    expect(blank.status).toBe(400);
  });

  it('empty audio body from upstream → 502 tts_empty', async () => {
    mockFetch(async () => new Response(new Uint8Array(0), { status: 200 }));
    const response = await POST(jsonRequest({ input: 'x' }));
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({ error: 'tts_empty' });
  });
});
