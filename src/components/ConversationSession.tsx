// src/components/ConversationSession.tsx

'use client';

import { useState, useRef, useEffect } from 'react';
import { SCENARIO_CONFIGS } from '@/types/conversation';
import type { ConversationSession, ConversationMessage } from '@/types/conversation';
import type { LanguageDeck } from '@/types/vocabulary';
import { SelectableText } from '@/components/SelectableText';
import { LanguageDeckSelector } from '@/components/LanguageDeckSelector';
import { MessageIcon, MicIcon, ScenarioIcon, SquareIcon, VolumeIcon } from '@/components/icons';

interface ConversationSessionProps {
  session: ConversationSession;
  isRecording: boolean;
  isProcessing: boolean;
  isSpeaking: boolean;
  /** Live caption of the in-progress take (streaming partial + pending finals). */
  liveTranscript?: string;
  /** Deck picker for the vocabulary chips in AI replies. */
  decks: LanguageDeck[];
  currentDeck: LanguageDeck | null;
  onSelectDeck: (deck: LanguageDeck) => void;
  onCreateDeck: (language: string, name: string) => Promise<LanguageDeck>;
  sourceLanguage: string;
  targetLanguage: string;
  onStartRecording: (micDevice?: string) => Promise<void>;
  onStopRecording: () => Promise<void>;
  onSendMessage: (text: string) => Promise<void>;
  onEndSession: () => void;
  onSaveVocabulary: (word: string, translation: string, context: string) => Promise<void>;
  onAddToFlashcards?: () => void;
}

export function ConversationSession({
  session,
  isRecording,
  isProcessing,
  isSpeaking,
  liveTranscript,
  decks,
  currentDeck,
  onSelectDeck,
  onCreateDeck,
  sourceLanguage,
  targetLanguage,
  onStartRecording,
  onStopRecording,
  onSendMessage,
  onEndSession,
  onSaveVocabulary,
  onAddToFlashcards,
}: ConversationSessionProps) {
  const [textInput, setTextInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  
  // Auto-scroll to bottom (also as the live caption grows while speaking)
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session.messages, liveTranscript]);

  const handleSendText = () => {
    if (textInput.trim()) {
      onSendMessage(textInput);
      setTextInput('');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendText();
    }
  };

  const scenarioConfig = SCENARIO_CONFIGS[session.scenario];

  return (
    <div className="sn-stagger flex flex-col gap-4">
      {/* Session Info */}
      <div className="sn-card flex items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--sn-accent-bg)] text-[var(--sn-accent)]"
          >
            <ScenarioIcon id={session.scenario} size={22} />
          </span>
          <div>
            <p className="font-semibold text-[var(--sn-ink)]">
              {scenarioConfig?.name || session.scenario.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())}
            </p>
            <p className="text-sm sn-muted">
              {session.language.toUpperCase()} • {session.difficulty}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onEndSession}
          className="sn-btn sn-btn-danger sn-btn-sm"
        >
          End Session
        </button>
      </div>

      {/* Deck picker for vocabulary chips: the "+" chips in AI replies save
          into THIS deck. It had no UI in the session view, so a profile with
          no deck selected hit a dead end on every chip (2026-12-18). */}
      <div className="sn-card flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <span className="text-sm sn-muted">
          Save new words to:
        </span>
        <LanguageDeckSelector
          decks={decks}
          currentDeck={currentDeck}
          onSelect={onSelectDeck}
          onCreate={onCreateDeck}
        />
      </div>

      {/* Messages */}
      <div className="sn-card sn-scroll flex h-[400px] flex-col overflow-y-auto">
        {session.messages.length === 0 && !liveTranscript ? (
          <div className="flex h-full items-center justify-center">
            <div className="text-center">
              <div className="sn-float mb-3 flex justify-center text-[var(--sn-faint)]" aria-hidden="true">
                <MessageIcon size={40} />
              </div>
              <p className="text-center sn-muted">
                Tap Speak to answer by voice, or type a message below
              </p>
            </div>
          </div>
        ) : (
          <>
            {session.messages.length > 0 && (
              <SelectableText
                sourceLanguage={sourceLanguage}
                targetLanguage={targetLanguage}
                source="conversation"
                onAddToFlashcards={onAddToFlashcards}
              >
                <div className="space-y-4">
                  {session.messages.map((message) => (
                    <MessageBubble
                      key={message.id}
                      message={message}
                      onSaveVocabulary={onSaveVocabulary}
                    />
                  ))}
                </div>
              </SelectableText>
            )}

            {/* Live caption: what the mic is hearing RIGHT NOW (the streaming
                partial updates in place), then the pending final until it is
                submitted. Without this the mic looked dead while talking
                (2026-12-18 feedback). */}
            {liveTranscript && (
              <div className="mt-4 flex justify-end" data-testid="live-transcript">
                <div className="sn-pop max-w-[80%] rounded-2xl border border-dashed border-[var(--sn-accent)] bg-[var(--sn-accent-bg)] px-4 py-3 text-[var(--sn-ink)]">
                  <p className="whitespace-pre-wrap">{liveTranscript}</p>
                  <p className="mt-1 flex items-center gap-1.5 text-xs sn-muted">
                    {isRecording && <span className="sn-live-dot" aria-hidden="true" />}
                    {isRecording ? 'Listening…' : 'Sending…'}
                  </p>
                </div>
              </div>
            )}
          </>
        )}
        <div ref={messagesEndRef} />
        
        {isProcessing && (
          <div className="mt-4 flex items-center gap-2 sn-muted">
            <div className="h-2 w-2 animate-pulse rounded-full bg-[var(--sn-accent-2)]" />
            <span className="text-sm">AI is thinking...</span>
          </div>
        )}
        
        {isSpeaking && (
          <div className="mt-4 flex items-center gap-2 sn-muted">
            <VolumeIcon size={15} className="text-[var(--sn-accent-2)]" />
            <span className="text-sm">Speaking...</span>
          </div>
        )}
      </div>

      {/* Input Area */}
      <div>
        <div className="flex gap-2 sm:gap-3">
          <button
            type="button"
            onClick={() => isRecording ? onStopRecording() : onStartRecording()}
            disabled={isProcessing || isSpeaking}
            aria-label={isRecording ? 'Stop recording and send your reply' : 'Start recording your reply'}
            aria-pressed={isRecording}
            title={isRecording ? 'Stop recording and send' : 'Speak your reply'}
            className={`sn-btn h-12 shrink-0 px-3 sm:px-4 ${isRecording ? 'sn-btn-rec' : 'sn-btn-primary'}`}
          >
            <span aria-hidden="true" className="flex items-center">
              {isRecording ? <SquareIcon size={14} /> : <MicIcon size={16} />}
            </span>
            <span>{isRecording ? 'Stop & send' : 'Speak'}</span>
          </button>
          
          <div className="flex min-w-0 flex-1 gap-2">
            <input
              type="text"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Type your message..."
              disabled={isProcessing || isSpeaking}
              className="sn-input h-12 min-w-0 flex-1 px-3 sm:px-4"
            />
            <button
              type="button"
              onClick={handleSendText}
              disabled={!textInput.trim() || isProcessing || isSpeaking}
              className="sn-btn sn-btn-primary h-12 shrink-0 px-4 sm:px-6"
            >
              Send
            </button>
          </div>
        </div>

        {/* Voice-flow hint: the mic is the primary input, so its state and
            what to do next must be visible without hovering a tooltip. */}
        <p
          role="status"
          aria-live="polite"
          className={`mt-2 text-xs ${isRecording ? 'sn-status-rec font-medium' : 'sn-faint'}`}
        >
          {isRecording
            ? '● Recording… speak now, then tap Stop & send.'
            : isProcessing
              ? 'AI is thinking…'
              : isSpeaking
                ? 'The AI is speaking… the mic unlocks when it finishes.'
                : 'Tap Speak and say your reply, then tap Stop & send. Or type below and press Enter.'}
        </p>
      </div>
    </div>
  );
}

