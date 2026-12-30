// ---------------------------------------------------------------------------
// audio.cpp STT backend — VAD-bounded batch transcription over HTTP
// ---------------------------------------------------------------------------
// audio.cpp (0xShug0/audio.cpp) has no WebSocket realtime surface. The
// adapter keeps the capture pipeline intact by providing a LOCAL transport
// shim (`createSocket`) that speaks the same `input_audio_buffer.append /
// .commit / .clear` frame dialect, then fabricates OpenAI-realtime-shaped
// `conversation.item.input_audio_transcription.completed` events from
// batch `POST /v1/audio/transcriptions` calls (finals-only — D1).
//
// Sample-rate contract: everything in the capture pipeline is 24kHz PCM16;
// the adapter downsamples 24→16 ONCE, at WAV-build time (`downsample24to16`),
// and the WAV header truthfully stamps 16000. The live path resamples the same
// audio as it streams (`StreamResampler24to16`) and declares 16000 upstream.
//
// LIVE STREAMING (partial deltas): when the platform offers a duplex bridge to
// `POST /v1/audio/transcriptions/live` (see `./live.ts` — the app's own Rust
// relay on desktop, an optional WebSocket bridge on web), the adapter streams
// each utterance there and forwards `transcript.text.delta` as cumulative
// partials. Finals are never lost to a bridge problem: the utterance audio
// stays held until the live final lands, and any fault re-submits it to the
// batch endpoint above. No bridge, or a server that cannot do `/live`, means
// exactly the shipped finals-only behaviour.
//
// Phase-0 verified contract (2026-12, plans/audiocpp-verify-2026-12.md):
//   POST /v1/audio/transcriptions  multipart (file/model/language)
//     → {"text","timing"}; warm ≈50ms RTF.
//   Language `zh` is REJECTED (500 "unsupported language prompt"); `zh-CN`
//   and `en` are accepted → normalizeAsrLanguage maps UI codes, and a
//   language-rejection 500 retries ONCE without the language field
//   (= server auto-detect).
//   503 / `server_busy` = single inference lock contention → shaped as a
//   busy error feeding the hook's error-streak (honest degraded, never a
//   silent drop). 401/403 → distinct AUTH_REQUIRED error (§7 future-auth).
// ---------------------------------------------------------------------------

import { int16ToBase64 } from '@/utils/audio';
import { downsample24to16 } from '@/lib/vad-service';
import { REALTIME_AUDIO, API_ROUTES, toSttLocale } from '@/lib/constants';
import type {
  SttBackend,
  SttCheckHealthParams,
  SttConnection,
  SttProbeResult,
  SttServerParams,
  SttSocketLike,
} from './types';
import {
  base64ToInt16,
  buildPcmWavBytes,
  buildSilenceProbeWav,
  isModelPinned,
  parseModelList,
  parseOpenAIRealtimeMessage,
  probeModelIds,
  probeTimeoutSignal,
} from './wire';
import {
  getDesktopOriginFetch,
  getTranscriptTransport,
  normalizeAsrLanguage,
  type OriginFetch,
} from './transport';
import {
  getSttLiveChannelFactory,
  int16LEBytes,
  LIVE_FAULT_LIMIT,
  LiveUtteranceText,
  mapLivePayload,
  StreamResampler24to16,
  type SttLiveChannel,
  type SttLiveEvent,
} from './live';
import { acquireSttLease, tryAcquireSttLease } from './request-queue';
import { getUtteranceAnalyzer, type UtteranceSpeaker } from './utterance-analyzer';

/**
 * Origin fetch for the shim's OPEN gate and health probes. Web: global fetch.
 * Desktop (Phase 2): the plugin-http companion installed at bootstrap — the
 * webview origin is CORS-blocked from a plain-http LAN server, so probing the
 * audio.cpp origin directly with global fetch would always "fail" there.
 */
function originFetch(): OriginFetch {
  return getDesktopOriginFetch() ?? ((input, init) => globalThis.fetch(input as RequestInfo, init));
}

/**
 * Where the shim's OPEN gate asks "is the audio server up?".
 *
 * Desktop: the audio.cpp origin directly — plugin-http is a Rust fetch, so CORS
 * never applies and `stt_api_token` travels here.
 *
 * Web: this app's OWN health route, never the audio origin. The audio.cpp host
 * ships with CORS disabled and D2 made the Next relays the only web path, so a
 * browser `GET http://<audio-host>/health` always dies as a CORS abort — which is
 * exactly how web capture was broken end to end after the cutover: the gate failed,
 * the socket reported a transport error, and recording never started. Nothing else
 * in the web path was at fault (the badge and the batch/live relays all ride
 * same-origin routes), which is why every headless gate stayed green.
 *
 * `?deep=0` keeps this shallow: opening a capture session must not run an inference
 * probe and contend the model's single lock.
 */
