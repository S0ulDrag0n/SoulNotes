// ---------------------------------------------------------------------------
// VadService frame accounting — the "web capture feeds the VAD nothing" bug
// ---------------------------------------------------------------------------
// Regression for the total web-capture silence found in manual QA (2026-12-12):
// the AudioWorklet posts one 128-sample render quantum at a time, the hook
// downsamples it to ~85 samples at 16kHz, and the old frame loop SKIPPED every
// fragment under 384 samples without carrying it forward. Result: zero frames were
// ever classified, `isSpeech` never flipped, and `gateAndSend` dropped 100% of the
// microphone — no partials, no finals, no thrown error, nothing in the console.
// Only visible with a real microphone in a browser: the desktop pipeline hands over
// multi-sample cpal buffers, and the 100ms wire batcher sits AFTER this gate.
//
// ONNX is stubbed here: these tests are about sample accounting and debounce
// timing, not about Silero weights.
// ---------------------------------------------------------------------------
import { describe, it, expect, vi } from 'vitest';
import { VadService } from '../vad-service';

const FRAME = 512;

/** A VadService that behaves as if the model loaded, with inference stubbed. */
function harness(score: (frame: Int16Array) => number) {
  const service = new VadService({
    threshold: 0.5,
    minSpeechDurationMs: 250,
    minSilenceDurationMs: 600,
    sampleRate: 16_000,
    frameSize: FRAME,
    preBufferMs: 200,
  });
  const seen: Int16Array[] = [];
  const inner = vi.fn(async (frame: Int16Array) => {
    seen.push(frame.slice());
    return score(frame);
  });
  const priv = service as unknown as {
    initialized: boolean;
    session: unknown;
    runInference: (frame: Int16Array) => Promise<number>;
    carry: Int16Array;
  };
  priv.initialized = true;
  priv.session = {};
  priv.runInference = inner;
  return { service, inner, seen, carried: () => priv.carry.length };
}

/** Voiced-ish chunk: a 200Hz sine, loud enough that "energy = speech" is a fair stub. */
function tone(count: number, phase = 0): Int16Array {
  const out = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = Math.round(Math.sin(((phase + i) * 2 * Math.PI * 200) / 16_000) * 9000);
  }
  return out;
}

/** Concatenate a stream of chunks so per-frame content can be compared exactly. */
function concat(chunks: Int16Array[]): Int16Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Int16Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

describe('VadService frame buffering — any caller cadence', () => {
  it('classifies a second of audio delivered as 85-sample worklet quanta', async () => {
    const { service, inner, seen } = harness((frame) => (energy(frame) > 1000 ? 0.9 : 0.05));

    const chunks: Int16Array[] = [];
    for (let delivered = 0; delivered < 16_000; delivered += 85) chunks.push(tone(85, delivered));
    for (const chunk of chunks) await service.processInt16(chunk);

    // The old code inferred NOTHING here (every call was one sub-384 fragment).
    expect(inner.mock.calls.length).toBe(Math.floor(16_000 / FRAME));
    for (const frame of seen) expect(frame.length).toBe(FRAME);
  });

  it('reports speech start/end on that cadence — the gate only forwards on those', async () => {
    const { service } = harness((frame) => (energy(frame) > 1000 ? 0.9 : 0.02));

    let sawStart = false;
    let sawEnd = false;
    // 1s of speech, then 1s of near-silence (600ms of silence ends an utterance).
    for (let delivered = 0; delivered < 16_000; delivered += 85) {
      const result = await service.processInt16(tone(85, delivered));
      if (result.speechStart) sawStart = true;
      expect(result.isSpeech || !sawStart).toBe(true);
    }
    for (let delivered = 0; delivered < 16_000; delivered += 85) {
      const result = await service.processInt16(new Int16Array(85));
      if (result.speechEnd) sawEnd = true;
    }

    expect(sawStart).toBe(true);
    expect(sawEnd).toBe(true);
  });

  it('loses no samples between frames and never pads a frame with zeros', async () => {
    const { service, seen } = harness(() => 0.9);

    const chunks: Int16Array[] = [];
    for (let i = 0; i < 100; i++) chunks.push(tone(100, i * 100)); // 10_000 odd-sized samples
    for (const chunk of chunks) await service.processInt16(chunk);

    const stream = concat(chunks);
    expect(seen.length).toBe(Math.floor(10_000 / FRAME));
    seen.forEach((frame, index) => {
      expect(Array.from(frame)).toEqual(
        Array.from(stream.slice(index * FRAME, (index + 1) * FRAME)),
      );
    });
    // Only the incomplete remainder may be held back — never a whole frame.
    expect(carriedOf(service)).toBe(10_000 % FRAME);
  });

  it('a single large chunk still yields exactly one inference per 512 samples', async () => {
    const { service, inner } = harness(() => 0.9);
    await service.processInt16(tone(4096));
    expect(inner.mock.calls.length).toBe(8);
  });

  it('does not fire speech start before the configured minimum speech duration', async () => {
    const { service } = harness(() => 0.95);
    const first = await service.processInt16(tone(FRAME)); // 32ms — under 250ms
    expect(first.speechStart).toBe(false);
  });

  it('resetFull drops the held remainder instead of leaking it into the next capture', async () => {
    const { service, inner, carried } = harness(() => 0.9);

    await service.processInt16(tone(300)); // incomplete: nothing inferred yet
    expect(inner.mock.calls.length).toBe(0);
    expect(carried()).toBe(300);

    service.resetFull();
    await service.processInt16(tone(300));

    expect(inner.mock.calls.length).toBe(0);
    expect(carried()).toBe(300);
  });

  it('reset() between utterances keeps the remainder (no audio skipped mid-stream)', async () => {
    const { service, inner } = harness(() => 0.9);

    await service.processInt16(tone(300));
    service.reset(); // what gateAndSend calls on speech end
    await service.processInt16(tone(300));

    expect(inner.mock.calls.length).toBe(1); // 300 + 300 = one complete frame
  });
});

function energy(frame: Int16Array): number {
  let sum = 0;
  for (const sample of frame) sum += Math.abs(sample);
  return sum / frame.length;
}

function carriedOf(service: VadService): number {
  return (service as unknown as { carry: Int16Array }).carry.length;
}
