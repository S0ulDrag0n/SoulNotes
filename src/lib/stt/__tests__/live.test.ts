// ---------------------------------------------------------------------------
// Live streaming seam tests (audio.cpp `/live` partials)
// ---------------------------------------------------------------------------
// The pure parts of `live.ts` (fractional 24→16 streaming resampler, `/live`
// query, delta→cumulative mapping, URL resolution, WebSocket bridge frames)
// plus the adapter's live path inside `AudioCppSocket`: cumulative partial wire
// events, one final per utterance, the commit-then-clear pair the hook sends at
// speech end, the batch re-submit fault ladder, mid-utterance bridge warm-up,
// and the latch-off that restores the shipped finals-only posture.
//
// What this CANNOT cover (no mic, no real server here): the live server itself
// (spike-proven, plans/audiocpp-stt-migration.md) and the Rust `stt_live`
// reqwest/Channel paths (pure helpers covered by Rust tests). Manual-QA
// checklist: plans/audiocpp-stt-migration.md §Live capture QA (manual).
// ---------------------------------------------------------------------------
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  buildLiveQuery,
  bytesToBase64,
  createWsLiveChannel,
  int16LEBytes,
  LIVE_FAULT_LIMIT,
  LiveUtteranceText,
  mapLivePayload,
  resolveLiveWsUrl,
  setSttLiveChannelFactory,
  StreamResampler24to16,
  type SttLiveChannel,
  type SttLiveEvent,
} from '../live';
import { AUDIO_CPP_BACKEND } from '../audiocpp';
import { setTranscriptTransport, type SttBatchRequest } from '../transport';
import { parseOpenAIRealtimeMessage } from '../wire';
import { downsample24to16 } from '@/lib/vad-service';
import { __resetSttRequestQueueForTests } from '../request-queue';
import { setUtteranceAnalyzer } from '../utterance-analyzer';
import { int16ToBase64 } from '@/utils/audio';
import type { SttServerParams, SttSocketLike } from '../types';

const PARAMS: SttServerParams = {
  baseUrl: 'http://audio.test:10109',
  model: 'nemotron-asr-stream',
  language: 'zh-CN',
};

/** Deterministic speech-shaped 24kHz test tone. */
function tone24k(samples: number, freq = 220): Int16Array {
  const out = new Int16Array(samples);
  for (let i = 0; i < samples; i++) {
    out[i] = Math.round(8000 * Math.sin((2 * Math.PI * freq * i) / 24000));
  }
  return out;
}

// ---------------------------------------------------------------------------
// streaming resampler
// ---------------------------------------------------------------------------

describe('StreamResampler24to16 — per-frame streaming, whole-utterance accuracy', () => {
  it('matches a one-shot utterance resample exactly, in small frames', () => {
    const pcm24 = tone24k(24000); // 1s
    const oneShot = downsample24to16(pcm24);

    const resampler = new StreamResampler24to16();
    const streamed: number[] = [];
    for (let offset = 0; offset < pcm24.length; offset += 160) {
      const frame = pcm24.subarray(offset, Math.min(offset + 160, pcm24.length));
      for (const sample of resampler.push(frame)) streamed.push(sample);
    }

    // A naive per-frame `downsample24to16` drops a fraction of a sample every
    // frame (~1ms of drift per second of speech). The fractional carry makes
    // the stream and the one-shot agree sample for sample.
    expect(streamed.length).toBe(oneShot.length);
    expect(streamed).toEqual(Array.from(oneShot));
  });

  it('carries interpolation across frame boundaries (values, not just counts)', () => {
    // A linear ramp makes interpolation sensitive to WHICH input pair is used,
    // so mishandled boundaries show up as wrong values, not just wrong length.
    const ramp = new Int16Array(9);
    for (let i = 0; i < ramp.length; i++) ramp[i] = i * 1000;

    const resampler = new StreamResampler24to16();
    const streamed = [
      ...resampler.push(ramp.subarray(0, 2)),
      ...resampler.push(ramp.subarray(2, 5)),
      ...resampler.push(ramp.subarray(5, 9)),
    ];

    expect(streamed).toEqual(Array.from(downsample24to16(ramp)));
  });

  it('ignores empty pushes, and reset() drops history between utterances', () => {
    const pcm = tone24k(600);
    const alone = Array.from(new StreamResampler24to16().push(pcm));

    const reused = new StreamResampler24to16();
    reused.push(tone24k(333, 440)); // previous utterance leftovers
    reused.push(new Int16Array(0)); // empty frames are no-ops
    reused.reset();
    expect(Array.from(reused.push(pcm))).toEqual(alone);
  });

  it('streams single-sample frames too (300 in → 200 out, no loss)', () => {
    const resampler = new StreamResampler24to16();
    let produced = 0;
    for (let i = 0; i < 300; i++) produced += resampler.push(tone24k(1)).length;
    expect(produced).toBe(200);
  });
});

