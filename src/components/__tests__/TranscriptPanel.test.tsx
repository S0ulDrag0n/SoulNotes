// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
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

  it('labels microphone lines with the "This is me" name', () => {
    renderPanel({
      micLabel: 'Andy',
      transcriptMessages: [
        { ...msg('m1', 'mine'), source: 'mic', speakerId: 'v1' },
        { ...msg('m2', 'theirs'), source: 'system', speakerId: 'v2' },
      ],
      speakerLabel: (id) => (id === 'v1' ? 'Alice' : 'Bob'),
    });
    expect(screen.getByText('Andy')).toBeInTheDocument();
    expect(screen.queryByText('Alice')).not.toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
  });

  it('edits a line, reassigns a speaker with apply-to-all, merges and deletes', () => {
    const onMessagesChange = vi.fn();
    const initial = [
      { ...msg('m1', 'first'), speakerId: 'v1', speakerName: 'Speaker A' },
      { ...msg('m2', 'second'), speakerId: 'v1', speakerName: 'Speaker A' },
      { ...msg('m3', 'third'), speakerId: 'v2', speakerName: 'Speaker B' },
    ];
    const { rerender, props } = renderPanel({
      transcriptMessages: initial,
      onMessagesChange,
      speakerLabel: (id) => (id === 'v1' ? 'Alice' : id === 'v2' ? 'Bob' : null),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    // Edit text of line 1.
    fireEvent.click(screen.getByLabelText('Edit line 1'));
    fireEvent.change(screen.getByLabelText('Text for line 1'), { target: { value: 'first fixed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save text' }));
    expect(onMessagesChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: 'm1', text: 'first fixed' }),
      expect.objectContaining({ id: 'm2' }),
      expect.objectContaining({ id: 'm3' }),
    ]);

    // Reassign line 1 to Bob and apply to all lines from Alice (m1 + m2).
    const afterText = onMessagesChange.mock.calls.at(-1)![0];
    rerender(<TranscriptPanel {...props} transcriptMessages={afterText} />);
    fireEvent.click(screen.getByLabelText('Change speaker for line 1'));
    fireEvent.change(screen.getByLabelText('Speaker for this line'), { target: { value: 'voice:v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply to all' }));
    const afterSpeaker = onMessagesChange.mock.calls.at(-1)![0];
    expect(afterSpeaker.map((m: { speakerId?: string }) => m.speakerId)).toEqual(['v2', 'v2', 'v2']);

    // Merge line 2 into line 1, then delete line 1.
    rerender(<TranscriptPanel {...props} transcriptMessages={afterSpeaker} />);
    fireEvent.click(screen.getByLabelText('Merge line 2 into previous'));
    const afterMerge = onMessagesChange.mock.calls.at(-1)![0];
    expect(afterMerge).toHaveLength(2);
    expect(afterMerge[0].text).toBe('first fixed second');

    rerender(<TranscriptPanel {...props} transcriptMessages={afterMerge} />);
    fireEvent.click(screen.getByLabelText('Delete line 1'));
    const afterDelete = onMessagesChange.mock.calls.at(-1)![0];
    expect(afterDelete).toHaveLength(1);
    expect(afterDelete[0].id).toBe('m3');
  });

  it('can assign a custom speaker name to a line', () => {
    const onMessagesChange = vi.fn();
    renderPanel({
      transcriptMessages: [{ ...msg('m1', 'hello'), speakerId: 'v1', speakerName: 'Speaker A' }],
      onMessagesChange,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByLabelText('Change speaker for line 1'));
    fireEvent.change(screen.getByLabelText('New speaker name'), { target: { value: 'Carla' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const next = onMessagesChange.mock.calls.at(-1)![0];
    expect(next[0]).toMatchObject({ speakerName: 'Carla' });
    expect(next[0].speakerId).toBeUndefined();
  });

  it('suggests AI transcript corrections, lets the user review, and applies selected ones', async () => {
    const onMessagesChange = vi.fn();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        corrections: [
          { id: 'm1', original: 'helo wrld', corrected: 'Hello world' },
          { id: 'unknown', original: 'x', corrected: 'y' },
        ],
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    renderPanel({
      transcriptMessages: [msg('m1', 'helo wrld'), msg('m2', 'fine line')],
      onMessagesChange,
    });

    fireEvent.click(screen.getByRole('button', { name: /Fix transcript with AI/ }));
    await waitFor(() => expect(screen.getByTestId('correction-review')).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/transcript-correct',
      expect.objectContaining({ method: 'POST' }),
    );
    const review = within(screen.getByTestId('correction-review'));
    expect(review.getByText('helo wrld')).toBeInTheDocument();
    expect(review.getByText('Hello world')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Apply 1 change/ }));
    expect(onMessagesChange).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'm1', text: 'Hello world' }),
      expect.objectContaining({ id: 'm2', text: 'fine line' }),
    ]);
    expect(screen.getByRole('status')).toHaveTextContent('Applied 1 correction.');
    vi.unstubAllGlobals();
  });

  it('shows a notice when AI finds nothing and an alert on failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ corrections: [] }) })),
    );
    const { unmount } = renderPanel({
      transcriptMessages: [msg('m1', 'perfect')],
      onMessagesChange: vi.fn(),
    });
    fireEvent.click(screen.getByRole('button', { name: /Fix transcript with AI/ }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('No likely transcription errors found.'));
    unmount();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 503, text: async () => 'model missing' })),
    );
    renderPanel({
      transcriptMessages: [msg('m1', 'perfect')],
      onMessagesChange: vi.fn(),
    });
    fireEvent.click(screen.getByRole('button', { name: /Fix transcript with AI/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('model missing'));
    vi.unstubAllGlobals();
  });

  it('hides Edit while transcribing or when editing is disabled', () => {
    renderPanel({ transcriptMessages: [msg('m1', 'hi')], onMessagesChange: vi.fn(), isTranscribing: true });
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    const { unmount } = renderPanel();
    unmount();
    renderPanel({ transcriptMessages: [msg('m1', 'hi')], onMessagesChange: vi.fn(), disableEditing: true });
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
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
