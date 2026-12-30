// "Fix transcript with AI": asks the local OpenAI-compatible LLM for
// conservative proofreading suggestions and shows a review list before
// anything is applied (anarlog's review-before-apply pattern).

import { useState } from 'react';
import { getPlatform } from '@/lib/platform';
import {
  applyTranscriptCorrections,
  sanitizeCorrectionLines,
  type TranscriptCorrection,
} from '@/lib/transcript-correction';
import type { TranscriptMessage } from '@/hooks/useRealtimeTranscription';
import { SparklesIcon } from '@/components/icons';

export interface TranscriptCorrectionBarProps {
  readonly messages: TranscriptMessage[];
  readonly language: string;
  readonly disabled?: boolean;
  readonly onApply: (messages: TranscriptMessage[]) => void;
}

export function TranscriptCorrectionBar({
  messages,
  language,
  disabled = false,
  onApply,
}: TranscriptCorrectionBarProps) {
  const [isChecking, setIsChecking] = useState(false);
  const [proposals, setProposals] = useState<TranscriptCorrection[]>([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const finals = messages.filter(
    (m) => m.text.trim() && !(m.isStreaming ?? m.id.startsWith('streaming-')),
  );
  const canCheck = finals.length > 0 && !disabled && !isChecking;

  const run = async () => {
    setIsChecking(true);
    setError(null);
    setNotice(null);
    setProposals([]);
    setSelected({});
    try {
      const lines = sanitizeCorrectionLines(finals.map((m) => ({ id: m.id, text: m.text })));
      if (lines.length === 0) return;
      const raw = await getPlatform().correction.correctTranscript(lines, language);
      const originals = new Map(lines.map((line) => [line.id, line.text]));
      const seen = new Set<string>();
      const valid: TranscriptCorrection[] = [];
      for (const entry of Array.isArray(raw) ? raw : []) {
        if (!entry || typeof entry.id !== 'string' || typeof entry.corrected !== 'string') continue;
        const original = originals.get(entry.id);
        const corrected = entry.corrected.trim();
        if (!original || !corrected || seen.has(entry.id) || corrected === original.trim()) continue;
        seen.add(entry.id);
        valid.push({ id: entry.id, original, corrected });
      }
      if (valid.length === 0) {
        setNotice('No likely transcription errors found.');
        return;
      }
      setProposals(valid);
      setSelected(Object.fromEntries(valid.map((c) => [c.id, true])));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsChecking(false);
    }
  };

  const chosen = proposals.filter((proposal) => selected[proposal.id] !== false);

  const apply = () => {
    if (chosen.length === 0) return;
    const next = applyTranscriptCorrections(messages, chosen);
    if (next !== messages) onApply(next);
    setNotice(`Applied ${chosen.length} ${chosen.length === 1 ? 'correction' : 'corrections'}.`);
    setProposals([]);
    setSelected({});
  };

  const dismiss = () => {
    setProposals([]);
    setSelected({});
    setError(null);
  };

  return (
    <div className="mt-3 flex flex-col gap-2" data-testid="transcript-correction">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void run()}
          disabled={!canCheck}
          className="sn-btn sn-btn-ghost sn-btn-sm"
          title="Ask the configured local model to proofread obvious speech-to-text errors"
        >
          {isChecking ? (
            <span className="sn-spinner sn-spinner-sm" aria-hidden="true" />
          ) : (
            <SparklesIcon size={14} />
          )}
          {isChecking ? 'Checking transcript…' : 'Fix transcript with AI'}
        </button>
        {notice && (
          <span role="status" className="sn-muted text-xs">
            {notice}
          </span>
        )}
      </div>

      {error && (
        <div role="alert" className="sn-alert sn-alert-error text-xs">
          {error}
        </div>
      )}

      {proposals.length > 0 && (
        <div
          className="sn-alert sn-alert-info flex flex-col gap-2"
          role="group"
          aria-label="Review suggested corrections"
          data-testid="correction-review"
        >
          <p className="text-xs font-semibold">
            Review {proposals.length} suggested {proposals.length === 1 ? 'change' : 'changes'} —
            apply only what you want.
          </p>
          <ul className="flex flex-col gap-1.5 text-xs">
            {proposals.map((proposal) => (
              <li key={proposal.id} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={selected[proposal.id] !== false}
                  onChange={(event) =>
                    setSelected((prev) => ({ ...prev, [proposal.id]: event.target.checked }))
                  }
                  aria-label={`Include correction: ${proposal.original}`}
                  className="mt-0.5 h-3.5 w-3.5 rounded accent-[var(--sn-accent)]"
                />
                <span className="min-w-0 flex-1 break-words">
                  <span className="sn-muted line-through">{proposal.original}</span>
                  <span aria-hidden="true"> → </span>
                  <span className="text-[var(--sn-ink)]">{proposal.corrected}</span>
                </span>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={apply}
              disabled={chosen.length === 0}
              className="sn-btn sn-btn-primary sn-btn-sm"
            >
              Apply {chosen.length} {chosen.length === 1 ? 'change' : 'changes'}
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="sn-btn sn-btn-ghost sn-btn-sm"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
