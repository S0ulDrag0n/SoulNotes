// SoulNotes - Main page component
// Refactored to use Zustand stores

"use client";

import { useEffect, useCallback, useRef, useState } from 'react';
import { useIsDesktopMode } from '@/hooks/useIsDesktopMode';
import { saveToFile, formatTranscriptForSave } from '@/utils/text';
import { useMultiSourceTranscription } from '@/hooks/useMultiSourceTranscription';
import { useTranslation } from '@/hooks/useTranslation';
import { useSummarization } from '@/hooks/useSummarization';
import { useFileTranscription } from '@/hooks/useFileTranscription';
import { useSessionHistory } from '@/hooks/useSessionHistory';
import { useSpeakerIdentity } from '@/hooks/useSpeakerIdentity';
import { useMicLabel } from '@/hooks/useMicLabel';
import { useSessionChat } from '@/hooks/useSessionChat';
import { useCallDetection } from '@/hooks/useCallDetection';
import { useFullscreenMode } from '@/hooks/useFullscreenMode';
import { useRecordingTimer } from '@/hooks/useRecordingTimer';
import { loadSpeakerIdentity } from '@/lib/speaker/identity-service';
import { newSessionId, sessionMessagesToLive } from '@/lib/session-db';
import { isSupportedTranscriptFile } from '@/lib/transcript-import';
import { formatSessionMarkdown, sessionMarkdownFilename } from '@/lib/session-export';
import { isLanguageSeedLocked, lockLanguageSeed } from '@/lib/language-seed';
import type { SessionKind, TranscriptSessionRecord } from '@/types/session';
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
import { SessionHistoryPanel } from '@/components/SessionHistoryPanel';
import { SessionChatPanel } from '@/components/SessionChatPanel';
import { FullscreenStudio } from '@/components/FullscreenStudio';
import { SpeakerPanel } from '@/components/SpeakerPanel';
import { WorkspaceDrawer } from '@/components/WorkspaceDrawer';
import { ClockIcon, MaximizeIcon, MessageIcon, UsersIcon } from '@/components/icons';

