// ---------------------------------------------------------------------------
// Speaker identity service (module-level singleton)
// ---------------------------------------------------------------------------
// Opt-in. When enabled it loads the ECAPA speaker-embedding worker and hooks
// the audio.cpp adapter's per-utterance analysis seam, so every finished
// utterance is compared with the voices heard so far:
//
//   - a voice that clears the score floor and the runner-up margin is matched
//     (and folded into that voiceprint's centroid);
//   - a voice nothing matches becomes a new, unnamed voiceprint ("Speaker A");
//   - an utterance whose windows disagree (two voices in one turn, or two
//     voices that sound alike) gets no label rather than a wrong one.
//
// The user names voiceprints; names are resolved at render time, so renaming
// relabels every transcript line that referenced the voice.

import { getSpeakerEmbeddingClient, type SpeakerWindowEmbedding } from './embedding-client';
import { getVoiceprintDB, type StoredVoiceprint } from './voiceprint-db';
import {
  createVoiceprint,
  foldIntoVoiceprint,
  matchVoiceprint,
  speakerLabels,
  voiceprintOrder,
  MAX_CENTROID_SAMPLES,
} from './identify';
import { cosineSimilarity, meanDirection } from './matching';
import { setUtteranceAnalyzer, type UtteranceAnalyzer, type UtteranceSpeaker } from '@/lib/stt/utterance-analyzer';

/** localStorage flag: speaker labels are off until the user turns them on. */
export const SPEAKER_LABELS_PREF_KEY = 'soulnotes_speaker_labels';
/** Utterances shorter than this are not labelled at all. */
export const MIN_SPEAKER_SECONDS = 1;
/** Shorter than this a new voice is matched but never enrolled. */
export const MIN_NEW_VOICE_SECONDS = 1.5;
/**
 * Below this window-to-window similarity a turn is treated as two voices and
 * gets no label. Measured on the ECAPA model: windows of one voice stay above
 * ~0.5, clearly different voices sit near 0.1–0.25.
 */
export const MIXED_TURN_SCORE = 0.35;
/** Enrol a new voice only from windows at least this alike. */
export const MIN_NEW_VOICE_COHERENCE = 0.5;
const WINDOW_SECONDS = 3;
const HOP_SECONDS = 1.5;

export type SpeakerIdentityStatus = 'off' | 'loading' | 'ready' | 'error';

/**
 * Lowest cosine that may count as the same voice. anarlog's 0.62 is tuned for
 * its own embeddings; on this ECAPA model the SHORT lines of live speech score
 * much lower against each other than long clips do. Measured with the shipped
 * model on padded conversational lines (three voices, three noise levels):
 * 0.62 split one speaker into six and left 5-6 lines uncertain; 0.50-0.55 kept
 * each voice as exactly one speaker; 0.58 began to split again.
 */
export const SPEAKER_MATCH_FLOOR = 0.52;

export interface SpeakerIdentitySnapshot {
  enabled: boolean;
  status: SpeakerIdentityStatus;
  error: string | null;
  voiceprints: StoredVoiceprint[];
  /** removed voiceprint id → the voice it was merged into (same voice, split earlier). */
  aliases: Record<string, string>;
}

const SERVER_SNAPSHOT: SpeakerIdentitySnapshot = Object.freeze({
  enabled: false,
  status: 'off',
  error: null,
  voiceprints: [],
  aliases: {},
}) as SpeakerIdentitySnapshot;

let snapshot: SpeakerIdentitySnapshot = SERVER_SNAPSHOT;
const listeners = new Set<() => void>();
let loadPromise: Promise<void> | null = null;
let writes: Promise<void> = Promise.resolve();
let identifyChain: Promise<unknown> = Promise.resolve();
let labelsCache: { source: StoredVoiceprint[]; labels: Map<string, string> } | null = null;

function setSnapshot(patch: Partial<SpeakerIdentitySnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((listener) => listener());
}

function readPreference(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(SPEAKER_LABELS_PREF_KEY) === '1';
  } catch {
    return false;
  }
}

function writePreference(on: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(SPEAKER_LABELS_PREF_KEY, on ? '1' : '0');
  } catch {
    // storage can be unavailable (private mode); the choice lasts this session
  }
}

function persist(voiceprint: StoredVoiceprint): void {
  writes = writes
    .then(async () => {
      const db = await getVoiceprintDB();
      await db.put(voiceprint);
    })
    .catch((error: unknown) => {
      console.warn('[speaker] could not save voiceprint:', error);
    });
}

function persistDelete(id: string): void {
  writes = writes
    .then(async () => {
      const db = await getVoiceprintDB();
      await db.delete(id);
    })
    .catch((error: unknown) => {
      console.warn('[speaker] could not delete voiceprint:', error);
    });
}

function commitVoiceprint(voiceprint: StoredVoiceprint): void {
  const exists = snapshot.voiceprints.some((entry) => entry.id === voiceprint.id);
  setSnapshot({
    voiceprints: exists
      ? snapshot.voiceprints.map((entry) => (entry.id === voiceprint.id ? voiceprint : entry))
      : voiceprintOrder([...snapshot.voiceprints, voiceprint]),
  });
  persist(voiceprint);
  consolidateSplitVoiceprints();
}

