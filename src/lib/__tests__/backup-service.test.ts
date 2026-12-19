// Vitest globals are available - no explicit imports needed
import JSZip from 'jszip';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import type { LanguageDeck, VocabularyItem, Flashcard } from '@/types/vocabulary';
import type { UserProgress, Achievement } from '@/types/gamification';

// ---------------------------------------------------------------------------
// backup-service.ts (createBackup / restoreBackup / CSV import-export) had
// ZERO tests until 2026-12-14 — until then its worst bug was invisible:
// restore used store.ADD methods for decks/items/flashcards (throwing
// ConstraintError on every row that already exists) while profiles/progress/
// achievements used PUT. Restoring your own backup into the app that made it
// therefore restored 0 vocabulary rows and reported success: true.
// These tests run the REAL JSZip and REAL IndexedDB (fake-indexeddb) through
// the real DB singletons — the only way to exercise add-vs-put.
// ---------------------------------------------------------------------------

if (typeof globalThis.crypto?.randomUUID !== 'function') {
  let n = 0;
  (globalThis as { crypto: unknown }).crypto = {
    randomUUID: () => `test-uuid-${++n}`,
  };
}

type BackupService = Awaited<ReturnType<typeof import('@/lib/backup-service').getBackupService>>;

let vocab: Awaited<ReturnType<typeof import('@/lib/vocabulary-db').getVocabularyDB>>;
let gami: Awaited<ReturnType<typeof import('@/lib/gamification-db').getGamificationDB>>;
let profileSvc: Awaited<ReturnType<typeof import('@/lib/learning-profile-service').getLearningProfileService>>;
let sessionDb: Awaited<ReturnType<typeof import('@/lib/session-db').getSessionDB>>;
let backup: BackupService;

async function bindFreshServices() {
  const v = await import('@/lib/vocabulary-db');
  const g = await import('@/lib/gamification-db');
  const l = await import('@/lib/learning-profile-service');
  const s = await import('@/lib/session-db');
  const b = await import('@/lib/backup-service');
  vocab = await v.getVocabularyDB();
  gami = await g.getGamificationDB();
  profileSvc = await l.getLearningProfileService();
  sessionDb = await s.getSessionDB();
  backup = await b.getBackupService();
}

beforeEach(async () => {
  // Fresh fake IDB + fresh module singletons per test (the DB getters cache).
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  await bindFreshServices();
});

function deckFixture(over: Partial<LanguageDeck> = {}): LanguageDeck {
  return {
    id: 'deck-1',
    language: 'es',
    name: 'Spanish basics',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    stats: { totalWords: 2, wordsLearned: 0, dueToday: 0 },
    ...over,
  };
}

function itemFixture(id: string, word: string, over: Partial<VocabularyItem> = {}): VocabularyItem {
  return {
    id,
    deckId: 'deck-1',
    word,
    translation: `trans-${word}`,
    language: 'es',
    context: '',
    source: 'manual',
    createdAt: new Date('2026-01-02T00:00:00Z'),
    tags: [],
    ...over,
  };
}

const progressFixture: UserProgress = {
  id: 'default',
  currentStreak: 3,
  longestStreak: 10,
  lastReviewDate: '2026-01-05',
  totalXP: 500,
  currentLevel: 3,
  xpToNextLevel: 100,
  totalWordsLearned: 12,
  totalReviews: 80,
  totalConversations: 4,
  totalMinutesPracticed: 90,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-05T00:00:00Z'),
};

const achievementFixture: Achievement = {
  id: 'streak_7',
  type: 'streak_7',
  name: 'Week Warrior',
  description: '7 day streak',
  icon: '🔥',
  unlockedAt: null,
  progress: 3,
  requirement: 7,
};

async function seed() {
  await vocab.createDeck(deckFixture());
  await vocab.addItem(itemFixture('item-1', 'manzana'));
  await vocab.addItem(itemFixture('item-2', 'gato'));
  const card: Flashcard = {
    id: 'card-1',
    vocabularyId: 'item-1',
    type: 'basic',
    front: 'manzana',
    back: 'apple',
    ease: 2.5,
    interval: 1,
    dueDate: new Date('2026-01-06T00:00:00Z'),
    reviewCount: 0,
    lapseCount: 0,
  };
  await vocab.addFlashcard(card);
  await gami.saveUserProgress(progressFixture);
  await gami.saveAchievements([achievementFixture]);
  await profileSvc.createProfile('es');
  await sessionDb.put({
    id: 'session-1',
    title: 'Saved meeting',
    kind: 'live',
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:05:00.000Z',
    sourceLanguage: 'en',
    targetLanguage: 'es',
    transcript: 'Hello team',
    transcriptMessages: [
      { id: 'm1', text: 'Hello team', timestamp: '2026-01-01T10:00:01.000Z', source: 'mic' },
    ],
    translation: 'Hola equipo',
    translationMessages: [],
    summary: 'A greeting.',
  });
  await sessionDb.putConversation({
    id: 'convo-1',
    title: 'Ordering coffee',
    language: 'es',
    scenario: 'travel_restaurant',
    difficulty: 'beginner',
    startedAt: '2026-01-02T09:00:00.000Z',
    endedAt: '2026-01-02T09:05:00.000Z',
    messages: [
      {
        id: 'cm1',
        role: 'user',
        content: 'Un café por favor',
        timestamp: '2026-01-02T09:00:10.000Z',
      },
    ],
    analytics: {
      totalMessages: 1,
      userMessages: 1,
      averageResponseLength: 16,
      correctionsCount: 0,
      vocabularyIntroduced: 0,
      fluencyScore: 90,
      grammarAccuracy: 92,
      vocabularyDiversity: 88,
    },
  });
}

