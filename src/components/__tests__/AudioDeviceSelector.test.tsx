// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { AudioDeviceSelector } from '../AudioDeviceSelector';

// ---------------------------------------------------------------------------
// AudioDeviceSelector (desktop capture controls) — first suite.
// Pure props component: renders nothing on web, mode toggle + per-mode device
// dropdowns on desktop, and a mic-only mode for conversation.
// ---------------------------------------------------------------------------

type Props = React.ComponentProps<typeof AudioDeviceSelector>;

const mics = [
  { id: 'mic-1', name: 'Microphone 1' },
  { id: 'mic-2', name: 'Microphone 2' },
];
const systems = [{ id: 'spk-1', name: 'Speakers' }];

function renderSelector(over: Partial<Props> = {}) {
  const props: Props = {
    isDesktop: true,
    micDevices: mics,
    systemDevices: systems,
    selectedMicDevice: 'mic-1',
    selectedSystemDevice: 'spk-1',
    captureMode: 'dual',
    onMicDeviceChange: vi.fn(),
    onSystemDeviceChange: vi.fn(),
    onCaptureModeChange: vi.fn(),
    ...over,
  };
  return { ...render(<AudioDeviceSelector {...props} />), props };
}

describe('AudioDeviceSelector', () => {
  it('renders nothing on web (isDesktop=false)', () => {
    const { container } = renderSelector({ isDesktop: false });
    expect(container).toBeEmptyDOMElement();
  });

  it('mode buttons switch capture mode', () => {
    const { props } = renderSelector({ captureMode: 'dual' });

    fireEvent.click(screen.getByRole('button', { name: /Mic/ }));
    fireEvent.click(screen.getByRole('button', { name: /System/ }));
    fireEvent.click(screen.getByRole('button', { name: /Both/ }));

    expect(props.onCaptureModeChange.mock.calls).toEqual([['microphone'], ['system'], ['dual']]);
  });

  it('shows both dropdowns in dual mode and calls the device callbacks', () => {
    const { props } = renderSelector({ captureMode: 'dual' });

    const selects = screen.getAllByRole('combobox');
    expect(selects).toHaveLength(2);
    expect(selects[0]).toHaveValue('mic-1');
    expect(selects[1]).toHaveValue('spk-1');

    fireEvent.change(selects[0], { target: { value: 'mic-2' } });
    fireEvent.change(selects[1], { target: { value: 'spk-1' } });
    expect(props.onMicDeviceChange).toHaveBeenCalledWith('mic-2');
    expect(props.onSystemDeviceChange).toHaveBeenCalledWith('spk-1');
    expect(screen.getByText('Capture both microphone and system audio')).toBeInTheDocument();
  });

  it('microphone mode hides the system dropdown; system mode hides the mic dropdown', () => {
    const { rerender, props } = renderSelector({ captureMode: 'microphone' });
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    expect(screen.getByText('Capture from your microphone only')).toBeInTheDocument();

    rerender(<AudioDeviceSelector {...props} captureMode="system" />);
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    expect(screen.queryByText(/Microphone Device/)).not.toBeInTheDocument();
    expect(screen.getByText(/System Audio Device/)).toBeInTheDocument();
    expect(screen.getByText('Capture system audio output only')).toBeInTheDocument();
  });

  it('renders a "No devices found" placeholder when lists are empty', () => {
    renderSelector({ captureMode: 'microphone', micDevices: [] });
    expect(screen.getByText('No devices found')).toBeInTheDocument();
  });

  it('refresh button rescans devices and shows a busy state', () => {
    const onRefreshDevices = vi.fn();
    const { rerender, props } = renderSelector({ onRefreshDevices, isRefreshing: false });
    const button = screen.getByRole('button', { name: 'Refresh audio devices' });
    fireEvent.click(button);
    expect(onRefreshDevices).toHaveBeenCalledTimes(1);

    rerender(
      <AudioDeviceSelector {...props} onRefreshDevices={onRefreshDevices} isRefreshing={true} />,
    );
    expect(screen.getByRole('button', { name: 'Refresh audio devices' })).toBeDisabled();
    expect(screen.getByText('Refreshing…')).toBeInTheDocument();
  });

  it('microphoneOnly mode renders just the mic picker (no mode buttons)', () => {
    const { props } = renderSelector({ microphoneOnly: true, captureMode: 'dual' });

    expect(screen.queryByRole('button', { name: /Both/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'mic-2' } });
    expect(props.onMicDeviceChange).toHaveBeenCalledWith('mic-2');
  });
});
