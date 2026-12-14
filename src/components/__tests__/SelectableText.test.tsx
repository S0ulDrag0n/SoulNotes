// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { SelectableText } from '../SelectableText';

// ---------------------------------------------------------------------------
// SelectableText is the wrapper every transcript/translation panel puts
// around its text: it owns the selection hook, picks the translation
// DIRECTION for the popup (selections inside the Translation panel go BACK
// toward the capture language), and remounts the toolbar per selection so
// state can't leak from one popup to the next (2026-12-14 audit). The two
// hooks are the seams; the real TextSelectionToolbar (portal + dialog) runs.
// ---------------------------------------------------------------------------

interface Selection {
  selectedText: string;
  context: string;
  position: { x: number; y: number; below?: boolean };
}

const h = vi.hoisted(() => ({
  selection: null as Selection | null,
  clearSelection: vi.fn(),
  // useVocabularySelection call log + state, shared with its mock:
  vocabCalls: [] as Array<{ sourceLanguage: string; targetLanguage: string }>,
  mounts: [] as string[],
  translation: 'apple',
  isTranslating: false,
  decks: [] as unknown[],
  currentDeck: null as unknown,
  setCurrentDeck: vi.fn(),
  translateText: vi.fn(),
  addToFlashcards: vi.fn(),
  error: null as string | null,
  clearError: vi.fn(),
}));

vi.mock('@/hooks/useTextSelection', () => ({
  useTextSelection: () => ({
    selection: h.selection,
    selectionRef: { current: null },
    clearSelection: h.clearSelection,
  }),
}));

vi.mock('@/hooks/useVocabularySelection', async () => {
  const { useEffect } = await import('react');
  return {
    useVocabularySelection: ({ sourceLanguage, targetLanguage }: { sourceLanguage: string; targetLanguage: string }) => {
      h.vocabCalls.push({ sourceLanguage, targetLanguage });
      // Mount counter: the KEY-remount fix is pinned by this running twice
      // when the selection changes (a surviving instance would stay at 1).
      useEffect(() => {
        h.mounts.push(`${sourceLanguage}->${targetLanguage}`);
      }, []);
      return {
        translation: h.translation,
        isTranslating: h.isTranslating,
        decks: h.decks,
        currentDeck: h.currentDeck,
        setCurrentDeck: h.setCurrentDeck,
        translateText: h.translateText,
        addToFlashcards: h.addToFlashcards,
        error: h.error,
        clearError: h.clearError,
      };
    },
  };
});

const deck = { id: 'deck-1', language: 'es', name: 'Spanish' };

function selectionFixture(text = 'manzana'): Selection {
  return { selectedText: text, context: 'en el mercado', position: { x: 300, y: 200 } };
}

function renderSelectable(props: Partial<{
  sourceLanguage: string;
  targetLanguage: string;
  source: 'transcript' | 'translation' | 'conversation';
  onAddToFlashcards: () => void;
}> = {}) {
  return render(
    <SelectableText
      sourceLanguage={props.sourceLanguage ?? 'zh-CN'}
      targetLanguage={props.targetLanguage ?? 'en'}
      source={props.source ?? 'transcript'}
      onAddToFlashcards={props.onAddToFlashcards ?? vi.fn()}
    >
      <p>今天天气不错</p>
    </SelectableText>
  );
}

function dialog(): HTMLElement {
  return screen.getByRole('dialog');
}

beforeEach(() => {
  vi.clearAllMocks();
  h.selection = null;
  h.vocabCalls.length = 0;
  h.mounts.length = 0;
  h.translation = 'apple';
  h.isTranslating = false;
  h.decks = [deck];
  h.currentDeck = deck;
  h.error = null;
  h.addToFlashcards.mockResolvedValue(true);
});

