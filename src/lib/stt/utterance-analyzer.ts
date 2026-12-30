// ---------------------------------------------------------------------------
// Utterance analysis seam (transport-level, light)
// ---------------------------------------------------------------------------
// The audio.cpp adapter knows exactly which audio produced a final, so it is
// the one place a per-utterance analysis can be paired with the right text.
// Anything registered here is called with the utterance's 24 kHz PCM16 when it
// is committed (live) or submitted (batch); the result rides on the
// `conversation.item.input_audio_transcription.completed` event as
// `speaker`. Nothing is registered by default: zero cost, no wire change.

export interface UtteranceSpeaker {
  id: string;
  score: number;
  uncertain: boolean;
}

export type UtteranceAnalyzer = (pcm24: Int16Array) => Promise<UtteranceSpeaker | null>;

let analyzer: UtteranceAnalyzer | null = null;

export function setUtteranceAnalyzer(next: UtteranceAnalyzer | null): void {
  analyzer = next;
}

export function getUtteranceAnalyzer(): UtteranceAnalyzer | null {
  return analyzer;
}
