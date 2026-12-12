// ---------------------------------------------------------------------------
// Shim OPEN-gate probe target — the "is the audio server up?" call
// ---------------------------------------------------------------------------
// Regression for a web-wide capture outage found in manual QA (2026-12-12): the gate
// used to `GET` the audio.cpp origin directly (`http://10.61.46.95:10109/health`).
// That is legal on desktop (plugin-http = Rust fetch, no CORS) and always fatal in a
// browser (the host ships with CORS disabled and D2 made the Next relays the only web
// path), so every web capture attempt aborted with "STT transport error" before a
// single audio frame was read. The old seam tests stubbed fetch on a
// `url.includes('/health')` substring, which matched BOTH urls — green while the
// product was broken. These tests pin the url itself.
// ---------------------------------------------------------------------------
import { describe, it, expect, vi, afterEach } from 'vitest';
import { openAudioCppConnection, openGateProbe } from '../audiocpp';
import { setDesktopOriginFetch, type OriginFetch } from '../transport';
import { setSttLiveChannelFactory } from '../live';
import type { SttServerParams, SttSocketLike } from '../types';

const PARAMS: SttServerParams = {
  baseUrl: 'http://10.61.46.95:10109',
  model: 'nemotron-asr-stream',
  language: 'zh-CN',
};

const AUDIO_ORIGIN = '10.61.46.95:10109';

interface GateHarness {
  socket: SttSocketLike;
  events: string[];
  reasons: string[];
}

function openSocket(params: SttServerParams = PARAMS): GateHarness {
  const socket = openAudioCppConnection(params).createSocket!();
  const events: string[] = [];
  const reasons: string[] = [];
  socket.onopen = () => events.push('open');
  socket.onerror = () => events.push('error');
  socket.onclose = (ev) => {
    events.push('close');
    reasons.push(ev.reason);
  };
  return { socket, events, reasons };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

const urlOf = (input: unknown): string => String(input instanceof URL ? input.href : input);

function stubGlobalFetch(handler: (url: string) => Response) {
  const mock = vi.fn(async (input: unknown, init?: RequestInit) => handler(urlOf(input)));
  vi.stubGlobal('fetch', mock);
  return mock as { mock: { calls: Array<[unknown, RequestInit | undefined]> } };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('audio-cpp OPEN gate — web never touches the audio origin', () => {
  afterEach(() => {
    setDesktopOriginFetch(null);
    setSttLiveChannelFactory(null);
    vi.unstubAllGlobals();
  });

  it('probes this server’s own health route, shallow, same-origin', async () => {
    const fetchMock = stubGlobalFetch(() => jsonResponse({ status: 'ok', model: 'nemotron-asr-stream' }));
    const { events } = openSocket();
    await settle();

    const urls = fetchMock.mock.calls.map((call) => urlOf(call[0]));
    expect(urls).toContain('/api/stt/health?deep=0');
    expect(urls.some((u) => u.includes(AUDIO_ORIGIN))).toBe(false);
    expect(events).toEqual(['open']);
  });

  it('asks shallow, so opening a session cannot contend the model inference lock', () => {
    expect(openGateProbe(PARAMS)).toEqual({ url: '/api/stt/health?deep=0', viaAppServer: true });
  });

  it('a degraded verdict on the route fails the gate instead of opening', async () => {
    stubGlobalFetch(() =>
      jsonResponse({ status: 'degraded', detail: 'audio.cpp server unreachable (GET /health): fetch failed' }),
    );
    const { socket, events, reasons } = openSocket();
    await settle();

    expect(socket.readyState).toBe(3);
    expect(events).toEqual(['error', 'close']);
    expect(reasons[0]).toContain('not reachable');
    expect(reasons[0]).toContain('fetch failed');
  });

  it('surfaces a rejected token as AUTH_REQUIRED, never a generic offline', async () => {
    stubGlobalFetch(() => jsonResponse({ status: 'degraded', detail: 'GET /health on the audio.cpp server returned 401' }));
    const { events, reasons } = openSocket();
    await settle();

    expect(events).toEqual(['error', 'close']);
    expect(reasons[0]).toMatch(/^AUTH_REQUIRED/);
  });

  it('does not leak a bearer token to its own health route', async () => {
    const fetchMock = stubGlobalFetch(() => jsonResponse({ status: 'ok' }));
    openSocket({ ...PARAMS, apiToken: 'sekret' });
    await settle();

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string> | undefined;
    expect(headers?.authorization).toBeUndefined();
  });

  it('an unreachable route (500) fails the gate rather than hanging open', async () => {
    stubGlobalFetch(() => jsonResponse({ error: 'boom' }, 500));
    const { socket, events } = openSocket();
    await settle();

    expect(socket.readyState).toBe(3);
    expect(events).toEqual(['error', 'close']);
  });
});

describe('audio-cpp OPEN gate — desktop keeps the direct origin probe', () => {
  afterEach(() => {
    setDesktopOriginFetch(null);
    setSttLiveChannelFactory(null);
    vi.unstubAllGlobals();
  });

  it('uses plugin-http against the audio origin and attaches the token', async () => {
    // A browser fetch is deliberately NOT stubbed: if the gate used it, this test
    // would throw (no global fetch in jsdom) instead of passing quietly.
    const origin = vi.fn(async (_input: string, _init?: RequestInit) => jsonResponse({ status: 'ok' }));
    setDesktopOriginFetch(origin as unknown as OriginFetch);

    const { events } = openSocket({ ...PARAMS, apiToken: 'sekret' });
    await settle();

    expect(origin).toHaveBeenCalledTimes(1);
    const url = origin.mock.calls[0][0];
    const init = origin.mock.calls[0][1];
    expect(url).toBe(`http://${AUDIO_ORIGIN}/health`);
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer sekret');
    expect(events).toEqual(['open']);
  });

  it('a 401 straight from the audio origin is AUTH_REQUIRED', async () => {
    const origin = vi.fn(async () => new Response('{}', { status: 401 }));
    setDesktopOriginFetch(origin as unknown as OriginFetch);

    const { socket, events, reasons } = openSocket({ ...PARAMS, apiToken: 'wrong' });
    await settle();

    expect(socket.readyState).toBe(3);
    expect(events).toEqual(['error', 'close']);
    expect(reasons[0]).toMatch(/^AUTH_REQUIRED/);
  });
});
