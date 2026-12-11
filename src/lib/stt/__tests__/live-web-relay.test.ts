// ---------------------------------------------------------------------------
// Web `/live` relay tests (Phase 5, web half)
// ---------------------------------------------------------------------------
// Two layers, both drivable without a server:
//   · `live-relay.ts` — the server-side duplex leg. A fake node-http transport
//     shows WHEN the `/live` request opens, which bytes enter its body, when a
//     commit terminates it, and which transcript/relay frames reach the tab.
//   · `live-http.ts` — the browser client. A stubbed fetch shows the serialized,
//     coalesced order of the POSTs that stand in for a chunked body, plus the
//     finals-only fallback when no relay exists on this deployment.
//
// Real audio.cpp `/live` behaviour is spike-proven separately
// (plans/audiocpp-stt-migration.md); the mic path has a manual-QA checklist.
// ---------------------------------------------------------------------------
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type * as http from 'node:http';
import {
  attachDownlink,
  closeLiveSession,
  createSseParser,
  liveSessionIds,
  MAX_SESSIONS,
  openLiveSession,
  resetLiveRelay,
  type LiveTransport,
} from '../live-relay';
import { createHttpLiveChannel, LIVE_RELAY_PATH } from '../live-http';
import type { SttLiveEvent } from '../live';
import type { SttServerParams } from '../types';
import { POST as liveRoutePost } from '@/app/api/stt/live/route';

const PARAMS: SttServerParams = {
  baseUrl: 'http://audio.test:10109',
  model: 'nemotron-asr-stream',
  language: 'zh-CN',
};

/** Let enqueued stream chunks reach a reader. */
async function flush(times = 3): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

type Session = ReturnType<typeof openSessionMust>;

// ---------------------------------------------------------------------------
// fake node-http transport
// ---------------------------------------------------------------------------

class FakeRequest extends EventEmitter {
  written: Buffer[] = [];
  ended = false;
  destroyed = false;

  write(chunk: Uint8Array): boolean {
    if (this.ended || this.destroyed) throw new Error('write after end/destroy');
    this.written.push(Buffer.from(chunk));
    return true;
  }
  end(): void {
    this.ended = true;
  }
  destroy(error?: Error): void {
    this.destroyed = true;
    if (error) this.emit('error', error);
  }
  setTimeout(_ms: number, _cb: () => void): this {
    return this;
  }
  get body(): Buffer {
    return Buffer.concat(this.written);
  }
}

interface FakeCall {
  options: { path?: string; headers?: Record<string, string> };
  request: FakeRequest;
  /** Hand the request the response Node would have delivered. */
  respond(status: number): EventEmitter;
}

class FakeTransport implements LiveTransport {
  calls: FakeCall[] = [];

  request(options: http.RequestOptions, onResponse: (response: http.IncomingMessage) => void): http.ClientRequest {
    const request = new FakeRequest();
    this.calls.push({
      options: options as FakeCall['options'],
      request,
      respond: (status: number) => {
        const response = Object.assign(new EventEmitter(), { statusCode: status });
        onResponse(response as unknown as http.IncomingMessage);
        request.emit('response', response);
        return response;
      },
    });
    return request as unknown as http.ClientRequest;
  }

  get last(): FakeCall {
    return this.calls[this.calls.length - 1];
  }
}

// ---------------------------------------------------------------------------
// tab-side harness (mirrors app/api/stt/live/stream/route.ts)
// ---------------------------------------------------------------------------

interface DownlinkHarness {
  frames: () => { event: string; data: string }[];
  relayFaults: () => { type: string; message: string; retryable: boolean }[];
  transcriptPayloads: () => string[];
  /** Simulate the tab going away (abort signal ⇒ downlink.close()). */
  disconnect: () => void;
}

function openDownlink(session: Session): DownlinkHarness {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start: (c) => {
      controller = c;
    },
  });
  const reader = stream.getReader();
  const raw: string[] = [];
  const decoder = new TextDecoder();
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      raw.push(decoder.decode(value, { stream: true }));
    }
  })();
  const downlink = attachDownlink(session, controller);

  const parsed = () =>
    raw
      .join('')
      .split('\n\n')
      .map((block) => block.trim())
      .filter((block) => block && !block.startsWith(':'))
      .map((block) => {
        let event = 'message';
        let data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        return { event, data };
      });

  return {
    frames: parsed,
    relayFaults: () =>
      parsed()
        .filter((f) => f.event === 'relay')
        .map((f) => JSON.parse(f.data))
        .filter((f) => f.type === 'relay.error'),
    transcriptPayloads: () => parsed().filter((f) => f.event === 'transcript').map((f) => f.data),
    disconnect: () => downlink.close(),
  };
}

