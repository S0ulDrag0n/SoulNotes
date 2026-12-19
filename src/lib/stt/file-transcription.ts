// ---------------------------------------------------------------------------
// File-drop / upload transcription (audio or video file → transcript text)
// ---------------------------------------------------------------------------
// Files are decoded in the browser (Web Audio decodeAudioData), mixed to mono,
// resampled to 16kHz PCM16, split into ≤25s segments at low-energy boundaries,
// and transcribed sequentially through the SAME batch transport as live
// capture (web relay on web; tauri-plugin-http on desktop). Each request takes
// the global STT queue lease so uploaded files never overlap each other or a
// live session on the server's single inference lock.

import { downsampleBuffer, floatTo16BitPCM } from '@/utils/audio';
import { buildPcmWavBytes } from './wire';
import { getTranscriptTransport, normalizeAsrLanguage } from './transport';
import { acquireSttLease } from './request-queue';

export const FILE_SAMPLE_RATE = 16_000;
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_FILE_MINUTES = 30;
export const DEFAULT_CHUNK_SECONDS = 25;
const SEARCH_SECONDS = 2;
const MIN_SEGMENT_SECONDS = 5;
const REQUEST_TIMEOUT_MS = 60_000;

const SUPPORTED_EXTENSIONS = new Set([
  'wav', 'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'weba', 'webm',
  'mp4', 'm4v', 'mov', 'mkv',
]);

export function isSupportedAudioFile(file: { name?: string; type?: string }): boolean {
  const type = (file.type ?? '').toLowerCase();
  if (type.startsWith('audio/') || type.startsWith('video/')) return true;
  const name = file.name ?? '';
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return SUPPORTED_EXTENSIONS.has(ext);
}

export interface AudioBufferLike {
  sampleRate: number;
  numberOfChannels: number;
  length: number;
  getChannelData(channel: number): Float32Array;
}

/** Mix an AudioBuffer-like object to mono + 16kHz PCM16. */
export function audioBufferToPcm16(
  buffer: AudioBufferLike,
  targetRate: number = FILE_SAMPLE_RATE,
): Int16Array {
  const channels = Math.max(1, buffer.numberOfChannels);
  const mono = new Float32Array(buffer.length);
  for (let channel = 0; channel < channels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < mono.length && i < data.length; i++) {
      mono[i] += data[i] / channels;
    }
  }
  const resampled = downsampleBuffer(mono, buffer.sampleRate, targetRate);
  return floatTo16BitPCM(resampled);
}

export async function decodeAudioFileToPcm16(
  file: Blob,
  decode?: (arrayBuffer: ArrayBuffer) => Promise<AudioBufferLike>,
): Promise<Int16Array> {
  let arrayBuffer: ArrayBuffer;
  try {
    arrayBuffer = await file.arrayBuffer();
  } catch {
    throw new Error('Could not read this file.');
  }

  let decoded: AudioBufferLike;
  try {
    if (decode) {
      decoded = await decode(arrayBuffer);
    } else {
      const Ctor =
        (globalThis as unknown as { AudioContext?: new () => AudioContext }).AudioContext ??
        (globalThis as unknown as { webkitAudioContext?: new () => AudioContext }).webkitAudioContext;
      if (!Ctor) throw new Error('Audio decoding unavailable');
      const ctx = new Ctor();
      try {
        decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
      } finally {
        try {
          await ctx.close();
        } catch {
          // ignore close errors
        }
      }
    }
  } catch {
    throw new Error(
      'Could not decode this audio file. Try WAV, MP3, M4A, OGG, FLAC, or MP4/WebM.',
    );
  }

  if (!decoded || decoded.length === 0) {
    throw new Error('The file contains no audio.');
  }
  const durationSeconds = decoded.length / Math.max(1, decoded.sampleRate);
  if (durationSeconds > MAX_FILE_MINUTES * 60) {
    throw new Error(`Audio is too long. The limit is ${MAX_FILE_MINUTES} minutes.`);
  }
  return audioBufferToPcm16(decoded);
}

export interface PcmSegment {
  pcm: Int16Array;
  startSeconds: number;
}

/**
 * Split 16kHz PCM into ≤maxSeconds segments, preferring the quietest 20ms
 * window near the end of each window so cuts land on pauses instead of words.
 */
