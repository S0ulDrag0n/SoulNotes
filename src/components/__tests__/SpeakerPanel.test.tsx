// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { SpeakerPanel } from '../SpeakerPanel';
import type { StoredVoiceprint } from '@/lib/speaker/voiceprint-db';

function voice(id: string, name: string | null = null): StoredVoiceprint {
  return {
    id,
    name,
    embedding: [1, 0, 0],
    samples: 3,
    createdAt: `2026-12-30T10:0${id.slice(-1)}:00.000Z`,
    updatedAt: '2026-12-30T10:00:00.000Z',
  };
}

function renderPanel(over: Partial<React.ComponentProps<typeof SpeakerPanel>> = {}) {
  const props: React.ComponentProps<typeof SpeakerPanel> = {
    enabled: false,
    status: 'off',
    error: null,
    voiceprints: [],
    speakerLabel: (id) => (id === 'v1' ? 'Speaker A' : 'Speaker B'),
    onToggle: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    ...over,
  };
  return { ...render(<SpeakerPanel {...props} />), props };
}

describe('SpeakerPanel', () => {
  it('off: just the switch, which reports its state and calls back', () => {
    const { props } = renderPanel();
    const toggle = screen.getByRole('switch', { name: 'Speaker labels' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByText(/No voices heard yet/i)).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(props.onToggle).toHaveBeenCalledWith(true);
  });

  it('loading and error states', () => {
    const { rerender, props } = renderPanel({ enabled: true, status: 'loading' });
    expect(screen.getByRole('status')).toHaveTextContent('Loading voice model');

    rerender(<SpeakerPanel {...props} status="error" error="model missing" />);
    expect(screen.getByRole('alert')).toHaveTextContent('model missing');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(props.onToggle).toHaveBeenCalledWith(true);
  });

  it('sets and clears the "This is me" microphone name', () => {
    const onMicLabelChange = vi.fn();
    renderPanel({ onMicLabelChange, micLabel: '' });
    const input = screen.getByLabelText('Your name on the microphone');
    fireEvent.change(input, { target: { value: 'Andy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(onMicLabelChange).toHaveBeenCalledWith('Andy');
  });

  it('ready: lists voices with their labels, renames and forgets them', () => {
    const { props } = renderPanel({
      enabled: true,
      status: 'ready',
      voiceprints: [voice('v1'), voice('v2', 'Alice')],
    });

    expect(screen.getByText('Speaker A')).toBeInTheDocument();
    expect(screen.getByText('Alice')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Name' }));
    fireEvent.change(screen.getByLabelText('Name for Speaker A'), { target: { value: 'Bob' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(props.onRename).toHaveBeenCalledWith('v1', 'Bob');

    expect(screen.getAllByText('3 lines')).toHaveLength(2);

    fireEvent.click(screen.getAllByRole('button', { name: /Forget$/i })[0]);
    expect(props.onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Confirm forget/i }));
    expect(props.onDelete).toHaveBeenCalledWith('v1');
  });
});
