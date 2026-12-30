// IndexedDB storage for enrolled / clustered speaker voiceprints.

import { openDatabase } from '../idb';

const DB_NAME = 'soulnotes-speakers';
const DB_VERSION = 1;
const STORE_NAME = 'voiceprints';

/**
 * One voice. `name` is null until the user names it (then it is shown as the
 * speaker); `embedding` is a unit-length centroid of everything heard so far.
 */
export interface StoredVoiceprint {
  id: string;
  name: string | null;
  embedding: number[];
  /** Utterances folded into the centroid. */
  samples: number;
  createdAt: string;
  updatedAt: string;
}

export type StoredVoiceRecord = StoredVoiceprint;

export class VoiceprintDatabase {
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
    if (!this.db) throw new Error('Voiceprint database not initialized.');
    return this.db;
  }

  async getAll(): Promise<StoredVoiceprint[]> {
    const db = this.ensureDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll();
      request.onsuccess = () => {
        const rows = (request.result as StoredVoiceRecord[]).slice();
        resolve(rows);
      };
      request.onerror = () => reject(request.error);
    });
  }

  async put(voiceprint: StoredVoiceprint): Promise<void> {
    const db = this.ensureDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put(voiceprint);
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
}

let voiceprintDbPromise: Promise<VoiceprintDatabase> | null = null;

export function getVoiceprintDB(): Promise<VoiceprintDatabase> {
  if (!voiceprintDbPromise) {
    voiceprintDbPromise = (async () => {
      const db = new VoiceprintDatabase();
      await db.init();
      return db;
    })().catch((error) => {
      voiceprintDbPromise = null;
      throw error;
    });
  }
  return voiceprintDbPromise;
}

/** Test hook: drop the cached connection (fresh fake IDB per test). */
export function __resetVoiceprintDBForTests(): void {
  voiceprintDbPromise = null;
}
