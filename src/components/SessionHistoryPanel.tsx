// Collapsible session history panel: old transcription sessions persisted in
// IndexedDB, expandable to show transcript / translation / summary.

import { useState } from 'react';
import {
  AudioLinesIcon,
  ChevronDownIcon,
  ClockIcon,
  PencilIcon,
  TrashIcon,
} from '@/components/icons';
import { SourceBadge } from '@/components/SourceBadge';
import type { TranscriptSessionRecord } from '@/types/session';

export interface SessionHistoryPanelProps {
  sessions: TranscriptSessionRecord[];
  isLoading?: boolean;
  /** Loading/deleting is disabled while a recording is in progress. */
  isRecording?: boolean;
  onLoad?: (session: TranscriptSessionRecord) => void;
  onDelete?: (id: string) => void;
  onRename?: (id: string, title: string) => void;
  onClearAll?: () => void;
  /** Resolves a speaker voiceprint id to its current name (falls back to the saved snapshot). */
  speakerLabel?: (id: string) => string | null;
}

function formatSessionDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function SessionHistoryPanel({
  sessions,
  isLoading = false,
  isRecording = false,
  onLoad,
  onDelete,
  onRename,
  onClearAll,
  speakerLabel,
}: SessionHistoryPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');

  const normalizedQuery = query.trim().toLowerCase();
  const filteredSessions = normalizedQuery
    ? sessions.filter((session) =>
        [
          session.title,
          session.kind,
          session.transcript,
          session.translation,
          session.summary,
          ...session.transcriptMessages.map((m) => m.text),
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery),
      )
    : sessions;

  const submitRename = (id: string) => {
    const trimmed = editTitle.trim();
    if (trimmed) onRename?.(id, trimmed);
    setEditingId(null);
    setEditTitle('');
  };

  return (
    <div className="sn-card sn-card-pad" data-testid="session-history-panel">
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
            <ClockIcon size={16} />
          </span>
          <span className="min-w-0">
            <span className="sn-h2 block">Session History</span>
            <span className="sn-muted block text-xs">
              Past transcripts, translations, and summaries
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
              No saved sessions yet. Start a recording or upload an audio file, and it will
              appear here automatically.
            </p>
          ) : (
            <>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Search sessions"
                placeholder="Search old conversations…"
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
                      setEditingId(null);
                    } else {
                      setConfirmClearAll(true);
                    }
                  }}
                  disabled={isRecording}
                  className="sn-btn sn-btn-danger sn-btn-sm"
                  title={isRecording ? 'Stop recording to clear history' : 'Delete all saved sessions'}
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

            {filteredSessions.length === 0 ? (
              <p className="sn-muted text-sm">No matching sessions.</p>
            ) : (
            filteredSessions.map((session) => {
              const isExpanded = expandedId === session.id;
              const isConfirming = confirmDeleteId === session.id;
              const isEditing = editingId === session.id;
              return (
                <div
                  key={session.id}
                  className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)]"
                  data-testid={`history-session-${session.id}`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setExpandedId((prev) => (prev === session.id ? null : session.id));
                      setConfirmDeleteId(null);
                      if (editingId === session.id) {
                        setEditingId(null);
                        setEditTitle('');
                      }
                    }}
                    aria-expanded={isExpanded}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold text-[var(--sn-ink)]">
                        {session.title}
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--sn-faint)]">
                        <span className="font-mono">{formatSessionDate(session.createdAt)}</span>
                        <span className="sn-chip !px-2 !py-0 text-[10px]">
                          {session.kind === 'file' ? (
                            <><AudioLinesIcon size={10} /> File</>
                          ) : (
                            <><ClockIcon size={10} /> Live</>
                          )}
                        </span>
                        <span>
                          {session.transcriptMessages.length}{' '}
                          {session.transcriptMessages.length === 1 ? 'line' : 'lines'}
                        </span>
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
                    <div className="flex flex-col gap-4 border-t border-[var(--sn-border)] px-4 py-4">
                      {isEditing && (
                        <form
                          className="flex flex-wrap items-center gap-2"
                          onSubmit={(event) => {
                            event.preventDefault();
                            submitRename(session.id);
                          }}
                        >
                          <input
                            type="text"
                            value={editTitle}
                            onChange={(event) => setEditTitle(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Escape') {
                                setEditingId(null);
                                setEditTitle('');
                              }
                            }}
                            aria-label="Session title"
                            autoFocus
                            maxLength={120}
                            className="sn-input min-w-0 flex-1 sm:max-w-xs"
                          />
                          <button type="submit" className="sn-btn sn-btn-primary sn-btn-sm">
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(null);
                              setEditTitle('');
                            }}
                            className="sn-btn sn-btn-ghost sn-btn-sm"
                          >
                            Cancel
                          </button>
                        </form>
                      )}
                      <section>
                        <h3 className="sn-label">Transcript</h3>
                        <div className="mt-2 flex flex-col gap-2">
                          {session.transcriptMessages.length > 0 ? (
                            session.transcriptMessages.map((msg) => {
                              const speaker = msg.speakerId
                                ? speakerLabel?.(msg.speakerId) ?? msg.speakerName
                                : msg.speakerName;
                              return (
                              <div
                                key={msg.id}
                                className="flex items-start gap-2.5 text-sm"
                                data-source={msg.source}
                              >
                                <span className="w-[4.6rem] shrink-0 font-mono text-[11px] leading-5 text-[var(--sn-faint)]">
                                  {formatMessageTime(msg.timestamp)}
                                </span>
                                {speaker && (
                                  <span className="sn-speaker-chip" title={`Voice: ${speaker}`}>
                                    {speaker}
                                    {msg.speakerUncertain ? '?' : ''}
                                  </span>
                                )}
                                {msg.source && <SourceBadge source={msg.source} />}
                                <p className="min-w-0 flex-1 whitespace-pre-wrap text-[var(--sn-ink)]">
                                  {msg.text}
                                </p>
                              </div>
                              );
                            })
                          ) : (
                            <p className="whitespace-pre-wrap text-sm text-[var(--sn-ink)]">
                              {session.transcript || 'No transcript.'}
                            </p>
                          )}
                        </div>
                      </section>

                      {session.translation && (
                        <section>
                          <h3 className="sn-label">Translation</h3>
                          <p className="mt-2 whitespace-pre-wrap text-sm text-[var(--sn-ink)]">
                            {session.translation}
                          </p>
                        </section>
                      )}

                      {session.summary && (
                        <section>
                          <h3 className="sn-label">Summary</h3>
                          <p className="mt-2 whitespace-pre-wrap text-sm text-[var(--sn-ink)]">
                            {session.summary}
                          </p>
                        </section>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onLoad?.(session)}
                          disabled={isRecording || !onLoad}
                          className="sn-btn sn-btn-primary sn-btn-sm"
                          title={isRecording ? 'Stop recording to load a session' : 'Open this session in the workspace'}
                        >
                          Load
                        </button>
                        {onRename && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(session.id);
                              setEditTitle(session.title);
                            }}
                            disabled={isRecording}
                            className="sn-btn sn-btn-ghost sn-btn-sm"
                            title={isRecording ? 'Stop recording to rename a session' : 'Rename this session'}
                          >
                            <PencilIcon size={14} />
                            Rename
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (isConfirming) {
                              onDelete?.(session.id);
                              setConfirmDeleteId(null);
                              setExpandedId(null);
                            } else {
                              setConfirmDeleteId(session.id);
                            }
                          }}
                          disabled={isRecording || !onDelete}
                          className="sn-btn sn-btn-danger sn-btn-sm"
                          title={isRecording ? 'Stop recording to delete a session' : 'Delete this session'}
                        >
                          <TrashIcon size={14} />
                          {isConfirming ? 'Confirm delete' : 'Delete'}
                        </button>
                        {isConfirming && (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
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
