// ---------------------------------------------------------------------------
// STT backend seam — the contract the WebSocket capture pipeline codes against
// ---------------------------------------------------------------------------
// The capture pipeline (`useRealtimeTranscription`) must not know which STT
// engine sits behind it. It opens a connection the backend hands it, sends
// encoded audio/commit/clear frames, and parses whatever the backend's
// `parseServerMessage` returns. Adding a second backend (whisper.cpp, an
// OpenAI-compatible relay, …) means adding an entry to `STT_BACKENDS` in
// `registry.ts` — capture logic does not change.
//
// Wire format today (Speaches / OpenAI Realtime protocol):
//   24kHz PCM16 → base64, `input_audio_buffer.append` frames, 24000Hz.
// ---------------------------------------------------------------------------

/** Server coordinates for one realtime STT session. */
export interface SttServerParams {
  /** HTTP origin of the STT server (e.g. `http://127.0.0.1:10300`). */
  baseUrl: string;
  /** Transcription model pin (e.g. `Systran/faster-whisper-large-v3`). */
  model: string;
  /** Source language hint (`en`, `zh`, …). */
  language: string;
  /** Realtime intent (speaches/OpenAI realtime only; default `transcription`). */
  intent?: string;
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
}

/** What a decoded server frame contains. */
export interface SttWireDecoded {
  transcript?: SttTranscriptPayload;
  /** Server reported an on-wire error (model load failure, bad request, …). */
  error?: string;
}

/**
 * A realtime session connection handed out by a backend.
 * Pure protocol data — the capture pipeline opens the WebSocket itself.
 */
export interface SttConnection {
  /** WebSocket URL to open (ws:// or wss://). */
  url: string;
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