describe('int16LEBytes / bytesToBase64 — raw PCM payloads', () => {
  it('encodes little-endian PCM16 (the /live body format)', () => {
    expect(Array.from(int16LEBytes(new Int16Array([1, -2, 258])))).toEqual([1, 0, 0xfe, 0xff, 2, 1]);
  });

  it('base64s bytes identically to the pipeline’s frame encoder', () => {
    const pcm = tone24k(500);
    expect(bytesToBase64(int16LEBytes(pcm))).toBe(int16ToBase64(pcm));
  });
});

// ---------------------------------------------------------------------------
// /live query + bridge URL resolution
// ---------------------------------------------------------------------------

describe('buildLiveQuery — truthful stream declaration', () => {
  it('declares 16kHz mono s16le (the resampler output, not the pipeline rate)', () => {
    expect(buildLiveQuery({ model: 'nemotron-asr-stream', language: 'zh-CN' })).toEqual({
      model: 'nemotron-asr-stream',
      sample_rate: '16000',
      channels: '1',
      sample_format: 's16le',
      language: 'zh-CN',
    });
  });

  it('omits the language for empty/auto so the server auto-detects', () => {
    for (const language of ['', '   ', 'auto', 'AUTO', undefined]) {
      expect(buildLiveQuery({ model: 'm', language })).not.toHaveProperty('language');
    }
  });
});

describe('resolveLiveWsUrl — bridge addressing', () => {
  const httpLocation = { protocol: 'http:', host: 'app.local:3000' } as Location;
  const httpsLocation = { protocol: 'https:', host: 'app.example' } as Location;

  it('upgrades a same-origin path to ws (and wss under https)', () => {
    expect(resolveLiveWsUrl('/api/stt/live', httpLocation)).toBe('ws://app.local:3000/api/stt/live');
    expect(resolveLiveWsUrl('/api/stt/live', httpsLocation)).toBe('wss://app.example/api/stt/live');
  });

  it('passes an absolute bridge URL through untouched', () => {
    expect(resolveLiveWsUrl(' ws://10.0.0.9:10110/live ', httpsLocation)).toBe('ws://10.0.0.9:10110/live');
  });
});

// ---------------------------------------------------------------------------
// /live SSE payload → pipeline contract
// ---------------------------------------------------------------------------

