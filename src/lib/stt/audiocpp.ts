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
// and the WAV header truthfully stamps 16000.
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
import { REALTIME_AUDIO } from '@/lib/constants';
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

/**
 * Origin fetch for the shim's OPEN gate and health probes. Web: global fetch.
 * Desktop (Phase 2): the plugin-http companion installed at bootstrap — the
 * webview origin is CORS-blocked from a plain-http LAN server, so probing the
 * audio.cpp origin directly with global fetch would always "fail" there.
 */
function originFetch(): OriginFetch {
  return getDesktopOriginFetch() ?? ((input, init) => globalThis.fetch(input as RequestInfo, init));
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

  constructor(private readonly params: SttServerParams) {
    // OPEN is gated on a cheap GET /health (ms) so the hook's open-promise
    // rejects fast when the server is down (reconnect loop owns recovery).
    void this.openWhenHealthy();
  }

  private async openWhenHealthy(): Promise<void> {
    const headers: Record<string, string> = {};
    if (this.params.apiToken) headers.authorization = `Bearer ${this.params.apiToken}`;
    try {
      const res = await originFetch()(new URL('/health', this.params.baseUrl), {
        method: 'GET',
        headers,
        signal: probeTimeoutSignal(PROBE_TIMEOUT_MS),
      });
      if (res.status === 401 || res.status === 403) {
        this.fail(`AUTH_REQUIRED: audio.cpp rejected the API token (${res.status})`);
        return;
      }
      if (!res.ok) {
        this.fail(`audio.cpp health check returned ${res.status}`);
        return;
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

  private emit(payload: unknown): void {
    const raw = JSON.stringify(payload);
    queueMicrotask(() => {
      if (this.readyState === 1 || this.readyState === 0) {
        this.onmessage?.({ data: raw });
      }
    });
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
      case 'input_audio_buffer.append':
        if (typeof frame.audio === 'string' && frame.audio) {
          this.buffer.append(base64ToInt16(frame.audio));
        }
        // Max-buffer safety valve: never let a never-committed utterance grow
        // past 60s (bounds request size; matches the SILENCE_RESET posture).
        if (this.buffer.durationSec >= MAX_BUFFER_SECONDS) void this.transcribeNow();
        return;
      case 'input_audio_buffer.commit':
        void this.transcribeNow();
        return;
      case 'input_audio_buffer.clear':
        this.buffer.clear(); // SILENCE_RESET anti-hallucination semantics
        return;
      default:
        return; // setup payloads / unknown frames are no-ops for batch
    }
  }

  /**
   * One batch transcription: drain → resample once → WAV → POST → fabricate
   * the `completed` wire event. Silence (empty text) produces NO event.
   */
  private async transcribeNow(): Promise<void> {
    const pcm24 = this.buffer.drain();
    if (!pcm24) return;

    const wav = new Blob(
      [buildPcmWavBytes(downsample24to16(pcm24), 16_000)],
      { type: 'audio/wav' },
    );

    const ac = new AbortController();
    const timeout = setTimeout(() => ac.abort(), BATCH_TIMEOUT_MS);
    this.inflight = ac;
    const language = normalizeAsrLanguage(this.params.language);

    try {
      let res = await getTranscriptTransport()({
        baseUrl: this.params.baseUrl,
        model: this.params.model,
        ...(language ? { language } : {}),
        ...(this.params.apiToken ? { apiToken: this.params.apiToken } : {}),
        wav,
        signal: ac.signal,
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
            signal: ac.signal,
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

      this.emit({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: `acpp-${++this.utteranceSeq}`,
        transcript: text,
      });
    } catch (err) {
      // Aborts are deliberate (close/timeout teardown): the 30s budget abort
      // surfaces as an error frame so the streak/degraded path sees it.
      if (ac.signal.aborted && this.readyState >= 2) return; // closed by teardown
      this.emit({
        type: 'error',
        error: { message: err instanceof Error ? err.message : String(err) },
      });
    } finally {
      clearTimeout(timeout);
      if (this.inflight === ac) this.inflight = null;
    }
  }

  close(): void {
    if (this.readyState >= 2) return;
    this.inflight?.abort();
    this.inflight = null;
    this.buffer.clear();
    this.readyState = 3;
    queueMicrotask(() => this.onclose?.({ code: 1000, reason: '' }));
  }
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
