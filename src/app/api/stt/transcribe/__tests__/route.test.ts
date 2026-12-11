// ---------------------------------------------------------------------------
// /api/stt/transcribe relay contract (D2: web never reaches the audio.cpp origin)
// ---------------------------------------------------------------------------
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Deterministic runtime config: no on-disk config.yml in tests.
vi.mock('@/lib/load-config', () => ({
  loadConfig: () => ({}),
}));

import { POST } from '../route';
import { inflightSttCount } from '@/lib/stt/server-inflight';

const BASE = 'http://audio.test:10109';

function multipartRequest(fields: Record<string, string | Blob>): Request {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return new Request('http://localhost/api/stt/transcribe', { method: 'POST', body: form });
}

const WAV = () => new Blob([new Uint8Array(64)], { type: 'audio/wav' });

/** Typed fetch mock so mock.calls carries [RequestInfo|URL, RequestInit]. */
type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
function mockFetch(impl: FetchImpl) {
  const fn = vi.fn(impl);
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('POST /api/stt/transcribe', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('STT_BASE_URL', BASE);
    vi.stubEnv('STT_TRANSCRIBE_MODEL', 'nemotron-asr-stream');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('forwards multipart to the FIXED /v1/audio/transcriptions path on the resolved origin', async () => {
    const fetchMock = mockFetch(async () =>
      new Response(JSON.stringify({ text: 'hello', timing: {} }), { status: 200 }),
    );

    const response = await POST(multipartRequest({ model: 'nemotron-asr-stream', file: WAV() }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ text: 'hello', timing: {} });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url instanceof URL ? url.href : url)).toBe(`${BASE}/v1/audio/transcriptions`);
    expect(init?.method).toBe('POST');
    expect(init?.headers).not.toHaveProperty('authorization');
  });

  it('no URL pass-through: the client cannot retarget the upstream path', async () => {
    const fetchMock = mockFetch(async () => new Response(JSON.stringify({ text: '' }), { status: 200 }));

    await POST(multipartRequest({ file: WAV() }));
    const [url] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/v1/audio/transcriptions');
    expect(String(url)).not.toContain('..');
  });

  it('attaches the bearer token server-side when STT_API_TOKEN is set (never echoes it back)', async () => {
    vi.stubEnv('STT_API_TOKEN', 'sekret-token');
    const fetchMock = mockFetch(async () => new Response(JSON.stringify({ text: 'ok' }), { status: 200 }));

    const response = await POST(multipartRequest({ file: WAV() }));
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.headers).toMatchObject({ authorization: 'Bearer sekret-token' });
    const bodyText = await response.text();
    expect(bodyText).not.toContain('sekret-token');
  });

  it('shapes upstream 503 / server_busy as a shaped busy 503 (feeds the failover streak)', async () => {
    mockFetch(async () =>
      new Response(JSON.stringify({ error: { code: 'server_busy' } }), { status: 503 }),
    );
    const response = await POST(multipartRequest({ file: WAV() }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'server_busy' } });
  });

  it('maps upstream 401/403 to a distinct token_rejected status (no token leak)', async () => {
    vi.stubEnv('STT_API_TOKEN', 'sekret-token');
    mockFetch(async () => new Response('nope', { status: 401 }));
    const response = await POST(multipartRequest({ file: WAV() }));
    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body.error.code).toBe('token_rejected');
    expect(JSON.stringify(body)).not.toContain('sekret-token');
  });

  it('passes a language-rejection 500 through with its message (adapter retry keys on it)', async () => {
    mockFetch(async () =>
      new Response(JSON.stringify({ error: { message: 'unsupported language prompt: zh' } }), { status: 500 }),
    );
    const request = multipartRequest({ file: WAV(), language: 'zh-CN' });
    const response = await POST(request);
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(JSON.stringify(body)).toMatch(/language/i);
  });

  it('increments the in-flight STT counter the health route gates on', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mockFetch(async () => {
      await gate;
      return new Response(JSON.stringify({ text: 'done' }), { status: 200 });
    });

    expect(inflightSttCount()).toBe(0);
    const pending = POST(multipartRequest({ file: WAV() }));
    // let the relay enter the tracked section
    await new Promise((r) => setTimeout(r, 20));
    expect(inflightSttCount()).toBe(1);
    release();
    await pending;
    expect(inflightSttCount()).toBe(0);
  });

  it('rejects bodies with no audio part', async () => {
    const response = await POST(
      new Request('http://localhost/api/stt/transcribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'm' }),
      }),
    );
    expect(response.status).toBe(400);
  });

  it('accepts the documented JSON + wav_base64 alternate shape', async () => {
    const fetchMock = mockFetch(async () => new Response(JSON.stringify({ text: 'alt' }), { status: 200 }));

    const wavB64 = Buffer.alloc(64).toString('base64');
    const response = await POST(new Request('http://localhost/api/stt/transcribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'nemotron-asr-stream', wav_base64: wavB64 }),
    }));
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
