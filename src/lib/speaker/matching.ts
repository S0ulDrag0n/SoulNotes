// ---------------------------------------------------------------------------
// Speaker matching rules — ported from anarlog (MIT)
// ---------------------------------------------------------------------------
// Source: https://github.com/fastrepl/anarlog  crates/voiceprint/src/matching.rs
// (MIT licence; re-implemented here in TypeScript).
//
// The rule: only name a speaker when its best score clears a floor AND beats
// the runner-up by a margin — on both sides of the pairing, so one speaker
// cannot claim two people and one person cannot be claimed by two speakers.
// The margin is the whole point: between two similar voices it refuses to guess
// instead of returning a confident-looking wrong name.

/** Lowest cosine that may count as the same voice. */
export const MIN_UNIQUE_SCORE = 0.62;
/** How far the best match must beat the runner-up to be trusted. */
export const MIN_UNIQUE_MARGIN = 0.08;

const NEGATIVE_INFINITY = Number.NEGATIVE_INFINITY;

/**
 * Cosine similarity of two embeddings. Returns null for mismatched or empty
 * inputs and for a zero-norm vector, so a caller can never mistake junk for a
 * confident score.
 */
export function cosineSimilarity(
  left: ArrayLike<number>,
  right: ArrayLike<number>,
): number | null {
  if (left.length !== right.length || left.length === 0) return null;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < left.length; i++) {
    const a = left[i];
    const b = right[i];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  const denominator = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
  if (!(denominator > 0)) return null;
  return Math.max(-1, Math.min(1, dot / denominator));
}

/** Best score seen for a key, plus the runner-up among the OTHER keys. */
export interface BestPair {
  key: string;
  best: number;
  second: number;
}

export function emptyBestPair(): BestPair {
  return { key: '', best: NEGATIVE_INFINITY, second: NEGATIVE_INFINITY };
}

/** `update_best_pair`: fold one (key, score) observation into the pair. */
export function updateBestPair(pair: BestPair, key: string, score: number): void {
  if (score > pair.best) {
    if (pair.key !== key) pair.second = pair.best;
    pair.key = key;
    pair.best = score;
  } else if (pair.key !== key && score > pair.second) {
    pair.second = score;
  }
}

/** `is_unique_best`: floor cleared, and either unopposed or ahead by the margin. */
export function isUniqueBest(
  best: number,
  second: number,
  minScore: number = MIN_UNIQUE_SCORE,
  minMargin: number = MIN_UNIQUE_MARGIN,
): boolean {
  return best >= minScore && (second === NEGATIVE_INFINITY || best - second >= minMargin);
}

/** One candidate pairing: a detected voice segment would be `person`. */
export interface SpeakerScore {
  speaker: string;
  person: string;
  score: number;
}

export interface SpeakerAssignment {
  speaker: string;
  person: string;
  score: number;
}

/**
 * `pick_unique_voiceprint_assignments`: keep only mutual, unopposed best
 * matches. A pairing survives when the speaker's best person is this person by
 * the margin, AND this person's best speaker is that speaker by the margin.
 */
export function pickUniqueAssignments(
  scores: SpeakerScore[],
  minScore: number = MIN_UNIQUE_SCORE,
  minMargin: number = MIN_UNIQUE_MARGIN,
): SpeakerAssignment[] {
  const bestPersonBySpeaker = new Map<string, BestPair>();
  const bestSpeakerByPerson = new Map<string, BestPair>();
  for (const { speaker, person, score } of scores) {
    let bySpeaker = bestPersonBySpeaker.get(speaker);
    if (!bySpeaker) {
      bySpeaker = emptyBestPair();
      bestPersonBySpeaker.set(speaker, bySpeaker);
    }
    updateBestPair(bySpeaker, person, score);
    let byPerson = bestSpeakerByPerson.get(person);
    if (!byPerson) {
      byPerson = emptyBestPair();
      bestSpeakerByPerson.set(person, byPerson);
    }
    updateBestPair(byPerson, speaker, score);
  }

  const assignments: SpeakerAssignment[] = [];
  for (const [speaker, personPair] of bestPersonBySpeaker) {
    if (!isUniqueBest(personPair.best, personPair.second, minScore, minMargin)) continue;
    const speakerPair = bestSpeakerByPerson.get(personPair.key);
    if (!speakerPair || speakerPair.key !== speaker) continue;
    if (!isUniqueBest(speakerPair.best, speakerPair.second, minScore, minMargin)) continue;
    assignments.push({ speaker, person: personPair.key, score: personPair.best });
  }
  assignments.sort((a, b) =>
    a.speaker === b.speaker ? a.person.localeCompare(b.person) : a.speaker.localeCompare(b.speaker),
  );
  return assignments;
}

/** Mean of unit vectors, re-normalised; null when they carry no direction. */
export function meanDirection(vectors: ReadonlyArray<ArrayLike<number>>): Float32Array | null {
  if (vectors.length === 0) return null;
  const length = vectors[0].length;
  const mean = new Float32Array(length);
  for (const vector of vectors) {
    if (vector.length !== length) return null;
    for (let i = 0; i < length; i++) mean[i] += vector[i];
  }
  let norm = 0;
  for (let i = 0; i < length; i++) norm += mean[i] * mean[i];
  norm = Math.sqrt(norm);
  if (!(norm > 0) || !Number.isFinite(norm)) return null;
  for (let i = 0; i < length; i++) mean[i] /= norm;
  return mean;
}