/**
 * Two voiceprints at least `SPEAKER_MATCH_FLOOR` alike are one voice recorded
 * twice — a split (an early line scored low against a young centroid). Fold
 * them into the older voice so a split heals itself instead of accumulating,
 * and remember the removed id so lines already labelled with it follow along.
 */
function consolidateSplitVoiceprints(): void {
  for (;;) {
    const voiceprints = snapshot.voiceprints;
    let merge: [StoredVoiceprint, StoredVoiceprint] | null = null;
    outer: for (let i = 0; i < voiceprints.length; i++) {
      for (let j = i + 1; j < voiceprints.length; j++) {
        const score = cosineSimilarity(voiceprints[i].embedding, voiceprints[j].embedding);
        if (score !== null && score >= SPEAKER_MATCH_FLOOR) {
          merge = [voiceprints[i], voiceprints[j]];
          break outer;
        }
      }
    }
    if (!merge) return;
    const [first, second] = merge;
    const [kept, dropped] =
      first.createdAt <= second.createdAt ? [first, second] : [second, first];
    const samples = Math.min(MAX_CENTROID_SAMPLES, kept.samples + dropped.samples);
    const merged: StoredVoiceprint = {
      ...kept,
      // The better-heard voice keeps its centroid shape; weight by lines heard.
      embedding: Array.from(
        meanDirection([
          kept.embedding.map((value) => value * kept.samples),
          dropped.embedding.map((value) => value * dropped.samples),
        ]) ?? kept.embedding,
      ),
      samples,
      name: kept.name ?? dropped.name,
      updatedAt: new Date().toISOString(),
    };
    const aliases = { ...snapshot.aliases, [dropped.id]: kept.id };
    for (const [from, to] of Object.entries(aliases)) {
      if (to === dropped.id) aliases[from] = kept.id;
    }
    setSnapshot({
      voiceprints: voiceprints
        .filter((entry) => entry.id !== dropped.id)
        .map((entry) => (entry.id === kept.id ? merged : entry)),
      aliases,
    });
    persist(merged);
    persistDelete(dropped.id);
  }
}

/** Follow merge aliases to the voice that still exists. */
function resolveVoice(id: string): string {
  let current = id;
  for (let hops = 0; hops < 8; hops++) {
    const next = snapshot.aliases[current];
    if (!next || next === current) break;
    current = next;
  }
  return current;
}

const utteranceAnalyzer: UtteranceAnalyzer = (pcm24) => identifyUtterance(pcm24, 24_000);

/** Read stored voiceprints and the preference; re-enable if it was left on. */
export function loadSpeakerIdentity(): Promise<void> {
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const db = await getVoiceprintDB();
        setSnapshot({ voiceprints: voiceprintOrder(await db.getAll()) });
        // Heal splits left by an earlier session as soon as the voices load.
        consolidateSplitVoiceprints();
      } catch (error) {
        console.warn('[speaker] could not load voiceprints:', error);
      }
      if (readPreference()) {
        await setSpeakerIdentityEnabled(true);
      }
    })();
  }
  return loadPromise;
}