describe('mapLivePayload — incremental deltas become cumulative partials', () => {
  it('accumulates delta pieces into the cumulative text the pipeline expects', () => {
    const text = new LiveUtteranceText();
    const first = mapLivePayload(JSON.stringify({ type: 'transcript.text.delta', delta: 'Good morning' }), text);
    const second = mapLivePayload(JSON.stringify({ type: 'transcript.text.delta', delta: '.  To' }), text);

    expect(first).toEqual({ kind: 'partial', text: 'Good morning' });
    // The pipeline REPLACES the interim line per partial, so forwarding raw
    // pieces would flash one fragment at a time: the cumulative form is it.
    expect(second).toEqual({ kind: 'partial', text: 'Good morning.  To' });
    expect(text.text).toBe('Good morning.  To');
  });

  it('prefers the server final text, falling back to what was accumulated', () => {
    const withServer = new LiveUtteranceText();
    withServer.add('Hel');
    expect(
      mapLivePayload(JSON.stringify({ type: 'transcript.text.done', text: 'Hello world' }), withServer),
    ).toEqual({ kind: 'final', text: 'Hello world' });

    const withoutServer = new LiveUtteranceText();
    withoutServer.add('Hello');
    withoutServer.add(' there');
    expect(mapLivePayload(JSON.stringify({ type: 'transcript.text.done' }), withoutServer))
      .toEqual({ kind: 'final', text: 'Hello there' });
  });

  it('ignores keep-alives, unknown events, blank deltas and junk payloads', () => {
    const text = new LiveUtteranceText();
    for (const raw of [
      'not json', '[DONE]', 'null', '"a string"', '{}',
      JSON.stringify({ type: 'transcript.text.delta', delta: '' }),
      JSON.stringify({ type: 'some.future.event', foo: 1 }),
    ]) {
      expect(mapLivePayload(raw, text)).toEqual({ kind: 'ignored' });
    }
    expect(text.isEmpty).toBe(true);
  });

  it('maps onto the OpenAI-realtime wire shapes the capture pipeline parses', () => {
    const partial = parseOpenAIRealtimeMessage(JSON.stringify({
      type: 'conversation.item.input_audio_transcription.delta',
      delta: 'Good morning',
    }));
    expect(partial?.transcript).toEqual({ text: 'Good morning', isFinal: false });

    // A discarded utterance carries no transcript: it drops the interim line.
    expect(parseOpenAIRealtimeMessage(JSON.stringify({ type: 'input_audio_buffer.cleared' })))
      .toEqual({ discardPartial: true });
  });
});

// ---------------------------------------------------------------------------
// WebSocket bridge frame dialect
// ---------------------------------------------------------------------------

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  static instances: FakeSocket[] = [];

  readyState = FakeSocket.CONNECTING;
  binaryType = 'blob';
  sent: Array<string | Uint8Array> = [];
  closed: { code: number; reason: string } | null = null;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ''): void {
    this.closed = { code, reason };
    this.readyState = FakeSocket.CLOSED;
  }

  // --- test-side helpers -------------------------------------------------
  accept(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.({});
  }
  serverEvent(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
  die(code = 1006): void {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code, reason: '' });
  }
  textFrames(): string[] {
    return this.sent.filter((f): f is string => typeof f === 'string');
  }
  binaryFrames(): Uint8Array[] {
    return this.sent.filter((f): f is Uint8Array => typeof f !== 'string');
  }
}

