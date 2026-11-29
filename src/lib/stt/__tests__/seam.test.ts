// ---------------------------------------------------------------------------
// Seam selection + connection contract tests
// ---------------------------------------------------------------------------
import { describe, it, expect } from 'vitest';
import { selectSttBackend, STT_BACKENDS, DEFAULT_STT_BACKEND_ID } from '../registry';
import { SPEACHES_BACKEND, buildSilenceWavBytes, isModelPinned } from '../speaches';
import { int16ToBase64 } from '@/utils/audio';
import { nextRetryDelayMs } from '../retry';
import type { SttBackend } from '../types';

describe('selectSttBackend (config-driven seam selection)', () => {
  it('defaults to speaches when no backend is configured', () => {
    const selection = selectSttBackend(undefined);
    expect(selection.resolvedId).toBe('speaches');
    expect(selection.requestedId).toBe('');
    expect(selection.warning).toBeUndefined();
  });

  it('treats an empty/blank config value as unset (default backends)', () => {
    for (const requested of ['', '   ', 'null']) {
      // 'null' is a real id lookup miss → warning; '' and blank fall to default cleanly
      if (requested.trim() === '') {
        const selection = selectSttBackend(requested);
        expect(selection.resolvedId).toBe('speaches');
        expect(selection.warning).toBeUndefined();
      }
    }
  });

  it('resolves a registered backend by id', () => {
    const selection = selectSttBackend('speaches');
    expect(selection.backend.id).toBe('speaches');
    expect(selection.resolvedId).toBe('speaches');
    expect(selection.warning).toBeUndefined();
  });

  it('falls back to the default with a warning for an unknown configured id', () => {
    const selection = selectSttBackend('whisper-cpp');
    expect(selection.resolvedId).toBe('speaches');
    expect(selection.backend.id).toBe('speaches');
    expect(selection.warning).toContain('whisper-cpp');
    expect(selection.warning).toContain('speaches');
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
    expect(DEFAULT_STT_BACKEND_ID).toBe('speaches');

    delete STT_BACKENDS['test-backend'];
    expect(STT_BACKENDS['test-backend']).toBeUndefined();
  });

  it('keeps the registry shape intact', () => {
    expect(Object.keys(STT_BACKENDS)).toContain('speaches');
    expect(STT_BACKENDS['speaches']).toBe(SPEACHES_BACKEND);
  });
});