export async function setSpeakerIdentityEnabled(on: boolean): Promise<void> {
  writePreference(on);
  if (!on) {
    setUtteranceAnalyzer(null);
    setSnapshot({ enabled: false, status: 'off', error: null });
    return;
  }
  setSnapshot({ enabled: true, status: 'loading', error: null });
  // Attach the seam only once inference is actually ready.
  setUtteranceAnalyzer(null);
  try {
    const client = await getSpeakerEmbeddingClient();
    if (!client) {
      throw new Error('Speaker labels need Web Workers, which this environment does not provide.');
    }
    if (!snapshot.enabled) return; // switched off while loading
    setUtteranceAnalyzer(utteranceAnalyzer);
    setSnapshot({ status: 'ready', error: null });
  } catch (error) {
    if (!snapshot.enabled) return;
    setSnapshot({ status: 'error', error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * How alike a turn's windows are to each other (1 for a single window). Two
 * different voices in one turn land far below `MIXED_TURN_SCORE`; one voice,
 * even across short trailing windows, stays above it.
 */
function minWindowCoherence(windows: SpeakerWindowEmbedding[]): number {
  let lowest = 1;
  for (let i = 0; i < windows.length; i++) {
    for (let j = i + 1; j < windows.length; j++) {
      const score = cosineSimilarity(windows[i].embedding, windows[j].embedding);
      if (score === null) return 0;
      lowest = Math.min(lowest, score);
    }
  }
  return lowest;
}

/**
 * Label one utterance (PCM16 at `sampleRate`). Calls are serialized so two
 * capture sources cannot both create a voiceprint for the same new voice.
 */
export function identifyUtterance(
  pcm: Int16Array,
  sampleRate: number,
  options: { hopSeconds?: number } = {},
): Promise<UtteranceSpeaker | null> {
  const run = async (): Promise<UtteranceSpeaker | null> => {
    if (!snapshot.enabled || snapshot.status !== 'ready') return null;
    const seconds = pcm.length / Math.max(1, sampleRate);
    if (seconds < MIN_SPEAKER_SECONDS) return null;
    const client = await getSpeakerEmbeddingClient();
    if (!client || !snapshot.enabled) return null;
    const windows = await client
      .embedWindows(pcm, sampleRate, {
        windowSeconds: WINDOW_SECONDS,
        hopSeconds: options.hopSeconds ?? HOP_SECONDS,
      })
      .catch((error: Error) => {
        console.warn('[speaker] embedding failed:', error);
        return [] as SpeakerWindowEmbedding[];
      });
    if (windows.length === 0) return null;

    const voiceprints = snapshot.voiceprints;
    const matches = windows.map((window) => matchVoiceprint(window.embedding, voiceprints, SPEAKER_MATCH_FLOOR));
    // Windows confidently naming different voices: two voices in one turn.
    const confidentIds = new Set(
      matches.filter((match) => match && !match.uncertain).map((match) => match!.id),
    );
    if (confidentIds.size >= 2) return null;
    const coherence = minWindowCoherence(windows);
    if (coherence < MIXED_TURN_SCORE) return null;

    // One voice: compare the whole turn (mean of its windows) — steadier than
    // any single window, and immune to a weak trailing window.
    const centroid = meanDirection(windows.map((window) => window.embedding));
    if (!centroid) return null;
    const match = matchVoiceprint(centroid, voiceprints, SPEAKER_MATCH_FLOOR);
    if (match) {
      // Never contradict a window that confidently named a different voice.
      if (confidentIds.size === 1 && !confidentIds.has(match.id)) return null;
      if (!match.uncertain) {
        const voiceprint = voiceprints.find((entry) => entry.id === match.id);
        if (voiceprint) commitVoiceprint(foldIntoVoiceprint(voiceprint, centroid));
      }
      return match;
    }
    // Something was close but nothing cleared the floor cleanly: leave it
    // unlabelled rather than enrol a maybe-voice.
    if (matches.some((entry) => entry !== null)) return null;
    if (seconds < MIN_NEW_VOICE_SECONDS) return null;
    // A new voice is enrolled only from a turn that is clearly one voice.
    if (coherence < MIN_NEW_VOICE_COHERENCE) return null;
    const created = createVoiceprint(centroid);
    commitVoiceprint(created);
    return { id: created.id, score: 1, uncertain: false };
  };
  // Serialize like the VAD gate: the first caller decides whether a new voice
  // is enrolled; later callers then match against it instead of duplicating it.
  const result = identifyChain.then(run, run);
  identifyChain = result.catch(() => undefined);
  return result;
}

/** Give a voice a name; empty string returns it to "Speaker X". */
export async function renameSpeaker(id: string, name: string): Promise<void> {
  const voiceprint = snapshot.voiceprints.find((entry) => entry.id === id);
  if (!voiceprint) return;
  const trimmed = name.trim();
  commitVoiceprint({ ...voiceprint, name: trimmed || null, updatedAt: new Date().toISOString() });
}

export async function deleteSpeaker(id: string): Promise<void> {
  setSnapshot({ voiceprints: snapshot.voiceprints.filter((entry) => entry.id !== id) });
  persistDelete(id);
}

export function subscribeToSpeakerIdentity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSpeakerIdentitySnapshot(): SpeakerIdentitySnapshot {
  return snapshot;
}

export function getSpeakerIdentityServerSnapshot(): SpeakerIdentitySnapshot {
  return SERVER_SNAPSHOT;
}

/** The user-given name for a voice, or null while it is unnamed. */
export function speakerNameOf(id: string): string | null {
  const voiceId = resolveVoice(id);
  return snapshot.voiceprints.find((entry) => entry.id === voiceId)?.name ?? null;
}

/** Name, or "Speaker X" for an unnamed voice; null when the voiceprint is gone. */
export function speakerLabelOf(id: string): string | null {
  if (!labelsCache || labelsCache.source !== snapshot.voiceprints) {
    labelsCache = { source: snapshot.voiceprints, labels: speakerLabels(snapshot.voiceprints) };
  }
  return labelsCache.labels.get(resolveVoice(id)) ?? null;
}

/** Test hook: forget everything (kept preference optional). */
export function __resetSpeakerIdentityForTests(options: { keepVoiceprints?: boolean } = {}): void {
  setUtteranceAnalyzer(null);
  loadPromise = null;
  identifyChain = Promise.resolve();
  writes = Promise.resolve();
  labelsCache = null;
  snapshot = {
    ...SERVER_SNAPSHOT,
    voiceprints: options.keepVoiceprints ? snapshot.voiceprints : [],
  };
}

/** Test hook: wait until queued voiceprint writes have reached IndexedDB. */
export function __flushSpeakerWritesForTests(): Promise<void> {
  return writes;
}
