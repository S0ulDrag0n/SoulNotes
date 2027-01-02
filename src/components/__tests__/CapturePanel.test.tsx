// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent, act, renderHook } from '@testing-library/react';
import { CapturePanel } from '../CapturePanel';
import { useAppStoreInternal } from '@/stores/appStore';
import { useTranscribeState } from '@/stores/transcribeStore';

// ---------------------------------------------------------------------------
// CapturePanel (first suite; 2026-12-18 scan fixes):
// - the source-language select is now DISABLED while recording (switching it
//   mid-recording silently kept the old wire language);
// - the Processing state comes from the transcribe store, which the page now
//   actually publishes (it used to be permanently false).
// AudioDeviceSelector + SttHealthBadge are stubbed; the REAL zustand stores
// are exercised.
// ---------------------------------------------------------------------------

vi.mock('../AudioDeviceSelector', () => ({ AudioDeviceSelector: () => null }));
vi.mock('../SttHealthBadge', () => ({
  SttHealthBadge: ({ degraded }: { degraded?: boolean }) => (
    <span data-testid="health-stub">{degraded ? 'degraded' : 'ok'}</span>
  ),
}));

type Props = React.ComponentProps<typeof CapturePanel>;

function renderPanel(over: Partial<Props> = {}) {
  const props: Props = {
    isDesktop: false,
    micDevices: [],
    systemDevices: [],
    onStartRecording: vi.fn(),
    onStopRecording: vi.fn(),
    ...over,
  };
  return { ...render(<CapturePanel {...props} />), props };
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppStoreInternal.getState().resetToDefaults();
  const { result, unmount } = renderHook(() => useTranscribeState());
  act(() => result.current.reset());
  unmount();
});

