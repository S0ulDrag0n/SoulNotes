// ---------------------------------------------------------------------------
// audio.cpp LIVE transport seam — streaming partials for the audio-cpp backend
// ---------------------------------------------------------------------------
// `POST /v1/audio/transcriptions/live` emits `transcript.text.delta` events
// WHILE the request body is still being pushed (chunked raw PCM in, SSE out on
// the same connection). No browser can drive that shape (fetch request
// streaming is half-duplex) and the audio.cpp server speaks no WebSocket, so
// the adapter needs a duplex bridge per platform:
//
//   desktop  the app's own Rust code (`src-tauri/src/stt_live.rs`) holds the
//            full-duplex reqwest call and republishes the SSE payloads over
//            Tauri IPC — installed by `live-desktop.ts`. Compiled into the app
//            binary: nothing to deploy, no port, no CORS, nothing to run.
//   web      `live-relay.ts` (this module's sibling) runs the duplex call inside
//            the Next server that already serves the page, reached through
//            `/api/stt/live` + `/api/stt/live/stream` and driven by
//            `live-http.ts`. Also nothing to deploy: it is the same process.
//            `createWsLiveChannel` below speaks the optional EXTERNAL bridge
//            dialect for deployments that put the relay somewhere else
//            (`stt_live_ws_url`).
//
// No bridge (or a bridge that faults) ⇒ the adapter stays on the shipped
// finals-only batch path and re-submits the utterance there, so finals are
// never lost. That ladder is the point: live capture is additive.
//
// Sample-rate contract: the capture pipeline is 24kHz PCM16; this seam resamples
// to 16kHz with an exact fractional carry and the `/live` query declares
// `sample_rate=16000` truthfully.
// ---------------------------------------------------------------------------

import type { SttServerParams } from './types';

/** `/live` sample rate — the resampler's output, and what we declare upstream. */
export const LIVE_SAMPLE_RATE = 16_000;

/** One event a live bridge reports to the adapter. */
export type SttLiveEvent =
  /** One upstream SSE `data:` payload, verbatim (`transcript.text.*` JSON). */
  | { kind: 'data'; payload: string }
  /**
   * Bridge/upstream failure. `retryable: false` means "this server cannot do
   * /live" (404 route absent, 400 body-shape refusal) — the adapter then stops
   * trying for the rest of the session instead of faulting every utterance.
   */
  | { kind: 'fault'; retryable: boolean; message: string };

/**
 * Duplex bridge handle. One instance per wire session; utterances inside it
 * are delimited by commit/clear, mirroring `input_audio_buffer.*`.
 */
export interface SttLiveChannel {
  /** Push raw 16kHz mono s16le bytes for the current utterance. */
  append(bytes: Uint8Array): void;
  /** End the utterance: terminating chunk upstream ⇒ final `…text.done`. */
  commit(): void;
  /** Discard the in-flight utterance (VAD anti-hallucination reset). */
  clear(): void;
  /** Tear the session (and any in-flight request) down. */
  close(): void;
}

/**
 * Bridge factory, installed per platform (desktop bootstrap / web config).
 * Resolves to `null` when this platform/build has no live path — that is an
 * ordinary state, not an error.
 */
export type SttLiveChannelFactory = (
  params: SttServerParams,
  onEvent: (event: SttLiveEvent) => void,
) => Promise<SttLiveChannel | null>;

let activeLiveFactory: SttLiveChannelFactory | null = null;

/** Plug point: install the platform's live bridge (null = finals-only posture). */
export function setSttLiveChannelFactory(factory: SttLiveChannelFactory | null): void {
  activeLiveFactory = factory;
}

export function getSttLiveChannelFactory(): SttLiveChannelFactory | null {
  return activeLiveFactory;
}

/** Consecutive retryable faults after which live is given up for the session. */
export const LIVE_FAULT_LIMIT = 2;

// ---------------------------------------------------------------------------
// `/live` query params (shared by the Rust side and the WebSocket bridge)
// ---------------------------------------------------------------------------

/**
 * Query for `/v1/audio/transcriptions/live`. `sample_rate` is DECLARED
 * TRUTHFULLY: callers must push 16kHz mono s16le (see {@link
 * StreamResampler24to16}). Empty/`auto` language is omitted = server
 * auto-detect; full locales only (bare `zh` gets a 500 on this server).
 */
