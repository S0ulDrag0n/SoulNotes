export const runtime = 'nodejs';

import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import {
  DEFAULT_OLLAMA_CONFIG,
  DEFAULT_OPENAI_COMPATIBLE_CONFIG,
  DEFAULT_TRANSLATE_PROMPT,
  DEFAULT_SUMMARIZE_PROMPT,
  CONFIG_PATHS,
  LLM_PROVIDERS,
} from '@/lib/constants';
import type { LLMProviderKey } from '@/lib/constants';
import { resolveSttRuntimeConfig } from '@/lib/stt/runtime-config';

interface AppConfig {
  llm_provider?: string;
  ollama_base_url?: string;
  ollama_api_token?: string;
  ollama_translate_model?: string;
  ollama_summarize_model?: string;
  ollama_conversation_model?: string;
  openai_compatible_base_url?: string;
  openai_compatible_api_token?: string;
  openai_compatible_translate_model?: string;
  openai_compatible_summarize_model?: string;
  openai_compatible_conversation_model?: string;
  translate_prompt?: string;
  summarize_prompt?: string;
}

function loadConfig(): AppConfig {
  // Try to load config.yml from various locations
  const configPaths = [
    // Current working directory (for Docker mounts)
    join(process.cwd(), CONFIG_PATHS.primary),
    // Config subdirectory
    join(process.cwd(), CONFIG_PATHS.secondary),
    // Data directory (common in containerized apps)
    CONFIG_PATHS.docker,
  ];

  for (const configPath of configPaths) {
    if (existsSync(configPath)) {
      try {
        const content = readFileSync(configPath, 'utf-8');
        const config: AppConfig = {};
        const lines = content.split('\n');
        
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          
          const colonIndex = trimmed.indexOf(':');
          if (colonIndex === -1) continue;
          
          const key = trimmed.slice(0, colonIndex).trim();
          let value = trimmed.slice(colonIndex + 1).trim();
          
          // Remove quotes if present
          if ((value.startsWith('"') && value.endsWith('"')) ||
              (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
          }
          
          // Handle null
          if (value === 'null' || value === '~') {
            continue;
          }
          
          // Map YAML keys to config keys
          const keyMapping: Record<string, keyof AppConfig> = {
            'llm_provider': 'llm_provider',
            'ollama_base_url': 'ollama_base_url',
            'ollama_api_token': 'ollama_api_token',
            'ollama_translate_model': 'ollama_translate_model',
            'ollama_summarize_model': 'ollama_summarize_model',
            'ollama_conversation_model': 'ollama_conversation_model',
            'openai_compatible_base_url': 'openai_compatible_base_url',
            'openai_compatible_api_token': 'openai_compatible_api_token',
            'openai_compatible_translate_model': 'openai_compatible_translate_model',
            'openai_compatible_summarize_model': 'openai_compatible_summarize_model',
            'openai_compatible_conversation_model': 'openai_compatible_conversation_model',
            'translate_prompt': 'translate_prompt',
            'summarize_prompt': 'summarize_prompt',
          };
          
          const mappedKey = keyMapping[key];
          if (mappedKey) {
            if (key === 'translate_prompt' || key === 'summarize_prompt') {
              if (value.startsWith('|')) {
                continue;
              }
            }
            config[mappedKey] = value;
          }
        }
        
        console.log(`Loaded config from: ${configPath}`);
        return config;
      } catch (error) {
        console.error(`Error loading config from ${configPath}:`, error);
      }
    }
  }
  
  return {};
}

export async function GET() {
  const fileConfig = loadConfig();
  const stt = resolveSttRuntimeConfig();

  return Response.json({
    // LLM provider selection
    llmProvider: process.env.LLM_PROVIDER ?? fileConfig.llm_provider ?? 'ollama',
    llmProviders: LLM_PROVIDERS,

    // STT backend selection (the capture pipeline's engine seam), resolved
    // through the shared runtime config so /api/config and /api/stt/health
    // agree on the endpoint set (primary + fallback posture).
    sttBackend: stt.backendId,
    speachesBaseUrl: stt.baseUrl,
    speachesTranscribeModel: stt.model,
    speachesTranscribeLanguage: stt.language,
    // GPU-contention fallback posture (stt_fallback_* keys); null when no
    // fallback server is configured.
    sttFallback: stt.fallback,
    sttDegradedUiBanner: stt.degradedUiBanner,

    // Ollama config
    ollamaBaseUrl: process.env.OLLAMA_BASE_URL ?? fileConfig.ollama_base_url ?? DEFAULT_OLLAMA_CONFIG.baseUrl,
    ollamaTranslateModel: process.env.OLLAMA_TRANSLATE_MODEL ?? fileConfig.ollama_translate_model ?? DEFAULT_OLLAMA_CONFIG.translateModel,
    ollamaSummarizeModel: process.env.OLLAMA_SUMMARIZE_MODEL ?? fileConfig.ollama_summarize_model ?? DEFAULT_OLLAMA_CONFIG.summarizeModel,
    ollamaConversationModel: process.env.OLLAMA_CONVERSATION_MODEL ?? fileConfig.ollama_conversation_model ?? DEFAULT_OLLAMA_CONFIG.conversationModel,
    // Note: ollamaApiToken is NOT exposed to the client for security reasons
    
    // OpenAI-compatible config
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