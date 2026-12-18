// Vitest globals are available - no explicit imports needed
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { LearningProfileService, getLearningProfileService } from '../learning-profile-service';
import type { PracticeResult } from '@/types/learning-profile';

// ---------------------------------------------------------------------------
// learning-profile-service.ts is the dashboard's brain (profiles, weakness
// tracking, weekly rollups) and had ZERO test coverage until 2026-12-14.
// These run against fake-indexeddb (a real IDB implementation, including
// transaction commit ordering) — deliberately NOT the hand-rolled mocks the
// other DB suites use, because half the value here is the transaction
// semantics around endPracticeSession's multi-store writes.
// ---------------------------------------------------------------------------

// jsdom has no crypto.randomUUID; the service uses it for ids.
if (typeof globalThis.crypto?.randomUUID !== 'function') {
  let n = 0;
  (globalThis as { crypto: unknown }).crypto = {
    randomUUID: () => `test-uuid-${++n}`,
  };
}

const DB_NAME = 'soulnotes-learning-profiles';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function countStore(db: IDBDatabase, name: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(name, 'readonly').objectStore(name).count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function result(
  item: string,
  type: PracticeResult['type'],
  correct: boolean
): PracticeResult {
  return { item, type, correct, responseTime: 500, difficulty: 'medium' };
}

let service: LearningProfileService;

beforeEach(async () => {
  // Fresh factory per test: every DB starts empty, no cross-test bleed.
  globalThis.indexedDB = new IDBFactory();
  service = new LearningProfileService();
  await service.init();
});

describe('LearningProfileService', () => {
  describe('initialization', () => {
    it('rejects reads made before init() with a clear error', async () => {
      const cold = new LearningProfileService();
      await expect(cold.getProfile('en')).rejects.toThrow('Database not initialized');
    });

    it('getLearningProfileService returns the same instance twice', async () => {
      const a = await getLearningProfileService();
      const b = await getLearningProfileService();
      expect(a).toBe(b);
    });
  });

  describe('profile CRUD', () => {
    it('createProfile seeds neutral scores and round-trips by language and id', async () => {
      const created = await service.createProfile('es');

      expect(created).toMatchObject({
        language: 'es',
        overallScore: 100,
        grammarScore: 100,
        vocabularyScore: 100,
        pronunciationScore: 100,
        fluencyScore: 100,
        sessionsCompleted: 0,
        totalPracticeMinutes: 0,
        wordsLearned: 0,
        wordsMastered: 0,
      });

      const byLanguage = await service.getProfile('es');
      expect(byLanguage?.id).toBe(created.id);
      expect((await service.getProfileById(created.id))?.language).toBe('es');
      expect(await service.getProfile('fr')).toBeNull();
    });

    it('getAllProfiles lists every language; updateProfile persists changes', async () => {
      await service.createProfile('es');
      await service.createProfile('ja');
      expect((await service.getAllProfiles()).map(p => p.language).sort()).toEqual(['es', 'ja']);

      const es = (await service.getProfile('es'))!;
      es.confidenceAreas = ['greetings'];
      await service.updateProfile(es);

      const reread = (await service.getProfile('es'))!;
      expect(reread.confidenceAreas).toEqual(['greetings']);
      expect(reread.updatedAt.getTime()).toBeGreaterThanOrEqual(es.createdAt.getTime());
    });

    it('deleteProfile cascades to practiceSessions and weeklyProgress rows', async () => {
      const profile = await service.createProfile('es');
      const session = await service.createPracticeSession('es', 'mixed');
      await service.endPracticeSession(session.id, [result('ser', 'grammar', true)]);

      const db = await openDb();
      expect(await countStore(db, 'practiceSessions')).toBe(1);
      expect(await countStore(db, 'weeklyProgress')).toBe(1);

      await service.deleteProfile(profile.id);

      expect(await service.getAllProfiles()).toEqual([]);
      expect(await service.getPracticeSessions(profile.id)).toEqual([]);
      const db2 = await openDb();
      expect(await countStore(db2, 'practiceSessions')).toBe(0);
      expect(await countStore(db2, 'weeklyProgress')).toBe(0);
    });
  });

  describe('grammar weaknesses', () => {
    it('recordGrammarError creates the profile and a -100 weakness, dragging scores', async () => {
      await service.recordGrammarError('es', 'Subjunctive', 'verb_conjugation', 'Ojalá sea...');

      const profile = (await service.getProfile('es'))!;
      expect(profile.grammarWeaknesses).toMatchObject([
        { pattern: 'Subjunctive', category: 'verb_conjugation', errorCount: 1, improvement: -100 },
      ]);
      expect(profile.grammarScore).toBe(0);
      expect(profile.overallScore).toBe(75); // (0 + 100 + 100 + 100) / 4
    });

    it('repeat errors on the same pattern (case-insensitive) count once and cap examples at 5', async () => {
      for (let i = 0; i < 7; i++) {
        await service.recordGrammarError('es', 'SUBJUNCTIVE', 'verb_conjugation', `example ${i}`);
      }

      const profile = (await service.getProfile('es'))!;
      expect(profile.grammarWeaknesses).toHaveLength(1);
      expect(profile.grammarWeaknesses[0].errorCount).toBe(7);
      expect(profile.grammarWeaknesses[0].examples).toHaveLength(5);
      expect(profile.grammarWeaknesses[0].examples.at(-1)).toBe('example 6');
    });

    it('recordGrammarCorrect counts progress and drops the weakness once mastered', async () => {
      await service.recordGrammarError('es', 'articles', 'article_usage', 'el agua...');
      await service.recordGrammarError('es', 'articles', 'article_usage', 'el mapa...');
      expect((await service.getProfile('es'))!.grammarWeaknesses[0].errorCount).toBe(2);

      for (let i = 0; i < 9; i++) {
        await service.recordGrammarCorrect('es', 'ARTICLES');
      }
      // 10th correct: 10+ correct AND error rate 2/12 < 20% => mastered.
      await service.recordGrammarCorrect('es', 'articles');

      const profile = (await service.getProfile('es'))!;
      expect(profile.grammarWeaknesses).toEqual([]);
      expect(profile.grammarScore).toBe(100);
    });

    it('recordGrammarCorrect on an unknown language is a no-op, not a crash', async () => {
      await service.recordGrammarCorrect('zz', 'anything');
      expect(await service.getAllProfiles()).toEqual([]);
    });
  });

  describe('endPracticeSession', () => {
    it('credits grammar corrections AND session counters on the same profile row', async () => {
      // 2026-12-14 audit regression: the profile was saved AFTER
      // recordGrammarCorrect() reloaded it, so the grammar credit was
      // silently overwritten (lost update).
      await service.recordGrammarError('es', 'subjunctive', 'verb_conjugation', 'x');
      const session = await service.createPracticeSession('es', 'mixed');
      await service.updatePracticeSession({
        ...session,
        startedAt: new Date(Date.now() - 10 * 60_000),
      });

      const ended = await service.endPracticeSession(session.id, [
        result('subjunctive', 'grammar', true),
        result('pretérito', 'grammar', false),
      ]);

      expect(ended.overallScore).toBe(50);
      expect(ended.endedAt).not.toBeNull();

      const profile = (await service.getProfile('es'))!;
      expect(profile.sessionsCompleted).toBe(1);
      expect(profile.totalPracticeMinutes).toBe(10);
      expect(profile.lastPracticeAt).not.toBeNull();
      // The part that used to vanish:
      expect(profile.grammarWeaknesses[0].correctCount).toBe(1);
    });

    it('rejects an unknown session id', async () => {
      await expect(service.endPracticeSession('nope', [])).rejects.toThrow('Session not found');
    });

    it('createPracticeSession auto-creates the profile for a new language', async () => {
      const session = await service.createPracticeSession('ko', 'vocabulary_focus');
      const profile = await service.getProfile('ko');
      expect(profile).not.toBeNull();
      expect(session.profileId).toBe(profile!.id);
    });

    it('scores an all-wrong session as 0 without touching grammar weaknesses', async () => {
      const session = await service.createPracticeSession('es', 'mixed');
      const ended = await service.endPracticeSession(session.id, [
        result('verbs', 'grammar', false),
      ]);
      expect(ended.overallScore).toBe(0);
      const profile = (await service.getProfile('es'))!;
      expect(profile.grammarWeaknesses).toEqual([]);
    });
  });

  describe('practice session history', () => {
    it('getPracticeSessions returns newest-first with a limit', async () => {
      const s1 = await service.createPracticeSession('es', 'mixed');
      const s2 = await service.createPracticeSession('es', 'mixed');
      const s3 = await service.createPracticeSession('es', 'mixed');
      // Force a deterministic chronology.
      const ago = (h: number) => new Date(Date.now() - h * 3_600_000);
      await service.updatePracticeSession({ ...s1, startedAt: ago(3) });
      await service.updatePracticeSession({ ...s2, startedAt: ago(2) });
      await service.updatePracticeSession({ ...s3, startedAt: ago(1) });

      const all = await service.getPracticeSessions(s1.profileId);
      expect(all.map(s => s.id)).toEqual([s3.id, s2.id, s1.id]);
      expect((await service.getPracticeSessions(s1.profileId, 2)).map(s => s.id)).toEqual([
        s3.id,
        s2.id,
      ]);
    });
  });

  describe('vocabulary gaps', () => {
    it('escalates priority with repeated encounters and penalizes the score', async () => {
      for (let i = 0; i < 3; i++) {
        await service.recordVocabularyGap('es', 'manzana', 'apple', 'market');
      }
      await service.recordVocabularyGap('es', 'perro', 'dog', 'park');
      await service.recordVocabularyGap('es', 'gato', 'cat', 'street');

      const profile = (await service.getProfile('es'))!;
      const byWord = Object.fromEntries(profile.vocabularyGaps.map(g => [g.word, g]));
      expect(byWord.manzana).toMatchObject({ encounterCount: 3, priority: 'high' });
      expect(byWord.perro).toMatchObject({ encounterCount: 1, priority: 'medium' });

      // 1 high (-5) + 2 medium (-2 each) => 100 - 9 = 91.
      expect(profile.vocabularyScore).toBe(91);
    });

    it('markVocabularyLearned / markVocabularyMastered remove the gap and count the word', async () => {
      await service.recordVocabularyGap('es', 'casa', 'house', 'tour');
      await service.recordVocabularyGap('es', 'noche', 'night', 'song');

      await service.markVocabularyLearned('es', 'CASA');
      await service.markVocabularyMastered('es', 'noche');

      const profile = (await service.getProfile('es'))!;
      expect(profile.vocabularyGaps).toEqual([]);
      expect(profile.wordsLearned).toBe(1);
      expect(profile.wordsMastered).toBe(1);
      expect(profile.vocabularyScore).toBe(100);
    });

    it('marking a word never gapped changes nothing countable', async () => {
      await service.createProfile('es');
      await service.markVocabularyLearned('es', 'ghost');
      const profile = (await service.getProfile('es'))!;
      expect(profile.wordsLearned).toBe(0);
    });
  });

  describe('pronunciation issues', () => {
    it('groups by sound, counts issues, caps word examples at 10', async () => {
      for (let i = 0; i < 12; i++) {
        await service.recordPronunciationIssue('es', 'ɾ', `word${i}`);
      }

      const profile = (await service.getProfile('es'))!;
      expect(profile.pronunciationIssues).toHaveLength(1);
      expect(profile.pronunciationIssues[0]).toMatchObject({
        sound: 'ɾ',
        issueCount: 12,
        improvement: -100,
      });
      expect(profile.pronunciationIssues[0].wordExamples).toHaveLength(10);
      expect(profile.pronunciationScore).toBe(0);
    });
  });

  describe('practice recommendations', () => {
    it('returns empty sections for an unknown language', async () => {
      expect(await service.getPracticeRecommendations('zz')).toEqual({
        grammar: [],
        vocabulary: [],
        pronunciation: [],
      });
    });

    it('orders grammar worst-first (cap 5) and vocabulary by priority (cap 10)', async () => {
      // Six hopeless weaknesses (-100 each) plus one recovering weakness.
      for (const p of ['a', 'b', 'c', 'd', 'e', 'f']) {
        await service.recordGrammarError('es', p, 'other', 'x');
      }
      await service.recordGrammarError('es', 'recovering', 'other', 'x');
      for (let i = 0; i < 5; i++) await service.recordGrammarCorrect('es', 'recovering');

      // Three high-priority words, two medium ones.
      for (const w of ['hi1', 'hi2', 'hi3']) {
        for (let i = 0; i < 3; i++) await service.recordVocabularyGap('es', w, 't', 'c');
      }
      await service.recordVocabularyGap('es', 'med1', 't', 'c');
      await service.recordVocabularyGap('es', 'med2', 't', 'c');

      const recs = await service.getPracticeRecommendations('es');

      expect(recs.grammar).toHaveLength(5);
      expect(recs.grammar.map(g => g.pattern)).not.toContain('recovering');
      expect(recs.vocabulary.map(v => v.word)).toEqual(['hi1', 'hi2', 'hi3', 'med1', 'med2']);
    });
  });

  describe('weekly progress', () => {
    it('aggregates sessions of the same week and is readable immediately after', async () => {
      const profile = await service.createProfile('es');

      const s1 = await service.createPracticeSession('es', 'mixed');
      await service.updatePracticeSession({
        ...s1,
        startedAt: new Date(Date.now() - 10 * 60_000),
      });
      await service.endPracticeSession(s1.id, [
        result('v1', 'vocabulary', true),
        result('v2', 'vocabulary', false),
      ]); // score 50, 2 vocab reviewed

      const s2 = await service.createPracticeSession('es', 'vocabulary_focus');
      await service.updatePracticeSession({
        ...s2,
        startedAt: new Date(Date.now() - 10 * 60_000),
      });
      await service.endPracticeSession(s2.id, [
        result('v3', 'vocabulary', true),
        result('v4', 'vocabulary', true),
      ]); // score 100

      // Readable RIGHT after the call: updateWeeklyProgress used to resolve
      // before its put committed, so this read could miss the row.
      const weeks = await service.getWeeklyProgress('es');
      expect(weeks).toHaveLength(1);
      expect(weeks[0]).toMatchObject({
        profileId: profile.id,
        sessionsCompleted: 2,
        totalMinutes: 20,
        wordsReviewed: 4,
        averageScore: 75, // (50 + 100) / 2
      });
      expect(new Date(weeks[0].weekStart).getDay()).toBe(0); // week keyed to Sunday
    });

    it("computes week-over-week improvement against the previous week's score snapshot", async () => {
      // Only Date is faked — fake-indexeddb's async scheduling stays real.
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        // Week 1 (week of Sun Jun 7): one medium vocab gap -> vocabularyScore 98.
        vi.setSystemTime(new Date(2026, 5, 10, 12, 0));
        await service.createProfile('es');
        await service.recordVocabularyGap('es', 'casa', 'house', '');
        const s1 = await service.createPracticeSession('es', 'mixed');
        await service.endPracticeSession(s1.id, []);

        let weeks = await service.getWeeklyProgress('es');
        expect(weeks).toHaveLength(1);
        // First week: no previous baseline -> zeros (never a fabricated delta).
        expect(weeks[0].improvement).toEqual({ grammar: 0, vocabulary: 0, pronunciation: 0, fluency: 0 });
        expect(weeks[0].scores).toMatchObject({ vocabulary: 98, grammar: 100 });

        // Week 2 (week of Sun Jun 14): grammar error (100 -> 0) + second vocab gap (98 -> 96).
        vi.setSystemTime(new Date(2026, 5, 17, 12, 0));
        await service.recordGrammarError('es', 'articles', 'article_usage', 'un libro');
        await service.recordVocabularyGap('es', 'perro', 'dog', '');
        const s2 = await service.createPracticeSession('es', 'mixed');
        await service.endPracticeSession(s2.id, []);

        weeks = await service.getWeeklyProgress('es');
        expect(weeks).toHaveLength(2); // newest first
        // The dashboard's "Week-over-Week Improvement" block reads this.
        expect(weeks[0].improvement).toEqual({
          grammar: -100, // 0 - 100
          vocabulary: -2, // 96 - 98
          pronunciation: 0,
          fluency: 0,
        });
        // The baseline week itself is not rewritten by a later week.
        expect(weeks[1].improvement).toEqual({ grammar: 0, vocabulary: 0, pronunciation: 0, fluency: 0 });
      } finally {
        vi.useRealTimers();
      }
    });

    it('returns nothing for a language without profile', async () => {
      expect(await service.getWeeklyProgress('zz')).toEqual([]);
    });
  });
});