export function buildLiveQuery(params: {
  model: string;
  language?: string;
}): Record<string, string> {
  const query: Record<string, string> = {
    model: params.model,
    sample_rate: String(LIVE_SAMPLE_RATE),
    channels: '1',
    sample_format: 's16le',
  };
  const language = (params.language ?? '').trim();
  if (language && language.toLowerCase() !== 'auto') query.language = language;
  return query;
}

// ---------------------------------------------------------------------------
// 24kHz → 16kHz streaming resampler
// ---------------------------------------------------------------------------

/**
 * Streaming 3:2 downsampler with an exact fractional carry, so per-frame chunk
 * boundaries neither drop samples nor drift (batch code paths use
 * `downsample24to16`; that one resamples a whole utterance at once).
 *
 * Interpolates between neighbouring input samples exactly like
 * `downsample24to16` does, keeping one input sample of history across calls.
 */
export class StreamResampler24to16 {
  /** Samples consumed from but not yet dropped from a previous push. */
  private tail: Int16Array = new Int16Array(0);
  /** Fractional read position inside `tail`. */
  private frac = 0;

  push(chunk: Int16Array): Int16Array {
    if (chunk.length === 0) return new Int16Array(0);

    const src = this.tail.length
      ? concatInt16(this.tail, chunk)
      : chunk;

    // One output sample per 1.5 input samples; the loop stops one input
    // sample short of the end so the interpolation pair always exists.
    const out = new Int16Array(Math.max(0, Math.floor((src.length - 1 - this.frac) / 1.5) + 1));
    let pos = this.frac;
    let n = 0;
    while (Math.floor(pos) + 1 < src.length) {
      const i = Math.floor(pos);
      const f = pos - i;
      out[n++] = Math.round(src[i] * (1 - f) + src[i + 1] * f);
      pos += 1.5;
    }

    // Keep the unconsumed tail (1–2 samples) so the next push interpolates
    // across the boundary instead of snapping back to sample 0.
    const keep = Math.floor(pos);
    this.tail = src.slice(keep);
    this.frac = pos - keep;

    return n === out.length ? out : out.subarray(0, n) as Int16Array;
  }

  reset(): void {
    this.tail = new Int16Array(0);
    this.frac = 0;
  }
}

