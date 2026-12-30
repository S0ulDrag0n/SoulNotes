// ---------------------------------------------------------------------------
// LLM transcript correction (conservative, review-before-apply)
// ---------------------------------------------------------------------------
// Borrowed in spirit from anarlog's transcript-patch prompt (MIT, Fastrepl,
// Inc.): the model returns a JSON list of changed lines only, may not add,
// remove, reorder, or translate lines, and the user reviews every change before
// it is applied. The prompt lives here so the web route, the desktop Rust
// command (src-tauri/src/llm.rs), and the tests stay in sync.

import { LANGUAGE_LABELS } from './constants';
import type { TranscriptMessage } from '@/hooks/useRealtimeTranscription';
import type { TranscriptCorrection, TranscriptCorrectionLine } from './types';

export type { TranscriptCorrection, TranscriptCorrectionLine };

export const MAX_CORRECTION_LINES = 400;

/** Keep only well-formed `{ id, text }` lines (non-empty ids/texts, capped). */
export function sanitizeCorrectionLines(input: unknown): TranscriptCorrectionLine[] {
  if (!Array.isArray(input)) return [];
  const lines: TranscriptCorrectionLine[] = [];
  const seen = new Set<string>();
  for (const entry of input) {
    if (!entry || typeof entry !== 'object') continue;
    const id = (entry as { id?: unknown }).id;
    const text = (entry as { text?: unknown }).text;
    if (typeof id !== 'string' || typeof text !== 'string') continue;
    const trimmedId = id.trim();
    const trimmedText = text.trim();
    if (!trimmedId || !trimmedText || seen.has(trimmedId)) continue;
    seen.add(trimmedId);
    lines.push({ id: trimmedId, text: trimmedText });
    if (lines.length >= MAX_CORRECTION_LINES) break;
  }
  return lines;
}

function languageName(language: string): string {
  const label = LANGUAGE_LABELS[language];
  return label || language || 'the original language';
}

export function buildTranscriptCorrectionPrompt(
  lines: TranscriptCorrectionLine[],
  language: string,
): string {
  return [
    `You correct speech-to-text transcript lines in ${languageName(language)} and respond with JSON only.`,
    '',
    'Input is JSON: {"lines":[{"id":"...","text":"..."}]}.',
    'Return exactly one JSON object with this shape: {"corrections":[{"id":"<line id>","text":"<corrected line>"}]}.',
    '',
    'Rules:',
    '- Only include lines that need a fix. If nothing needs fixing, return {"corrections":[]}.',
    '- Fix obvious ASR mistakes, punctuation, casing, spacing, and short filler artifacts only when the correction is highly likely.',
    '- Prefer conservative edits. If uncertain, leave the line unchanged.',
    '- Keep wording faithful to what was probably spoken. Do not summarize, paraphrase, or translate.',
    '- Never add, remove, reorder, or merge lines.',
    '- Keep the original language unless the line clearly contains mixed-language speech.',
    '- Never change the id.',
    '- Output only the JSON object: no markdown fences and no explanation.',
    '',
    JSON.stringify({ lines }),
  ].join('\n');
}

function extractJsonObject(content: string): unknown {
  let text = content.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Parse the model's JSON reply into validated correction proposals. Unknown
 * ids, empty texts, and unchanged lines are dropped; malformed output yields
 * an empty list (never throws).
 */
export function parseTranscriptCorrectionResponse(
  content: string,
  lines: TranscriptCorrectionLine[],
): TranscriptCorrection[] {
  const parsed = extractJsonObject(content) as { corrections?: unknown } | null;
  if (!parsed || !Array.isArray(parsed.corrections)) return [];
  const originals = new Map(lines.map((line) => [line.id, line.text]));
  const corrections: TranscriptCorrection[] = [];
  const seen = new Set<string>();
  for (const entry of parsed.corrections) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as { id?: unknown; text?: unknown; corrected?: unknown };
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const candidate =
      typeof raw.text === 'string'
        ? raw.text
        : typeof raw.corrected === 'string'
          ? raw.corrected
          : '';
    const corrected = candidate.trim();
    if (!id || !corrected || !originals.has(id) || seen.has(id)) continue;
    const original = originals.get(id)!;
    if (corrected === original.trim()) continue;
    seen.add(id);
    corrections.push({ id, original, corrected });
  }
  return corrections;
}

/** Apply reviewed corrections to the workspace messages (unchanged messages are untouched). */
export function applyTranscriptCorrections(
  messages: TranscriptMessage[],
  corrections: TranscriptCorrection[],
): TranscriptMessage[] {
  const byId = new Map(corrections.map((c) => [c.id, c]));
  if (byId.size === 0) return messages;
  let changed = false;
  const next = messages.map((message) => {
    const correction = byId.get(message.id);
    if (!correction || correction.corrected.trim() === message.text.trim()) return message;
    changed = true;
    return { ...message, text: correction.corrected.trim() };
  });
  return changed ? next : messages;
}
