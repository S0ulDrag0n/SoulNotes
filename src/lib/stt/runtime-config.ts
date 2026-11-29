// ---------------------------------------------------------------------------
// Shared server-side STT runtime resolution (env → config.yml → default)
// ---------------------------------------------------------------------------
// Used by both /api/config (client surface) and /api/stt/health (probing) so
// the two routes agree on the resolved primary + fallback endpoints.
//
// Config keys (flat — the loader is line-based, not a YAML library):
//   stt_backend            / STT_BACKEND                    provider id (speaches default)
//   speaches_base_url      / SPEACHES_BASE_URL              primary instance (GPU, STT + TTS)
//   speaches_transcribe_model / SPEACHES_TRANSCRIBE_MODEL
//   speaches_transcribe_language / SPEACHES_TRANSCRIBE_LANGUAGE
//   stt_fallback_backend   / STT_FALLBACK_BACKEND           fallback provider id (defaults to primary)
//   stt_fallback_base_url  / STT_FALLBACK_BASE_URL          CPU sidecar origin (e.g. :10301)
//   stt_fallback_model     / STT_FALLBACK_MODEL             sidecar model pin
//   stt_fallback_on_gpu_failure / STT_FALLBACK_ON_GPU_FAILURE  auto-failover flag (default true)
//   stt_degraded_ui_banner / STT_DEGRADED_UI_BANNER         capture-panel banner gate (default true)
// ---------------------------------------------------------------------------

import { loadConfig } from '@/lib/load-config';
import {
  DEFAULT_LANGUAGE_SETTINGS,
  DEFAULT_REALTIME_CONFIG,
  DEFAULT_STT_FALLBACK_MODEL,
} from '@/lib/constants';
import { DEFAULT_STT_BACKEND_ID } from '@/lib/stt/registry';
import {
  buildSttFallbackConfig,
  parseConfigBoolean,
  type SttFallbackConfig,
} from '@/lib/stt/failover';

export interface ResolvedSttRuntimeConfig {
  backendId: string;
  baseUrl: string;
  model: string;
  language: string;
  /** Fallback posture, or null when no fallback instance is configured. */
  fallback: SttFallbackConfig | null;
  /** Gate for the capture-panel degradation banner. */
  degradedUiBanner: boolean;
}

/**
 * env → config.yml (first found) → fallback default. Mirrors the precedence
 * the routes already used; config.local.yml machine overrides fold in via
 * loadConfig().
 */
export function resolveSttRuntimeConfig(): ResolvedSttRuntimeConfig {
  const fileConfig = loadConfig();

  const backendId = process.env.STT_BACKEND ?? fileConfig.stt_backend ?? DEFAULT_STT_BACKEND_ID;

  const fallback = buildSttFallbackConfig({
    primaryBackendId: backendId,
    fallbackBackendId: process.env.STT_FALLBACK_BACKEND ?? fileConfig.stt_fallback_backend ?? null,
    fallbackBaseUrl: process.env.STT_FALLBACK_BASE_URL ?? fileConfig.stt_fallback_base_url ?? null,
    fallbackModel: process.env.STT_FALLBACK_MODEL ?? fileConfig.stt_fallback_model ?? null,
    fallbackOnGpuFailure:
      process.env.STT_FALLBACK_ON_GPU_FAILURE ?? fileConfig.stt_fallback_on_gpu_failure ?? null,
    defaultFallbackModel: DEFAULT_STT_FALLBACK_MODEL,
  });

  return {
    backendId,
    baseUrl:
      process.env.SPEACHES_BASE_URL
      ?? fileConfig.speaches_base_url
      ?? DEFAULT_REALTIME_CONFIG.baseUrl,
    model:
      process.env.SPEACHES_TRANSCRIBE_MODEL
      ?? fileConfig.speaches_transcribe_model
      ?? DEFAULT_REALTIME_CONFIG.transcribeModel,
    language:
      process.env.SPEACHES_TRANSCRIBE_LANGUAGE
      ?? fileConfig.speaches_transcribe_language
      ?? DEFAULT_LANGUAGE_SETTINGS.realtime,
    fallback,
    degradedUiBanner: parseConfigBoolean(
      process.env.STT_DEGRADED_UI_BANNER ?? fileConfig.stt_degraded_ui_banner,
      true,
    ),
  };
}