function concatInt16(a: Int16Array, b: Int16Array): Int16Array {
  const out = new Int16Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** PCM16 → little-endian bytes (the `/live` body is raw, headerless PCM). */
export function int16LEBytes(pcm: Int16Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(pcm.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < pcm.length; i++) view.setInt16(i * 2, pcm[i], true);
  return bytes;
}

/** Bytes → base64 (the Tauri IPC command argument form). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 8192; // apply() in slices: avoids spread stack overflow
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, Math.min(i + CHUNK, bytes.length))),
    );
  }
  return btoa(binary);
}

// ---------------------------------------------------------------------------
// `/live` SSE payload → capture-pipeline wire shapes
// ---------------------------------------------------------------------------

/**
 * audio.cpp deltas are INCREMENTAL pieces ("Good morning", ".  To", "day we
 * will"). The capture pipeline's partial contract is CUMULATIVE — each
 * non-final payload replaces the interim line outright (`appendTranscript`
 * assigns `streamingTextRef`). This accumulator bridges the two.
 */
export class LiveUtteranceText {
  private parts: string[] = [];

  get text(): string {
    return this.parts.join('');
  }

  get isEmpty(): boolean {
    return this.parts.length === 0;
  }

  /** Append one delta piece and return the cumulative text. */
  add(delta: string): string {
    this.parts.push(delta);
    return this.text;
  }

  reset(): void {
    this.parts = [];
  }
}

/** One mapped `/live` SSE payload. */
export type LiveMappedEvent =
  /** Cumulative interim text for the utterance in flight. */
  | { kind: 'partial'; text: string }
  /** Final text for the utterance (`transcript.text.done`). */
  | { kind: 'final'; text: string }
  /** Keep-alives, `[DONE]`, unknown event types. */
  | { kind: 'ignored' };

/**
 * Map one verbatim SSE payload onto the pipeline contract. Never throws: a
 * payload we cannot understand is `ignored`, so a dev-build extra field can
 * never take live capture down.
 */
export function mapLivePayload(raw: string, text: LiveUtteranceText): LiveMappedEvent {
  let event: { type?: unknown; delta?: unknown; text?: unknown };
  try {
    event = JSON.parse(raw);
  } catch {
    return { kind: 'ignored' };
  }
  if (typeof event !== 'object' || event === null) return { kind: 'ignored' };

  switch (event.type) {
    case 'transcript.text.delta': {
      const delta = typeof event.delta === 'string' ? event.delta : '';
      if (!delta) return { kind: 'ignored' };
      return { kind: 'partial', text: text.add(delta) };
    }
    case 'transcript.text.done': {
      // Prefer the server's own final text; fall back to what we accumulated.
      const final = typeof event.text === 'string' && event.text.trim() ? event.text : text.text;
      return { kind: 'final', text: final };
    }
    default:
      return { kind: 'ignored' };
  }
}

// ---------------------------------------------------------------------------
// WebSocket bridge (web posture — used once a `/live` bridge is reachable)
// ---------------------------------------------------------------------------

/**
 * Frame dialect with the bridge (same one the adapter's shim speaks locally,
 * minus the base64 hop):
 *   binary frame           = raw 16kHz mono s16le chunk → `/live` body part
 *   {"type":"commit"}      = terminating chunk (utterance final)
 *   {"type":"clear"}       = abort the in-flight request
 * Text frames from the bridge are forwarded verbatim as `data` events;
 * `{"type":"relay.error"}` frames become retryable faults.
 */
export function createWsLiveChannel(
  wsUrl: string,
  params: SttServerParams,
  onEvent: (event: SttLiveEvent) => void,
): SttLiveChannel {
  const query = new URLSearchParams(buildLiveQuery({
    model: params.model,
    language: (params.language ?? '').trim(),
  }));
  const url = `${wsUrl.replace(/\?$/, '')}?${query.toString()}`;

  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';

  let opened = false;
  let closed = false;

  socket.onopen = () => {
    opened = true;
  };
  socket.onmessage = (event: MessageEvent) => {
    if (typeof event.data !== 'string') return;
    try {
      const frame = JSON.parse(event.data);
      if (frame?.type === 'relay.error') {
        onEvent({
          kind: 'fault',
          retryable: true,
          message: `live bridge: ${String(frame.message ?? 'error')}`.slice(0, 200),
        });
        return;
      }
    } catch {
      // fall through: not JSON we own — forward it anyway
    }
    onEvent({ kind: 'data', payload: event.data });
  };
  socket.onerror = () => {
    // `close` always follows and owns the reporting; nothing to add here.
  };
  socket.onclose = (event: CloseEvent) => {
    closed = true;
    // Never reached OPEN ⇒ the bridge is absent/wrong-url: a shape problem, so
    // the adapter latches off instead of failing every utterance all session.
    onEvent({
      kind: 'fault',
      retryable: opened,
      message: opened
        ? `live bridge closed (${event.code}${event.reason ? ` ${event.reason}` : ''})`
        : `live bridge unreachable at ${url}`,
    });
  };

  const sendIfOpen = (payload: string) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(payload);
  };

  return {
    append(bytes: Uint8Array) {
      if (socket.readyState === WebSocket.OPEN) socket.send(bytes);
    },
    commit() {
      sendIfOpen(JSON.stringify({ type: 'commit' }));
    },
    clear() {
      sendIfOpen(JSON.stringify({ type: 'clear' }));
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        socket.close(1000, '');
      } catch {
        // already closing/terminated — nothing to release
      }
    },
  };
}

/**
 * Build a same-origin-or-configured bridge URL. Relative paths (`/api/stt/live`)
 * resolve against the page origin and upgrade http→ws / https→wss, so an
 * https-served app needs no separate `wss` config.
 */
export function resolveLiveWsUrl(configured: string, locationLike: Location): string {
  const raw = configured.trim();
  if (/^wss?:\/\//i.test(raw)) return raw;
  const wsScheme = locationLike.protocol === 'https:' ? 'wss:' : 'ws:';
  const path = raw.startsWith('/') ? raw : `/${raw}`;
  return `${wsScheme}//${locationLike.host}${path}`;
}
