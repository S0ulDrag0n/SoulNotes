// src/hooks/useConversation.ts

import { useState, useCallback, useRef, useEffect } from 'react';
import { useRealtimeTranscription } from './useRealtimeTranscription';
import { useTauriAudioCapture } from './useTauriAudioCapture';
import { useTTS } from './useTTS';
import { useLearningProfile } from './useLearningProfile';
import { useGamification } from './useGamification';
import { useVocabulary } from './useVocabulary';
import { useAppState } from '@/stores';
import { isDesktopMode } from '@/utils/platform';
import { useIsDesktopMode } from '@/hooks/useIsDesktopMode';
import { toSttLocale } from '@/lib/constants';
import { tauriConversation } from '@/lib/tauri';
import { saveConversationSession } from '@/lib/session-db';
import type {
  ConversationSession,
  ConversationMessage,
  ConversationScenario,
  DifficultyLevel,
  SessionAnalytics,
  Correction,
} from '@/types/conversation';
import { toApiLearningProfile as convertToApiProfile } from '@/types/conversation';
import type { LanguageDeck } from '@/types/vocabulary';

interface UseConversationReturn {
  // State
  isRecording: boolean;
  isProcessing: boolean;
  isSpeaking: boolean;
  currentSession: ConversationSession | null;
  error: string | null;
  /** Live caption of the current take (streaming partial + pending finals). */
  liveTranscript: string;
  /** Deck picker state for the vocabulary chips in AI replies. */
  decks: LanguageDeck[];
  currentDeck: LanguageDeck | null;
  
  // Actions
  setCurrentDeck: (deck: LanguageDeck | null) => void;
  createDeck: (language: string, name: string) => Promise<LanguageDeck>;
  startSession: (language: string, scenario: ConversationScenario, difficulty: DifficultyLevel) => void;
  endSession: () => Promise<ConversationSession>;
  startRecording: (micDevice?: string) => Promise<void>;
  stopRecording: () => Promise<void>;
  sendMessage: (text: string) => Promise<void>;
  saveVocabulary: (word: string, translation: string, context: string) => Promise<void>;
}

