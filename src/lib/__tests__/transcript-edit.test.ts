// Vitest globals are available - no explicit imports needed
import {
  applySpeakerToMessages,
  collectSpeakerChoices,
  deleteMessage,
  mergeWithPrevious,
  updateMessageText,
} from '../transcript-edit';
import type { TranscriptMessage } from '@/hooks/useRealtimeTranscription';

function msg(id: string, text: string, extra: Partial<TranscriptMessage> = {}): TranscriptMessage {
  return { id, text, timestamp: new Date('2026-12-30T10:00:00Z'), ...extra };
}

describe('transcript-edit helpers', () => {
  it('collects distinct speaker choices from voiceprints and label-only lines', () => {
    const messages = [
      msg('m1', 'a', { speakerId: 'v1', speakerName: 'Speaker A' }),
      msg('m2', 'b', { speakerId: 'v1', speakerName: 'Speaker A' }),
      msg('m3', 'c', { speakerName: 'Ada' }),
      msg('m4', 'd', { speakerName: 'ada' }),
      msg('m5', 'e'),
    ];
    const choices = collectSpeakerChoices(messages, (id) => (id === 'v1' ? 'Alice' : null));
    expect(choices).toEqual([
      { key: 'voice:v1', label: 'Alice', target: { kind: 'voiceprint', id: 'v1', name: 'Alice' } },
      { key: 'name:ada', label: 'Ada', target: { kind: 'name', name: 'Ada' } },
    ]);
  });

  it('updates text and deletes lines', () => {
    const messages = [msg('m1', 'one'), msg('m2', 'two')];
    expect(updateMessageText(messages, 'm1', '  uno  ')[0].text).toBe('uno');
    expect(updateMessageText(messages, 'm1', '   ')).toBe(messages);
    expect(deleteMessage(messages, 'm1').map((m) => m.id)).toEqual(['m2']);
  });

  it('reassigns one line or every line from the same voice', () => {
    const messages = [
      msg('m1', 'a', { speakerId: 'v1', speakerName: 'Speaker A', speakerScore: 0.8 }),
      msg('m2', 'b', { speakerId: 'v1', speakerName: 'Speaker A' }),
      msg('m3', 'c', { speakerId: 'v2', speakerName: 'Speaker B', speakerUncertain: true }),
    ];
    const target = { kind: 'voiceprint' as const, id: 'v2', name: 'Bob' };
    const label = (id: string) => (id === 'v2' ? 'Bob' : id === 'v1' ? 'Alice' : null);

    const single = applySpeakerToMessages(messages, 'm1', target, { speakerLabel: label });
    expect(single[0]).toMatchObject({ speakerId: 'v2', speakerName: 'Bob' });
    expect(single[0].speakerScore).toBeUndefined();
    expect(single[1].speakerId).toBe('v1');

    const all = applySpeakerToMessages(messages, 'm1', target, {
      applyToAll: true,
      speakerLabel: label,
    });
    expect(all[0].speakerId).toBe('v2');
    expect(all[1].speakerId).toBe('v2');
    expect(all[2].speakerId).toBe('v2');
  });

  it('assigns a custom name and clears the voiceprint fields', () => {
    const messages = [msg('m1', 'a', { speakerId: 'v1', speakerName: 'Speaker A' })];
    const result = applySpeakerToMessages(messages, 'm1', { kind: 'name', name: 'Carla' });
    expect(result[0]).toMatchObject({ speakerName: 'Carla' });
    expect(result[0].speakerId).toBeUndefined();
  });

  it('applying to all with a label-only speaker matches by name, not unlabelled lines', () => {
    const messages = [
      msg('m1', 'a', { speakerName: 'Ada' }),
      msg('m2', 'b', { speakerName: 'ada' }),
      msg('m3', 'c'),
    ];
    const result = applySpeakerToMessages(
      messages,
      'm1',
      { kind: 'name', name: 'Grace' },
      { applyToAll: true },
    );
    expect(result.map((m) => m.speakerName)).toEqual(['Grace', 'Grace', undefined]);
  });

  it('merges a line into the previous one and carries a missing speaker label', () => {
    const messages = [
      msg('m1', 'Hello', { source: 'mic' }),
      msg('m2', 'world', { source: 'mic', speakerName: 'Ada' }),
      msg('m3', 'again'),
    ];
    const merged = mergeWithPrevious(messages, 'm2');
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ id: 'm1', text: 'Hello world', speakerName: 'Ada' });
    expect(mergeWithPrevious(messages, 'm1')).toBe(messages);
  });
});
