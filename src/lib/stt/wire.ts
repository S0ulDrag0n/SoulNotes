// ---------------------------------------------------------------------------
// Wire-format helpers shared by STT backends (relocated out of the deleted
// legacy realtime module during the 2026-12 audio.cpp cutover).
// ---------------------------------------------------------------------------
// These are provider-neutral: the `audio-cpp` adapter fabricates the same
// OpenAI-realtime-shaped `completed` events so the capture pipeline (dedupe,
// batcher, error streak) stays untouched, and a future SSE/streaming bridge
// would emit them too.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Message parsing (OpenAI Realtime wire shapes)
// ---------------------------------------------------------------------------

import type { SttTranscriptPayload, SttWireDecoded } from './types';
import { getDesktopOriginFetch, type OriginFetch } from './transport';

/**
 * Origin fetch: global fetch on web/server; the plugin-http companion once the
 * desktop bootstrap installs it (the webview cannot CORS-probe a plain-http
 * LAN origin directly). Resolution happens per call so the seam installs
 * cleanly after module import.
 */
function originFetch(): OriginFetch {
  return getDesktopOriginFetch() ?? ((input, init) => globalThis.fetch(input as RequestInfo, init));
}

/** Probe HTTP timeouts — a health check must fail fast, not hang. */
const PROBE_TIMEOUT_MS = 5000;

/** Silent probe wav: ~40ms of 16kHz mono PCM16 (exercises warm-up, not audio). */
const PROBE_WAV_SAMPLES = 640;
const PROBE_SAMPLE_RATE = 16000;

/** AbortSignal.timeout is absent in some embedded/jsdom runtimes; probe without one there. */
export function probeTimeoutSignal(ms: number): AbortSignal | undefined {
  try {
    return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(ms)
      : undefined;
  } catch {
    return undefined;
  }
}

/** A final's optional speaker tag; anything malformed is treated as absent. */
function parseSpeaker(value: unknown): SttTranscriptPayload['speaker'] | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const speaker = value as { id?: unknown; score?: unknown; uncertain?: unknown };
  if (typeof speaker.id !== 'string' || !speaker.id) return undefined;
  if (typeof speaker.score !== 'number' || !Number.isFinite(speaker.score)) return undefined;
  return {
    id: speaker.id,
    score: speaker.score,
    uncertain: speaker.uncertain === true,
  };
}

export function parseOpenAIRealtimeMessage(raw: string): SttWireDecoded | null {
  try {
    const data = JSON.parse(raw);

    if (typeof data !== 'object' || data === null) {
      // Bare JSON scalar — old pipeline treated it as a final transcript.
      return { transcript: { text: String(data), isFinal: true } };
    }

    if (data.type === 'error') {
      const message = data.error?.message
        ?? data.reason
        ?? data.message
        ?? JSON.stringify(data.error ?? data).slice(0, 300);
      return { error: String(message) };
    }

    // Streaming backend discarded the utterance in flight (VAD reset): the
    // interim line it had shown will never be finalized — drop it.
    if (data.type === 'input_audio_buffer.cleared') {
      return { discardPartial: true };
    }

    // Streaming transcripts (partial/interim results)
    if (data.type === 'conversation.item.input_audio_transcription.delta') {
      const delta = data.delta ?? data.text ?? data.content ?? data?.data?.text;
      if (typeof delta === 'string' && delta.trim()) {
        return { transcript: { text: delta, isFinal: false } };
      }
      return null;
    }

    if (typeof data === 'string') {
      return { transcript: { text: data, isFinal: true } };
    }

    if (data.type === 'conversation.item.input_audio_transcription.completed') {
      const transcription =
        data.transcript ??
        data.item?.transcript ??
        data.item?.content?.[0]?.transcript ??
        data.item?.payload?.transcriptions?.[0]?.text;
      if (typeof transcription === 'string') {
        // OpenAI realtime style `item_id` (top level); `item.id` as fallback.
        const itemId =
          typeof data.item_id === 'string'
            ? data.item_id
            : typeof data.item?.id === 'string'
              ? data.item.id
              : undefined;
        const speaker = parseSpeaker(data.speaker);
        return {
          transcript: {
            text: transcription,
            isFinal: true,
            ...(itemId ? { serverItemId: itemId } : {}),
            ...(speaker ? { speaker } : {}),
          },
        };
      }
      return null;
    }

    const text =
      data.text ??
      data.transcript ??
      data.output_text ??
      data.delta ??
      data.content ??
      data?.data?.text;
    if (typeof text === 'string') {
      return { transcript: { text, isFinal: true } };
    }

    return null;
  } catch {
    // Non-JSON frame: the old pipeline surfaced it as a final transcript.
    return { transcript: { text: raw, isFinal: true } };
  }
}

// ---------------------------------------------------------------------------
// WAV building
// ---------------------------------------------------------------------------

/**
 * Minimal 16-bit PCM mono WAV — truthful header + arbitrary PCM16 samples.
 * Pure function so payload construction is testable without network.
 */
export function buildPcmWavBytes(samples: Int16Array, sampleRate: number): Uint8Array<ArrayBuffer> {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);          // PCM chunk size
  view.setUint16(20, 1, true);           // PCM format
  view.setUint16(22, 1, true);           // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate (2 bytes/sample)
  view.setUint16(32, 2, true);           // block align
  view.setUint16(34, 16, true);          // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i], true);

  return new Uint8Array(buffer);
}