describe('createWsLiveChannel — bridge frame dialect', () => {
  afterEach(() => {
    FakeSocket.instances = [];
    vi.unstubAllGlobals();
  });

  function openBridge(events: SttLiveEvent[]) {
    vi.stubGlobal('WebSocket', FakeSocket);
    const channel = createWsLiveChannel('ws://bridge.test/live', PARAMS, (e) => events.push(e));
    // Newest instance: several bridges can exist inside one test.
    return { channel, socket: FakeSocket.instances[FakeSocket.instances.length - 1], events };
  }

  it('puts model, sample rate and language on the bridge URL', () => {
    const { socket } = openBridge([]);
    const url = new URL(socket.url);
    expect(url.pathname).toBe('/live');
    expect(url.searchParams.get('model')).toBe('nemotron-asr-stream');
    expect(url.searchParams.get('sample_rate')).toBe('16000');
    expect(url.searchParams.get('channels')).toBe('1');
    expect(url.searchParams.get('sample_format')).toBe('s16le');
    expect(url.searchParams.get('language')).toBe('zh-CN');
    expect(socket.binaryType).toBe('arraybuffer');
  });

  it('sends binary PCM frames plus JSON commit/clear control frames', () => {
    const { channel, socket } = openBridge([]);
    socket.accept();
    channel.append(int16LEBytes(new Int16Array([1, 2, 3])));
    channel.commit();
    channel.clear();

    const binary = socket.binaryFrames();
    expect(binary).toHaveLength(1);
    expect(Array.from(binary[0])).toEqual([1, 0, 2, 0, 3, 0]);
    expect(socket.textFrames().map((f) => JSON.parse(f).type)).toEqual(['commit', 'clear']);
  });

  it('forwards bridge events verbatim as data, and relay errors as retryable faults', () => {
    const { socket, events } = openBridge([]);
    socket.accept();
    socket.serverEvent({ type: 'transcript.text.delta', delta: 'Hello' });
    socket.serverEvent({ type: 'relay.error', message: 'upstream 503 server_busy' });

    expect(events[0]).toEqual({
      kind: 'data',
      payload: JSON.stringify({ type: 'transcript.text.delta', delta: 'Hello' }),
    });
    expect(events[1]).toMatchObject({ kind: 'fault', retryable: true });
    expect(String((events[1] as { message: string }).message)).toContain('server_busy');
  });

  it('a bridge that never opened is a shape problem (non-retryable); a dropped one is not', () => {
    const { socket, events } = openBridge([]);
    socket.die(1006);
    expect(events[0]).toMatchObject({ kind: 'fault', retryable: false });

    const reopened = openBridge([]);
    reopened.socket.accept();
    reopened.socket.die(1011);
    expect(reopened.events[0]).toMatchObject({ kind: 'fault', retryable: true });
  });

  it('drops frames while still connecting, and close() is idempotent', () => {
    const { channel, socket } = openBridge([]);
    channel.append(int16LEBytes(new Int16Array([7]))); // CONNECTING → not queued
    channel.commit();
    expect(socket.sent).toHaveLength(0);

    channel.close();
    expect(socket.closed).toMatchObject({ code: 1000 });
    channel.close();
    expect(socket.closed).toMatchObject({ code: 1000 });
  });
});

// ---------------------------------------------------------------------------
// adapter integration: the live path inside AudioCppSocket
// ---------------------------------------------------------------------------

/** Stand-in for the platform bridge; the factory hands the adapter its callback. */
class FakeLiveChannel implements SttLiveChannel {
  appends: Uint8Array[] = [];
  commits = 0;
  clears = 0;
  closes = 0;

  constructor(private readonly emit: (event: SttLiveEvent) => void) {}

  append(bytes: Uint8Array): void {
    this.appends.push(bytes);
  }
  commit(): void {
    this.commits += 1;
  }
  clear(): void {
    this.clears += 1;
  }
  close(): void {
    this.closes += 1;
  }

  get appendedBytes(): number {
    return this.appends.reduce((total, b) => total + b.length, 0);
  }
  appendedPcm16(): Int16Array {
    const bytes = new Uint8Array(this.appendedBytes);
    let offset = 0;
    for (const chunk of this.appends) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    const view = new DataView(bytes.buffer);
    const out = new Int16Array(bytes.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true);
    return out;
  }

  delta(text: string): void {
    this.emit({ kind: 'data', payload: JSON.stringify({ type: 'transcript.text.delta', delta: text }) });
  }
  done(text: string): void {
    this.emit({ kind: 'data', payload: JSON.stringify({ type: 'transcript.text.done', text }) });
  }
  fault(message: string, retryable = true): void {
    this.emit({ kind: 'fault', retryable, message });
  }
}

interface LiveHarness {
  socket: SttSocketLike;
  /** The bridge the adapter received (null until the factory resolves). */
  bridge(): FakeLiveChannel | null;
  /** Deferred case: hand the adapter its bridge now (mid-utterance warm-up). */
  resolveBridge(): FakeLiveChannel;
  batchCalls: SttBatchRequest[];
  events: () => Record<string, unknown>[];
  eventOfType: (type: string) => Record<string, unknown> | undefined;
  open: () => Promise<void>;
  appendPcm: (pcm24: Int16Array) => void;
  commit: () => void;
  clear: () => void;
  settled: (ms?: number) => Promise<void>;
}