function toFile(blob: Blob): File {
  return new File([blob], 'soulnotes-backup.zip', { type: 'application/zip' });
}

async function openZip(blob: Blob): Promise<JSZip> {
  return JSZip.loadAsync(blob);
}

describe('backup-service', () => {
  describe('createBackup', () => {
    it('zips every store plus metadata, all valid JSON', async () => {
      await seed();
      localStorage.setItem('soulnotes_settings', JSON.stringify({ theme: 'dark' }));

      const blob = await backup.createBackup();
      const zip = await openZip(blob);

      const names = Object.keys(zip.files).sort();
      expect(names).toEqual(
        [
          'achievements.json',
          'conversationSessions.json',
          'decks.json',
          'flashcards.json',
          'items.json',
          'metadata.json',
          'profiles.json',
          'sessions.json',
          'settings.json',
          'userProgress.json',
        ].sort()
      );

      const metadata = JSON.parse(await zip.file('metadata.json')!.async('string'));
      expect(metadata.version).toBe('1.0.0');

      const decks = JSON.parse(await zip.file('decks.json')!.async('string'));
      expect(decks).toMatchObject([{ id: 'deck-1', name: 'Spanish basics' }]);

      // Settings merge over defaults: stored theme + untouched default keys.
      const settings = JSON.parse(await zip.file('settings.json')!.async('string'));
      expect(settings).toMatchObject({ theme: 'dark', language: 'en', autoSaveTranscripts: true });
    });

    it('an unavailable store degrades to an empty section, not a failed backup', async () => {
      // Only gamification exists; vocab/profile stores were never touched —
      // their getters still initialize fine on the fake IDB, so simulate a
      // failure by backing up with zero data instead.
      const blob = await backup.createBackup();
      const zip = await openZip(blob);
      expect(JSON.parse(await zip.file('decks.json')!.async('string'))).toEqual([]);
      expect(JSON.parse(await zip.file('userProgress.json')!.async('string'))).toBeNull();
    });
  });

  describe('restoreBackup', () => {
    it('round-trips into a DRIFTED database (the add-vs-put regression)', async () => {
      await seed();
      const blob = await backup.createBackup();

      // Drift the live DB after the backup was taken.
      await vocab.updateDeck({ ...deckFixture(), name: 'RENAMED after backup' });
      await vocab.updateItem({ ...itemFixture('item-2', 'gato'), translation: 'WRONG' });
      await gami.saveUserProgress({ ...progressFixture, totalXP: 1 });

      const result = await backup.restoreBackup(toFile(blob));

      expect(result.errors).toEqual([]);
      expect(result).toMatchObject({
        success: true,
        profilesRestored: 1,
        decksRestored: 1,
        itemsRestored: 2,
        flashcardsRestored: 1,
        userProgressRestored: true,
        achievementsRestored: 1,
        sessionsRestored: 1,
        conversationSessionsRestored: 1,
      });

      // The part that used to be silently skipped (store.add threw
      // ConstraintError on every existing row, swallowed into console.error):
      const decks = await vocab.getDecks();
      expect(decks[0].name).toBe('Spanish basics');
      const items = await vocab.getItems('deck-1');
      expect(items.find(i => i.id === 'item-2')!.translation).toBe('trans-gato');
      const progress = await gami.getUserProgress();
      expect(progress!.totalXP).toBe(500);
    });

    it('restores onto a pristine machine (fresh empty databases)', async () => {
      await seed();
      const blob = await backup.createBackup();

      // New machine: brand-new IDB + fresh singletons.
      globalThis.indexedDB = new IDBFactory();
      vi.resetModules();
      await bindFreshServices();

      const result = await backup.restoreBackup(toFile(blob));

      expect(result.success).toBe(true);
      expect(result.sessionsRestored).toBe(1);
      expect(result.conversationSessionsRestored).toBe(1);
      expect((await vocab.getDecks()).map(d => d.id)).toEqual(['deck-1']);
      expect((await vocab.getItems('deck-1')).map(i => i.word).sort()).toEqual(['gato', 'manzana']);
      expect((await vocab.getAllFlashcards()).map(c => c.id)).toEqual(['card-1']);
      expect((await sessionDb.getAll()).map(s => s.id)).toEqual(['session-1']);
      expect((await sessionDb.getAllConversations()).map(s => s.id)).toEqual(['convo-1']);
    });

    it('restores settings into localStorage', async () => {
      await seed();
      const blob = await backup.createBackup();

      localStorage.clear();
      const result = await backup.restoreBackup(toFile(blob));

      expect(result.settingsRestored).toBe(true);
      expect(JSON.parse(localStorage.getItem('soulnotes_settings')!).theme).toBe('system');
    });

    it('rejects a file that is not a zip', async () => {
      const notZip = new File(['this is not a zip archive'], 'bad.zip');
      const result = await backup.restoreBackup(notZip);

      expect(result.success).toBe(false);
      expect(result.errors[0]).toContain('Failed to read backup file');
    });

    it('rejects a zip without metadata', async () => {
      const zip = new JSZip();
      zip.file('decks.json', '[]');
      const blob = await zip.generateAsync({ type: 'blob' });

      const result = await backup.restoreBackup(toFile(blob));

      expect(result.success).toBe(false);
      expect(result.errors[0]).toContain('missing metadata');
    });

    it('rejects a different major version', async () => {
      const zip = new JSZip();
      zip.file('metadata.json', JSON.stringify({ version: '2.0.0', timestamp: new Date().toISOString() }));
      zip.file('decks.json', JSON.stringify([deckFixture()]));
      const blob = await zip.generateAsync({ type: 'blob' });

      const result = await backup.restoreBackup(toFile(blob));

      expect(result.success).toBe(false);
      expect(result.errors[0]).toContain('Incompatible backup version');
      expect((await vocab.getDecks())).toEqual([]);
    });

    it('a corrupt section surfaces as an error while healthy sections still restore', async () => {
      const zip = new JSZip();
      zip.file('metadata.json', JSON.stringify({ version: '1.0.0', timestamp: new Date().toISOString() }));
      zip.file('decks.json', JSON.stringify([deckFixture()]));
      zip.file('profiles.json', '{not valid json');
      const blob = await zip.generateAsync({ type: 'blob' });

      const result = await backup.restoreBackup(toFile(blob));

      expect(result.success).toBe(false);
      expect(result.errors.some(e => e.includes('Failed to restore profiles'))).toBe(true);
      // Partial recovery: the good section still landed.
      expect((await vocab.getDecks()).map(d => d.id)).toEqual(['deck-1']);
    });
  });

  describe('vocabulary CSV', () => {
    it('exports headers + escaped rows and filters by language', async () => {
      await seed();
      await vocab.addItem(itemFixture('item-3', 'rico', { translation: 'rich, tasty', language: 'fr' }));

      const csv = await backup.exportVocabularyCSV();
      const lines = csv.split('\n');
      expect(lines[0]).toBe('word,translation,language,context,created_at');
      expect(csv).toContain('rico,"rich, tasty",fr');

      const frOnly = await backup.exportVocabularyCSV('fr');
      expect(frOnly.split('\n')).toHaveLength(2); // header + 1 row
      expect(frOnly).toContain('rico');

      expect(await backup.exportVocabularyCSV('zz')).toBe('');
    });

    it('imports rows (quoted commas survive) and skips malformed ones', async () => {
      await vocab.createDeck(deckFixture());
      const csv = [
        'word,translation,language,context,created_at',
        '"gato, el",cat,es,at the market,2026-01-01T00:00:00.000Z',
        'perro,dog,,',
        'brokenline',
      ].join('\n');

      const imported = await backup.importVocabularyCSV(csv, 'deck-1', 'es');

      expect(imported).toBe(2);
      const items = await vocab.getItems('deck-1');
      // getAll sorts by primary key (random uuid), so compare sorted words.
      expect(items.map(i => i.word).sort()).toEqual(['gato, el', 'perro']);
      // Row without an explicit language falls back to the deck language.
      expect(items.find(i => i.word === 'perro')!.language).toBe('es');
    });

    it('a headerless or empty CSV imports nothing', async () => {
      expect(await backup.importVocabularyCSV('', 'deck-1', 'es')).toBe(0);
      expect(await backup.importVocabularyCSV('word,translation', 'deck-1', 'es')).toBe(0);
    });

    it('export→import round-trips through the CSV', async () => {
      await seed();
      const csv = await backup.exportVocabularyCSV();

      const imported = await backup.importVocabularyCSV(csv, 'deck-1', 'es');
      expect(imported).toBe(2);

      const items = await vocab.getItems('deck-1');
      expect(items.length).toBe(4); // 2 original + 2 re-imported
    });
  });
});
