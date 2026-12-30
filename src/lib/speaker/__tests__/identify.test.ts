// Vitest globals are available - no explicit imports needed
import {
  createVoiceprint,
  foldIntoVoiceprint,
  matchVoiceprint,
  speakerLabels,
  voiceprintLabel,
  voiceprintOrder,
  MAX_CENTROID_SAMPLES,
} from '../identify';
import type { StoredVoiceprint } from '../voiceprint-db';

const NORTH = [1, 0, 0, 0];
const EAST = [0, 1, 0, 0];

function voice(id: string, embedding: number[], over: Partial<StoredVoiceprint> = {}): StoredVoiceprint {
  return {
    id,
    name: null,
    embedding,
    samples: 1,
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:00.000Z',
    ...over,
  };
}

describe('voiceprint identification', () => {
  it('matches above the floor and flags a thin margin as uncertain', () => {
    const voices = [voice('north', NORTH), voice('east', EAST)];
    expect(matchVoiceprint(NORTH, voices)).toEqual({ id: 'north', score: 1, uncertain: false });

    // cosine([1,1,0,0]/√2, north) = 0.707 and the same for east: margin 0.
    const between = [0.707, 0.707, 0, 0];
    expect(matchVoiceprint(between, voices)).toMatchObject({ uncertain: true });
    expect(matchVoiceprint(between, voices)!.score).toBeCloseTo(0.707, 2);

    // 0.4 to north and 0.5 to east: both under the 0.62 floor.
    expect(matchVoiceprint([0.4, 0.5, 0.77], voices)).toBeNull();
    expect(matchVoiceprint(NORTH, [])).toBeNull();
  });

  it('folds new utterances into a running-mean centroid and then stops', () => {
    const first = createVoiceprint(NORTH);
    const second = foldIntoVoiceprint(first, EAST);
    expect(second.samples).toBe(2);
    // Mean of two unit vectors, re-normalised.
    expect(second.embedding[0]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(second.embedding[1]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(matchVoiceprint(EAST, [second])!.score).toBeCloseTo(Math.SQRT1_2, 5);

    let capped = second;
    for (let i = 0; i < MAX_CENTROID_SAMPLES - 2; i++) capped = foldIntoVoiceprint(capped, EAST);
    expect(capped.samples).toBe(MAX_CENTROID_SAMPLES);
    const frozen = capped.embedding;
    for (let i = 0; i < 5; i++) capped = foldIntoVoiceprint(capped, NORTH);
    expect(capped.samples).toBe(MAX_CENTROID_SAMPLES);
    expect(capped.embedding).toEqual(frozen); // frozen after the cap
  });

  it('labels voices A, B, ... in creation order unless named', () => {
    const voices = [
      voice('late', NORTH, { createdAt: '2026-12-30T12:00:00.000Z', name: 'Alice' }),
      voice('early', EAST, { createdAt: '2026-12-30T09:00:00.000Z' }),
      voice('mid', NORTH, { createdAt: '2026-12-30T10:00:00.000Z' }),
    ];
    expect(voiceprintOrder(voices).map((entry) => entry.id)).toEqual(['early', 'mid', 'late']);
    expect(voiceprintLabel(0)).toBe('Speaker A');
    expect(voiceprintLabel(25)).toBe('Speaker Z');
    expect(voiceprintLabel(26)).toBe('Speaker AA');
    expect(Object.fromEntries(speakerLabels(voices))).toEqual({
      early: 'Speaker A',
      mid: 'Speaker B',
      late: 'Alice',
    });
  });
});
