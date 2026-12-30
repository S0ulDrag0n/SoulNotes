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

export interface SpeakerIdentitySnapshot {
  enabled: boolean;
  status: SpeakerIdentityStatus;
  error: string | null;
  voiceprints: StoredVoiceprint[];
}

const SERVER_SNAPSHOT: SpeakerIdentitySnapshot = Object.freeze({
  enabled: false,
  status: 'off',
  error: null,
  voiceprints: [],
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
}

const utteranceAnalyzer: UtteranceAnalyzer = (pcm24) => identifyUtterance(pcm24, 24_000);

/** Read stored voiceprints and the preference; re-enable if it was left on. */
export function loadSpeakerIdentity(): Promise<void> {
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const db = await getVoiceprintDB();
        setSnapshot({ voiceprints: voiceprintOrder(await db.getAll()) });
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
    const matches = windows.map((window) => matchVoiceprint(window.embedding, voiceprints));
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
    const match = matchVoiceprint(centroid, voiceprints);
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
  return snapshot.voiceprints.find((entry) => entry.id === id)?.name ?? null;
}

/** Name, or "Speaker X" for an unnamed voice; null when the voiceprint is gone. */
export function speakerLabelOf(id: string): string | null {
  if (!labelsCache || labelsCache.source !== snapshot.voiceprints) {
    labelsCache = { source: snapshot.voiceprints, labels: speakerLabels(snapshot.voiceprints) };
  }
  return labelsCache.labels.get(id) ?? null;
}

/** Test hook: forget everything (kept preference optional). */
export function __resetSpeakerIdentityForTests(options: { keepVoiceprints?: boolean } = {}): void {
  setUtteranceAnalyzer(null);
  loadPromise = null;
  identifyChain = Promise.resolve();
  writes = Promise.resolve();
  labelsCache = null;
  snapshot = { ...SERVER_SNAPSHOT, voiceprints: options.keepVoiceprints ? snapshot.voiceprints : [] };
}

/** Test hook: wait until queued voiceprint writes have reached IndexedDB. */
export function __flushSpeakerWritesForTests(): Promise<void> {
  return writes;
}
