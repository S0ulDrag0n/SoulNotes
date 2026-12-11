// ---------------------------------------------------------------------------
// STT failover posture (config-driven contention fallback)
// ---------------------------------------------------------------------------
// Recommended posture (post audio.cpp cutover): the primary endpoint stays
// the main audio.cpp server, and the fallback is a second audio.cpp endpoint
// (own machine, or the same machine with a different model pin) configured
// via the stt_fallback_* keys. Both speak the same batch transcription API,
// so no client rework is needed — only these config keys make the fallback
// selectable. (audio.cpp serializes inference per model, so contention
// fallbacks matter: a busy primary 503s `server_busy`.)
//
// When the primary server is down — or another GPU workload (e.g. Strata
// holding the card) makes STT inference 500 — live capture degrades
// gracefully (badge + banner, background retry) and moves to the fallback
// after the fast retry budget is exhausted. The budget counts both ways a
// degraded primary shows up: failed reconnect attempts, and consecutive
// STT server-error frames streaming on an otherwise-open connection (a
// primary can keep accepting sockets while inference 500s). Pure functions
// only: the server routes (config resolution) and the browser capture
// pipeline (endpoint switching) share this module.
// ---------------------------------------------------------------------------

import { WEBSOCKET_CONFIG } from '@/lib/constants';

/** Which endpoint a session is currently using (or a health event is about). */
export type SttEndpointSource = 'primary' | 'fallback';

/**
 * The fallback posture as resolved from config.yml / env on the server.
 * `enabled` folds in the on/off flag; a disabled fallback stays reported
 * (badge knows the posture exists) but the capture pipeline never uses it.
 */
export interface SttFallbackConfig {
  enabled: boolean;
  /** Backend id driving the fallback server (defaults to the primary id). */
  backendId: string;
  /** HTTP origin of the fallback STT server (e.g. `http://127.0.0.1:10301`). */
  baseUrl: string;
  /** Model pin on the fallback server (e.g. `Systran/faster-whisper-small`). */
  model: string;
}

/**
 * Failover kicks in exactly when the fast retry budget (WEBSOCKET_CONFIG.maxRetries)
 * is exhausted — the same moment capture enters its degraded state. A CPU
 * sidecar needs a couple of seconds to answer its health probe, so the
 * switch happens on the first capped-backoff attempt.
 */
export const STT_FAILOVER_ATTEMPT_THRESHOLD = WEBSOCKET_CONFIG.maxRetries;

const DEFAULT_FALLBACK_ON_GPU_FAILURE = true;

/** Strip an inline YAML comment (`value # comment`) from a config string. */
export function stripInlineComment(value: string): string {
  const hashIndex = value.indexOf(' #');
  return (hashIndex === -1 ? value : value.slice(0, hashIndex)).trim();
}

/**
 * Parse a YAML/env boolean that arrives as a string from the line-based
 * config loader. Unknown values keep the default; `true/false/yes/no/on/off/1/0`
 * are recognized, and inline comments are tolerated.
 */
export function parseConfigBoolean(value: unknown, defaultValue: boolean): boolean {
  if (value === undefined || value === null) return defaultValue;
  if (typeof value === 'boolean') return value;
  const raw = stripInlineComment(String(value).trim()).toLowerCase();
  if (!raw) return defaultValue;
  if (['true', 'yes', 'on', '1'].includes(raw)) return true;
  if (['false', 'no', 'off', '0'].includes(raw)) return false;
  return defaultValue;
}

/**
 * Resolve the fallback posture from raw config values (flat keys — the config
 * loader is line-based, so nested YAML is not parseable). A fallback without
 * a base URL is simply not configured (null), which disables the posture.
 */
export function buildSttFallbackConfig(input: {
  /** Backend id of the primary server (fallback defaults to it). */
  primaryBackendId: string;
  fallbackBackendId?: string | null;
  fallbackBaseUrl?: string | null;
  fallbackModel?: string | null;
  /** The on/off flag value; defaults to true when unset (researcher rec). */
  fallbackOnGpuFailure?: string | boolean | null;
  defaultFallbackModel: string;
}): SttFallbackConfig | null {
  const rawBaseUrl = stripInlineComment((input.fallbackBaseUrl ?? '').trim());
  // The loader skips literal null/~; tolerate the strings reaching us raw.
  const baseUrl = !rawBaseUrl || rawBaseUrl === 'null' || rawBaseUrl === '~' ? '' : rawBaseUrl;
  if (!baseUrl) return null;

  const backendId = stripInlineComment((input.fallbackBackendId ?? '').trim());
  const model = stripInlineComment((input.fallbackModel ?? '').trim());

  return {
    enabled: parseConfigBoolean(input.fallbackOnGpuFailure, DEFAULT_FALLBACK_ON_GPU_FAILURE),
    backendId: backendId || input.primaryBackendId,
    baseUrl,
    model: model || input.defaultFallbackModel,
  };
}

/**
 * Coordinates for one realtime session: the primary endpoint, or the fallback
 * endpoint when the session has failed over. Falls back to primary whenever
 * the fallback posture is absent/disabled — one decision, no flapping.
 */
export function resolveSttEndpoint(input: {
  primary: { baseUrl: string; model: string };
  fallback: SttFallbackConfig | null;
  active: SttEndpointSource;
}): { baseUrl: string; model: string; source: SttEndpointSource } {
  const fallback = input.fallback;
  if (input.active === 'fallback' && fallback && fallback.enabled && fallback.baseUrl.trim()) {
    return { baseUrl: fallback.baseUrl, model: fallback.model, source: 'fallback' };
  }
  return { baseUrl: input.primary.baseUrl, model: input.primary.model, source: 'primary' };
}

/**
 * Should this reconnect attempt (or STT server-error streak) switch from the
 * primary to the fallback? True only when the fallback is enabled, the
 * session is still on the primary, and the fast retry budget has been
 * exhausted in a row. `retries` is the caller's consecutive-failure counter
 * — failed reconnect attempts in the reconnect loop, consecutive STT
 * server-error frames in the open-socket capture path; both share this
 * threshold and the same sticky-on-fallback semantics.
 */
export function shouldFailoverToFallback(input: {
  retries: number;
  activeSource: SttEndpointSource;
  fallback: SttFallbackConfig | null;
  threshold?: number;
}): boolean {
  const fallback = input.fallback;
  if (!fallback || !fallback.enabled || !fallback.baseUrl.trim()) return false;
  if (input.activeSource !== 'primary') return false;
  return input.retries >= (input.threshold ?? STT_FAILOVER_ATTEMPT_THRESHOLD);
}
