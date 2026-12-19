// React state wrapper around persisted AI Conversation Partner sessions.

import { useCallback, useEffect, useState } from 'react';
import { getSessionDB } from '@/lib/session-db';
import type { SavedConversationSessionRecord } from '@/types/session';

export function useConversationHistory() {
  const [sessions, setSessions] = useState<SavedConversationSessionRecord[]>([]);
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
      setSessions(await db.getAllConversations());
    } catch (err) {
      console.warn('[conversation-history] Failed to load sessions:', err);
      setError('Could not load conversation history.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const remove = useCallback(async (id: string): Promise<void> => {
    const db = await getSessionDB();
    await db.deleteConversation(id);
    setSessions((prev) => prev.filter((s) => s.id !== id));
  }, []);

  const clear = useCallback(async (): Promise<void> => {
    const db = await getSessionDB();
    await db.clearConversations();
    setSessions([]);
  }, []);

  return { sessions, isLoading, error, refresh, remove, clear };
}