export function openGateProbe(params: SttServerParams): { url: string; viaAppServer: boolean } {
  if (getDesktopOriginFetch()) {
    return { url: String(new URL('/health', params.baseUrl)), viaAppServer: false };
  }
  return { url: `${API_ROUTES.sttHealth}?deep=0`, viaAppServer: true };
}

/** The health route answers 200 and reports the server's state in the body. */
function tokenProblemDetail(detail: string): boolean {
  return /token|authori[sz]|unauthor|\b(401|403)\b/i.test(detail);
}

/** Per-utterance batch POST timeout (nemotron warm RTF ≈0.03; cold ≈5.6s). */
const BATCH_TIMEOUT_MS = 30_000;
/** Max buffered utterance length before the safety valve forces a commit. */
const MAX_BUFFER_SECONDS = 60;
/** Health-probe HTTP timeouts — a health check must fail fast, not hang. */
const PROBE_TIMEOUT_MS = 5_000;
/** Max model ids echoed back in probe results. */
const MAX_LISTED_MODELS = 20;

// ---------------------------------------------------------------------------
// utterance buffer (24kHz PCM16 chunks)
// ---------------------------------------------------------------------------

class UtteranceBuffer {
  private chunks: Int16Array[] = [];
  private totalSamples = 0;

  get durationSec(): number {
    return this.totalSamples / REALTIME_AUDIO.sampleRate;
  }

  get isEmpty(): boolean {
    return this.totalSamples === 0;
  }

  append(pcm24k: Int16Array): void {
    if (pcm24k.length === 0) return;
    this.chunks.push(pcm24k);
    this.totalSamples += pcm24k.length;
  }

  /** Concatenate everything buffered so far and reset. */
  drain(): Int16Array | null {
    if (this.totalSamples === 0) return null;
    const out = new Int16Array(this.totalSamples);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    this.chunks = [];
    this.totalSamples = 0;
    return out;
  }

  /** Concatenate everything buffered so far WITHOUT resetting. */
  snapshot(): Int16Array | null {
    if (this.totalSamples === 0) return null;
    const out = new Int16Array(this.totalSamples);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  clear(): void {
    this.chunks = [];
    this.totalSamples = 0;
  }
}

// ---------------------------------------------------------------------------
// transport shim — speaks the frame dialect; fabricates wire events
// ---------------------------------------------------------------------------

class AudioCppSocket implements SttSocketLike {
  readyState = 0; // CONNECTING → OPEN after the cheap GET /health check

  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;

  private readonly buffer = new UtteranceBuffer();
  private utteranceSeq = 0;
  private inflight: AbortController | null = null;

  // --- live streaming state (additive; see ./live.ts) -----------------------
  /** Resolved duplex bridge (null while opening, or once finals-only). */
  private live: SttLiveChannel | null = null;
  /** Live given up for the rest of this session (shape problem / fault streak). */
  private liveOff = false;
  private liveFaults = 0;
  /** 16kHz samples pushed to the bridge for the utterance in flight. */
  private liveSamples = 0;
  /** Committed to the bridge, waiting for its `transcript.text.done`. */
  private liveAwaitingFinal = false;
  /** 24kHz utterance audio, held until the live final lands (fault ladder). */
  private fallbackFuel: Int16Array | null = null;
  private readonly liveSpeech = new LiveUtteranceText();
  private readonly resampler = new StreamResampler24to16();

  // --- ordered wire-event outbox -------------------------------------------
  // A final may wait on its utterance's analysis (`wait`). Delivering strictly
  // in queue order means such a final can never be overtaken by the next
  // utterance's partials (which would glue the wrong text to the wrong line).
  private readonly outbox: Array<{
    payload: Record<string, unknown>;
    wait: Promise<UtteranceSpeaker | null> | null;
  }> = [];
  private flushingOutbox = false;
  /** Analysis started when the current utterance was committed; rides its final. */
  private pendingSpeaker: Promise<UtteranceSpeaker | null> | null = null;

  // --- global request queue lease (mic/system serialize on the server lock) -
  /** Release for the current utterance's exclusive STT queue turn. */
  private utteranceLease: (() => void) | null = null;
  private waitingForLease = false;
  /** Committed utterances waiting for their queue turn (in arrival order). */
  private queuedUtterances: Int16Array[] = [];
  /** True right after commit enqueued an utterance so its trailing clear is ignored. */
  private queuedCommitJustHappened = false;
  /** Bumped by clear/close so stale queued leases are dropped. */
  private utteranceGen = 0;

