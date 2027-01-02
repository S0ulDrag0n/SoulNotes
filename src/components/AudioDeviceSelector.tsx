// Audio device selector component for desktop mode

import { CaptureMode } from '@/hooks/useAudioDevices';
import { AudioLinesIcon, MicIcon, RefreshIcon, VolumeIcon } from './icons';

interface AudioDeviceSelectorProps {
  isDesktop: boolean;
  micDevices: { id: string; name: string }[];
  systemDevices: { id: string; name: string }[];
  selectedMicDevice: string;
  selectedSystemDevice: string;
  captureMode: CaptureMode;
  onMicDeviceChange: (id: string) => void;
  onSystemDeviceChange: (id: string) => void;
  onCaptureModeChange: (mode: CaptureMode) => void;
  /** If true, only show microphone selector (for conversation mode) */
  microphoneOnly?: boolean;
  /** Rescan audio devices (desktop only). */
  onRefreshDevices?: () => void;
  isRefreshing?: boolean;
}

function RefreshDevicesButton({
  onRefreshDevices,
  isRefreshing,
}: {
  onRefreshDevices?: () => void;
  isRefreshing?: boolean;
}) {
  if (!onRefreshDevices) return null;
  return (
    <button
      type="button"
      onClick={onRefreshDevices}
      disabled={isRefreshing}
      className="sn-btn sn-btn-ghost sn-btn-sm shrink-0"
      title="Rescan audio devices"
      aria-label="Refresh audio devices"
    >
      <RefreshIcon size={13} className={isRefreshing ? 'animate-spin' : ''} />
      {isRefreshing ? 'Refreshing…' : 'Refresh'}
    </button>
  );
}

export function AudioDeviceSelector({
  isDesktop,
  micDevices,
  systemDevices,
  selectedMicDevice,
  selectedSystemDevice,
  captureMode,
  onMicDeviceChange,
  onSystemDeviceChange,
  onCaptureModeChange,
  microphoneOnly = false,
  onRefreshDevices,
  isRefreshing = false,
}: AudioDeviceSelectorProps) {
  if (!isDesktop) return null;

  // In microphoneOnly mode, we only show the mic device selector
  if (microphoneOnly) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end gap-2">
          <label className="sn-field min-w-0 flex-1 text-xs">
            <span className="sn-label flex items-center gap-1.5"><MicIcon size={13} /> Microphone Device</span>
            <select
              value={selectedMicDevice}
              onChange={(e) => onMicDeviceChange(e.target.value)}
              className="sn-input max-w-xs"
            >
              {micDevices.map((device) => (
                <option key={device.id} value={device.id}>
                  {device.name}
                </option>
              ))}
              {micDevices.length === 0 && (
                <option value="">No devices found</option>
              )}
            </select>
          </label>
          <RefreshDevicesButton
            onRefreshDevices={onRefreshDevices}
            isRefreshing={isRefreshing}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="sn-field">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="sn-label text-sm">Audio Source</span>
          <RefreshDevicesButton
            onRefreshDevices={onRefreshDevices}
            isRefreshing={isRefreshing}
          />
        </div>
        <div className="sn-tabs w-full sm:w-auto">
          <button
            type="button"
            onClick={() => onCaptureModeChange('microphone')}
            className={`sn-tab flex-1 ${captureMode === 'microphone' ? 'sn-tab-active' : ''}`}
          >
            <MicIcon size={14} /> Mic
          </button>
          <button
            type="button"
            onClick={() => onCaptureModeChange('system')}
            className={`sn-tab flex-1 ${captureMode === 'system' ? 'sn-tab-active' : ''}`}
          >
            <VolumeIcon size={14} /> System
          </button>
          <button
            type="button"
            onClick={() => onCaptureModeChange('dual')}
            className={`sn-tab flex-1 ${captureMode === 'dual' ? 'sn-tab-active' : ''}`}
          >
            <AudioLinesIcon size={14} /> Both
          </button>
        </div>
      </div>

      {/* Device selection dropdowns */}
      <div className="grid gap-2 sm:grid-cols-2">
        {/* Microphone device selector */}
        {(captureMode === 'microphone' || captureMode === 'dual') && (
          <label className="sn-field text-xs">
            <span className="sn-label flex items-center gap-1.5"><MicIcon size={13} /> Microphone Device</span>
            <select
              value={selectedMicDevice}
              onChange={(e) => onMicDeviceChange(e.target.value)}
              className="sn-input"
            >
              {micDevices.map((device) => (
                <option key={device.id} value={device.id}>
                  {device.name}
                </option>
              ))}
              {micDevices.length === 0 && (
                <option value="">No devices found</option>
              )}
            </select>
          </label>
        )}

        {/* System audio device selector */}
        {(captureMode === 'system' || captureMode === 'dual') && (
          <label className="sn-field text-xs">
            <span className="sn-label flex items-center gap-1.5"><VolumeIcon size={13} /> System Audio Device</span>
            <select
              value={selectedSystemDevice}
              onChange={(e) => onSystemDeviceChange(e.target.value)}
              className="sn-input"
            >
              {systemDevices.map((device) => (
                <option key={device.id} value={device.id}>
                  {device.name}
                </option>
              ))}
              {systemDevices.length === 0 && (
                <option value="">No devices found</option>
              )}
            </select>
          </label>
        )}
      </div>

      <p className="text-xs sn-faint">
        {captureMode === 'microphone'
          ? 'Capture from your microphone only'
          : captureMode === 'system'
          ? 'Capture system audio output only'
          : 'Capture both microphone and system audio'}
      </p>
    </div>
  );
}
