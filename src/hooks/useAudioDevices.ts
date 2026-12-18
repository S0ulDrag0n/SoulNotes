// Hook for audio device management

import { useState, useEffect, useCallback, useRef } from 'react';
import { getPlatform } from '@/lib/platform';
import type { AudioDevice, CaptureMode, BackendCaptureMode } from '@/lib/types';

export type { CaptureMode };

export interface UseAudioDevicesReturn {
  micDevices: AudioDevice[];
  systemDevices: AudioDevice[];
  selectedMicDevice: string;
  selectedSystemDevice: string;
  captureMode: CaptureMode;
  isLoading: boolean;
  setSelectedMicDevice: (id: string) => void;
  setSelectedSystemDevice: (id: string) => void;
  setCaptureMode: (mode: CaptureMode) => void;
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

  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const platform = getPlatform();

  // ---------------------------------------------------------------------
  // Load devices and config on mount
  // ---------------------------------------------------------------------
  useEffect(() => {
    const loadDevices = async () => {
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
    setSelectedMicDevice,
    setSelectedSystemDevice,
    setCaptureMode,
  };
}
