'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { usePronunciationPractice } from '@/hooks/usePronunciationPractice';
import type { PronunciationWord, PronunciationAttempt } from '@/types/pronunciation';
import { HourglassIcon, MicIcon, SquareIcon, TargetIcon, VolumeIcon } from '@/components/icons';

// Sample words for different languages
const SAMPLE_WORDS: Record<string, string[]> = {
  en: ['hello', 'world', 'beautiful', 'knowledge', 'opportunity'],
  es: ['hola', 'mundo', 'hermoso', 'conocimiento', 'oportunidad'],
  fr: ['bonjour', 'monde', 'beau', 'connaissance', 'opportunité'],
  de: ['hallo', 'welt', 'schön', 'wissen', 'möglichkeit'],
  zh: ['你好', '世界', '美丽', '知识', '机会'],
  ja: ['こんにちは', '世界', '美しい', '知識', '機会'],
  ko: ['안녕하세요', '세계', '아름다운', '지식', '기회'],
};

export default function PronunciationPage() {
  const [language, setLanguage] = useState('en');
  const [customWords, setCustomWords] = useState('');
  const [isStarted, setIsStarted] = useState(false);
  
  const {
    isRecording,
    isPlaying,
    isAnalyzing,
    currentWord,
    session,
    error,
    xpEarned,
    startSession,
    endSession,
    playWord,
    playWordSlow,
    startRecording,
    stopRecording,
    nextWord,
    previousWord,
  } = usePronunciationPractice();

  const handleStartSession = useCallback(async () => {
    const words = customWords
      ? customWords.split(',').map(w => w.trim()).filter(w => w)
      : SAMPLE_WORDS[language] || SAMPLE_WORDS.en;
    
    await startSession(language, words);
    setIsStarted(true);
  }, [language, customWords, startSession]);

  const handleEndSession = useCallback(() => {
    const endedSession = endSession();
    setIsStarted(false);
    // Could show summary here
    console.log('Session ended:', endedSession);
  }, [endSession]);

  const handleRecordToggle = useCallback(async () => {
    if (isRecording) {
      await stopRecording();
    } else {
      await startRecording();
    }
  }, [isRecording, startRecording, stopRecording]);

  // Cleanup on UNMOUNT only. Depending on `session` made the cleanup run on
  // every attempt update, silently ending the active drill after the first
  // recorded word. Keep latest values in refs behind an empty-dep effect.
  const sessionRef = useRef(session);
  const endSessionRef = useRef(endSession);
  useEffect(() => {
    sessionRef.current = session;
    endSessionRef.current = endSession;
  });
  useEffect(() => {
    return () => {
      if (sessionRef.current) {
        endSessionRef.current();
      }
    };
  }, []);

  return (
    <div className="sn-page">
      <main className="sn-main sn-main-narrow">
        <div className="sn-rise mb-8">
          <p className="sn-kicker">SoulNotes · Speak Clearly</p>
          <h1 className="sn-title-lg mt-2">
            Pronunciation Practice
          </h1>
          <p className="sn-subtitle mt-1.5">
            Listen, repeat, and get instant feedback on each word.
          </p>
        </div>
        
        {error && (
          <div role="alert" className="sn-alert sn-alert-error mb-4">
            {error}
          </div>
        )}

        {!isStarted ? (
          // Setup screen
          <div className="sn-card sn-card-pad sn-rise space-y-5">
            <label className="sn-field text-sm font-medium text-[var(--sn-ink)]">
              Language
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="sn-input max-w-xs"
              >
                <option value="en">English</option>
                <option value="es">Spanish</option>
                <option value="fr">French</option>
                <option value="de">German</option>
                <option value="zh">Chinese</option>
                <option value="ja">Japanese</option>
                <option value="ko">Korean</option>
              </select>
            </label>

            <label className="sn-field text-sm font-medium text-[var(--sn-ink)]">
              Custom Words (optional, comma-separated)
              <textarea
                value={customWords}
                onChange={(e) => setCustomWords(e.target.value)}
                placeholder={SAMPLE_WORDS[language]?.join(', ') || 'Enter words to practice'}
                className="sn-input"
              />
              <span className="text-xs font-normal sn-faint">
                Leave empty to use sample words for {language}
              </span>
            </label>

            <button
              type="button"
              onClick={handleStartSession}
              className="sn-btn sn-btn-primary sn-btn-lg w-full sm:w-auto"
            >
              <TargetIcon size={18} />
              Start Practice
            </button>
          </div>
        ) : (
          // Practice screen
          <div className="sn-stagger space-y-5">
            {/* Progress */}
            <div className="sn-card p-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium text-[var(--sn-ink)]">
                  Word {session ? session.words.findIndex(w => w.word === currentWord?.word) + 1 : 0} of {session?.words.length || 0}
                </span>
                <span className="flex items-center gap-2">
                  {xpEarned > 0 && (
                    <span className="sn-chip sn-chip-ok">+{xpEarned} XP</span>
                  )}
                  <span className="sn-chip sn-chip-accent">
                    Score: {session?.overallScore || 0}%
                  </span>
                </span>
              </div>
              <div className="sn-progress">
                <div
                  className="sn-progress-fill"
                  style={{
                    width: session
                      ? `${((session.words.findIndex(w => w.word === currentWord?.word) + 1) / session.words.length) * 100}%`
                      : '0%',
                  }}
                />
              </div>
            </div>

            {/* Current word */}
            {currentWord && (
              <div className="sn-card sn-card-pad text-center">
                <h2 className="mb-2 text-5xl font-bold tracking-tight text-[var(--sn-ink)]">
                  {currentWord.word}
                </h2>
                {currentWord.ipa && (
                  <p className="mb-4 text-lg sn-muted">
                    /{currentWord.ipa}/
                  </p>
                )}

                {/* Controls */}
                <div className="mb-5 flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    onClick={playWord}
                    disabled={isPlaying || isRecording}
                    className="sn-btn sn-btn-primary"
                  >
                    {isPlaying ? 'Playing...' : (<><VolumeIcon size={16} /> Listen</>)}
                  </button>
                  <button
                    type="button"
                    onClick={playWordSlow}
                    disabled={isPlaying || isRecording}
                    className="sn-btn sn-btn-ghost"
                  >
                    <HourglassIcon size={16} />
                    Slow
                  </button>
                </div>

                {/* Recording */}
                <div className="mb-5">
                  <button
                    type="button"
                    onClick={handleRecordToggle}
                    disabled={isPlaying || isAnalyzing}
                    className={`sn-btn sn-btn-lg ${isRecording ? 'sn-btn-rec' : 'sn-btn-primary'}`}
                  >
                    {isRecording ? (<><SquareIcon size={14} /> Stop Recording</>) : (<><MicIcon size={16} /> Record</>)}
                  </button>
                  {isAnalyzing && (
                    <p className="mt-2 flex items-center justify-center gap-2 text-sm sn-muted">
                      <span className="sn-spinner sn-spinner-sm" aria-hidden="true" />
                      Analyzing pronunciation...
                    </p>
                  )}
                </div>

                {/* Last attempt feedback */}
                {currentWord.attempts.length > 0 && (
                  <AttemptFeedback attempt={currentWord.attempts[currentWord.attempts.length - 1]} />
                )}
              </div>
            )}

            {/* Navigation */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={previousWord}
                disabled={!session || session.words.findIndex(w => w.word === currentWord?.word) === 0}
                className="sn-btn sn-btn-ghost"
              >
                ← Previous
              </button>
              <button
                type="button"
                onClick={handleEndSession}
                className="sn-btn sn-btn-danger"
              >
                End Session
              </button>
              <button
                type="button"
                onClick={nextWord}
                disabled={!session || session.words.findIndex(w => w.word === currentWord?.word) === session.words.length - 1}
                className="sn-btn sn-btn-ghost"
              >
                Next →
              </button>
            </div>

            {/* Session summary */}
            {session && session.words.some(w => w.attempts.length > 0) && (
              <div className="sn-card sn-card-pad">
                <h3 className="sn-h2 mb-4">Session Progress</h3>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <div className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3 text-center">
                    <p className="text-2xl font-bold text-[var(--sn-warn)]">
                      {session.words.filter(w => w.mastered).length}
                    </p>
                    <p className="text-sm sn-muted">Mastered</p>
                  </div>
                  <div className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3 text-center">
                    <p className="text-2xl font-bold text-[var(--sn-ok)]">
                      {session.words.filter(w => w.attempts.length > 0).length}
                    </p>
                    <p className="text-sm sn-muted">Attempted</p>
                  </div>
                  <div className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3 text-center">
                    <p className="text-2xl font-bold text-[var(--sn-accent)]">
                      {session.words.reduce((sum, w) => sum + w.attempts.length, 0)}
                    </p>
                    <p className="text-sm sn-muted">Total Attempts</p>
                  </div>
                  <div className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-3 text-center">
                    <p className="text-2xl font-bold text-[var(--sn-accent-2)]">
                      {session.overallScore}%
                    </p>
                    <p className="text-sm sn-muted">Avg Score</p>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

function AttemptFeedback({ attempt }: { attempt: PronunciationAttempt }) {
  const score = attempt.score;
  const feedback = attempt.feedback;

  const getScoreColor = (score: number) => {
    if (score >= 80) return 'text-[var(--sn-ok)]';
    if (score >= 60) return 'text-[var(--sn-warn)]';
    return 'text-[var(--sn-danger)]';
  };

  return (
    <div className="sn-pop mt-4 rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-4 text-left">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-semibold text-[var(--sn-ink)]">Last Attempt</span>
        <span className={`text-xl font-bold ${getScoreColor(score)}`}>
          {score}%
        </span>
      </div>
      
      <div className="mb-3 grid grid-cols-3 gap-2 text-sm">
        <div className="rounded-xl bg-[var(--sn-surface)] p-2 text-center">
          <p className="font-medium sn-muted">Accuracy</p>
          <p className={`font-semibold ${getScoreColor(feedback.accuracy)}`}>{feedback.accuracy}%</p>
        </div>
        <div className="rounded-xl bg-[var(--sn-surface)] p-2 text-center">
          <p className="font-medium sn-muted">Fluency</p>
          <p className={`font-semibold ${getScoreColor(feedback.fluency)}`}>{feedback.fluency}%</p>
        </div>
        <div className="rounded-xl bg-[var(--sn-surface)] p-2 text-center">
          <p className="font-medium sn-muted">Completeness</p>
          <p className={`font-semibold ${getScoreColor(feedback.completeness)}`}>{feedback.completeness}%</p>
        </div>
      </div>

      {feedback.issues.length > 0 && (
        <div className="mb-3">
          <p className="mb-1 text-sm font-medium text-[var(--sn-ink)]">Issues:</p>
          <ul className="list-inside list-disc text-sm sn-muted">
            {feedback.issues.map((issue, i) => (
              <li key={i}>
                {issue.type}: expected {String.fromCharCode(34)}{issue.expected}{String.fromCharCode(34)} but got {String.fromCharCode(34)}{issue.actual}{String.fromCharCode(34)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {feedback.suggestions.length > 0 && (
        <div>
          <p className="mb-1 text-sm font-medium text-[var(--sn-ink)]">Suggestions:</p>
          <ul className="list-inside list-disc text-sm sn-muted">
            {feedback.suggestions.map((suggestion, i) => (
              <li key={i}>{suggestion}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
