// Transcript panel component showing live transcript with text selection support

import { useRef, useEffect, memo, useState } from 'react';
import type { TranscriptMessage } from '@/hooks/useRealtimeTranscription';
import { UI_SCROLL } from '@/lib/constants';
import {
  applySpeakerToMessages,
  collectSpeakerChoices,
  deleteMessage,
  mergeWithPrevious,
  updateMessageText,
  type SpeakerTarget,
} from '@/lib/transcript-edit';
import { SelectableText } from '@/components/SelectableText';
import { TranscriptCorrectionBar } from '@/components/TranscriptCorrectionBar';
import {
  CheckIcon,
  DownloadIcon,
  PencilIcon,
  TrashIcon,
} from '@/components/icons';
import { SourceBadge } from '@/components/SourceBadge';

interface TranscriptPanelProps {
  readonly transcriptMessages: TranscriptMessage[];
  readonly isTranscribing: boolean;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly onSave: () => void;
  readonly onClear: () => void;
  readonly onAddToFlashcards?: () => void;
  /** Resolves a speaker voiceprint id to its current name / "Speaker X". */
  readonly speakerLabel?: (id: string) => string | null;
  /** Replace the workspace transcript (text edits, speaker changes, merges, deletes). */
  readonly onMessagesChange?: (messages: TranscriptMessage[]) => void;
  /** Editing is unavailable while capture is recording. */
  readonly disableEditing?: boolean;
  /** "This is me": label shown for lines captured from the microphone. */
  readonly micLabel?: string | null;
}

function isNearBottom(element: HTMLElement, threshold = UI_SCROLL.autoScrollThreshold): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= threshold;
}

function scrollToBottom(element: HTMLElement): void {
  element.scrollTop = element.scrollHeight;
}

