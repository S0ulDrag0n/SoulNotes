// Capture panel component - source language and recording controls
// Refactored to use Zustand stores

import { AudioDeviceSelector } from './AudioDeviceSelector';
import { SttHealthBadge } from './SttHealthBadge';
import { useAppState } from '@/stores/appStore';
import { useTranscribeState } from '@/stores/transcribeStore';
import { toSourceLocale } from '@/lib/constants';
import type { SttFallbackConfig } from '@/lib/stt/failover';
import type { AudioDevice } from '@/lib/types';
import { MicIcon, SlidersIcon, SquareIcon } from './icons';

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
    <div className="sn-card sn-card-pad">
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="sn-h2 flex items-center gap-2.5">
              <span
                aria-hidden="true"
                className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--sn-accent-bg)] text-[var(--sn-accent)]"
              >
                <SlidersIcon size={16} />
              </span>
              Capture
            </h2>
            <p className="sn-muted mt-1.5 text-sm">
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
            className="sn-alert sn-alert-warn"
          >
            <p className="font-semibold">
              {sttOnFallback ? 'Running on the STT fallback server' : 'Transcription is degraded'}
            </p>
            <p className="mt-1 text-xs leading-relaxed opacity-90">
              {sttOnFallback
                ? `Live capture moved to the configured fallback STT server${sttFallback?.model ? ` (model: ${sttFallback.model})` : ''} after repeated primary failures. Transcription keeps working at reduced quality; stopping and restarting recording tries the primary again.`
                : 'The STT server is unhealthy, so live capture keeps retrying in the background. If a fallback STT server is configured, capture switches to it after the retry budget.'}
            </p>
          </div>
        )}
        <label className="sn-field text-sm font-medium text-[var(--sn-ink)]">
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
            className="sn-input max-w-xs"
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

        <div className="flex flex-wrap gap-3 pt-1">
          <button
            type="button"
            onClick={onStartRecording}
            onPointerEnter={onWarmConnection}
            onFocus={onWarmConnection}
            disabled={isRecording || isProcessing}
            className="sn-btn sn-btn-primary sn-btn-lg flex-1"
          >
            {isRecording ? (
              <span aria-hidden="true" className="h-2 w-2 animate-pulse rounded-full bg-[var(--sn-danger)]" />
            ) : (
              !isProcessing && <MicIcon size={16} />
            )}
            {isRecording ? 'Recording…' : isProcessing ? 'Processing…' : 'Start Recording'}
          </button>
          <button
            type="button"
            onClick={onStopRecording}
            disabled={!isRecording}
            className="sn-btn sn-btn-danger sn-btn-lg flex-1"
          >
            <SquareIcon size={14} />
            Stop Recording
          </button>
        </div>
      </div>
    </div>
  );
}
