export const runtime = 'nodejs';

import {
  API_ROUTES,
  DEFAULT_OPENAI_COMPATIBLE_CONFIG,
  DEFAULT_TRANSLATE_PROMPT,
  DEFAULT_SUMMARIZE_PROMPT,
} from '@/lib/constants';
import { loadConfig } from '@/lib/load-config';
import { resolveSttRuntimeConfig, resolveTtsRuntimeConfig } from '@/lib/stt/runtime-config';

// The file config comes from the SHARED loader (@/lib/load-config). This
// route used to carry its own copy of the YAML line parser and silently
// drifted from it twice (2026-12-14 DRY pass): it never picked up
// parseYamlScalar's inline-comment fix — so a copy-pasted documented line
// like `stt_transcribe_language: "en"  # full locale` reached this route's
// response with the comment baked into the value — and it never merged
// config.local.yml, hiding machine-local LLM overrides from the client.

export async function GET() {
  const fileConfig = loadConfig();
  const stt = resolveSttRuntimeConfig();
  const tts = resolveTtsRuntimeConfig();

  return Response.json({
    // STT backend selection (the capture pipeline's engine seam), resolved
    // through the shared runtime config so /api/config, /api/stt/health and
    // the relays agree on the endpoint set (primary + fallback posture).
    sttBackend: stt.backendId,
    sttBaseUrl: stt.baseUrl,
    sttTranscribeModel: stt.model,
    sttTranscribeLanguage: stt.language,
    /**
     * Web capture/TTS always ride these server relays (the audio.cpp host has
     * no CORS), so clients get paths rather than an origin to fetch.
     */
    sttRelayPath: API_ROUTES.sttTranscribe,
    // True when a bearer token is configured — the token itself is NEVER
    // emitted (same non-exposure posture as openaiCompatibleApiToken).
    sttHasApiToken: Boolean(stt.apiToken),
    // GPU-contention fallback posture (stt_fallback_* keys); null when no
    // fallback server is configured.
    sttFallback: stt.fallback,
    sttDegradedUiBanner: stt.degradedUiBanner,
    // Live streaming partials. Desktop's duplex bridge is compiled into the app
    // (src-tauri/src/stt_live.rs); web's bridge ships IN THIS SERVER (`/api/stt/live`,
    // src/lib/stt/live-relay.ts), so web capture streams partials with no extra
    // deployable. `sttLiveWsUrl` overrides it with an external WS bridge.
    sttLiveEnabled: stt.liveEnabled,
    sttLiveWsUrl: stt.liveWsUrl,
    sttLiveRelayPath: stt.liveEnabled ? API_ROUTES.sttLive : null,

    // Speech synthesis (audio.cpp /v1/audio/speech — always answers WAV).
    ttsModel: tts.model,
    ttsVoice: tts.voice,
    ttsRelayPath: API_ROUTES.tts,
    ttsVoicesPath: API_ROUTES.ttsVoices,

    // LLM config (OpenAI-compatible /v1 endpoints — includes Ollama's /v1 surface)
    openaiCompatibleBaseUrl: process.env.OPENAI_COMPATIBLE_BASE_URL ?? fileConfig.openai_compatible_base_url ?? DEFAULT_OPENAI_COMPATIBLE_CONFIG.baseUrl,
    openaiCompatibleTranslateModel: process.env.OPENAI_COMPATIBLE_TRANSLATE_MODEL ?? fileConfig.openai_compatible_translate_model ?? DEFAULT_OPENAI_COMPATIBLE_CONFIG.translateModel,
    openaiCompatibleSummarizeModel: process.env.OPENAI_COMPATIBLE_SUMMARIZE_MODEL ?? fileConfig.openai_compatible_summarize_model ?? DEFAULT_OPENAI_COMPATIBLE_CONFIG.summarizeModel,
    openaiCompatibleConversationModel: process.env.OPENAI_COMPATIBLE_CONVERSATION_MODEL ?? fileConfig.openai_compatible_conversation_model ?? DEFAULT_OPENAI_COMPATIBLE_CONFIG.conversationModel,
    // Note: openaiCompatibleApiToken is NOT exposed to the client for security reasons

    // Prompts - can be overridden via config file
    translatePrompt: fileConfig.translate_prompt ?? DEFAULT_TRANSLATE_PROMPT,
    summarizePrompt: fileConfig.summarize_prompt ?? DEFAULT_SUMMARIZE_PROMPT,
  });
}