export const TranscriptPanel = memo(function TranscriptPanel({ 
  transcriptMessages, 
  isTranscribing, 
  sourceLanguage,
  targetLanguage,
  onSave, 
  onClear,
  onAddToFlashcards,
  speakerLabel,
  onMessagesChange,
  disableEditing = false,
  micLabel,
}: TranscriptPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const autoScrollRef = useRef(true);

  // Editing state (only when the page supplies onMessagesChange and we are idle).
  const [editMode, setEditMode] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [speakerPickerId, setSpeakerPickerId] = useState<string | null>(null);
  const [speakerChoiceKey, setSpeakerChoiceKey] = useState('');
  const [customSpeaker, setCustomSpeaker] = useState('');

  const hasFinals = transcriptMessages.some(
    (m) => !(m.isStreaming ?? m.id.startsWith('streaming-')),
  );
  const canEdit = Boolean(onMessagesChange) && !disableEditing && !isTranscribing && hasFinals;

  useEffect(() => {
    if (canEdit) return;
    setEditMode(false);
    setEditingId(null);
    setSpeakerPickerId(null);
  }, [canEdit]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (autoScrollRef.current) {
      scrollToBottom(element);
    }
  }, [transcriptMessages, isTranscribing]);

  const commit = (next: TranscriptMessage[]) => {
    onMessagesChange?.(next);
  };

  const closeEditors = () => {
    setEditingId(null);
    setEditText('');
    setSpeakerPickerId(null);
    setSpeakerChoiceKey('');
    setCustomSpeaker('');
  };

  const toggleEditMode = () => {
    closeEditors();
    setEditMode((prev) => !prev);
  };

  const startEditText = (msg: TranscriptMessage) => {
    setEditingId(msg.id);
    setEditText(msg.text);
    setSpeakerPickerId(null);
  };

  const saveEditText = (msg: TranscriptMessage) => {
    const next = updateMessageText(transcriptMessages, msg.id, editText);
    if (next !== transcriptMessages) commit(next);
    setEditingId(null);
    setEditText('');
  };

  const openSpeakerPicker = (msg: TranscriptMessage, choices: ReturnType<typeof collectSpeakerChoices>) => {
    const currentKey = msg.speakerId
      ? `voice:${msg.speakerId}`
      : msg.speakerName
        ? `name:${msg.speakerName.trim().toLowerCase()}`
        : '';
    setSpeakerPickerId(msg.id);
    setSpeakerChoiceKey(choices.some((choice) => choice.key === currentKey) ? currentKey : '');
    setCustomSpeaker('');
    setEditingId(null);
  };

  const resolveTarget = (choices: ReturnType<typeof collectSpeakerChoices>): SpeakerTarget | null => {
    const custom = customSpeaker.trim();
    if (custom) return { kind: 'name', name: custom };
    return choices.find((choice) => choice.key === speakerChoiceKey)?.target ?? null;
  };

  const applySpeaker = (messageId: string, choices: ReturnType<typeof collectSpeakerChoices>, all: boolean) => {
    const target = resolveTarget(choices);
    if (!target) return;
    commit(
      applySpeakerToMessages(transcriptMessages, messageId, target, {
        applyToAll: all,
        speakerLabel,
      }),
    );
    setSpeakerPickerId(null);
    setSpeakerChoiceKey('');
    setCustomSpeaker('');
  };

  const speakerChoices = editMode ? collectSpeakerChoices(transcriptMessages, speakerLabel) : [];

  return (
    <div className="sn-card flex h-full min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h2 className="sn-h2">Transcript</h2>
          <span className="sn-chip sn-chip-accent">
            {isTranscribing && <span className="sn-live-dot" aria-hidden="true" />}
            Live
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {canEdit && (
            <button
              type="button"
              onClick={toggleEditMode}
              aria-pressed={editMode}
              className={`sn-btn sn-btn-sm ${editMode ? 'sn-btn-primary' : 'sn-btn-ghost'}`}
              title={editMode ? 'Finish editing the transcript' : 'Edit lines, reassign speakers, merge or delete'}
            >
              {editMode ? <CheckIcon size={14} /> : <PencilIcon size={14} />}
              {editMode ? 'Done' : 'Edit'}
            </button>
          )}
          <button
            type="button"
            onClick={onClear}
            disabled={transcriptMessages.length === 0}
            className="sn-btn sn-btn-ghost sn-btn-sm"
            title="Clear transcript"
          >
            <TrashIcon size={14} />
            Clear
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={transcriptMessages.length === 0}
            className="sn-btn sn-btn-ghost sn-btn-sm"
            title="Save transcript to file"
          >
            <DownloadIcon size={14} />
            Save
          </button>
        </div>
      </div>
      {onMessagesChange && (
        <TranscriptCorrectionBar
          messages={transcriptMessages}
          language={sourceLanguage}
          disabled={disableEditing || isTranscribing}
          onApply={onMessagesChange}
        />
      )}
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          autoScrollRef.current = isNearBottom(element);
        }}
        className="sn-scroll mt-4 min-h-[180px] max-h-[min(45vh,360px)] overflow-auto pr-1"
      >
        {transcriptMessages.length > 0 ? (
          <SelectableText
            sourceLanguage={sourceLanguage}
            targetLanguage={targetLanguage}
            source="transcript"
            onAddToFlashcards={onAddToFlashcards}
          >
            <div className="flex flex-col gap-3">
              {transcriptMessages.map((msg, index) => {
                const isStreaming = msg.isStreaming ?? msg.id.startsWith('streaming-');
                const timeStr = msg.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                const micName = msg.source === 'mic' ? micLabel?.trim() : '';
                const speaker = micName || (
                  msg.speakerId
                    ? speakerLabel?.(msg.speakerId) ?? msg.speakerName ?? null
                    : msg.speakerName ?? null
                );
                const sourceClass =
                  msg.source === 'mic'
                    ? 'sn-msg-mic'
                    : msg.source === 'system'
                      ? 'sn-msg-system'
                      : msg.source === 'file'
                        ? 'sn-msg-file'
                        : 'border-[var(--sn-border)] bg-[var(--sn-surface-2)]';
                const isEditing = editingId === msg.id;
                const pickerOpen = speakerPickerId === msg.id;
                return (
                  <div 
                    key={msg.id} 
                    data-streaming={isStreaming ? 'true' : undefined}
                    data-source={msg.source}
                    className={`flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm transition-colors ${
                      isStreaming ? 'sn-streaming' : sourceClass
                    }`}
                  >
                    <div className="flex shrink-0 flex-col items-start gap-1 pt-0.5">
                      <span className="font-mono text-[11px] text-[var(--sn-faint)]">
                        {timeStr}
                      </span>
                      {speaker && (
                        <span
                          className="sn-speaker-chip"
                          title={
                            msg.speakerUncertain
                              ? `${speaker} (another voice sounds similar, so this could be either)`
                              : `Voice: ${speaker}`
                          }
                        >
                          {speaker}
                          {msg.speakerUncertain ? '?' : ''}
                        </span>
                      )}
                      {msg.source && <SourceBadge source={msg.source} />}
                    </div>
                    {!editMode && !isEditing && !pickerOpen ? (
                      <p className="min-w-0 flex-1 whitespace-pre-wrap text-[var(--sn-ink)]">
                        {msg.text}
                      </p>
                    ) : (
                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        <form
                          className="flex flex-col gap-2"
                          onSubmit={(event) => {
                            event.preventDefault();
                            saveEditText(msg);
                          }}
                        >
                          <textarea
                            value={editText}
                            onChange={(event) => setEditText(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Escape') {
                                event.stopPropagation();
                                setEditingId(null);
                                setEditText('');
                              } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                                event.preventDefault();
                                saveEditText(msg);
                              }
                            }}
                            aria-label={`Text for line ${index + 1}`}
                            rows={Math.min(6, Math.max(2, Math.ceil(msg.text.length / 60)))}
                            autoFocus
                            className="sn-input w-full"
                          />
                          <div className="flex flex-wrap gap-2">
                            <button type="submit" className="sn-btn sn-btn-primary sn-btn-sm">
                              Save text
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(null);
                                setEditText('');
                              }}
                              className="sn-btn sn-btn-ghost sn-btn-sm"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : (
                        <p className="min-w-0 flex-1 whitespace-pre-wrap text-[var(--sn-ink)]">
                          {msg.text}
                        </p>
                      )}

                      {editMode && !isStreaming && !isEditing && !pickerOpen && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => startEditText(msg)}
                            aria-label={`Edit line ${index + 1}`}
                            className="sn-btn sn-btn-ghost sn-btn-sm !px-2 !py-1 !text-xs"
                            title="Edit text"
                          >
                            <PencilIcon size={12} />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => openSpeakerPicker(msg, speakerChoices)}
                            aria-label={`Change speaker for line ${index + 1}`}
                            className="sn-btn sn-btn-ghost sn-btn-sm !px-2 !py-1 !text-xs"
                            title="Assign this line to a speaker"
                          >
                            Speaker
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const next = mergeWithPrevious(transcriptMessages, msg.id);
                              if (next !== transcriptMessages) commit(next);
                              closeEditors();
                            }}
                            disabled={index === 0}
                            aria-label={`Merge line ${index + 1} into previous`}
                            className="sn-btn sn-btn-ghost sn-btn-sm !px-2 !py-1 !text-xs"
                            title="Merge this line into the one above"
                          >
                            Merge ↑
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              commit(deleteMessage(transcriptMessages, msg.id));
                              closeEditors();
                            }}
                            aria-label={`Delete line ${index + 1}`}
                            className="sn-btn sn-btn-danger sn-btn-sm !px-2 !py-1 !text-xs"
                            title="Delete line"
                          >
                            <TrashIcon size={12} />
                            Delete
                          </button>
                        </div>
                      )}

                      {pickerOpen && (
                        <div
                          className="mt-2 flex flex-col gap-2 rounded-xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3"
                          data-testid={`speaker-picker-${msg.id}`}
                        >
                          <label className="sn-field text-xs">
                            Speaker
                            <select
                              value={speakerChoiceKey}
                              disabled={Boolean(customSpeaker.trim())}
                              onChange={(event) => setSpeakerChoiceKey(event.target.value)}
                              aria-label="Speaker for this line"
                              className="sn-input mt-1"
                            >
                              <option value="">Choose a speaker…</option>
                              {speakerChoices.map((choice) => (
                                <option key={choice.key} value={choice.key}>
                                  {choice.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="sn-field text-xs">
                            Or a new name
                            <input
                              type="text"
                              value={customSpeaker}
                              onChange={(event) => setCustomSpeaker(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === 'Escape') {
                                  event.stopPropagation();
                                  closeEditors();
                                }
                              }}
                              aria-label="New speaker name"
                              placeholder="e.g. Maria"
                              maxLength={60}
                              className="sn-input mt-1"
                            />
                          </label>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => applySpeaker(msg.id, speakerChoices, false)}
                              disabled={!resolveTarget(speakerChoices)}
                              className="sn-btn sn-btn-primary sn-btn-sm"
                            >
                              Apply
                            </button>
                            <button
                              type="button"
                              onClick={() => applySpeaker(msg.id, speakerChoices, true)}
                              disabled={!resolveTarget(speakerChoices)}
                              className="sn-btn sn-btn-ghost sn-btn-sm"
                              title="Apply to every line from the same speaker"
                            >
                              Apply to all
                            </button>
                            <button
                              type="button"
                              onClick={closeEditors}
                              className="sn-btn sn-btn-ghost sn-btn-sm"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                    )}
                    {isStreaming && (
                      <span className="animate-pulse text-xs text-[var(--sn-warn)]">
                        …
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </SelectableText>
        ) : (
          <p className="whitespace-pre-wrap text-sm sn-muted">
            {isTranscribing ? 'Transcribing…' : 'No transcript yet.'}
          </p>
        )}
      </div>
    </div>
  );
});
