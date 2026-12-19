// Persisted transcription session history (live recordings + uploaded files).

export type TranscriptSource = 'mic' | 'system' | 'file';

export type SessionKind = 'live' | 'file';

export interface SavedTranscriptMessage {
  id: string;
  text: string;
  /** ISO timestamp. */
  timestamp: string;
  source?: TranscriptSource;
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
