// Hook for realtime transcription over the STT backend seam
//
// The transport is either a native WebSocket or whatever socket the selected
// backend supplies via `SttConnection.createSocket()` (the `audio-cpp` batch
// shim). Everything below is transport-agnostic: numeric readyState, the
// append/commit/clear frame dialect, and `parseServerMessage`.

import { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { floatTo16BitPCM, downsampleBuffer } from '@/utils/audio';
import { generateMessageId } from '@/utils/text';
import { REALTIME_AUDIO, SILENCE_RESET, WEBSOCKET_CONFIG } from '@/lib/constants';
import { selectSttBackend } from '@/lib/stt';
import type { SttConnection, SttSocketLike } from '@/lib/stt';
import { createTranscriptDeduper, type TranscriptDeduper } from '@/lib/stt/dedupe';
import { createPcm16FrameBatcher, type Pcm16FrameBatcher } from '@/lib/stt/audio-batcher';
import {
  resolveSttEndpoint,
  shouldFailoverToFallback,
  STT_FAILOVER_ATTEMPT_THRESHOLD,
  type SttEndpointSource,
  type SttFallbackConfig,
} from '@/lib/stt/failover';
import { reportSttEvent } from '@/lib/stt/health-client';
import { nextRetryDelayMs, STT_ERROR_REPORT_THROTTLE_MS } from '@/lib/stt/retry';
import { useNotifications } from '@/contexts/NotificationContext';
import type { DebugCategory } from '@/types/notifications';
import { getVadService, downsample24to16, upsample16to24, type VadService } from '@/lib/vad-service';
import { isHallucination } from '@/lib/hallucination-filter';

// ---------------------------------------------------------------------
// AudioWorklet URL — resolves to the pre-compiled JS file in /public
// ---------------------------------------------------------------------
const AUDIO_WORKLET_URL = '/worklets/audio-processor.worklet.js';

import type { SttTranscriptPayload } from '@/lib/stt/types';
import type { TranscriptSource } from '@/types/session';
export type { TranscriptSource };

export interface TranscriptMessage {
  id: string;
  text: string;
  timestamp: Date;
  /** Originating capture source (desktop dual/mic/system capture). */
  source?: TranscriptSource;
  /** True while this entry is still a live streaming partial. */
  isStreaming?: boolean;
  /** Voiceprint this line sounded like (speaker labels are opt-in). */
  speakerId?: string;
  /** Cosine against that voiceprint's centroid at match time. */
  speakerScore?: number;
  /** True when a second voice was within the matching margin. */
  speakerUncertain?: boolean;
  /** Name snapshot from saved history; used when the voiceprint is gone. */
  speakerName?: string | null;
}

/** Speaker tag carried on a finalized wire payload. */
export type TranscriptSpeaker = NonNullable<SttTranscriptPayload['speaker']>;

/** ReadyState values mirrored from the WebSocket interface (shim-compatible). */
const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;
const SOCKET_CLOSING = 2;

export interface UseRealtimeTranscriptionOptions {
  baseUrl: string;
  model: string;
  language: string;
  intent?: string;
  /** Use external audio source (e.g., from Tauri) instead of Web Audio API */
  useExternalAudio?: boolean;
  /** Enable VAD (Voice Activity Detection) to gate audio + bound utterances */
  useVAD?: boolean;
  /** Registered STT backend id (`stt_backend` in config). Defaults to the registry default. */
  backendId?: string;
  /** Optional bearer token (desktop; web relays hold the token server-side). */
  apiToken?: string;
  /** Relay path a backend transport may prefer (informational; relays resolve server-side). */
  relayPath?: string;
  /**
   * GPU-contention fallback posture resolved from the stt_fallback_* config
   * keys (server-side). Null/undefined = no fallback endpoint configured.
   */
  sttFallback?: SttFallbackConfig | null;
  /** Tag finalized/streaming messages with their capture source. */
  source?: TranscriptSource;
  /** Per-pipeline VAD instance (desktop dual capture runs mic + system). */
  vadService?: VadService;
}

export interface UseRealtimeTranscriptionReturn {
  isRealtime: boolean;
  isTranscribing: boolean;
  transcript: string;
  transcriptMessages: TranscriptMessage[];
  startTranscription: () => Promise<void>;
  stopTranscription: () => void;
  /** Send audio data from external source (only when useExternalAudio is true) */
  sendAudioData: (pcm16: Int16Array) => void;
  /** Clear all transcript messages */
  clearTranscript: () => void;
  /** Pre-warm the WebSocket connection so startTranscription can reuse it */
  warmConnection: () => void;
  /** True while live capture continues but the STT connection is degraded. */
  sttDegraded: boolean;
  /** Last STT failure (transport or server), surfaced on the health badge. */
  sttLastError: string | null;
  /** True once live capture has failed over to the configured fallback endpoint for this session. */
  sttOnFallback: boolean;
}

// ---------------------------------------------------------------------
// (STT protocol detail moved into src/lib/stt — the hook drives the
// connection a backend hands it, so a second engine needs no changes here.)
// ---------------------------------------------------------------------

export function useRealtimeTranscription(
  options: UseRealtimeTranscriptionOptions
): UseRealtimeTranscriptionReturn {
  const {
    baseUrl,
    model,
    language,
    intent = 'transcription',
    useExternalAudio = false,
    useVAD = true,
    backendId,
    apiToken,
    sttFallback,
    source,
    vadService: injectedVadService,
  } = options;

  const resolveVadService = useCallback(
    () => injectedVadService ?? getVadService(),
    [injectedVadService],
  );

  // ---------------------------------------------------------------------
  // STT backend seam selection (config-driven; unknown ids warn + default)
  // ---------------------------------------------------------------------
  const backendSelection = useMemo(() => selectSttBackend(backendId), [backendId]);
  const backend = backendSelection.backend;

  const [isRealtime, setIsRealtime] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [transcriptMessages, setTranscriptMessages] = useState<TranscriptMessage[]>([]);

  // STT degraded-state plumbing (surface transient failures, never hide them)
  const [sttDegraded, setSttDegraded] = useState(false);
  const [sttLastError, setSttLastError] = useState<string | null>(null);
  const sttDegradedRef = useRef(false);
  const lastSttFailureRef = useRef<string | null>(null);
  const lastHealthReportAtRef = useRef(0);
  /** Protocol adapter for the current session (seam). */
  const sttConnectionRef = useRef<SttConnection | null>(null);
  /**
   * Echo suppression for finalized transcripts: backends re-deliver a
   * finalized segment (live QA echoed one `completed` event 4× — duplicate
   * panel items + an extra /api/translate per copy). Rebuilt per wire
   * session, see activateWireSession below.
   */
  const transcriptDeduperRef = useRef<TranscriptDeduper>(createTranscriptDeduper());
  /** Serialized VAD gate chain (Silero ONNX session is not reentrant). */
  const vadGateChainRef = useRef<Promise<void>>(Promise.resolve());
  const vadGateGenerationRef = useRef(0);
  /**
   * Send-frame coalescer: the AudioWorklet quantum produces 5.3ms frames,
   * which the deployed realtime pipeline stalled on (live-verified
   * 2026-11-29 — zero completions in 38s), so capture frames ride the wire in
   * ~100ms batches. See REALTIME_AUDIO.sendBatchSamples. Rebuilt per session.
   */
  const frameBatcherRef = useRef<Pcm16FrameBatcher | null>(null);

  /**
   * Adopt a fresh protocol adapter for a new wire session and clear the echo
   * history with it — server item ids only mean something within the session
   * that minted them. A fresh batcher likewise: stale audio must not leak
   * across sessions.
   */
  const activateWireSession = useCallback((connection: SttConnection) => {
    sttConnectionRef.current = connection;
    transcriptDeduperRef.current = createTranscriptDeduper();
    frameBatcherRef.current = createPcm16FrameBatcher(REALTIME_AUDIO.sendBatchSamples);
  }, []);

  // GPU-contention failover posture: the active endpoint for THIS session
  // ('primary' by default; sessions switch to the fallback only after the
  // primary has failed through the whole fast retry budget).
  const sttFallbackRef = useRef<SttFallbackConfig | null | undefined>(sttFallback);
  useEffect(() => {
    sttFallbackRef.current = sttFallback;
  }, [sttFallback]);
  const activeEndpointRef = useRef<SttEndpointSource>('primary');
  const [sttOnFallback, setSttOnFallback] = useState(false);
  // Consecutive STT server-error frames on the active endpoint — the signal
  // the STT-broken-but-socket-alive mode (a server that accepts the session
  // then 500s every utterance) gives, where socket reopens keep "succeeding"
  // and the open-retry counter never trips. Resets on a good transcript
  // frame, on a successful reconnect, and when a failover switch happens.
  const errorStreakRef = useRef<number>(0);

  /** Coordinates for the active endpoint (primary, or failover target). */
  const activeEndpointCoords = useCallback(
    () =>
      resolveSttEndpoint({
        primary: { baseUrl, model },
        fallback: sttFallbackRef.current ?? null,
        active: activeEndpointRef.current,
      }),
    [baseUrl, model],
  );

  const wsRef = useRef<SttSocketLike | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | AudioWorkletNode | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null); // separate ref for worklet-specific cleanup
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const currentMessageRef = useRef<TranscriptMessage | null>(null);

  // VAD state
  const vadInitializedRef = useRef<boolean>(false);
  const vadSpeechStateRef = useRef<boolean>(false);

  // Keepalive and health monitoring refs
  const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const healthCheckIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioMonitorIntervalRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoResetTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const silenceCheckIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastMessageTimeRef = useRef<number>(0);
  const lastAudioSentTimeRef = useRef<number>(0);
  const reconnectAttemptsRef = useRef<number>(0);
  const isReconnectingRef = useRef<boolean>(false);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isAutoResetRef = useRef<boolean>(false); // Flag for auto-reset vs error reconnect
  const sessionStartTimeRef = useRef<number>(0);

  // Batch streaming transcript via requestAnimationFrame (Change B)
  const streamingTextRef = useRef<string>('');
  const pendingUpdateRef = useRef<boolean>(false);
  const rafIdRef = useRef<number | null>(null);

  // Pre-warm connection (Change C)
  const preWarmedWsRef = useRef<SttSocketLike | null>(null);

  // Refs for functions called from callbacks (avoids circular dependencies)
  const attemptReconnectRef = useRef<() => Promise<void>>(null!);
  const startHealthCheckRef = useRef<() => void>(null!);
  const startAudioMonitorRef = useRef<() => void>(null!);
  const scheduleAutoResetRef = useRef<() => void>(null!);

  // Get notification context for debug messages
  const { notifyDebug } = useNotifications();

  // ---------------------------------------------------------------------
  // Debug notification helper
  // ---------------------------------------------------------------------
  const debugNotify = useCallback((title: string, message: string, category: DebugCategory = 'general') => {
    notifyDebug(title, message, category);
  }, [notifyDebug]);

  // Config-selected backend that didn't resolve — degraded by definition
  useEffect(() => {
    if (!backendSelection.warning) return;
    console.warn(`[RealtimeTranscription] ${backendSelection.warning}`);
    debugNotify('STT backend', backendSelection.warning, 'general');
  }, [backendSelection, debugNotify]);

  // ---------------------------------------------------------------------
  // STT degraded-state + health reporting (transient failures surface
  // on /api/stt/health instead of silently killing live capture)
  // ---------------------------------------------------------------------
  const reportSttProblem = useCallback((message: string) => {
    setSttLastError(message);
    const now = Date.now();
    if (now - lastHealthReportAtRef.current < STT_ERROR_REPORT_THROTTLE_MS) return;
    lastHealthReportAtRef.current = now;
    void reportSttEvent({
      kind: 'error',
      message: message.slice(0, 500),
      backend: backend.id,
      // Attribute the failure to the endpoint capture is actually running on.
      target: activeEndpointRef.current,
    });
  }, [backend]);

  const enterSttDegraded = useCallback((message: string) => {
    if (!sttDegradedRef.current) {
      sttDegradedRef.current = true;
      setSttDegraded(true);
      debugNotify('Transcription degraded', message, 'general');
    }
    reportSttProblem(message);
  }, [debugNotify, reportSttProblem]);

  const exitSttDegraded = useCallback((detail?: string) => {
    if (!sttDegradedRef.current) return;
    sttDegradedRef.current = false;
    setSttDegraded(false);
    lastHealthReportAtRef.current = Date.now();
    debugNotify('Transcription recovered', detail ?? 'Realtime transcription is healthy again.', 'general');
    void reportSttEvent({ kind: 'recovered', backend: backend.id, target: activeEndpointRef.current });
  }, [backend, debugNotify]);

  // ---------------------------------------------------------------------
  // GPU-contention failover switch — shared by the reconnect loop (failed
  // WS-open attempts) and the STT-error streak path (server-error frames on
  // an otherwise-open connection). Sticky for the session; the fresh
  // fallback connection gets the same fast-retry budget the primary had.
  // ---------------------------------------------------------------------
  const performSttFailover = useCallback(
    (retries: number, buildReason: (fallback: SttFallbackConfig) => string): boolean => {
      const failoverFallback = sttFallbackRef.current ?? null;
      if (
        !failoverFallback ||
        !shouldFailoverToFallback({
          retries,
          activeSource: activeEndpointRef.current,
          fallback: failoverFallback,
          threshold: STT_FAILOVER_ATTEMPT_THRESHOLD,
        })
      ) {
        return false;
      }
      activeEndpointRef.current = 'fallback';
      setSttOnFallback(true);
      // Fresh retry budget against the fallback; the error streak restarts
      // for the new endpoint.
      reconnectAttemptsRef.current = 0;
      errorStreakRef.current = 0;
      debugNotify('STT failover', buildReason(failoverFallback), 'general');
      console.log('[RealtimeTranscription] Failing over to the configured fallback STT server:', failoverFallback.baseUrl);
      return true;
    },
    [debugNotify],
  );

  // ---------------------------------------------------------------------
  // Wire helpers — every STT frame goes through the backend seam
  // Audio frames are coalesced to ~100ms batches (REALTIME_AUDIO.
  // sendBatchSamples) before encoding. Commits drain the batch first so the
  // utterance tail reaches the server before the commit lands.
  // ---------------------------------------------------------------------
  /** Open the transport for a connection: backend shim when present, else WS. */
  const openWireSocket = useCallback((connection: SttConnection): SttSocketLike => {
    if (connection.createSocket) return connection.createSocket();
    return new WebSocket(connection.url);
  }, []);

  const sendWirePayload = useCallback((ws: SttSocketLike | null, payload: string | string[]) => {
    if (!ws || ws.readyState !== SOCKET_OPEN) return;
    const payloads = Array.isArray(payload) ? payload : [payload];
    for (const single of payloads) {
      try {
        ws.send(single);
      } catch {
        // Ignore transient send failures — reconnect logic owns recovery
      }
    }
  }, []);

  /** Encode whatever audio the batcher still holds, or null. */
  const flushPendingAudio = useCallback((): string | null => {
    const connection = sttConnectionRef.current;
    if (!connection) return null;
    const leftover = frameBatcherRef.current?.drain() ?? null;
    if (!leftover) return null;
    return connection.encodeAudioFrame(leftover);
  }, []);

  const sendAudioFrame = useCallback((pcm16: Int16Array) => {
    const connection = sttConnectionRef.current;
    if (!connection) return;
    const batcher = frameBatcherRef.current;
    if (!batcher) {
      // No coalescer active (shouldn't happen — activateWireSession creates
      // one) — forward the frame directly rather than dropping it.
      sendWirePayload(wsRef.current, connection.encodeAudioFrame(pcm16));
      return;
    }
    if (pcm16.length >= REALTIME_AUDIO.sendBatchSamples) {
      // Already a full batch (e.g. the VAD pre-buffer or the ScriptProcessor
      // fallback's 4096-sample buffer): preserve segment order by flushing
      // the tail first, then send this chunk as-is.
      const flushed = batcher.drain();
      const payloads = flushed
        ? [connection.encodeAudioFrame(flushed), connection.encodeAudioFrame(pcm16)]
        : connection.encodeAudioFrame(pcm16);
      sendWirePayload(wsRef.current, payloads);
      return;
    }
    const batch = batcher.push(pcm16);
    if (batch) sendWirePayload(wsRef.current, connection.encodeAudioFrame(batch));
  }, [sendWirePayload]);

  /** Is the live transport open enough to accept frames? */
  const wireOpen = useCallback(
    () => Boolean(wsRef.current && wsRef.current.readyState === SOCKET_OPEN),
    [],
  );

  const sendCommit = useCallback(() => {
    const connection = sttConnectionRef.current;
    if (!connection) return;
    const flushed = flushPendingAudio();
    sendWirePayload(wsRef.current, flushed ? [flushed, connection.commitPayload] : connection.commitPayload);
  }, [sendWirePayload, flushPendingAudio]);

  const sendCommitAndClear = useCallback(() => {
    const connection = sttConnectionRef.current;
    if (!connection) return;
    const flushed = flushPendingAudio();
    sendWirePayload(wsRef.current, flushed ? [flushed, connection.commitPayload, connection.clearPayload] : [connection.commitPayload, connection.clearPayload]);
  }, [sendWirePayload, flushPendingAudio]);

  // ---------------------------------------------------------------------
  // Shared VAD gate (web worklet capture + desktop/Tauri capture).
  // Batch transcription needs client-side utterance boundaries: the gate
  // drops silence, replays the Silero pre-buffer on speech start, and on
  // speech end commits + clears so the backend finalizes exactly one
  // utterance (residual audio can't seed Whisper-style hallucinations).
  // VAD-not-ready (or disabled) keeps the interim passthrough fallback.
  // ---------------------------------------------------------------------
  const gateAndSend = useCallback((pcm16: Int16Array): Promise<void> => {
    const generation = vadGateGenerationRef.current;
    const run = async () => {
      // Drop work queued for a session that has since been stopped/restarted.
      if (generation !== vadGateGenerationRef.current) return;

      if (!useVAD || !vadInitializedRef.current) {
        // VAD not ready or disabled — send all audio directly (passthrough)
        lastAudioSentTimeRef.current = Date.now();
        sendAudioFrame(pcm16);
        return;
      }
      try {
        const vadService = resolveVadService();
        // Downsample from the 24kHz pipeline rate to the VAD's 16kHz.
        const vadResult = await vadService.processInt16(downsample24to16(pcm16));

        // If speech just started, send pre-buffered audio first (stored at the
        // VAD's 16kHz — upsample back to the 24kHz pipeline convention).
        if (vadResult.speechStart) {
          const preBuffer = vadService.getAndClearPreBuffer();
          if (preBuffer.length > 0 && wireOpen()) {
            sendAudioFrame(upsample16to24(preBuffer));
          }
        }

        // Send audio if speech is detected OR this is the final chunk where
        // speech ends. On speechEnd, isSpeech is false but this last chunk
        // still belongs to the utterance.
        if (!vadResult.isSpeech && !vadResult.speechStart && !vadResult.speechEnd) {
          return; // silence never reaches the transcript buffer
        }

        lastAudioSentTimeRef.current = Date.now();
        sendAudioFrame(pcm16);

        // On speech end: reset the VAD gate counters (NOT the model — Silero
        // keeps its hidden state warm for the next segment) and commit + clear
        // the utterance buffer so the backend finalizes it.
        if (vadResult.speechEnd) {
          vadService.reset();
          sendCommitAndClear();
        }
      } catch (error) {
        console.error('[RealtimeTranscription] VAD inference error, passing audio through:', error);
        // On VAD error, pass audio through (fallback behavior)
        lastAudioSentTimeRef.current = Date.now();
        sendAudioFrame(pcm16);
      }
    };

    // Serialize VAD calls: the Silero ONNX session is not reentrant (overlapping
    // calls throw "Session already started"/"Session mismatch"). Bursty desktop
    // mixes queue here and process in exact audio order.
    const next = vadGateChainRef.current.then(run, run);
    vadGateChainRef.current = next.catch(() => {});
    return next;
  }, [useVAD, sendAudioFrame, sendCommitAndClear, wireOpen, resolveVadService]);

  // ---------------------------------------------------------------------
  // Flush pending streaming update (used by Change B — rAF batching)
  // ---------------------------------------------------------------------
  const flushStreamingUpdate = useCallback(() => {
    if (!pendingUpdateRef.current) return;
    const streamingText = streamingTextRef.current;
    // Capture the ref NOW. Updater functions run at React commit time — by
    // then a final transcript may have already run `currentMessageRef.current
    // = null`, and reading the ref inside the updater would map against a
    // captured-null id (2026-12-13: this race put null entries into
    // transcriptMessages and crashed the panel render after the FIRST
    // utterance, killing capture UI until reload).
    const streamingId = currentMessageRef.current?.id;
    if (streamingId === undefined) {
      pendingUpdateRef.current = false;
      return;
    }
    setTranscriptMessages((prev) =>
      prev.map((msg) => (msg.id === streamingId ? { ...msg, text: streamingText } : msg)),
    );
    pendingUpdateRef.current = false;
  }, []);

  /**
   * Drop the interim (partial) entry without promoting it to a final. Used when
   * a streaming backend discards the utterance it was showing (VAD reset) and
   * on stop, so stale interim text never lingers in the panel.
   */
  const discardStreamingPartial = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    pendingUpdateRef.current = false;
    streamingTextRef.current = '';
    const streaming = currentMessageRef.current;
    if (!streaming) return;
    currentMessageRef.current = null;
    setTranscriptMessages((prev) => prev.filter((msg) => msg.id !== streaming.id));
  }, []);

  // ---------------------------------------------------------------------
  // Append transcript (final or streaming, with rAF batching)
  // ---------------------------------------------------------------------
  const appendTranscript = useCallback((
    text: string,
    isFinal: boolean = true,
    speaker?: TranscriptSpeaker,
  ) => {
    const trimmed = text.trim();
    if (!trimmed) return;

    // Filter hallucinations on final transcripts
    if (isFinal && isHallucination(trimmed)) {
      console.warn('[RealtimeTranscription] Filtered hallucination:', trimmed.substring(0, 100));
      return;
    }

    const speakerFields: Pick<
      TranscriptMessage,
      'speakerId' | 'speakerScore' | 'speakerUncertain'
    > = speaker
      ? {
          speakerId: speaker.id,
          speakerScore: speaker.score,
          speakerUncertain: speaker.uncertain,
        }
      : {};

    if (isFinal) {
      // Flush any pending streaming update before adding final message
      if (pendingUpdateRef.current) {
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current!);
          rafIdRef.current = null;
        }
        flushStreamingUpdate();
      }

      // A streaming backend has already shown this utterance as a partial:
      // promote that entry in place, so the final does not duplicate it.
      const streaming = currentMessageRef.current;
      if (streaming) {
        setTranscriptMessages((prev) =>
          prev.map((msg) =>
            msg.id === streaming.id
              ? { ...msg, text: trimmed, isStreaming: false, ...(source ? { source } : {}), ...speakerFields }
              : msg,
          ),
        );
      } else {
        const newMessage: TranscriptMessage = {
          id: generateMessageId(),
          text: trimmed,
          timestamp: new Date(),
          isStreaming: false,
          ...(source ? { source } : {}),
          ...speakerFields,
        };
        setTranscriptMessages((prev) => [...prev, newMessage]);
      }

      setTranscript((prev) => (prev ? `${prev} ${trimmed}` : trimmed));
      currentMessageRef.current = null;
      streamingTextRef.current = '';
    } else {
      // Streaming: batch updates via requestAnimationFrame
      streamingTextRef.current = trimmed;

      // Update or create current streaming message ref
      if (!currentMessageRef.current) {
        currentMessageRef.current = {
          // Unique per placeholder: Date.now() alone collided when two
          // utterances started in the same millisecond, and the promote
          // then rewrote BOTH entries to the new final (2026-12-18; seen
          // first as a load-dependent streaming-test flake).
          id: `streaming-${generateMessageId()}`,
          text: trimmed,
          timestamp: new Date(),
          isStreaming: true,
          ...(source ? { source } : {}),
        };
        // Add placeholder immediately so the list renders the new entry.
        // Bind the message into the closure: the updater runs at commit
        // time, when the ref may already be null (see flushStreamingUpdate).
        const placeholder = currentMessageRef.current;
        setTranscriptMessages((prev) => [...prev, placeholder]);
      }

      // Schedule a rAF flush if one isn't already pending
      if (!pendingUpdateRef.current) {
        pendingUpdateRef.current = true;
        rafIdRef.current = requestAnimationFrame(() => {
          flushStreamingUpdate();
        });
      }
    }
  }, [flushStreamingUpdate, source]);

  // ---------------------------------------------------------------------
  // Parse realtime WebSocket messages (via the backend seam)
  // ---------------------------------------------------------------------
  const handleWireMessage = useCallback((raw: string) => {
    // Update last message time for health monitoring
    lastMessageTimeRef.current = Date.now();

    const connection = sttConnectionRef.current;
    const decoded = connection ? connection.parseServerMessage(raw) : null;
    if (!decoded) return;

    if (decoded.error) {
      // Server-side problem (e.g. model failed to load, busy lock, rejected
      // token): keep capture alive and surface the degraded state instead of
      // dying silently.
      console.error('[RealtimeTranscription] STT server error:', decoded.error);
      enterSttDegraded(`STT server error: ${decoded.error}`);
      // The primary can accept sessions while STT itself is broken: reopens
      // keep succeeding, so the open-retry counter never trips and these
      // frames are the only signal such sessions give. Consecutive error
      // frames feed the same shouldFailoverToFallback budget the reconnect
      // loop uses; a reconnect already in flight owns the decision until it
      // lands (flipping mid-flight could strand the session on the primary).
      errorStreakRef.current += 1;
      if (
        !isReconnectingRef.current &&
        performSttFailover(
          errorStreakRef.current,
          (fallback) =>
            `STT inference keeps failing on the primary (${decoded.error}) — switching live capture to the fallback server (${fallback.model}).`,
        )
      ) {
        // Throw the reconnect loop at the new endpoint right away.
        isReconnectingRef.current = true;
        void attemptReconnectRef.current();
      }
      return;
    }

    if (decoded.discardPartial) {
      // The backend discarded the interim utterance (VAD reset): drop the
      // partial line, it will never be finalized.
      discardStreamingPartial();
      return;
    }

    const payload = decoded.transcript;
    if (payload && typeof payload.text === 'string') {
      errorStreakRef.current = 0;
      if (payload.isFinal && !transcriptDeduperRef.current.accept(payload, Date.now())) {
        console.warn('[RealtimeTranscription] Suppressed duplicate final transcript:', payload.text.substring(0, 80));
      } else {
        appendTranscript(payload.text, payload.isFinal, payload.speaker);
      }
      // A good frame proves transcription is flowing again.
      if (sttDegradedRef.current) {
        exitSttDegraded('Receiving transcripts from the STT backend again.');
      }
    }
  }, [appendTranscript, discardStreamingPartial, enterSttDegraded, exitSttDegraded, performSttFailover]);

  // ---------------------------------------------------------------------
  // Send session setup over an opened connection (backend-owned payloads)
  // ---------------------------------------------------------------------
  const sendConnectionSetup = useCallback((ws: SttSocketLike, connection: SttConnection) => {
    sendWirePayload(ws, connection.setupPayloads);
  }, [sendWirePayload]);

  // ---------------------------------------------------------------------
  // Clear all intervals and timeouts
  // ---------------------------------------------------------------------
  const clearTimers = useCallback(() => {
    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (healthCheckIntervalRef.current) {
      clearInterval(healthCheckIntervalRef.current);
      healthCheckIntervalRef.current = null;
    }
    if (audioMonitorIntervalRef.current) {
      clearInterval(audioMonitorIntervalRef.current);
      audioMonitorIntervalRef.current = null;
    }
    if (autoResetTimeoutRef.current) {
      clearTimeout(autoResetTimeoutRef.current);
      autoResetTimeoutRef.current = null;
    }
    if (silenceCheckIntervalRef.current) {
      clearInterval(silenceCheckIntervalRef.current);
      silenceCheckIntervalRef.current = null;
    }
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
  }, []);

  // ---------------------------------------------------------------------
  // Ensure AudioContext is running
  // ---------------------------------------------------------------------
  const ensureAudioContextRunning = useCallback(() => {
    const ctx = audioContextRef.current;
    if (!ctx) return false;
    
    if (ctx.state === 'suspended') {
      ctx.resume().catch((err) => {
        console.error('[RealtimeTranscription] Failed to resume AudioContext:', err);
      });
      return false;
    }
    return ctx.state === 'running';
  }, []);

  // ---------------------------------------------------------------------
  // Release transport + audio graph (WS -> processor -> worklet -> context).
  // stopTranscription and BOTH auto-reset paths (safety valve + silence-
  // gated) each carried a copy of this exact sequence (2026-12-14 DRY pass).
  // Refs-only, so no dependency churn. The MediaStream is deliberately NOT
  // touched here: stopTranscription tears it down separately, while the
  // auto-reset paths preserve it for the reconnect.
  // ---------------------------------------------------------------------
  const closeTransportAndAudioGraph = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }

    if (workletNodeRef.current) {
      workletNodeRef.current.port.onmessage = null;
      workletNodeRef.current.disconnect();
      workletNodeRef.current = null;
    }

    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
  }, []);

  // ---------------------------------------------------------------------
  // Stop transcription (defined early for use in other callbacks)
  // ---------------------------------------------------------------------
  const stopTranscription = useCallback(() => {
    vadGateGenerationRef.current += 1;
    setIsRealtime(false);
    setIsTranscribing(false);
    isReconnectingRef.current = false;
    isAutoResetRef.current = false;

    // Manual stop clears any degraded state — there is no live capture left to degrade.
    sttDegradedRef.current = false;
    setSttDegraded(false);
    // Session-scoped too: with no live capture left there is no fallback
    // session to show, and the next Start always tries the primary first.
    setSttOnFallback(false);

    // The wire closes a moment below, so no final will arrive for the utterance
    // still in flight: keep what live capture already showed as its text
    // (promoted in place) instead of dropping the words on the floor.
    const pendingPartial = streamingTextRef.current;
    if (pendingPartial.trim()) {
      appendTranscript(pendingPartial, true);
    } else {
      discardStreamingPartial();
    }

    // Clear intervals and timeouts
    clearTimers();

    // Reset VAD state (full reset when stopping capture)
    if (vadInitializedRef.current) {
      try {
        const vadService = resolveVadService();
        vadService.resetFull();
      } catch {
        // Ignore VAD cleanup errors
      }
    }
    vadSpeechStateRef.current = false;

    sendCommit();

    // Drop any batch audio that couldn't ride the wire (socket already down).
    frameBatcherRef.current?.clear();

    closeTransportAndAudioGraph();

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  }, [appendTranscript, clearTimers, closeTransportAndAudioGraph, discardStreamingPartial, sendCommit, resolveVadService]);

  // ---------------------------------------------------------------------
  // Start keepalive ping interval
  // Note: OpenAI Realtime API doesn't support custom 'ping' messages.
  // WebSocket has built-in ping/pong at the protocol level.
  // We rely on: 1) continuous audio stream, 2) health check for stale connections
  // ---------------------------------------------------------------------
  const startKeepalive = useCallback(() => {
    // Clear any existing interval
    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
    }

    // We don't send application-level pings since the API doesn't support them.
    // Instead, we use the health check interval to monitor connection state.
    // The WebSocket protocol itself handles keepalive at the TCP level.
  }, []);

  // ---------------------------------------------------------------------
  // Start audio context monitor (checks AudioContext state independently)
  // ---------------------------------------------------------------------
  const startAudioMonitor = useCallback(() => {
    // Clear any existing interval
    if (audioMonitorIntervalRef.current) {
      clearInterval(audioMonitorIntervalRef.current);
    }

    audioMonitorIntervalRef.current = setInterval(() => {
      const ctx = audioContextRef.current;
      
      // Check AudioContext state
      if (ctx) {
        if (ctx.state === 'suspended') {
          ctx.resume().catch((err) => {
            console.error('[RealtimeTranscription] Failed to resume AudioContext:', err);
          });
        }
      }
      
      // Check if audio events have stopped coming through
      const now = Date.now();
      const audioEventElapsed = now - lastAudioSentTimeRef.current;
      
      // If no audio events for 5 seconds while transcribing, something is wrong
      // Try to recover by ensuring AudioContext is running
      if (lastAudioSentTimeRef.current > 0 && audioEventElapsed > 5000 && isReconnectingRef.current === false) {
        if (ctx && ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
      }
    }, 3000); // Check every 3 seconds
  }, []);

  // ---------------------------------------------------------------------
  // Start connection health monitoring
  // ---------------------------------------------------------------------
  const startHealthCheck = useCallback(() => {
    // Clear any existing interval
    if (healthCheckIntervalRef.current) {
      clearInterval(healthCheckIntervalRef.current);
    }

    healthCheckIntervalRef.current = setInterval(() => {
      const ws = wsRef.current;
      
      // Only check for stale connection if WebSocket is in a bad state
      // During silence, the server won't send messages, so we can't use
      // "no messages" as an indicator of a dead connection
      if (!ws) {
        isReconnectingRef.current = true;
        attemptReconnectRef.current();
        return;
      }
      
      if (ws.readyState === SOCKET_CLOSING || ws.readyState === 3 /* CLOSED */) {
        isReconnectingRef.current = true;
        attemptReconnectRef.current();
        return;
      }
      
      // Don't auto-reconnect on silence - let the audio monitor handle AudioContext issues
      // Only reconnect if WebSocket is actually broken
    }, 10000); // Check every 10 seconds
  }, []);

  // ---------------------------------------------------------------------
  // Schedule auto-reset with silence-gating (Change A)
  // Only auto-reset during detected silence, with a safety valve for
  // max session duration.
  // ---------------------------------------------------------------------
  const scheduleAutoReset = useCallback(() => {
    // Clear any existing timers
    if (autoResetTimeoutRef.current) {
      clearTimeout(autoResetTimeoutRef.current);
      autoResetTimeoutRef.current = null;
    }
    if (silenceCheckIntervalRef.current) {
      clearInterval(silenceCheckIntervalRef.current);
      silenceCheckIntervalRef.current = null;
    }

    // Record session start time
    sessionStartTimeRef.current = Date.now();

    // Safety valve: force a reset after maxSessionMs even during speech
    autoResetTimeoutRef.current = setTimeout(() => {
      if (!isReconnectingRef.current && wsRef.current?.readyState === SOCKET_OPEN) {
        console.log('[RealtimeTranscription] Auto-reset: max session time reached (safety valve)');
        // Commit and clear any pending audio buffer
        sendCommitAndClear();

        // Release transport + audio graph, preserving the MediaStream
        closeTransportAndAudioGraph();

        isAutoResetRef.current = true;
        isReconnectingRef.current = true;
        reconnectAttemptsRef.current = 0;
        attemptReconnectRef.current();
      }
    }, SILENCE_RESET.maxSessionMs);

    // Periodic silence check: reset when silence ≥ minSilenceMs
    silenceCheckIntervalRef.current = setInterval(() => {
      if (isReconnectingRef.current) return;
      if (!wsRef.current || wsRef.current.readyState !== SOCKET_OPEN) return;

      const now = Date.now();
      const sessionMs = now - sessionStartTimeRef.current;

      // Use audio send activity (lastAudioSentTimeRef) instead of server messages
      // (lastMessageTimeRef). The server only sends messages when it has a
      // transcript to return, so "no server message" ≠ silence. If we're
      // actively sending audio, we should NOT reset.
      const audioSilenceMs = now - (lastAudioSentTimeRef.current || sessionStartTimeRef.current);

      // Don't consider reset if:
      // 1. We're still sending audio (audioSilenceMs < minSilenceMs means
      //    audio chunks are flowing, so we're not truly silent)
      // 2. The session just started (need a grace period for the server to
      //    respond — at least one minSilenceMs cycle after connect)
      if (audioSilenceMs < SILENCE_RESET.minSilenceMs) return;
      if (sessionMs < SILENCE_RESET.minSilenceMs * 2) return;

      const messageSilenceMs = now - lastMessageTimeRef.current;
      console.log(`[RealtimeTranscription] Auto-reset: audio silence detected (${audioSilenceMs}ms), no server messages for ${messageSilenceMs}ms, session duration ${sessionMs}ms`);
      // Commit and clear any pending audio buffer
      sendCommitAndClear();

      // Release transport + audio graph, preserving the MediaStream
      closeTransportAndAudioGraph();

      // Clear timers (including this interval and the safety valve)
      if (autoResetTimeoutRef.current) {
        clearTimeout(autoResetTimeoutRef.current);
        autoResetTimeoutRef.current = null;
      }
      if (silenceCheckIntervalRef.current) {
        clearInterval(silenceCheckIntervalRef.current);
        silenceCheckIntervalRef.current = null;
      }

      isAutoResetRef.current = true;
      isReconnectingRef.current = true;
      reconnectAttemptsRef.current = 0;
      attemptReconnectRef.current();
    }, 5000); // Check every 5 seconds
  }, [sendCommitAndClear, closeTransportAndAudioGraph]);

  // ---------------------------------------------------------------------
  // VAD model warm-up (shared by web and desktop capture). Audio passes
  // through unfiltered until the model reports ready.
  // ---------------------------------------------------------------------
  const initializeVadInBackground = useCallback(() => {
    if (!useVAD || vadInitializedRef.current) return;
    const vadService = resolveVadService();
    vadService
      .initialize()
      .then(() => {
        vadInitializedRef.current = true;
        console.log('[RealtimeTranscription] VAD service initialized');
      })
      .catch((err) => {
        console.error('[RealtimeTranscription] VAD initialization failed, audio will pass through without VAD:', err);
        vadInitializedRef.current = false;
      });
  }, [useVAD, resolveVadService]);

  // ---------------------------------------------------------------------
  // Setup realtime transcription (with optional existing MediaStream)
  // ---------------------------------------------------------------------
  const setupRealtimeTranscription = useCallback(async (existingStream?: MediaStream) => {
    // Use existing stream if provided and active, otherwise get new one
    let stream: MediaStream;
    if (existingStream && existingStream.active) {
      stream = existingStream;
    } else {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: REALTIME_AUDIO.sampleRate,
        },
      });
    }

    // Backend seam: protocol adapter (frame codec + optional transport shim).
    // The endpoint resolves to the primary — or the failover target once this
    // session has moved onto the configured fallback.
    const endpoint = activeEndpointCoords();
    const connection = backend.openConnection({
      baseUrl: endpoint.baseUrl,
      model: endpoint.model,
      language,
      intent,
      ...(apiToken ? { apiToken } : {}),
    });
    activateWireSession(connection);
    const ws = openWireSocket(connection);

    wsRef.current = ws;
    mediaStreamRef.current = stream;

    // Reset last message time
    lastMessageTimeRef.current = Date.now();

    ws.onmessage = (event) => {
      if (typeof event.data === 'string') {
        handleWireMessage(event.data);
      }
    };

    ws.onerror = (event) => {
      console.error('[RealtimeTranscription] STT transport error:', event);
      ws.close();
    };

    ws.onclose = (event) => {
      console.log('[RealtimeTranscription] STT transport closed:', event.code, event.reason);
    };

    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => {
        resolve();
      };
      ws.onclose = () => reject(new Error('STT transport closed before opening'));
      ws.onerror = () => reject(new Error('STT transport error'));
    });

    lastSttFailureRef.current = null;
    sendConnectionSetup(ws, connection);

    // Start keepalive
    startKeepalive();

    // Batch capture needs client-side utterance boundaries: warm the VAD in
    // the background (passthrough until ready).
    initializeVadInBackground();

    const audioContext = new AudioContext({ sampleRate: REALTIME_AUDIO.sampleRate });
    const source = audioContext.createMediaStreamSource(stream);

    // ----------------------------------------------------------------
    // Audio capture: try AudioWorklet first, fall back to ScriptProcessorNode
    // ----------------------------------------------------------------
    const useWorklet = typeof audioContext.audioWorklet !== 'undefined';

    const sendPcm16 = (pcm16: Int16Array) => {
      // Shared VAD gate (silence-drops + commit/clear utterance boundaries)
      void gateAndSend(pcm16);
    };

    if (useWorklet) {
      // --- AudioWorklet path (low latency, off-main-thread) ---
      try {
        await audioContext.audioWorklet.addModule(AUDIO_WORKLET_URL);
        const workletNode = new AudioWorkletNode(audioContext, 'audio-processor');

        workletNode.port.onmessage = (event: MessageEvent) => {
          // Track that we're receiving audio events
          lastAudioSentTimeRef.current = Date.now();

          if (event.data?.type === 'audio-data' && event.data.pcm16) {
            // Worklet already converts to Int16 at the native sample rate.
            // If AudioContext.sampleRate differs from target, downsample here.
            let pcm16: Int16Array = event.data.pcm16;
            if (audioContext.sampleRate !== REALTIME_AUDIO.sampleRate) {
              // Downsample: Int16 → Float32 → downsample → Float32 → Int16
              const float32 = new Float32Array(pcm16.length);
              for (let i = 0; i < pcm16.length; i++) {
                float32[i] = pcm16[i] / (pcm16[i] < 0 ? 0x8000 : 0x7fff);
              }
              const resampled = downsampleBuffer(float32, audioContext.sampleRate, REALTIME_AUDIO.sampleRate);
              pcm16 = floatTo16BitPCM(resampled);
            }
            sendPcm16(pcm16);
          }
        };

        source.connect(workletNode);
        workletNode.connect(audioContext.destination);

        audioContextRef.current = audioContext;
        processorRef.current = workletNode;
        workletNodeRef.current = workletNode;
        setIsRealtime(true);

        console.log('[RealtimeTranscription] Using AudioWorklet for audio capture');
        return; // Successfully set up worklet — done
      } catch (err) {
        console.warn('[RealtimeTranscription] AudioWorklet setup failed, falling back to ScriptProcessorNode:', err);
        // Clean up any partial worklet state before falling through
        if (workletNodeRef.current) {
          workletNodeRef.current.port.onmessage = null;
          workletNodeRef.current.disconnect();
          workletNodeRef.current = null;
        }
      }
    }

    // --- ScriptProcessorNode fallback (deprecated, main-thread) ---
    const processor = audioContext.createScriptProcessor(REALTIME_AUDIO.processorBufferSize, 1, 1);

    processor.onaudioprocess = (event) => {
      // Track that we're receiving audio events
      lastAudioSentTimeRef.current = Date.now();

      // Check AudioContext state
      if (!ensureAudioContextRunning()) {
        return;
      }

      if (!wireOpen()) {
        return;
      }
      const inputData = event.inputBuffer.getChannelData(0);
      const resampled = downsampleBuffer(inputData, audioContext.sampleRate, REALTIME_AUDIO.sampleRate);
      const pcm16 = floatTo16BitPCM(resampled);
      sendPcm16(pcm16);
    };

    source.connect(processor);
    processor.connect(audioContext.destination);

    audioContextRef.current = audioContext;
    processorRef.current = processor;
    setIsRealtime(true);

    console.log('[RealtimeTranscription] Using ScriptProcessorNode fallback for audio capture');
  }, [baseUrl, model, language, intent, apiToken, backend, activeEndpointCoords, activateWireSession, openWireSocket, handleWireMessage, sendConnectionSetup, gateAndSend, initializeVadInBackground, startKeepalive, ensureAudioContextRunning, wireOpen]);

  // ---------------------------------------------------------------------
  // External-audio (desktop) transport setup — reopen without touching the
  // native capture stream. Used by startTranscription AND auto-reset reconnect
  // (the web path's `setupRealtimeTranscription` would call getUserMedia).
  // ---------------------------------------------------------------------
  const setupExternalTranscription = useCallback(async () => {
    let ws: SttSocketLike;
    const endpoint = activeEndpointCoords();
    const connection = backend.openConnection({
      baseUrl: endpoint.baseUrl,
      model: endpoint.model,
      language,
      intent,
      ...(apiToken ? { apiToken } : {}),
    });
    activateWireSession(connection);

    const openFresh = async (): Promise<SttSocketLike> => {
      const fresh = openWireSocket(connection);
      await new Promise<void>((resolve, reject) => {
        fresh.onopen = () => resolve();
        fresh.onclose = () => reject(new Error('STT transport closed before opening'));
        fresh.onerror = () => reject(new Error('STT transport error'));
      });
      sendConnectionSetup(fresh, connection);
      return fresh;
    };

    if (preWarmedWsRef.current) {
      const preWarmed = preWarmedWsRef.current;
      preWarmedWsRef.current = null;

      if (preWarmed.readyState === SOCKET_OPEN) {
        ws = preWarmed;
        sendConnectionSetup(ws, connection);
      } else if (preWarmed.readyState === SOCKET_CONNECTING) {
        await new Promise<void>((resolve, reject) => {
          preWarmed.onopen = () => resolve();
          preWarmed.onclose = () => reject(new Error('STT transport closed before opening'));
          preWarmed.onerror = () => reject(new Error('STT transport error'));
        });
        ws = preWarmed;
        sendConnectionSetup(ws, connection);
      } else {
        if (preWarmed.readyState === SOCKET_CLOSING) preWarmed.close();
        ws = await openFresh();
      }
    } else {
      ws = await openFresh();
    }

    initializeVadInBackground();
    wsRef.current = ws;
    lastMessageTimeRef.current = Date.now();

    ws.onmessage = (event) => {
      if (typeof event.data === 'string') {
        handleWireMessage(event.data);
      }
    };
    ws.onerror = (event) => {
      console.error('[RealtimeTranscription] WebSocket error:', event);
      ws.close();
    };
    ws.onclose = (event) => {
      console.log('[RealtimeTranscription] WebSocket closed:', event.code, event.reason);
    };

    lastSttFailureRef.current = null;
    startKeepalive();
    setIsRealtime(true);
  }, [
    activeEndpointCoords,
    backend,
    language,
    intent,
    apiToken,
    activateWireSession,
    openWireSocket,
    sendConnectionSetup,
    initializeVadInBackground,
    handleWireMessage,
    startKeepalive,
  ]);

  // ---------------------------------------------------------------------
  // Attempt to reconnect with exponential backoff
  // ---------------------------------------------------------------------
  const attemptReconnect = useCallback(async () => {
    // Don't reconnect if not transcribing or already reconnecting
    if (!isReconnectingRef.current) {
      return;
    }

    // Past the fast-retry budget: surface a degraded state and keep probing
    // with capped backoff instead of silently killing live capture.
    if (reconnectAttemptsRef.current >= WEBSOCKET_CONFIG.maxRetries) {
      const reason = lastSttFailureRef.current
        ?? 'Realtime STT connection is unstable — retrying in the background.';
      enterSttDegraded(reason);
    }

    // GPU-contention fallback posture: the primary has now failed through the
    // full fast retry budget (repeated failed WS-open attempts), and a
    // fallback server is configured — move this session onto it (sticky for
    // the session; the next fresh start returns to the primary).
    performSttFailover(
      reconnectAttemptsRef.current,
      (fallback) =>
        `Primary STT unavailable (${lastSttFailureRef.current ?? 'repeated failures'}) — switching live capture to the fallback server (${fallback.model}).`,
    );

    reconnectAttemptsRef.current += 1;
    const delay = nextRetryDelayMs(reconnectAttemptsRef.current);

    const isAutoReset = isAutoResetRef.current;

    // Wait with exponential backoff (no delay for auto-reset)
    if (!isAutoReset || reconnectAttemptsRef.current > 1) {
      await new Promise<void>((resolve) => {
        reconnectTimeoutRef.current = setTimeout(resolve, delay);
      });
    }

    // Check if still transcribing after delay
    if (!isReconnectingRef.current) {
      return;
    }

    // Clean up existing connection (but preserve MediaStream for auto-reset)
    clearTimers();
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    try {
      if (useExternalAudio) {
        // Desktop native capture: only reopen the STT transport.
        await setupExternalTranscription();
      } else {
        // For auto-reset, try to reuse existing MediaStream
        const existingStream = isAutoReset ? mediaStreamRef.current : undefined;
        await setupRealtimeTranscription(existingStream ?? undefined);
      }
      reconnectAttemptsRef.current = 0;
      errorStreakRef.current = 0;
      isReconnectingRef.current = false;
      isAutoResetRef.current = false;
      lastSttFailureRef.current = null;
      exitSttDegraded('Reconnected to the STT backend.');
      
      // Restart all timers after successful reconnection
      startHealthCheckRef.current();
      startAudioMonitorRef.current();
      scheduleAutoResetRef.current();
    } catch (err) {
      // Try again recursively using ref to avoid circular dependency
      lastSttFailureRef.current = err instanceof Error ? err.message : String(err);
      attemptReconnectRef.current();
    }
  }, [clearTimers, setupRealtimeTranscription, setupExternalTranscription, useExternalAudio, enterSttDegraded, exitSttDegraded, performSttFailover]);

  // Keep refs updated for callbacks
  useEffect(() => {
    attemptReconnectRef.current = attemptReconnect;
  }, [attemptReconnect]);

  useEffect(() => {
    startHealthCheckRef.current = startHealthCheck;
  }, [startHealthCheck]);

  useEffect(() => {
    startAudioMonitorRef.current = startAudioMonitor;
  }, [startAudioMonitor]);

  useEffect(() => {
    scheduleAutoResetRef.current = scheduleAutoReset;
  }, [scheduleAutoReset]);

  // ---------------------------------------------------------------------
  // Send audio data from external source (Tauri)
  // ---------------------------------------------------------------------
  const sendAudioData = useCallback(async (pcm16: Int16Array) => {
    // During a reconnect/reopen window the transport is briefly absent; drop
    // frames silently instead of logging once per audio chunk.
    if (!wsRef.current || wsRef.current.readyState !== SOCKET_OPEN) {
      return;
    }
    // Shared VAD gate: silence-drops, pre-buffer replay, commit+clear on
    // speech end (identical semantics to the web worklet path).
    await gateAndSend(pcm16);
  }, [gateAndSend]);

  // ---------------------------------------------------------------------
  // Pre-warm WebSocket connection (Change C)
  // Opens a WebSocket and sends session.update so the connection is
  // ready when the user clicks start. Does NOT start audio capture.
  // ---------------------------------------------------------------------
  const warmConnection = useCallback(() => {
    // Skip if we already have a pre-warmed connection that's open or opening
    if (
      preWarmedWsRef.current &&
      (preWarmedWsRef.current.readyState === SOCKET_OPEN ||
        preWarmedWsRef.current.readyState === SOCKET_CONNECTING)
    ) {
      return;
    }

    // Clean up any closed/closing leftover before creating a fresh one
    if (preWarmedWsRef.current) {
      preWarmedWsRef.current = null;
    }

    const endpoint = activeEndpointCoords();
    const connection = backend.openConnection({
      baseUrl: endpoint.baseUrl,
      model: endpoint.model,
      language,
      intent,
      ...(apiToken ? { apiToken } : {}),
    });
    activateWireSession(connection);
    const ws = openWireSocket(connection);

    ws.onopen = () => {
      sendConnectionSetup(ws, connection);
    };

    ws.onmessage = () => {
      // Discard any messages received during pre-warm
    };

    ws.onerror = () => {
      // Silently discard — startTranscription will create a fresh one
      if (preWarmedWsRef.current === ws) {
        preWarmedWsRef.current = null;
      }
    };

    ws.onclose = () => {
      if (preWarmedWsRef.current === ws) {
        preWarmedWsRef.current = null;
      }
    };

    preWarmedWsRef.current = ws;
  }, [baseUrl, model, language, intent, apiToken, backend, activeEndpointCoords, activateWireSession, openWireSocket, sendConnectionSetup]);

  // ---------------------------------------------------------------------
  // Start transcription
  // ---------------------------------------------------------------------
  const startTranscription = useCallback(async () => {
    try {
      vadGateGenerationRef.current += 1;
      setTranscript('');
      setTranscriptMessages([]);
      setIsTranscribing(true);
      setIsRealtime(false);
      reconnectAttemptsRef.current = 0;
      errorStreakRef.current = 0;
      isReconnectingRef.current = false;
      isAutoResetRef.current = false;
      lastAudioSentTimeRef.current = 0; // Reset audio sent time
      sttDegradedRef.current = false;
      setSttDegraded(false);
      setSttLastError(null);
      lastSttFailureRef.current = null;
      // A fresh capture session always starts on the primary endpoint; a
      // previous session's failover does not carry over (fail-back by restart).
      activeEndpointRef.current = 'primary';
      setSttOnFallback(false);

      // Only set up Web Audio API if not using external audio source
      if (!useExternalAudio) {
        await setupRealtimeTranscription();
      } else {
        // Desktop: set up the STT transport (reuses a pre-warmed connection).
        await setupExternalTranscription();
      }
      
      // Start health check after successful connection
      startHealthCheck();
      
      // Start audio context monitor (only for web audio)
      if (!useExternalAudio) {
        startAudioMonitor();
      }
      
      // Schedule auto-reset to release server GPU memory
      scheduleAutoReset();
    } catch (err) {
      // Surface the start failure on the health badge, then rethrow (the
      // page resets the recording state).
      const failure = err instanceof Error ? err.message : String(err);
      lastSttFailureRef.current = failure;
      reportSttProblem(`Failed to start STT: ${failure}`);
      console.error('Error starting transcription:', err);
      throw err;
    }
  }, [useExternalAudio, setupRealtimeTranscription, setupExternalTranscription, startHealthCheck, startAudioMonitor, scheduleAutoReset, baseUrl, model, language, intent, apiToken, backend, activateWireSession, openWireSocket, handleWireMessage, sendConnectionSetup, initializeVadInBackground, startKeepalive, reportSttProblem, activeEndpointCoords]);

  // ---------------------------------------------------------------------
  // Handle visibility change (tab focus/blur)
  // ---------------------------------------------------------------------
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && isTranscribing) {
        ensureAudioContextRunning();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isTranscribing, ensureAudioContextRunning]);

  // ---------------------------------------------------------------------
  // Clear transcript
  // ---------------------------------------------------------------------
  const clearTranscript = useCallback(() => {
    setTranscript('');
    setTranscriptMessages([]);
    currentMessageRef.current = null;
    streamingTextRef.current = '';
    pendingUpdateRef.current = false;
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopTranscription();
      // Clean up pre-warmed connection if it was never used
      if (preWarmedWsRef.current) {
        preWarmedWsRef.current.close();
        preWarmedWsRef.current = null;
      }
      // Cancel pending rAF
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [stopTranscription]);

  return {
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
  };
}