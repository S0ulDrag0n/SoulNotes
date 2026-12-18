// ---------------------------------------------------------------------------
// Seam selection + connection contract tests (audio.cpp era)
// ---------------------------------------------------------------------------
// Registry selection, the audio-cpp frame contract, the batch shim's wire
// synthesis (commit → POST → fabricated `completed` with acpp-<n> item ids),
// busy/auth/language-rejection error shaping, clear-drop semantics, the
// max-buffer safety valve, and the injectable transport seam Phase 2 plugs
// tauri-plugin-http into.
// ---------------------------------------------------------------------------
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { selectSttBackend, STT_BACKENDS, DEFAULT_STT_BACKEND_ID } from '../registry';
import { AUDIO_CPP_BACKEND } from '../audiocpp';
import {
  getTranscriptTransport,
  setTranscriptTransport,
  relayTranscriptTransport,
  normalizeAsrLanguage,
  buildTranscribeForm,
  type SttBatchRequest,
} from '../transport';
import { buildPcmWavBytes, buildSilenceProbeWav, isModelPinned, parseOpenAIRealtimeMessage } from '../wire';
import { setSttLiveChannelFactory } from '../live';
import { int16ToBase64 } from '@/utils/audio';
import { nextRetryDelayMs } from '../retry';
import type { SttBackend, SttServerParams, SttSocketLike } from '../types';

const PARAMS: SttServerParams = {
  baseUrl: 'http://audio.test:10109',
  model: 'nemotron-asr-stream',
  language: 'zh-CN',
};

describe('selectSttBackend (config-driven seam selection)', () => {
  it('defaults to audio-cpp when no backend is configured', () => {
    const selection = selectSttBackend(undefined);
    expect(selection.resolvedId).toBe('audio-cpp');
    expect(selection.requestedId).toBe('');
    expect(selection.warning).toBeUndefined();
  });

  it('treats a blank config value as unset (default backend)', () => {
    const selection = selectSttBackend('   ');
    expect(selection.resolvedId).toBe('audio-cpp');
    expect(selection.warning).toBeUndefined();
  });

  it('resolves the registered backend by id', () => {
    const selection = selectSttBackend('audio-cpp');
    expect(selection.backend.id).toBe('audio-cpp');
    expect(selection.resolvedId).toBe('audio-cpp');
    expect(selection.warning).toBeUndefined();
  });

  it('falls back to the default with a warning for an unknown configured id', () => {
    const selection = selectSttBackend('whisper-cpp');
    expect(selection.resolvedId).toBe('audio-cpp');
    expect(selection.backend.id).toBe('audio-cpp');
    expect(selection.warning).toContain('whisper-cpp');
    expect(selection.warning).toContain('audio-cpp');
    expect(selection.requestedId).toBe('whisper-cpp');
  });

  it('admits a second backend by registry entry alone (no capture changes needed)', () => {
    const fake: SttBackend = {
      id: 'test-backend',
      label: 'Test',
      openConnection: () => ({
        url: 'ws://test',
        setupPayloads: [],
        encodeAudioFrame: () => 'a',
        commitPayload: 'c',
        clearPayload: 'cl',
        parseServerMessage: () => null,
      }),
      checkHealth: async () => ({ reachable: true, loadable: true }),
    };
    expect(STT_BACKENDS['test-backend']).toBeUndefined();
    STT_BACKENDS['test-backend'] = fake;

    const selection = selectSttBackend('test-backend');
    expect(selection.backend).toBe(fake);
    expect(selection.resolvedId).toBe('test-backend');
    expect(selection.warning).toBeUndefined();

    delete STT_BACKENDS['test-backend'];
    expect(STT_BACKENDS['test-backend']).toBeUndefined();
  });

  it('registry holds exactly the audio-cpp engine (full-purge posture)', () => {
    expect(Object.keys(STT_BACKENDS)).toEqual(['audio-cpp']);
    expect(STT_BACKENDS['audio-cpp']).toBe(AUDIO_CPP_BACKEND);
    expect(DEFAULT_STT_BACKEND_ID).toBe('audio-cpp');
  });
});

