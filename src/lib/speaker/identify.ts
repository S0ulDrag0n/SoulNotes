// Voiceprint bookkeeping on top of the anarlog matching rule.

import {
  cosineSimilarity,
  emptyBestPair,
  meanDirection,
  updateBestPair,
  isUniqueBest,
  MIN_UNIQUE_MARGIN,
  MIN_UNIQUE_SCORE,
} from './matching';
import type { StoredVoiceprint } from './voiceprint-db';

/** Which voice an utterance sounded like. `uncertain` = close to a second voice. */
export interface SpeakerMatch {
  id: string;
  score: number;
  uncertain: boolean;
}

/** After this many utterances a centroid stops moving (guards against drift). */
export const MAX_CENTROID_SAMPLES = 20;

function nowIso(now: Date): string {
  return now.toISOString();
}

function newId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `voice-${uuid}`;
  return `voice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Compare one embedding with every voiceprint. Returns null when nothing
 * clears the score floor; otherwise the best voiceprint, marked `uncertain`
 * when the runner-up is within the margin (the anarlog rule: do not trust a
 * thin margin).
 */
export function matchVoiceprint(
  embedding: ArrayLike<number>,
  voiceprints: StoredVoiceprint[],
  minScore: number = MIN_UNIQUE_SCORE,
  minMargin: number = MIN_UNIQUE_MARGIN,
): SpeakerMatch | null {
  const pair = emptyBestPair();
  for (const voiceprint of voiceprints) {
    const score = cosineSimilarity(embedding, voiceprint.embedding);
    if (score !== null) updateBestPair(pair, voiceprint.id, score);
  }
  if (!pair.key || pair.best < minScore) return null;
  return {
    id: pair.key,
    score: pair.best,
    uncertain: !isUniqueBest(pair.best, pair.second, minScore, minMargin),
  };
}

export function createVoiceprint(
  embedding: ArrayLike<number>,
  now: Date = new Date(),
): StoredVoiceprint {
  const stamp = nowIso(now);
  return {
    id: newId(),
    name: null,
    embedding: Array.from(embedding),
    samples: 1,
    createdAt: stamp,
    updatedAt: stamp,
  };
}

/** Fold one more utterance into a voiceprint's centroid (running mean). */
export function foldIntoVoiceprint(
  voiceprint: StoredVoiceprint,
  embedding: ArrayLike<number>,
  now: Date = new Date(),
): StoredVoiceprint {
  if (voiceprint.samples >= MAX_CENTROID_SAMPLES) {
    return { ...voiceprint, updatedAt: nowIso(now) };
  }
  // Running mean weighted by the utterances already folded in.
  const weighted = new Array<number>(voiceprint.embedding.length);
  for (let i = 0; i < weighted.length; i++) {
    weighted[i] = voiceprint.embedding[i] * voiceprint.samples + embedding[i];
  }
  const mean = meanDirection([weighted]);
  if (!mean) return { ...voiceprint, updatedAt: nowIso(now) };
  return {
    ...voiceprint,
    embedding: Array.from(mean),
    samples: voiceprint.samples + 1,
    updatedAt: nowIso(now),
  };
}

/** Oldest first, so unnamed voices get stable labels. */
export function voiceprintOrder(voiceprints: StoredVoiceprint[]): StoredVoiceprint[] {
  return voiceprints.slice().sort((a, b) =>
    a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt),
  );
}

/** A..Z, AA.., by creation order among ALL voiceprints (names never move). */
export function voiceprintLabel(index: number): string {
  let value = index;
  let label = '';
  do {
    label = String.fromCharCode(65 + (value % 26)) + label;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return `Speaker ${label}`;
}

/** id → name-or-label for every voiceprint. */
export function speakerLabels(voiceprints: StoredVoiceprint[]): Map<string, string> {
  const labels = new Map<string, string>();
  voiceprintOrder(voiceprints).forEach((voiceprint, index) => {
    labels.set(voiceprint.id, voiceprint.name?.trim() || voiceprintLabel(index));
  });
  return labels;
}