/** Silence-only WAV for health probes (thin wrapper over buildPcmWavBytes). */
export function buildSilenceProbeWav(sampleCount = PROBE_WAV_SAMPLES, sampleRate = PROBE_SAMPLE_RATE): Uint8Array<ArrayBuffer> {
  return buildPcmWavBytes(new Int16Array(sampleCount), sampleRate);
}

// ---------------------------------------------------------------------------
// base64 ↔ Int16 (frame dialect payload codec)
// ---------------------------------------------------------------------------

/** Decode the base64 PCM16 payload of an `input_audio_buffer.append` frame. */
export function base64ToInt16(b64: string): Int16Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const out = new Int16Array(bytes.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

// ---------------------------------------------------------------------------
// Model registry helpers
// ---------------------------------------------------------------------------

/** Match a model pin against listed ids, tolerating an owner prefix on either side. */
export function isModelPinned(model: string, ids: Iterable<string>): boolean {
  const names = new Set(ids);
  if (names.has(model)) return true;
  const short = model.includes('/') ? model.split('/').pop()! : model;
  for (const name of names) {
    const bare = name.includes('/') ? name.split('/').pop()! : name;
    if (bare === short) return true;
  }
  return false;
}

export function parseModelList(payload: unknown): string[] {
  const entries = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as { data?: unknown })?.data)
      ? ((payload as { data: unknown[] }).data)
      : [];
  const ids: string[] = [];
  for (const entry of entries) {
    const id = typeof entry === 'string'
      ? entry
      : typeof (entry as { id?: unknown })?.id === 'string'
        ? (entry as { id: string }).id
        : null;
    if (id) ids.push(id);
  }
  return ids;
}

function collectVoiceIds(payload: unknown): string[] {
  const voices: string[] = [];
  const entries = Array.isArray((payload as { data?: unknown })?.data)
    ? ((payload as { data: unknown[] }).data)
    : Array.isArray(payload)
      ? (payload as unknown[])
      : [];
  for (const entry of entries) {
    const raw = (entry as { voices?: unknown; params?: { voices?: unknown } })?.voices
      ?? (entry as { params?: { voices?: unknown } })?.params?.voices;
    if (Array.isArray(raw)) {
      for (const v of raw) if (typeof v === 'string') voices.push(v);
      else if (typeof (v as { id?: unknown })?.id === 'string') voices.push((v as { id: string }).id);
    }
  }
  return voices;
}

export interface ModelProbeResult {
  reachable: boolean;
  modelIds: string[];
  voiceIds: string[];
  error?: string;
}

/**
 * Enumerate what the audio.cpp server currently serves:
 *  1. `GET /v1/models` (+ `?include_params=true` when asked) — ids, and
 *     voice ids when params carry them;
 *  2. fallback: the `models` array in the `GET /health` payload;
 *  3. voices fallback: `GET /v1/audio/voices` → `{voices:[…]}`
 *     (note: `/v1/voices` is NOT a route on this server — do not add it).
 * Optional bearer for future-auth deployments. Never throws.
 */
export async function probeModelIds(
  baseUrl: string,
  opts: { token?: string; includeParams?: boolean } = {},
): Promise<ModelProbeResult> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;

  let reachable = false;
  let modelIds: string[] = [];
  let voiceIds: string[] = [];
  let error: string | undefined;

  try {
    const url = new URL('/v1/models', baseUrl);
    if (opts.includeParams) url.searchParams.set('include_params', 'true');
    const response = await originFetch()(url, { method: 'GET', headers, signal: probeTimeoutSignal(PROBE_TIMEOUT_MS) });
    reachable = true;
    if (response.ok) {
      const payload: unknown = await response.json().catch(() => null);
      modelIds = parseModelList(payload);
      voiceIds = collectVoiceIds(payload);
    } else {
      error = `GET /v1/models returned ${response.status}`;
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  // /health.models fallback (defensive against dev-build drift).
  if (modelIds.length === 0) {
    try {
      const response = await originFetch()(new URL('/health', baseUrl), { method: 'GET', headers, signal: probeTimeoutSignal(PROBE_TIMEOUT_MS) });
      reachable = true;
      if (response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        const healthModels = (payload as { models?: unknown })?.models;
        if (Array.isArray(healthModels)) modelIds = parseModelList(healthModels);
        const healthVoices = (payload as { voices?: unknown })?.voices;
        if (voiceIds.length === 0 && Array.isArray(healthVoices)) {
          for (const v of healthVoices) if (typeof v === 'string') voiceIds.push(v);
        }
      }
    } catch {
      // health fallback unavailable — keep the earlier result
    }
  }

  // /v1/audio/voices fallback for the voice enumeration surface.
  if (voiceIds.length === 0) {
    try {
      const response = await originFetch()(new URL('/v1/audio/voices', baseUrl), { method: 'GET', headers, signal: probeTimeoutSignal(PROBE_TIMEOUT_MS) });
      if (response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        const voices = (payload as { voices?: unknown })?.voices;
        if (Array.isArray(voices)) {
          for (const v of voices) if (typeof v === 'string') voiceIds.push(v);
        }
      }
    } catch {
      // voices stay empty — callers merge a static fallback
    }
  }

  return { reachable, modelIds, voiceIds, ...(error ? { error } : {}) };
}