  constructor(private readonly params: SttServerParams) {
    // Canonical ASR prompt code at the seam (constants.toSttLocale): UI
    // language codes are bare ('ja', 'fr', 'pt'), while the audio.cpp server
    // prompt table expects region forms for several of them ('ja-JP',
    // 'fr-FR', 'pt-BR', ...) and SILENTLY drops unknown bare prompts. Only
    // useConversation mapped its language before; the Transcribe page sent
    // bare codes straight through, so picking French/Japanese/etc. there
    // produced an empty transcript (2026-12-18 scan). Normalize once here so
    // every current and future caller agrees on the wire pin. Unknown codes
    // (toSttLocale -> '') keep their raw value for the legacy zh-variant
    // aliases that normalizeAsrLanguage still owns.
    const canonical = toSttLocale(params.language ?? '');
    this.params = { ...params, language: canonical || params.language };
    // OPEN is gated on a cheap GET /health (ms) so the hook's open-promise
    // rejects fast when the server is down (reconnect loop owns recovery).
    void this.openWhenHealthy();
    // The live bridge warms up in parallel (no inference lock is taken until
    // the first audio chunk of an utterance reaches `/live`).
    void this.openLive();
  }

  private async openWhenHealthy(): Promise<void> {
    const probe = openGateProbe(this.params);
    const headers: Record<string, string> = {};
    // The bearer token only ever goes to the audio origin (desktop). On web the
    // relay attaches the configured token server-side; /api/config never leaks it.
    if (!probe.viaAppServer && this.params.apiToken) {
      headers.authorization = `Bearer ${this.params.apiToken}`;
    }
    try {
      const res = await originFetch()(probe.url, {
        method: 'GET',
        headers,
        signal: probeTimeoutSignal(PROBE_TIMEOUT_MS),
      });
      if (res.status === 401 || res.status === 403) {
        this.fail(`AUTH_REQUIRED: audio.cpp rejected the API token (${res.status})`);
        return;
      }
      if (!res.ok) {
        this.fail(
          probe.viaAppServer
            ? `this server's health route returned ${res.status}`
            : `audio.cpp health check returned ${res.status}`,
        );
        return;
      }
      if (probe.viaAppServer) {
        // Same-origin route: HTTP 200 carries the audio server's verdict.
        const body = (await res.json().catch(() => null)) as
          | { status?: string; detail?: string; lastError?: string | null }
          | null;
        if (body?.status !== 'ok') {
          const detail = String(body?.detail ?? body?.lastError ?? '');
          this.fail(
            tokenProblemDetail(detail)
              ? `AUTH_REQUIRED: audio.cpp rejected the API token — ${detail}`
              : `audio.cpp server not reachable — ${detail || body?.status || 'no probe detail'}`,
          );
          return;
        }
      }
      if (this.readyState === 3) return; // closed while probing
      this.readyState = 1; // OPEN
      queueMicrotask(() => {
        if (this.readyState === 1) this.onopen?.(new Event('open'));
      });
    } catch (err) {
      this.fail(err instanceof Error ? err.message : String(err));
    }
  }

  private fail(reason: string): void {
    this.readyState = 3;
    queueMicrotask(() => {
      this.onerror?.(new Event('error'));
      this.onclose?.({ code: 1011, reason: reason.slice(0, 200) });
    });
  }

  /** Queue a wire event; `wait` delays (only) this entry until it settles. */
  private emit(payload: unknown, wait: Promise<UtteranceSpeaker | null> | null = null): void {
    this.outbox.push({ payload: payload as Record<string, unknown>, wait });
    if (!this.flushingOutbox) {
      this.flushingOutbox = true;
      queueMicrotask(() => {
        void this.flushOutbox();
      });
    }
  }

  /** Deliver queued events strictly in order, honouring each entry's wait. */
  private async flushOutbox(): Promise<void> {
    for (;;) {
      if (this.readyState >= 2) {
        this.outbox.length = 0; // closed: nothing more reaches the hook
        this.flushingOutbox = false;
        return;
      }
      const entry = this.outbox.shift();
      if (!entry) {
        this.flushingOutbox = false;
        return;
      }
      // A slow analysis must not hold the transcript back for ever.
      const speaker = entry.wait ? await settleSpeakerAnalysis(entry.wait) : null;
      if (this.readyState >= 2) {
        this.outbox.length = 0;
        this.flushingOutbox = false;
        return;
      }
      this.onmessage?.({
        data: JSON.stringify(speaker ? { ...entry.payload, speaker } : entry.payload),
      });
    }
  }

  /** Start the optional per-utterance analysis; null when none is registered. */
  private startSpeakerAnalysis(pcm24: Int16Array | null): Promise<UtteranceSpeaker | null> | null {
    const analyzer = getUtteranceAnalyzer();
    if (!analyzer || !pcm24 || pcm24.length === 0) return null;
    try {
      return analyzer(pcm24);
    } catch {
      return null;
    }
  }

