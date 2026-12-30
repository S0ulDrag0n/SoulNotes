// "Ask Sessions" drawer panel: chat across saved transcription sessions with
// citations back to the sessions local search selected.

import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { markdownComponents } from '@/lib/markdown-components';
import { MessageIcon, SparklesIcon } from '@/components/icons';
import type { SessionChatEntry } from '@/hooks/useSessionChat';

export interface SessionChatPanelProps {
  readonly messages: SessionChatEntry[];
  readonly isSending: boolean;
  readonly error: string | null;
  readonly onSend: (question: string) => void;
  readonly onReset: () => void;
  /** Load a cited session into the workspace. */
  readonly onOpenSession?: (sessionId: string) => void;
}

export function SessionChatPanel({
  messages,
  isSending,
  error,
  onSend,
  onReset,
  onOpenSession,
}: SessionChatPanelProps) {
  const [question, setQuestion] = useState('');

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || isSending) return;
    setQuestion('');
    onSend(trimmed);
  };

  return (
    <div className="flex flex-col gap-3" data-testid="session-chat-panel">
      <div className="flex items-start justify-between gap-2">
        <p className="sn-muted text-xs">
          Ask across your saved sessions. Local search picks the most relevant sessions, then
          your configured model answers with citations.
        </p>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={onReset}
            className="sn-btn sn-btn-ghost sn-btn-sm shrink-0"
            title="Start a new conversation"
          >
            New chat
          </button>
        )}
      </div>

      {messages.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--sn-border)] px-4 py-6 text-center">
          <MessageIcon size={20} className="mx-auto text-[var(--sn-muted)]" />
          <p className="mt-2 text-sm text-[var(--sn-ink)]">Ask a question about your history</p>
          <p className="sn-muted mt-1 text-xs">
            For example: “Where did we discuss the launch date?” or “What did we decide about
            the budget?”
          </p>
        </div>
      ) : (
        <ol className="flex flex-col gap-3">
          {messages.map((entry) => (
            <li
              key={entry.id}
              className={`rounded-2xl border px-4 py-3 text-sm ${
                entry.role === 'user'
                  ? 'border-[var(--sn-border)] bg-[var(--sn-surface-2)]'
                  : 'border-[var(--sn-border)] bg-[var(--sn-surface)]'
              }`}
              data-testid={`chat-message-${entry.role}`}
            >
              <span className="sn-label flex items-center gap-1.5">
                {entry.role === 'user' ? 'You' : <><SparklesIcon size={12} /> Assistant</>}
              </span>
              {entry.role === 'assistant' ? (
                <div className="mt-1 text-[var(--sn-ink)]">
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                    {entry.content}
                  </ReactMarkdown>
                </div>
              ) : (
                <p className="mt-1 whitespace-pre-wrap text-[var(--sn-ink)]">{entry.content}</p>
              )}
              {entry.sources && entry.sources.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="sn-muted text-[11px]">Sources:</span>
                  {entry.sources.map((source) => (
                    <button
                      key={`${entry.id}-${source.sessionId}`}
                      type="button"
                      onClick={() => onOpenSession?.(source.sessionId)}
                      disabled={!onOpenSession}
                      className="sn-chip !px-2 !py-0 text-[10px] disabled:opacity-60"
                      title={`Open session: ${source.title}`}
                    >
                      [{source.index}] {source.title}
                    </button>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}

      {isSending && (
        <p role="status" className="sn-muted flex items-center gap-2 text-xs">
          <span className="sn-spinner sn-spinner-sm" aria-hidden="true" />
          Searching sessions and thinking…
        </p>
      )}
      {error && (
        <div role="alert" className="sn-alert sn-alert-error text-xs">
          {error}
        </div>
      )}

      <form onSubmit={submit} className="flex items-center gap-2">
        <input
          type="text"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          aria-label="Ask about saved sessions"
          placeholder="Ask about your saved sessions…"
          className="sn-input min-w-0 flex-1"
          disabled={isSending}
        />
        <button
          type="submit"
          disabled={!question.trim() || isSending}
          className="sn-btn sn-btn-primary sn-btn-sm shrink-0"
        >
          Send
        </button>
      </form>
    </div>
  );
}