describe('speaches backend connection contract (what the capture pipeline codes against)', () => {
  const connection = SPEACHES_BACKEND.openConnection({
    baseUrl: 'http://127.0.0.1:10300',
    model: 'Systran/faster-whisper-large-v3',
    language: 'zh',
  });

  it('builds the realtime websocket URL with ws(s) and encoded params', () => {
    const url = connection.url;
    expect(url.startsWith('ws://127.0.0.1:10300/v1/realtime?')).toBe(true);
    expect(url.includes('intent=transcription')).toBe(true);
    expect(url.includes('model=Systran%2Ffaster-whisper-large-v3')).toBe(true);
    expect(url.includes('language=zh')).toBe(true);

    const httpsConnection = SPEACHES_BACKEND.openConnection({
      baseUrl: 'https://stt.example.com',
      model: 'm',
      language: 'en',
      intent: 'transcription',
    });
    expect(httpsConnection.url.startsWith('wss://stt.example.com/v1/realtime?')).toBe(true);
  });

  it('sends a session.update setup payload with the model pin', () => {
    expect(connection.setupPayloads).toHaveLength(1);
    const payload = JSON.parse(connection.setupPayloads[0]);
    expect(payload.type).toBe('session.update');
    expect(payload.session.input_audio_transcription.model).toBe('Systran/faster-whisper-large-v3');
    expect(typeof payload.session.instructions).toBe('string');
    // zh requests Traditional Chinese in the instructions (behavior preserved)
    expect(payload.session.instructions).toContain('Traditional Chinese');
  });

  it('encodes audio frames as input_audio_buffer.append with base64 PCM16', () => {
    const pcm16 = new Int16Array([...Array(8).keys()].map((i) => (i - 4) * 1000));
    const frame = JSON.parse(connection.encodeAudioFrame(pcm16));
    expect(frame.type).toBe('input_audio_buffer.append');
    expect(frame.audio).toBe(int16ToBase64(pcm16));
  });

  it('encodes a ~100ms coalesced batch as the same append shape (send batching)', () => {
    // Batching (REALTIME_AUDIO.sendBatchSamples) only changes how many PCM16
    // samples ride one append frame — the wire format must not move.
    const batch = new Int16Array(2400);
    batch[0] = -5000;
    batch[2399] = 5000;
    const frame = JSON.parse(connection.encodeAudioFrame(batch));
    expect(frame.type).toBe('input_audio_buffer.append');
    expect(frame.audio).toBe(int16ToBase64(batch));
  });

  it('has commit/clear payloads in the realtime wire format', () => {
    expect(JSON.parse(connection.commitPayload).type).toBe('input_audio_buffer.commit');
    expect(JSON.parse(connection.clearPayload).type).toBe('input_audio_buffer.clear');
  });

  it('parses delta frames as partial transcripts', () => {
    const decoded = connection.parseServerMessage(
      JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', delta: 'hel' })
    );
    expect(decoded?.transcript).toEqual({ text: 'hel', isFinal: false });
    expect(decoded?.error).toBeUndefined();
  });

  it('parses completed frames as final transcripts', () => {
    const decoded = connection.parseServerMessage(
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        transcript: 'hello world',
      })
    );
    expect(decoded?.transcript).toEqual({ text: 'hello world', isFinal: true });
  });

  it('carries the openai-style top-level item_id on completed frames', () => {
    // Echo dedupe (live QA: Speaches re-delivered one finals 4×) keys on this.
    const decoded = connection.parseServerMessage(
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item_ABC123',
        transcript: 'echoes land here',
      })
    );
    expect(decoded?.transcript).toEqual({
      text: 'echoes land here',
      isFinal: true,
      serverItemId: 'item_ABC123',
    });
  });

  it('falls back to item.id for the item id on completed frames', () => {
    const decoded = connection.parseServerMessage(
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item: { id: 'item_NESTED', transcript: 'nested id' },
      })
    );
    expect(decoded?.transcript).toEqual({
      text: 'nested id',
      isFinal: true,
      serverItemId: 'item_NESTED',
    });
  });

  it('omits serverItemId when a completed frame carries no item id', () => {
    const decoded = connection.parseServerMessage(
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        transcript: 'no id here',
      })
    );
    expect(decoded?.transcript).toEqual({ text: 'no id here', isFinal: true });
    expect('serverItemId' in (decoded?.transcript ?? {})).toBe(false);
    // Partials never carry an id.
    const partial = connection.parseServerMessage(
      JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', delta: 'par', item_id: 'item_X' })
    );
    expect(partial?.transcript).toEqual({ text: 'par', isFinal: false });
  });

  it('extracts nested speaches payload shapes', () => {
    const decoded = connection.parseServerMessage(
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item: { transcript: 'nested' },
      })
    );
    expect(decoded?.transcript).toEqual({ text: 'nested', isFinal: true });
  });

  it('maps generic transcript fields to final text', () => {
    const decoded = connection.parseServerMessage(JSON.stringify({ transcript: 'plain' }));
    expect(decoded?.transcript).toEqual({ text: 'plain', isFinal: true });
  });

  it('maps server error frames to an error and never a transcript', () => {
    const decoded = connection.parseServerMessage(
      JSON.stringify({ type: 'error', error: { message: 'model failed to load' } })
    );
    expect(decoded?.error).toBe('model failed to load');
    expect(decoded?.transcript).toBeUndefined();
  });

  it('returns null for non-transcript frames (e.g. session events)', () => {
    expect(connection.parseServerMessage(JSON.stringify({ type: 'session.created', session: {} }))).toBeNull();
    expect(connection.parseServerMessage(JSON.stringify({ foo: 1 }))).toBeNull();
  });

  it('surfaces non-JSON frames as final transcripts (legacy behavior)', () => {
    const decoded = connection.parseServerMessage('not json');
    expect(decoded?.transcript).toEqual({ text: 'not json', isFinal: true });
  });

  it('ignores blank delta frames', () => {
    expect(
      connection.parseServerMessage(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', delta: '  ' }))
    ).toBeNull();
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

describe('speaches model pin matching', () => {
  it('matches exact and owner-prefixed pins', () => {
    expect(isModelPinned('Systran/faster-whisper-large-v3', ['Systran/faster-whisper-large-v3'])).toBe(true);
    expect(isModelPinned('faster-whisper-large-v3', ['Systran/faster-whisper-large-v3'])).toBe(true);
    expect(isModelPinned('Systran/faster-whisper-large-v3', ['faster-whisper-large-v3'])).toBe(true);
  });

  it('rejects unrelated models', () => {
    expect(isModelPinned('Systran/faster-whisper-small-v3', ['speaches-ai/Kokoro-82M-v1.0-ONNX'])).toBe(false);
    expect(isModelPinned('Systran/faster-whisper-small-v3', [])).toBe(false);
  });
});

describe('silence probe wav builder', () => {
  it('emits a valid mono 16-bit PCM wav header with silence data', () => {
    const wav = buildSilenceWavBytes(2, 16000);
    expect(wav.length).toBe(44 + 4);
    const view = new DataView(wav.buffer);
    expect(String.fromCharCode(wav[0], wav[1], wav[2], wav[3])).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + 4);
    expect(String.fromCharCode(wav[8], wav[9], wav[10], wav[11])).toBe('WAVE');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16); // bits
    expect(String.fromCharCode(wav[36], wav[37], wav[38], wav[39])).toBe('data');
    expect(view.getUint32(40, true)).toBe(4);
    // all sample bytes are silence
    expect(wav.slice(44).every((b) => b === 0)).toBe(true);
  });
});
