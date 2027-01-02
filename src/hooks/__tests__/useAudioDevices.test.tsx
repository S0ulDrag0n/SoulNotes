// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import { AUDIO_DEVICE_POLL_INTERVAL_MS, useAudioDevices } from '../useAudioDevices';

// ---------------------------------------------------------------------------
// useAudioDevices is the desktop device-picker brain: load saved config,
// normalize capture_mode ('mic' <-> 'microphone'), fall back to the first
// real device when a saved id has vanished, and debounced-save (1s) the
// selection back to the backend. Untested until 2026-12-14.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  platform: null as unknown,
  getConfig: vi.fn(),
  getAudioDevices: vi.fn(),
  getSystemAudioDevices: vi.fn(),
  saveDeviceSettings: vi.fn(),
}));

vi.mock('@/lib/platform', () => ({
  getPlatform: () => h.platform,
}));

function desktopPlatform(isDesktop = true) {
  h.platform = {
    isDesktop,
    audioDevices: {
      getConfig: h.getConfig,
      getAudioDevices: h.getAudioDevices,
      getSystemAudioDevices: h.getSystemAudioDevices,
      saveDeviceSettings: h.saveDeviceSettings,
    },
  };
}

const micA = { id: 'micA', name: 'Mic A' };
const micB = { id: 'micB', name: 'Mic B' };
const spk1 = { id: 'spk1', name: 'Speakers 1' };
const spk2 = { id: 'spk2', name: 'Speakers 2' };

