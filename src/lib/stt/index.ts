// ---------------------------------------------------------------------------
// STT seam — public surface
// ---------------------------------------------------------------------------
export type {
  SttBackend,
  SttCheckHealthParams,
  SttConnection,
  SttProbeResult,
  SttServerParams,
  SttTranscriptPayload,
  SttWireDecoded,
} from './types';
export { DEFAULT_STT_BACKEND_ID, selectSttBackend, STT_BACKENDS } from './registry';
export type { SttBackendSelection } from './registry';
export { SPEACHES_BACKEND } from './speaches';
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
