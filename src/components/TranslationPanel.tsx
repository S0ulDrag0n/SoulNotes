// Translation panel component showing live translation with text selection support

import { useRef, useEffect, memo } from 'react';
import type { TranslationMessage } from '@/hooks/useTranslation';
import { UI_SCROLL } from '@/lib/constants';
import { SelectableText } from '@/components/SelectableText';
import { DownloadIcon, TrashIcon } from '@/components/icons';

interface TranslationPanelProps {
  readonly translationMessages: TranslationMessage[];
  readonly isTranslating: boolean;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly onTargetLanguageChange: (lang: string) => void;
  readonly onSave: () => void;
  readonly onClear: () => void;
  readonly onAddToFlashcards?: () => void;
}

function isNearBottom(element: HTMLElement, threshold = UI_SCROLL.autoScrollThreshold): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= threshold;
}

function scrollToBottom(element: HTMLElement): void {
  element.scrollTop = element.scrollHeight;
}

export const TranslationPanel = memo(function TranslationPanel({
  translationMessages,
  isTranslating,
  sourceLanguage,
  targetLanguage,
  onTargetLanguageChange,
  onSave,
  onClear,
  onAddToFlashcards,
}: TranslationPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const autoScrollRef = useRef(true);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (translationMessages.length > 0 && autoScrollRef.current) {
      scrollToBottom(element);
    }
  }, [translationMessages]);

  return (
    <div className="sn-card flex h-full min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h2 className="sn-h2">Translation</h2>
          {isTranslating && (
            <span className="sn-chip sn-chip-accent animate-pulse">
              Translating…
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <span className="sr-only">Target Language</span>
            <select
              value={targetLanguage}
              onChange={(event) => onTargetLanguageChange(event.target.value)}
              className="sn-input w-auto px-2.5 py-1.5 text-xs"
            >
              <option value="en">English</option>
              <option value="es">Spanish</option>
              <option value="fr">French</option>
              <option value="de">German</option>
              <option value="it">Italian</option>
              <option value="pt">Portuguese</option>
              <option value="ja">Japanese</option>
              <option value="ko">Korean</option>
              <option value="zh-simplified">Chinese (Simplified)</option>
              <option value="zh-traditional">Chinese (Traditional)</option>
              <option value="ar">Arabic</option>
            </select>
          </label>
          <button
            type="button"
            onClick={onClear}
            disabled={translationMessages.length === 0}
            className="sn-btn sn-btn-ghost sn-btn-sm"
            title="Clear translation"
          >
            <TrashIcon size={14} />
            Clear
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={translationMessages.length === 0}
            className="sn-btn sn-btn-ghost sn-btn-sm"
            title="Save translation to file"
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
        {translationMessages.length > 0 ? (
          <SelectableText
            sourceLanguage={sourceLanguage}
            targetLanguage={targetLanguage}
            source="translation"
            onAddToFlashcards={onAddToFlashcards}
          >
            <div className="flex flex-col gap-3">
              {translationMessages.map((msg) => {
                const isStreaming = msg.id.startsWith('translating-');
                const timeStr = msg.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                return (
                  <div
                    key={msg.id}
                    data-streaming={isStreaming ? 'true' : undefined}
                    className={`flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm transition-colors ${
                      isStreaming
                        ? 'sn-streaming-blue'
                        : 'border-[var(--sn-border)] bg-[var(--sn-surface-2)]'
                    }`}
                  >
                    <span className="shrink-0 pt-0.5 font-mono text-[11px] text-[var(--sn-faint)]">
                      {timeStr}
                    </span>
                    <p className="flex-1 whitespace-pre-wrap text-[var(--sn-ink)]">
                      {msg.text}
                    </p>
                    {isStreaming && (
                      <span className="animate-pulse text-xs text-[var(--sn-accent-2)]">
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
            {isTranslating ? 'Translating…' : 'No translation yet.'}
          </p>
        )}
      </div>
    </div>
  );
});