/** Drain the mount-load promise chain (getConfig -> devices -> setState). */
async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  desktopPlatform();
  h.getConfig.mockResolvedValue(null);
  h.getAudioDevices.mockResolvedValue([micA, micB]);
  h.getSystemAudioDevices.mockResolvedValue([spk1, spk2]);
  h.saveDeviceSettings.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useAudioDevices', () => {
  it('desktop: loads both device lists and defaults each selection to the first device', async () => {
    const { result } = renderHook(() => useAudioDevices());
    await flush();

    expect(result.current.micDevices).toEqual([micA, micB]);
    expect(result.current.systemDevices).toEqual([spk1, spk2]);
    expect(result.current.selectedMicDevice).toBe('micA');
    expect(result.current.selectedSystemDevice).toBe('spk1');
    expect(result.current.captureMode).toBe('microphone'); // default, no saved config (web parity)
    expect(result.current.isLoading).toBe(false);
  });

  it('desktop: empty saved config ({}) still defaults both selections to the first device', async () => {
    h.getConfig.mockResolvedValue({});

    const { result } = renderHook(() => useAudioDevices());
    await flush();

    expect(result.current.selectedMicDevice).toBe('micA');
    expect(result.current.selectedSystemDevice).toBe('spk1');
    expect(result.current.captureMode).toBe('microphone');
  });

  it('desktop: applies saved config, normalizing backend "mic" and replacing dead device ids', async () => {
    h.getConfig.mockResolvedValue({
      capture_mode: 'mic',
      mic_device: 'ghost-mic', // unplugged since the save
      system_audio_device: 'spk2',
    });

    const { result } = renderHook(() => useAudioDevices());
    await flush();

    expect(result.current.captureMode).toBe('microphone'); // normalized
    expect(result.current.selectedMicDevice).toBe('micA'); // saved id gone -> first
    expect(result.current.selectedSystemDevice).toBe('spk2'); // saved id alive
  });

  it('desktop: settles into a debounced autosave of the loaded selection (backend form)', async () => {
    h.getConfig.mockResolvedValue({ capture_mode: 'mic', mic_device: 'micB', system_audio_device: 'spk2' });

    const { result } = renderHook(() => useAudioDevices());
    await flush();

    expect(h.saveDeviceSettings).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    // "microphone" normalizes back to "mic" on the way out.
    expect(h.saveDeviceSettings).toHaveBeenCalledTimes(1);
    expect(h.saveDeviceSettings).toHaveBeenCalledWith('micB', 'spk2', 'mic');

    // A later picker change re-arms the debounce and coalesces.
    act(() => result.current.setSelectedMicDevice('micA'));
    await act(async () => {
      vi.advanceTimersByTime(999);
      await Promise.resolve();
    });
    expect(h.saveDeviceSettings).toHaveBeenCalledTimes(1);
    act(() => result.current.setCaptureMode('system'));
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(h.saveDeviceSettings).toHaveBeenCalledTimes(2);
    expect(h.saveDeviceSettings).toHaveBeenLastCalledWith('micA', 'spk2', 'system');
  });

  it('unmounting cancels the pending autosave', async () => {
    const { result, unmount } = renderHook(() => useAudioDevices());
    await flush();
    // Let the post-load autosave land first.
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(h.saveDeviceSettings).toHaveBeenCalledTimes(1);

    act(() => result.current.setSelectedMicDevice('micB'));
    unmount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });

    // The pending edit one never fires.
    expect(h.saveDeviceSettings).toHaveBeenCalledTimes(1);
  });

  it('desktop: polls for newly connected devices and keeps a still-connected selection', async () => {
    const { result } = renderHook(() => useAudioDevices());
    await flush();
    act(() => result.current.setSelectedMicDevice('micB'));

    const newMic = { id: 'mic-usb', name: 'USB Headset' };
    const newSpk = { id: 'spk-usb', name: 'USB Speakers' };
    h.getAudioDevices.mockResolvedValue([micA, micB, newMic]);
    h.getSystemAudioDevices.mockResolvedValue([spk1, spk2, newSpk]);

    await act(async () => {
      vi.advanceTimersByTime(AUDIO_DEVICE_POLL_INTERVAL_MS);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });

    expect(h.getAudioDevices).toHaveBeenCalledTimes(2);
    expect(result.current.micDevices).toEqual([micA, micB, newMic]);
    expect(result.current.systemDevices).toEqual([spk1, spk2, newSpk]);
    expect(result.current.selectedMicDevice).toBe('micB'); // user choice preserved
    expect(result.current.selectedSystemDevice).toBe('spk1');
  });

  it('desktop: manual refresh rescans immediately and replaces a vanished selection', async () => {
    const { result } = renderHook(() => useAudioDevices());
    await flush();
    act(() => {
      result.current.setSelectedMicDevice('micB');
      result.current.setSelectedSystemDevice('spk2');
    });

    h.getAudioDevices.mockResolvedValue([micA]);
    h.getSystemAudioDevices.mockResolvedValue([]);

    await act(async () => {
      await result.current.refreshDevices();
    });

    expect(result.current.micDevices).toEqual([micA]);
    expect(result.current.selectedMicDevice).toBe('micA');
    expect(result.current.systemDevices).toEqual([]);
    expect(result.current.selectedSystemDevice).toBe('');
    expect(result.current.isRefreshing).toBe(false);
  });

  it('web: never touches the device backend and reports not-loading', async () => {
    desktopPlatform(false);

    const { result } = renderHook(() => useAudioDevices());
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(5000);
      await Promise.resolve();
    });

    expect(result.current.isLoading).toBe(false);
    expect(h.getConfig).not.toHaveBeenCalled();
    expect(h.saveDeviceSettings).not.toHaveBeenCalled();
    expect(result.current.micDevices).toEqual([]);
  });

  it('a device-load failure is logged, clears the spinner, and leaves empty lists', async () => {
    h.getAudioDevices.mockRejectedValue(new Error('enumerate denied'));

    const { result } = renderHook(() => useAudioDevices());
    await flush();

    expect(result.current.isLoading).toBe(false);
    expect(result.current.micDevices).toEqual([]);
    expect(result.current.systemDevices).toEqual([]);
    expect(console.error).toHaveBeenCalledWith('Failed to load audio devices:', expect.any(Error));
  });

  it('an autosave rejection is swallowed (picker keeps working)', async () => {
    h.saveDeviceSettings.mockRejectedValue(new Error('ipc down'));

    const { result } = renderHook(() => useAudioDevices());
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });

    expect(h.saveDeviceSettings).toHaveBeenCalledTimes(1);
    expect(result.current.isLoading).toBe(false); // no crash, no stuck state
  });
});
