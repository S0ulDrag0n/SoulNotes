// Tests for useVocabularySelection hook

import { renderHook, act, waitFor } from '@testing-library/react';
import type { LanguageDeck } from '@/types/vocabulary';

// Mock crypto.randomUUID
vi.stubGlobal('crypto', {
  randomUUID: () => `uuid-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
});

// Mock useVocabulary
vi.mock('../useVocabulary', () => ({
  useVocabulary: () => ({
    decks: [
      { id: 'deck-1', name: 'Spanish', language: 'es', createdAt: new Date(), stats: { totalWords: 10, wordsLearned: 5, dueToday: 2 } },
    ],
    currentDeck: { id: 'deck-1', name: 'Spanish', language: 'es', createdAt: new Date(), stats: { totalWords: 10, wordsLearned: 5, dueToday: 2 } },
    setCurrentDeck: vi.fn(),
    addItem: vi.fn().mockResolvedValue({ id: 'item-1', word: 'hola', translation: 'hello' }),
  }),
}));

// Mock platform module
const mockTranslate = vi.fn();
vi.mock('@/lib/platform', () => ({
  getPlatform: () => ({
    translation: {
      translate: mockTranslate,
    },
    summarization: {
      summarize: vi.fn(),
    },
    audioDevices: {
      getDevices: vi.fn(),
    },
    isDesktop: false,
  }),
}));

// Import after mocks are set up
import { useVocabularySelection } from '../useVocabularySelection';

describe('useVocabularySelection', () => {
  beforeEach(() => {
    mockTranslate.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should return initial state', () => {
    const { result } = renderHook(() => 
      useVocabularySelection({ 
        sourceLanguage: 'es', 
        targetLanguage: 'en' 
      })
    );
    
    expect(result.current.translation).toBe('');
    expect(result.current.isTranslating).toBe(false);
    expect(result.current.decks).toHaveLength(1);
    expect(result.current.currentDeck).not.toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('should translate text with context', async () => {
    // Mock successful translation
    mockTranslate.mockImplementation(async (_text: string, _options: unknown, onChunk: (chunk: string) => void) => {
      onChunk('hello');
    });

    const { result } = renderHook(() => 
      useVocabularySelection({ 
        sourceLanguage: 'es', 
        targetLanguage: 'en' 
      })
    );
    
    await act(async () => {
      const translation = await result.current.translateText('hola', 'hola, ¿cómo estás?');
      expect(translation).toBe('hello');
    });
  });

  it('should handle translation errors', async () => {
    // Mock error response - use unique text to avoid cache
    mockTranslate.mockRejectedValue(new Error('Translation failed'));

    const { result } = renderHook(() =>
      useVocabularySelection({
        sourceLanguage: 'es',
        targetLanguage: 'en'
      })
    );
    
    await act(async () => {
      // Use unique text to avoid cache from previous tests
      const translation = await result.current.translateText('error_test_word', 'error context');
      expect(translation).toBe('');
    });
    
    expect(result.current.error).toBe('Translation failed');
  });

  it('should add to flashcards', async () => {
    const { result } = renderHook(() => 
      useVocabularySelection({ 
        sourceLanguage: 'es', 
        targetLanguage: 'en' 
      })
    );
    
    await act(async () => {
      const success = await result.current.addToFlashcards('hola', 'hello', 'hola, ¿cómo estás?', 'transcript');
      expect(success).toBe(true);
    });
  });

  it('should clear error', () => {
    const { result } = renderHook(() => 
      useVocabularySelection({ 
        sourceLanguage: 'es', 
        targetLanguage: 'en' 
      })
    );
    
    act(() => {
      result.current.clearError();
    });
    
    expect(result.current.error).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Translation cache (2026-12-14 select-text audit).
// The old completion handler cached results unconditionally — a selection
// superseded mid-stream kept its already-streamed PREFIX and poisoned the
// cache (re-selecting that word served a truncated/blank translation
// forever) — and the module-level cache grew unbounded all meeting long.
// ---------------------------------------------------------------------------
describe('useVocabularySelection translation cache', () => {
  type ChunkFn = (chunk: string) => Promise<void>;
  interface Pending {
    step: ChunkFn;
    done: () => void;
  }
  let pend: Record<string, Pending>;
  let calls: string[];

  beforeEach(() => {
    pend = {};
    calls = [];
    mockTranslate.mockImplementation(
      (text: string, _options: unknown, onChunk: ChunkFn) =>
        new Promise<void>((resolve) => {
          calls.push(text);
          const key = (text.match(/REQ-[A-Za-z0-9]+/) || ['?'])[0];
          pend[key] = { step: onChunk, done: resolve };
        })
    );
  });

  function finish(key: string, ...chunks: string[]): Promise<void> {
    const p = pend[key];
    if (!p) throw new Error(`no pending request for ${key}`);
    return chunks
      .reduce<Promise<void>>((chain, c) => chain.then(() => p.step(c)), Promise.resolve())
      .then(() => {
        p.done();
      });
  }

  it('does NOT cache a partial result when a newer selection supersedes an in-flight one', async () => {
    const { result } = renderHook(() =>
      useVocabularySelection({ sourceLanguage: 'en', targetLanguage: 'es' })
    );

    // Selection #1 starts streaming and delivers one chunk while current…
    let p1: Promise<string> | undefined;
    act(() => {
      p1 = result.current.translateText('REQ-A word', 'REQ-A ctx');
    });
    await waitFor(() => expect(pend['REQ-A']).toBeDefined());
    await act(async () => {
      await pend['REQ-A'].step('BUE');
    });

    // …then selection #2 supersedes it and finishes.
    let p2: Promise<string> | undefined;
    act(() => {
      p2 = result.current.translateText('REQ-B word', 'REQ-B ctx');
    });
    await waitFor(() => expect(pend['REQ-B']).toBeDefined());
    await act(async () => {
      await finish('REQ-B', 'MUNDO');
      await p2;
    });

    // The old request trickles in late and completes (its chunks are dropped).
    await act(async () => {
      await finish('REQ-A', 'NOS');
      await p1;
    });

    // Re-selecting #1 MUST hit the model again, not the poisoned cache.
    delete pend['REQ-A'];
    let p3: Promise<string> | undefined;
    act(() => {
      p3 = result.current.translateText('REQ-A word', 'REQ-A ctx');
    });
    await waitFor(() => expect(calls.filter((c) => c.includes('REQ-A'))).toHaveLength(2));
    await act(async () => {
      await finish('REQ-A', 'BUENOS');
      await p3;
    });

    expect(result.current.translation).toBe('BUENOS');
  });

  it('serves a COMPLETED translation from the cache on reselect', async () => {
    const { result } = renderHook(() =>
      useVocabularySelection({ sourceLanguage: 'en', targetLanguage: 'es' })
    );

    let p1: Promise<string> | undefined;
    act(() => {
      p1 = result.current.translateText('REQ-C word', 'REQ-C ctx');
    });
    await waitFor(() => expect(pend['REQ-C']).toBeDefined());
    await act(async () => {
      await finish('REQ-C', 'CASA');
      await p1;
    });

    act(() => {
      void result.current.translateText('REQ-C word', 'REQ-C ctx');
    });
    expect(calls.filter((c) => c.includes('REQ-C'))).toHaveLength(1);
    expect(result.current.translation).toBe('CASA');
  });

  it('evicts oldest entries so the cache stays bounded during long meetings', async () => {
    const { result } = renderHook(() =>
      useVocabularySelection({ sourceLanguage: 'en', targetLanguage: 'es' })
    );

    // 210 distinct selections (> the 200-entry cap).
    for (let i = 0; i < 210; i++) {
      const text = `REQ-W${i} word`;
      const ctx = `REQ-W${i} ctx`;
      let p: Promise<string> | undefined;
      act(() => {
        p = result.current.translateText(text, ctx);
      });
      await waitFor(() => expect(pend[`REQ-W${i}`]).toBeDefined());
      await act(async () => {
        await finish(`REQ-W${i}`, `t${i}`);
        await p;
      });
    }

    // The FIRST entry was evicted, so re-selecting it re-queries the model.
    const before = calls.length;
    delete pend['REQ-W0'];
    let p: Promise<string> | undefined;
    act(() => {
      p = result.current.translateText('REQ-W0 word', 'REQ-W0 ctx');
    });
    await waitFor(() => expect(calls.length).toBe(before + 1));
    await act(async () => {
      await finish('REQ-W0', 'again');
      await p;
    });
  });
});