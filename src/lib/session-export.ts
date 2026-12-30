// One-file Markdown export for a saved transcription session.

import type { SessionKind, TranscriptSessionRecord } from '@/types/session';

export interface SessionMarkdownOptions {
  /** Resolves a voiceprint id to its current name (falls back to the saved snapshot). */
  speakerLabel?: (id: string) => string | null;
  /** Name for the user's own microphone lines ("This is me"). */
  micLabel?: string | null;
}

const KIND_LABEL: Record<SessionKind, string> = {
  live: 'Live recording',
  file: 'Uploaded audio / video',
  transcript: 'Imported transcript',
};

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function sourceTag(source: string | undefined): string {
  if (source === 'mic') return '[Mic] ';
  if (source === 'system') return '[Speaker] ';
  if (source === 'file') return '[File] ';
  return '';
}

function resolveSpeaker(
  message: TranscriptSessionRecord['transcriptMessages'][number],
  options: SessionMarkdownOptions,
): string | null {
  if (message.source === 'mic' && options.micLabel?.trim()) return options.micLabel.trim();
  if (message.speakerId) {
    return options.speakerLabel?.(message.speakerId) ?? message.speakerName?.trim() ?? null;
  }
  return message.speakerName?.trim() ?? null;
}

/** Build a portable Markdown document for one saved session. */
export function formatSessionMarkdown(
  session: TranscriptSessionRecord,
  options: SessionMarkdownOptions = {},
): string {
  const lines: string[] = [`# ${session.title}`, ''];
  lines.push(`- Date: ${formatDate(session.createdAt)}`);
  lines.push(`- Type: ${KIND_LABEL[session.kind] ?? session.kind}`);
  if (session.sourceLanguage || session.targetLanguage) {
    lines.push(`- Languages: ${session.sourceLanguage || '?'} → ${session.targetLanguage || '?'}`);
  }

  const transcriptLines = session.transcriptMessages.length > 0
    ? session.transcriptMessages.map((message) => {
        const speaker = resolveSpeaker(message, options);
        const time = formatMessageTime(message.timestamp);
        const prefix = [
          time ? `[${time}]` : '',
          speaker ? `[${speaker}]` : '',
          sourceTag(message.source).trim(),
        ]
          .filter(Boolean)
          .join(' ');
        return `${prefix} ${message.text}`.trim();
      })
    : session.transcript.trim()
      ? [session.transcript.trim()]
      : [];
  if (transcriptLines.length > 0) {
    lines.push('', '## Transcript', '', ...transcriptLines);
  }

  if (session.translation.trim()) {
    lines.push('', '## Translation', '', session.translation.trim());
  }

  if (session.summary.trim()) {
    lines.push('', '## Summary', '', session.summary.trim());
  }

  return `${lines.join('\n')}\n`;
}

/** Filesystem-safe `.md` filename derived from the session title. */
export function sessionMarkdownFilename(title: string): string {
  const safe = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .replace(/[. ]+$/, '');
  return `${safe || 'session'}.md`;
}
