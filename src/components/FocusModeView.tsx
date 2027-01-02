// Focus mode overlay: only the transcript, the recording timer and the
// translation. Fills the whole app window on web and desktop (no native
// fullscreen API) and is rendered through a portal at the top of the document
// so it covers the app header/stacking context, like WorkspaceDrawer.

import { useEffect, useRef, type UIEvent } from 'react';
import { createPortal } from 'react-dom';
import type { TranscriptMessage } from '@/hooks/useRealtimeTranscription';
import type { TranslationMessage } from '@/hooks/useTranslation';
import { formatRecordingDuration } from '@/hooks/useRecordingTimer';
import { UI_SCROLL } from '@/lib/constants';
import { SourceBadge } from '@/components/SourceBadge';
import { MinimizeIcon } from '@/components/icons';

export interface FocusModeViewProps {
  readonly open: boolean;
  readonly isRecording: boolean;
  readonly elapsedSeconds: number;
  readonly isTranscribing: boolean;
  readonly transcriptMessages: TranscriptMessage[];
  readonly isTranslating: boolean;
  readonly translationMessages: TranslationMessage[];
  readonly speakerLabel?: (id: string) => string | null;
  readonly micLabel?: string | null;
  readonly onExit: () => void;
}

function isNearBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= UI_SCROLL.autoScrollThreshold;
}

export function FocusModeView({
  open,
  isRecording,
  elapsedSeconds,
  isTranscribing,
  transcriptMessages,
  isTranslating,
  translationMessages,
  speakerLabel,
  micLabel,
  onExit,
}: FocusModeViewProps) {
  const exitButtonRef = useRef<HTMLButtonElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const translationRef = useRef<HTMLDivElement>(null);
  const transcriptNearBottomRef = useRef(true);
  const translationNearBottomRef = useRef(true);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onExit();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    exitButtonRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onExit]);

  useEffect(() => {
    if (!open) return;
    const element = transcriptRef.current;
    if (element && transcriptNearBottomRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [open, transcriptMessages, isTranscribing]);

  useEffect(() => {
    if (!open) return;
    const element = translationRef.current;
    if (element && translationNearBottomRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [open, translationMessages, isTranslating]);

  if (!open || typeof document === 'undefined') return null;

  const onTranscriptScroll = (event: UIEvent<HTMLDivElement>) => {
    transcriptNearBottomRef.current = isNearBottom(event.currentTarget);
  };
  const onTranslationScroll = (event: UIEvent<HTMLDivElement>) => {
    translationNearBottomRef.current = isNearBottom(event.currentTarget);
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Focus mode"
      data-testid="focus-mode-view"
      className="fixed inset-0 z-[100] flex flex-col overflow-hidden bg-[var(--sn-bg)] px-3 py-3 text-[var(--sn-ink)] sm:px-5 sm:py-4"
      onClick={(event) => event.stopPropagation()}
    >
      <header className="flex shrink-0 items-center justify-between gap-3 pb-3">
        <span
          role="timer"
          aria-label="Recording duration"
          data-testid="focus-mode-timer"
          className={`sn-chip !px-3 !py-1 font-mono text-base tabular-nums ${
            isRecording ? 'sn-chip-danger' : ''
          }`}
        >
          {isRecording && <span className="sn-live-dot" aria-hidden="true" />}
          {formatRecordingDuration(elapsedSeconds)}
        </span>
        <button
          ref={exitButtonRef}
          type="button"
          onClick={onExit}
          className="sn-btn sn-btn-ghost sn-btn-icon"
          title="Exit focus mode (Esc)"
          aria-label="Exit focus mode"
        >
          <MinimizeIcon size={18} />
        </button>
      </header>

      <main className="grid min-h-0 flex-1 gap-4 lg:grid-cols-2">
        <section
          aria-label="Transcription"
          className="sn-card flex min-h-0 min-w-0 flex-col !p-4 sm:!p-5"
        >
          <h2 className="sn-h2 shrink-0">Transcript</h2>
          <div
            ref={transcriptRef}
            onScroll={onTranscriptScroll}
            className="sn-scroll mt-4 min-h-0 flex-1 overflow-auto pr-1"
          >
            {transcriptMessages.length > 0 ? (
              <div className="flex flex-col gap-3">
                {transcriptMessages.map((msg) => {
                  const isStreaming = msg.isStreaming ?? msg.id.startsWith('streaming-');
                  const timeStr = msg.timestamp.toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  });
                  const micName = msg.source === 'mic' ? micLabel?.trim() : '';
                  const speaker =
                    micName ||
                    (msg.speakerId
                      ? speakerLabel?.(msg.speakerId) ?? msg.speakerName ?? null
                      : msg.speakerName ?? null);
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
                      className={`flex items-start gap-3 rounded-2xl border px-4 py-3 text-base transition-colors ${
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
                        <span className="animate-pulse text-xs text-[var(--sn-warn)]">…</span>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-base sn-muted">
                {isTranscribing ? 'Listening…' : 'No transcript yet.'}
              </p>
            )}
          </div>
        </section>

        <section
          aria-label="Translation"
          className="sn-card flex min-h-0 min-w-0 flex-col !p-4 sm:!p-5"
        >
          <h2 className="sn-h2 shrink-0">Translation</h2>
          <div
            ref={translationRef}
            onScroll={onTranslationScroll}
            className="sn-scroll mt-4 min-h-0 flex-1 overflow-auto pr-1"
          >
            {translationMessages.length > 0 ? (
              <div className="flex flex-col gap-3">
                {translationMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] px-4 py-3 text-base"
                  >
                    <span className="font-mono text-[11px] text-[var(--sn-faint)]">
                      {msg.timestamp.toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                    <p className="mt-1 whitespace-pre-wrap text-[var(--sn-ink)]">{msg.text}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-base sn-muted">
                {isTranslating ? 'Translating…' : 'No translation yet.'}
              </p>
            )}
          </div>
        </section>
      </main>
    </div>,
    document.body,
  );
}