export default function Home() {
  // Platform detection
  const isDesktop = useIsDesktopMode();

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

  // Desktop call detection (prompt only; never records by itself).
  const callDetection = useCallDetection(isRecording);
  // Shared recording clock (CapturePanel + full-screen presentation overlay).
  const recordingElapsedSeconds = useRecordingTimer(isRecording);
  const fullscreen = useFullscreenMode();

  // ---------------------------------------------------------------------
  // Hooks
  // ---------------------------------------------------------------------
  
  // Audio device selection (desktop only)
  const {
    micDevices,
    systemDevices,
    refreshDevices: refreshAudioDevices,
    isRefreshing: isRefreshingDevices,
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
  
  // Realtime transcription — desktop runs separate mic/system pipelines
  // (queued client-side) so sources stay separate and source-tagged.
  const {
    isRealtime,
    isTranscribing,
    transcript,
    transcriptMessages,
    startTranscription,
    stopTranscription,
    sendAudioData,
    clearTranscript,
    importTranscript,
    setTranscriptMessages,
    warmConnection,
    sttDegraded,
    sttLastError,
    sttOnFallback,
  } = useMultiSourceTranscription({
    baseUrl: realtimeConfig.baseUrl,
    model: realtimeConfig.transcribeModel,
    language: selectedLanguage,
    backendId: realtimeConfig.backendId,
    relayPath: realtimeConfig.relayPath,
    ...(realtimeConfig.apiToken ? { apiToken: realtimeConfig.apiToken } : {}),
    sttFallback: realtimeConfig.sttFallback,
    isDesktop,
  });

  const {
    translation,
    translationMessages,
    isTranslating,
    triggerTranslate,
    clearTranslation,
    restoreTranslation,
  } = useTranslation({
    sourceLanguage: selectedLanguage,
    targetLanguage: targetLanguage,
  });

  const {
    summary,
    isSummarizing,
    triggerSummarize,
    clearSummary,
    restoreSummary,
  } = useSummarization();

  const {
    isTranscribing: isFileTranscribing,
    progress: fileProgress,
    error: fileError,
    clearError: clearFileError,
    transcribe: transcribeFile,
  } = useFileTranscription();

  const {
    sessions,
    isLoading: historyLoading,
    persist: persistSession,
    rename: renameSession,
    remove: removeSession,
    clear: clearHistory,
  } = useSessionHistory();

  // Ask-across-sessions chat state lives here so closing the drawer keeps it.
  const chat = useSessionChat(sessions);

  // Active persisted session identity. Created lazily when content exists;
  // cleared on a fresh recording / clear / file import / loaded session.
  const activeSessionIdRef = useRef<string | null>(null);
  const activeSessionKindRef = useRef<SessionKind>('live');
  const historyAutoLoadedRef = useRef(false);

  // Speaker labels (opt-in; loads its own voice model in a worker when on).
  const speaker = useSpeakerIdentity();
  useEffect(() => {
    void loadSpeakerIdentity();
  }, []);
  // "This is me": name shown for lines captured from the user's microphone.
  const { micLabel, setMicLabel } = useMicLabel();

  // Session history, speakers, and "ask across sessions" live in a side drawer
  // opened from the header, so none of them adds height to the page itself.
  type DrawerKind = 'history' | 'speakers' | 'chat';
  const [drawer, setDrawer] = useState<DrawerKind | null>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const speakersButtonRef = useRef<HTMLButtonElement>(null);
  const askButtonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<DrawerKind | null>(null);
  const closeDrawer = useCallback(() => {
    const closing = drawerRef.current;
    setDrawer(null);
    // Hand focus back to the button that opened the drawer.
    requestAnimationFrame(() => {
      const trigger =
        closing === 'speakers'
          ? speakersButtonRef
          : closing === 'chat'
            ? askButtonRef
            : historyButtonRef;
      trigger.current?.focus();
    });
  }, []);
  const openDrawer = useCallback((which: DrawerKind) => {
    drawerRef.current = which;
    setDrawer(which);
  }, []);
  useEffect(() => {
    drawerRef.current = drawer;
  }, [drawer]);

  const persistCurrentSession = useCallback(async () => {
    const hasFinal = transcriptMessages.some(
      (m) => m.text.trim() && !(m.isStreaming ?? m.id.startsWith('streaming-')),
    );
    if (!hasFinal && !transcript.trim()) return;
    const id = activeSessionIdRef.current ?? newSessionId();
    activeSessionIdRef.current = id;
    try {
      await persistSession({
        id,
        kind: activeSessionKindRef.current,
        sourceLanguage: selectedLanguage,
        targetLanguage,
        transcript,
        transcriptMessages,
        translation,
        translationMessages,
        summary,
      });
    } catch (err) {
      console.error('[Page] Failed to save session history:', err);
    }
  }, [
    persistSession,
    selectedLanguage,
    targetLanguage,
    transcript,
    transcriptMessages,
    translation,
    translationMessages,
    summary,
  ]);

  // Debounced autosave: transcripts from live capture + uploaded files and
  // their translation/summary updates all persist into the same session row.
  useEffect(() => {
    const hasFinal = transcriptMessages.some(
      (m) => m.text.trim() && !(m.isStreaming ?? m.id.startsWith('streaming-')),
    );
    if (!hasFinal && !transcript.trim()) return;
    const timer = setTimeout(() => {
      void persistCurrentSession();
    }, 600);
    return () => clearTimeout(timer);
  }, [persistCurrentSession, transcriptMessages, transcript, translation, translationMessages, summary]);

  // Connect Tauri audio capture to transcription (desktop only)
  useEffect(() => {
    if (!isDesktop) return;

    // No per-chunk logging here: this callback fires ~6×/s on desktop, and
    // the old console.error lines flooded the console / dev overlay
    // (2026-12-18 scan).
    setOnAudioChunk((pcm16: Int16Array, _rate: number, source: string) => {
      sendAudioData(pcm16, source === 'system' ? 'system' : 'mic');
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

  // Load config on mount (web only). Desktop's Rust `get_config` bootstrap is
  // owned by DesktopRuntimeInit; hitting /api/config there would race it with
  // server/dev-server values.
  useEffect(() => {
    if (isDesktop) return;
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
        // Do not clobber a restored history session's languages when the
        // config fetch resolves after the auto-reopen effect.
        if (data.sttTranscribeLanguage && !isLanguageSeedLocked()) {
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
    activeSessionIdRef.current = null;
    activeSessionKindRef.current = 'live';
    clearFileError();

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
      // Start the active source pipeline(s) (desktop dual starts mic + system).
      await startTranscription(currentCaptureMode);

      // In desktop mode, also start Tauri audio capture
      if (isDesktop) {
        await startCapture(currentCaptureMode, currentMicDevice || undefined, currentSystemDevice || undefined);
      }
    } catch (err) {
      console.error('[Page] Failed to start recording:', err);
      setRecording(false);
    }
  }, [activePanel, startTranscription, isDesktop, startCapture, setActivePanel, setRecording, clearTranslation, clearSummary, clearFileError]);

  const handleStopRecording = useCallback(async () => {
    setRecording(false);
    stopTranscription();
    
    // In desktop mode, also stop Tauri audio capture
    if (isDesktop) {
      await stopCapture();
    }
    
    void persistCurrentSession();
    setActivePanel('summary');
  }, [stopTranscription, isDesktop, stopCapture, setActivePanel, setRecording, persistCurrentSession]);

  const handleSave = useCallback(async (content: string, filename: string) => {
    await saveToFile(content, filename);
  }, []);

  const handleTranscriptSave = useCallback(async () => {
    const content = formatTranscriptForSave(
      transcriptMessages.map((message) => ({
        ...message,
        speakerName:
          (message.source === 'mic' && micLabel.trim()) ||
          (message.speakerId
            ? speaker.speakerLabel(message.speakerId) ?? message.speakerName ?? null
            : message.speakerName ?? null),
      })),
    );
    await saveToFile(content, 'transcript.md');
  }, [transcriptMessages, speaker.speakerLabel, micLabel]);

  const handleTranslationSave = useCallback(async () => {
    const content = translationMessages.map(m => m.text).join(' ');
    await saveToFile(content, 'translation.md');
  }, [translationMessages]);

  const handleTranscriptClear = useCallback(() => {
    // Keep whatever was already spoken in history before clearing the board.
    if (transcript.trim() || transcriptMessages.length > 0) {
      void persistCurrentSession();
    }
    activeSessionIdRef.current = null;
    activeSessionKindRef.current = 'live';
    clearFileError();
    // Translation and summary are derived from the transcript — clearing the
    // source must clear them too instead of leaving stale text on screen.
    clearTranscript();
    clearTranslation();
    clearSummary();
  }, [persistCurrentSession, transcript, transcriptMessages, clearFileError, clearTranscript, clearTranslation, clearSummary]);

  const handleFileTranscribe = useCallback(async (file: File) => {
    if (isRecording || isFileTranscribing) return;
    if (activePanel === 'summary') {
      setActivePanel('translation');
    }
    const messages = await transcribeFile(file, {
      baseUrl: realtimeConfig.baseUrl,
      model: realtimeConfig.transcribeModel,
      language: selectedLanguage,
      ...(realtimeConfig.apiToken ? { apiToken: realtimeConfig.apiToken } : {}),
    });
    if (!messages) return;
    activeSessionIdRef.current = null;
    activeSessionKindRef.current = isSupportedTranscriptFile(file) ? 'transcript' : 'file';
    clearTranslation();
    clearSummary();
    importTranscript(messages);
  }, [
    isRecording,
    isFileTranscribing,
    activePanel,
    setActivePanel,
    transcribeFile,
    realtimeConfig.baseUrl,
    realtimeConfig.transcribeModel,
    realtimeConfig.apiToken,
    selectedLanguage,
    clearTranslation,
    clearSummary,
    importTranscript,
  ]);

  const restoreSessionToWorkspace = useCallback((session: TranscriptSessionRecord) => {
    if (isRecording) return;
    activeSessionIdRef.current = session.id;
    activeSessionKindRef.current = session.kind;
    // The session's own languages must win over any boot-time config seed
    // that resolves later (web /api/config or desktop get_config).
    lockLanguageSeed();
    const seed = fromSourceLocale(session.sourceLanguage);
    setSourceLanguage(seed.language, seed.chineseVariant);
    setTargetLanguage(session.targetLanguage);
    clearFileError();
    clearTranslation();
    clearSummary();
    importTranscript(sessionMessagesToLive(session));
    const languageKey = `${session.sourceLanguage}|${session.targetLanguage}`;
    restoreTranslation(
      session.translation,
      session.translationMessages.map((m) => ({
        id: m.id,
        text: m.text,
        timestamp: new Date(m.timestamp),
      })),
      session.transcript,
      languageKey,
    );
    const summaryInput =
      toTargetForm(session.sourceLanguage) !== session.targetLanguage
        ? session.translation
        : session.transcript;
    restoreSummary(session.summary, summaryInput);
  }, [
    isRecording,
    setSourceLanguage,
    setTargetLanguage,
    clearFileError,
    clearTranslation,
    clearSummary,
    importTranscript,
    restoreTranslation,
    restoreSummary,
  ]);

  const handleLoadSession = restoreSessionToWorkspace;

  // On first visit/refresh, reopen the most recent saved session (hydrating
  // its saved translation/summary so no LLM calls are made just to view it).
  useEffect(() => {
    if (historyLoading || historyAutoLoadedRef.current) return;
    historyAutoLoadedRef.current = true;
    if (isRecording || sessions.length === 0) return;
    if (transcript.trim() || transcriptMessages.length > 0) return;
    restoreSessionToWorkspace(sessions[0]);
  }, [historyLoading, sessions, isRecording, transcript, transcriptMessages, restoreSessionToWorkspace]);

  const handleExportSession = useCallback(async (session: TranscriptSessionRecord) => {
    const markdown = formatSessionMarkdown(session, {
      speakerLabel: speaker.speakerLabel,
      micLabel,
    });
    await saveToFile(markdown, sessionMarkdownFilename(session.title));
  }, [speaker.speakerLabel, micLabel]);

  const handleRenameSession = useCallback(async (id: string, title: string) => {
    try {
      await renameSession(id, title);
    } catch (err) {
      console.error('[Page] Failed to rename session:', err);
    }
  }, [renameSession]);

  const handleDeleteSession = useCallback(async (id: string) => {
    try {
      await removeSession(id);
      if (activeSessionIdRef.current === id) {
        activeSessionIdRef.current = null;
        activeSessionKindRef.current = 'live';
        clearTranscript();
        clearTranslation();
        clearSummary();
      }
    } catch (err) {
      console.error('[Page] Failed to delete session:', err);
    }
  }, [removeSession, clearTranscript, clearTranslation, clearSummary]);

  const handleClearAllHistory = useCallback(async () => {
    try {
      await clearHistory();
      activeSessionIdRef.current = null;
      activeSessionKindRef.current = 'live';
      clearFileError();
      clearTranscript();
      clearTranslation();
      clearSummary();
    } catch (err) {
      console.error('[Page] Failed to clear session history:', err);
    }
  }, [clearHistory, clearFileError, clearTranscript, clearTranslation, clearSummary]);

  const handleTranslationClear = useCallback(() => {
    clearTranslation();
  }, [clearTranslation]);

  // ---------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------
  return (
    <div className="sn-page">
      <main className="sn-main">
        <header className="sn-rise flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between lg:gap-6">
          <div>
            <p className="sn-kicker">SoulNotes · Live Studio</p>
            <h1 className="sn-title-xl mt-2">
              <span className="sn-gradient-text">Live Transcribe.</span>{' '}
              Translate. Summarize.
            </h1>
            <p className="sn-subtitle mt-3 max-w-2xl">
              Capture realtime speech, translate on the fly, and get structured notes
              without leaving the page.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 lg:justify-end">
            <StatusBar
              isDesktop={isDesktop}
              isRealtime={isRealtime}
              isTranscribing={isTranscribing}
              isProcessing={isProcessing}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                ref={historyButtonRef}
                type="button"
                onClick={() => openDrawer('history')}
                aria-haspopup="dialog"
                aria-expanded={drawer === 'history'}
                className="sn-btn sn-btn-ghost sn-btn-sm"
                title="Past sessions"
              >
                <ClockIcon size={14} />
                History
                {sessions.length > 0 && (
                  <span className="sn-chip !px-1.5 !py-0 text-[10px] leading-none">
                    {sessions.length}
                  </span>
                )}
              </button>
              <button
                ref={askButtonRef}
                type="button"
                onClick={() => openDrawer('chat')}
                aria-haspopup="dialog"
                aria-expanded={drawer === 'chat'}
                className="sn-btn sn-btn-ghost sn-btn-sm"
                title="Ask across your saved sessions"
              >
                <MessageIcon size={14} />
                Ask
              </button>
              <button
                ref={speakersButtonRef}
                type="button"
                onClick={() => openDrawer('speakers')}
                aria-haspopup="dialog"
                aria-expanded={drawer === 'speakers'}
                className="sn-btn sn-btn-ghost sn-btn-sm"
                title="Name the voices heard in the transcript"
              >
                <UsersIcon size={14} />
                Speakers
                <span className={`sn-chip !px-1.5 !py-0 text-[10px] leading-none ${speaker.enabled ? 'sn-chip-ok' : ''}`}>
                  {speaker.enabled ? 'On' : 'Off'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void fullscreen.enter()}
                className="sn-btn sn-btn-ghost sn-btn-sm"
                title="Full screen: transcript, timer and translation only"
                aria-label="Enter full screen"
              >
                <MaximizeIcon size={14} />
                Full screen
              </button>
            </div>
          </div>
        </header>

        {/* Capture Panel - Full Width */}
        <section className="sn-rise mt-8">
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
            onFileTranscribe={isRecording ? undefined : handleFileTranscribe}
            isFileTranscribing={isFileTranscribing}
            fileProgress={fileProgress}
            fileError={fileError}
            callDetectedApps={callDetection.apps}
            onCallDismiss={callDetection.dismiss}
            onRefreshDevices={() => void refreshAudioDevices()}
            isRefreshingDevices={isRefreshingDevices}
            recordingElapsedSeconds={recordingElapsedSeconds}
          />
        </section>

        {/* Transcript and Translation Panels - Side by Side */}
        <div className="sn-stagger mt-6 grid gap-6 lg:grid-cols-2">
          <TranscriptPanel
            transcriptMessages={transcriptMessages}
            isTranscribing={isTranscribing}
            sourceLanguage={selectedLanguage}
            targetLanguage={targetLanguage}
            onSave={handleTranscriptSave}
            onClear={handleTranscriptClear}
            speakerLabel={speaker.speakerLabel}
            onMessagesChange={setTranscriptMessages}
            disableEditing={isRecording}
            micLabel={micLabel}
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
        <section className="sn-rise mt-6">
          <SummaryPanel
            summary={summary}
            isSummarizing={isSummarizing}
            onSave={handleSave}
          />
        </section>
      </main>

      <WorkspaceDrawer
        open={drawer !== null}
        title={
          drawer === 'speakers'
            ? 'Speaker Labels'
            : drawer === 'chat'
              ? 'Ask Sessions'
              : 'Session History'
        }
        onClose={closeDrawer}
      >
        {drawer === 'chat' ? (
          <SessionChatPanel
            messages={chat.messages}
            isSending={chat.isSending}
            error={chat.error}
            onSend={(question) => void chat.send(question)}
            onReset={chat.reset}
            onOpenSession={(id) => {
              const session = sessions.find((entry) => entry.id === id);
              if (!session) return;
              handleLoadSession(session);
              closeDrawer();
            }}
          />
        ) : drawer === 'speakers' ? (
          <SpeakerPanel
            enabled={speaker.enabled}
            status={speaker.status}
            error={speaker.error}
            voiceprints={speaker.voiceprints}
            speakerLabel={speaker.speakerLabel}
            onToggle={(on) => void speaker.setEnabled(on)}
            onRename={(id, name) => void speaker.rename(id, name)}
            onDelete={(id) => void speaker.remove(id)}
            micLabel={micLabel}
            onMicLabelChange={setMicLabel}
          />
        ) : drawer === 'history' ? (
          <SessionHistoryPanel
            sessions={sessions}
            isLoading={historyLoading}
            isRecording={isRecording}
            onLoad={(session) => {
              handleLoadSession(session);
              closeDrawer();
            }}
            onDelete={handleDeleteSession}
            onRename={handleRenameSession}
            onExport={handleExportSession}
            onClearAll={handleClearAllHistory}
            speakerLabel={speaker.speakerLabel}
            micLabel={micLabel}
          />
        ) : null}
      </WorkspaceDrawer>

      <FullscreenStudio
        open={fullscreen.isFullscreen}
        isRecording={isRecording}
        elapsedSeconds={recordingElapsedSeconds}
        isTranscribing={isTranscribing}
        transcriptMessages={transcriptMessages}
        isTranslating={isTranslating}
        translationMessages={translationMessages}
        speakerLabel={speaker.speakerLabel}
        micLabel={micLabel}
        onExit={() => void fullscreen.exit()}
      />
    </div>
  );
}