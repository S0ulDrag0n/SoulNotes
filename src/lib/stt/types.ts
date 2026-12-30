// ---------------------------------------------------------------------------
// STT backend seam — the contract the capture pipeline codes against
// ---------------------------------------------------------------------------
// The capture pipeline (`useRealtimeTranscription`) must not know which STT
// engine sits behind it. It opens a socket (native `WebSocket`, or whatever
// the backend's optional `createSocket()` hands it), sends encoded
// audio/commit/clear frames, and parses whatever the backend's
// `parseServerMessage` returns. Adding a second backend means adding an
// entry to `STT_BACKENDS` in `registry.ts` — capture logic does not change.
//
// Frame dialect (all backends): 24kHz PCM16 → base64,
//   `input_audio_buffer.append` / `.commit` / `.clear` JSON frames.
// ---------------------------------------------------------------------------

/** Server coordinates for one STT session. */
export interface SttServerParams {
  /** HTTP origin of the STT server (e.g. `http://10.61.46.95:10109`). */
  baseUrl: string;
  /** Transcription model pin (e.g. `nemotron-asr-stream`). */
  model: string;
  /** Source language hint (`en`, `zh-CN`, …). Empty/`auto` = server auto-detect. */
  language: string;
  /** Realtime intent (OpenAI-realtime-shaped backends only; default `transcription`). */
  intent?: string;
  /**
   * Optional bearer token for the STT server. Web never populates it (the
   * Next relays attach the configured token server-side); desktop sources it
   * from `get_config`.
   */
  apiToken?: string;
}

/** One transcript payload extracted from a server frame. */
export interface SttTranscriptPayload {
  text: string;
  /** False for streaming/partial results, true for finalized text. */
  isFinal: boolean;
  /**
   * Opaque server-side id for the finalized utterance, when the wire carries
   * one. Two finalized payloads sharing this id are one utterance
   * re-delivered (several engines echo their finals), not two utterances;
   * the capture pipeline uses it to suppress duplicate panel entries.
   * Backends that carry no item id may omit it.
   */
  serverItemId?: string;
  /**
   * Voice this finalized utterance sounded like, when the backend ran a
   * per-utterance speaker analysis (audio.cpp adapter; off by default).
   */
  speaker?: {
    id: string;
    score: number;
    uncertain: boolean;
  };
}

/** What a decoded server frame contains. */
export interface SttWireDecoded {
  transcript?: SttTranscriptPayload;
  /**
   * Streaming backend discarded the interim utterance it had been showing
   * (VAD reset / `input_audio_buffer.clear`): drop the partial line, it will
   * never become a final. Carried instead of a transcript payload.
   */
  discardPartial?: boolean;
  /** Server reported an on-wire error (model load failure, bad request, …). */
  error?: string;
}

/**
 * Minimal structural WebSocket the capture pipeline actually relies on.
 * Native `WebSocket` satisfies this; backends may supply their own transport
 * (e.g. the `audio-cpp` batch shim, which speaks the same frame dialect over
 * local function calls instead of a network socket).
 */
export interface SttSocketLike {
  /** Mirrors WebSocket readyState: 0 CONNECTING, 1 OPEN, 2 CLOSING, 3 CLOSED. */
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  // Handler params are deliberately loose (`any`) so a native WebSocket —
  // whose handlers receive CloseEvent/MessageEvent — stays assignable to this
  // structural shim type under strictFunctionTypes, while shim-emitted plain
  // objects ({code, reason}) also typecheck at the call sites.
  onopen: ((ev: any) => void) | null;
  onclose: ((ev: any) => void) | null;
  onerror: ((ev: any) => void) | null;
  onmessage: ((ev: any) => void) | null;
}

/**
 * A session connection handed out by a backend.
 * Pure protocol data — the capture pipeline opens `WebSocket(url)` itself
 * unless the backend provides `createSocket` (shim transports).
 */
export interface SttConnection {
  /** WebSocket URL to open (ws:// or wss://). Pseudo-url for shims (log only). */
  url: string;
  /**
   * Backend-provided transport. Absent ⇒ the pipeline opens `WebSocket(url)`
   * as before. Present ⇒ the pipeline calls this per wire session instead.
   */
  createSocket?(): SttSocketLike;
  /** Payloads sent immediately after the socket opens (session setup). */
  setupPayloads: string[];
  /** Encoded wire payload for one PCM16 audio chunk. */
  encodeAudioFrame(pcm16: Int16Array): string;
  /** Encoded payload finalizing the in-flight utterance. */
  commitPayload: string;
  /** Encoded payload clearing buffered audio (anti-hallucination reset). */
  clearPayload: string;
  /** Parse one raw server message; null when it carries nothing we care about. */
  parseServerMessage(raw: string): SttWireDecoded | null;
}

/** What a backend health probe looks at. */
export interface SttCheckHealthParams {
  baseUrl: string;
  /** Transcription model pin to validate on the server. */
  model: string;
  /** Optional bearer token (same plumbing as `SttServerParams.apiToken`). */
  apiToken?: string;
  /**
   * When true (default), run a real inference probe instead of only checking
   * the model registry. Deep probes catch "server up but STT broken" states.
   */
  deep?: boolean;
}

/** Result of a backend health probe. */
export interface SttProbeResult {
  /** The STT server answered HTTP. */
  reachable: boolean;
  /**
   * The configured model can serve STT: present in the model registry and
   * (for deep probes) actually able to run inference.
   */
  loadable: boolean;
  /** True when a deep inference probe ran and returned 200. */
  inferenceOk?: boolean;
  /** Model ids the server currently offers (capped list). */
  availableModels?: string[];
  /** First problem the probe hit, human-readable. */
  error?: string;
  /** Extra backend-specific detail to surface in the health response. */
  detail?: string;
}

/** An STT engine that the capture pipeline can drive. */
export interface SttBackend {
  /** Stable id used by `stt_backend` in config.yml / config.local.yml. */
  readonly id: string;
  /** Human label for notifications and the health surface. */
  readonly label: string;
  /** Build a realtime session connection for the given server params. */
  openConnection(params: SttServerParams): SttConnection;
  /** Probe server + model health (server-side, from the /api/stt/health route). */
  checkHealth(params: SttCheckHealthParams): Promise<SttProbeResult>;
}