describe('CapturePanel', () => {
  describe('source language select', () => {
    it('is enabled while idle and maps Chinese variants into the store pair', () => {
      renderPanel();
      expect(screen.getByLabelText(/Source Language/i)).toBeEnabled();

      fireEvent.change(screen.getByLabelText(/Source Language/i), { target: { value: 'zh-CN' } });
      expect(useAppStoreInternal.getState()).toMatchObject({
        sourceLanguage: 'zh',
        chineseVariant: 'simplified',
      });

      fireEvent.change(screen.getByLabelText(/Source Language/i), { target: { value: 'zh-TW' } });
      expect(useAppStoreInternal.getState()).toMatchObject({
        sourceLanguage: 'zh',
        chineseVariant: 'traditional',
      });
    });

    it('a plain language code lands directly in the store', () => {
      renderPanel();
      fireEvent.change(screen.getByLabelText(/Source Language/i), { target: { value: 'ja' } });
      expect(useAppStoreInternal.getState().sourceLanguage).toBe('ja');
    });

    it('is DISABLED while recording (mid-recording change was a silent no-op)', () => {
      const store = renderHook(() => useTranscribeState());
      renderPanel();
      expect(screen.getByLabelText(/Source Language/i)).toBeEnabled();

      act(() => store.result.current.setRecording(true));
      const select = screen.getByLabelText(/Source Language/i);
      expect(select).toBeDisabled();
      expect(select).toHaveAttribute('title', 'Stop recording to change the source language');
    });
  });

  describe('recording controls', () => {
    it('idle: Start is enabled, Stop is disabled; clicks reach the callbacks', () => {
      const { props } = renderPanel();

      const start = screen.getByRole('button', { name: 'Start Recording' });
      const stop = screen.getByRole('button', { name: 'Stop Recording' });
      expect(start).toBeEnabled();
      expect(stop).toBeDisabled();

      fireEvent.click(start);
      expect(props.onStartRecording).toHaveBeenCalledTimes(1);
    });

    it('recording: Start shows Recording… and is disabled; Stop is enabled', () => {
      const store = renderHook(() => useTranscribeState());
      const { props } = renderPanel();

      act(() => store.result.current.setRecording(true));

      const start = screen.getByRole('button', { name: 'Recording…' });
      expect(start).toBeDisabled();
      const stop = screen.getByRole('button', { name: 'Stop Recording' });
      expect(stop).toBeEnabled();
      fireEvent.click(stop);
      expect(props.onStopRecording).toHaveBeenCalledTimes(1);
    });

    it('processing (store state published by the page): Start shows Processing… and is disabled', () => {
      const store = renderHook(() => useTranscribeState());
      renderPanel();

      act(() => store.result.current.setProcessing(true));

      const start = screen.getByRole('button', { name: 'Processing…' });
      expect(start).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Start Recording' })).not.toBeInTheDocument();
    });

    it('hover/focus pre-warms the connection when the prop is provided', () => {
      const onWarmConnection = vi.fn();
      renderPanel({ onWarmConnection });

      const start = screen.getByRole('button', { name: 'Start Recording' });
      fireEvent.pointerEnter(start);
      fireEvent.focus(start);
      expect(onWarmConnection).toHaveBeenCalledTimes(2);
    });
  });

  describe('file transcription drop zone', () => {
    it('choosing a file calls onFileTranscribe and shows progress/error states', () => {
      const onFileTranscribe = vi.fn();
      const { rerender, props } = renderPanel({ onFileTranscribe });
      const file = new File(['audio'], 'meeting.mp3', { type: 'audio/mpeg' });

      fireEvent.change(screen.getByLabelText('Audio, video, or transcript file'), {
        target: { files: [file] },
      });
      expect(onFileTranscribe).toHaveBeenCalledWith(file);

      rerender(
        <CapturePanel
          {...props}
          onFileTranscribe={onFileTranscribe}
          isFileTranscribing={true}
          fileProgress="Transcribing part 1 of 2…"
          fileError="Something failed"
        />,
      );
      expect(screen.getByText('Transcribing part 1 of 2…')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('Something failed');
      expect(screen.getByRole('button', { name: /Transcribing…/ })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Start Recording' })).toBeDisabled();
    });

    it('dropping a file calls onFileTranscribe, and uploads are disabled while recording', () => {
      const onFileTranscribe = vi.fn();
      renderPanel({ onFileTranscribe });
      const file = new File(['wav'], 'call.wav', { type: 'audio/wav' });
      fireEvent.drop(screen.getByTestId('capture-panel'), {
        dataTransfer: { files: [file], dropEffect: '' },
      });
      expect(onFileTranscribe).toHaveBeenCalledWith(file);

      onFileTranscribe.mockClear();
      const store = renderHook(() => useTranscribeState());
      act(() => store.result.current.setRecording(true));
      fireEvent.drop(screen.getByTestId('capture-panel'), {
        dataTransfer: { files: [file], dropEffect: '' },
      });
      expect(onFileTranscribe).not.toHaveBeenCalled();
    });
  });

  describe('recording timer', () => {
    it('shows elapsed duration while recording and hides/resets it when stopped', () => {
      vi.useFakeTimers();
      try {
        const store = renderHook(() => useTranscribeState());
        renderPanel();
        expect(screen.queryByTestId('recording-timer')).not.toBeInTheDocument();

        act(() => store.result.current.setRecording(true));
        expect(screen.getByTestId('recording-timer')).toHaveAttribute('role', 'timer');
        expect(screen.getByTestId('recording-timer')).toHaveTextContent('00:00');

        act(() => {
          vi.advanceTimersByTime(1000);
        });
        expect(screen.getByTestId('recording-timer')).toHaveTextContent('00:01');

        act(() => {
          vi.advanceTimersByTime(61000);
        });
        expect(screen.getByTestId('recording-timer')).toHaveTextContent('01:02');

        act(() => store.result.current.setRecording(false));
        expect(screen.queryByTestId('recording-timer')).not.toBeInTheDocument();

        // A new recording starts from 00:00 again.
        act(() => store.result.current.setRecording(true));
        expect(screen.getByTestId('recording-timer')).toHaveTextContent('00:00');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('call detection prompt', () => {
    it('shows the detected app, starts recording, and can be dismissed', () => {
      const onStartRecording = vi.fn();
      const onCallDismiss = vi.fn();
      renderPanel({
        callDetectedApps: ['Zoom'],
        onCallDismiss,
        onStartRecording,
      });
      const banner = screen.getByTestId('call-detected-banner');
      expect(banner).toHaveTextContent('Zoom is using your microphone');
      expect(banner).toHaveTextContent('nothing is recorded until you click Start');

      fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
      expect(onStartRecording).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(onCallDismiss).toHaveBeenCalledTimes(1);
    });

    it('is hidden with no detected apps and while recording', () => {
      const { rerender, props } = renderPanel();
      expect(screen.queryByTestId('call-detected-banner')).not.toBeInTheDocument();

      rerender(<CapturePanel {...props} callDetectedApps={['Teams', 'msedge']} onCallDismiss={vi.fn()} />);
      expect(screen.getByTestId('call-detected-banner')).toHaveTextContent('Teams, msedge are using your microphone');

      const store = renderHook(() => useTranscribeState());
      act(() => store.result.current.setRecording(true));
      expect(screen.queryByTestId('call-detected-banner')).not.toBeInTheDocument();
    });
  });

  describe('degraded banner', () => {
    it('shows the fallback copy with the fallback model when running on the fallback server', () => {
      renderPanel({
        sttOnFallback: true,
        sttFallback: { model: 'nemotron-asr-stream' } as never,
      });

      const banner = screen.getByTestId('stt-degraded-banner');
      expect(banner).toHaveTextContent('Running on the STT fallback server');
      expect(banner).toHaveTextContent('model: nemotron-asr-stream');
    });

    it('shows the degraded copy when the primary is unhealthy but not yet failed over', () => {
      renderPanel({ sttDegraded: true });
      expect(screen.getByTestId('stt-degraded-banner')).toHaveTextContent('Transcription is degraded');
    });

    it('is hidden when healthy OR when the banner gate is off', () => {
      const { rerender, props } = renderPanel();
      expect(screen.queryByTestId('stt-degraded-banner')).not.toBeInTheDocument();

      rerender(<CapturePanel {...props} sttDegraded={true} sttShowDegradedBanner={false} />);
      expect(screen.queryByTestId('stt-degraded-banner')).not.toBeInTheDocument();
    });
  });
});