function openLiveShim(options: {
  /** false ⇒ the platform offers no live bridge at all. */
  bridge?: boolean;
  /** Resolve the bridge later than the socket opens. */
  deferBridge?: boolean;
  batchText?: string;
} = {}): LiveHarness {
  // GET /health gates the shim's OPEN state.
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input instanceof URL ? input.href : input);
    if (url.includes('/health')) {
      return new Response(
        JSON.stringify({ status: 'ok', version: 'dev', models: ['nemotron-asr-stream'] }),
        { status: 200 },
      );
    }
    throw new Error(`unexpected fetch in live test: ${url}`);
  }));

  let created: FakeLiveChannel | null = null;
  let release: ((channel: SttLiveChannel | null) => void) | null = null;
  /** The adapter's live-event callback, as handed to the factory. */
  let liveEmit: ((event: SttLiveEvent) => void) | null = null;

  if (options.bridge === false) {
    setSttLiveChannelFactory(async () => null);
  } else if (options.deferBridge) {
    setSttLiveChannelFactory((_params, onEvent) => {
      liveEmit = onEvent;
      return new Promise<SttLiveChannel | null>((resolve) => {
        release = (channel) => {
          created = channel as FakeLiveChannel | null;
          resolve(channel);
        };
      });
    });
  } else {
    setSttLiveChannelFactory(async (_params, onEvent) => {
      liveEmit = onEvent;
      created = new FakeLiveChannel(onEvent);
      return created;
    });
  }

  const batchCalls: SttBatchRequest[] = [];
  setTranscriptTransport(async (req) => {
    batchCalls.push(req);
    return new Response(JSON.stringify({ text: options.batchText ?? 'batch fallback text' }), { status: 200 });
  });

  const connection = AUDIO_CPP_BACKEND.openConnection(PARAMS);
  const socket = connection.createSocket!();

  const seen: Record<string, unknown>[] = [];
  socket.onmessage = (ev) => seen.push(JSON.parse(ev.data) as Record<string, unknown>);

  return {
    socket,
    bridge: () => created,
    resolveBridge: () => {
      // The bridge is created late, exactly like a slow WS connect or IPC open.
      created = new FakeLiveChannel((event) => liveEmit?.(event));
      release?.(created);
      return created;
    },
    batchCalls,
    events: () => seen.slice(),
    eventOfType: (type) => seen.find((event) => event.type === type),
    open: () =>
      new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve();
        socket.onerror = () => reject(new Error('live shim failed to open'));
      }),
    appendPcm: (pcm24) =>
      socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(pcm24) })),
    commit: () => socket.send(connection.commitPayload),
    clear: () => socket.send(connection.clearPayload),
    settled: (ms = 10) => new Promise((r) => setTimeout(r, ms)),
  };
}

