// IndexedDB storage for conversation/transcription history + the pure helpers
// that turn the live workspace snapshot into a persistable record.

import { openDatabase } from './idb';
import type { TranscriptMessage } from '@/hooks/useRealtimeTranscription';
import type {
  SavedTranslationMessage,
  SavedTranscriptMessage,
  SessionKind,
  TranscriptSessionRecord,
  TranscriptSource,
} from '@/types/session';

const DB_NAME = 'soulnotes-sessions';
const DB_VERSION = 1;
const STORE_NAME = 'sessions';

export class SessionDatabase {
  private db: IDBDatabase | null = null;

  async init(): Promise<void> {
    this.db = await openDatabase(DB_NAME, DB_VERSION, (db) => {
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    });
  }

  private ensureDb(): IDBDatabase {
    if (!this.db) throw new Error('Session database not initialized.');
    return this.db;
  }

  async getAll(): Promise<TranscriptSessionRecord[]> {
    const db = this.ensureDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll();
      request.onsuccess = () => {
        const rows = (request.result as TranscriptSessionRecord[]).slice();
        rows.sort((a, b) => {
          const created = b.createdAt.localeCompare(a.createdAt);
          return created !== 0 ? created : b.updatedAt.localeCompare(a.updatedAt);
        });
        resolve(rows);
      };
      request.onerror = () => reject(request.error);
    });
  }

  async get(id: string): Promise<TranscriptSessionRecord | null> {
    const db = this.ensureDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(id);
      request.onsuccess = () => resolve((request.result as TranscriptSessionRecord | undefined) ?? null);
      request.onerror = () => reject(request.error);
    });
  }

  async put(record: TranscriptSessionRecord): Promise<void> {
    const db = this.ensureDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put(record);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  async delete(id: string): Promise<void> {
    const db = this.ensureDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).delete(id);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  async clear(): Promise<void> {
    const db = this.ensureDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).clear();
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }
}

let sessionDbPromise: Promise<SessionDatabase> | null = null;

export async function getSessionDB(): Promise<SessionDatabase> {
  if (!sessionDbPromise) {
    sessionDbPromise = (async () => {
      const db = new SessionDatabase();
      await db.init();
      return db;
    })().catch((err) => {
      sessionDbPromise = null;
      throw err;
    });
  }
  return sessionDbPromise;
}

/** Test helper: drop the cached singleton (fresh fake IDB per test). */
export function __resetSessionDBForTests(): void {
  sessionDbPromise = null;
}

// ---------------------------------------------------------------------------
// Snapshot ⇄ record conversion
// ---------------------------------------------------------------------------

export interface SessionSnapshotInput {
  id: string;
  kind: SessionKind;
  sourceLanguage: string;
  targetLanguage: string;
  transcript: string;
  transcriptMessages: TranscriptMessage[];
  translation: string;
  translationMessages: Array<{
    id: string;
    text: string;
    timestamp: Date | string;
  }>;
  summary: string;
}

export function newSessionId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `session-${uuid}`;
  return `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function toIso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function isStreamingMessage(id: string, isStreaming?: boolean): boolean {
  return isStreaming === true || id.startsWith('streaming-') || id.startsWith('translating-');
}

export function buildSessionTitle(
  kind: SessionKind,
  messages: SavedTranscriptMessage[],
  transcript: string,
): string {
  const firstText = messages.find((m) => m.text.trim())?.text?.trim() || transcript.trim();
  if (!firstText) return kind === 'file' ? 'Uploaded audio' : 'New recording';
  const singleLine = firstText.replace(/\s+/g, ' ').trim();
  return singleLine.length > 64 ? `${singleLine.slice(0, 61).trimEnd()}…` : singleLine;
}

export function buildSessionRecord(
  input: SessionSnapshotInput,
  existing?: TranscriptSessionRecord | null,
): TranscriptSessionRecord {
  const now = new Date().toISOString();
  const transcriptMessages: SavedTranscriptMessage[] = input.transcriptMessages
    .filter((m) => m.text.trim() && !isStreamingMessage(m.id, m.isStreaming))
    .map((m) => ({
      id: m.id,
      text: m.text.trim(),
      timestamp: toIso(m.timestamp),
      ...(m.source ? { source: m.source as TranscriptSource } : {}),
    }));

  const translationMessages: SavedTranslationMessage[] = input.translationMessages
    .filter((m) => m.text.trim() && !isStreamingMessage(m.id))
    .map((m) => ({
      id: m.id,
      text: m.text.trim(),
      timestamp: toIso(m.timestamp),
    }));

  const transcript =
    input.transcript.trim() || transcriptMessages.map((m) => m.text).join(' ');

  return {
    id: input.id,
    title: buildSessionTitle(input.kind, transcriptMessages, transcript),
    kind: input.kind,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    transcript,
    transcriptMessages,
    translation: input.translation.trim() || translationMessages.map((m) => m.text).join(' '),
    translationMessages,
    summary: input.summary.trim(),
  };
}

/** Convert a saved record back into live TranscriptMessage rows. */
export function sessionMessagesToLive(record: TranscriptSessionRecord): TranscriptMessage[] {
  return record.transcriptMessages.map((m) => ({
    id: m.id,
    text: m.text,
    timestamp: new Date(m.timestamp),
    ...(m.source ? { source: m.source } : {}),
    isStreaming: false,
  }));
}
