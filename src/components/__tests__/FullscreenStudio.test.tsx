// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { FullscreenStudio } from '../FullscreenStudio';
import type { TranscriptMessage } from '@/hooks/useRealtimeTranscription';
import type { TranslationMessage } from '@/hooks/useTranslation';

function transcriptMessage(id: string, text: string, over: Partial<TranscriptMessage> = {}): TranscriptMessage {
  return { id, text, timestamp: new Date('2027-01-02T10:00:01Z'), ...over };
}

function translationMessage(id: string, text: string): TranslationMessage {
  return { id, text, timestamp: new Date('2027-01-02T10:00:02Z') };
}

function renderStudio(over: Partial<React.ComponentProps<typeof FullscreenStudio>> = {}) {
  const props: React.ComponentProps<typeof FullscreenStudio> = {
    open: true,
    isRecording: true,
    elapsedSeconds: 62,
    isTranscribing: true,
    transcriptMessages: [],
    isTranslating: false,
    translationMessages: [],
    speakerLabel: (id) => (id === 'v1' ? 'Alice' : null),
    micLabel: 'Andy',
    onExit: vi.fn(),
    ...over,
  };
  return { ...render(<FullscreenStudio {...props} />), props };
}

describe('FullscreenStudio', () => {
  it('renders nothing while closed', () => {
    renderStudio({ open: false });
    expect(screen.queryByTestId('fullscreen-studio')).not.toBeInTheDocument();
  });

  it('shows only the timer, transcript and translation', () => {
    renderStudio({
      transcriptMessages: [
        transcriptMessage('m1', 'Hello from the mic', { source: 'mic', speakerId: 'v1' }),
        transcriptMessage('m2', 'Reply from the call', { source: 'system', speakerId: 'v2', speakerName: 'Bob' }),
      ],
      translationMessages: [translationMessage('t1', 'Hola desde el microfono')],
    });

    const overlay = screen.getByRole('dialog', { name: 'Full screen transcription' });
    expect(overlay).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('fullscreen-timer')).toHaveTextContent('01:02');
    expect(screen.getByRole('timer', { name: 'Recording duration' })).toBeInTheDocument();
    expect(screen.getByText('Hello from the mic')).toBeInTheDocument();
    expect(screen.getByText('Reply from the call')).toBeInTheDocument();
    expect(screen.getByText('Andy')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('Hola desde el microfono')).toBeInTheDocument();
    expect(screen.getByText('Transcript')).toBeInTheDocument();
    expect(screen.getByText('Translation')).toBeInTheDocument();
    // Only the exit control — no capture/header/summary/history controls.
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Exit full screen' })).toBeInTheDocument();
  });

  it('shows idle/empty placeholders and the idle timer', () => {
    renderStudio({
      isRecording: false,
      elapsedSeconds: 0,
      isTranscribing: false,
      transcriptMessages: [],
      translationMessages: [],
    });
    expect(screen.getByTestId('fullscreen-timer')).toHaveTextContent('00:00');
    expect(screen.getByText('No transcript yet.')).toBeInTheDocument();
    expect(screen.getByText('No translation yet.')).toBeInTheDocument();
  });

  it('exits from the button and from Escape', () => {
    const onExit = vi.fn();
    const { unmount } = renderStudio({ onExit });
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
    expect(onExit).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onExit).toHaveBeenCalledTimes(2);

    unmount();
    expect(document.body.style.overflow).toBe('');
  });
});
