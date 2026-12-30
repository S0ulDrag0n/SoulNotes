// Persisted transcription session history (live recordings + uploaded files).

export type TranscriptSource = 'mic' | 'system' | 'file';

export type SessionKind = 'live' | 'file' | 'transcript';

export interface SavedTranscriptMessage {
  id: string;
  text: string;
  /** ISO timestamp. */
  timestamp: string;
  source?: TranscriptSource;
  /** Voiceprint the line sounded like (speaker labels are opt-in). */
  speakerId?: string;
  /** Label snapshot at save time (name, or "Speaker X"). */
  speakerName?: string;
  speakerScore?: number;
  speakerUncertain?: boolean;
}

export interface SavedTranslationMessage {
  id: string;
  text: string;
  /** ISO timestamp. */
  timestamp: string;
}

export interface TranscriptSessionRecord {
  id: string;
  title: string;
  kind: SessionKind;
  createdAt: string;
  updatedAt: string;
  sourceLanguage: string;
  targetLanguage: string;
  transcript: string;
  transcriptMessages: SavedTranscriptMessage[];
  translation: string;
  translationMessages: SavedTranslationMessage[];
  summary: string;
}

// --- AI Conversation Partner session history --------------------------------

export interface SavedConversationMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  translation?: string;
  /** ISO timestamp. */
  timestamp: string;
  corrections?: Array<{
    type: 'grammar' | 'vocabulary' | 'pronunciation' | 'style';
    original: string;
    corrected: string;
    explanation: string;
    severity: 'minor' | 'moderate' | 'major';
  }>;
  vocabulary?: Array<{
    word: string;
    translation: string;
    context: string;
    isKnown: boolean;
  }>;
}

export interface SavedConversationSessionRecord {
  id: string;
  title: string;
  language: string;
  scenario: string;
  difficulty: string;
  startedAt: string;
  endedAt: string | null;
  messages: SavedConversationMessage[];
  analytics: {
    totalMessages: number;
    userMessages: number;
    averageResponseLength: number;
    correctionsCount: number;
    vocabularyIntroduced: number;
    fluencyScore: number;
    grammarAccuracy: number;
    vocabularyDiversity: number;
  };
}
