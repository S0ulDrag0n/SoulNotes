// Collapsible history of ended AI Conversation Partner sessions.

import { useState } from 'react';
import {
  ChevronDownIcon,
  ClockIcon,
  MessageIcon,
  TrashIcon,
} from '@/components/icons';
import type { SavedConversationSessionRecord } from '@/types/session';

export interface ConversationHistoryPanelProps {
  sessions: SavedConversationSessionRecord[];
  isLoading?: boolean;
  isDisabled?: boolean;
  onDelete?: (id: string) => void;
  onClearAll?: () => void;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function ConversationHistoryPanel({
  sessions,
  isLoading = false,
  isDisabled = false,
  onDelete,
  onClearAll,
}: ConversationHistoryPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const normalizedQuery = query.trim().toLowerCase();
  const filtered = normalizedQuery
    ? sessions.filter((session) => {
        const haystack = [
          session.title,
          session.scenario,
          session.language,
          ...session.messages.map((m) => m.content),
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(normalizedQuery);
      })
    : sessions;

  return (
    <div className="sn-card sn-card-pad" data-testid="conversation-history-panel">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <span className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--sn-accent-bg)] text-[var(--sn-accent)]"
          >
            <MessageIcon size={16} />
          </span>
          <span className="min-w-0">
            <span className="sn-h2 block">Conversation History</span>
            <span className="sn-muted block text-xs">
              Past AI conversation practice sessions
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="sn-chip">{sessions.length}</span>
          <ChevronDownIcon
            size={18}
            className={`text-[var(--sn-muted)] transition-transform ${isOpen ? 'rotate-180' : ''}`}
          />
        </span>
      </button>

      {isOpen && (
        <div className="mt-4 flex flex-col gap-3">
          {isLoading ? (
            <p className="sn-muted text-sm">Loading history…</p>
          ) : sessions.length === 0 ? (
            <p className="sn-muted text-sm">
              No conversation sessions yet. Finish a conversation and it will appear here.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label="Search conversation history"
                  placeholder="Search past conversations…"
                  className="sn-input w-full sm:max-w-xs"
                />
                {onClearAll && (
                  <button
                    type="button"
                    onClick={() => {
                      if (confirmClearAll) {
                        onClearAll();
                        setConfirmClearAll(false);
                        setExpandedId(null);
                      } else {
                        setConfirmClearAll(true);
                      }
                    }}
                    disabled={isDisabled}
                    className="sn-btn sn-btn-danger sn-btn-sm"
                    title={isDisabled ? 'Finish the active session first' : 'Delete all conversation history'}
                  >
                    <TrashIcon size={14} />
                    {confirmClearAll ? 'Confirm clear all' : 'Clear all'}
                  </button>
                )}
                {confirmClearAll && (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="sn-btn sn-btn-ghost sn-btn-sm"
                  >
                    Cancel
                  </button>
                )}
              </div>

              {filtered.length === 0 ? (
                <p className="sn-muted text-sm">No matching conversations.</p>
              ) : (
                filtered.map((session) => {
                  const isExpanded = expandedId === session.id;
                  const isConfirming = confirmId === session.id;
                  return (
                    <div
                      key={session.id}
                      className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)]"
                      data-testid={`conversation-history-${session.id}`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setExpandedId((prev) => (prev === session.id ? null : session.id));
                          setConfirmId(null);
                        }}
                        aria-expanded={isExpanded}
                        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-[var(--sn-ink)]">
                            {session.title}
                          </span>
                          <span className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--sn-faint)]">
                            <span className="font-mono">{formatDate(session.startedAt)}</span>
                            <span className="sn-chip !px-2 !py-0 text-[10px]">
                              <ClockIcon size={10} />
                              {session.language.toUpperCase()} · {session.scenario.replace(/_/g, ' ')}
                            </span>
                            <span>{session.messages.length} messages</span>
                          </span>
                        </span>
                        <ChevronDownIcon
                          size={16}
                          className={`shrink-0 text-[var(--sn-muted)] transition-transform ${
                            isExpanded ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      {isExpanded && (
                        <div className="flex flex-col gap-3 border-t border-[var(--sn-border)] px-4 py-4">
                          <div className="flex flex-wrap gap-2 text-xs">
                            <span className="sn-chip">Fluency {session.analytics.fluencyScore}%</span>
                            <span className="sn-chip">Grammar {session.analytics.grammarAccuracy}%</span>
                            <span className="sn-chip">Vocabulary {session.analytics.vocabularyDiversity}%</span>
                            <span className="sn-chip">Corrections {session.analytics.correctionsCount}</span>
                          </div>
                          <div className="flex flex-col gap-2">
                            {session.messages.map((msg) => (
                              <div
                                key={msg.id}
                                className={`rounded-xl border px-3 py-2 text-sm ${
                                  msg.role === 'user'
                                    ? 'border-[color-mix(in_srgb,var(--sn-accent)_32%,var(--sn-border))] bg-[var(--sn-accent-bg)]'
                                    : 'border-[var(--sn-border)] bg-[var(--sn-surface)]'
                                }`}
                              >
                                <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--sn-faint)]">
                                  <span>{msg.role === 'user' ? 'You' : msg.role === 'assistant' ? 'Partner' : 'System'}</span>
                                  <span className="font-mono normal-case">{formatTime(msg.timestamp)}</span>
                                </div>
                                <p className="whitespace-pre-wrap text-[var(--sn-ink)]">{msg.content}</p>
                                {msg.corrections && msg.corrections.length > 0 && (
                                  <ul className="mt-1.5 space-y-0.5 text-xs sn-muted">
                                    {msg.corrections.map((c, idx) => (
                                      <li key={idx}>
                                        Correction: {c.original} → {c.corrected} ({c.explanation})
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            ))}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                if (isConfirming) {
                                  onDelete?.(session.id);
                                  setConfirmId(null);
                                  setExpandedId(null);
                                } else {
                                  setConfirmId(session.id);
                                }
                              }}
                              disabled={isDisabled || !onDelete}
                              className="sn-btn sn-btn-danger sn-btn-sm"
                              title={isDisabled ? 'Finish the active session first' : 'Delete this conversation'}
                            >
                              <TrashIcon size={14} />
                              {isConfirming ? 'Confirm delete' : 'Delete'}
                            </button>
                            {isConfirming && (
                              <button
                                type="button"
                                onClick={() => setConfirmId(null)}
                                className="sn-btn sn-btn-ghost sn-btn-sm"
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
