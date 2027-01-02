// Vitest globals are available - no explicit imports needed
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';

type SessionDbModule = typeof import('../session-db');

async function freshModule(): Promise<SessionDbModule> {
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  return import('../session-db');
}

describe('session-db', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('builds a record from a snapshot, excluding streaming partials', async () => {
    const { buildSessionRecord } = await freshModule();
    const record = buildSessionRecord({
      id: 'session-1',
      kind: 'live',
      sourceLanguage: 'zh-CN',
      targetLanguage: 'en',
      transcript: '你好 world',
      transcriptMessages: [
        { id: 'm1', text: '你好', timestamp: new Date('2026-01-01T10:00:00Z'), source: 'mic' },
        { id: 'streaming-1', text: 'partial', timestamp: new Date(), isStreaming: true },
        { id: 'm2', text: ' world ', timestamp: new Date('2026-01-01T10:00:02Z'), source: 'system' },
      ],
      translation: 'Hello world',
      translationMessages: [
        { id: 't1', text: 'Hello', timestamp: new Date('2026-01-01T10:00:03Z') },
        { id: 'translating-1', text: 'stream', timestamp: new Date() },
      ],
      summary: '  Summary text  ',
    });

    expect(record.title).toBe('你好');
    expect(record.transcriptMessages).toHaveLength(2);
    expect(record.transcriptMessages.map((m) => m.source)).toEqual(['mic', 'system']);
    expect(record.transcriptMessages[0].timestamp).toBe('2026-01-01T10:00:00.000Z');
    expect(record.translationMessages).toEqual([
      { id: 't1', text: 'Hello', timestamp: '2026-01-01T10:00:03.000Z' },
    ]);
    expect(record.summary).toBe('Summary text');
  });

  it('preserves createdAt and truncates long titles on update', async () => {
    const { buildSessionRecord } = await freshModule();
    const existing = {
      id: 'session-1',
      title: 'Old',
      kind: 'live' as const,
      createdAt: '2026-01-01T09:00:00.000Z',
      updatedAt: '2026-01-01T09:00:00.000Z',
      sourceLanguage: 'en',
      targetLanguage: 'es',
      transcript: 'Old text',
      transcriptMessages: [],
      translation: '',
      translationMessages: [],
      summary: '',
    };
    const long = 'a very long transcript line '.repeat(10);
    const record = buildSessionRecord(
      {
        id: 'session-1',
        kind: 'live',
        sourceLanguage: 'en',
        targetLanguage: 'es',
        transcript: long,
        transcriptMessages: [],
        translation: '',
        translationMessages: [],
        summary: '',
      },
      existing,
    );
    expect(record.createdAt).toBe(existing.createdAt);
    expect(record.updatedAt).not.toBe(existing.createdAt);
    expect(record.title.length).toBeLessThanOrEqual(64);
    expect(record.title.endsWith('…')).toBe(true);
  });

  it('persists, lists newest-first, updates, and deletes sessions', async () => {
    const { getSessionDB, buildSessionRecord } = await freshModule();
    const db = await getSessionDB();
    const older = buildSessionRecord({
      id: 'old',
      kind: 'live',
      sourceLanguage: 'en',
      targetLanguage: 'ja',
      transcript: 'older session',
      transcriptMessages: [],
      translation: '',
      translationMessages: [],
      summary: '',
    });
    const newer = buildSessionRecord({
      id: 'new',
      kind: 'file',
      sourceLanguage: 'en',
      targetLanguage: 'ja',
      transcript: 'newer session',
      transcriptMessages: [],
      translation: 'translated',
      translationMessages: [],
      summary: 'summarized',
    });
    await db.put({ ...older, createdAt: '2026-01-01T10:00:00.000Z' });
    await db.put({ ...newer, createdAt: '2026-01-02T10:00:00.000Z' });

    expect((await db.getAll()).map((s) => s.id)).toEqual(['new', 'old']);
    expect((await db.get('new'))?.summary).toBe('summarized');

    await db.put({ ...newer, summary: 'updated summary' });
    expect((await db.get('new'))?.summary).toBe('updated summary');

    await db.delete('old');
    expect((await db.getAll()).map((s) => s.id)).toEqual(['new']);

    await db.clear();
    expect(await db.getAll()).toEqual([]);
  });

  it('builds and stores AI conversation partner sessions', async () => {
    const { getSessionDB, buildConversationSessionRecord } = await freshModule();
    const record = buildConversationSessionRecord({
      id: 'convo-1',
      language: 'es',
      scenario: 'travel_restaurant',
      difficulty: 'beginner',
      startedAt: new Date('2026-01-02T09:00:00Z'),
      endedAt: new Date('2026-01-02T09:05:00Z'),
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: '  Un café por favor  ',
          timestamp: new Date('2026-01-02T09:00:10Z'),
        },
        {
          id: 'm2',
          role: 'assistant',
          content: 'Claro',
          timestamp: new Date('2026-01-02T09:00:20Z'),
          corrections: [
            { type: 'grammar', original: 'a', corrected: 'b', explanation: 'x', severity: 'minor' },
          ],
        },
      ],
      analytics: {
        totalMessages: 2,
        userMessages: 1,
        averageResponseLength: 5,
        correctionsCount: 1,
        vocabularyIntroduced: 1,
        fluencyScore: 80,
        grammarAccuracy: 81,
        vocabularyDiversity: 82,
      },
    });
    expect(record.title).toBe('Un café por favor');
    expect(record.messages[0].timestamp).toBe('2026-01-02T09:00:10.000Z');
    expect(record.messages[1].corrections).toHaveLength(1);

    const db = await getSessionDB();
    await db.putConversation({ ...record, startedAt: '2026-01-01T00:00:00.000Z' });
    await db.putConversation({ ...record, id: 'convo-2', startedAt: '2026-01-03T00:00:00.000Z' });
    expect((await db.getAllConversations()).map((s) => s.id)).toEqual(['convo-2', 'convo-1']);
    await db.deleteConversation('convo-2');
    expect((await db.getAllConversations()).map((s) => s.id)).toEqual(['convo-1']);
    await db.clearConversations();
    expect(await db.getAllConversations()).toEqual([]);
  });

  it('saves and restores speaker tags with a label snapshot', async () => {
    const { buildSessionRecord, sessionMessagesToLive } = await freshModule();
    const record = buildSessionRecord(
      {
        id: 's-spk',
        kind: 'live',
        sourceLanguage: 'en',
        targetLanguage: 'en',
        transcript: 'who said this',
        transcriptMessages: [
          {
            id: 'm1',
            text: 'who said this',
            timestamp: new Date('2026-12-30T10:00:01Z'),
            source: 'mic',
            speakerId: 'voice-1',
            speakerScore: 0.91,
          },
          { id: 'm2', text: 'not sure', timestamp: new Date('2026-12-30T10:00:02Z'), speakerId: 'voice-2', speakerUncertain: true },
        ],
        translation: '',
        translationMessages: [],
        summary: '',
      },
      null,
      (id) => (id === 'voice-1' ? 'Alice' : id === 'voice-2' ? 'Speaker B' : null),
    );
    expect(record.transcriptMessages[0]).toMatchObject({ speakerId: 'voice-1', speakerName: 'Alice', speakerScore: 0.91 });
    expect(record.transcriptMessages[0].speakerUncertain).toBeUndefined();
    expect(record.transcriptMessages[1]).toMatchObject({
      speakerId: 'voice-2',
      speakerName: 'Speaker B',
      speakerUncertain: true,
    });

    const live = sessionMessagesToLive(record);
    expect(live[0]).toMatchObject({ speakerId: 'voice-1', speakerName: 'Alice', source: 'mic', isStreaming: false });
    expect(live[1]).toMatchObject({ speakerId: 'voice-2', speakerUncertain: true });
  });

  it('loads a text-only session (no saved messages) as a single transcript line', async () => {
    const { sessionMessagesToLive } = await freshModule();
    const live = sessionMessagesToLive({
      id: 'legacy',
      title: 'Legacy',
      kind: 'live',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      sourceLanguage: 'en',
      targetLanguage: 'en',
      transcript: '  older transcript text  ',
      transcriptMessages: [],
      translation: '',
      translationMessages: [],
      summary: '',
    });
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({
      text: 'older transcript text',
      isStreaming: false,
    });
    expect(live[0].source).toBeUndefined();
  });

  it('keeps label-only speakers (imported transcripts) across save and load', async () => {
    const { buildSessionRecord, sessionMessagesToLive } = await freshModule();
    const record = buildSessionRecord({
      id: 's-import',
      kind: 'transcript',
      sourceLanguage: 'en',
      targetLanguage: 'en',
      transcript: 'Hello there',
      transcriptMessages: [
        {
          id: 'm1',
          text: 'Hello there',
          timestamp: new Date('2026-12-30T10:00:01Z'),
          source: 'file',
          speakerName: 'Ada',
        },
      ],
      translation: '',
      translationMessages: [],
      summary: '',
    });
    expect(record.transcriptMessages[0]).toMatchObject({ speakerName: 'Ada', source: 'file' });
    expect(record.transcriptMessages[0].speakerId).toBeUndefined();
    const live = sessionMessagesToLive(record);
    expect(live[0]).toMatchObject({ speakerName: 'Ada', source: 'file' });
  });

  it('names an empty transcript session "Imported transcript"', async () => {
    const { buildSessionRecord } = await freshModule();
    const record = buildSessionRecord({
      id: 's-empty',
      kind: 'transcript',
      sourceLanguage: 'en',
      targetLanguage: 'en',
      transcript: '',
      transcriptMessages: [],
      translation: '',
      translationMessages: [],
      summary: '',
    });
    expect(record.title).toBe('Imported transcript');
  });

  it('converts saved messages back to live Date-backed messages', async () => {
    const { sessionMessagesToLive } = await freshModule();
    const live = sessionMessagesToLive({
      id: 's1',
      title: 't',
      kind: 'file',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      sourceLanguage: 'en',
      targetLanguage: 'es',
      transcript: 'hi',
      transcriptMessages: [
        { id: 'm1', text: 'hi', timestamp: '2026-01-01T10:00:00Z', source: 'file' },
      ],
      translation: '',
      translationMessages: [],
      summary: '',
    });
    expect(live).toHaveLength(1);
    expect(live[0].timestamp).toBeInstanceOf(Date);
    expect(live[0].source).toBe('file');
    expect(live[0].isStreaming).toBe(false);
  });
});
