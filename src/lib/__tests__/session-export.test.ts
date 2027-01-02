// Vitest globals are available - no explicit imports needed
import { formatSessionMarkdown, sessionMarkdownFilename } from '../session-export';
import type { TranscriptSessionRecord } from '@/types/session';

function session(over: Partial<TranscriptSessionRecord> = {}): TranscriptSessionRecord {
  return {
    id: 's1',
    title: 'Quarterly sync',
    kind: 'live',
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:05:00.000Z',
    sourceLanguage: 'en',
    targetLanguage: 'es',
    transcript: 'Hello world',
    transcriptMessages: [
      {
        id: 'm1',
        text: 'Hello world',
        timestamp: '2026-12-19T10:00:01.000Z',
        source: 'mic',
        speakerId: 'v1',
        speakerName: 'Speaker A',
      },
      {
        id: 'm2',
        text: 'Hola',
        timestamp: '2026-12-19T10:00:03.000Z',
        source: 'system',
        speakerName: 'Bob',
      },
    ],
    translation: 'Hola mundo',
    translationMessages: [],
    summary: 'A short greeting.',
    ...over,
  };
}

describe('formatSessionMarkdown', () => {
  it('renders title, metadata, transcript lines, translation and summary', () => {
    const md = formatSessionMarkdown(session(), {
      speakerLabel: (id) => (id === 'v1' ? 'Alice' : null),
    });

    expect(md).toContain('# Quarterly sync');
    expect(md).toContain('- Type: Live recording');
    expect(md).toContain('- Languages: en → es');
    expect(md).toContain('## Transcript');
    // Same per-line format as the Transcript panel Save (full datetime stamp).
    const date = new Date('2026-12-19T10:00:01.000Z');
    const stamp = date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    expect(md).toMatch(new RegExp(`${stamp} .*\\[Alice\\] \\[Mic\\] Hello world`));
    expect(md).toMatch(/\[Bob\] \[Speaker\] Hola/);
    // No bare [HH:MM:SS] timestamps from the old export format.
    expect(md).not.toMatch(/\[\d{2}:\d{2}:\d{2}\]/);
    expect(md).toContain('## Translation\n\nHola mundo');
    expect(md).toContain('## Summary\n\nA short greeting.');
  });

  it('uses the current voice name over a saved snapshot and labels mic as "This is me"', () => {
    const md = formatSessionMarkdown(session(), { micLabel: 'Andy' });
    expect(md).toMatch(/\[Andy\] \[Mic\] Hello world/);
    expect(md).not.toContain('Speaker A');
  });

  it('omits empty sections and falls back to plain transcript text', () => {
    const md = formatSessionMarkdown(
      session({
        kind: 'transcript',
        transcriptMessages: [],
        transcript: 'Plain text',
        translation: '',
        summary: '',
      }),
    );
    expect(md).toContain('- Type: Imported transcript');
    expect(md).toContain('## Transcript\n\nPlain text');
    expect(md).not.toContain('## Translation');
    expect(md).not.toContain('## Summary');
  });
});

describe('sessionMarkdownFilename', () => {
  it('sanitizes unsafe characters and keeps a .md extension', () => {
    expect(sessionMarkdownFilename('Q4: sync / review?')).toBe('Q4 sync review.md');
    expect(sessionMarkdownFilename('   ')).toBe('session.md');
  });
});
