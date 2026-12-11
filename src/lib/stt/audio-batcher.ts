// ---------------------------------------------------------------------------
// PCM16 frame coalescing — batch tiny capture frames before the realtime wire
// ---------------------------------------------------------------------------
// The AudioWorklet quantum yields 128-sample (5.3ms @ 24kHz) frames, and the
// deployed realtime pipeline stalls on that cadence (live-verified: zero
// transcription.completed in 38s; the same clip at 100ms cadence completed
// in ~1.5s). This batcher coalesces capture frames to a target chunk size
// (REALTIME_AUDIO.sendBatchSamples, ~100ms) before they reach the seam's
// encodeAudioFrame — the frame format (24kHz PCM16 → base64) changes not at
// all, only how much audio rides in each append frame. For the batch adapter
// it also amortizes base64 encode cost.
//
// Protocol-free on purpose: it holds and concatenates PCM16 buffers, nothing
// else. The capture pipeline (useRealtimeTranscription) owns when to drain.
// ---------------------------------------------------------------------------

export interface Pcm16FrameBatcher {
  /**
   * Add one capture frame. Returns the coalesced batch once at least
   * `batchSamples` samples are pending (the batch is everything accumulated,
   * possibly slightly over the target), or null while still under target.
   */
  push(pcm16: Int16Array): Int16Array | null;
  /** Everything currently pending, or null. Empties the batcher. */
  drain(): Int16Array | null;
  /** Drop pending audio (fresh wire session — stale audio must not leak). */
  clear(): void;
  /** Samples currently pending. */
  readonly pendingSamples: number;
}

export function createPcm16FrameBatcher(batchSamples: number): Pcm16FrameBatcher {
  if (batchSamples <= 0) {
    throw new Error(`createPcm16FrameBatcher: batchSamples must be positive, got ${batchSamples}`);
  }

  let parts: Int16Array[] = [];
  let pending = 0;

  const concat = (): Int16Array => {
    if (parts.length === 1) return parts[0];
    const merged = new Int16Array(pending);
    let offset = 0;
    for (const part of parts) {
      merged.set(part, offset);
      offset += part.length;
    }
    return merged;
  };

  return {
    push(pcm16) {
      if (pcm16.length === 0) return null;
      parts.push(pcm16);
      pending += pcm16.length;
      if (pending < batchSamples) return null;
      const batch = concat();
      parts = [];
      pending = 0;
      return batch;
    },
    drain() {
      if (pending === 0) return null;
      const batch = concat();
      parts = [];
      pending = 0;
      return batch;
    },
    clear() {
      parts = [];
      pending = 0;
    },
    get pendingSamples() {
      return pending;
    },
  };
}
