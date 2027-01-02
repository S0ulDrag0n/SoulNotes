// ---------------------------------------------------------------------------
// Desktop audio bootstrap — Rust `get_config` → app store + transports
// ---------------------------------------------------------------------------
// The static-export desktop build has no usable /api/config route, so on
// desktop startup we:
//   1. read the Rust AppConfig via `get_config`;
//   2. apply it over the constants defaults (missing/null/empty values restore
//      defaults — the app boots correctly with NO config file at all);
//   3. install the tauri-plugin-http transports ONCE: the batch STT transport
//      (transport.setTranscriptTransport) plus the origin-fetch companion used
//      by the shim's health gate and shallow badge probes;
//   4. (re)install the in-app `/live` relay factory according to
//      `stt_live_enabled` (called again after Settings save, so toggling live
//      streaming works without an app restart).
// ---------------------------------------------------------------------------

import {
  DEFAULT_REALTIME_CONFIG,
  DEFAULT_STT_FALLBACK_MODEL,
  DEFAULT_TTS_CONFIG,
  fromSourceLocale,
} from './constants';
import { tauriAudioDeviceService, type TauriAppConfig } from './tauri';
import { setDesktopOriginFetch, setTranscriptTransport } from '@/lib/stt/transport';
import { createDesktopTranscriptTransport, desktopOriginFetch } from '@/lib/stt/transport-desktop';
import { buildSttFallbackConfig } from '@/lib/stt/failover';
import { installDesktopLiveChannel } from '@/lib/stt/live-desktop';
import { useAppStoreInternal } from '@/stores/appStore';
import { isLanguageSeedLocked } from './language-seed';

function trimmed(value: string | undefined | null): string | undefined {
  const t = (value ?? '').trim();
  return t ? t : undefined;
}

let bootstrapped = false;

/** Test hook: re-arm the once-latch (mirrors __resetDeprecatedKeyWarning). */
export function __resetDesktopBootstrapForTests(): void {
  bootstrapped = false;
}

export interface DesktopBootstrapOptions {
  /** Injectable for tests; defaults to the real Tauri `get_config` wrapper. */
  getConfig?: () => Promise<TauriAppConfig>;
  /**
   * Seed the source language selector from the configured default language.
   * True on app boot; false when refreshing after a Settings save so an
   * unrelated settings change does not reset the user's current selection.
   */
  seedLanguage?: boolean;
}

/**
 * Run the desktop audio bootstrap (transports installed once; config values
 * re-applied on every call). Never throws: a missing/failed `get_config` just
 * leaves the constants defaults in place.
 */
export async function bootstrapDesktopAudio(
  options: DesktopBootstrapOptions = {},
): Promise<void> {
  // Install the desktop origin/transport seams synchronously BEFORE awaiting
  // get_config(): sibling effects (e.g. the STT health badge's mount probe) can
  // run while the IPC call is still pending, and a browser fetch to the LAN
  // origin is CORS-blocked.
  if (!bootstrapped) {
    bootstrapped = true;
    setTranscriptTransport(createDesktopTranscriptTransport());
    setDesktopOriginFetch(desktopOriginFetch);
  }

  const getConfig = options.getConfig ?? (() => tauriAudioDeviceService.getConfig());

  let config: TauriAppConfig = {};
  try {
    config = (await getConfig()) ?? {};
  } catch (err) {
    console.warn('[desktop-bootstrap] get_config failed; keeping built-in defaults:', err);
  }

  const store = useAppStoreInternal.getState();

  // --- STT: merge Rust config over the constants defaults ------------------
  const baseUrl = trimmed(config.stt_base_url) ?? DEFAULT_REALTIME_CONFIG.baseUrl;
  const transcribeModel =
    trimmed(config.stt_transcribe_model) ?? DEFAULT_REALTIME_CONFIG.transcribeModel;
  const transcribeLanguage =
    trimmed(config.stt_transcribe_language) ?? DEFAULT_REALTIME_CONFIG.defaultLanguage;
  const apiToken = trimmed(config.stt_api_token);

  const primaryBackendId = store.realtimeConfig.backendId;
  const sttFallback = buildSttFallbackConfig({
    primaryBackendId,
    fallbackBackendId: trimmed(config.stt_fallback_backend),
    fallbackBaseUrl: trimmed(config.stt_fallback_base_url),
    fallbackModel: trimmed(config.stt_fallback_model),
    fallbackOnGpuFailure: config.stt_fallback_on_gpu_failure ?? null,
    defaultFallbackModel: DEFAULT_STT_FALLBACK_MODEL,
  });

  store.updateRealtimeConfig({
    baseUrl,
    transcribeModel,
    defaultLanguage: transcribeLanguage,
    // Always assign so clearing the token in Settings also clears the runtime
    // token (conditional spreading used to leave the old one in memory).
    apiToken,
    hasApiToken: Boolean(apiToken),
    sttFallback,
    sttDegradedUiBanner: config.stt_degraded_ui_banner !== false,
  });

  if (
    options.seedLanguage !== false &&
    !isLanguageSeedLocked() &&
    trimmed(config.stt_transcribe_language)
  ) {
    // Mirror the web /api/config wiring so the source-language selector starts
    // on the configured language on both runtimes — via fromSourceLocale, so
    // a configured 'zh-CN' lands as (zh, simplified).
    const seed = fromSourceLocale(transcribeLanguage);
    store.setSourceLanguage(seed.language, seed.chineseVariant);
  }

  // --- TTS: origin shares STT unless tts_base_url overrides ----------------
  const ttsBaseUrl = trimmed(config.tts_base_url) ?? baseUrl;
  const ttsModel = trimmed(config.tts_model) ?? DEFAULT_TTS_CONFIG.model;
  const ttsVoice = trimmed(config.tts_voice) ?? DEFAULT_TTS_CONFIG.voice;
  store.updateTtsConfig({
    model: ttsModel,
    voice: ttsVoice,
    baseUrl: ttsBaseUrl,
  });

  // Live relay factory is cheap and idempotent; re-install on refresh so the
  // `stt_live_enabled` setting takes effect without restarting the app.
  installDesktopLiveChannel(config.stt_live_enabled !== false);
}
