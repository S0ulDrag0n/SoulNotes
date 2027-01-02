// Tauri command wrappers for desktop mode

import type {
  ITranslationService,
  ISummarizationService,
  IAudioDeviceService,
  TranslationOptions,
  SummarizationOptions,
  AudioDevice,
  BackendCaptureMode,
  ITranscriptCorrectionService,
  TranscriptCorrection,
  ISessionChatService,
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
  summarize_max_tokens?: number | null;
  stt_base_url?: string;
  stt_transcribe_model?: string;
  stt_transcribe_language?: string;
  stt_api_token?: string;
  /** `false` opts out of streaming live capture (finals-only batch posture). */
  stt_live_enabled?: boolean | null;
  stt_fallback_backend?: string | null;
  stt_fallback_base_url?: string | null;
  stt_fallback_model?: string | null;
  stt_fallback_on_gpu_failure?: boolean | null;
  stt_degraded_ui_banner?: boolean | null;
  tts_model?: string;
  tts_voice?: string;
  tts_base_url?: string;
}

// ---------------------------------------------------------------------
// Lazy import Tauri APIs to avoid errors in browser mode
// ---------------------------------------------------------------------
async function getTauri() {
  return import('@tauri-apps/api/core');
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

/**
 * Save binary data (ZIP backup, CSV, Anki .apkg) via the native save dialog
 * and fs plugin. Used by desktop downloads so they do not rely on browser
 * anchor-download behavior inside the Tauri WebView.
 */
export async function saveBinaryFile(
  data: Uint8Array,
  defaultFilename: string
): Promise<boolean> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const { writeFile } = await import('@tauri-apps/plugin-fs');

  const ext = defaultFilename.includes('.')
    ? defaultFilename.split('.').pop()!.toLowerCase()
    : '';
  const filters = ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined;
  const filePath = await save({
    defaultPath: defaultFilename,
    ...(filters ? { filters } : {}),
  });
  if (!filePath) return false;

  await writeFile(filePath, data);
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
    const { invoke, Channel } = await getTauri();
    let accumulatedText = '';

    // Per-request channel instead of global events: concurrent or overlapping
    // translations can no longer interleave each other's chunks.
    const channel = new Channel<string>();
    channel.onmessage = (delta: string) => {
      accumulatedText += delta;
      if (onChunk) void onChunk(delta);
    };

    const result = await invoke<string>('translate_text', {
      text,
      sourceLanguage: options.sourceLanguage,
      targetLanguage: options.targetLanguage,
      onEvent: channel,
    });

    return result || accumulatedText;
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
// Transcript correction Service (Tauri)
// ---------------------------------------------------------------------
export const tauriTranscriptCorrectionService: ITranscriptCorrectionService = {
  async correctTranscript(lines, language): Promise<TranscriptCorrection[]> {
    const { invoke } = await getTauri();
    const result = await invoke<TranscriptCorrection[]>('correct_transcript', {
      lines,
      language,
    });
    return Array.isArray(result) ? result : [];
  },
};

// ---------------------------------------------------------------------
// Session chat Service (Tauri)
// ---------------------------------------------------------------------
export const tauriSessionChatService: ISessionChatService = {
  async chat(request): Promise<string> {
    const { invoke } = await getTauri();
    const result = await invoke<string>('chat_sessions', {
      question: request.question,
      context: request.context,
      history: request.history,
    });
    return typeof result === 'string' ? result : '';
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
    captureMode: BackendCaptureMode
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