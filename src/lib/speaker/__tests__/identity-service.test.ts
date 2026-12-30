// Vitest globals are available - no explicit imports needed
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import {
  __resetSpeakerIdentityForTests,
  __flushSpeakerWritesForTests,
  getSpeakerIdentitySnapshot,
  identifyUtterance,
  loadSpeakerIdentity,
  renameSpeaker,
  setSpeakerIdentityEnabled,
  speakerLabelOf,
  subscribeToSpeakerIdentity,
  deleteSpeaker,
  SPEAKER_LABELS_PREF_KEY,
} from '../identity-service';
import { __resetVoiceprintDBForTests, getVoiceprintDB } from '../voiceprint-db';
import { createVoiceprint } from '../identify';
import { getUtteranceAnalyzer } from '@/lib/stt/utterance-analyzer';

const h = vi.hoisted(() => ({ embeddings: [] as number[][][], client: null as unknown }));

vi.mock('../embedding-client', () => ({
  getSpeakerEmbeddingClient: async () => {
    if (!h.client) return null;
    return {
      embedWindows: async () =>
        h.embeddings.shift()?.map((values, index) => ({
          embedding: Float32Array.from(values),
          startSeconds: index * 1.5,
        })) ?? [],
    };
  },
}));

const NORTH = [1, 0, 0, 0];
const EAST = [0, 1, 0, 0];
const utterance = Int16Array.from({ length: 16000 * 2 }, (_, i) => (i % 100) - 50);

async function enable(): Promise<void> {
  h.client = {};
  await setSpeakerIdentityEnabled(true);
}

