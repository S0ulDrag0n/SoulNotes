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
  it('is collapsed by default and opens to list saved sessions', () => {
    render(<SessionHistoryPanel sessions={[session()]} onLoad={vi.fn()} onDelete={vi.fn()} />);

    const toggle = screen.getByRole('button', { name: /Session History/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Quarterly sync')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Quarterly sync')).toBeInTheDocument();
  });

  it('expands a session to show transcript/translation/summary and loads it', () => {
    const onLoad = vi.fn();
    const s = session();
    render(<SessionHistoryPanel sessions={[s]} onLoad={onLoad} onDelete={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Session History/i }));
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

    fireEvent.click(screen.getByRole('button', { name: /Session History/i }));
    fireEvent.click(screen.getByRole('button', { name: /Quarterly sync/i }));

    fireEvent.click(screen.getByRole('button', { name: /Delete/i }));
    expect(onDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Confirm delete/i }));
    expect(onDelete).toHaveBeenCalledWith('s1');
  });

  it('shows an empty state and disables actions while recording', () => {
    const { rerender } = render(<SessionHistoryPanel sessions={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /Session History/i }));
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
