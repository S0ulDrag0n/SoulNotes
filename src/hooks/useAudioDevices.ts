// Hook for audio device management

import { useState, useEffect, useCallback, useRef } from 'react';
import { getPlatform } from '@/lib/platform';
import type { AudioDevice, CaptureMode, BackendCaptureMode } from '@/lib/types';

export type { CaptureMode };

/** How often the desktop picker rescans devices to notice newly plugged hardware. */
export const AUDIO_DEVICE_POLL_INTERVAL_MS = 3000;

export interface UseAudioDevicesReturn {
  micDevices: AudioDevice[];
  systemDevices: AudioDevice[];
  selectedMicDevice: string;
  selectedSystemDevice: string;
  captureMode: CaptureMode;
  isLoading: boolean;
  /** True only while a manual "Refresh devices" click is in flight. */
  isRefreshing: boolean;
  setSelectedMicDevice: (id: string) => void;
  setSelectedSystemDevice: (id: string) => void;
  setCaptureMode: (mode: CaptureMode) => void;
  /** Rescan input/output devices immediately. */
  refreshDevices: () => Promise<void>;
}

function sameDeviceList(a: AudioDevice[], b: AudioDevice[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].name !== b[i].name) return false;
  }
  return true;
}

/** Backend stores "mic"; the picker UI uses "microphone". */
export function toBackendCaptureMode(mode: CaptureMode): BackendCaptureMode {
  return mode === 'microphone' ? 'mic' : mode;
}

export function fromBackendCaptureMode(mode: string | undefined): CaptureMode | undefined {
  if (mode === 'mic' || mode === 'microphone') return 'microphone';
  if (mode === 'system' || mode === 'dual') return mode;
  return undefined;
}

// ---------------------------------------------------------------------
// Audio devices hook
// ---------------------------------------------------------------------
export function useAudioDevices(): UseAudioDevicesReturn {
  const [micDevices, setMicDevices] = useState<AudioDevice[]>([]);
  const [systemDevices, setSystemDevices] = useState<AudioDevice[]>([]);
  const [selectedMicDevice, setSelectedMicDevice] = useState('');
  const [selectedSystemDevice, setSelectedSystemDevice] = useState('');
  // Match web capture (microphone only) unless the saved config says otherwise.
  const [captureMode, setCaptureMode] = useState<CaptureMode>('microphone');
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);
  const platform = getPlatform();

  // ---------------------------------------------------------------------
  // Rescan devices (polling + manual refresh). Keeps the current selection
  // when that device is still connected, falls back to the first device when
  // it vanished (or when hardware appeared after an empty start), and avoids
  // state churn when the list is unchanged.
  // ---------------------------------------------------------------------
  const refreshDevicesCore = useCallback(
    async (showSpinner: boolean) => {
      if (!platform.isDesktop || inFlightRef.current) return;
      inFlightRef.current = true;
      if (showSpinner) setIsRefreshing(true);
      try {
        const [micDevicesResult, systemDevicesResult] = await Promise.all([
          platform.audioDevices.getAudioDevices(),
          platform.audioDevices.getSystemAudioDevices(),
        ]);
        setMicDevices((prev) =>
          sameDeviceList(prev, micDevicesResult) ? prev : micDevicesResult
        );
        setSystemDevices((prev) =>
          sameDeviceList(prev, systemDevicesResult) ? prev : systemDevicesResult
        );
        setSelectedMicDevice((prev) =>
          prev && micDevicesResult.some((d) => d.id === prev)
            ? prev
            : micDevicesResult[0]?.id ?? ''
        );
        setSelectedSystemDevice((prev) =>
          prev && systemDevicesResult.some((d) => d.id === prev)
            ? prev
            : systemDevicesResult[0]?.id ?? ''
        );
      } catch (err) {
        if (showSpinner) console.error('Failed to refresh audio devices:', err);
      } finally {
        inFlightRef.current = false;
        if (showSpinner) setIsRefreshing(false);
      }
    },
    [platform]
  );

  const refreshDevices = useCallback(async () => {
    await refreshDevicesCore(true);
  }, [refreshDevicesCore]);

  // ---------------------------------------------------------------------
  // Load devices and config on mount
  // ---------------------------------------------------------------------
  useEffect(() => {
    const loadDevices = async () => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setIsLoading(true);
      try {
        // getConfig returns {} on failure/no file; still fall back to the first
        // physical device in that case.
        const savedConfig = (await platform.audioDevices.getConfig()) ?? {};

        const micDevicesResult = await platform.audioDevices.getAudioDevices();
        setMicDevices(micDevicesResult);

        const systemDevicesResult = await platform.audioDevices.getSystemAudioDevices();
        setSystemDevices(systemDevicesResult);

        const savedMode = fromBackendCaptureMode(savedConfig.capture_mode);
        if (savedMode) setCaptureMode(savedMode);

        const savedMicExists =
          !!savedConfig.mic_device &&
          micDevicesResult.some((d) => d.id === savedConfig.mic_device);
        setSelectedMicDevice(
          savedMicExists ? savedConfig.mic_device! : micDevicesResult[0]?.id ?? ''
        );

        const savedSystemExists =
          !!savedConfig.system_audio_device &&
          systemDevicesResult.some((d) => d.id === savedConfig.system_audio_device);
        setSelectedSystemDevice(
          savedSystemExists ? savedConfig.system_audio_device! : systemDevicesResult[0]?.id ?? ''
        );
      } catch (err) {
        console.error('Failed to load audio devices:', err);
      } finally {
        inFlightRef.current = false;
        setIsLoading(false);
      }
    };

    // Only load if in desktop mode
    if (platform.isDesktop) {
      loadDevices();
    } else {
      setIsLoading(false);
    }
  }, [platform]);

  // Periodically rescan on desktop so plugging in a headset updates the picker
  // without a reload.
  useEffect(() => {
    if (!platform.isDesktop) return;
    const timer = setInterval(() => {
      void refreshDevicesCore(false);
    }, AUDIO_DEVICE_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [platform, refreshDevicesCore]);

  // ---------------------------------------------------------------------
  // Save device settings (debounced)
  // ---------------------------------------------------------------------
  const saveSettings = useCallback(async () => {
    if (!platform.isDesktop) return;

    try {
      await platform.audioDevices.saveDeviceSettings(
        selectedMicDevice || null,
        selectedSystemDevice || null,
        toBackendCaptureMode(captureMode)
      );
    } catch (err) {
      console.error('Failed to save device settings:', err);
    }
  }, [platform, selectedMicDevice, selectedSystemDevice, captureMode]);

  // Debounced save
  useEffect(() => {
    if (isLoading) return;

    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }

    saveTimeoutRef.current = setTimeout(() => {
      saveSettings();
    }, 1000);

    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [selectedMicDevice, selectedSystemDevice, captureMode, isLoading, saveSettings]);

  return {
    micDevices,
    systemDevices,
    selectedMicDevice,
    selectedSystemDevice,
    captureMode,
    isLoading,
    isRefreshing,
    setSelectedMicDevice,
    setSelectedSystemDevice,
    setCaptureMode,
    refreshDevices,
  };
}
