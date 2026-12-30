// Vitest globals are available - no explicit imports needed
import {
  cosineSimilarity,
  emptyBestPair,
  isUniqueBest,
  pickUniqueAssignments,
  updateBestPair,
  MIN_UNIQUE_MARGIN,
  MIN_UNIQUE_SCORE,
} from '../matching';

// Mirrors the anarlog tests for crates/voiceprint/src/matching.rs.

describe('speaker matching (anarlog port)', () => {
  it('cosine guards: length mismatch, empty and zero-norm inputs return null', () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1, 10);
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBeNull();
    expect(cosineSimilarity([], [])).toBeNull();
    expect(cosineSimilarity([0, 0], [1, 0])).toBeNull();
    expect(cosineSimilarity([NaN, 0], [1, 0])).toBeNull();
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 10);
  });

  it('tracks the best key and the runner-up among other keys', () => {
    const pair = emptyBestPair();
    updateBestPair(pair, 'ada', 0.41);
    updateBestPair(pair, 'marco', 0.84);
    updateBestPair(pair, 'ada', 0.31); // worse than ada's earlier score
    updateBestPair(pair, 'marco', 0.80); // same key, not a runner-up
    updateBestPair(pair, 'bob', 0.70);
    expect(pair).toEqual({ key: 'marco', best: 0.84, second: 0.70 });
  });

  it('isUniqueBest needs the floor and the margin', () => {
    expect(isUniqueBest(0.7, Number.NEGATIVE_INFINITY)).toBe(true);
    expect(isUniqueBest(0.84, 0.41, MIN_UNIQUE_SCORE, MIN_UNIQUE_MARGIN)).toBe(true);
    expect(isUniqueBest(0.71, 0.68, MIN_UNIQUE_SCORE, MIN_UNIQUE_MARGIN)).toBe(false);
    expect(isUniqueBest(0.51, Number.NEGATIVE_INFINITY)).toBe(false);
  });

  it('assigns a mutual, unopposed best match', () => {
    expect(
      pickUniqueAssignments([
        { speaker: 'marco', person: 'marco', score: 0.84 },
        { speaker: 'marco', person: 'ada', score: 0.41 },
        { speaker: 'ada', person: 'ada', score: 0.81 },
        { speaker: 'ada', person: 'marco', score: 0.38 },
      ]),
    ).toEqual([
      { speaker: 'ada', person: 'ada', score: 0.81 },
      { speaker: 'marco', person: 'marco', score: 0.84 },
    ]);
  });

  it('refuses to guess when two speakers want the same person', () => {
    expect(
      pickUniqueAssignments([
        { speaker: 's1', person: 'marco', score: 0.88 },
        { speaker: 's2', person: 'marco', score: 0.86 },
      ]),
    ).toEqual([]);
  });

  it('refuses to guess when the margin is thin or the floor is missed', () => {
    expect(
      pickUniqueAssignments([
        { speaker: 's1', person: 'marco', score: 0.71 },
        { speaker: 's1', person: 'ada', score: 0.68 },
      ]),
    ).toEqual([]);
    expect(pickUniqueAssignments([{ speaker: 's1', person: 'marco', score: 0.51 }])).toEqual([]);
  });
});
