// Pure transcript-editing helpers: edit line text, reassign a line's speaker
// (optionally every line from the same speaker), merge a line into the one
// before it, and delete a line. All functions return a new array.

import type { TranscriptMessage } from '@/hooks/useRealtimeTranscription';

export type SpeakerTarget =
  | { kind: 'voiceprint'; id: string; name?: string }
  | { kind: 'name'; name: string };

export interface SpeakerChoice {
  key: string;
  label: string;
  target: SpeakerTarget;
}

/** Identity key for grouping lines that belong to the same speaker. */
export function speakerIdentityKey(message: TranscriptMessage): string | null {
  if (message.speakerId) return `voice:${message.speakerId}`;
  const name = message.speakerName?.trim();
  return name ? `name:${name.toLowerCase()}` : null;
}

/** Distinct speakers currently present in the transcript (for the picker). */
export function collectSpeakerChoices(
  messages: TranscriptMessage[],
  speakerLabel?: (id: string) => string | null,
): SpeakerChoice[] {
  const seen = new Map<string, SpeakerChoice>();
  for (const message of messages) {
    if (message.speakerId && !seen.has(`voice:${message.speakerId}`)) {
      const label =
        speakerLabel?.(message.speakerId) ??
        message.speakerName?.trim() ??
        `Speaker ${message.speakerId}`;
      seen.set(`voice:${message.speakerId}`, {
        key: `voice:${message.speakerId}`,
        label,
        target: { kind: 'voiceprint', id: message.speakerId, name: label },
      });
    } else if (!message.speakerId) {
      const name = message.speakerName?.trim();
      if (name && !seen.has(`name:${name.toLowerCase()}`)) {
        seen.set(`name:${name.toLowerCase()}`, {
          key: `name:${name.toLowerCase()}`,
          label: name,
          target: { kind: 'name', name },
        });
      }
    }
  }
  return [...seen.values()];
}

function withSpeaker(
  message: TranscriptMessage,
  target: SpeakerTarget,
  speakerLabel?: (id: string) => string | null,
): TranscriptMessage {
  const next: TranscriptMessage = { ...message };
  delete next.speakerId;
  delete next.speakerScore;
  delete next.speakerUncertain;
  delete next.speakerName;
  if (target.kind === 'voiceprint') {
    next.speakerId = target.id;
    next.speakerName = speakerLabel?.(target.id) ?? target.name ?? null;
  } else {
    next.speakerName = target.name;
  }
  return next;
}

export function updateMessageText(
  messages: TranscriptMessage[],
  id: string,
  text: string,
): TranscriptMessage[] {
  const trimmed = text.trim();
  if (!trimmed) return messages;
  return messages.map((message) => (message.id === id ? { ...message, text: trimmed } : message));
}

export function deleteMessage(messages: TranscriptMessage[], id: string): TranscriptMessage[] {
  return messages.filter((message) => message.id !== id);
}

/**
 * Assign a speaker to one line, or to every line that currently belongs to
 * the same speaker (`applyToAll`). Unlabelled lines are only ever changed
 * individually.
 */
export function applySpeakerToMessages(
  messages: TranscriptMessage[],
  targetMessageId: string,
  target: SpeakerTarget,
  options: { applyToAll?: boolean; speakerLabel?: (id: string) => string | null } = {},
): TranscriptMessage[] {
  const index = messages.findIndex((message) => message.id === targetMessageId);
  if (index < 0) return messages;
  const oldKey = speakerIdentityKey(messages[index]);
  return messages.map((message, i) => {
    const matches = i === index || (options.applyToAll === true && oldKey !== null && speakerIdentityKey(message) === oldKey);
    if (!matches) return message;
    return withSpeaker(message, target, options.speakerLabel);
  });
}

/** Merge a line into the preceding one (joined with a space). */
export function mergeWithPrevious(
  messages: TranscriptMessage[],
  id: string,
): TranscriptMessage[] {
  const index = messages.findIndex((message) => message.id === id);
  if (index <= 0) return messages;
  const previous = messages[index - 1];
  const current = messages[index];
  const merged: TranscriptMessage = {
    ...previous,
    text: `${previous.text.trim()} ${current.text.trim()}`.trim(),
  };
  // If the earlier line had no speaker but the later one did, keep the label.
  if (!merged.speakerId && !merged.speakerName && (current.speakerId || current.speakerName)) {
    if (current.speakerId) {
      merged.speakerId = current.speakerId;
      if (typeof current.speakerScore === 'number') merged.speakerScore = current.speakerScore;
      if (current.speakerUncertain) merged.speakerUncertain = true;
    }
    if (current.speakerName) merged.speakerName = current.speakerName;
  }
  return [...messages.slice(0, index - 1), merged, ...messages.slice(index + 1)];
}
