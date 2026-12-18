// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { SummaryPanel } from '../SummaryPanel';

// ---------------------------------------------------------------------------
// SummaryPanel (Live Transcribe page, bottom panel) — first suite.
// react-markdown is stubbed so we assert the panel contract (empty state,
// summarizing badge, save gating + filename) without a full MD renderer.
// ---------------------------------------------------------------------------

vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: () => {} }));

type Props = React.ComponentProps<typeof SummaryPanel>;

function renderPanel(over: Partial<Props> = {}) {
  const props: Props = {
    summary: '',
    isSummarizing: false,
    onSave: vi.fn(),
    ...over,
  };
  return { ...render(<SummaryPanel {...props} />), props };
}

describe('SummaryPanel', () => {
  it('empty idle: placeholder + disabled Save', () => {
    renderPanel();
    expect(screen.getByText('Summary will appear here after recording stops.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save/ })).toBeDisabled();
  });

  it('empty while summarizing: shows the progress copy', () => {
    renderPanel({ isSummarizing: true });
    expect(screen.getAllByText('Summarizing…').length).toBeGreaterThan(0);
  });

  it('renders the summary through markdown and saves it as summary.md', () => {
    const { props } = renderPanel({ summary: '## Notes\n- point one' });

    expect(screen.getByTestId('markdown')).toHaveTextContent('## Notes');
    const save = screen.getByRole('button', { name: /Save/ });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(props.onSave).toHaveBeenCalledWith('## Notes\n- point one', 'summary.md');
  });

  it('shows the summarizing badge next to the title while regenerating over an existing summary', () => {
    renderPanel({ summary: 'old', isSummarizing: true });
    expect(screen.getByText(/Summarizing/)).toBeInTheDocument();
    expect(screen.getByTestId('markdown')).toHaveTextContent('old');
  });
});
