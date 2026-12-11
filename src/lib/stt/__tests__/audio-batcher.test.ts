// ---------------------------------------------------------------------------
// PCM16 send-frame batcher tests — the 5.3ms → ~100ms wire coalescing fix
// ---------------------------------------------------------------------------
// Live-verified against the deployed legacy realtime backend (2026-11-29):
// 5.3ms-paced frames stalled completions (zero in 38s); 100ms cadence
// completed ~1.5s after speech end. The batcher is protocol-free PCM16
// concatenation (and simply amortizes base64 cost for the batch adapter).
// ---------------------------------------------------------------------------
import { describe, it, expect } from 'vitest';
import { createPcm16FrameBatcher } from '../audio-batcher';

const pcm = (values: number[]): Int16Array => Int16Array.from(values);

describe('createPcm16FrameBatcher', () => {
  it('returns null until the pending audio reaches the batch target', () => {
    const batcher = createPcm16FrameBatcher(2400);
    expect(batcher.push(pcm([1, 2, 3]))).toBeNull();
    expect(batcher.pendingSamples).toBe(3);
    expect(batcher.push(pcm(Array.from({ length: 2300 }, () => 4)))).toBeNull();
  });

  it('emits the coalesced batch when the target is crossed, preserving order', () => {
    const batcher = createPcm16FrameBatcher(6);
    expect(batcher.push(pcm([1, 2]))).toBeNull();
    expect(batcher.push(pcm([3, 4]))).toBeNull();
    const batch = batcher.push(pcm([5, 6]));
    expect(batch).not.toBeNull();
    expect(Array.from(batch!)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(batcher.pendingSamples).toBe(0);
  });

  it('carries the full remainder across one push (may exceed target slightly)', () => {
    const batcher = createPcm16FrameBatcher(100);
    // 8-sample frames: 12 pushes = 96 < 100 …
    for (let i = 0; i < 12; i++) {
      expect(batcher.push(pcm(Array.from({ length: 8 }, () => 1)))).toBeNull();
    }
    // … the 13th push crosses the target and flushes all 104 together.
    const batch = batcher.push(pcm(Array.from({ length: 8 }, () => 1)));
    expect(batch).toHaveLength(104);
    expect(batcher.pendingSamples).toBe(0);
    // Further 8-sample frames accumulate again; the tail stays drainable.
    batcher.push(pcm(Array.from({ length: 8 }, () => 2)));
    expect(batcher.push(pcm(Array.from({ length: 8 }, () => 2)))).toBeNull();
    const leftover = batcher.drain();
    expect(leftover).toHaveLength(16);
  });

  it('mirrors the app shape: 128-sample worklet frames flush every ~100ms', () => {
    const batcher = createPcm16FrameBatcher(2400);
    const sent: Int16Array[] = [];
    for (let frame = 0; frame < 1069; frame++) {
      const chunk = pcm(Array.from({ length: 128 }, () => frame % 2));
      const batch = batcher.push(chunk);
      if (batch) sent.push(batch);
    }
    // Crossing 2400 with 128-sample frames takes 19 frames (2432 ≥ 2400);
    // 1069/19 = 56.26 → 56 flushes, 5 frames (640 samples) pending.
    expect(sent).toHaveLength(56);
    expect(sent[0]).toHaveLength(2432); // 19 × 128
    expect(sent.every((b) => b.length === 2432)).toBe(true);
    expect(batcher.pendingSamples).toBe(640);
    expect(batcher.drain()).toHaveLength(640);
  });

  it('drain returns and empties whatever is pending', () => {
    const batcher = createPcm16FrameBatcher(2400);
    expect(batcher.drain()).toBeNull();
    batcher.push(pcm([7, 8, 9]));
    expect(Array.from(batcher.drain()!)).toEqual([7, 8, 9]);
    expect(batcher.drain()).toBeNull();
    expect(batcher.pendingSamples).toBe(0);
  });

  it('clear drops pending audio without returning it (fresh wire sessions)', () => {
    const batcher = createPcm16FrameBatcher(2400);
    batcher.push(pcm([1, 2, 3]));
    batcher.clear();
    expect(batcher.pendingSamples).toBe(0);
    expect(batcher.drain()).toBeNull();
  });

  it('ignores empty frames', () => {
    const batcher = createPcm16FrameBatcher(100);
    expect(batcher.push(new Int16Array(0))).toBeNull();
    expect(batcher.pendingSamples).toBe(0);
  });

  it('flushes immediately when one frame alone reaches the target', () => {
    const batcher = createPcm16FrameBatcher(2);
    const frame = pcm([10, 20]);
    const batch = batcher.push(frame);
    expect(Array.from(batch!)).toEqual([10, 20]);
    expect(batcher.pendingSamples).toBe(0);
    // And larger lone frames flush verbatim on their own push.
    const lone = batcher.push(pcm([30, 40, 50]));
    expect(Array.from(lone!)).toEqual([30, 40, 50]);
  });

  it('rejects a non-positive batch target', () => {
    expect(() => createPcm16FrameBatcher(0)).toThrow();
    expect(() => createPcm16FrameBatcher(-5)).toThrow();
  });
});
