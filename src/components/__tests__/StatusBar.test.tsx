// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent, act, renderHook } from '@testing-library/react';
import { StatusBar } from '../StatusBar';
import { useTranscribeState } from '@/stores/transcribeStore';

// ---------------------------------------------------------------------------
// StatusBar pills (previously untested; 2026-12-18 scan fixes):
// - the mode pill used to read "Fallback" on every idle page load (isRealtime
//   is false until a capture session opens) -> now it only shows while a
//   session is active and says "Batch fallback" when the live wire is down;
// - the "Transcribing" pill was unreachable because the page passes
//   isProcessing = isTranscribing || isTranslating and isProcessing was
//   tested first.
// ---------------------------------------------------------------------------

type Props = React.ComponentProps<typeof StatusBar>;

function renderBar(over: Partial<Props> = {}) {
  const props: Props = {
    isDesktop: false,
    isRealtime: false,
    isTranscribing: false,
    isProcessing: false,
    isDarkMode: false,
    onToggleDarkMode: vi.fn(),
    ...over,
  };
  return render(<StatusBar {...props} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  const { result, unmount } = renderHook(() => useTranscribeState());
  act(() => result.current.reset());
  unmount();
});

describe('StatusBar', () => {
  it('idle: no mode pill is shown (no misleading "Fallback" on page load)', () => {
    renderBar();

    expect(screen.getByText('Idle')).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.queryByText('Realtime')).not.toBeInTheDocument();
    expect(screen.queryByText('Fallback')).not.toBeInTheDocument();
    expect(screen.queryByText('Batch fallback')).not.toBeInTheDocument();
  });

  it('live capture: shows Realtime + Transcribing (Transcribing wins over Processing)', () => {
    renderBar({ isRealtime: true, isTranscribing: true, isProcessing: true });

    expect(screen.getByText('Realtime')).toBeInTheDocument();
    expect(screen.getByText('Transcribing')).toBeInTheDocument();
    expect(screen.queryByText('Processing')).not.toBeInTheDocument();
    expect(screen.queryByText('Batch fallback')).not.toBeInTheDocument();
  });

  it('transcribing without the live wire: says Batch fallback, not Realtime', () => {
    renderBar({ isRealtime: false, isTranscribing: true, isProcessing: true });

    expect(screen.getByText('Batch fallback')).toBeInTheDocument();
    expect(screen.queryByText('Realtime')).not.toBeInTheDocument();
  });

  it('translating after stop: shows Processing when not transcribing', () => {
    renderBar({ isProcessing: true, isTranscribing: false });

    expect(screen.getByText('Processing')).toBeInTheDocument();
    expect(screen.queryByText('Transcribing')).not.toBeInTheDocument();
  });

  it('recording state comes from the transcribe store and activates the mode pill', () => {
    const { result } = renderHook(() => useTranscribeState());
    const { rerender } = renderBar({ isRealtime: false });

    act(() => result.current.setRecording(true));
    rerender(
      <StatusBar
        isDesktop={false}
        isRealtime={false}
        isTranscribing={false}
        isProcessing={false}
        isDarkMode={false}
        onToggleDarkMode={vi.fn()}
      />
    );

    expect(screen.getByText('Recording')).toBeInTheDocument();
    expect(screen.getByText('Batch fallback')).toBeInTheDocument();

    rerender(
      <StatusBar
        isDesktop={false}
        isRealtime={true}
        isTranscribing={false}
        isProcessing={false}
        isDarkMode={false}
        onToggleDarkMode={vi.fn()}
      />
    );
    expect(screen.getByText('Realtime')).toBeInTheDocument();
  });

  it('desktop badge and the theme toggle label/callback', () => {
    const onToggleDarkMode = vi.fn();
    renderBar({ isDesktop: true, isDarkMode: true, onToggleDarkMode });

    expect(screen.getByText('Desktop Mode')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Light Mode' }));
    expect(onToggleDarkMode).toHaveBeenCalledTimes(1);
  });
});
