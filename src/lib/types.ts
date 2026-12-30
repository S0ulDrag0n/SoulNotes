// Shared interfaces for platform adapters

export interface AudioDevice {
  id: string;
  name: string;
}

/** Capture mode as used by the UI. */
export type CaptureMode = 'microphone' | 'system' | 'dual';

/** Capture mode as stored/sent to the desktop backend (`mic` not `microphone`). */
export type BackendCaptureMode = 'mic' | 'system' | 'dual';

export interface TranslationOptions {
  sourceLanguage: string;
  targetLanguage: string;
}

export type SummarizationOptions = Record<string, never>;

export interface ITranslationService {
  translate(
    text: string,
    options: TranslationOptions,
    onChunk?: (chunk: string) => Promise<void>
  ): Promise<string>;
}

export interface ISummarizationService {
  summarize(text: string, options?: SummarizationOptions): Promise<string>;
}

export interface TranscriptCorrectionLine {
  id: string;
  text: string;
}

export interface TranscriptCorrection {
  id: string;
  original: string;
  corrected: string;
}

export interface ITranscriptCorrectionService {
  /** Ask the local LLM for conservative proofreading suggestions (not yet applied). */
  correctTranscript(
    lines: TranscriptCorrectionLine[],
    language: string,
  ): Promise<TranscriptCorrection[]>;
}

export interface SessionChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface SessionChatRequest {
  question: string;
  /** Numbered session excerpts retrieved locally by the client. */
  context: string;
  history: SessionChatTurn[];
}

export interface ISessionChatService {
  chat(request: SessionChatRequest): Promise<string>;
}

export interface IAudioDeviceService {
  getAudioDevices(): Promise<AudioDevice[]>;
  getSystemAudioDevices(): Promise<AudioDevice[]>;
  saveDeviceSettings(
    micDevice: string | null,
    systemAudioDevice: string | null,
    captureMode: BackendCaptureMode
  ): Promise<void>;
  getConfig(): Promise<{
    mic_device?: string;
    system_audio_device?: string;
    capture_mode?: string;
  }>;
}

export interface PlatformAdapter {
  translation: ITranslationService;
  summarization: ISummarizationService;
  audioDevices: IAudioDeviceService;
  correction: ITranscriptCorrectionService;
  sessionChat: ISessionChatService;
  isDesktop: boolean;
}