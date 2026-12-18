// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { TranslationPanel } from '../TranslationPanel';

// ---------------------------------------------------------------------------
// TranslationPanel (Live Transcribe page, target side) — first suite.
// Target-language switcher, streaming entry styling, Clear/Save gating.
// ---------------------------------------------------------------------------

vi.mock('@/components/SelectableText', () => ({
  SelectableText: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

type Props = React.ComponentProps<typeof TranslationPanel>;

function renderPanel(over: Partial<Props> = {}) {
  const props: Props = {
    translationMessages: [],
    isTranslating: false,
    sourceLanguage: 'en',
    targetLanguage: 'ja',
    onTargetLanguageChange: vi.fn(),
    onSave: vi.fn(),
    onClear: vi.fn(),
    ...over,
  };
  return { ...render(<TranslationPanel {...props} />), props };
}

const msg = (id: string, text: string) => ({ id, text, timestamp: new Date('2026-01-01T10:00:00Z') });

describe('TranslationPanel', () => {
  it('empty idle: placeholder + disabled Clear/Save', () => {
    renderPanel();
    expect(screen.getByText('No translation yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Clear/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Save/ })).toBeDisabled();
  });

  it('translating with no messages yet: both the header badge and placeholder say so', () => {
    renderPanel({ isTranslating: true });
    expect(screen.getAllByText('Translating…')).toHaveLength(2);
  });

  it('target-language select reflects the prop and reports changes', () => {
    const { props } = renderPanel({ targetLanguage: 'ja' });
    const select = screen.getByRole('combobox');
    expect(select).toHaveValue('ja');

    fireEvent.change(select, { target: { value: 'fr' } });
    expect(props.onTargetLanguageChange).toHaveBeenCalledWith('fr');
  });

  it('renders finals and a highlighted streaming translation entry', () => {
    renderPanel({
      translationMessages: [msg('t1', 'こんにちは'), msg('translating-2', '部分訳')],
    });

    expect(screen.getByText('こんにちは')).toBeInTheDocument();
    const streaming = screen.getByText('部分訳').parentElement!;
    expect(streaming.getAttribute('data-streaming')).toBe('true');
  });

  it('Clear and Save are enabled with content and call back', () => {
    const { props } = renderPanel({ translationMessages: [msg('t1', 'hi')] });

    fireEvent.click(screen.getByRole('button', { name: /Clear/ }));
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    expect(props.onClear).toHaveBeenCalledTimes(1);
    expect(props.onSave).toHaveBeenCalledTimes(1);
  });
});
