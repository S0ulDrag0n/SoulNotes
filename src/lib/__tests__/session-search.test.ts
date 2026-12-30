// Vitest globals are available - no explicit imports needed
import {
  buildSessionChatContext,
  searchSessions,
  tokenizeQuery,
} from '../session-search';
import type { TranscriptSessionRecord } from '@/types/session';

function session(id: string, title: string, transcript: string, over: Partial<TranscriptSessionRecord> = {}): TranscriptSessionRecord {
  return {
    id,
    title,
    kind: 'live',
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:05:00.000Z',
    sourceLanguage: 'en',
    targetLanguage: 'en',
    transcript,
    transcriptMessages: [
      { id: `${id}-m1`, text: transcript, timestamp: '2026-12-19T10:00:01.000Z' },
    ],
    translation: '',
    translationMessages: [],
    summary: '',
    ...over,
  };
}

describe('session-search', () => {
  it('tokenizes English questions without stop words and keeps CJK bigrams', () => {
    expect(tokenizeQuery('What did we decide about the launch date?')).toEqual([
      'decide',
      'launch',
      'date',
    ]);
    expect(tokenizeQuery('我们讨论过什么')).toEqual(
      expect.arrayContaining(['我们讨论过什么', '我们', '讨论', '什么']),
    );
    expect(tokenizeQuery('what did we do')).toEqual(['what', 'did', 'we', 'do']);
    expect(tokenizeQuery('   ')).toEqual([]);
  });

  it('ranks title matches above body matches and prefers sessions covering all terms', () => {
    const sessions = [
      session('s1', 'Weekly sync', 'We talked about the weather and lunch.'),
      session('s2', 'Budget review', 'The launch date moved to March.'),
      session('s3', 'Launch plan', 'Launch date confirmed for March.'),
    ];

    const hits = searchSessions(sessions, 'when is the launch date?');
    expect(hits.map((h) => h.session.id)).toEqual(['s3', 's2']);
    expect(hits[0].matchedFields).toContain('title');
    expect(hits[0].snippet.toLowerCase()).toContain('launch');
    expect(hits[0].score).toBeGreaterThan(hits[1].score);

    const titleOnly = searchSessions(sessions, 'budget');
    expect(titleOnly.map((h) => h.session.id)).toEqual(['s2']);
  });

  it('searches summary and translation, matches CJK substrings, and respects limit', () => {
    const sessions = [
      session('s1', 'Alpha', 'unrelated words', { summary: 'Action item: send invoice' }),
      session('s2', 'Beta', '我们下周一讨论预算问题', { translation: 'Next Monday we discuss the budget.' }),
      session('s3', 'Gamma', 'another summary about invoices', { summary: 'invoice follow-up' }),
    ];

    const summaryHits = searchSessions(sessions, 'invoice', { limit: 1 });
    expect(summaryHits).toHaveLength(1);
    expect(summaryHits[0].matchedFields).toContain('summary');

    const cjk = searchSessions(sessions, '预算');
    expect(cjk.map((h) => h.session.id)).toEqual(['s2']);

    const translated = searchSessions(sessions, 'budget');
    expect(translated.map((h) => h.session.id)).toEqual(['s2']);
    expect(translated[0].matchedFields).toContain('translation');
  });

  it('returns nothing for an empty query or no matches', () => {
    expect(searchSessions([session('s1', 'A', 'hello')], '   ')).toEqual([]);
    expect(searchSessions([session('s1', 'A', 'hello')], 'zebra')).toEqual([]);
  });

  it('packs ranked hits into a numbered, budgeted context block', () => {
    const sessions = [
      session('s1', 'Launch plan', 'We set the launch date to March.', {
        summary: 'Launch date decided.',
        sourceLanguage: 'en',
        targetLanguage: 'ja',
      }),
      session('s2', 'Budget review', 'Budget approved for the launch.', {
        summary: 'x'.repeat(500),
      }),
    ];
    const hits = searchSessions(sessions, 'launch budget');
    const context = buildSessionChatContext(hits, 900);
    expect(context).toContain('### [1]');
    expect(context).toContain('Date:');
    expect(context).toContain('Summary:');
    expect(context).toContain('Transcript:');
    expect(context.length).toBeLessThanOrEqual(1000);
  });
});