export function useConversation(): UseConversationReturn {
  const [isProcessing, setIsProcessing] = useState(false);
  const [currentSession, setCurrentSession] = useState<ConversationSession | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Resolved app config (populated from /api/config on web; desktop config
  // bootstrap lands in Phase 2). Reading the store instead of NEXT_PUBLIC_*
  // build-time vars fixes the old bypass where this hook ignored the
  // server-resolved endpoint/model/language entirely.
  const { realtimeConfig } = useAppState();
  const isDesktop = useIsDesktopMode();
  
  // Tauri audio capture for desktop mode
  const {
    isCapturing,
    startCapture,
    stopCapture,
    setOnAudioChunk,
  } = useTauriAudioCapture();
  
  const {
    isTranscribing: isRecording,
    startTranscription,
    stopTranscription,
    sendAudioData,
    transcript,
    transcriptMessages,
  } = useRealtimeTranscription({
    baseUrl: realtimeConfig.baseUrl,
    model: realtimeConfig.transcribeModel,
    // The audio.cpp STT table is stricter than ISO: the scenario's bare code
    // ('zh', 'fr'…) must go through toSttLocale or the transcription dies
    // SILENTLY (2026-12-14 measured — see constants.ts).
    language: (currentSession && toSttLocale(currentSession.language)) || realtimeConfig.defaultLanguage,
    backendId: realtimeConfig.backendId,
    relayPath: realtimeConfig.relayPath,
    ...(realtimeConfig.apiToken ? { apiToken: realtimeConfig.apiToken } : {}),
    sttFallback: realtimeConfig.sttFallback,
    useExternalAudio: isDesktop, // Use Tauri audio in desktop mode
  });
  
  // Connect Tauri audio capture to transcription (desktop only)
  useEffect(() => {
    if (!isDesktopMode()) return;
    
    setOnAudioChunk((pcm16: Int16Array) => {
      sendAudioData(pcm16);
    });
  }, [setOnAudioChunk, sendAudioData]);
  
  const { generateAudio, playAudio, isPlaying: isSpeaking, stopAudio } = useTTS();
  const { updateProfile, recordConversationMistakes } = useLearningProfile();
  const { addConversationXP } = useGamification();
  const { addItem, currentDeck, decks, setCurrentDeck, createDeck } = useVocabulary();
  
  const sessionStartTime = useRef<Date | null>(null);
  const messageQueue = useRef<ConversationMessage[]>([]);
  const lastTranscriptRef = useRef<string>('');

  // Live mirror of the transcript array + the ids already consumed by a
  // previous submit (2026-12-14 audit). stopRecording used to read
  // transcriptMessages SYNCHRONOUSLY right after stopTranscription(), but
  // the last utterance's final lands ~0.3-2s after the stop click (the live
  // relay commits on stream close; a live fault re-submits to batch, which
  // trails further). Speak-then-click-immediately silently sent NOTHING to
  // the partner — the ref mirror lets the settle loop below see finals that
  // arrive after the click.
  const transcriptMessagesRef = useRef(transcriptMessages);
  useEffect(() => {
    transcriptMessagesRef.current = transcriptMessages;
  }, [transcriptMessages]);
  const seenTranscriptIdsRef = useRef<Set<string>>(new Set());
  // Bumped whenever the session changes, so a slow TTS reply from a PREVIOUS
  // session can never start speaking after End Session (fire-and-forget
  // playback needs this generation guard).
  const speakSeqRef = useRef(0);

  /**
   * Wait out the finals of the just-finished take, then return their joined
   * text. Ends when nothing changed for `quietMs` (hard cap `maxMs` so a
   * batch fallback still gets collected).
   */
  const collectPendingFinals = useCallback(async (): Promise<string> => {
    type Entry = { id: string; text: string };
    const unseen = (): Entry[] =>
      (transcriptMessagesRef.current as Entry[]).filter(
        (m) => !seenTranscriptIdsRef.current.has(m.id),
      );
    const signature = (list: Entry[]) => list.map((m) => `${m.id}:${m.text}`).join('|');

    const started = Date.now();
    let lastSig = signature(unseen());
    let lastChange = Date.now();
    const quietMs = 700; // something already arrived — a bit more and it's done
    const emptyQuietMs = 2500; // nothing yet — batch fallback can trail ~2-3s
    const maxMs = 6000;

    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const current = unseen();
      const sig = signature(current);
      if (sig !== lastSig) {
        lastSig = sig;
        lastChange = Date.now();
      } else if (Date.now() - lastChange >= (current.length === 0 ? emptyQuietMs : quietMs)) {
        break;
      }
      if (Date.now() - started >= maxMs) break;
    }

    const finals = unseen();
    for (const m of finals) seenTranscriptIdsRef.current.add(m.id);
    return finals.map((m) => m.text).join(' ').trim();
  }, []);

  // Update session when transcript changes
  useEffect(() => {
    if (transcript && transcript !== lastTranscriptRef.current && currentSession) {
      lastTranscriptRef.current = transcript;
    }
  }, [transcript, currentSession]);

  const startSession = useCallback((
    language: string, 
    scenario: ConversationScenario, 
    difficulty: DifficultyLevel
  ) => {
    const session: ConversationSession = {
      id: crypto.randomUUID(),
      language,
      scenario,
      difficulty,
      startedAt: new Date(),
      endedAt: null,
      messages: [],
      analytics: {
        totalMessages: 0,
        userMessages: 0,
        averageResponseLength: 0,
        correctionsCount: 0,
        vocabularyIntroduced: 0,
        fluencyScore: 100,
        grammarAccuracy: 100,
        vocabularyDiversity: 100,
      },
    };
    
    setCurrentSession(session);
    sessionStartTime.current = new Date();
    messageQueue.current = [];
    setError(null);
    lastTranscriptRef.current = '';
    // A new session supersedes anything still speaking from the old one.
    speakSeqRef.current += 1;
    stopAudio();
  }, [stopAudio]);

  const endSession = useCallback(async (): Promise<ConversationSession> => {
    if (!currentSession) {
      throw new Error('No active session');
    }
    
    // Stop any ongoing recording
    if (isRecording) {
      stopTranscription();
    }
    
    // Stop any playing audio — and veto any TTS still synthesizing for this
    // session (see speakSeqRef).
    speakSeqRef.current += 1;
    stopAudio();
    
    // Calculate final analytics. (The session type has no status field —
    // endedAt is the completion marker.)
    const endedSession: ConversationSession = {
      ...currentSession,
      endedAt: new Date(),
      messages: messageQueue.current,
      analytics: calculateAnalytics(messageQueue.current),
    };
    
    // Update learning profile — best-effort (2026-12-14 audit): when these
    // IndexedDB steps threw, endSession() rejected, the page only
    // console.error'd it, and the user was stuck IN the session with no
    // summary. The summary must always render.
    const corrections = messageQueue.current
      .filter(m => m.role === 'assistant' && m.corrections)
      .flatMap(m => m.corrections || []);
    
    try {
      await recordConversationMistakes(corrections as Correction[], currentSession.language);
    } catch (err) {
      console.error('Learning profile update failed:', err);
    }
    
    // Add XP — best-effort, same reasoning.
    const durationMinutes = Math.round(
      (endedSession.endedAt!.getTime() - endedSession.startedAt.getTime()) / 60000
    );
    try {
      await addConversationXP(Math.max(1, durationMinutes), endedSession.language);
    } catch (err) {
      console.error('Conversation XP update failed:', err);
    }

    // Persist the ended conversation for the history panel — best-effort.
    try {
      await saveConversationSession(endedSession);
    } catch (err) {
      console.warn('Conversation history save failed:', err);
    }
    
    setCurrentSession(null);
    return endedSession;
  }, [currentSession, isRecording, stopTranscription, stopAudio, recordConversationMistakes, addConversationXP]);

  const processUserMessage = useCallback(async (text: string) => {
    if (!currentSession || !text.trim()) return;
    
    setIsProcessing(true);
    setError(null);
    
    // Add user message
    const userMessage: ConversationMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
      timestamp: new Date(),
    };
    messageQueue.current.push(userMessage);
    
    // Update session with new message
    setCurrentSession(prev => prev ? {
      ...prev,
      messages: [...messageQueue.current],
    } : null);
    
    try {
      // Get learning profile for context
      const profile = await updateProfile(currentSession.language);
      const apiProfile = convertToApiProfile(profile);
      
      type ConversationData = {
        content: string;
        corrections: Correction[];
        vocabulary: Array<{ word: string; translation: string; context: string; isKnown: boolean }>
      };
      
      let data: ConversationData;
      
      if (isDesktopMode()) {
        // Use Tauri command in desktop mode
        const result = await tauriConversation(
          messageQueue.current.map(m => ({
            role: m.role,
            content: m.content,
          })),
          currentSession.language,
          currentSession.scenario,
          currentSession.difficulty,
          apiProfile
        );
        
        data = {
          content: result.content,
          corrections: result.corrections.map(c => ({
            type: c.type as Correction['type'],
            original: c.original,
            corrected: c.corrected,
            explanation: c.explanation,
            severity: c.severity as Correction['severity'],
          })),
          vocabulary: result.vocabulary.map(v => ({
            word: v.word,
            translation: v.translation,
            context: v.context,
            isKnown: false,
          })),
        };
      } else {
        // Use Next.js API in web mode
        const response = await fetch('/api/conversation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: messageQueue.current.map(m => ({
              role: m.role,
              content: m.content,
            })),
            language: currentSession.language,
            scenario: currentSession.scenario,
            difficulty: currentSession.difficulty,
            learningProfile: apiProfile,
          }),
        });
        
        if (!response.ok) {
          throw new Error('Failed to get response');
        }
        
        const responseData = await response.json();
        data = {
          content: responseData.content,
          corrections: responseData.corrections,
          vocabulary: responseData.vocabulary.map((v: { word: string; translation: string; context: string }) => ({
            word: v.word,
            translation: v.translation,
            context: v.context,
            isKnown: false,
          })),
        };
      }
      
      // Add assistant message
      const assistantMessage: ConversationMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: data.content,
        corrections: data.corrections,
        vocabulary: data.vocabulary,
        timestamp: new Date(),
      };
      messageQueue.current.push(assistantMessage);
      
      // Update session with new message
      setCurrentSession(prev => prev ? {
        ...prev,
        messages: [...messageQueue.current],
      } : null);
      
      // Speak the reply WITHOUT blocking on synthesis (2026-12-14 audit):
      // awaiting here kept isProcessing (and a disabled mic) alive for
      // another second after the reply text was already on screen.
      const speakSeq = speakSeqRef.current;
      generateAudio(data.content, currentSession.language)
        .then((audio) => {
          // Session ended (or a new one started) while we were synthesizing.
          if (audio && speakSeqRef.current === speakSeq) playAudio(audio);
        })
        .catch((err) => console.error('Conversation TTS failed:', err));
      
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred');
    } finally {
      setIsProcessing(false);
    }
  }, [currentSession, generateAudio, playAudio, updateProfile]);

  const startRecording = useCallback(async (micDevice?: string) => {
    lastTranscriptRef.current = '';
    // Everything already in the transcript belongs to PREVIOUS takes — mark
    // it seen so this take only submits what it newly produces. (The real
    // startTranscription clears the array as well; this is the ordering-
    // proof belt: the ref mirror can lag the clear by one commit.)
    seenTranscriptIdsRef.current = new Set(
      (transcriptMessagesRef.current as Array<{ id: string }>).map((m) => m.id),
    );
    // startTranscription rethrows (the capture page has a health badge for
    // it); the conversation page has ONLY this error banner — without the
    // catch here a denied mic permission / dead STT server left the button
    // doing nothing visible (unhandled rejection in the page handler).
    try {
      await startTranscription();

      // Start Tauri audio capture in desktop mode
      // Pass the device if specified, otherwise let Tauri use the default device
      if (isDesktopMode()) {
        await startCapture('microphone', micDevice || undefined);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start recording');
    }
  }, [startTranscription, startCapture]);

  const stopRecording = useCallback(async () => {
    // Hold the flag from the FIRST statement: stopTranscription()/stopCapture()
    // flip the button back to "Start" asynchronously, and the settle wait below
    // must never sit in a window where a second take could start.
    setIsProcessing(true);
    // Generation of the session this take belongs to — if End Session (or
    // unmount, or a new session) bumps it while we wait out the finals, the
    // send below is dropped instead of landing in a dead conversation.
    const speakSeq = speakSeqRef.current;
    try {
      stopTranscription();

      // Stop Tauri audio capture in desktop mode
      if (isDesktopMode()) {
        await stopCapture();
      }

      // Finals TRAIL the stop click (the live relay commits on stream close;
      // the batch fallback trails further) — wait for this take's finals to
      // settle instead of reading the array synchronously (2026-12-14 audit:
      // speak-then-click-immediately silently submitted nothing). The flag
      // also makes the trailing wait show as "Processing…" with the record
      // button disabled.
      const finalTranscript = await collectPendingFinals();

      // Process the transcript
      if (finalTranscript && speakSeqRef.current === speakSeq) {
        await processUserMessage(finalTranscript);
      }
    } finally {
      setIsProcessing(false);
    }
  }, [stopTranscription, stopCapture, collectPendingFinals, processUserMessage]);

  // Use refs to track current state for cleanup (avoids stale closure issues)
  const isRecordingRef = useRef(isRecording);
  const isCapturingRef = useRef(isCapturing);
  
  // Update refs when state changes
  useEffect(() => {
    isRecordingRef.current = isRecording;
  }, [isRecording]);
  
  useEffect(() => {
    isCapturingRef.current = isCapturing;
  }, [isCapturing]);
  
  // Cleanup on unmount only - stop recording and reset state
  useEffect(() => {
    return () => {
      // Veto any in-flight settle/TTS from this session (see speakSeqRef):
      // navigating away mid-settle must not send into a dead conversation.
      speakSeqRef.current += 1;
      // Use refs to get current values at cleanup time
      if (isRecordingRef.current) {
        stopTranscription();
      }
      if (isDesktopMode() && isCapturingRef.current) {
        stopCapture();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Empty deps - only runs on unmount

  const sendMessage = useCallback(async (text: string) => {
    await processUserMessage(text);
  }, [processUserMessage]);

  const saveVocabulary = useCallback(async (
    word: string, 
    translation: string, 
    context: string
  ) => {
    if (!currentDeck) {
      // The session view shows a deck picker ("Save new words to") — point
      // at it instead of leaving the chip click a dead end (2026-12-18).
      setError('No vocabulary deck selected — pick one under "Save new words to" above the chat.');
      return;
    }
    // Contained like everything else here: the chip click must not die as an
    // unhandled IndexedDB rejection — the banner is the only feedback these
    // buttons can give.
    try {
      await addItem(word, translation, context, 'conversation');
    } catch (err) {
      setError(`Failed to save "${word}" to flashcards: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [currentDeck, addItem]);

  // Live caption for the session UI: the CURRENT take's not-yet-submitted
  // transcript. Streaming partials update in place in transcriptMessages
  // (rAF-batched) and finals stay visible until stopRecording consumes them
  // (seenTranscriptIdsRef) — so the speaker sees words appear while talking
  // instead of a silent mic (2026-12-18 operator feedback). Prior takes'
  // entries are excluded so nothing echoes twice once submitted.
  const liveTranscript = transcriptMessages
    .filter((m) => !seenTranscriptIdsRef.current.has(m.id))
    .map((m) => m.text)
    .join(' ')
    .trim();

  return {
    isRecording,
    isProcessing,
    isSpeaking,
    currentSession,
    error,
    liveTranscript,
    decks,
    currentDeck,
    setCurrentDeck,
    createDeck,
    startSession,
    endSession,
    startRecording,
    stopRecording,
    sendMessage,
    saveVocabulary,
  };
}

function calculateAnalytics(messages: ConversationMessage[]): SessionAnalytics {
  const userMessages = messages.filter(m => m.role === 'user');
  const assistantMessages = messages.filter(m => m.role === 'assistant');
  
  const totalCorrections = assistantMessages.reduce(
    (sum, m) => sum + (m.corrections?.length || 0), 
    0
  );
  
  const totalVocabulary = assistantMessages.reduce(
    (sum, m) => sum + (m.vocabulary?.length || 0), 
    0
  );
  
  const averageLength = userMessages.length > 0
    ? userMessages.reduce((sum, m) => sum + m.content.length, 0) / userMessages.length
    : 0;
  
  // Calculate scores (simplified - would be more sophisticated in production)
  const grammarAccuracy = Math.max(0, 100 - (totalCorrections * 5));
  const vocabularyDiversity = Math.min(100, averageLength * 2);
  const fluencyScore = (grammarAccuracy + vocabularyDiversity) / 2;
  
  return {
    totalMessages: messages.length,
    userMessages: userMessages.length,
    averageResponseLength: Math.round(averageLength),
    correctionsCount: totalCorrections,
    vocabularyIntroduced: totalVocabulary,
    fluencyScore: Math.round(fluencyScore),
    grammarAccuracy: Math.round(grammarAccuracy),
    vocabularyDiversity: Math.round(vocabularyDiversity),
  };
}