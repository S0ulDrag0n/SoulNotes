// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { SessionHistoryPanel } from '../SessionHistoryPanel';
import type { TranscriptSessionRecord } from '@/types/session';

function session(over: Partial<TranscriptSessionRecord> = {}): TranscriptSessionRecord {
  return {
    id: 's1',
    title: 'Quarterly sync',
    kind: 'live',
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:05:00.000Z',
    sourceLanguage: 'en',
    targetLanguage: 'es',
    transcript: 'Hello world',
    transcriptMessages: [
      { id: 'm1', text: 'Hello world', timestamp: '2026-12-19T10:00:01.000Z', source: 'mic' },
    ],
    translation: 'Hola mundo',
    translationMessages: [],
    summary: 'A short greeting.',
    ...over,
  };
}

describe('SessionHistoryPanel', () => {
  it('lists saved sessions directly (it lives inside the workspace drawer)', () => {
    render(<SessionHistoryPanel sessions={[session()]} onLoad={vi.fn()} onDelete={vi.fn()} />);

    expect(screen.getByText('Quarterly sync')).toBeInTheDocument();
    expect(screen.getByLabelText('Search sessions')).toBeInTheDocument();
  });

  it('expands a session to show transcript/translation/summary and loads it', () => {
    const onLoad = vi.fn();
    const s = session();
    render(<SessionHistoryPanel sessions={[s]} onLoad={onLoad} onDelete={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Quarterly sync/i }));

    expect(screen.getByText('Hola mundo')).toBeInTheDocument();
    expect(screen.getByText('A short greeting.')).toBeInTheDocument();
    expect(screen.getByText('Mic')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    expect(onLoad).toHaveBeenCalledWith(s);
  });

  it('requires a second click to confirm deletion', () => {
    const onDelete = vi.fn();
    render(<SessionHistoryPanel sessions={[session()]} onLoad={vi.fn()} onDelete={onDelete} />);

    fireEvent.click(screen.getByRole('button', { name: /Quarterly sync/i }));

    fireEvent.click(screen.getByRole('button', { name: /Delete/i }));
    expect(onDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Confirm delete/i }));
    expect(onDelete).toHaveBeenCalledWith('s1');
  });

  it('filters sessions by search query across transcript/translation/summary', () => {
    const first = session({ id: 's1', title: 'Alpha sync' });
    const second = session({
      id: 's2',
      title: 'Beta review',
      transcript: 'Completely different',
      transcriptMessages: [{ id: 'm2', text: 'Completely different', timestamp: '2026-12-19T11:00:00Z' }],
      translation: 'Algo distinto',
      summary: 'Other summary',
    });
    render(<SessionHistoryPanel sessions={[first, second]} />);

    fireEvent.change(screen.getByLabelText('Search sessions'), { target: { value: 'beta' } });

    expect(screen.getByText('Beta review')).toBeInTheDocument();
    expect(screen.queryByText('Alpha sync')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search sessions'), { target: { value: 'distinto' } });
    expect(screen.getByText('Beta review')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search sessions'), { target: { value: 'zzz' } });
    expect(screen.getByText('No matching sessions.')).toBeInTheDocument();
  });

  it('renames a session inline and clears all history with confirmation', () => {
    const onRename = vi.fn();
    const onClearAll = vi.fn();
    render(
      <SessionHistoryPanel
        sessions={[session()]}
        onRename={onRename}
        onClearAll={onClearAll}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Quarterly sync/i }));
    fireEvent.click(screen.getByRole('button', { name: /Rename/i }));
    const input = screen.getByLabelText('Session title');
    fireEvent.change(input, { target: { value: 'Renamed sync' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onRename).toHaveBeenCalledWith('s1', 'Renamed sync');

    fireEvent.click(screen.getByRole('button', { name: /Clear all/i }));
    expect(onClearAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Confirm clear all/i }));
    expect(onClearAll).toHaveBeenCalledTimes(1);
  });

  it('shows the voice for a saved line, preferring the current name over the saved snapshot', () => {
    const saved = session({
      transcriptMessages: [
        { id: 'm1', text: 'Hello world', timestamp: '2026-12-19T10:00:01.000Z', source: 'mic', speakerId: 'voice-1', speakerName: 'Speaker A' },
      ],
    });
    render(
      <SessionHistoryPanel
        sessions={[saved]}
        speakerLabel={(id) => (id === 'voice-1' ? 'Alice' : null)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Quarterly sync/i }));
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.queryByText('Speaker A')).not.toBeInTheDocument();
  });

  it('labels saved microphone lines with the "This is me" name', () => {
    const saved = session({
      transcriptMessages: [
        { id: 'm1', text: 'Hello world', timestamp: '2026-12-19T10:00:01.000Z', source: 'mic', speakerId: 'voice-1', speakerName: 'Speaker A' },
      ],
    });
    render(
      <SessionHistoryPanel
        sessions={[saved]}
        speakerLabel={() => 'Alice'}
        micLabel="Andy"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Quarterly sync/i }));
    expect(screen.getByText('Andy')).toBeInTheDocument();
    expect(screen.queryByText('Alice')).not.toBeInTheDocument();
  });

  it('exports an expanded session as Markdown', () => {
    const onExport = vi.fn();
    const s = session();
    render(<SessionHistoryPanel sessions={[s]} onExport={onExport} />);
    fireEvent.click(screen.getByRole('button', { name: /Quarterly sync/i }));
    fireEvent.click(screen.getByRole('button', { name: /Export \.md/i }));
    expect(onExport).toHaveBeenCalledWith(s);
  });

  it('shows an empty state and disables actions while recording', () => {
    const { rerender } = render(<SessionHistoryPanel sessions={[]} />);
    expect(screen.getByText(/No saved sessions yet/i)).toBeInTheDocument();

    rerender(
      <SessionHistoryPanel
        sessions={[session()]}
        isRecording={true}
        onLoad={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Quarterly sync/i }));
    expect(screen.getByRole('button', { name: 'Load' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Delete/i })).toBeDisabled();
  });
});
