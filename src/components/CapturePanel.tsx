// Capture panel component - source language and recording controls
// Refactored to use Zustand stores

import { AudioDeviceSelector } from './AudioDeviceSelector';
import { SttHealthBadge } from './SttHealthBadge';
import { useAppState } from '@/stores/appStore';
import { useTranscribeState } from '@/stores/transcribeStore';
import { toSourceLocale } from '@/lib/constants';
import type { SttFallbackConfig } from '@/lib/stt/failover';
import type { AudioDevice } from '@/lib/types';

export type ChineseVariant = 'simplified' | 'traditional';

interface CapturePanelProps {
  isDesktop: boolean;
  // Audio device props (still passed from parent - could be moved to store later)
  micDevices: AudioDevice[];
  systemDevices: AudioDevice[];
  // Event handlers
  onStartRecording: () => void;
  onStopRecording: () => void;
  /** Pre-warm the transcription WebSocket (called on Start button hover/focus) */
  onWarmConnection?: () => void;
  /** Live capture is retrying after a transient STT failure (health badge). */
  sttDegraded?: boolean;
  /** Last realtime STT failure message from the capture pipeline. */
  sttLastError?: string | null;
  /** Live capture is running on the configured fallback STT server this session. */
  sttOnFallback?: boolean;
  /** The configured fallback posture (for the banner fallback model line). */
  sttFallback?: SttFallbackConfig | null;
  /** Banner gate (stt_degraded_ui_banner). */
  sttShowDegradedBanner?: boolean;
}

export function CapturePanel({
  isDesktop,
  micDevices,
  systemDevices,
  onStartRecording,
  onStopRecording,
  onWarmConnection,
  sttDegraded = false,
  sttLastError = null,
  sttOnFallback = false,
  sttFallback = null,
  sttShowDegradedBanner = true,
}: CapturePanelProps) {
  // Get state from stores
  const { sourceLanguage, chineseVariant, setSourceLanguage } = useAppState();
  const {
    isRecording,
    isProcessing,
    selectedMicDevice,
    selectedSystemDevice,
    captureMode,
    setMicDevice,
    setSystemDevice,
    setCaptureMode,
  } = useTranscribeState();

  const selectedLanguage = toSourceLocale(sourceLanguage, chineseVariant);

  const showDegradedBanner =
    sttShowDegradedBanner && (sttOnFallback || sttDegraded);

  return (
    <div className="rounded-2xl border border-black/10 bg-white/80 p-6 shadow-[0_20px_60px_-50px_rgba(51,41,25,0.6)] backdrop-blur dark:border-white/10 dark:bg-[#15120d]/85">
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[#1f1c16] dark:text-[#f3e9d8]">Capture</h2>
            <p className="text-sm text-[#6b5a3f] dark:text-[#c8b7a0]">
              Choose the source language and start recording.
            </p>
          </div>
          <SttHealthBadge
            degraded={sttDegraded}
            liveError={sttLastError}
            onFallback={sttOnFallback}
          />
        </div>
        {showDegradedBanner && (
          <div
            data-testid="stt-degraded-banner"
            role="status"
            className="rounded-xl border border-[#c98a1e]/40 bg-[#c98a1e]/10 px-4 py-3 text-sm dark:border-[#c98a1e]/30 dark:bg-[#c98a1e]/10"
          >
            <p className="font-medium text-[#6b4a10] dark:text-[#e8c98c]">
              {sttOnFallback ? 'Running on the STT fallback server' : 'Transcription is degraded'}
            </p>
            <p className="mt-0.5 text-xs text-[#6b4a10]/90 dark:text-[#e8c98c]/90">
              {sttOnFallback
                ? `Live capture moved to the configured fallback STT server${sttFallback?.model ? ` (model: ${sttFallback.model})` : ''} after repeated primary failures. Transcription keeps working at reduced quality; stopping and restarting recording tries the primary again.`
                : 'The STT server is unhealthy, so live capture keeps retrying in the background. If a fallback STT server is configured, capture switches to it after the retry budget.'}
            </p>
          </div>
        )}
        <label className="flex flex-col gap-2 text-sm font-medium text-[#5c4d39] dark:text-[#d6c5ad]">
          Source Language
          <select
            value={selectedLanguage}
            onChange={(event) => {
              const value = event.target.value;
              if (value === 'zh-CN') {
                setSourceLanguage('zh', 'simplified');
                return;
              }
              if (value === 'zh-TW') {
                setSourceLanguage('zh', 'traditional');
                return;
              }
              setSourceLanguage(value);
            }}
            disabled={isRecording}
            title={isRecording ? 'Stop recording to change the source language' : undefined}
            className="rounded-xl border border-[#d7c7a7] bg-white px-3 py-2 text-sm text-[#2a241b] focus:outline-none focus:ring-2 focus:ring-[#f3b34b] disabled:cursor-not-allowed disabled:opacity-60 dark:border-[#3b2f1d] dark:bg-[#1b1711] dark:text-[#f6f1e6]"
          >
            <option value="en">English</option>
            <option value="es">Spanish</option>
            <option value="fr">French</option>
            <option value="de">German</option>
            <option value="it">Italian</option>
            <option value="pt">Portuguese</option>
            <option value="ja">Japanese</option>
            <option value="ko">Korean</option>
            <option value="zh-CN">Chinese (Simplified)</option>
            <option value="zh-TW">Chinese (Traditional)</option>
            <option value="ar">Arabic</option>
          </select>
        </label>

        {/* Audio Device Selector - Only in desktop mode */}
        <AudioDeviceSelector
          isDesktop={isDesktop}
          micDevices={micDevices}
          systemDevices={systemDevices}
          selectedMicDevice={selectedMicDevice ?? ''}
          selectedSystemDevice={selectedSystemDevice ?? ''}
          captureMode={captureMode}
          onMicDeviceChange={setMicDevice}
          onSystemDeviceChange={setSystemDevice}
          onCaptureModeChange={setCaptureMode}
        />

        <div className="flex flex-wrap gap-3">
          <button
            onClick={onStartRecording}
            onPointerEnter={onWarmConnection}
            onFocus={onWarmConnection}
            disabled={isRecording || isProcessing}
            className="flex-1 rounded-xl bg-[#1f1c16] px-4 py-2 text-sm font-semibold text-[#f6e9cc] transition hover:bg-[#342d22] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#f6e9cc] dark:text-[#1f1c16] dark:hover:bg-[#e9d3a7]"
          >
            {isRecording ? 'Recording…' : isProcessing ? 'Processing…' : 'Start Recording'}
          </button>
          <button
            onClick={onStopRecording}
            disabled={!isRecording}
            className="flex-1 rounded-xl border border-[#1f1c16] px-4 py-2 text-sm font-semibold text-[#1f1c16] transition hover:bg-[#1f1c16] hover:text-[#f6e9cc] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#f6e9cc] dark:text-[#f6e9cc] dark:hover:bg-[#f6e9cc] dark:hover:text-[#1f1c16]"
          >
            Stop Recording
          </button>
        </div>
      </div>
    </div>
  );
}
