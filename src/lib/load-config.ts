// ---------------------------------------------------------------------------
// Shared config loader for API routes
// ---------------------------------------------------------------------------
// Loads config from config.yml with proper key mapping.
// Env var precedence is handled by buildLLMConfig() in llm-client.ts
// ---------------------------------------------------------------------------

import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { CONFIG_PATHS } from './constants';
import { applyDeprecatedKeyMap } from './deprecated-audio-config';

// DEPRECATED-SPEACHES-COMPAT — imported locally for the parse loops AND
// re-exported so existing importers (and the shim's unit test) keep
// resolving; the implementation lives in ./deprecated-audio-config
// (dependency-free, client-safe). Remove 2027-06.
import { DEPRECATED_KEY_MAP } from './deprecated-audio-config';

export { DEPRECATED_KEY_MAP, __resetDeprecatedKeyWarning } from './deprecated-audio-config';

export type RawAppConfig = {
  // LLM (OpenAI-compatible /v1 endpoints — includes Ollama's /v1 surface)
  openai_compatible_base_url?: string;
  openai_compatible_api_token?: string;
  openai_compatible_translate_model?: string;
  openai_compatible_summarize_model?: string;
  openai_compatible_conversation_model?: string;
  // Prompts
  translate_prompt?: string;
  summarize_prompt?: string;
  /** Output token budget for summaries (parsed as a string; clamped by resolveSummarizeMaxTokens). */
  summarize_max_tokens?: string;
  // STT
  stt_backend?: string;
  // Audio server (audio.cpp) — STT + TTS
  stt_base_url?: string;
  stt_transcribe_model?: string;
  stt_transcribe_language?: string;
  stt_api_token?: string;
  tts_model?: string;
  tts_voice?: string;
  tts_base_url?: string;
  // STT GPU-contention fallback posture
  stt_fallback_backend?: string;
  stt_fallback_base_url?: string;
  stt_fallback_model?: string;
  stt_fallback_on_gpu_failure?: string;
  stt_degraded_ui_banner?: string;
  // Live streaming capture (/live partials). 'true'/'false' + bridge address.
  stt_live_enabled?: string;
  stt_live_ws_url?: string;
};

/**
 * Normalize one YAML scalar. The loader above is a line parser, not a YAML
 * library, so this is where quotes AND trailing comments come off.
 *
 * Inline comments matter because `config.example.yml` documents values on the
 * value's own line (`tts_voice: "alloy"   # GET /v1/audio/voices enumerates the
 * rest`): a copy-paste of such a line used to store the comment text AS the pin
 * (a poisoned model/voice that only shows up as a mysterious 400/500 later).
 * Rules follow YAML: inside quotes everything is literal; an unquoted scalar
 * ends at whitespace + `#` (so `http://host/#anchor` survives intact).
 */
export function parseYamlScalar(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('#')) return ''; // `key: # note` — the value was never given
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const closing = value.indexOf(quote, 1);
    if (closing > 0) return value.slice(1, closing); // anything after the quote is a comment
    return value.slice(1); // unterminated quote: take what is there
  }
  const comment = value.search(/\s#/);
  return (comment === -1 ? value : value.slice(0, comment)).trim();
}

