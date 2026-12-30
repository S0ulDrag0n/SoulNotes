// Vitest globals are available - no explicit imports needed
import {
  isSupportedTranscriptFile,
  parseSubtitle,
  parseTranscriptFileContent,
} from '../transcript-import';

describe('transcript-import (VTT / SRT)', () => {
  it('parses speaker-labelled WebVTT with voice tags and colon prefixes', () => {
    const cues = parseSubtitle(
      [
        'WEBVTT',
        '',
        'NOTE this block is ignored',
        '',
        '00:00:01.000 --> 00:00:04.000',
        "Ada: Let's ship it.",
        '',
        '00:00:04.500 --> 00:00:08.250 align:start',
        '<v Sam>Sounds good.</v>',
      ].join('\n'),
    );

    expect(cues).toEqual([
      { startMs: 1000, endMs: 4000, speaker: 'Ada', text: "Let's ship it." },
      { startMs: 4500, endMs: 8250, speaker: 'Sam', text: 'Sounds good.' },
    ]);
  });

  it('parses SRT with comma milliseconds, multi-line cues, tags and entities', () => {
    const srt = [
      '1',
      '00:00:00,500 --> 00:00:02,000',
      '<i>Hello</i> &amp; welcome',
      'to the call',
      '',
      '2',
      '00:00:02,250 --> 00:00:05,000',
      'Bob: Thanks for joining.',
    ].join('\r\n');

    const cues = parseSubtitle(srt);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({
      startMs: 500,
      endMs: 2000,
      text: 'Hello & welcome to the call',
    });
    expect(cues[1]).toEqual({
      startMs: 2250,
      endMs: 5000,
      speaker: 'Bob',
      text: 'Thanks for joining.',
    });
  });

  it('accepts short MM:SS timestamps and ignores malformed blocks', () => {
    const cues = parseSubtitle(
      'WEBVTT\n\n00:03.5 --> 00:05.0\nHi\n\nnot a cue\n\n00:06.000 --> 00:07.000\n',
    );
    expect(cues).toEqual([{ startMs: 3500, endMs: 5000, text: 'Hi' }]);
  });

  it('does not treat a sentence with a colon as a speaker when the prefix is long', () => {
    const cues = parseSubtitle(
      `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${'x'.repeat(61)}: text`,
    );
    expect(cues[0]).toEqual({
      startMs: 1000,
      endMs: 2000,
      text: `${'x'.repeat(61)}: text`,
    });
  });

  it('converts cues to file-source messages anchored so the last cue ends at now', () => {
    const now = Date.UTC(2026, 11, 30, 12, 0, 0);
    const messages = parseTranscriptFileContent(
      'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nAda: First\n\n00:00:04.000 --> 00:00:10.000\nSecond',
      now,
    );

    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      text: 'First',
      source: 'file',
      speakerName: 'Ada',
      isStreaming: false,
    });
    expect(messages[0].id).toMatch(/^import-/);
    expect(messages[0].timestamp.getTime()).toBe(now - 9000);
    expect(messages[1].timestamp.getTime()).toBe(now - 6000);
    expect(messages[1].speakerName).toBeUndefined();
  });

  it('detects supported transcript files by extension or MIME type', () => {
    expect(isSupportedTranscriptFile({ name: 'call.vtt' })).toBe(true);
    expect(isSupportedTranscriptFile({ name: 'CALL.SRT' })).toBe(true);
    expect(isSupportedTranscriptFile({ name: 'captions', type: 'text/vtt' })).toBe(true);
    expect(isSupportedTranscriptFile({ name: 'meeting.mp3', type: 'audio/mpeg' })).toBe(false);
    expect(isSupportedTranscriptFile({ name: 'notes.pdf', type: 'application/pdf' })).toBe(false);
  });
});
