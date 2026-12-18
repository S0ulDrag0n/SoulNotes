// SoulNotes - Main page component
// Refactored to use Zustand stores

"use client";

import { useEffect, useCallback, useRef } from 'react';
import { isDesktopMode } from '@/utils/platform';
import { saveToFile, formatTranscriptForSave } from '@/utils/text';
import { bootstrapDesktopAudio } from '@/lib/desktop-bootstrap';
import { useRealtimeTranscription } from '@/hooks/useRealtimeTranscription';
import { useTranslation } from '@/hooks/useTranslation';
import { useSummarization } from '@/hooks/useSummarization';
import { useTheme } from '@/hooks/useTheme';
import { useAudioDevices, CaptureMode } from '@/hooks/useAudioDevices';
import { useTauriAudioCapture } from '@/hooks/useTauriAudioCapture';
import {
  createWsLiveChannel,
  resolveLiveWsUrl,
  setSttLiveChannelFactory,
} from '@/lib/stt/live';
import { createHttpLiveChannel, LIVE_RELAY_PATH } from '@/lib/stt/live-http';
import { toSourceLocale, fromSourceLocale, toTargetForm } from '@/lib/constants';

// Import stores
import { useAppState } from '@/stores/appStore';
import { useTranscribeState } from '@/stores/transcribeStore';

import { StatusBar } from '@/components/StatusBar';
import { CapturePanel } from '@/components/CapturePanel';
import { TranscriptPanel } from '@/components/TranscriptPanel';
import { TranslationPanel } from '@/components/TranslationPanel';
import { SummaryPanel } from '@/components/SummaryPanel';

