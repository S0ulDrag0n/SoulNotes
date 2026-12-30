// Chat across saved sessions: local keyword retrieval over IndexedDB session
// records feeds a numbered context block to the configured LLM.

import { useCallback, useState } from 'react';
import { getPlatform } from '@/lib/platform';
import { buildSessionChatContext, searchSessions } from '@/lib/session-search';
import { generateMessageId } from '@/utils/text';
import type { TranscriptSessionRecord } from '@/types/session';

export interface SessionChatSource {
  index: number;
  sessionId: string;
  title: string;
}

export interface SessionChatEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: SessionChatSource[];
}

function newEntryId(): string {
  return `chat-${generateMessageId()}`;
}

export function useSessionChat(sessions: TranscriptSessionRecord[]) {
  const [messages, setMessages] = useState<SessionChatEntry[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = useCallback(() => {
    setMessages([]);
    setError(null);
  }, []);

  const send = useCallback(
    async (rawQuestion: string) => {
      const question = rawQuestion.trim();
      if (!question || isSending) return;

      const history = messages
        .slice(-8)
        .filter((entry) => entry.content.trim())
        .map((entry) => ({ role: entry.role, content: entry.content }));

      setError(null);
      setMessages((prev) => [...prev, { id: newEntryId(), role: 'user', content: question }]);
      setIsSending(true);
      try {
        const hits = searchSessions(sessions, question, { limit: 5 });
        if (hits.length === 0) {
          const content =
            sessions.length === 0
              ? 'No saved sessions yet. Record or import a session first, then ask me about it.'
              : 'No saved sessions matched that question. Try a name, topic word, or phrase from a transcript.';
          setMessages((prev) => [
            ...prev,
            { id: newEntryId(), role: 'assistant', content, sources: [] },
          ]);
          return;
        }

        const answer = (
          await getPlatform().sessionChat.chat({
            question,
            context: buildSessionChatContext(hits),
            history,
          })
        ).trim();
        if (!answer) throw new Error('The model returned an empty answer.');
        setMessages((prev) => [
          ...prev,
          {
            id: newEntryId(),
            role: 'assistant',
            content: answer,
            sources: hits.map((hit, index) => ({
              index: index + 1,
              sessionId: hit.session.id,
              title: hit.session.title,
            })),
          },
        ]);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsSending(false);
      }
    },
    [isSending, messages, sessions],
  );

  return { messages, isSending, error, send, reset };
}
