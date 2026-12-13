// jsdom environment (the repo-wide src/test/setup.ts patches navigator.mediaDevices);
// node builtins still work because vitest executes on node.
/**
 * Guards for the Silero model swap (2026-12-13).
 *
 * What happened: `public/models/silero_vad.onnx` (2,327,524 bytes, from
 * commit cb084d1) declared the combined-state signature the code fed it and
 * RETURNED VALID PROBABILITIES — but maxed at 0.156 on real speech, so VAD
 * never opened the capture gate and live transcription silently received
 * zero audio. No test could see it: `vad-service-frames.test.ts` stubs
 * `runInference` (frame accounting only), so nothing ever exercised the
 * ONNX feed contract or the shipped model's actual scoring behaviour.
 *
 * Fix: replaced the file with the official snakers4/silero-vad v4.0 export
 * (scores the same audio at 0.9993 max, 92% of frames ≥0.5) and adapted
 * `vad-service.ts` to the official `h`/`c` state contract. These two tests
 * pin both halves: the exact bytes on disk, and the tensor shapes in the
 * `session.run` feed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { VadService } from '../vad-service';

// snakers4/silero-vad v4.0/files/silero_vad.onnx
const OFFICIAL_V4_SHA256 =
  'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28';
const OFFICIAL_V4_BYTES = 1_807_522;

describe('shipped silero_vad.onnx is a known-good export', () => {
  it('matches the official Silero v4.0 file byte-for-byte', () => {
    const buf = readFileSync(join(process.cwd(), 'public', 'models', 'silero_vad.onnx'));
    expect(buf.byteLength).toBe(OFFICIAL_V4_BYTES);
    const sha = createHash('sha256').update(buf).digest('hex');
    // If this fails after an INTENTIONAL model upgrade, update the pin here
    // AND re-verify max-probability on real speech in a browser before
    // trusting the capture gate (see provenance note in vad-service.ts).
    expect(sha).toBe(OFFICIAL_V4_SHA256);
  });
});

describe('VadService feeds the official Silero v4 ONNX contract', () => {
  function makeFakeSession() {
    const feeds: Array<Record<string, any>> = [];
    return {
      feeds,
      run(feed: Record<string, any>) {
        feeds.push(feed);
        return Promise.resolve({
          output: { data: [0.9] },
          hn: { data: new Float32Array(128).fill(0.25) },
          cn: { data: new Float32Array(128).fill(0.5) },
        });
      },
    };
  }

  it('feeds input[1,512] + h[2,1,64] + c[2,1,64] + sr=16000 and carries hn/cn', async () => {
    const svc = new VadService() as any;
    const fake = makeFakeSession();
    svc.session = fake;
    svc.initialized = true;

    const frame = new Int16Array(512).fill(1000);
    const prob = await svc.runInference(frame);
    expect(prob).toBe(0.9);

    const feed = fake.feeds[0];
    expect(Object.keys(feed).sort()).toEqual(['c', 'h', 'input', 'sr']);
    expect(feed.input.dims).toEqual([1, 512]);
    expect(feed.h.dims).toEqual([2, 1, 64]);
    expect(feed.c.dims).toEqual([2, 1, 64]);
    expect(feed.h.data.length).toBe(128);
    expect(feed.c.data.length).toBe(128);
    expect(Array.from(feed.sr.data)).toEqual([16000n]);

    // Second frame must carry hn/cn from the first run's outputs.
    await svc.runInference(frame);
    const h2 = fake.feeds[1].h;
    expect(Array.from(h2.data).every((v: number) => v === 0.25)).toBe(true);
    const c2 = fake.feeds[1].c;
    expect(Array.from(c2.data).every((v: number) => v === 0.5)).toBe(true);
  });

  it('resetFull zeroes BOTH recurrent states', async () => {
    const svc = new VadService() as any;
    const fake = makeFakeSession();
    svc.session = fake;
    svc.initialized = true;

    await svc.runInference(new Int16Array(512).fill(1000));
    svc.resetFull();
    await svc.runInference(new Int16Array(512).fill(1000));

    const feed = fake.feeds[1];
    expect(Array.from(feed.h.data).every((v: number) => v === 0)).toBe(true);
    expect(Array.from(feed.c.data).every((v: number) => v === 0)).toBe(true);
  });
});