describe('speaker identity service', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    __resetSpeakerIdentityForTests();
    __resetVoiceprintDBForTests();
    globalThis.indexedDB = new IDBFactory();
    localStorage.clear();
    h.embeddings = [];
    h.client = null;
    await loadSpeakerIdentity();
  });

  afterEach(async () => {
    // Let queued voiceprint writes finish before the next test swaps the DB.
    await __flushSpeakerWritesForTests();
  });

  it('is off by default: no analyzer, no labels, preference persisted on enable', async () => {
    expect(getUtteranceAnalyzer()).toBeNull();
    expect(await identifyUtterance(utterance, 16000)).toBeNull();
    expect(getSpeakerIdentitySnapshot().status).toBe('off');

    await enable();
    expect(getSpeakerIdentitySnapshot()).toMatchObject({ enabled: true, status: 'ready' });
    expect(typeof getUtteranceAnalyzer()).toBe('function');
    expect(localStorage.getItem(SPEAKER_LABELS_PREF_KEY)).toBe('1');

    await setSpeakerIdentityEnabled(false);
    expect(getUtteranceAnalyzer()).toBeNull();
    expect(localStorage.getItem(SPEAKER_LABELS_PREF_KEY)).toBe('0');
  });

  it('reports an error instead of pretending when no worker can run', async () => {
    h.client = null;
    await setSpeakerIdentityEnabled(true);
    expect(getSpeakerIdentitySnapshot()).toMatchObject({ enabled: true, status: 'error' });
    expect(getUtteranceAnalyzer()).toBeNull();
  });

  it('enrols a new voice, then matches it and opens a second voice', async () => {
    await enable();
    h.embeddings = [[[...NORTH]], [[...NORTH]], [[...EAST]]];

    const first = await identifyUtterance(utterance, 16000);
    expect(first).toMatchObject({ uncertain: false, score: 1 });
    const second = await identifyUtterance(utterance, 16000);
    expect(second!.id).toBe(first!.id);
    expect(second!.score).toBeCloseTo(1, 5);
    expect(getSpeakerIdentitySnapshot().voiceprints).toHaveLength(1);
    expect(speakerLabelOf(first!.id)).toBe('Speaker A');

    const third = await identifyUtterance(utterance, 16000);
    expect(third!.id).not.toBe(first!.id);
    expect(speakerLabelOf(third!.id)).toBe('Speaker B');

    await renameSpeaker(first!.id, '  Alice ');
    expect(speakerLabelOf(first!.id)).toBe('Alice');
    expect(speakerLabelOf(third!.id)).toBe('Speaker B'); // existing labels do not move

    await __flushSpeakerWritesForTests();
    const stored = await (await getVoiceprintDB()).getAll();
    expect(stored.find((row) => row.id === first!.id)).toMatchObject({ name: 'Alice', samples: 2 });

    await deleteSpeaker(first!.id);
    expect(speakerLabelOf(first!.id)).toBeNull();
    expect(getSpeakerIdentitySnapshot().voiceprints.map((row) => row.id)).toEqual([third!.id]);
    await __flushSpeakerWritesForTests();
    expect((await (await getVoiceprintDB()).getAll()).map((row) => row.id)).toEqual([third!.id]);
  });

  it('returns no label for short audio, mixed voices or ambiguous matches', async () => {
    await enable();
    // Too short to label at all.
    expect(await identifyUtterance(utterance.subarray(0, 8000), 16000)).toBeNull();

    // Windows disagree with each other: two voices in one turn.
    h.embeddings = [[[...NORTH], [...EAST]]];
    expect(await identifyUtterance(utterance, 16000)).toBeNull();
    expect(getSpeakerIdentitySnapshot().voiceprints).toHaveLength(0);

    // Nothing above the floor, and 1.25s: long enough to match, too short to enrol.
    h.embeddings = [[[0.5, 0.5, 0.707]]];
    expect(await identifyUtterance(utterance.subarray(0, 20000), 16000)).toBeNull();
    expect(getSpeakerIdentitySnapshot().voiceprints).toHaveLength(0);

    // Enrol one voice, then show a turn half of which is close to it: no clean majority.
    h.embeddings = [[[...NORTH]]];
    const enrolled = await identifyUtterance(utterance, 16000);
    h.embeddings = [[[...NORTH], [...EAST]]];
    expect(await identifyUtterance(utterance, 16000)).toBeNull();
    expect(getSpeakerIdentitySnapshot().voiceprints.map((row) => row.id)).toEqual([enrolled!.id]);
  });

  it('matches on the whole turn, so a weak trailing window does not lose the label', async () => {
    await enable();
    h.embeddings = [[[...NORTH]]];
    const enrolled = await identifyUtterance(utterance, 16000);

    // Same voice again: one clear window plus a trailing one that scores only
    // 0.5 against the enrolled voice on its own.
    h.embeddings = [[[...NORTH], [0.5, 0.866, 0, 0]]];
    const again = await identifyUtterance(utterance, 16000);
    expect(again!.id).toBe(enrolled!.id);
    expect(again!.uncertain).toBe(false);
    expect(getSpeakerIdentitySnapshot().voiceprints).toHaveLength(1);
  });

  it('keeps variable short lines of one voice together (floor 0.52, not 0.62)', async () => {
    await enable();
    h.embeddings = [[[...NORTH]]];
    const first = await identifyUtterance(utterance, 16000);

    // 0.6 alike: under anarlog's 0.62 this line opened a second voice.
    h.embeddings = [[[0.6, 0.8, 0, 0]]];
    const second = await identifyUtterance(utterance, 16000);
    expect(second).toMatchObject({ id: first!.id, uncertain: false });
    expect(getSpeakerIdentitySnapshot().voiceprints).toHaveLength(1);
  });

  it('flags a turn between two similar voices as uncertain instead of naming one', async () => {
    await enable();
    // Two voices 0.5 alike: the second enrols as its own voice.
    h.embeddings = [[[...NORTH]]];
    const first = await identifyUtterance(utterance, 16000);
    h.embeddings = [[[0.5, 0.866, 0, 0]]];
    const second = await identifyUtterance(utterance, 16000);
    expect(second!.id).not.toBe(first!.id);

    // Half-way between them (30Â° from each): 0.866 for both, no margin â†’ not trusted.
    h.embeddings = [[[0.866, 0.5, 0, 0]]];
    const between = await identifyUtterance(utterance, 16000);
    expect(between!.uncertain).toBe(true);
    // An uncertain turn is not folded into either voice.
    expect(getSpeakerIdentitySnapshot().voiceprints.map((row) => row.samples)).toEqual([1, 1]);
  });

  it('merges a split voice back together and keeps old labels pointing at it', async () => {
    // Two voiceprints of one voice, 0.6 alike, as an earlier session left them.
    const db = await getVoiceprintDB();
    const older = { ...createVoiceprint(NORTH, new Date('2026-12-30T09:00:00Z')), samples: 3 };
    const newer = { ...createVoiceprint([0.6, 0.8, 0, 0], new Date('2026-12-30T10:00:00Z')), name: 'Alice' };
    await db.put({ ...older, embedding: Array.from(Float32Array.from(NORTH)) });
    await db.put(newer);
    __resetSpeakerIdentityForTests();
    await loadSpeakerIdentity();
    expect(getSpeakerIdentitySnapshot().voiceprints).toHaveLength(1);

    const kept = getSpeakerIdentitySnapshot().voiceprints[0];
    expect(kept.id).toBe(older.id); // the older voice survives, so its label is stable
    expect(kept).toMatchObject({ name: 'Alice', samples: 4 });
    expect(speakerLabelOf(older.id)).toBe('Alice');
    expect(speakerLabelOf(newer.id)).toBe('Alice'); // lines labelled before the merge follow
    await __flushSpeakerWritesForTests();
    expect((await (await getVoiceprintDB()).getAll()).map((row) => row.id)).toEqual([older.id]);
  });

  it('notifies subscribers when the snapshot changes', async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToSpeakerIdentity(listener);
    await enable();
    expect(listener).toHaveBeenCalled();
    unsubscribe();
    listener.mockClear();
    await setSpeakerIdentityEnabled(false);
    expect(listener).not.toHaveBeenCalled();
  });
});
