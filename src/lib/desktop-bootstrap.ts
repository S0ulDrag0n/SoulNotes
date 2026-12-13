// ---------------------------------------------------------------------------
// Desktop audio bootstrap — Rust `get_config` → app store + transports
// ---------------------------------------------------------------------------
// Phase 2 of plans/audiocpp-stt-migration.md §6. The static-export desktop
// build has no /api/config route, so without this the app would run frozen at
// the built-in constants defaults and silently ignore a machine-local
// config.yml. On desktop startup we:
//   1. read the Rust AppConfig via `get_config` (snake_case, new key names);
//   2. layer it OVER the constants defaults already in the app store
//      (missing/null/empty values keep the defaults — the app boots correctly
//      with NO config file at all against http://10.61.46.95:10109);
//   3. install the tauri-plugin-http transports ONCE: the batch STT transport
//      (transport.setTranscriptTransport) plus the origin-fetch companion used
//      by the shim's health gate and the shallow badge probes.
// ---------------------------------------------------------------------------

import { DEFAULT_REALTIME_CONFIG, fromSourceLocale } from './constants';
import { tauriAudioDeviceService, type TauriAppConfig } from './tauri';
import { setDesktopOriginFetch, setTranscriptTransport } from '@/lib/stt/transport';
import { createDesktopTranscriptTransport, desktopOriginFetch } from '@/lib/stt/transport-desktop';
import { installDesktopLiveChannel } from '@/lib/stt/live-desktop';
import { useAppStoreInternal } from '@/stores/appStore';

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
}

/**
 * Run the desktop audio bootstrap (idempotent — installs transports once).
 * Never throws: a missing/failed `get_config` just leaves the constants
 * defaults in place, which is exactly the zero-config boot posture.
 */
export async function bootstrapDesktopAudio(
  options: DesktopBootstrapOptions = {},
): Promise<void> {
  const getConfig = options.getConfig ?? (() => tauriAudioDeviceService.getConfig());

  let config: TauriAppConfig = {};
  try {
    config = (await getConfig()) ?? {};
  } catch (err) {
    console.warn('[desktop-bootstrap] get_config failed; keeping built-in defaults:', err);
  }

  const store = useAppStoreInternal.getState();

  // --- STT: merge Rust config over the constants defaults ------------------
  const baseUrl = trimmed(config.stt_base_url);
  const transcribeModel = trimmed(config.stt_transcribe_model);
  const transcribeLanguage = trimmed(config.stt_transcribe_language);
  const apiToken = trimmed(config.stt_api_token);

  store.updateRealtimeConfig({
    ...(baseUrl ? { baseUrl } : {}),
    ...(transcribeModel ? { transcribeModel } : {}),
    ...(transcribeLanguage ? { defaultLanguage: transcribeLanguage } : {}),
    ...(apiToken ? { apiToken, hasApiToken: true } : {}),
  });

  if (transcribeLanguage) {
    // Mirror the web /api/config wiring (page.tsx) so the source-language
    // selector starts on the configured language on both runtimes — via
    // fromSourceLocale, so a configured 'zh-CN' lands as (zh, simplified)
    // and the dropdown can actually display it (raw 'zh-CN' matched no
    // option and silently displayed "English" while capture sent zh-CN).
    const seed = fromSourceLocale(transcribeLanguage);
    store.setSourceLanguage(seed.language, seed.chineseVariant);
  }

  // --- TTS: origin shares STT unless tts_base_url overrides ----------------
  const effectiveBaseUrl = baseUrl ?? DEFAULT_REALTIME_CONFIG.baseUrl;
  const ttsBaseUrl = trimmed(config.tts_base_url) ?? effectiveBaseUrl;
  const ttsModel = trimmed(config.tts_model);
  const ttsVoice = trimmed(config.tts_voice);
  store.updateTtsConfig({
    ...(ttsModel ? { model: ttsModel } : {}),
    ...(ttsVoice ? { voice: ttsVoice } : {}),
    baseUrl: ttsBaseUrl,
  });

  // --- Transports: install exactly once ------------------------------------
  if (!bootstrapped) {
    bootstrapped = true;
    setTranscriptTransport(createDesktopTranscriptTransport());
    setDesktopOriginFetch(desktopOriginFetch);
    // Live streaming partials ride the app's OWN Rust `/live` relay
    // (`src-tauri/src/stt_live.rs`) over Tauri IPC — compiled into the app, so
    // there is nothing to deploy and no port to open. `stt_live_enabled: false`
    // in config.yml restores the shipped finals-only posture.
    installDesktopLiveChannel(config.stt_live_enabled !== false);
  }
}
