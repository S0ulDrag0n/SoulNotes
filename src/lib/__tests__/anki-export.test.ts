// Vitest globals are available - no explicit imports needed
import JSZip from 'jszip';
import type { VocabularyItem, Flashcard, LanguageDeck } from '@/types/vocabulary';

// ---------------------------------------------------------------------------
// anki-export.ts had ZERO coverage. Tests open the REAL .apkg (real JSZip +
// real SQLite) and query the generated collection.anki2 — that is the only
// way to verify the format we hand to Anki. The sql.js mock exists only to
// ignore the code's CDN locateFile so the wasm loads from node_modules.
// ---------------------------------------------------------------------------

vi.mock('sql.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sql.js')>();
  return {
    ...actual,
    default: () => (actual.default as unknown as () => Promise<unknown>)(),
  };
});

type AnkiExporter = Awaited<ReturnType<typeof import('@/lib/anki-export').getAnkiExporter>>;

beforeEach(async () => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

async function freshExporter(): Promise<AnkiExporter> {
  const m = await import('@/lib/anki-export');
  return m.getAnkiExporter();
}

const deck: LanguageDeck = {
  id: 'deck-1',
  language: 'es',
  name: 'Spanish basics',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  stats: { totalWords: 2, wordsLearned: 0, dueToday: 0 },
};

function item(over: Partial<VocabularyItem> & { id: string; word: string }): VocabularyItem {
  return {
    deckId: 'deck-1',
    language: 'es',
    translation: `trans-${over.word}`,
    context: '',
    source: 'manual',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    tags: [],
    ...over,
  };
}

function card(over: Partial<Flashcard> & { id: string; vocabularyId: string }): Flashcard {
  return {
    type: 'basic',
    front: 'f',
    back: 'b',
    ease: 2.5,
    interval: 1,
    dueDate: new Date('2026-02-01T00:00:00Z'),
    reviewCount: 0,
    lapseCount: 0,
    ...over,
  };
}

async function unpack(blob: Blob) {
  const zip = await JSZip.loadAsync(blob);
  const dbFile = zip.file('collection.anki2');
  if (!dbFile) throw new Error('apkg is missing collection.anki2');

  const initSqlJs = (await import('sql.js')).default;
  const SQL = await (initSqlJs as unknown as () => Promise<any>)();
  const db = new SQL.Database(await dbFile.async('uint8array'));

  const query = (sql: string): Record<string, unknown>[] => {
    const rows = db.exec(sql);
    if (rows.length === 0) return [];
    const { columns, values } = rows[0];
    return values.map((row: unknown[]) =>
      Object.fromEntries(columns.map((c: string, i: number) => [c, row[i]]))
    );
  };

  const mediaMap = zip.file('media')
    ? (JSON.parse(await zip.file('media')!.async('string')) as Record<string, string>)
    : {};

  return { zip, db, query, mediaMap };
}

describe('AnkiExporter.exportDeck', () => {
  it('writes deck, model, notes and cards with the SRS field mapping', async () => {
    const exporter = await freshExporter();
    const items = [
      item({ id: 'i1', word: 'manzana', translation: 'apple', context: 'en el mercado', tags: ['food', 'fruit'] }),
      item({ id: 'i2', word: 'dormir', translation: 'to sleep' }),
    ];
    const cards = [
      card({ id: 'c1', vocabularyId: 'i1', reviewCount: 5, ease: 2.5, interval: 10, dueDate: new Date('2026-02-01T00:00:00Z'), lapseCount: 1 }),
      card({ id: 'c2', vocabularyId: 'i2' }), // never reviewed => new
    ];

    const blob = await exporter.exportDeck(deck, items, cards, false);
    const { query, zip, mediaMap } = await unpack(blob);

    const decks = query('SELECT id, name FROM decks');
    expect(decks).toHaveLength(1);
    expect(decks[0].name).toBe('SoulNotes::Spanish basics');
    const deckId = Number(decks[0].id);

    const models = query('SELECT id, name, flds FROM models');
    expect(models).toHaveLength(1);
    expect(models[0].name).toBe('SoulNotes Vocabulary');
    expect(JSON.parse(String(models[0].flds))).toHaveLength(5);

    const notes = query('SELECT id, mid, flds, sfld, tags FROM notes ORDER BY id');
    expect(notes).toHaveLength(2);
    // Fields joined with the 0x1f unit separator; sort field is the word.
    expect(String(notes[0].flds).split('\x1f')).toEqual(['manzana', 'apple', 'en el mercado', '', '']);
    expect(notes[0].sfld).toBe('manzana');
    expect(notes[0].tags).toBe('food fruit');
    expect(Number(notes[0].mid)).toBe(Number(models[0].id));

    const cardsRows = query('SELECT id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses FROM cards ORDER BY id');
    expect(cardsRows).toHaveLength(2);

    const reviewed = cardsRows.find(c => Number(c.nid) === Number(notes[0].id))!;
    expect(Number(reviewed.did)).toBe(deckId);
    expect(Number(reviewed.type)).toBe(2); // reviewed => Anki "review"
    expect(Number(reviewed.queue)).toBe(2);
    expect(Number(reviewed.due)).toBe(Math.floor(new Date('2026-02-01T00:00:00Z').getTime() / 86400000));
    expect(Number(reviewed.ivl)).toBe(10);
    expect(Number(reviewed.factor)).toBe(2500); // ease 2.5 -> 2500 per-mille
    expect(Number(reviewed.reps)).toBe(5);
    expect(Number(reviewed.lapses)).toBe(1);

    const fresh = cardsRows.find(c => Number(c.nid) === Number(notes[1].id))!;
    expect(Number(fresh.type)).toBe(0); // never reviewed => new
    expect(Number(fresh.due)).toBe(0);

    expect(mediaMap).toEqual({});
    expect(zip.file('0')).toBeNull();
  });

  it('skips items that have no flashcards', async () => {
    const exporter = await freshExporter();
    const blob = await exporter.exportDeck(
      deck,
      [item({ id: 'i1', word: 'uno' }), item({ id: 'i2', word: 'dos' })],
      [card({ id: 'c1', vocabularyId: 'i1' })],
      false
    );
    const { query } = await unpack(blob);
    expect(query('SELECT id FROM notes')).toHaveLength(1);
  });

  it('generates collision-free note ids for a fast bulk export', async () => {
    // The old id scheme (Date.now() + rand*10000) collided when items were
    // inserted in the same millisecond, randomly killing the export with a
    // PRIMARY KEY error. 400 items run well inside one millisecond tick.
    const exporter = await freshExporter();
    const items = Array.from({ length: 400 }, (_, i) => item({ id: `i${i}`, word: `word${i}` }));
    const cards = Array.from({ length: 400 }, (_, i) => card({ id: `c${i}`, vocabularyId: `i${i}` }));

    const blob = await exporter.exportDeck(deck, items, cards, false);
    const { query } = await unpack(blob);

    const notes = query('SELECT id FROM notes');
    expect(notes).toHaveLength(400);
    expect(new Set(notes.map(n => n.id)).size).toBe(400);
    const cardRows = query('SELECT id, nid FROM cards');
    expect(cardRows).toHaveLength(400);
    expect(new Set(cardRows.map(c => c.id)).size).toBe(400);
  });

  describe('audio handling', () => {
    // fetchAudio only calls response.blob(); a plain object keeps the media
    // Blob in jsdom's own type (an undici Response.blob() trips JSZip's
    // FileReader under vitest's jsdom environment).
    function stubFetch(handler: (url: string) => Promise<{ blob: () => Promise<Blob> }>) {
      vi.stubGlobal('fetch', vi.fn(handler));
    }

    it('embeds [sound:] fields, ships the media file and the media map', async () => {
      stubFetch(async () => ({ blob: async () => new Blob([new Uint8Array([1, 2, 3])]) }));
      const exporter = await freshExporter();

      const blob = await exporter.exportDeck(
        deck,
        [item({ id: 'i1', word: 'gato', audioUrl: 'https://host/audio/gato.mp3' })],
        [card({ id: 'c1', vocabularyId: 'i1' })],
        true
      );
      const { zip, query, mediaMap } = await unpack(blob);

      const note = query('SELECT flds FROM notes')[0];
      expect(String(note.flds).split('\x1f')[3]).toBe('[sound:gato.mp3]');
      expect(mediaMap).toEqual({ '0': 'gato.mp3' });
      expect(zip.file('0')).not.toBeNull();
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it('includeAudio=false skips both the field and the fetch', async () => {
      stubFetch(async () => ({ blob: async () => new Blob([new Uint8Array([1])]) }));
      const exporter = await freshExporter();

      const blob = await exporter.exportDeck(
        deck,
        [item({ id: 'i1', word: 'gato', audioUrl: 'https://host/audio/gato.mp3' })],
        [card({ id: 'c1', vocabularyId: 'i1' })],
        false
      );
      const { query, mediaMap } = await unpack(blob);

      expect(String(query('SELECT flds FROM notes')[0].flds).split('\x1f')[3]).toBe('');
      expect(mediaMap).toEqual({});
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('a failed audio fetch degrades to a medialess deck, not a failed export', async () => {
      stubFetch(async () => {
        throw new Error('offline');
      });
      const exporter = await freshExporter();

      const blob = await exporter.exportDeck(
        deck,
        [item({ id: 'i1', word: 'gato', audioUrl: 'https://host/audio/gato.mp3' })],
        [card({ id: 'c1', vocabularyId: 'i1' })],
        true
      );
      const { mediaMap } = await unpack(blob);
      expect(mediaMap).toEqual({});
    });

    it('does not leak media from one export into the next (singleton reuse)', async () => {
      // 2026-12-14 audit: mediaFiles accumulated on the singleton exporter,
      // so the SECOND exported .apkg shipped the FIRST deck's audio.
      stubFetch(async () => ({ blob: async () => new Blob([new Uint8Array([9])]) }));
      const exporter = await freshExporter();

      await exporter.exportDeck(
        deck,
        [item({ id: 'i1', word: 'gato', audioUrl: 'https://host/audio/gato.mp3' })],
        [card({ id: 'c1', vocabularyId: 'i1' })],
        true
      );

      const second = await exporter.exportDeck(
        { ...deck, id: 'deck-2', name: 'No audio' },
        [item({ id: 'i2', word: 'perro' })],
        [card({ id: 'c2', vocabularyId: 'i2' })],
        true
      );
      const { mediaMap } = await unpack(second);
      expect(mediaMap).toEqual({});
    });
  });
});