function openSessionMust(transport?: LiveTransport): Session {
  const opened = openLiveSession({
    baseUrl: PARAMS.baseUrl,
    model: PARAMS.model,
    language: PARAMS.language,
    apiToken: 'sekret',
    transport,
  });
  if (!opened.ok) throw new Error(`session open failed: ${opened.message}`);
  return opened.session;
}

beforeEach(() => resetLiveRelay());
afterEach(() => {
  resetLiveRelay();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// upstream SSE parsing (the JS twin of the Rust take_sse_payloads)
// ---------------------------------------------------------------------------

describe('createSseParser', () => {
  it('reassembles frames that straddle chunk boundaries and skips noise', () => {
    const payloads: string[] = [];
    const feed = createSseParser((p) => payloads.push(p));

    feed(Buffer.from(': keep-alive\ndata: {"type":"tra'));
    expect(payloads).toEqual([]);
    feed(Buffer.from('nscript.text.delta","delta":"Hi"}\n\ndata: [DONE]\n\ndata: {"a":1}\r\n'));

    expect(payloads).toEqual(['{"type":"transcript.text.delta","delta":"Hi"}', '{"a":1}']);
  });
});

// ---------------------------------------------------------------------------
// server-side session lifecycle
// ---------------------------------------------------------------------------

describe('live relay sessions (server-side duplex leg)', () => {
  it('opens /live lazily on the first audio chunk, with the truthful declaration', async () => {
    const transport = new FakeTransport();
    const session = openSessionMust(transport);
    const tab = openDownlink(session);
    await flush();

    expect(transport.calls).toHaveLength(0); // no inference lock while nobody speaks

    session.appendAudio(new Uint8Array([1, 2, 3, 4]));
    const call = transport.last;
    const path = new URL(call.options.path ?? '/', 'http://audio.test');
    expect(path.pathname).toBe('/v1/audio/transcriptions/live');
    expect(path.searchParams.get('model')).toBe('nemotron-asr-stream');
    expect(path.searchParams.get('sample_rate')).toBe('16000');
    expect(path.searchParams.get('channels')).toBe('1');
    expect(path.searchParams.get('sample_format')).toBe('s16le');
    expect(path.searchParams.get('language')).toBe('zh-CN');
    expect(call.options.headers?.['transfer-encoding']).toBe('chunked');
    expect(call.options.headers?.authorization).toBe('Bearer sekret'); // token stays server-side
    expect([...call.request.body]).toEqual([1, 2, 3, 4]);

    // The tab leg announces itself before anything can be transcribed.
    expect(JSON.parse(tab.frames()[0].data).type).toBe('relay.ready');
  });

  it('keeps one request per utterance: ordered appends, commit terminates, next utterance reopens', async () => {
    const transport = new FakeTransport();
    const session = openSessionMust(transport);
    const tab = openDownlink(session);
    await flush();

    session.appendAudio(new Uint8Array([1, 2]));
    session.appendAudio(new Uint8Array([3]));
    expect(transport.calls).toHaveLength(1);
    expect([...transport.last.request.body]).toEqual([1, 2, 3]);

    const first = transport.last.request;
    session.commit();
    expect(first.ended).toBe(true);

    session.appendAudio(new Uint8Array([9])); // utterance two: a fresh request
    expect(transport.calls).toHaveLength(2);
    expect([...transport.last.request.body]).toEqual([9]);
    expect(tab.relayFaults()).toEqual([]);
  });

  it('forwards upstream deltas verbatim, and a clean final end is not a fault', async () => {
    const transport = new FakeTransport();
    const session = openSessionMust(transport);
    const tab = openDownlink(session);
    await flush();

    session.appendAudio(new Uint8Array([1, 2]));
    const response = transport.last.respond(200);
    response.emit('data', Buffer.from('data: {"type":"transcript.text.delta","delta":"Hello"}\n\ndata: [DONE]\n\n'));
    await flush();
    expect(tab.transcriptPayloads()).toEqual(['{"type":"transcript.text.delta","delta":"Hello"}']);

    response.emit('data', Buffer.from('data: {"type":"transcript.text.done","text":"Hello there"}\n\n'));
    response.emit('end');
    await flush();

    expect(tab.transcriptPayloads()).toEqual([
      '{"type":"transcript.text.delta","delta":"Hello"}',
      '{"type":"transcript.text.done","text":"Hello there"}',
    ]);
    expect(tab.relayFaults()).toEqual([]);
  });

  it('reports a stream that ends without a final — the adapter must not wait forever', async () => {
    const transport = new FakeTransport();
    const session = openSessionMust(transport);
    const tab = openDownlink(session);
    await flush();

    session.appendAudio(new Uint8Array([1, 2]));
    const response = transport.last.respond(200);
    response.emit('data', Buffer.from('data: {"type":"transcript.text.delta","delta":"Half"}\n\n'));
    response.emit('end');
    await flush();

    expect(tab.relayFaults()).toHaveLength(1);
    expect(tab.relayFaults()[0]).toMatchObject({ retryable: true });
    expect(tab.relayFaults()[0].message).toMatch(/without a final/);
  });

  it('classifies upstream refusals: busy shapes retry, refusal shapes do not', async () => {
    for (const [status, retryable] of [[503, true], [502, true], [400, false], [404, false]] as const) {
      resetLiveRelay();
      const transport = new FakeTransport();
      const session = openSessionMust(transport);
      const tab = openDownlink(session);
      await flush();

      session.appendAudio(new Uint8Array([1, 2]));
      const response = transport.last.respond(status);
      response.emit('data', Buffer.from('server_busy: try later'));
      response.emit('end');
      await flush();

      expect(tab.relayFaults(), `status ${status}`).toHaveLength(1);
      expect(tab.relayFaults()[0]).toMatchObject({ retryable });
      expect(tab.relayFaults()[0].message).toContain(String(status));
    }
  });

  it('clear() aborts the utterance without a fault, and its bytes are not resent', async () => {
    const transport = new FakeTransport();
    const session = openSessionMust(transport);
    const tab = openDownlink(session);
    await flush();

    session.appendAudio(new Uint8Array([1, 2]));
    const request = transport.last.request;
    session.clear();
    expect(request.destroyed).toBe(true);
    await flush();
    expect(tab.relayFaults()).toEqual([]); // a deliberate abort is not a fault

    session.appendAudio(new Uint8Array([7])); // next utterance: clean request
    expect([...transport.last.request.body]).toEqual([7]);
  });

  it('a transport error mid-push is a retryable fault (so the utterance goes to batch)', async () => {
    const transport = new FakeTransport();
    const session = openSessionMust(transport);
    const tab = openDownlink(session);
    await flush();

    session.appendAudio(new Uint8Array([1, 2]));
    transport.last.request.emit('error', new Error('ECONNRESET'));
    await flush();

    expect(tab.relayFaults()).toHaveLength(1);
    expect(tab.relayFaults()[0]).toMatchObject({ retryable: true });
    expect(tab.relayFaults()[0].message).toContain('ECONNRESET');
  });

  it('a tab that disappears releases the session (and the model lock) with it', async () => {
    const transport = new FakeTransport();
    const session = openSessionMust(transport);
    const tab = openDownlink(session);
    session.appendAudio(new Uint8Array([1]));
    await flush();
    expect(liveSessionIds()).toContain(session.id);

    tab.disconnect();
    await flush();
    expect(liveSessionIds()).not.toContain(session.id);
    expect(transport.last.request.destroyed).toBe(true);
  });

  it('refuses more than the session cap instead of stacking up held requests', () => {
    const transport = new FakeTransport();
    for (let i = 0; i < MAX_SESSIONS; i++) openSessionMust(transport);
    const overflow = openLiveSession({ baseUrl: PARAMS.baseUrl, model: PARAMS.model, transport });
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) expect(overflow.status).toBe(503);
  });

  it('closeLiveSession tears the request down and forgets the handle', async () => {
    const transport = new FakeTransport();
    const session = openSessionMust(transport);
    session.appendAudio(new Uint8Array([1]));
    const request = transport.last.request;

    closeLiveSession(session.id);
    expect(request.destroyed).toBe(true);
    expect(liveSessionIds()).not.toContain(session.id);
    expect(session.appendAudio(new Uint8Array([2])).ok).toBe(false);
    await flush();
  });
});

// ---------------------------------------------------------------------------
// route contract
// ---------------------------------------------------------------------------

function routeRequest(body: unknown): Request {
  return new Request('http://app.local/api/stt/live', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('/api/stt/live route', () => {
  it('answers a session request with a usable handle', async () => {
    const res = await liveRoutePost(routeRequest({ action: 'session', model: 'nemotron-asr-stream' }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { session?: string };
    expect(typeof body.session).toBe('string');
    expect(liveSessionIds()).toContain(body.session);
  });

  it('rejects a missing session, an unknown session, a bad action and bad audio', async () => {
    expect((await liveRoutePost(routeRequest({ action: 'commit' }))).status).toBe(400);
    expect((await liveRoutePost(routeRequest({ action: 'commit', session: 'nope' }))).status).toBe(404);

    const opened = openLiveSession({ baseUrl: PARAMS.baseUrl, model: PARAMS.model });
    if (!opened.ok) throw new Error('open failed');
    const id = opened.session.id;

    expect((await liveRoutePost(routeRequest({ action: 'teleport', session: id }))).status).toBe(400);
    expect((await liveRoutePost(routeRequest({ action: 'audio', session: id }))).status).toBe(400);
    expect(
      (await liveRoutePost(routeRequest({ action: 'audio', session: id, audio_b64: '!!! not base64 !!!' })))
        .status,
    ).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// browser client (live-http.ts)
// ---------------------------------------------------------------------------

interface RelayFetch {
  /** Actions in dispatch order, with decoded audio sizes where applicable. */
  sent: { action: string; audio?: number }[];
  /** Hold the next POST (so a later append lands while it is in flight). */
  holdNext: () => void;
  /** Release the oldest held POST. */
  resolveNext: (init?: { status?: number; body?: unknown }) => void;
  /** Push one SSE frame down the tab leg. */
  push: (event: string, data: unknown) => void;
  /** End the tab leg, as a dead server leg would. */
  endStream: () => void;
  calls: { url: string; body: Record<string, unknown> }[];
}

function stubRelay(options: { sessionStatus?: number } = {}): RelayFetch {
  const sent: { action: string; audio?: number }[] = [];
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const held: ((r: Response) => void)[] = [];
  let holdArmed = 0;
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
  const encoder = new TextEncoder();

  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof URL ? input.href : input);
    if (url.includes('/stream')) {
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }

    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const action = String(body.action ?? '');
    calls.push({ url, body });
    if (action === 'audio') {
      const b64 = String(body.audio_b64 ?? '');
      sent.push({ action, audio: atob(b64).length });
    } else {
      sent.push({ action });
    }

    if (action === 'session') {
      const status = options.sessionStatus ?? 200;
      return new Response(
        status === 200 ? JSON.stringify({ session: 'sess-1' }) : JSON.stringify({ error: { message: 'no' } }),
        { status },
      );
    }

    if (holdArmed > 0) {
      holdArmed -= 1;
      return await new Promise<Response>((resolve) => held.push(resolve));
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }));

  return {
    sent,
    calls,
    holdNext: () => {
      holdArmed += 1;
    },
    resolveNext: (init = {}) => {
      held.shift()?.(
        new Response(JSON.stringify(init.body ?? { ok: true }), {
          status: init.status ?? 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    },
    push: (event, data) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
    endStream: () => controller.close(),
  };
}

async function openChannel(relay: RelayFetch, events: SttLiveEvent[], relayPath = LIVE_RELAY_PATH) {
  const channel = await createHttpLiveChannel(PARAMS, (e) => events.push(e), relayPath);
  await flush();
  return channel;
}

describe('createHttpLiveChannel (browser half)', () => {
  it('sends the session pin and language, then keeps the legs in order', async () => {
    const relay = stubRelay();
    const events: SttLiveEvent[] = [];
    const channel = await openChannel(relay, events);
    expect(channel).not.toBeNull();
    expect(relay.calls[0].body).toMatchObject({
      action: 'session',
      model: 'nemotron-asr-stream',
      language: 'zh-CN',
    });

    channel!.append(new Uint8Array(64));
    channel!.commit();
    await flush(5);
    expect(relay.sent.map((s) => s.action)).toEqual(['session', 'audio', 'commit']);

    channel!.close();
    await flush();
    expect(relay.sent.map((s) => s.action)).toEqual(['session', 'audio', 'commit', 'close']);
  });

  it('coalesces chunks that arrive while a POST is in flight (one request per gap)', async () => {
    const relay = stubRelay();
    const events: SttLiveEvent[] = [];
    const channel = (await openChannel(relay, events))!;

    relay.holdNext();
    channel.append(new Uint8Array(64)); // dispatched, held
    channel.append(new Uint8Array(64)); // queued behind it
    channel.append(new Uint8Array(64)); // merged with the queued one
    relay.resolveNext();
    await flush(5);

    expect(relay.sent.filter((s) => s.action === 'audio').map((s) => s.audio)).toEqual([64, 128]);
    channel.close();
    await flush();
  });

  it('clear() drops undispatched audio so a discarded utterance never reaches /live', async () => {
    const relay = stubRelay();
    const events: SttLiveEvent[] = [];
    const channel = (await openChannel(relay, events))!;

    relay.holdNext();
    channel.append(new Uint8Array(64)); // in flight
    channel.append(new Uint8Array(64)); // still queued when the VAD resets
    channel.clear();
    relay.resolveNext();
    await flush(5);

    expect(relay.sent.map((s) => s.action)).toEqual(['session', 'audio', 'clear']);
    channel.close();
    await flush();
  });

  it('relay.error frames become faults, honouring the server retryable flag', async () => {
    const relay = stubRelay();
    const events: SttLiveEvent[] = [];
    const channel = (await openChannel(relay, events))!;

    relay.push('transcript', { type: 'transcript.text.delta', delta: 'Hello' });
    relay.push('relay', { type: 'relay.error', message: 'POST /live -> 400: nope', retryable: false });
    await flush();

    expect(events[0]).toEqual({
      kind: 'data',
      payload: JSON.stringify({ type: 'transcript.text.delta', delta: 'Hello' }),
    });
    expect(events[1]).toEqual({ kind: 'fault', retryable: false, message: 'live relay: POST /live -> 400: nope' });
    channel.close();
    await flush();
  });

  it('a failed audio POST is a retryable fault — the adapter re-submits to batch', async () => {
    const relay = stubRelay();
    const events: SttLiveEvent[] = [];
    const channel = (await openChannel(relay, events))!;

    relay.holdNext();
    channel.append(new Uint8Array(64));
    relay.resolveNext({ status: 502, body: { error: { message: 'bad gateway' } } });
    await flush(5);

    expect(events.filter((e) => e.kind === 'fault')).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'fault', retryable: true });
    channel.close();
    await flush();
  });

  it('a downlink that dies mid-capture is reported, never silently ignored', async () => {
    const relay = stubRelay();
    const events: SttLiveEvent[] = [];
    const channel = (await openChannel(relay, events))!;

    relay.endStream();
    await flush(5);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'fault', retryable: true });
    channel.close();
    await flush();
  });

  it('no relay on this deployment ⇒ no channel and no faults: finals-only stands', async () => {
    const relay = stubRelay({ sessionStatus: 404 });
    const events: SttLiveEvent[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(await createHttpLiveChannel(PARAMS, (e) => events.push(e), LIVE_RELAY_PATH)).toBeNull();
    await flush();

    expect(events).toEqual([]); // finals-only is a posture, not a fault
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('close() releases the session and seals the channel', async () => {
    const relay = stubRelay();
    const events: SttLiveEvent[] = [];
    const channel = (await openChannel(relay, events))!;

    channel.close();
    await flush(5);
    expect(relay.sent.map((s) => s.action)).toEqual(['session', 'close']);

    channel.append(new Uint8Array(64)); // sealed: nothing more may go out
    channel.commit();
    await flush(5);
    expect(relay.sent.map((s) => s.action)).toEqual(['session', 'close']);
  });

  it('talks to the configured relay path', async () => {
    const relay = stubRelay();
    const events: SttLiveEvent[] = [];
    await openChannel(relay, events, 'http://app.test:3000/api/stt/live');
    expect(relay.calls[0].url).toBe('http://app.test:3000/api/stt/live');
  });
});