describe('audio-cpp connection contract (what the capture pipeline codes against)', () => {
  const connection = AUDIO_CPP_BACKEND.openConnection(PARAMS);

  it('hands the pipeline a createSocket factory (no native WebSocket)', () => {
    expect(typeof connection.createSocket).toBe('function');
    // url is a log-only pseudo-url naming the real batch endpoint.
    expect(connection.url).toContain('http://audio.test:10109/v1/audio/transcriptions');
  });

  it('batch mode has no session setup payloads', () => {
    expect(connection.setupPayloads).toEqual([]);
  });

  it('encodes audio frames as input_audio_buffer.append with base64 PCM16', () => {
    const pcm16 = new Int16Array([...Array(8).keys()].map((i) => (i - 4) * 1000));
    const frame = JSON.parse(connection.encodeAudioFrame(pcm16));
    expect(frame.type).toBe('input_audio_buffer.append');
    expect(frame.audio).toBe(int16ToBase64(pcm16));
  });

  it('encodes a ~100ms coalesced batch as the same append shape (send batching)', () => {
    // Batching (REALTIME_AUDIO.sendBatchSamples) only changes how many PCM16
    // samples ride one append frame — the frame dialect must not move.
    const batch = new Int16Array(2400);
    batch[0] = -5000;
    batch[2399] = 5000;
    const frame = JSON.parse(connection.encodeAudioFrame(batch));
    expect(frame.type).toBe('input_audio_buffer.append');
    expect(frame.audio).toBe(int16ToBase64(batch));
  });

  it('has commit/clear payloads in the realtime frame dialect', () => {
    expect(JSON.parse(connection.commitPayload).type).toBe('input_audio_buffer.commit');
    expect(JSON.parse(connection.clearPayload).type).toBe('input_audio_buffer.clear');
  });

  it('parseServerMessage is the relocated OpenAI-realtime wire parser', () => {
    const raw = JSON.stringify({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'item_ABC',
      transcript: 'hello',
    });
    expect(connection.parseServerMessage(raw)).toEqual(
      parseOpenAIRealtimeMessage(raw),
    );
  });

  it('a fake backend without createSocket still satisfies the seam type', () => {
    // The hook opens WebSocket(url) when createSocket is absent — the seam
    // member is optional, so pre-shim backends keep typechecking.
    const connection: ReturnType<SttBackend['openConnection']> = {
      url: 'ws://legacy',
      setupPayloads: [],
      encodeAudioFrame: () => 'a',
      commitPayload: 'c',
      clearPayload: 'cl',
      parseServerMessage: () => null,
    };
    expect(connection.createSocket).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// batch shim transport behavior
// ---------------------------------------------------------------------------

/** Stub for GET /health that gates the shim socket opening. */
function stubHealthFetch(ok = true) {
  const fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input instanceof URL ? input.href : input);
    if (url.includes('/health')) {
      return new Response(
        JSON.stringify({ status: 'ok', version: 'dev', models: ['nemotron-asr-stream'] }),
        { status: ok ? 200 : 500 },
      );
    }
    throw new Error(`unexpected fetch in shim test: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

interface ShimHarness {
  socket: SttSocketLike;
  calls: SttBatchRequest[];
  events: () => Record<string, unknown>[];
  open: () => Promise<void>;
  nextMessage: () => Promise<Record<string, unknown>>;
  settled: (ms?: number) => Promise<void>;
}

function openShim(
  params: SttServerParams,
  respond: (call: SttBatchRequest, index: number) => Promise<Response> | Response,
): ShimHarness {
  const connection = AUDIO_CPP_BACKEND.openConnection(params);
  const socket = connection.createSocket!();
  const calls: SttBatchRequest[] = [];
  // Queue, not fire-and-forget listeners: the shim's POST can resolve before
  // the test reaches nextMessage(), so events must survive until consumed.
  const messageQueue: Record<string, unknown>[] = [];
  const waiters: ((msg: Record<string, unknown>) => void)[] = [];

  socket.onmessage = (ev) => {
    const msg = JSON.parse(ev.data) as Record<string, unknown>;
    const waiter = waiters.shift();
    if (waiter) waiter(msg);
    else messageQueue.push(msg);
  };
  const open = () =>
    new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error('shim socket failed to open'));
    });

  setTranscriptTransport(async (req) => {
    calls.push(req);
    return respond(req, calls.length - 1);
  });

  return {
    socket,
    calls,
    events: () => messageQueue.slice(),
    open,
    nextMessage: () =>
      new Promise<Record<string, unknown>>((resolve) => {
        const queued = messageQueue.shift();
        if (queued) resolve(queued);
        else waiters.push(resolve);
      }),
    settled: (ms = 10) => new Promise((r) => setTimeout(r, ms)),
  };
}

describe('audio-cpp batch shim — socket lifecycle', () => {
  afterEach(() => {
    setTranscriptTransport(null);
    vi.unstubAllGlobals();
  });

  it('socket reaches OPEN only after the cheap GET /health resolves', async () => {
    stubHealthFetch();
    const h = openShim(PARAMS, () => new Response('{}', { status: 200 }));
    expect(h.socket.readyState).toBe(0); // CONNECTING while health is pending
    await h.open();
    expect(h.socket.readyState).toBe(1); // OPEN
    h.socket.close();
  });

  it('socket fails (error+close, readyState 3) when /health is not ok', async () => {
    stubHealthFetch(false);
    const connection = AUDIO_CPP_BACKEND.openConnection(PARAMS);
    const socket = connection.createSocket!();
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      socket.onclose = (ev) => resolve(ev);
    });
    socket.onerror = () => {};
    const ev = await closed;
    expect(socket.readyState).toBe(3);
    expect(ev.code).toBe(1011);
  });

  it('close() reports a clean close and stops accepting frames', async () => {
    stubHealthFetch();
    const h = openShim(PARAMS, () => new Response(JSON.stringify({ text: 'x' }), { status: 200 }));
    await h.open();
    const closed = new Promise<number>((resolve) => {
      h.socket.onclose = (ev) => resolve(ev.code);
    });
    h.socket.close();
    expect(await closed).toBe(1000);
    expect(h.socket.readyState).toBe(3);
  });
});

describe('audio-cpp batch shim — commit → batch POST → wire synthesis', () => {
  afterEach(() => {
    setTranscriptTransport(null);
    vi.unstubAllGlobals();
  });

  it('append×N then commit POSTs one 16kHz WAV and fabricates completed with acpp-<n> ids', async () => {
    stubHealthFetch();
    const h = openShim(
      { ...PARAMS, language: 'zh-CN' },
      () => new Response(JSON.stringify({ text: 'hello world', timing: {} }), { status: 200 }),
    );
    await h.open();

    const chunk = new Int16Array(2400).fill(1000); // 100ms @24kHz
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(chunk) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(chunk) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));

    const completed = await h.nextMessage();
    expect(completed).toEqual({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'acpp-1',
      transcript: 'hello world',
    });

    // The wire parser hands the pipeline the synthesized item id for dedupe.
    const decoded = parseOpenAIRealtimeMessage(JSON.stringify(completed));
    expect(decoded?.transcript).toEqual({
      text: 'hello world',
      isFinal: true,
      serverItemId: 'acpp-1',
    });

    // One request carried the whole utterance.
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].model).toBe('nemotron-asr-stream');
    expect(h.calls[0].language).toBe('zh-CN');
    expect(h.calls[0].baseUrl).toBe('http://audio.test:10109');

    // 2×2400 samples @24kHz → resample ONCE (2/3 ratio) → 3200 @16kHz WAV.
    const wav = new Uint8Array(await h.calls[0].wav.arrayBuffer());
    const view = new DataView(wav.buffer);
    expect(wav.length).toBe(44 + 3200 * 2);
    expect(view.getUint32(24, true)).toBe(16000); // truthful 16kHz stamp
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(4, true)).toBe(36 + 3200 * 2); // RIFF size consistent
    expect(view.getUint32(40, true)).toBe(3200 * 2); // data chunk size
    expect(view.getUint32(28, true)).toBe(32000); // byte rate

    // A second commit yields acpp-2 (stable monotonic sequence).
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    await h.settled();
    expect(h.calls).toHaveLength(1); // empty buffer → no POST
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(chunk) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    const second = await h.nextMessage();
    expect(second.item_id).toBe('acpp-2');
    h.socket.close();
  });

  it('silence (empty text) produces no completed event', async () => {
    stubHealthFetch();
    const h = openShim(PARAMS, () => new Response(JSON.stringify({ text: '   ' }), { status: 200 }));
    await h.open();
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(new Int16Array(2400)) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    await h.settled(30);
    expect(h.events()).toEqual([]);
    h.socket.close();
  });

  it('clear drops the buffered audio (SILENCE_RESET semantics)', async () => {
    stubHealthFetch();
    const h = openShim(PARAMS, () => new Response(JSON.stringify({ text: 'should not happen' }), { status: 200 }));
    await h.open();
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(new Int16Array(2400)) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.clear' }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    await h.settled(30);
    expect(h.calls).toHaveLength(0);
    expect(h.events()).toEqual([]);
    h.socket.close();
  });

  it('max-buffer safety valve: 60s of uncommitted audio forces a commit', async () => {
    stubHealthFetch();
    const h = openShim(PARAMS, () => new Response(JSON.stringify({ text: 'forced' }), { status: 200 }));
    await h.open();
    // 60s @24kHz = 1,440,000 samples; feed in 120 × 12,000-sample appends.
    const chunk = new Int16Array(12000);
    for (let i = 0; i < 120; i++) {
      h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(chunk) }));
    }
    const completed = await h.nextMessage();
    expect(completed.transcript).toBe('forced');
    expect(h.calls).toHaveLength(1);
    h.socket.close();
  });

  it('language-rejection 500 retries ONCE without the language field', async () => {
    stubHealthFetch();
    const h = openShim(
      { ...PARAMS, language: 'zh-CN' },
      (call, index) =>
        index === 0
          ? new Response(JSON.stringify({ error: { message: 'unsupported language prompt' } }), { status: 500 })
          : new Response(JSON.stringify({ text: 'auto-detected fine' }), { status: 200 }),
    );
    await h.open();
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(new Int16Array(2400)) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));

    const completed = await h.nextMessage();
    expect(completed.transcript).toBe('auto-detected fine');
    expect(h.calls).toHaveLength(2);
    expect(h.calls[0].language).toBe('zh-CN');
    expect(h.calls[1].language).toBeUndefined(); // retry = server auto-detect
    h.socket.close();
  });

  it('a non-language 500 is shaped as an error event, not retried', async () => {
    stubHealthFetch();
    const h = openShim(
      PARAMS,
      () => new Response(JSON.stringify({ error: { message: 'model crashed' } }), { status: 500 }),
    );
    await h.open();
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(new Int16Array(2400)) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    const errEvent = await h.nextMessage();
    expect(errEvent.type).toBe('error');
    expect(JSON.stringify(errEvent)).toContain('500');
    expect(h.calls).toHaveLength(1);
    h.socket.close();
  });
});

describe('audio-cpp batch shim — shaped error states feed the failover streak', () => {
  afterEach(() => {
    setTranscriptTransport(null);
    vi.unstubAllGlobals();
  });

  it('503 (single inference lock) surfaces as a busy error for the error-streak', async () => {
    stubHealthFetch();
    const h = openShim(
      PARAMS,
      () => new Response(JSON.stringify({ error: { code: 'server_busy' } }), { status: 503 }),
    );
    await h.open();
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(new Int16Array(2400)) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    const errEvent = await h.nextMessage();
    expect(errEvent.type).toBe('error');
    const decoded = parseOpenAIRealtimeMessage(JSON.stringify(errEvent));
    expect(decoded?.error).toMatch(/busy \(503\)/);
    h.socket.close();
  });

  it('401/403 surface as a distinct AUTH_REQUIRED error (never generic down)', async () => {
    stubHealthFetch();
    const h = openShim(
      { ...PARAMS, apiToken: 'secret-token' },
      () => new Response('{}', { status: 401 }),
    );
    await h.open();
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(new Int16Array(2400)) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    const errEvent = await h.nextMessage();
    const decoded = parseOpenAIRealtimeMessage(JSON.stringify(errEvent));
    expect(decoded?.error).toContain('AUTH_REQUIRED');
    expect(decoded?.error).toContain('401');
    // Token plumbing reaches the transport (desktop posture); web relays hold it.
    expect(h.calls[0].apiToken).toBe('secret-token');
    h.socket.close();
  });

  it('transport rejection (network failure) is shaped as an error event', async () => {
    stubHealthFetch();
    const h = openShim(PARAMS, async () => {
      throw new Error('network exploded');
    });
    await h.open();
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(new Int16Array(2400)) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    const errEvent = await h.nextMessage();
    expect(JSON.stringify(errEvent)).toContain('network exploded');
    h.socket.close();
  });
});

describe('transport seam (Phase-2 plug point for tauri-plugin-http)', () => {
  afterEach(() => {
    setTranscriptTransport(null);
  });

  it('defaults to the web relay transport and swaps atomically via setTranscriptTransport', () => {
    expect(getTranscriptTransport()).toBe(relayTranscriptTransport);
    const custom = async () => new Response('{}', { status: 200 });
    setTranscriptTransport(custom);
    expect(getTranscriptTransport()).toBe(custom);
    setTranscriptTransport(null);
    expect(getTranscriptTransport()).toBe(relayTranscriptTransport);
  });

  it('normalizeAsrLanguage maps UI codes; zh stays zh-CN (bare zh is rejected by the server)', () => {
    expect(normalizeAsrLanguage('zh')).toBe('zh-CN');
    expect(normalizeAsrLanguage('zh-CN')).toBe('zh-CN');
    expect(normalizeAsrLanguage('zh-traditional')).toBe('zh-CN');
    expect(normalizeAsrLanguage('en')).toBe('en');
    expect(normalizeAsrLanguage('')).toBeUndefined();
    expect(normalizeAsrLanguage('auto')).toBeUndefined();
    expect(normalizeAsrLanguage(undefined)).toBeUndefined();
  });

  it('buildTranscribeForm sends model+file always, language only when present', () => {
    const wav = new Blob([new Uint8Array(44)], { type: 'audio/wav' });
    const withLang = buildTranscribeForm({
      baseUrl: 'http://x', model: 'nemotron-asr-stream', language: 'zh-CN', wav, signal: new AbortController().signal,
    });
    expect(withLang.get('model')).toBe('nemotron-asr-stream');
    expect(withLang.get('language')).toBe('zh-CN');
    expect(withLang.get('file')).toBeTruthy();

    const noLang = buildTranscribeForm({
      baseUrl: 'http://x', model: 'm', wav, signal: new AbortController().signal,
    });
    expect(noLang.get('language')).toBeNull();
  });
});

describe('wire helpers (relocated out of the deleted legacy module)', () => {
  it('buildPcmWavBytes stamps a truthful mono s16le header at the given rate', () => {
    const samples = new Int16Array([0, 1000, -1000, 32767]);
    const wav = buildPcmWavBytes(samples, 16000);
    expect(wav.length).toBe(44 + 8);
    const view = new DataView(wav.buffer);
    expect(String.fromCharCode(wav[0], wav[1], wav[2], wav[3])).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + 8);
    expect(String.fromCharCode(wav[8], wav[9], wav[10], wav[11])).toBe('WAVE');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000); // byte rate
    expect(view.getUint16(34, true)).toBe(16); // bits
    expect(view.getInt16(44 + 2, true)).toBe(1000);
    expect(view.getInt16(44 + 6, true)).toBe(32767);
  });

  it('buildSilenceProbeWav defaults to a ~40ms 16kHz silence probe', () => {
    const wav = buildSilenceProbeWav();
    expect(wav.length).toBe(44 + 640 * 2);
    const view = new DataView(wav.buffer);
    expect(view.getUint32(24, true)).toBe(16000);
  });

  it('isModelPinned matches exact and owner-prefixed pins', () => {
    expect(isModelPinned('nemotron-asr-stream', ['nemotron-asr-stream'])).toBe(true);
    expect(isModelPinned('acme/nemotron-asr-stream', ['nemotron-asr-stream'])).toBe(true);
    expect(isModelPinned('nemotron-asr-stream', ['acme/nemotron-asr-stream'])).toBe(true);
  });

  it('isModelPinned rejects unrelated models', () => {
    expect(isModelPinned('nemotron-asr-stream', ['vibevoice-asr'])).toBe(false);
    expect(isModelPinned('nemotron-asr-stream', [])).toBe(false);
  });

  it('parses delta frames as partial transcripts', () => {
    const decoded = parseOpenAIRealtimeMessage(
      JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', delta: 'hel' }),
    );
    expect(decoded?.transcript).toEqual({ text: 'hel', isFinal: false });
  });

  it('parses completed frames (top-level and nested item ids) as final transcripts', () => {
    expect(
      parseOpenAIRealtimeMessage(
        JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'hello world' }),
      )?.transcript,
    ).toEqual({ text: 'hello world', isFinal: true });

    expect(
      parseOpenAIRealtimeMessage(
        JSON.stringify({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'item_ABC123',
          transcript: 'echoes land here',
        }),
      )?.transcript,
    ).toEqual({ text: 'echoes land here', isFinal: true, serverItemId: 'item_ABC123' });

    expect(
      parseOpenAIRealtimeMessage(
        JSON.stringify({
          type: 'conversation.item.input_audio_transcription.completed',
          item: { id: 'item_NESTED', transcript: 'nested id' },
        }),
      )?.transcript,
    ).toEqual({ text: 'nested id', isFinal: true, serverItemId: 'item_NESTED' });
  });

  it('omits serverItemId when absent; maps generic and non-JSON frames to finals', () => {
    const decoded = parseOpenAIRealtimeMessage(
      JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'no id here' }),
    );
    expect(decoded?.transcript).toEqual({ text: 'no id here', isFinal: true });
    expect('serverItemId' in (decoded?.transcript ?? {})).toBe(false);

    expect(parseOpenAIRealtimeMessage(JSON.stringify({ transcript: 'plain' }))?.transcript)
      .toEqual({ text: 'plain', isFinal: true });
    expect(parseOpenAIRealtimeMessage('not json')?.transcript).toEqual({ text: 'not json', isFinal: true });
  });

  it('maps server error frames to an error and never a transcript', () => {
    const decoded = parseOpenAIRealtimeMessage(
      JSON.stringify({ type: 'error', error: { message: 'model failed to load' } }),
    );
    expect(decoded?.error).toBe('model failed to load');
    expect(decoded?.transcript).toBeUndefined();
  });

  it('returns null for non-transcript frames and blank deltas', () => {
    expect(parseOpenAIRealtimeMessage(JSON.stringify({ type: 'session.created', session: {} }))).toBeNull();
    expect(parseOpenAIRealtimeMessage(JSON.stringify({ foo: 1 }))).toBeNull();
    expect(parseOpenAIRealtimeMessage(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', delta: '  ' }))).toBeNull();
  });
});

describe('stt retry backoff', () => {
  it('doubles the delay per attempt and caps it', () => {
    expect(nextRetryDelayMs(1)).toBe(1000);
    expect(nextRetryDelayMs(2)).toBe(2000);
    expect(nextRetryDelayMs(3)).toBe(4000);
    expect(nextRetryDelayMs(4)).toBe(8000);
    // capped at WEBSOCKET_CONFIG.maxRetryDelay
    expect(nextRetryDelayMs(5)).toBe(15000);
    expect(nextRetryDelayMs(50)).toBe(15000);
  });

  it('treats zero/negative attempts as the first attempt', () => {
    expect(nextRetryDelayMs(0)).toBe(1000);
    expect(nextRetryDelayMs(-5)).toBe(1000);
  });
});

// ---------------------------------------------------------------------------
// Language pin canonicalization at the adapter seam (2026-12-18 scan): the
// Transcribe page sent bare UI codes ('ja', 'fr', 'pt' ...) straight to the
// server, whose prompt table silently drops several bare forms; only the
// conversation hook mapped via toSttLocale. The adapter now normalizes once
// for every caller, on BOTH the batch POST and the live bridge.
// ---------------------------------------------------------------------------
describe('audio-cpp language canonicalization (seam)', () => {
  afterEach(() => {
    setTranscriptTransport(null);
    setSttLiveChannelFactory(null);
    vi.unstubAllGlobals();
  });

  const cases: Array<[string, string]> = [
    ['ja', 'ja-JP'],
    ['fr', 'fr-FR'],
    ['pt', 'pt-BR'],
    ['de', 'de-DE'],
    ['ko', 'ko-KR'],
    ['ar', 'ar-SA'],
    ['en', 'en'],
    ['es', 'es'],
    ['zh-CN', 'zh-CN'],
    ['zh-TW', 'zh-TW'],
  ];

  for (const [input, expected] of cases) {
    it(`batch + live both carry the canonical code for "${input}" (${expected})`, async () => {
      stubHealthFetch();
      const liveSeen: Array<string | undefined> = [];
      setSttLiveChannelFactory(async (p) => {
        liveSeen.push(p.language);
        return null;
      });
      const h = openShim({ ...PARAMS, language: input }, () =>
        new Response(JSON.stringify({ text: 'ok' }), { status: 200 })
      );
      await h.open();

      const chunk = new Int16Array(2400).fill(500);
      h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(chunk) }));
      h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
      await h.nextMessage();
      await h.settled();

      expect(h.calls[0].language).toBe(expected);
      expect(liveSeen).toEqual([expected]);
      h.socket.close();
    });
  }

  it('an empty / auto language keeps the server auto-detect posture', async () => {
    stubHealthFetch();
    const h = openShim({ ...PARAMS, language: '' }, () =>
      new Response(JSON.stringify({ text: 'ok' }), { status: 200 })
    );
    await h.open();
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(new Int16Array(2400)) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    await h.nextMessage();
    expect(h.calls[0].language).toBeUndefined(); // omitted from the batch form
    h.socket.close();
  });

  it('keeps the legacy zh-variant alias mapping intact', async () => {
    stubHealthFetch();
    const h = openShim({ ...PARAMS, language: 'zh-simplified' }, () =>
      new Response(JSON.stringify({ text: 'ok' }), { status: 200 })
    );
    await h.open();
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(new Int16Array(2400)) }));
    h.socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    await h.nextMessage();
    expect(h.calls[0].language).toBe('zh-CN'); // normalizeAsrLanguage's alias still applies
    h.socket.close();
  });
});
