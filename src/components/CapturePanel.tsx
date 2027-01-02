// Capture panel component - source language and recording controls
// Refactored to use Zustand stores

import { useRef, useState } from 'react';
import { AudioDeviceSelector } from './AudioDeviceSelector';
import { SttHealthBadge } from './SttHealthBadge';
import { formatRecordingDuration, useRecordingTimer } from '@/hooks/useRecordingTimer';
import { useAppState } from '@/stores/appStore';
import { useTranscribeState } from '@/stores/transcribeStore';
import { toSourceLocale } from '@/lib/constants';
import type { SttFallbackConfig } from '@/lib/stt/failover';
import type { AudioDevice } from '@/lib/types';
import { AudioLinesIcon, MicIcon, SlidersIcon, SquareIcon } from './icons';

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
  /** Transcribe an uploaded/dropped audio or video file instead of the mic. */
  onFileTranscribe?: (file: File) => void;
  isFileTranscribing?: boolean;
  fileProgress?: string | null;
  fileError?: string | null;
  /** Desktop call detection: apps currently using a microphone (prompt only). */
  callDetectedApps?: string[];
  onCallDismiss?: () => void;
  /** Rescan the audio device lists (desktop). */
  onRefreshDevices?: () => void;
  isRefreshingDevices?: boolean;
  /** Shared recording elapsed time (page-level timer; fallback ticks locally). */
  recordingElapsedSeconds?: number;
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
  onFileTranscribe,
  isFileTranscribing = false,
  fileProgress = null,
  fileError = null,
  callDetectedApps = [],
  onCallDismiss,
  onRefreshDevices,
  isRefreshingDevices = false,
  recordingElapsedSeconds,
}: CapturePanelProps) {
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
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
  const internalElapsedSeconds = useRecordingTimer(isRecording);
  const elapsedSeconds = recordingElapsedSeconds ?? internalElapsedSeconds;

  const showDegradedBanner =
    sttShowDegradedBanner && (sttOnFallback || sttDegraded);
  const canUploadFile = Boolean(onFileTranscribe) && !isRecording && !isProcessing && !isFileTranscribing;

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!onFileTranscribe) return;
    event.preventDefault();
    if (!canUploadFile) return;
    event.dataTransfer.dropEffect = 'copy';
    setIsDraggingFile(true);
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setIsDraggingFile(false);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!onFileTranscribe) return;
    event.preventDefault();
    setIsDraggingFile(false);
    if (!canUploadFile) return;
    const file = event.dataTransfer.files?.[0];
    if (file) onFileTranscribe(file);
  };

  const handleFileInput = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) onFileTranscribe?.(file);
  };

  return (
    <div
      data-testid="capture-panel"
      className={`sn-card sn-card-pad transition-shadow ${
        isDraggingFile ? 'ring-2 ring-[var(--sn-accent)] shadow-[0_0_0_4px_var(--sn-accent-bg)]' : ''
      }`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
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
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {isRecording && (
              <span
                role="timer"
                aria-label="Recording duration"
                data-testid="recording-timer"
                className="sn-chip sn-chip-danger font-mono tabular-nums"
              >
                <span className="sn-live-dot" aria-hidden="true" />
                {formatRecordingDuration(elapsedSeconds)}
              </span>
            )}
            <SttHealthBadge
              degraded={sttDegraded}
              liveError={sttLastError}
              onFallback={sttOnFallback}
            />
          </div>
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
        {!isRecording && callDetectedApps.length > 0 && (
          <div
            data-testid="call-detected-banner"
            role="status"
            className="sn-alert sn-alert-info flex flex-wrap items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <p className="text-sm font-semibold">
                {callDetectedApps.join(', ')} {callDetectedApps.length === 1 ? 'is' : 'are'} using your microphone
              </p>
              <p className="mt-1 text-xs leading-relaxed opacity-90">
                Start recording to transcribe this call? Detection only watches which app uses the
                microphone — nothing is recorded until you click Start.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onStartRecording}
                disabled={isProcessing || isFileTranscribing}
                className="sn-btn sn-btn-primary sn-btn-sm"
              >
                Start recording
              </button>
              {onCallDismiss && (
                <button
                  type="button"
                  onClick={onCallDismiss}
                  className="sn-btn sn-btn-ghost sn-btn-sm"
                >
                  Dismiss
                </button>
              )}
            </div>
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
          onRefreshDevices={onRefreshDevices}
          isRefreshing={isRefreshingDevices}
        />

        <div className="flex flex-wrap gap-3 pt-1">
          <button
            type="button"
            onClick={onStartRecording}
            onPointerEnter={onWarmConnection}
            onFocus={onWarmConnection}
            disabled={isRecording || isProcessing || isFileTranscribing}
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

        {onFileTranscribe && (
          <div className="flex flex-col gap-2" role="group" aria-label="File transcription">
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-[var(--sn-border)] px-3 py-3 text-sm">
              <AudioLinesIcon size={16} className="shrink-0 text-[var(--sn-muted)]" />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-[var(--sn-ink)]">
                  Transcribe an audio or video file, or import a transcript
                </p>
                <p className="sn-muted text-xs">
                  Drop a file here, or choose one — WAV, MP3, M4A, OGG, FLAC, MP4, WebM (up to 100 MB / 30 min)
                  or a WebVTT / SRT transcript (.vtt, .srt).
                </p>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,video/*,.wav,.mp3,.m4a,.aac,.ogg,.oga,.opus,.flac,.weba,.webm,.mp4,.m4v,.mov,.mkv,.vtt,.srt,text/vtt,application/x-subrip"
                className="hidden"
                aria-label="Audio, video, or transcript file"
                onChange={handleFileInput}
                disabled={!canUploadFile}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={!canUploadFile}
                className="sn-btn sn-btn-ghost sn-btn-sm"
                title={isRecording ? 'Stop recording to upload a file' : 'Choose an audio, video, or transcript file'}
              >
                {isFileTranscribing ? (
                  <span className="sn-spinner sn-spinner-sm" />
                ) : (
                  <AudioLinesIcon size={14} />
                )}
                {isFileTranscribing ? 'Transcribing…' : 'Choose file'}
              </button>
            </div>
            {isFileTranscribing && fileProgress && (
              <p role="status" aria-live="polite" className="sn-muted text-xs">
                {fileProgress}
              </p>
            )}
            {fileError && (
              <div role="alert" className="sn-alert sn-alert-error">
                {fileError}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