  send(raw: string): void {
    if (this.readyState >= 2) return;
    let frame: { type?: string; audio?: string };
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }
    switch (frame.type) {
      case 'input_audio_buffer.append': {
        if (typeof frame.audio === 'string' && frame.audio) {
          const pcm24 = base64ToInt16(frame.audio);
          this.buffer.append(pcm24);
          this.queuedCommitJustHappened = false;
          // Live mode mirrors the same audio to `/live` (resampled on the way);
          // the buffer stays the utterance's fuel for the batch fault ladder.
          // The first chunk of an utterance acquires the global queue turn;
          // while another source holds it, audio stays buffered here.
          if (this.liveUsable) {
            if (this.utteranceLease && !this.liveAwaitingFinal) this.pushLive(pcm24);
            else this.ensureLiveLease();
          }
        }
        // Max-buffer safety valve: never let a never-committed utterance grow
        // past 60s (bounds request size; matches the SILENCE_RESET posture).
        if (this.buffer.durationSec >= MAX_BUFFER_SECONDS) {
          if (this.liveUsable) {
            if (this.utteranceLease && !this.liveAwaitingFinal && this.liveSamples > 0) {
              this.commitLive();
            } else {
              this.enqueueCommittedBuffer();
              this.ensureLiveLease();
            }
          } else {
            void this.transcribeNow();
          }
        }
        return;
      }
      case 'input_audio_buffer.commit':
        if (this.liveUsable) {
          if (this.utteranceLease && !this.liveAwaitingFinal) {
            if (this.liveSamples > 0) this.commitLive();
            else this.releaseUtteranceLease();
          } else {
            this.enqueueCommittedBuffer();
            this.ensureLiveLease();
          }
        } else {
          void this.transcribeNow();
        }
        return;
      case 'input_audio_buffer.clear':
        this.clearLive();
        return;
      default:
        return; // setup payloads / unknown frames are no-ops for batch
    }
  }

  /** Release the current utterance's exclusive queue turn (idempotent). */
  private releaseUtteranceLease(): void {
    const release = this.utteranceLease;
    this.utteranceLease = null;
    if (release) release();
  }

  /** Detach the current buffer as a committed utterance queued for its turn. */
  private enqueueCommittedBuffer(): void {
    const pcm24 = this.buffer.drain();
    if (!pcm24) return;
    this.queuedUtterances.push(pcm24);
    this.queuedCommitJustHappened = true;
  }

  /** Resume the next queued/buffered utterance once a turn is free. */
  private pumpNextUtterance(): void {
    if (!this.liveUsable || this.readyState >= 2) return;
    if (this.queuedUtterances.length > 0 || this.buffer.durationSec > 0) {
      this.ensureLiveLease();
    }
  }

  /**
   * Request the global STT queue turn for this utterance. While queued, audio
   * accumulates in `this.buffer` (and committed utterances in
   * `queuedUtterances`); on grant we replay the next utterance to the live
   * bridge and commit it if it already ended.
   */
  private ensureLiveLease(): void {
    if (this.utteranceLease || this.waitingForLease || !this.live || this.liveOff) return;
    if (this.queuedUtterances.length === 0 && this.buffer.durationSec === 0) return;

    const immediate = tryAcquireSttLease();
    if (immediate) {
      this.grantLiveLease(immediate);
      return;
    }

    this.waitingForLease = true;
    const gen = this.utteranceGen;
    void acquireSttLease().then((release) => {
      this.waitingForLease = false;
      if (gen !== this.utteranceGen || this.readyState >= 2 || !this.live || this.liveOff) {
        release();
        // A clear/close raced our wait; if a NEW utterance already buffered
        // audio, request a fresh turn for it.
        if (
          gen !== this.utteranceGen &&
          this.readyState < 2 &&
          this.liveUsable &&
          (this.queuedUtterances.length > 0 || this.buffer.durationSec > 0)
        ) {
          this.ensureLiveLease();
        }
        return;
      }
      this.grantLiveLease(release);
    });
  }

  private grantLiveLease(release: () => void): void {
    this.utteranceLease = release;

    const committed = this.queuedUtterances.shift();
    if (committed) {
      // Replay a committed utterance that waited for its turn, then commit it.
      // Do NOT merge it into `this.buffer`: that buffer may already hold audio
      // from a newer utterance of this same source. The committed audio is its
      // own fallback fuel, so both stay isolated.
      this.resampler.reset();
      this.liveSpeech.reset();
      this.liveSamples = 0;
      this.fallbackFuel = committed;
      this.pushLive(committed);
      // A synchronous append fault already released the turn / transcribes the
      // committed audio as fuel; do not commit on a dead or reassigned turn.
      if (!this.live || this.utteranceLease !== release) return;
      this.commitLiveFuel(committed);
      return;
    }

    const head = this.buffer.snapshot();
    if (head) {
      this.pushLive(head);
    } else {
      this.releaseUtteranceLease();
      this.pumpNextUtterance();
    }
  }