describe('SelectableText', () => {
  it('renders children and stays silent (no popup) without a selection', () => {
    renderSelectable();

    expect(screen.getByText('今天天气不错')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(h.vocabCalls).toHaveLength(0);
  });

  it('a selection opens the toolbar translating IN the capture direction', () => {
    h.selection = selectionFixture();
    renderSelectable({ source: 'transcript' });

    const d: HTMLElement = dialog();
    expect(within(d).getByText('manzana')).toBeInTheDocument();
    expect(h.vocabCalls).toEqual([{ sourceLanguage: 'zh-CN', targetLanguage: 'en' }]);
    expect(h.translateText).toHaveBeenCalledWith('manzana', 'en el mercado');
  });

  it('a selection INSIDE the Translation panel translates BACK toward the capture language', () => {
    // selectionTranslationPair: origin 'translation' swaps from/to so an
    // English panel selection is explained in the learner's source language.
    h.selection = selectionFixture('weather');
    renderSelectable({ source: 'translation' });

    expect(h.vocabCalls).toEqual([{ sourceLanguage: 'en', targetLanguage: 'zh-CN' }]);
  });

  it('Escape and Cancel both dismiss through the hook', () => {
    h.selection = selectionFixture();
    renderSelectable();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(h.clearSelection).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(h.clearSelection).toHaveBeenCalledTimes(2);
  });

  it('Add to Flashcards saves with the popup context and closes on success', async () => {
    h.selection = selectionFixture();
    const onAdded = vi.fn();
    renderSelectable({ onAddToFlashcards: onAdded });

    await act(async () => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Add to Flashcards' }));
    });

    expect(h.addToFlashcards).toHaveBeenCalledWith('manzana', 'apple', 'en el mercado', 'transcript');
    expect(onAdded).toHaveBeenCalledTimes(1);
    // Both the toolbar's success callback and its onDismiss reach
    // clearSelection — a harmless idempotent double clear of the hook.
    expect(h.clearSelection).toHaveBeenCalledTimes(2);
  });

  it('a failed save keeps the popup open (nothing dismissed)', async () => {
    h.addToFlashcards.mockResolvedValue(false);
    h.selection = selectionFixture();
    const onAdded = vi.fn();
    renderSelectable({ onAddToFlashcards: onAdded });

    await act(async () => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Add to Flashcards' }));
    });

    expect(onAdded).not.toHaveBeenCalled();
    expect(h.clearSelection).not.toHaveBeenCalled();
  });

  it('no current deck: Add opens the inline deck picker instead of saving', async () => {
    h.currentDeck = null;
    h.selection = selectionFixture();
    renderSelectable();

    fireEvent.click(within(dialog()).getByRole('button', { name: 'Add to Flashcards' }));

    const deckButton = within(dialog()).getByRole('button', { name: 'Spanish (es)' });
    fireEvent.click(deckButton);

    expect(h.setCurrentDeck).toHaveBeenCalledWith(deck);
    expect(h.addToFlashcards).not.toHaveBeenCalled();
    // Picker collapses after the choice; current deck chip is back.
    expect(within(dialog()).queryByRole('button', { name: 'Spanish (es)' })).not.toBeInTheDocument();
  });

  it('the Add button is disabled while the translation is in flight', () => {
    h.isTranslating = true;
    h.selection = selectionFixture();
    renderSelectable();

    expect(within(dialog()).getByRole('button', { name: 'Add to Flashcards' })).toBeDisabled();
    expect(within(dialog()).getByText('Translating...')).toBeInTheDocument();
  });

  it('each new selection REMOUNTS the toolbar (no state bleeds across selections)', () => {
    h.selection = selectionFixture('manzana');
    const { rerender } = renderSelectable();
    expect(h.mounts).toHaveLength(1);

    // Same selection, same direction: same key -> no remount.
    rerender(
      <SelectableText sourceLanguage="zh-CN" targetLanguage="en" source="transcript">
        <p>今天天气不错</p>
      </SelectableText>
    );
    expect(h.mounts).toHaveLength(1);

    // User selects a different word: new key -> fresh toolbar instance.
    h.selection = selectionFixture('gato');
    rerender(
      <SelectableText sourceLanguage="zh-CN" targetLanguage="en" source="transcript">
        <p>今天天气不错</p>
      </SelectableText>
    );
    expect(h.mounts).toHaveLength(2);
    expect(within(dialog()).getByText('gato')).toBeInTheDocument();
  });
});