function MessageBubble({ 
  message, 
  onSaveVocabulary 
}: { 
  message: ConversationMessage;
  onSaveVocabulary: (word: string, translation: string, context: string) => Promise<void>;
}) {
  const isUser = message.role === 'user';
  
  return (
    <div className={`sn-pop flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[80%] rounded-2xl px-4 py-3 shadow-sm ${
        isUser
          ? 'sn-bg-grad text-[var(--sn-accent-ink)]'
          : 'border border-[var(--sn-border)] bg-[var(--sn-surface-2)] text-[var(--sn-ink)]'
      }`}>
        <p className="whitespace-pre-wrap">{message.content}</p>
        
        {/* Corrections */}
        {message.corrections && message.corrections.length > 0 && (
          <div className="mt-2 space-y-1 border-t border-current/15 pt-2">
            {message.corrections.map((correction, i) => (
              <div key={i} className="text-xs">
                <span className="line-through opacity-60">{correction.original}</span>
                <span className="mx-1">→</span>
                <span className={`font-medium ${isUser ? '' : 'text-[var(--sn-ok)]'}`}>
                  {correction.corrected}
                </span>
                <p className="mt-0.5 opacity-70">{correction.explanation}</p>
              </div>
            ))}
          </div>
        )}
        
        {/* Vocabulary */}
        {message.vocabulary && message.vocabulary.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1 border-t border-current/15 pt-2">
            {message.vocabulary.map((vocab, i) => (
              <button
                key={i}
                type="button"
                onClick={() => onSaveVocabulary(vocab.word, vocab.translation, vocab.context)}
                className={`sn-chip cursor-pointer transition hover:-translate-y-px ${isUser ? 'border-white/30 bg-white/15 text-[var(--sn-accent-ink)]' : 'sn-chip-accent'}`}
              >
                {vocab.word} - {vocab.translation} +
              </button>
            ))}
          </div>
        )}
        
        <p className="mt-1 text-xs opacity-50">
          {new Date(message.timestamp).toLocaleTimeString()}
        </p>
      </div>
    </div>
  );
}
