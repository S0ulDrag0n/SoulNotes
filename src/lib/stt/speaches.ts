// ---------------------------------------------------------------------------
// Speaches STT backend — OpenAI Realtime protocol over WebSocket
// ---------------------------------------------------------------------------
// Speaches serves the OpenAI Realtime API wire format (`/v1/realtime`,
// `input_audio_buffer.*` events) and lists its models on `/v1/models`.
// All of that protocol detail lives here; the capture pipeline never
// references it directly.
// ---------------------------------------------------------------------------

import { int16ToBase64 } from '@/utils/audio';
import { REALTIME_SESSION_INSTRUCTIONS } from '@/lib/constants';
import type {
  SttBackend,
  SttCheckHealthParams,
  SttConnection,
  SttProbeResult,
  SttServerParams,
  SttWireDecoded,
} from './types';

/** Probe HTTP timeouts — a health check must fail fast, not hang. */
const PROBE_TIMEOUT_MS = 5000;
/** Max model ids echoed back in probe results. */
const MAX_LISTED_MODELS = 20;
/** Silent probe wav: ~40ms of 16kHz mono PCM16 (stretches Whisper warm-up, not audio). */
const PROBE_WAV_SAMPLES = 640;
const PROBE_SAMPLE_RATE = 16000;

/** AbortSignal.timeout is absent in some embedded/jsdom runtimes; probe without one there. */
function probeTimeoutSignal(ms: number): AbortSignal | undefined {
  try {
    return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(ms)
      : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Realtime URL + session setup
// ---------------------------------------------------------------------------

export function buildRealtimeUrl(params: SttServerParams): string {
  const { baseUrl, model, language, intent = 'transcription' } = params;
  const url = new URL('/v1/realtime', baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${url}?intent=${encodeURIComponent(intent)}&model=${encodeURIComponent(model)}&language=${encodeURIComponent(language)}`;
}

export function sessionInstructions(language: string): string {
  const extraInstructions = language === 'zh'
    ? ' Respond in Traditional Chinese.'
    : '';
  return `${REALTIME_SESSION_INSTRUCTIONS}${extraInstructions}`;
}

// ---------------------------------------------------------------------------
// Message parsing (port of the hook's parseRealtimeMessage, without React)
// ---------------------------------------------------------------------------

export function parseSpeachesMessage(raw: string): SttWireDecoded | null {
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
        return {
          transcript: {
            text: transcription,
            isFinal: true,
            ...(itemId ? { serverItemId: itemId } : {}),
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
// Connection factory
// ---------------------------------------------------------------------------

export function openSpeachesConnection(params: SttServerParams): SttConnection {
  const { model, language } = params;
  return {
    url: buildRealtimeUrl(params),
    setupPayloads: [
      JSON.stringify({
        type: 'session.update',
        session: {
          instructions: sessionInstructions(language),
          input_audio_transcription: { model },
        },
      }),
    ],
    encodeAudioFrame: (pcm16: Int16Array) =>
      JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(pcm16) }),
    commitPayload: JSON.stringify({ type: 'input_audio_buffer.commit' }),
    clearPayload: JSON.stringify({ type: 'input_audio_buffer.clear' }),
    parseServerMessage: parseSpeachesMessage,
  };
}

// ---------------------------------------------------------------------------
// Health probing
// ---------------------------------------------------------------------------

/**
 * Minimal 16-bit PCM WAV — header + silence (all zeros).
 * A pure function so the probe payload is testable without network.
 */
export function buildSilenceWavBytes(sampleCount = PROBE_WAV_SAMPLES, sampleRate = PROBE_SAMPLE_RATE): Uint8Array<ArrayBuffer> {
  const dataBytes = sampleCount * 2;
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
  // Samples stay zero (silence)

  return new Uint8Array(buffer);
}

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

type ModelListResult =
  | { reachable: true; ids: string[] }
  | { reachable: boolean; error: string };

function parseModelList(payload: unknown): string[] {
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

async function listSpeachesModels(baseUrl: string): Promise<ModelListResult> {
  let response: Response;
  try {
    response = await fetch(new URL('/v1/models', baseUrl), {
      method: 'GET',
      signal: probeTimeoutSignal(PROBE_TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { reachable: false, error: `STT server unreachable (GET ${new URL('/v1/models', baseUrl)}): ${message}` };
  }
  if (!response.ok) {
    return { reachable: true, error: `GET /v1/models on the STT server returned ${response.status}` };
  }
  try {
    const payload: unknown = await response.json();
    return { reachable: true, ids: parseModelList(payload) };
  } catch {
    return { reachable: true, error: 'GET /v1/models returned a non-JSON body' };
  }
}

async function probeSpeachesInference(
  baseUrl: string,
  model: string,
): Promise<{ ok: boolean; error?: string; latencyMs: number }> {
  const started = Date.now();
  try {
    const form = new FormData();
    form.append('model', model);
    form.append(
      'file',
      new Blob([buildSilenceWavBytes()], { type: 'audio/wav' }),
      'stt-health-probe.wav',
    );
    const response = await fetch(new URL('/v1/audio/transcriptions', baseUrl), {
      method: 'POST',
      body: form,
      signal: probeTimeoutSignal(PROBE_TIMEOUT_MS * 4),
    });
    const latencyMs = Date.now() - started;
    if (response.ok) {
      return { ok: true, latencyMs };
    }
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 200).trim();
    } catch {
      // ignore body read failures
    }
    return { ok: false, error: `STT inference probe failed: POST /v1/audio/transcriptions → ${response.status}${detail ? ` (${detail})` : ''}`, latencyMs };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `STT inference probe failed: ${message}`, latencyMs: Date.now() - started };
  }
}

/**
 * Probe the Speaches server:
 *  1. Is it reachable (GET /v1/models)?
 *  2. Is the pinned model registered?
 *  3. (deep) Does STT inference actually answer? — this is what catches the
 *     deployed failure mode where the server is up but STT returns 500s.
 */
export async function probeSpeachesHealth(params: SttCheckHealthParams): Promise<SttProbeResult> {
  const { baseUrl, model, deep = true } = params;

  const list = await listSpeachesModels(baseUrl);
  if (!('ids' in list)) {
    const reachable = list.reachable !== false;
    return {
      reachable,
      loadable: false,
      error: list.error,
      detail: reachable ? 'model registry unavailable' : 'server unreachable',
    };
  }
  if (list.ids.length === 0) {
    return { reachable: true, loadable: false, error: 'Model registry is empty — no STT models are available.' };
  }

  const availableModels = list.ids.slice(0, MAX_LISTED_MODELS);
  if (!isModelPinned(model, list.ids)) {
    return {
      reachable: true,
      loadable: false,
      availableModels,
      error: `Model "${model}" is not in the Speaches model registry (GET /v1/models)`,
    };
  }

  if (!deep) {
    return {
      reachable: true,
      loadable: true,
      availableModels,
      detail: 'Shallow probe: model pin present in /v1/models (inference not exercised).',
    };
  }

  const inference = await probeSpeachesInference(baseUrl, model);
  if (!inference.ok) {
    return {
      reachable: true,
      loadable: false,
      inferenceOk: false,
      availableModels,
      error: inference.error,
    };
  }
  return {
    reachable: true,
    loadable: true,
    inferenceOk: true,
    availableModels,
    detail: `STT inference probe passed in ${inference.latencyMs}ms.`,
  };
}

// ---------------------------------------------------------------------------
// Backend definition
// ---------------------------------------------------------------------------

export const SPEACHES_BACKEND: SttBackend = {
  id: 'speaches',
  label: 'Speaches (faster-whisper)',
  openConnection: openSpeachesConnection,
  checkHealth: probeSpeachesHealth,
};
