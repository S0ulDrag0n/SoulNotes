// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { TranscriptPanel } from '../TranscriptPanel';

// ---------------------------------------------------------------------------
// TranscriptPanel (Live Transcribe page, capture side) — first suite.
// Streaming partials arrive as `streaming-*` entries and must be visibly
// distinct; Clear/Save are gated on having content.
// ---------------------------------------------------------------------------

vi.mock('@/components/SelectableText', () => ({
  SelectableText: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

type Props = React.ComponentProps<typeof TranscriptPanel>;

function renderPanel(over: Partial<Props> = {}) {
  const props: Props = {
    transcriptMessages: [],
    isTranscribing: false,
    sourceLanguage: 'en',
    targetLanguage: 'ja',
    onSave: vi.fn(),
    onClear: vi.fn(),
    ...over,
  };
  return { ...render(<TranscriptPanel {...props} />), props };
}

const msg = (id: string, text: string) => ({ id, text, timestamp: new Date('2026-01-01T10:00:00Z') });

describe('TranscriptPanel', () => {
  it('empty idle: shows the placeholder and both actions disabled', () => {
    renderPanel();
    expect(screen.getByText('No transcript yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Clear/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Save/ })).toBeDisabled();
  });

  it('empty while transcribing: says Transcribing…', () => {
    renderPanel({ isTranscribing: true });
    expect(screen.getByText('Transcribing…')).toBeInTheDocument();
  });

  it('renders finals and a distinct streaming partial', () => {
    const { container } = renderPanel({
      isTranscribing: true,
      transcriptMessages: [msg('m1', 'Hello world'), msg('streaming-1', 'second utt')],
    });

    expect(screen.getByText('Hello world')).toBeInTheDocument();
    expect(screen.getByText('second utt')).toBeInTheDocument();
    expect(screen.queryByText('No transcript yet.')).not.toBeInTheDocument();

    // The streaming entry gets the amber treatment + the pulsing ellipsis.
    const streaming = screen.getByText('second utt').parentElement!;
    expect(streaming.getAttribute('data-streaming')).toBe('true');
    const final = screen.getByText('Hello world').parentElement!;
    expect(final.getAttribute('data-streaming')).toBeNull();
  });

  it('tags and highlights mic vs speaker transcript entries', () => {
    renderPanel({
      transcriptMessages: [
        { ...msg('m1', 'from the mic'), source: 'mic' },
        { ...msg('m2', 'from the speakers'), source: 'system' },
        msg('m3', 'untagged (web)'),
      ],
    });

    const micRow = screen.getByText('from the mic').parentElement!;
    expect(micRow.getAttribute('data-source')).toBe('mic');
    expect(micRow.className).toContain('sn-msg-mic');
    const micBadge = screen.getByText('Mic');
    expect(micBadge).toBeInTheDocument();
    // Badge sits under the timestamp in the left meta column.
    expect(micBadge.parentElement).not.toBe(micRow);
    expect(micBadge.parentElement?.textContent).toMatch(/\d{2}:\d{2}:\d{2}/);

    const sysRow = screen.getByText('from the speakers').parentElement!;
    expect(sysRow.getAttribute('data-source')).toBe('system');
    expect(sysRow.className).toContain('sn-msg-system');
    expect(screen.getByText('Speaker')).toBeInTheDocument();

    const webRow = screen.getByText('untagged (web)').parentElement!;
    expect(webRow.getAttribute('data-source')).toBeNull();
    expect(webRow.className).not.toContain('sn-msg-');
  });

  it('shows the current voice name for a speaker-tagged line, or its saved snapshot', () => {
    const { rerender, props, container } = renderPanel({
      speakerLabel: (id) => (id === 'v1' ? 'Alice' : null),
      transcriptMessages: [
        { ...msg('m1', 'from Alice'), speakerId: 'v1' },
        { ...msg('m2', 'uncertain'), speakerId: 'v2', speakerName: 'Speaker B', speakerUncertain: true },
        msg('m3', 'no speaker'),
      ],
    });

    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('Speaker B?')).toBeInTheDocument();
    expect(container.querySelectorAll('.sn-speaker-chip')).toHaveLength(2);

    // A renamed voice relabels every line that referenced it.
    rerender(
      <TranscriptPanel
        {...props}
        speakerLabel={(id) => (id === 'v1' ? 'Alicia' : null)}
      />,
    );
    expect(screen.getByText('Alicia')).toBeInTheDocument();
    expect(screen.queryByText('Alice')).not.toBeInTheDocument();
  });

  it('Clear and Save are enabled with content and call back', () => {
    const { props } = renderPanel({ transcriptMessages: [msg('m1', 'hi')] });

    fireEvent.click(screen.getByRole('button', { name: /Clear/ }));
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    expect(props.onClear).toHaveBeenCalledTimes(1);
    expect(props.onSave).toHaveBeenCalledTimes(1);
  });

  it('auto-scrolls to the bottom on new content while the user is near the bottom', () => {
    const { rerender, container, props } = renderPanel({ transcriptMessages: [msg('m1', 'one')] });
    const scroller = container.querySelector('.overflow-auto') as HTMLElement;
    Object.defineProperty(scroller, 'scrollHeight', { value: 500, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
    let top = 0;
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => { top = v; },
    });

    rerender(<TranscriptPanel {...props} transcriptMessages={[msg('m1', 'one'), msg('m2', 'two')]} />);
    expect(top).toBe(500);
  });
});
