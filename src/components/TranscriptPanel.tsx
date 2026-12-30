// Transcript panel component showing live transcript with text selection support

import { useRef, useEffect, memo } from 'react';
import type { TranscriptMessage } from '@/hooks/useRealtimeTranscription';
import { UI_SCROLL } from '@/lib/constants';
import { SelectableText } from '@/components/SelectableText';
import { DownloadIcon, TrashIcon } from '@/components/icons';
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
}: TranscriptPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const autoScrollRef = useRef(true);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (autoScrollRef.current) {
      scrollToBottom(element);
    }
  }, [transcriptMessages, isTranscribing]);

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
        <div className="flex gap-2">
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
              {transcriptMessages.map((msg) => {
                const isStreaming = msg.isStreaming ?? msg.id.startsWith('streaming-');
                const timeStr = msg.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                const speaker = msg.speakerId
                  ? speakerLabel?.(msg.speakerId) ?? msg.speakerName ?? null
                  : msg.speakerName ?? null;
                const sourceClass =
                  msg.source === 'mic'
                    ? 'sn-msg-mic'
                    : msg.source === 'system'
                      ? 'sn-msg-system'
                      : msg.source === 'file'
                        ? 'sn-msg-file'
                        : 'border-[var(--sn-border)] bg-[var(--sn-surface-2)]';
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
                    <p className="min-w-0 flex-1 whitespace-pre-wrap text-[var(--sn-ink)]">
                      {msg.text}
                    </p>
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
