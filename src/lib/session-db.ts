// IndexedDB storage for conversation/transcription history + the pure helpers
// that turn the live workspace snapshot into a persistable record.

import { openDatabase } from './idb';
import type { TranscriptMessage } from '@/hooks/useRealtimeTranscription';
import type { ConversationSession } from '@/types/conversation';
import type {
  SavedConversationSessionRecord,
  SavedTranslationMessage,
  SavedTranscriptMessage,
  SessionKind,
  TranscriptSessionRecord,
  TranscriptSource,
} from '@/types/session';

const DB_NAME = 'soulnotes-sessions';
const DB_VERSION = 2;
const STORE_NAME = 'sessions';
const CONVERSATION_STORE = 'conversationSessions';

export class SessionDatabase {
  private db: IDBDatabase | null = null;

  async init(): Promise<void> {
    this.db = await openDatabase(DB_NAME, DB_VERSION, (db) => {
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(CONVERSATION_STORE)) {
        const store = db.createObjectStore(CONVERSATION_STORE, { keyPath: 'id' });
        store.createIndex('startedAt', 'startedAt', { unique: false });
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

  // --- AI Conversation Partner sessions ------------------------------------

  async getAllConversations(): Promise<SavedConversationSessionRecord[]> {
    const db = this.ensureDb();
    return new Promise((resolve, reject) => {
      const request = db
        .transaction(CONVERSATION_STORE, 'readonly')
        .objectStore(CONVERSATION_STORE)
        .getAll();
      request.onsuccess = () => {
        const rows = (request.result as SavedConversationSessionRecord[]).slice();
        rows.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
        resolve(rows);
      };
      request.onerror = () => reject(request.error);
    });
  }

  async putConversation(record: SavedConversationSessionRecord): Promise<void> {
    const db = this.ensureDb();
    return new Promise((resolve, reject) => {
      const request = db
        .transaction(CONVERSATION_STORE, 'readwrite')
        .objectStore(CONVERSATION_STORE)
        .put(record);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  async deleteConversation(id: string): Promise<void> {
    const db = this.ensureDb();
    return new Promise((resolve, reject) => {
      const request = db
        .transaction(CONVERSATION_STORE, 'readwrite')
        .objectStore(CONVERSATION_STORE)
        .delete(id);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  async clearConversations(): Promise<void> {
    const db = this.ensureDb();
    return new Promise((resolve, reject) => {
      const request = db
        .transaction(CONVERSATION_STORE, 'readwrite')
        .objectStore(CONVERSATION_STORE)
        .clear();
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
  if (!firstText) {
    return kind === 'file'
      ? 'Uploaded audio'
      : kind === 'transcript'
        ? 'Imported transcript'
        : 'New recording';
  }
  const singleLine = firstText.replace(/\s+/g, ' ').trim();
  return singleLine.length > 64 ? `${singleLine.slice(0, 61).trimEnd()}…` : singleLine;
}

export function buildSessionRecord(
  input: SessionSnapshotInput,
  existing?: TranscriptSessionRecord | null,
  speakerLabel?: (id: string) => string | null,
): TranscriptSessionRecord {
  const now = new Date().toISOString();
  const transcriptMessages: SavedTranscriptMessage[] = input.transcriptMessages
    .filter((m) => m.text.trim() && !isStreamingMessage(m.id, m.isStreaming))
    .map((m) => {
      const snapshotName = m.speakerName?.trim() || null;
      const label = m.speakerId ? speakerLabel?.(m.speakerId) ?? snapshotName : null;
      return {
        id: m.id,
        text: m.text.trim(),
        timestamp: toIso(m.timestamp),
        ...(m.source ? { source: m.source as TranscriptSource } : {}),
        ...(m.speakerId
          ? {
              speakerId: m.speakerId,
              ...(label ? { speakerName: label } : {}),
              ...(typeof m.speakerScore === 'number' ? { speakerScore: m.speakerScore } : {}),
              ...(m.speakerUncertain ? { speakerUncertain: true } : {}),
            }
          : snapshotName
            ? { speakerName: snapshotName }
            : {}),
      };
    });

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
  if (record.transcriptMessages.length === 0 && record.transcript.trim()) {
    // Older/partial records may only have the joined transcript text; show it
    // instead of loading an empty transcript panel.
    return [
      {
        id: `loaded-${record.id}`,
        text: record.transcript.trim(),
        timestamp: new Date(record.createdAt),
        ...(record.kind === 'live' ? {} : { source: 'file' as const }),
        isStreaming: false,
      },
    ];
  }
  return record.transcriptMessages.map((m) => {
    const live: TranscriptMessage = {
      id: m.id,
      text: m.text,
      timestamp: new Date(m.timestamp),
      ...(m.source ? { source: m.source } : {}),
      isStreaming: false,
    };
    if (m.speakerId) {
      live.speakerId = m.speakerId;
      live.speakerName = m.speakerName ?? null;
      if (typeof m.speakerScore === 'number') live.speakerScore = m.speakerScore;
      if (m.speakerUncertain) live.speakerUncertain = true;
    } else if (m.speakerName) {
      live.speakerName = m.speakerName;
    }
    return live;
  });
}

export function buildConversationSessionRecord(
  session: ConversationSession,
): SavedConversationSessionRecord {
  const messages = session.messages.map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    ...(m.translation ? { translation: m.translation } : {}),
    timestamp: toIso(m.timestamp),
    ...(m.corrections?.length ? { corrections: m.corrections } : {}),
    ...(m.vocabulary?.length ? { vocabulary: m.vocabulary } : {}),
  }));
  const firstUser = messages.find((m) => m.role === 'user' && m.content.trim())?.content?.trim();
  const titleSource = firstUser || session.scenario.replace(/_/g, ' ');
  const singleLine = titleSource.replace(/\s+/g, ' ').trim();
  const title = singleLine.length > 64 ? `${singleLine.slice(0, 61).trimEnd()}…` : singleLine;
  return {
    id: session.id,
    title,
    language: session.language,
    scenario: session.scenario,
    difficulty: session.difficulty,
    startedAt: toIso(session.startedAt),
    endedAt: session.endedAt ? toIso(session.endedAt) : null,
    messages,
    analytics: { ...session.analytics },
  };
}

/** Persist one ended conversation session (idempotent by id). */
export async function saveConversationSession(session: ConversationSession): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await getSessionDB();
  await db.putConversation(buildConversationSessionRecord(session));
}
