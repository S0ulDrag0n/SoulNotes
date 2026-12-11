// ---------------------------------------------------------------------------
// Shared server-side audio.cpp runtime resolution (env → config.yml → default)
// ---------------------------------------------------------------------------
// Used by /api/config (client surface), /api/stt/health (probing), the
// /api/stt/transcribe + /api/tts + /api/tts/voices relays so every route
// agrees on the resolved endpoint set (primary + fallback posture + TTS pin).
//
// Config keys (flat — the loader is line-based, not a YAML library):
//   stt_backend            / STT_BACKEND                provider id (only 'audio-cpp')
//   stt_base_url           / STT_BASE_URL               audio.cpp origin (STT + TTS)
//   stt_transcribe_model   / STT_TRANSCRIBE_MODEL       batch STT pin
//   stt_transcribe_language/ STT_TRANSCRIBE_LANGUAGE    ('zh-CN' default; auto when unset)
//   stt_api_token          / STT_API_TOKEN              optional bearer (relays attach it)
//   tts_model              / TTS_MODEL                  speech pin
//   tts_voice              / TTS_VOICE                  speech voice
//   tts_base_url           / TTS_BASE_URL               optional split-deployment override
//   stt_fallback_backend   / STT_FALLBACK_BACKEND       fallback provider id (defaults to primary)
//   stt_fallback_base_url  / STT_FALLBACK_BASE_URL      second audio.cpp instance origin
//   stt_fallback_model     / STT_FALLBACK_MODEL         fallback model pin
//   stt_fallback_on_gpu_failure / STT_FALLBACK_ON_GPU_FAILURE  auto-failover flag (default true)
//   stt_degraded_ui_banner / STT_DEGRADED_UI_BANNER     capture-panel banner gate (default true)
//   stt_live_enabled      / STT_LIVE_ENABLED            streaming partials gate (default true)
//   stt_live_ws_url       / STT_LIVE_WS_URL             `/live` WebSocket bridge for
//                                                       web capture (empty = finals-only)
// ---------------------------------------------------------------------------

import { loadConfig } from '@/lib/load-config';
import {
  DEFAULT_REALTIME_CONFIG,
  DEFAULT_STT_FALLBACK_MODEL,
  DEFAULT_TTS_CONFIG,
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
  /** Optional bearer for all audio.cpp calls; never emitted to the client. */
  apiToken: string | null;
  /** Fallback posture, or null when no fallback instance is configured. */
  fallback: SttFallbackConfig | null;
  /** Gate for the capture-panel degradation banner. */
  degradedUiBanner: boolean;
  /**
   * Streaming live capture (`/live`) gate — desktop's in-app relay obeys it; on
   * web it only matters when `liveWsUrl` is set.
   */
  liveEnabled: boolean;
  /**
   * `/live` WebSocket bridge for web capture (absolute `ws(s)://` URL or a
   * same-origin path like `/api/stt/live`). Null = web stays finals-only — the
   * bridge is a separate deployable, see plans/audiocpp-stt-migration.md.
   */
  liveWsUrl: string | null;
}

export interface ResolvedTtsRuntimeConfig {
  /** Speech origin — tts_base_url override, else the STT origin. */
  baseUrl: string;
  model: string;
  voice: string;
  /** Shares the STT bearer token (one server, one token). */
  apiToken: string | null;
}

/**
 * env → config.yml (first found, incl. config.local.yml merge + the
 * deprecated-key shim) → built-in default.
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
      process.env.STT_BASE_URL
      ?? fileConfig.stt_base_url
      ?? DEFAULT_REALTIME_CONFIG.baseUrl,
    model:
      process.env.STT_TRANSCRIBE_MODEL
      ?? fileConfig.stt_transcribe_model
      ?? DEFAULT_REALTIME_CONFIG.transcribeModel,
    language:
      process.env.STT_TRANSCRIBE_LANGUAGE
      ?? fileConfig.stt_transcribe_language
      ?? DEFAULT_REALTIME_CONFIG.defaultLanguage,
    apiToken: process.env.STT_API_TOKEN ?? fileConfig.stt_api_token ?? null,
    fallback,
    degradedUiBanner: parseConfigBoolean(
      process.env.STT_DEGRADED_UI_BANNER ?? fileConfig.stt_degraded_ui_banner,
      true,
    ),
    liveEnabled: parseConfigBoolean(
      process.env.STT_LIVE_ENABLED ?? fileConfig.stt_live_enabled,
      true,
    ),
    liveWsUrl: trimOrNull(
      process.env.STT_LIVE_WS_URL ?? fileConfig.stt_live_ws_url,
    ),
  };
}

/** Empty/whitespace config values mean "not configured", not "empty string". */
function trimOrNull(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim();
  return trimmed ? trimmed : null;
}

/** Shared audio.cpp server: TTS rides the STT origin unless overridden. */
export function resolveTtsRuntimeConfig(): ResolvedTtsRuntimeConfig {
  const stt = resolveSttRuntimeConfig();
  const fileConfig = loadConfig();

  return {
    baseUrl:
      process.env.TTS_BASE_URL
      ?? fileConfig.tts_base_url
      ?? stt.baseUrl,
    model:
      process.env.TTS_MODEL
      ?? fileConfig.tts_model
      ?? DEFAULT_TTS_CONFIG.model,
    voice:
      process.env.TTS_VOICE
      ?? fileConfig.tts_voice
      ?? DEFAULT_TTS_CONFIG.voice,
    apiToken: stt.apiToken,
  };
}
