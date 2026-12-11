// ---------------------------------------------------------------------------
// Desktop transports (tauri-plugin-http) — URL / headers / body contract
// ---------------------------------------------------------------------------
// Phase 2 of plans/audiocpp-stt-migration.md: desktop talks to the audio.cpp
// origin DIRECTLY (no relay, no CORS). These tests stub the plugin fetch and
// pin the exact request shape: fixed paths on `req.baseUrl`, bearer attached
// ONLY when a token is configured, multipart form for STT, JSON (no
// response_format) for TTS, and the caller's AbortSignal passed through.
// ---------------------------------------------------------------------------
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { pluginFetchMock } = vi.hoisted(() => ({ pluginFetchMock: vi.fn() }));

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: pluginFetchMock }));

// eslint-disable-next-line import/first
import {
  createDesktopTranscriptTransport,
  desktopTtsSpeechFetch,
  desktopOriginFetch,
  fetchDesktopVoices,
} from '../transport-desktop';
// eslint-disable-next-line import/first
import type { SttBatchRequest } from '../transport';

const BASE = 'http://10.61.46.95:10109';

function batchRequest(overrides: Partial<SttBatchRequest> = {}): SttBatchRequest {
  return {
    baseUrl: BASE,
    model: 'nemotron-asr-stream',
    language: 'zh-CN',
    wav: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' }),
    signal: new AbortController().signal,
    ...overrides,
  };
}

function lastCall(): { input: string | URL; init: RequestInit } {
  const call = pluginFetchMock.mock.calls.at(-1);
  expect(call, 'plugin fetch was not called').toBeTruthy();
  return { input: call![0] as string | URL, init: call![1] as RequestInit };
}

