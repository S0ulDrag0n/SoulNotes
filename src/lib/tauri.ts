// Tauri command wrappers for desktop mode

import type {
  ITranslationService,
  ISummarizationService,
  IAudioDeviceService,
  TranslationOptions,
  SummarizationOptions,
  AudioDevice,
} from './types';
import type { LearningProfile } from '@/types/conversation';
// DEPRECATED-SPEACHES-COMPAT — client-safe shim module (load-config imports fs).
import { mapLegacyRustAudioConfig } from './deprecated-audio-config';

/**
 * Shape of the Rust `get_config` command as consumed by JS. The audio keys
 * are the NEW names; Phase 2's Rust field swap makes this exact (until then
 * the compat mapper in `load-config.ts` rewrites the old triple).
 */
export interface TauriAppConfig {
  mic_device?: string;
  system_audio_device?: string;
  capture_mode?: string;
  openai_compatible_base_url?: string;
  openai_compatible_api_token?: string;
  openai_compatible_translate_model?: string;
  openai_compatible_summarize_model?: string;
  openai_compatible_conversation_model?: string;
  stt_base_url?: string;
  stt_transcribe_model?: string;
  stt_transcribe_language?: string;
  stt_api_token?: string;
  /** `false` opts out of streaming live capture (finals-only batch posture). */
  stt_live_enabled?: boolean | null;
  tts_model?: string;
  tts_voice?: string;
  tts_base_url?: string;
}

// ---------------------------------------------------------------------
// Lazy import Tauri APIs to avoid errors in browser mode
// ---------------------------------------------------------------------
async function getTauri(): Promise<{
  invoke: typeof import('@tauri-apps/api/core').invoke;
  listen: typeof import('@tauri-apps/api/event').listen;
}> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');
  return { invoke, listen };
}

// ---------------------------------------------------------------------
// File Save Service (Tauri)
// Uses dialog plugin for save dialog and fs plugin for writing files
// ---------------------------------------------------------------------
/**
 * Save content to a file using Tauri's dialog and fs plugins
 * Shows a native save dialog and writes the content to the selected path
 * @returns true if file was saved successfully, false if user cancelled
 */
export async function saveFile(content: string, defaultFilename: string): Promise<boolean> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const { writeTextFile } = await import('@tauri-apps/plugin-fs');

  // Show save dialog
  const filePath = await save({
    defaultPath: defaultFilename,
    filters: [
      { name: 'Markdown', extensions: ['md'] },
      { name: 'Text', extensions: ['txt'] },
    ],
  });

  // User cancelled the dialog
  if (!filePath) {
    return false;
  }

  // Write the file
  await writeTextFile(filePath, content);
  return true;
}

// ---------------------------------------------------------------------
// Translation Service (Tauri)
// ---------------------------------------------------------------------
export const tauriTranslationService: ITranslationService = {
  async translate(
    text: string,
    options: TranslationOptions,
    onChunk?: (chunk: string) => Promise<void>
  ): Promise<string> {
    const { invoke, listen } = await getTauri();
    let accumulatedText = '';
    let chunkUnlisten: (() => void) | null = null;
    let completeUnlisten: (() => void) | null = null;

    try {
      if (onChunk) {
        // Set up event listeners for streaming
        chunkUnlisten = await listen<string>('translation-chunk', (event: { payload: string }) => {
          accumulatedText += event.payload;
          onChunk(event.payload);
        });

        completeUnlisten = await listen<string>('translation-complete', () => {
          // Translation complete
        });
      }

      // Call the translate command (it will stream events)
      const result = await invoke<string>('translate_text', {
        text,
        sourceLanguage: options.sourceLanguage,
        targetLanguage: options.targetLanguage,
      });

      return result || accumulatedText;
    } finally {
      if (chunkUnlisten) chunkUnlisten();
      if (completeUnlisten) completeUnlisten();
    }
  },
};

// ---------------------------------------------------------------------
// Summarization Service (Tauri)
// ---------------------------------------------------------------------
export const tauriSummarizationService: ISummarizationService = {
  async summarize(text: string, _options?: SummarizationOptions): Promise<string> {
    const { invoke } = await getTauri();
    const result = await invoke<string>('summarize_text', { text });
    return result;
  },
};

// ---------------------------------------------------------------------
// Audio Device Service (Tauri)
// ---------------------------------------------------------------------
export const tauriAudioDeviceService: IAudioDeviceService = {
  async getAudioDevices(): Promise<AudioDevice[]> {
    const { invoke } = await getTauri();
    try {
      const devices = await invoke<[string, string][]>('get_audio_devices');
      return devices.map(([id, name]) => ({ id, name }));
    } catch {
      return [];
    }
  },

  async getSystemAudioDevices(): Promise<AudioDevice[]> {
    const { invoke } = await getTauri();
    try {
      const devices = await invoke<[string, string][]>('get_system_audio_devices');
      return devices.map(([id, name]) => ({ id, name }));
    } catch {
      return [];
    }
  },

  async saveDeviceSettings(
    micDevice: string | null,
    systemAudioDevice: string | null,
    captureMode: 'microphone' | 'system' | 'dual'
  ): Promise<void> {
    const { invoke } = await getTauri();
    await invoke('save_device_settings', {
      micDevice,
      systemAudioDevice,
      captureMode,
    });
  },

  async getConfig(): Promise<TauriAppConfig> {
    const { invoke } = await getTauri();
    try {
      const raw = await invoke<Record<string, unknown>>('get_config');
      // Current Rust binaries emit the new stt_*/tts_* key names directly; the
      // mapper below is defense-only, rewriting the legacy triple an OLD
      // pre-Phase-2 binary might still return. No-op on the new shape.
      return mapLegacyRustAudioConfig(raw) as TauriAppConfig;
    } catch {
      return {};
    }
  },
};

// ---------------------------------------------------------------------
// Conversation Service (Tauri)
// ---------------------------------------------------------------------
export interface TauriConversationMessage {
  role: string;
  content: string;
}

export interface TauriConversationResponse {
  content: string;
  corrections: Array<{
    type: string;
    original: string;
    corrected: string;
    explanation: string;
    severity: string;
  }>;
  vocabulary: Array<{
    word: string;
    translation: string;
    context: string;
  }>;
}

export interface TauriLearningProfile {
  grammar_weaknesses: Record<string, number>;
  vocabulary_gaps: string[];
  confidence_areas: string[];
}

export async function tauriConversation(
  messages: TauriConversationMessage[],
  language: string,
  scenario: string,
  difficulty: string,
  learningProfile?: LearningProfile
): Promise<TauriConversationResponse> {
  const { invoke } = await getTauri();
  
  // Convert LearningProfile to Tauri format
  const tauriProfile: TauriLearningProfile | undefined = learningProfile ? {
    grammar_weaknesses: learningProfile.grammarWeaknesses || {},
    vocabulary_gaps: learningProfile.vocabularyGaps || [],
    confidence_areas: learningProfile.confidenceAreas || [],
  } : undefined;
  
  const result = await invoke<TauriConversationResponse>('conversation_text', {
    messages,
    language,
    scenario,
    difficulty,
    learningProfile: tauriProfile,
  });
  
  return result;
}