describe('audio-cpp adapter live path', () => {
  afterEach(() => {
    __resetSttRequestQueueForTests();
    setUtteranceAnalyzer(null);
    setSttLiveChannelFactory(null);
    setTranscriptTransport(null);
    vi.unstubAllGlobals();
  });

  it('queues a second source behind the first source live utterance (no concurrent /live pushes)', async () => {
    const mic = openLiveShim();
    const system = openLiveShim();
    // Attach both open handlers before any microtask fires (the health probe
    // completes in a microtask, so sequential awaits would miss the second).
    await Promise.all([mic.open(), system.open()]);
    const micBridge = mic.bridge()!;
    const sysBridge = system.bridge()!;

    // Mic speaks first and holds the server turn.
    mic.appendPcm(tone24k(2400));
    // System audio arrives while mic is still streaming: it must buffer only.
    system.appendPcm(tone24k(2400));
    system.commit();
    await system.settled();
    expect(micBridge.appends).toHaveLength(1);
    expect(sysBridge.appends).toHaveLength(0);
    expect(sysBridge.commits).toBe(0);

    // Mic commits and finishes → system's buffered utterance replays + commits.
    mic.commit();
    micBridge.done('mic utterance');
    await system.settled();
    expect(sysBridge.appends).toHaveLength(1);
    expect(sysBridge.commits).toBe(1);

    sysBridge.done('system utterance');
    await system.settled();
    expect(system.eventOfType('conversation.item.input_audio_transcription.completed')).toMatchObject({
      transcript: 'system utterance',
    });
  });

  it('keeps a queued committed utterance isolated from the next open utterance buffer', async () => {
    const mic = openLiveShim();
    const system = openLiveShim();
    await Promise.all([mic.open(), system.open()]);
    const micBridge = mic.bridge()!;
    const sysBridge = system.bridge()!;

    // System holds the turn first.
    system.appendPcm(new Int16Array(2400).fill(3000));
    // Mic completes utterance A while system is still streaming -> queued.
    mic.appendPcm(new Int16Array(2400).fill(1000));
    mic.commit();
    // Mic starts speaking again (utterance B) before A gets its turn.
    mic.appendPcm(new Int16Array(2400).fill(2000));
    expect(micBridge.appends).toHaveLength(0);

    // System finishes → mic's committed utterance A replays alone (not B).
    system.commit();
    sysBridge.done('system done');
    await system.settled();
    expect(micBridge.appends).toHaveLength(1);
    expect(Array.from(micBridge.appendedPcm16()).every((v) => v === 1000)).toBe(true);
    expect(micBridge.commits).toBe(1);

    // A finishes → utterance B's buffered audio gets its own turn + commit.
    micBridge.done('utterance A');
    await system.settled();
    expect(micBridge.appends).toHaveLength(2);
    const all = Array.from(micBridge.appendedPcm16());
    expect(all).toHaveLength(3200); // 2 × 1600 (24k→16k)
    expect(all.slice(0, 1600).every((v) => v === 1000)).toBe(true);
    expect(all.slice(1600).every((v) => v === 2000)).toBe(true);
    mic.commit();
    expect(micBridge.commits).toBe(2);
  });

  it('attaches the utterance voice analysis to its final (live path)', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;
    const analysed: number[] = [];
    setUtteranceAnalyzer(async (pcm24) => {
      analysed.push(pcm24.length);
      return { id: 'voice-1', score: 0.91, uncertain: false };
    });

    h.appendPcm(tone24k(2400));
    h.commit();
    bridge.done('hello there');
    await h.settled();

    expect(h.eventOfType('conversation.item.input_audio_transcription.completed')).toMatchObject({
      transcript: 'hello there',
      speaker: { id: 'voice-1', score: 0.91, uncertain: false },
    });
    expect(analysed[0]).toBe(2400); // the whole committed utterance, at 24 kHz
  });

  it('a final waiting on its analysis keeps wire order against the next utterance', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;
    let release!: (value: { id: string; score: number; uncertain: boolean }) => void;
    setUtteranceAnalyzer(
      () => new Promise((resolve) => { release = resolve; }),
    );

    h.appendPcm(tone24k(2400));
    h.commit();
    bridge.done('first');
    // The next utterance starts (and shows a partial) while the analysis runs.
    h.appendPcm(tone24k(2400));
    bridge.delta('second');
    await h.settled();

    const held = h.events().map((event) => event.type);
    expect(held).not.toContain('conversation.item.input_audio_transcription.delta');
    expect(held).not.toContain('conversation.item.input_audio_transcription.completed');

    release({ id: 'voice-1', score: 0.9, uncertain: false });
    await h.settled();
    const types = h.events().map((event) => event.type);
    const finalAt = types.indexOf('conversation.item.input_audio_transcription.completed');
    const deltaAt = types.indexOf('conversation.item.input_audio_transcription.delta');
    expect(finalAt).toBeGreaterThanOrEqual(0);
    expect(deltaAt).toBeGreaterThan(finalAt);
  });

  it('a slow analysis never holds the final back', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;
    setUtteranceAnalyzer(() => new Promise(() => {})); // never settles

    h.appendPcm(tone24k(2400));
    h.commit();
    bridge.done('still delivered');
    await h.settled(1700); // just past the 1.5s analysis budget

    expect(h.eventOfType('conversation.item.input_audio_transcription.completed')).toMatchObject({
      transcript: 'still delivered',
    });
    expect(h.eventOfType('conversation.item.input_audio_transcription.completed')!.speaker).toBeUndefined();
  });

  it('the batch path attaches the analysis too', async () => {
    const h = openLiveShim({ bridge: false });
    await h.open();
    setUtteranceAnalyzer(async () => ({ id: 'voice-2', score: 0.8, uncertain: true }));

    h.appendPcm(tone24k(2400));
    h.commit();
    await h.settled(30);

    expect(h.eventOfType('conversation.item.input_audio_transcription.completed')).toMatchObject({
      speaker: { id: 'voice-2', score: 0.8, uncertain: true },
    });
  });

  it('streams cumulative partials plus one final, and never calls the batch endpoint', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;

    h.appendPcm(tone24k(2400));
    h.appendPcm(tone24k(2400));
    h.commit();

    bridge.delta('Good morning');
    await h.settled();
    bridge.delta('.  Today we review');
    await h.settled();
    bridge.done('Good morning.  Today we review the numbers');
    await h.settled();

    const partials = h.events().filter((e) => e.type === 'conversation.item.input_audio_transcription.delta');
    expect(partials.map((p) => p.delta)).toEqual(['Good morning', 'Good morning.  Today we review']);

    const finals = h.events().filter((e) => e.type === 'conversation.item.input_audio_transcription.completed');
    expect(finals).toHaveLength(1);
    expect(finals[0]).toMatchObject({
      transcript: 'Good morning.  Today we review the numbers',
      item_id: expect.stringMatching(/^acpp-\d+$/), // stable id → dedupe holds
    });

    expect(bridge.commits).toBe(1);
    expect(h.batchCalls).toHaveLength(0); // live finals only — no batch POST
  });

  it('pushes the 24kHz utterance resampled to 16kHz (truthful sample_rate)', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;

    const utterance = tone24k(720); // 30ms
    h.appendPcm(utterance.subarray(0, 300));
    h.appendPcm(utterance.subarray(300, 720));
    await h.settled();

    expect(bridge.appendedPcm16()).toEqual(downsample24to16(utterance));
    expect(bridge.appendedBytes).toBe(downsample24to16(utterance).length * 2);
  });

  it('does not abort a committing utterance when the hook pairs commit+clear', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;

    h.appendPcm(tone24k(2400));
    h.commit();
    h.clear(); // sendCommitAndClear: the trailing clear is bookkeeping
    await h.settled();

    expect(bridge.commits).toBe(1);
    expect(bridge.clears).toBe(0); // aborting here would throw the final away
    expect(h.batchCalls).toHaveLength(0);

    bridge.done('kept intact'); // the final still lands afterwards
    await h.settled();
    expect(h.eventOfType('conversation.item.input_audio_transcription.completed'))
      .toMatchObject({ transcript: 'kept intact' });
  });

  it('a lone clear aborts the request and discards the partial it showed', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;

    h.appendPcm(tone24k(2400));
    await h.settled();
    bridge.delta('hallucinated noise');
    await h.settled();
    h.clear(); // VAD anti-hallucination reset, nothing committed
    await h.settled();

    expect(bridge.clears).toBe(1);
    expect(bridge.commits).toBe(0);
    expect(h.eventOfType('input_audio_buffer.cleared')).toBeDefined(); // panel drops the line
    expect(h.eventOfType('conversation.item.input_audio_transcription.completed')).toBeUndefined();
    expect(h.batchCalls).toHaveLength(0); // a discarded utterance is not transcribed
  });

  it('re-submits a faulted live utterance to batch — final text is never lost', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;

    const utterance = tone24k(4800);
    h.appendPcm(utterance.subarray(0, 2400));
    h.appendPcm(utterance.subarray(2400));
    h.commit();
    await h.settled();

    bridge.fault('POST /live -> 502', true);
    await h.settled(30);

    expect(h.batchCalls).toHaveLength(1);
    // The batch retry carries the SAME audio that had gone to /live.
    expect(h.batchCalls[0].wav.size).toBe(44 + downsample24to16(utterance).length * 2);
    expect(h.batchCalls[0].model).toBe('nemotron-asr-stream');
    expect(h.eventOfType('conversation.item.input_audio_transcription.completed'))
      .toMatchObject({ transcript: 'batch fallback text' });
  });

  it('stops asking a server that cannot do /live after one non-retryable fault', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;

    h.appendPcm(tone24k(2400));
    await h.settled();
    bridge.fault('POST /live -> 400 requires an incrementally delivered body', false);
    await h.settled();

    expect(bridge.closes).toBe(1); // bridge released
    const pushedBeforeFault = bridge.appends.length;

    h.appendPcm(tone24k(2400)); // next utterance: finals-only batch
    h.commit();
    await h.settled(30);

    expect(bridge.appends).toHaveLength(pushedBeforeFault);
    expect(h.batchCalls).toHaveLength(1);
  });

  it('tolerates a retryable flake, gives up only at the fault streak limit', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;

    h.appendPcm(tone24k(2400));
    await h.settled();

    for (let i = 0; i < LIVE_FAULT_LIMIT - 1; i++) {
      bridge.fault('transient upstream reset', true);
      await h.settled();
    }
    expect(bridge.closes).toBe(0); // one flake is not a verdict

    for (let i = LIVE_FAULT_LIMIT - 1; i < LIVE_FAULT_LIMIT; i++) {
      bridge.fault('transient upstream reset', true);
      await h.settled();
    }
    expect(bridge.closes).toBe(1);
  });

  it('a bridge that warms up mid-utterance replays the utterance head', async () => {
    const h = openLiveShim({ deferBridge: true });
    await h.open();

    const utterance = tone24k(3600);
    h.appendPcm(utterance.subarray(0, 1800));
    await h.settled();
    expect(h.bridge()).toBeNull(); // bridge still absent

    const bridge = h.resolveBridge();
    await h.settled(30);
    h.appendPcm(utterance.subarray(1800));
    await h.settled();

    // What reached the bridge is the WHOLE utterance, in order, resampled once.
    expect(bridge.appendedPcm16()).toEqual(downsample24to16(utterance));
  });

  it('no bridge on this platform ⇒ finals-only exactly as shipped', async () => {
    const h = openLiveShim({ bridge: false });
    await h.open();

    h.appendPcm(tone24k(2400));
    h.commit();
    await h.settled(30);

    expect(h.batchCalls).toHaveLength(1);
    expect(h.eventOfType('conversation.item.input_audio_transcription.completed'))
      .toMatchObject({ transcript: 'batch fallback text' });
    expect(h.eventOfType('conversation.item.input_audio_transcription.delta')).toBeUndefined();
  });

  it('close() releases the bridge and its in-flight request', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;

    h.appendPcm(tone24k(2400));
    h.commit();
    await h.settled();
    h.socket.close();

    expect(bridge.closes).toBe(1);
  });

  it('forces a commit on a never-committed live utterance (max-buffer valve)', async () => {
    const h = openLiveShim();
    await h.open();
    const bridge = h.bridge()!;

    // 61s of audio in 1s frames: the valve must finalize, not grow forever.
    for (let second = 0; second < 61; second++) h.appendPcm(tone24k(24000));
    await h.settled(30);

    expect(bridge.commits).toBeGreaterThanOrEqual(1);
    expect(h.batchCalls).toHaveLength(0); // still served by the live path
  });
});
