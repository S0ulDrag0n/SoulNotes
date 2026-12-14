// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import { useAnkiExport } from '../useAnkiExport';
import type { LanguageDeck } from '@/types/vocabulary';

// ---------------------------------------------------------------------------
// useAnkiExport is the Settings/Vocabulary "download .apkg" button: gather
// items + per-item cards, hand them to the exporter, and drive the
// blob-download + sanitized filename through a synthetic <a> click.
// Untested until 2026-12-14 (the exporter format itself is pinned in
// anki-export.test.ts — this is the plumbing around it).
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  getItems: vi.fn(),
  getFlashcards: vi.fn(),
  exportDeck: vi.fn(),
}));

vi.mock('@/lib/vocabulary-db', () => ({
  getVocabularyDB: async () => ({
    getItems: (...args: unknown[]) => h.getItems(...args),
    getFlashcards: (...args: unknown[]) => h.getFlashcards(...args),
  }),
}));

vi.mock('@/lib/anki-export', () => ({
  getAnkiExporter: async () => ({ exportDeck: (...args: unknown[]) => h.exportDeck(...args) }),
}));

const deck: LanguageDeck = {
  id: 'deck-1',
  language: 'es',
  name: 'Spanish basics',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  stats: { totalWords: 2, wordsLearned: 0, dueToday: 0 },
};

const item1 = { id: 'i1' };
const item2 = { id: 'i2' };
const card1 = { id: 'c1', vocabularyId: 'i1' };
const card2 = { id: 'c2', vocabularyId: 'i1' };
const card3 = { id: 'c3', vocabularyId: 'i2' };

let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
let clickSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  h.getItems.mockResolvedValue([item1, item2]);
  h.getFlashcards.mockImplementation(async (vocabId: string) =>
    vocabId === 'i1' ? [card1, card2] : [card3]
  );
  h.exportDeck.mockResolvedValue(new Blob(['apkg-bytes'], { type: 'application/octet-stream' }));

  createObjectURL = vi.fn(() => 'blob:fake-url');
  revokeObjectURL = vi.fn();
  // jsdom ships neither half of the object-URL API — stand in for both.
  (URL as unknown as Record<string, unknown>).createObjectURL = createObjectURL;
  (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeObjectURL;

  // jsdom would try to NAVIGATE on a real anchor click; capture the anchor
  // (via the spy's `this`) and assert instead.
  clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  delete (URL as unknown as Record<string, unknown>).createObjectURL;
  delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
  vi.restoreAllMocks();
});

async function runExport(includeAudio?: boolean, useDeck: LanguageDeck = deck) {
  const { result } = renderHook(() => useAnkiExport());
  await act(async () => {
    await result.current.exportDeck(useDeck, includeAudio);
  });
  return result;
}

describe('useAnkiExport', () => {
  it('gathers per-item cards and downloads a sanitized, cleaned-up file', async () => {
    const result = await runExport();

    expect(h.exportDeck).toHaveBeenCalledWith(deck, [item1, item2], [card1, card2, card3], true);

    const anchor = clickSpy.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe('Spanish_basics.apkg'); // spaces sanitized
    expect(anchor.href).toBe('blob:fake-url');
    expect(clickSpy).toHaveBeenCalledTimes(1);

    // The anchor is removed and the object URL released (no leak per export).
    expect(document.querySelector('a[download]')).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake-url');

    expect(result.current.progress).toBe(100);
    expect(result.current.isExporting).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('includeAudio=false is forwarded verbatim', async () => {
    await runExport(false);
    expect(h.exportDeck.mock.calls[0][3]).toBe(false);
  });

  it('a deck with no flashcards still exports (empty card set)', async () => {
    h.getItems.mockResolvedValue([]);

    const result = await runExport();

    expect(h.exportDeck).toHaveBeenCalledWith(deck, [], [], true);
    expect(result.current.error).toBeNull();
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('a failed export sets the error and never clicks an anchor', async () => {
    h.exportDeck.mockRejectedValue(new Error('sql.js wasm blocked'));

    const result = await runExport();

    expect(result.current.error).toBe('Error: sql.js wasm blocked');
    expect(result.current.isExporting).toBe(false);
    expect(clickSpy).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('filename sanitization keeps only word characters (punctuation and dashes become _)', async () => {
    await runExport(true, { ...deck, name: 'Niv. 2 - avance!' });

    const anchor = clickSpy.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe('Niv__2___avance_.apkg');
  });
});