describe('createDesktopTranscriptTransport', () => {
  beforeEach(() => {
    pluginFetchMock.mockReset();
    pluginFetchMock.mockResolvedValue(Response.json({ text: '你好' }));
  });

  it('POSTs the multipart form to {baseUrl}/v1/audio/transcriptions', async () => {
    const req = batchRequest();
    const res = await createDesktopTranscriptTransport()(req);
    expect(res.ok).toBe(true);

    const { input, init } = lastCall();
    expect(String(input)).toBe(`${BASE}/v1/audio/transcriptions`);
    expect(init.method).toBe('POST');

    const form = init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('model')).toBe('nemotron-asr-stream');
    expect(form.get('language')).toBe('zh-CN');
    const file = form.get('file');
    expect(file).toBeInstanceOf(File);
    expect((file as File).name).toBe('utterance.wav');
  });

  it('omits the language field when none is set (server auto-detect)', async () => {
    await createDesktopTranscriptTransport()(batchRequest({ language: undefined }));
    const form = lastCall().init.body as FormData;
    expect(form.has('language')).toBe(false);
  });

  it('attaches the bearer ONLY when an api token is configured', async () => {
    await createDesktopTranscriptTransport()(batchRequest({ apiToken: 'sekrit' }));
    expect((lastCall().init.headers as Record<string, string>).authorization).toBe('Bearer sekrit');

    await createDesktopTranscriptTransport()(batchRequest({ apiToken: undefined }));
    const headers = lastCall().init.headers as Record<string, string | undefined>;
    expect(headers.authorization).toBeUndefined();
    expect(Object.keys(headers)).toHaveLength(0);

    // Whitespace-only token counts as unset (never send "Bearer ").
    await createDesktopTranscriptTransport()(batchRequest({ apiToken: '   ' }));
    expect((lastCall().init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it('passes the caller AbortSignal straight through', async () => {
    const signal = new AbortController().signal;
    await createDesktopTranscriptTransport()(batchRequest({ signal }));
    expect(lastCall().init.signal).toBe(signal);
  });

  it('trailing slash in baseUrl does not double the path', async () => {
    await createDesktopTranscriptTransport()(batchRequest({ baseUrl: `${BASE}/` }));
    expect(String(lastCall().input)).toBe(`${BASE}/v1/audio/transcriptions`);
  });
});

describe('desktopTtsSpeechFetch', () => {
  beforeEach(() => {
    pluginFetchMock.mockReset();
    pluginFetchMock.mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
  });

  it('POSTs JSON {model,input,voice} to {baseUrl}/v1/audio/speech without response_format', async () => {
    const signal = new AbortController().signal;
    await desktopTtsSpeechFetch({
      baseUrl: BASE,
      body: { model: 'breeze-tts2', input: 'hello', voice: 'alloy' },
      signal,
    });

    const { input, init } = lastCall();
    expect(String(input)).toBe(`${BASE}/v1/audio/speech`);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(init.signal).toBe(signal);
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({ model: 'breeze-tts2', input: 'hello', voice: 'alloy' });
    // Server ignores response_format and always answers audio/wav.
    expect(body.response_format).toBeUndefined();
  });

  it('bearer attached only when a token is set', async () => {
    await desktopTtsSpeechFetch({
      baseUrl: BASE,
      body: { model: 'm', input: 'x' },
      signal: new AbortController().signal,
    });
    expect((lastCall().init.headers as Record<string, string>).authorization).toBeUndefined();

    await desktopTtsSpeechFetch({
      baseUrl: BASE,
      body: { model: 'm', input: 'x' },
      apiToken: 'tok',
      signal: new AbortController().signal,
    });
    expect((lastCall().init.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });

  it('surfaces a non-ok response for the caller to map (401 stays 401)', async () => {
    pluginFetchMock.mockResolvedValue(Response.json({ error: 'nope' }, { status: 401 }));
    const res = await desktopTtsSpeechFetch({
      baseUrl: BASE,
      body: { model: 'm', input: 'x' },
      signal: new AbortController().signal,
    });
    expect(res.status).toBe(401);
  });
});

describe('fetchDesktopVoices', () => {
  beforeEach(() => {
    pluginFetchMock.mockReset();
  });

  it('GETs /v1/audio/voices (NOT /v1/voices) and returns the voice ids', async () => {
    pluginFetchMock.mockResolvedValue(Response.json({ voices: ['demo_1_man', 'demo_3_woman'] }));
    const voices = await fetchDesktopVoices({ baseUrl: BASE });
    expect(String(lastCall().input)).toBe(`${BASE}/v1/audio/voices`);
    expect(lastCall().init.method).toBe('GET');
    expect(voices).toEqual(['demo_1_man', 'demo_3_woman']);
  });

  it('attaches the bearer when a token is configured', async () => {
    pluginFetchMock.mockResolvedValue(Response.json({ voices: [] }));
    await fetchDesktopVoices({ baseUrl: BASE, apiToken: 'tok' });
    expect((lastCall().init.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });

  it('throws on a non-ok response so the caller can apply its static fallback', async () => {
    pluginFetchMock.mockResolvedValue(new Response('boom', { status: 500 }));
    await expect(fetchDesktopVoices({ baseUrl: BASE })).rejects.toThrow(/500/);
  });

  it('returns [] for an unexpected payload shape (caller merges static fallback)', async () => {
    pluginFetchMock.mockResolvedValue(Response.json({ unexpected: true }));
    await expect(fetchDesktopVoices({ baseUrl: BASE })).resolves.toEqual([]);
  });
});

describe('desktopOriginFetch (health-gate / probe companion)', () => {
  beforeEach(() => {
    pluginFetchMock.mockReset();
    pluginFetchMock.mockResolvedValue(Response.json({ status: 'ok' }));
  });

  it('forwards URL + init to the plugin fetch', async () => {
    const res = await desktopOriginFetch(new URL('/health', BASE), { method: 'GET' });
    expect(res.ok).toBe(true);
    const { input, init } = lastCall();
    expect(String(input)).toBe(`${BASE}/health`);
    expect(init.method).toBe('GET');
  });
});
