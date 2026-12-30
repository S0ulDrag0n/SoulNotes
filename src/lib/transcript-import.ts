// ---------------------------------------------------------------------------
// Transcript file import (WebVTT / SubRip) → transcript messages
// ---------------------------------------------------------------------------
// Borrowed in spirit from anarlog's subtitle parsers (MIT, Fastrepl, Inc.):
// speakers come from `<v Name>` voice tags or a short `Name: ` prefix, caption
// markup is stripped, and cue timing is preserved as message timestamps.

import { generateMessageId } from '@/utils/text';
import type { TranscriptMessage } from '@/hooks/useRealtimeTranscription';

export const MAX_TRANSCRIPT_BYTES = 10 * 1024 * 1024;

export interface ParsedTranscriptCue {
  startMs: number;
  endMs: number;
  speaker?: string;
  text: string;
}

function fileExtension(name: string): string {
  return name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
}

/** True for `.vtt`, `.srt`, and their common MIME types. */
export function isSupportedTranscriptFile(file: { name?: string; type?: string }): boolean {
  const ext = fileExtension(file.name ?? '');
  if (ext === 'vtt' || ext === 'srt') return true;
  const type = (file.type ?? '').toLowerCase();
  return (
    type === 'text/vtt' ||
    type === 'application/x-subrip' ||
    type === 'text/srt' ||
    type === 'application/srt'
  );
}

function parseTimestamp(value: string): number | null {
  const raw = value.trim();
  if (!raw) return null;
  const dot = raw.indexOf('.');
  const comma = raw.indexOf(',');
  const sep = dot >= 0 ? dot : comma;
  const time = sep >= 0 ? raw.slice(0, sep) : raw;
  const fraction = sep >= 0 ? raw.slice(sep + 1).replace(/[^\d].*$/, '') : '';
  const parts = time.split(':').map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part))) return null;
  let hours = 0;
  let minutes = 0;
  let seconds = 0;
  if (parts.length === 2) {
    [minutes, seconds] = parts;
  } else if (parts.length === 3) {
    [hours, minutes, seconds] = parts;
  } else {
    return null;
  }
  const millis = fraction ? Number(fraction.padEnd(3, '0').slice(0, 3)) : 0;
  return (
    hours * 3_600_000 +
    minutes * 60_000 +
    seconds * 1_000 +
    (Number.isFinite(millis) ? millis : 0)
  );
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function stripCaptionMarkup(value: string): string {
  return decodeEntities(value.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

function splitSpeaker(rawText: string): { speaker?: string; text: string } {
  // WebVTT voice tag: <v Ada>text</v> (optionally <v.loud Ada>).
  const voice = rawText.match(/^<v(?:\.[^\s>]+)*\s+([^>]+)>([\s\S]*)$/i);
  if (voice) {
    const speaker = voice[1].trim();
    const text = stripCaptionMarkup(voice[2]);
    return { speaker: speaker || undefined, text };
  }
  // Speaker-labeled caption text: "Ada: Let's ship it."
  const colon = rawText.indexOf(': ');
  if (colon > 0) {
    const candidate = rawText.slice(0, colon).trim();
    if (candidate.length <= 60 && !candidate.includes('>') && !candidate.includes('<')) {
      const text = stripCaptionMarkup(rawText.slice(colon + 2));
      if (text) return { speaker: candidate || undefined, text };
    }
  }
  return { text: stripCaptionMarkup(rawText) };
}

/**
 * Parse a WebVTT or SubRip (SRT) document into timed cues. Blocks without a
 * timing line (WEBVTT header, NOTE/STYLE blocks, cue identifiers) are skipped.
 */
export function parseSubtitle(content: string): ParsedTranscriptCue[] {
  const normalized = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!normalized) return [];

  const cues: ParsedTranscriptCue[] = [];
  for (const block of normalized.split(/\n\s*\n/)) {
    const lines = block
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex < 0) continue;

    const timingLine = lines[timingIndex];
    const [startPart, rest] = timingLine.split('-->');
    if (!rest) continue;
    const startMs = parseTimestamp(startPart);
    const endRaw = rest.trim().split(/\s+/)[0] ?? '';
    const endMs = parseTimestamp(endRaw);
    if (startMs === null || endMs === null) continue;

    const rawText = lines.slice(timingIndex + 1).join(' ').trim();
    if (!rawText) continue;
    const { speaker, text } = splitSpeaker(rawText);
    if (!text) continue;

    cues.push({
      startMs,
      endMs: Math.max(startMs, endMs),
      ...(speaker ? { speaker } : {}),
      text,
    });
  }
  return cues;
}

/**
 * Convert cues into live/saved transcript messages. Timestamps are anchored
 * so the last cue lands at `now`, matching a recording that just finished.
 */
export function transcriptCuesToMessages(
  cues: ParsedTranscriptCue[],
  now: number = Date.now(),
): TranscriptMessage[] {
  if (cues.length === 0) return [];
  const lastEndMs = cues.reduce((max, cue) => Math.max(max, cue.endMs), 0);
  const base = now - lastEndMs;
  return cues
    .filter((cue) => cue.text.trim())
    .map((cue, index) => ({
      id: `import-${generateMessageId()}-${index}`,
      text: cue.text.trim(),
      timestamp: new Date(base + cue.startMs),
      source: 'file' as const,
      ...(cue.speaker ? { speakerName: cue.speaker } : {}),
      isStreaming: false,
    }));
}

/** Parse a subtitle/transcript file's text into transcript messages. */
export function parseTranscriptFileContent(
  content: string,
  now: number = Date.now(),
): TranscriptMessage[] {
  return transcriptCuesToMessages(parseSubtitle(content), now);
}