/** All known YAML config keys that map to RawAppConfig fields */
const KNOWN_CONFIG_KEYS: Record<string, keyof RawAppConfig> = {
  'openai_compatible_base_url': 'openai_compatible_base_url',
  'openai_compatible_api_token': 'openai_compatible_api_token',
  'openai_compatible_translate_model': 'openai_compatible_translate_model',
  'openai_compatible_summarize_model': 'openai_compatible_summarize_model',
  'openai_compatible_conversation_model': 'openai_compatible_conversation_model',
  'summarize_max_tokens': 'summarize_max_tokens',
  'stt_backend': 'stt_backend',
  'stt_base_url': 'stt_base_url',
  'stt_transcribe_model': 'stt_transcribe_model',
  'stt_transcribe_language': 'stt_transcribe_language',
  'stt_api_token': 'stt_api_token',
  'tts_model': 'tts_model',
  'tts_voice': 'tts_voice',
  'tts_base_url': 'tts_base_url',
  'stt_fallback_backend': 'stt_fallback_backend',
  'stt_fallback_base_url': 'stt_fallback_base_url',
  'stt_fallback_model': 'stt_fallback_model',
  'stt_fallback_on_gpu_failure': 'stt_fallback_on_gpu_failure',
  'stt_degraded_ui_banner': 'stt_degraded_ui_banner',
  'stt_live_enabled': 'stt_live_enabled',
  'stt_live_ws_url': 'stt_live_ws_url',
};

/**
 * Load config from config.yml (YAML format).
 * Searches CONFIG_PATHS.primary, CONFIG_PATHS.secondary, CONFIG_PATHS.docker.
 * Returns the first found config, or empty object if none found.
 */
export function loadConfig(): RawAppConfig {
  const configPaths = [
    join(process.cwd(), CONFIG_PATHS.primary),
    join(process.cwd(), CONFIG_PATHS.secondary),
    CONFIG_PATHS.docker,
  ];

  for (const configPath of configPaths) {
    if (existsSync(configPath)) {
      try {
        const content = readFileSync(configPath, 'utf-8');
        const config: RawAppConfig = {};
        const lines = content.split('\n');

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;

          const colonIndex = trimmed.indexOf(':');
          if (colonIndex === -1) continue;

          const key = trimmed.slice(0, colonIndex).trim();
          // Quotes and trailing inline comments come off together (see
          // parseYamlScalar) — an empty value means "documented but unset".
          let value = parseYamlScalar(trimmed.slice(colonIndex + 1));
          if (!value) continue;

          // Handle null
          if (value === 'null' || value === '~') continue;

          // Multi-line string values (e.g. translate_prompt: |)
          if (key === 'translate_prompt' || key === 'summarize_prompt') {
            if (value.startsWith('|')) continue;
            config[key as keyof RawAppConfig] = value;
            continue;
          }

          const mappedKey = KNOWN_CONFIG_KEYS[key];
          if (mappedKey) {
            config[mappedKey] = value;
          } else if (key in DEPRECATED_KEY_MAP) {
            // DEPRECATED-SPEACHES-COMPAT — read legacy keys into a staging slot
            (config as Record<string, string>)[key] = value;
          }
        }

        console.log(`Loaded config from: ${configPath}`);

        // config.local.yml (gitignored) overrides the committed config for this machine
        const localPath = join(process.cwd(), 'config.local.yml');
        if (existsSync(localPath) && configPath !== localPath) {
          const localContent = readFileSync(localPath, 'utf-8');
          for (const line of localContent.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const colonIndex = trimmed.indexOf(':');
            if (colonIndex === -1) continue;
            const key = trimmed.slice(0, colonIndex).trim();
            if (key === 'translate_prompt' || key === 'summarize_prompt') continue;
            const mappedKey = KNOWN_CONFIG_KEYS[key];
            let value = parseYamlScalar(trimmed.slice(colonIndex + 1));
            if (!value) continue;
            if (value === 'null' || value === '~') continue;
            if (mappedKey) {
              config[mappedKey] = value;
            } else if (key in DEPRECATED_KEY_MAP) {
              // DEPRECATED-SPEACHES-COMPAT
              (config as Record<string, string>)[key] = value;
            }
          }
          console.log(`Merged local overrides from: ${localPath}`);
        }
        // DEPRECATED-SPEACHES-COMPAT — resolve legacy aliases after merging so
        // precedence stays env → yaml (new keys win over legacy aliases).
        applyDeprecatedKeyMap(config);
        return config;
      } catch (error) {
        console.error(`Error loading config from ${configPath}:`, error);
      }
    }
  }

  return {};
}