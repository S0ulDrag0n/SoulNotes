// React state wrapper around IndexedDB session history.

import { useCallback, useEffect, useState } from 'react';
import {
  buildSessionRecord,
  getSessionDB,
  newSessionId,
  type SessionSnapshotInput,
} from '@/lib/session-db';
import { speakerLabelOf } from '@/lib/speaker/identity-service';
import type { TranscriptSessionRecord } from '@/types/session';

export interface PersistSessionInput extends Omit<SessionSnapshotInput, 'id'> {
  id?: string | null;
}

export function useSessionHistory() {
  const [sessions, setSessions] = useState<TranscriptSessionRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (typeof indexedDB === 'undefined') {
      setSessions([]);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const db = await getSessionDB();
      setSessions(await db.getAll());
    } catch (err) {
      console.warn('[session-history] Failed to load sessions:', err);
      setError('Could not load session history.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const persist = useCallback(async (input: PersistSessionInput): Promise<TranscriptSessionRecord> => {
    const db = await getSessionDB();
    const id = input.id ?? newSessionId();
    const existing = input.id ? await db.get(id) : null;
    const record = buildSessionRecord({ ...input, id }, existing, speakerLabelOf);
    await db.put(record);
    setSessions((prev) => {
      const next = [record, ...prev.filter((s) => s.id !== id)];
      next.sort((a, b) => {
        const created = b.createdAt.localeCompare(a.createdAt);
        return created !== 0 ? created : b.updatedAt.localeCompare(a.updatedAt);
      });
      return next;
    });
    return record;
  }, []);

  const rename = useCallback(async (id: string, title: string): Promise<void> => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const db = await getSessionDB();
    const existing = await db.get(id);
    if (!existing) return;
    const updated: TranscriptSessionRecord = {
      ...existing,
      title: trimmed,
      updatedAt: new Date().toISOString(),
    };
    await db.put(updated);
    setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
  }, []);

  const remove = useCallback(async (id: string): Promise<void> => {
    const db = await getSessionDB();
    await db.delete(id);
    setSessions((prev) => prev.filter((s) => s.id !== id));
  }, []);

  const clear = useCallback(async (): Promise<void> => {
    const db = await getSessionDB();
    await db.clear();
    setSessions([]);
  }, []);

  return { sessions, isLoading, error, refresh, persist, rename, remove, clear };
}