  // -------------------------------------------------------------------------
  // live streaming (partial deltas) — additive; batch finals are the ladder
  // -------------------------------------------------------------------------

  /** Is a live bridge usable for this session? */
  private get liveUsable(): boolean {
    return this.live !== null;
  }

  /**
   * Resolve the platform's duplex bridge. Absent bridge (web without a
   * configured `/live` relay, or an app build without the Rust commands) is an
   * ordinary outcome: this adapter simply stays finals-only.
   */
  private async openLive(): Promise<void> {
    const factory = getSttLiveChannelFactory();
    if (!factory || this.liveOff) return;
    let channel: SttLiveChannel | null;
    try {
      channel = await factory(this.params, this.handleLiveEvent);
    } catch (err) {
      this.latchLiveOff(`live bridge failed to open: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (!channel) return;
    if (this.readyState >= 2 || this.liveOff) {
      channel.close();
      return;
    }
    this.live = channel;
    console.info('[stt.audiocpp] live streaming on — partial deltas enabled');
    // A bridge that became ready after audio already arrived: queue a turn and
    // replay the buffered head when granted (do not touch /live before then).
    if (this.buffer.durationSec > 0) this.ensureLiveLease();
  }

  /** Resample pipeline 24kHz audio to 16kHz and push it to the bridge. */
  private pushLive(pcm24: Int16Array): void {
    const live = this.live;
    if (!live) return;
    const pcm16 = this.resampler.push(pcm24);
    if (pcm16.length === 0) return;
    this.liveSamples += pcm16.length;
    try {
      live.append(int16LEBytes(pcm16));
    } catch (err) {
      this.handleLiveEvent({
        kind: 'fault',
        retryable: true,
        message: `live append threw: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  /**
   * End the live utterance: terminating chunk upstream ⇒ the server finalizes
   * and sends `transcript.text.done`. The audio stays held in `fallbackFuel`
   * until that final lands, so a bridge fault mid-finalize loses no text.
   */
  private commitLive(): void {
    this.commitLiveFuel(this.buffer.drain());
  }

  /** Finish the live utterance using already-detached audio as fallback fuel. */
  private commitLiveFuel(fuel: Int16Array | null): void {
    this.fallbackFuel = fuel;
    // Analyse in parallel with the server finalising the utterance.
    this.pendingSpeaker = this.startSpeakerAnalysis(fuel);
    this.liveSpeech.reset();
    this.resampler.reset();
    this.liveSamples = 0;
    this.liveAwaitingFinal = true;
    try {
      this.live?.commit();
    } catch (err) {
      this.handleLiveEvent({
        kind: 'fault',
        retryable: true,
        message: `live commit threw: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  /** VAD anti-hallucination reset: drop the utterance in flight, keep the session. */
  private clearLive(): void {
    // `sendCommitAndClear` sends commit THEN clear. That trailing clear is
    // utterance bookkeeping — aborting the committing request would throw its
    // final away. The same applies right after a commit was queued behind
    // another source's turn. Only a clear with nothing committed is a reset.
    if (this.queuedCommitJustHappened) {
      this.queuedCommitJustHappened = false;
      return;
    }
    if (this.liveAwaitingFinal) return;

    // Invalidate any queued lease wait for the discarded utterance.
    this.utteranceGen += 1;
    this.pendingSpeaker = null;
    const hadPartials = !this.liveSpeech.isEmpty;
    this.buffer.clear(); // SILENCE_RESET anti-hallucination semantics
    this.resampler.reset();
    this.liveSpeech.reset();
    this.fallbackFuel = null;
    this.liveSamples = 0;
    try {
      this.live?.clear();
    } catch {
      // bridge already gone
    }
    this.releaseUtteranceLease();
    if (hadPartials) {
      // Interim text from the discarded utterance must leave the panel too.
      this.emit({ type: 'input_audio_buffer.cleared' });
    }
  }

  /** Give up on live for the rest of this session; batch finals take over. */
  private latchLiveOff(reason: string): void {
    if (this.liveOff) return;
    this.liveOff = true;
    this.pendingSpeaker = null;
    const live = this.live;
    this.live = null;
    this.liveSamples = 0;
    this.liveAwaitingFinal = false;
    this.liveSpeech.reset();
    this.resampler.reset();
    const fuel = this.fallbackFuel;
    this.fallbackFuel = null;
    const queued = this.queuedUtterances.splice(0);
    try {
      live?.close();
    } catch {
      // bridge already gone
    }
    this.releaseUtteranceLease();
    // Every committed but unanswered utterance falls back to batch (FIFO).
    // Any still-open buffer stays in place for its eventual commit.
    if (fuel && fuel.length > 0) void this.transcribePcm(fuel);
    for (const pcm of queued) void this.transcribePcm(pcm);
    console.warn(`[stt.audiocpp] ${reason} — finals-only for this session`);
  }

  /** Bridge callbacks → capture-pipeline wire events (or the batch ladder). */
  private handleLiveEvent = (event: SttLiveEvent): void => {
    if (this.readyState >= 2) return;

    if (event.kind === 'data') {
      const mapped = mapLivePayload(event.payload, this.liveSpeech);
      if (mapped.kind === 'partial') {
        // Cumulative text: the pipeline's partial contract REPLACES the line.
        this.emit({
          type: 'conversation.item.input_audio_transcription.delta',
          delta: mapped.text,
        });
        return;
      }
      if (mapped.kind === 'final') {
        this.liveAwaitingFinal = false;
        this.fallbackFuel = null;
        this.liveSpeech.reset();
        this.liveFaults = 0; // a clean final pays back earlier flakiness
        const text = mapped.text.trim();
        const speaker = this.pendingSpeaker;
        this.pendingSpeaker = null;
        if (text) {
          this.emit(
            {
              type: 'conversation.item.input_audio_transcription.completed',
              item_id: `acpp-${++this.utteranceSeq}`,
              transcript: text,
            },
            speaker,
          );
        }
        // Hand the server lock/queue turn to the other source / next utterance.
        this.releaseUtteranceLease();
        this.pumpNextUtterance();
      }
      return;
    }

    console.warn(`[stt.audiocpp] live fault (retryable=${event.retryable}): ${event.message}`);
    this.liveFaults += 1;
    this.liveAwaitingFinal = false;
    // The batch fallback re-analyzes the same audio itself.
    this.pendingSpeaker = null;
    this.liveSamples = 0;
    this.liveSpeech.reset();
    this.resampler.reset();
    const fuel = this.fallbackFuel;
    this.fallbackFuel = null;
    // Release the live turn before the batch fallback re-queues.
    this.releaseUtteranceLease();
    // A bridge problem must never cost the user text: batch-transcribe what we
    // had already pushed to `/live`.
    if (fuel && fuel.length > 0) void this.transcribePcm(fuel);
    // 400/404-class faults mean this server/build cannot do `/live` at all —
    // retrying every utterance for an hour adds nothing, so stop asking.
    if (!event.retryable || this.liveFaults >= LIVE_FAULT_LIMIT) {
      this.latchLiveOff(`live streaming disabled (${event.message})`);
    } else {
      this.pumpNextUtterance();
    }
  };

  /**
   * Batch-transcribe whatever the utterance buffer holds (finals-only posture,
   * and the live path's fault ladder).
   */
  private async transcribeNow(): Promise<void> {
    this.releaseUtteranceLease();
    const pcm24 = this.buffer.drain();
    if (!pcm24) return;
    await this.transcribePcm(pcm24);
  }

  /**
   * One batch transcription of specific 24kHz audio: resample once → WAV → POST
   * → fabricate the `completed` wire event. Silence (empty text) NO event.
   * Queued through the global STT lease so two sources never contend.
   */
  private async transcribePcm(pcm24: Int16Array): Promise<void> {
    // Analyse in parallel with the batch request.
    const speaker = this.startSpeakerAnalysis(pcm24);
    const wav = new Blob(
      [buildPcmWavBytes(downsample24to16(pcm24), 16_000)],
      { type: 'audio/wav' },
    );
    const release = await acquireSttLease();
    let ac: AbortController | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    try {
      // A trailing clear after commit is bookkeeping, not cancellation — only
      // a closed session drops a queued batch request.
      if (this.readyState >= 2) return;
      const controller = new AbortController();
      ac = controller;
      this.inflight = controller;
      timeout = setTimeout(() => controller.abort(), BATCH_TIMEOUT_MS);
      const signal = controller.signal;
      const language = normalizeAsrLanguage(this.params.language);

      let res = await getTranscriptTransport()({
        baseUrl: this.params.baseUrl,
        model: this.params.model,
        ...(language ? { language } : {}),
        ...(this.params.apiToken ? { apiToken: this.params.apiToken } : {}),
        wav,
        signal,
      });

      // Phase-0 correction: a language-rejection 500 retries ONCE without
      // the language field (server auto-detects).
      if (res.status === 500 && language) {
        const bodyText = await res.clone().text().catch(() => '');
        if (/language/i.test(bodyText)) {
          res = await getTranscriptTransport()({
            baseUrl: this.params.baseUrl,
            model: this.params.model,
            ...(this.params.apiToken ? { apiToken: this.params.apiToken } : {}),
            wav,
            signal,
          });
        }
      }

      const body = (await res.json().catch(() => ({}))) as {
        text?: unknown;
        error?: { code?: unknown; message?: unknown } | string;
      };

      if (res.status === 401 || res.status === 403) {
        // §7 future-auth: distinct, actionable state — never a generic down.
        this.emit({
          type: 'error',
          error: { message: `AUTH_REQUIRED: audio.cpp rejected the API token (${res.status})` },
        });
        return;
      }
      const errCode = typeof body.error === 'object' ? body.error?.code : undefined;
      if (res.status === 503 || /server_busy/i.test(String(errCode ?? ''))) {
        // Feeds the hook's error-streak → failover/degraded (honest posture).
        this.emit({ type: 'error', error: { message: `audio.cpp busy (${res.status})` } });
        return;
      }
      if (!res.ok) {
        const detail = typeof body.error === 'string' ? body.error : '';
        this.emit({
          type: 'error',
          error: { message: `audio.cpp ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}` },
        });
        return;
      }

      const text = String(body?.text ?? '').trim();
      if (!text) return; // silence → no completed event

      this.emit(
        {
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: `acpp-${++this.utteranceSeq}`,
          transcript: text,
        },
        speaker,
      );
    } catch (err) {
      // Aborts are deliberate (close/timeout teardown): the 30s budget abort
      // surfaces as an error frame so the streak/degraded path sees it.
      if (ac?.signal.aborted && this.readyState >= 2) return; // closed by teardown
      this.emit({
        type: 'error',
        error: { message: err instanceof Error ? err.message : String(err) },
      });
    } finally {
      if (timeout) clearTimeout(timeout);
      if (ac && this.inflight === ac) this.inflight = null;
      release();
    }
  }

  close(): void {
    if (this.readyState >= 2) return;
    this.utteranceGen += 1;
    this.queuedUtterances = [];
    this.queuedCommitJustHappened = false;
    this.pendingSpeaker = null;
    this.outbox.length = 0;
    this.inflight?.abort();
    this.inflight = null;
    this.buffer.clear();
    this.fallbackFuel = null;
    this.liveSamples = 0;
    this.liveAwaitingFinal = false;
    const live = this.live;
    this.live = null;
    try {
      // Aborts any in-flight `/live` request: the server's stream-error path
      // releases the model lock instead of idling out after us.
      live?.close();
    } catch {
      // bridge already gone
    }
    this.releaseUtteranceLease();
    this.readyState = 3;
    queueMicrotask(() => this.onclose?.({ code: 1000, reason: '' }));
  }
}

const SPEAKER_WAIT_MS = 1500;

/** Resolve with the analysis result, or null if it is slow or fails. */
function settleSpeakerAnalysis(wait: Promise<UtteranceSpeaker | null>): Promise<UtteranceSpeaker | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: UtteranceSpeaker | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), SPEAKER_WAIT_MS);
    wait.then(finish, () => finish(null));
  });
}

// ---------------------------------------------------------------------------
// connection factory
// ---------------------------------------------------------------------------

export function openAudioCppConnection(params: SttServerParams): SttConnection {
  return {
    // Never opened as a network socket — log-only pseudo-url (the transport
    // resolves the real endpoint itself).
    url: `${params.baseUrl}/v1/audio/transcriptions (audio-cpp batch shim)`,
    createSocket: () => new AudioCppSocket(params),
    setupPayloads: [], // batch mode: no handshake
    encodeAudioFrame: (pcm16: Int16Array) =>
      JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(pcm16) }),
    commitPayload: JSON.stringify({ type: 'input_audio_buffer.commit' }),
    clearPayload: JSON.stringify({ type: 'input_audio_buffer.clear' }),
    parseServerMessage: parseOpenAIRealtimeMessage, // relocated verbatim
  };
}

// ---------------------------------------------------------------------------
// health probe
// ---------------------------------------------------------------------------

/**
 * Probe the audio.cpp server:
 *  1. Reachable: GET /health (echoes `{status, backend, models, version}` —
 *     the version surfaces dev-build drift in `detail`).
 *  2. Loadable: the pin is in /v1/models (fallback: /health `models`).
 *  3. Deep (opt-in): a real silence-batch POST. **Busy policy:** 503 /
 *     `server_busy` → ok-with-busy-detail (a live session holds the single
 *     inference lock — NOT a false-degraded red). 401/403 → distinct
 *     actionable token error (never "offline").
 */
export async function probeAudioCppHealth(params: SttCheckHealthParams): Promise<SttProbeResult> {
  const { baseUrl, model, apiToken, deep = true } = params;
  const headers: Record<string, string> = {};
  if (apiToken) headers.authorization = `Bearer ${apiToken}`;

  // 1. Reachable -------------------------------------------------------------
  let version: string | null = null;
  let healthModelIds: string[] = [];
  try {
    const res = await originFetch()(new URL('/health', baseUrl), {
      method: 'GET',
      headers,
      signal: probeTimeoutSignal(PROBE_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) {
      return {
        reachable: true,
        loadable: false,
        error: `audio.cpp rejected the API token (${res.status}) — set stt_api_token`,
      };
    }
    if (!res.ok) {
      return {
        reachable: true,
        loadable: false,
        error: `GET /health on the audio.cpp server returned ${res.status}`,
        detail: 'server reachable but unhealthy',
      };
    }
    const health = (await res.json().catch(() => ({}))) as {
      version?: unknown;
      models?: unknown;
    };
    version = typeof health.version === 'string' ? health.version : null;
    if (Array.isArray(health.models)) healthModelIds = parseModelList(health.models);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      reachable: false,
      loadable: false,
      error: `audio.cpp server unreachable (GET ${new URL('/health', baseUrl)}): ${message}`,
      detail: 'server unreachable',
    };
  }

  // 2. Loadable --------------------------------------------------------------
  const probe = await probeModelIds(baseUrl, { token: apiToken ?? undefined });
  const ids = probe.modelIds.length > 0 ? probe.modelIds : healthModelIds;
  const availableModels = ids.slice(0, MAX_LISTED_MODELS);

  if (ids.length === 0) {
    return {
      reachable: true,
      loadable: false,
      error: 'Model registry is empty — no STT models are available on the audio.cpp server.',
    };
  }
  if (!isModelPinned(model, ids)) {
    return {
      reachable: true,
      loadable: false,
      availableModels,
      error: `Model "${model}" is not registered on the audio.cpp server (GET /v1/models)`,
    };
  }

  const versionNote = version ? ` audio.cpp v${version}` : '';

  if (!deep) {
    return {
      reachable: true,
      loadable: true,
      availableModels,
      detail: `Shallow probe: model pin present in /v1/models.${versionNote}`,
    };
  }

  // 3. Deep: real silence-batch inference (no language field — auto-detect).
  try {
    const form = new FormData();
    form.append('model', model);
    form.append('file', new Blob([buildSilenceProbeWav()], { type: 'audio/wav' }), 'stt-health-probe.wav');
    // Deep inference probe — the web /api/stt/health route owns this; the
    // desktop bootstrap NEVER requests deep (single inference lock). The
    // origin seam keeps web semantics identical (falls back to global fetch).
    const res = await originFetch()(new URL('/v1/audio/transcriptions', baseUrl), {
      method: 'POST',
      body: form,
      headers,
      signal: probeTimeoutSignal(PROBE_TIMEOUT_MS * 4),
    });

    if (res.status === 401 || res.status === 403) {
      return {
        reachable: true,
        loadable: false,
        availableModels,
        error: `audio.cpp rejected the API token (${res.status}) — set stt_api_token`,
      };
    }

    let busyBody = '';
    if (!res.ok) busyBody = await res.clone().text().catch(() => '');

    if (res.status === 503 || /server_busy/i.test(busyBody)) {
      // A live session holds the model: honest ok-with-busy, not red.
      return {
        reachable: true,
        loadable: true,
        inferenceOk: false,
        availableModels,
        detail: `audio.cpp busy — a live session holds the model.${versionNote}`,
      };
    }

    if (!res.ok) {
      return {
        reachable: true,
        loadable: false,
        inferenceOk: false,
        availableModels,
        error: `STT inference probe failed: POST /v1/audio/transcriptions → ${res.status}${busyBody ? ` (${busyBody.slice(0, 200)})` : ''}`,
      };
    }

    return {
      reachable: true,
      loadable: true,
      inferenceOk: true,
      availableModels,
      detail: `STT inference probe passed.${versionNote}`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      reachable: true,
      loadable: false,
      inferenceOk: false,
      availableModels,
      error: `STT inference probe failed: ${message}`,
    };
  }
}

// ---------------------------------------------------------------------------
// backend definition
// ---------------------------------------------------------------------------

export const AUDIO_CPP_BACKEND: SttBackend = {
  id: 'audio-cpp',
  label: 'audio.cpp (Nemotron ASR)',
  openConnection: openAudioCppConnection,
  checkHealth: probeAudioCppHealth,
};
