// ---------------------------------------------------------------------------
// Transcript echo suppression — dedupe re-delivered final transcript payloads
// ---------------------------------------------------------------------------
// Live QA (2026-11-29 drills) showed the deployed realtime backend echoing
// one finalized segment's `input_audio_transcription.completed` event 2–4×:
// the panel appended a duplicate item per echo and /api/translate fired per
// copy.
// This module owns the suppression decision. It sits inside the STT seam and
// consumes only seam-level data (opaque server item id, text, finality) — no
// wire protocol details; any backend that echoes its finals can reuse it.
//
// Two keys, in order of strength:
//   1. Server item id (opaque, carried by the seam transcript payload). A
//      second finalized payload with the same id is by definition the same
//      utterance re-delivered — drop it regardless of timing, and keep it
//      working across the full session (bounded FIFO memory).
//   2. Same-text signature fallback for backends/deliveries without ids:
//      identical final text within a SHORT window is treated as an echo.
//      Observed echoes land ≤ ~260ms apart; the observed legit repeat
//      (two plays of the same sentence, distinct segments) was 6.3s apart.
//      The default 1000ms window keeps ~4× margin on both sides.
// ---------------------------------------------------------------------------

/** Seam-level transcript payload this deduper judges (matches SttTranscriptPayload). */
export interface TranscriptDedupeCandidate {
  text: string;
  /** Only finalized payloads are judged; streaming partials always pass. */
  isFinal: boolean;
  /** Opaque server-side item id, when the wire carried one. */
  serverItemId?: string;
}

export interface TranscriptDeduper {
  /** True when the payload should be appended as a new utterance. */
  accept(candidate: TranscriptDedupeCandidate, nowMs: number): boolean;
  /** Forget all history — call when a fresh wire session starts. */
  reset(): void;
}

export interface TranscriptDedupeOptions {
  /**
   * Window (ms) within which an identical final text (no item id) counts as
   * an echo. Keep it short: legit identical utterances arriving inside this
   * window from an id-less backend are indistinguishable from echoes.
   */
  signatureWindowMs?: number;
  /** Max server item ids tracked (FIFO eviction). */
  maxTrackedItemIds?: number;
  /** Max same-text signatures tracked (FIFO eviction). */
  maxTrackedSignatures?: number;
}

/** Default echo window — see module header for the live-QA justification. */
export const DEFAULT_TRANSCRIPT_ECHO_WINDOW_MS = 1000;
const DEFAULT_MAX_TRACKED_ITEM_IDS = 256;
const DEFAULT_MAX_TRACKED_SIGNATURES = 16;

export function createTranscriptDeduper(
  options: TranscriptDedupeOptions = {},
): TranscriptDeduper {
  const signatureWindowMs = options.signatureWindowMs ?? DEFAULT_TRANSCRIPT_ECHO_WINDOW_MS;
  const maxTrackedItemIds = options.maxTrackedItemIds ?? DEFAULT_MAX_TRACKED_ITEM_IDS;
  const maxTrackedSignatures = options.maxTrackedSignatures ?? DEFAULT_MAX_TRACKED_SIGNATURES;

  /** finalized item ids seen, oldest first (parallel array + set for FIFO). */
  let itemIds: string[] = [];
  const seenItemIds = new Set<string>();
  /** trimmed texts accepted recently, oldest first. */
  let signatureOrder: string[] = [];
  const signatureAcceptedAt = new Map<string, number>();

  const rememberItemId = (id: string) => {
    if (seenItemIds.has(id)) return;
    seenItemIds.add(id);
    itemIds.push(id);
    while (itemIds.length > maxTrackedItemIds) {
      const evicted = itemIds.shift();
      if (evicted) seenItemIds.delete(evicted);
    }
  };

  const rememberSignature = (signature: string, nowMs: number) => {
    signatureAcceptedAt.set(signature, nowMs);
    if (!signatureOrder.includes(signature)) signatureOrder.push(signature);
    while (signatureOrder.length > maxTrackedSignatures) {
      const evicted = signatureOrder.shift();
      if (evicted === undefined) break;
      signatureAcceptedAt.delete(evicted);
    }
  };

  const isEchoBySignature = (signature: string, nowMs: number): boolean => {
    const acceptedAt = signatureAcceptedAt.get(signature);
    if (acceptedAt === undefined) return false;
    return nowMs - acceptedAt < signatureWindowMs;
  };

  return {
    accept(candidate, nowMs) {
      if (!candidate.isFinal) return true;

      const id = candidate.serverItemId;
      if (id) {
        // A re-delivery of the same server item is always the same utterance,
        // however late it arrives — timing does not soften it.
        if (seenItemIds.has(id)) return false;
        rememberItemId(id);
        return true;
      }

      // No item id on the wire: fall back to the same-text signature.
      const signature = candidate.text.trim();
      if (!signature) return true;
      if (isEchoBySignature(signature, nowMs)) return false;
      rememberSignature(signature, nowMs);
      return true;
    },
    reset() {
      itemIds = [];
      seenItemIds.clear();
      signatureOrder = [];
      signatureAcceptedAt.clear();
    },
  };
}