export default function Home() {
  // Platform detection
  const isDesktop = isDesktopMode();

  // Theme from context
  const { isDarkMode, toggleDarkMode } = useTheme();

  // Get state from stores
  const {
    sourceLanguage,
    chineseVariant,
    targetLanguage,
    activePanel,
    realtimeConfig,
    setSourceLanguage,
    setTargetLanguage,
    setActivePanel,
    updateRealtimeConfig,
    updateTtsConfig,
  } = useAppState();

  const {
    isRecording,
    captureMode,
    selectedMicDevice,
    selectedSystemDevice,
    setRecording,
    setProcessing,
  } = useTranscribeState();

  // Derived language for API — always the full locale the STT server accepts
  const selectedLanguage = toSourceLocale(sourceLanguage, chineseVariant);

  // ---------------------------------------------------------------------
  // Hooks
  // ---------------------------------------------------------------------
  
  // Audio device selection (desktop only)
  const {
    micDevices,
    systemDevices,
  } = useAudioDevices();
  
  // Use refs to ensure we always have the latest values in callbacks
  const captureModeRef = useRef<CaptureMode>(captureMode);
  const selectedMicDeviceRef = useRef<string | null>(selectedMicDevice);
  const selectedSystemDeviceRef = useRef<string | null>(selectedSystemDevice);
  
  // Update refs when values change
  useEffect(() => {
    captureModeRef.current = captureMode;
  }, [captureMode]);
  
  useEffect(() => {
    selectedMicDeviceRef.current = selectedMicDevice;
  }, [selectedMicDevice]);
  
  useEffect(() => {
    selectedSystemDeviceRef.current = selectedSystemDevice;
  }, [selectedSystemDevice]);
  
  // Tauri audio capture (desktop only)
  const {
    startCapture,
    stopCapture,
    setOnAudioChunk,
  } = useTauriAudioCapture();
  
  // Realtime transcription - use external audio in desktop mode
  const {
    isRealtime,
    isTranscribing,
    transcript,
    transcriptMessages,
    startTranscription,
    stopTranscription,
    sendAudioData,
    clearTranscript,
    warmConnection,
    sttDegraded,
    sttLastError,
    sttOnFallback,
  } = useRealtimeTranscription({
    baseUrl: realtimeConfig.baseUrl,
    model: realtimeConfig.transcribeModel,
    language: selectedLanguage,
    useExternalAudio: isDesktop,
    backendId: realtimeConfig.backendId,
    relayPath: realtimeConfig.relayPath,
    ...(realtimeConfig.apiToken ? { apiToken: realtimeConfig.apiToken } : {}),
    sttFallback: realtimeConfig.sttFallback,
  });

  const {
    translation,
    translationMessages,
    isTranslating,
    triggerTranslate,
    clearTranslation,
  } = useTranslation({
    sourceLanguage: selectedLanguage,
    targetLanguage: targetLanguage,
  });

  const {
    summary,
    isSummarizing,
    triggerSummarize,
    clearSummary,
  } = useSummarization();
  
  // Connect Tauri audio capture to transcription (desktop only)
  useEffect(() => {
    if (!isDesktop) return;

    // No per-chunk logging here: this callback fires ~6×/s on desktop, and
    // the old console.error lines flooded the console / dev overlay
    // (2026-12-18 scan).
    setOnAudioChunk((pcm16: Int16Array) => {
      sendAudioData(pcm16);
    });
  }, [isDesktop, setOnAudioChunk, sendAudioData]);

  // Reset recording state and stop audio capture on UNMOUNT ONLY — this is
  // the "user navigated away while recording" path. The old effect listed
  // isRecording / stopTranscription / stopCapture in its deps, so its cleanup
  // ran on every recording toggle: a SECOND stopTranscription() (and, on
  // desktop, stopCapture()) fired right after every Stop click (2026-12-18
  // scan). The latest values live in a ref; the cleanup effect has no deps.
  const unmountCleanupRef = useRef<() => void>(() => {});
  useEffect(() => {
    unmountCleanupRef.current = () => {
      if (!isRecording) return;
      setRecording(false);
      stopTranscription();
      // In desktop mode, also stop Tauri audio capture
      if (isDesktop) {
        void stopCapture();
      }
    };
  });
  useEffect(() => () => unmountCleanupRef.current(), []);

  // ---------------------------------------------------------------------
  // Effects
  // ---------------------------------------------------------------------

  // Desktop bootstrap (Phase 2): read the Rust `get_config`, layer it over the
  // constants defaults in the store, and install the tauri-plugin-http STT
  // transports once. The static export has no /api/config route, so this is
  // desktop's config path — with NO config file the built-in defaults already
  // point at http://10.61.46.95:10109 / nemotron-asr-stream / breeze-tts2.
  useEffect(() => {
    if (!isDesktop) return;
    void bootstrapDesktopAudio();
  }, [isDesktop]);

  // Load config on mount. Desktop's get_config bootstrap (above) layers
  // machine-local overrides on top of these server-resolved values.
  useEffect(() => {
    const loadConfig = async () => {
      try {
        const response = await fetch('/api/config');
        if (!response.ok) return;
        const data = await response.json();
        updateRealtimeConfig({
          baseUrl: data.sttBaseUrl ?? realtimeConfig.baseUrl,
          transcribeModel: data.sttTranscribeModel ?? realtimeConfig.transcribeModel,
          defaultLanguage: data.sttTranscribeLanguage ?? realtimeConfig.defaultLanguage,
          backendId: data.sttBackend ?? realtimeConfig.backendId,
          relayPath: data.sttRelayPath ?? realtimeConfig.relayPath,
          hasApiToken: data.sttHasApiToken ?? realtimeConfig.hasApiToken,
          // GPU-contention fallback posture + banner gate (server-resolved)
          sttFallback: data.sttFallback ?? realtimeConfig.sttFallback,
          sttDegradedUiBanner: data.sttDegradedUiBanner ?? realtimeConfig.sttDegradedUiBanner,
        });
        // Speech pin (audio.cpp /v1/audio/speech) — used by useTTS.
        if (data.ttsModel || data.ttsVoice) {
          updateTtsConfig({
            ...(data.ttsModel ? { model: data.ttsModel } : {}),
            ...(data.ttsVoice ? { voice: data.ttsVoice } : {}),
          });
        }
        // Live streaming partials (web posture). Web's duplex bridge to `/live`
        // ships INSIDE this server (`/api/stt/live`), so web capture streams by
        // default with the batch path as its ladder; `stt_live_ws_url` overrides
        // that with an external WebSocket bridge. Desktop's bridge is compiled
        // into the app and installed by bootstrapDesktopAudio, so nothing here
        // may touch the factory on desktop.
        if (!isDesktop && data.sttLiveEnabled !== false) {
          if (data.sttLiveWsUrl) {
            const wsUrl = resolveLiveWsUrl(String(data.sttLiveWsUrl), window.location);
            setSttLiveChannelFactory((params, onEvent) =>
              Promise.resolve(createWsLiveChannel(wsUrl, params, onEvent)),
            );
          } else {
            const relayPath =
              typeof data.sttLiveRelayPath === 'string' ? data.sttLiveRelayPath : LIVE_RELAY_PATH;
            setSttLiveChannelFactory((params, onEvent) =>
              createHttpLiveChannel(params, onEvent, relayPath),
            );
          }
        }
        // Set initial language from config if available — normalize the
        // locale (zh-CN) to the store's (zh, variant) pair so the dropdown
        // can actually DISPLAY it (a raw 'zh-CN' matches no option and the
        // browser silently falls back to showing "English").
        if (data.sttTranscribeLanguage) {
          const seed = fromSourceLocale(String(data.sttTranscribeLanguage));
          setSourceLanguage(seed.language, seed.chineseVariant);
        }
      } catch {
        // Ignore config fetch failures
      }
    };
    loadConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Trigger translation when transcript changes. With source === target
  // there is nothing to translate (and the LLM 503s or echoes) — skip and
  // let summarization fall back to the transcript below. The comparison
  // normalizes forms first: capture speaks 'zh-CN'/'zh-TW' while the target
  // dropdown speaks 'zh-simplified'/'zh-traditional', and raw string
  // equality let Chinese→Chinese slip through as "different".
  const translationNeeded = toTargetForm(selectedLanguage) !== targetLanguage;
  useEffect(() => {
    if (translationNeeded && transcript.trim()) {
      triggerTranslate(transcript);
    }
  }, [transcript, triggerTranslate, translationNeeded]);

  // Summarization normally runs on the TRANSLATED text (so the summary is
  // in the target language); with no translation step, run on the transcript.
  useEffect(() => {
    if (!translationNeeded) {
      // Drop stale translations from a previous language pair.
      clearTranslation();
    }
  }, [translationNeeded, clearTranslation]);

  useEffect(() => {
    if (isRecording) return;
    const summaryInput = translationNeeded ? translation : transcript;
    if (summaryInput.trim()) {
      triggerSummarize(summaryInput);
    }
  }, [isRecording, translation, transcript, translationNeeded, triggerSummarize]);

  const isProcessing = isTranscribing || isTranslating;

  // Publish the processing state into the transcribe store: CapturePanel
  // reads it to show "Processing…" and to keep Start disabled while the
  // pipeline settles. Nothing wrote isProcessing before, so that UI state
  // was permanently false (2026-12-18 scan).
  useEffect(() => {
    setProcessing(isProcessing);
  }, [isProcessing, setProcessing]);

  // ---------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------

  const handleStartRecording = useCallback(async () => {
    if (activePanel === 'summary') {
      setActivePanel('translation');
    }
    setRecording(true);

    // A new recording is a fresh session: the transcription hook wipes the
    // transcript/messages on start, so drop the stale translation + summary
    // alongside it (they used to linger until new text arrived; 2026-12-18
    // scan).
    clearTranslation();
    clearSummary();
    
    // Use refs to get the latest values (avoids stale closure issues)
    const currentCaptureMode = captureModeRef.current;
    const currentMicDevice = selectedMicDeviceRef.current;
    const currentSystemDevice = selectedSystemDeviceRef.current;
    
    try {
      // Start transcription WebSocket connection
      await startTranscription();
      
      // In desktop mode, also start Tauri audio capture
      if (isDesktop) {
        await startCapture(currentCaptureMode, currentMicDevice || undefined, currentSystemDevice || undefined);
      }
    } catch (err) {
      console.error('[Page] Failed to start recording:', err);
      setRecording(false);
    }
  }, [activePanel, startTranscription, isDesktop, startCapture, setActivePanel, setRecording, clearTranslation, clearSummary]);

  const handleStopRecording = useCallback(async () => {
    setRecording(false);
    stopTranscription();
    
    // In desktop mode, also stop Tauri audio capture
    if (isDesktop) {
      await stopCapture();
    }
    
    setActivePanel('summary');
  }, [stopTranscription, isDesktop, stopCapture, setActivePanel, setRecording]);

  const handleToggleDarkMode = useCallback(() => {
    toggleDarkMode();
  }, [toggleDarkMode]);

  const handleSave = useCallback(async (content: string, filename: string) => {
    await saveToFile(content, filename);
  }, []);

  const handleTranscriptSave = useCallback(async () => {
    const content = formatTranscriptForSave(transcriptMessages);
    await saveToFile(content, 'transcript.md');
  }, [transcriptMessages]);

  const handleTranslationSave = useCallback(async () => {
    const content = translationMessages.map(m => m.text).join(' ');
    await saveToFile(content, 'translation.md');
  }, [translationMessages]);

  const handleTranscriptClear = useCallback(() => {
    // Translation and summary are derived from the transcript — clearing the
    // source must clear them too instead of leaving stale text on screen.
    clearTranscript();
    clearTranslation();
    clearSummary();
  }, [clearTranscript, clearTranslation, clearSummary]);

  const handleTranslationClear = useCallback(() => {
    clearTranslation();
  }, [clearTranslation]);

  // ---------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------
  return (
    <div className="min-h-screen bg-[radial-gradient(1200px_circle_at_15%_-10%,#fff3c4_0%,#f7efe2_38%,#efe8da_100%)] text-[#1f1c16] dark:bg-[radial-gradient(1200px_circle_at_15%_-10%,#2a2117_0%,#13100c_45%,#0c0a08_100%)] dark:text-[#f6f1e6]">
      <main className="mx-auto w-full max-w-6xl px-6 py-12">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.32em] text-[#8b7a5a] dark:text-[#c9b89f]">
              SoulNotes
            </p>
            <h1 className="text-3xl font-semibold text-[#1b1a16] dark:text-[#f4e9da] sm:text-4xl">
              Live Transcribe. Translate. Summarize.
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-[#524637] dark:text-[#c8b7a0]">
              Capture realtime speech, translate on the fly, and get structured notes
              without leaving the page.
            </p>
          </div>
          <StatusBar
            isDesktop={isDesktop}
            isRealtime={isRealtime}
            isTranscribing={isTranscribing}
            isProcessing={isProcessing}
            isDarkMode={isDarkMode}
            onToggleDarkMode={handleToggleDarkMode}
          />
        </header>

        {/* Capture Panel - Full Width */}
        <section className="mt-10">
          <CapturePanel
            isDesktop={isDesktop}
            micDevices={micDevices}
            systemDevices={systemDevices}
            onStartRecording={handleStartRecording}
            onStopRecording={handleStopRecording}
            onWarmConnection={isDesktop ? warmConnection : undefined}
            sttDegraded={sttDegraded}
            sttLastError={sttLastError}
            sttOnFallback={sttOnFallback}
            sttFallback={realtimeConfig.sttFallback}
            sttShowDegradedBanner={realtimeConfig.sttDegradedUiBanner}
          />
        </section>

        {/* Transcript and Translation Panels - Side by Side */}
        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <TranscriptPanel
            transcriptMessages={transcriptMessages}
            isTranscribing={isTranscribing}
            sourceLanguage={selectedLanguage}
            targetLanguage={targetLanguage}
            onSave={handleTranscriptSave}
            onClear={handleTranscriptClear}
          />

          <TranslationPanel
            translationMessages={translationMessages}
            isTranslating={isTranslating}
            sourceLanguage={selectedLanguage}
            targetLanguage={targetLanguage}
            onTargetLanguageChange={setTargetLanguage}
            onSave={handleTranslationSave}
            onClear={handleTranslationClear}
          />
        </div>

        {/* Summary Panel - Below */}
        <section className="mt-6">
          <SummaryPanel
            summary={summary}
            isSummarizing={isSummarizing}
            onSave={handleSave}
          />
        </section>
      </main>
    </div>
  );
}