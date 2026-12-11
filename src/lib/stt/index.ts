// ---------------------------------------------------------------------------
// STT seam — public surface
// ---------------------------------------------------------------------------
export type {
  SttBackend,
  SttCheckHealthParams,
  SttConnection,
  SttProbeResult,
  SttServerParams,
  SttSocketLike,
  SttTranscriptPayload,
  SttWireDecoded,
} from './types';
export { DEFAULT_STT_BACKEND_ID, selectSttBackend, STT_BACKENDS } from './registry';
export type { SttBackendSelection } from './registry';
export { AUDIO_CPP_BACKEND, openAudioCppConnection, probeAudioCppHealth } from './audiocpp';
export {
  getTranscriptTransport,
  setTranscriptTransport,
  relayTranscriptTransport,
  normalizeAsrLanguage,
  type SttBatchRequest,
  type TranscriptTransport,
} from './transport';
export { inflightSttCount } from './server-inflight';
export {
  buildSttFallbackConfig,
  parseConfigBoolean,
  resolveSttEndpoint,
  shouldFailoverToFallback,
  stripInlineComment,
  STT_FAILOVER_ATTEMPT_THRESHOLD,
} from './failover';
export type { SttEndpointSource, SttFallbackConfig } from './failover';
export {
  mapHealthStatus,
  STT_HEALTH_PROBE_TTL_MS,
  type MappedSttHealth,
  type ReportedSttEvent,
  type SttHealthStatus,
} from './health';