export function segmentPcm16(
  pcm16: Int16Array,
  sampleRate: number = FILE_SAMPLE_RATE,
  maxSeconds: number = DEFAULT_CHUNK_SECONDS,
  searchSeconds: number = SEARCH_SECONDS,
  minSeconds: number = MIN_SEGMENT_SECONDS,
): PcmSegment[] {
  if (pcm16.length === 0) return [];
  const maxSamples = Math.max(1, Math.floor(maxSeconds * sampleRate));
  const minSamples = Math.min(maxSamples, Math.floor(minSeconds * sampleRate));
  const searchSamples = Math.min(
    Math.max(0, maxSamples - minSamples),
    Math.max(0, Math.floor(searchSeconds * sampleRate)),
  );
  const windowSamples = Math.max(1, Math.floor(0.02 * sampleRate));
  const step = Math.max(1, Math.floor(0.05 * sampleRate));

  const segments: PcmSegment[] = [];
  let start = 0;
  while (start < pcm16.length) {
    const remaining = pcm16.length - start;
    let end: number;
    if (remaining <= maxSamples) {
      end = pcm16.length;
    } else {
      const target = start + maxSamples;
      const searchStart = Math.max(start + minSamples, target - searchSamples);
      let bestCut = target;
      let bestEnergy = Infinity;
      for (let cut = searchStart; cut <= target; cut += step) {
        const from = Math.max(start, cut - windowSamples);
        let sum = 0;
        for (let i = from; i < cut; i++) {
          const v = pcm16[i];
          sum += v * v;
        }
        const energy = sum / Math.max(1, cut - from);
        if (energy < bestEnergy) {
          bestEnergy = energy;
          bestCut = cut;
        }
      }
      end = bestCut;
    }
    if (end <= start) end = Math.min(pcm16.length, start + maxSamples);
    segments.push({ pcm: pcm16.slice(start, end), startSeconds: start / sampleRate });
    start = end;
  }
  return segments;
}

export interface FileTranscriptionOptions {
  baseUrl: string;
  model: string;
  language?: string;
  apiToken?: string;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
  chunkSeconds?: number;
  requestTimeoutMs?: number;
}

export interface FileTranscriptionChunk {
  text: string;
  startSeconds: number;
}

class FileTranscriptionError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = 'FileTranscriptionError';
  }
}

function requestSignal(
  external: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    },
  };
}

async function transcribeSegment(
  wav: Blob,
  options: FileTranscriptionOptions,
): Promise<string> {
  const release = await acquireSttLease();
  try {
    if (options.signal?.aborted) {
      throw new FileTranscriptionError('Transcription cancelled.', 'aborted');
    }
    const language = normalizeAsrLanguage(options.language);
    const timeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;

    const send = async (lang: string | undefined) => {
      const ctl = requestSignal(options.signal, timeoutMs);
      try {
        return await getTranscriptTransport()({
          baseUrl: options.baseUrl,
          model: options.model,
          ...(lang ? { language: lang } : {}),
          ...(options.apiToken ? { apiToken: options.apiToken } : {}),
          wav,
          signal: ctl.signal,
        });
      } catch (err) {
        if (ctl.timedOut() && !options.signal?.aborted) {
          throw new FileTranscriptionError('Transcription request timed out.', 'timeout');
        }
        if (options.signal?.aborted) {
          throw new FileTranscriptionError('Transcription cancelled.', 'aborted');
        }
        throw new FileTranscriptionError(
          err instanceof Error ? err.message : String(err),
          'network',
        );
      } finally {
        ctl.cleanup();
      }
    };

    let res = await send(language);
    // Same language-rejection correction as the live adapter: retry once
    // without the language field for servers that reject the locale.
    if (res.status === 500 && language) {
      const bodyText = await res.clone().text().catch(() => '');
      if (/language/i.test(bodyText)) {
        res = await send(undefined);
      }
    }

    const body = (await res.json().catch(() => ({}))) as {
      text?: unknown;
      error?: { code?: unknown; message?: unknown } | string;
    };

    if (res.status === 401 || res.status === 403) {
      throw new FileTranscriptionError(
        `AUTH_REQUIRED: audio.cpp rejected the API token (${res.status}).`,
        'auth',
      );
    }
    const errCode = typeof body.error === 'object' ? body.error?.code : undefined;
    if (res.status === 503 || /server_busy/i.test(String(errCode ?? ''))) {
      throw new FileTranscriptionError(
        'The STT server is busy — a live session is using the model. Try again in a moment.',
        'busy',
      );
    }
    if (!res.ok) {
      const detail =
        typeof body.error === 'string'
          ? body.error
          : typeof body.error === 'object'
            ? String(body.error?.message ?? '')
            : '';
      throw new FileTranscriptionError(
        `Transcription failed (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ''}.`,
        'http',
      );
    }
    return String(body.text ?? '').trim();
  } finally {
    release();
  }
}

export async function transcribePcm16Chunks(
  pcm16: Int16Array,
  options: FileTranscriptionOptions,
): Promise<FileTranscriptionChunk[]> {
  const segments = segmentPcm16(
    pcm16,
    FILE_SAMPLE_RATE,
    options.chunkSeconds ?? DEFAULT_CHUNK_SECONDS,
  );
  const results: FileTranscriptionChunk[] = [];
  for (let index = 0; index < segments.length; index++) {
    if (options.signal?.aborted) {
      throw new FileTranscriptionError('Transcription cancelled.', 'aborted');
    }
    const segment = segments[index];
    const wav = new Blob([buildPcmWavBytes(segment.pcm, FILE_SAMPLE_RATE)], {
      type: 'audio/wav',
    });
    const text = await transcribeSegment(wav, options);
    results.push({ text, startSeconds: segment.startSeconds });
    options.onProgress?.(index + 1, segments.length);
  }
  return results;
}
