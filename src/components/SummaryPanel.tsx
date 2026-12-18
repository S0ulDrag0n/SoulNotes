// Summary panel component showing meeting summary

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { markdownComponents } from '@/lib/markdown-components';
import { DownloadIcon, SparklesIcon } from '@/components/icons';

interface SummaryPanelProps {
  readonly summary: string;
  readonly isSummarizing: boolean;
  readonly onSave: (content: string, filename: string) => void;
}

export function SummaryPanel({ summary, isSummarizing, onSave }: SummaryPanelProps) {
  return (
    <div className="sn-card sn-card-pad">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h2 className="sn-h2">Summary</h2>
          {isSummarizing && (
            <span className="sn-chip sn-chip-warn animate-pulse">
              <SparklesIcon size={13} />
              Summarizing…
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => onSave(summary, 'summary.md')}
          disabled={!summary.trim()}
          className="sn-btn sn-btn-ghost sn-btn-sm"
          title="Save summary to file"
        >
          <DownloadIcon size={14} />
          Save
        </button>
      </div>
      <div className="sn-scroll mt-4 min-h-[120px] overflow-auto">
        {summary ? (
          <div className="text-sm leading-relaxed text-[var(--sn-ink)]">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={markdownComponents}
            >
              {summary}
            </ReactMarkdown>
          </div>
        ) : (
          <p className="whitespace-pre-wrap text-sm sn-muted">
            {isSummarizing ? 'Summarizing…' : 'Summary will appear here after recording stops.'}
          </p>
        )}
      </div>
    </div>
  );
}
