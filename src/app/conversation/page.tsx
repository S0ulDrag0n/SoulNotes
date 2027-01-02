'use client';

import { useState, useEffect } from 'react';
import { ScenarioSelector } from '@/components/ScenarioSelector';
import { ConversationSession } from '@/components/ConversationSession';
import { SessionSummary } from '@/components/SessionSummary';
import { AudioDeviceSelector } from '@/components/AudioDeviceSelector';
import { useConversation } from '@/hooks/useConversation';
import { useAudioDevices } from '@/hooks/useAudioDevices';
import { useConversationState } from '@/stores/conversationStore';
import { useIsDesktopMode } from '@/hooks/useIsDesktopMode';
import { useConversationHistory } from '@/hooks/useConversationHistory';
import { ConversationHistoryPanel } from '@/components/ConversationHistoryPanel';
import type { ConversationScenario, DifficultyLevel, ConversationSession as ConversationSessionType } from '@/types/conversation';

export default function ConversationPage() {
  const isDesktop = useIsDesktopMode();
  
  // Get audio devices for desktop mode
  const { micDevices, refreshDevices: refreshAudioDevices, isRefreshing: isRefreshingDevices } =
    useAudioDevices();
  const { selectedMicDevice, setMicDevice } = useConversationState();
  
  const {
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
  } = useConversation();
  
  const [showSummary, setShowSummary] = useState(false);
  const [sessionResult, setSessionResult] = useState<ConversationSessionType | null>(null);
  const {
    sessions: historySessions,
    isLoading: historyLoading,
    refresh: refreshHistory,
    remove: removeHistorySession,
    clear: clearHistory,
  } = useConversationHistory();

  // Reset recording state on unmount to prevent stale state
  // Note: useConversation hook handles stopping transcription and Tauri audio capture
  useEffect(() => {
    return () => {
      // The useConversation hook's cleanup will handle stopping audio
      // This is just for any additional page-level cleanup if needed
    };
  }, []);

  const handleStartSession = (language: string, scenario: ConversationScenario, difficulty: DifficultyLevel) => {
    startSession(language, scenario, difficulty);
  };

  const handleEndSession = async () => {
    try {
      const result = await endSession();
      setSessionResult(result);
      setShowSummary(true);
      void refreshHistory();
    } catch (err) {
      console.error('Failed to end session:', err);
    }
  };

  const handleHistoryDelete = async (id: string) => {
    try {
      await removeHistorySession(id);
    } catch (err) {
      console.error('Failed to delete conversation history:', err);
    }
  };

  const handleHistoryClearAll = async () => {
    try {
      await clearHistory();
    } catch (err) {
      console.error('Failed to clear conversation history:', err);
    }
  };

  const handleCloseSummary = () => {
    setShowSummary(false);
    setSessionResult(null);
  };

  const handleStartRecording = async () => {
    // Pass the selected mic device in desktop mode
    await startRecording(selectedMicDevice || undefined);
  };

  return (
    <div className="sn-page">
      <main className="sn-main sn-main-md">
        <div className="sn-rise mb-6">
          <p className="sn-kicker">SoulNotes · Speak</p>
          <h1 className="sn-title-lg mt-2">
            AI Conversation Partner
          </h1>
          <p className="sn-subtitle mt-1.5">
            Practice speaking with an AI that adapts to your level
          </p>
        </div>

        {error && (
          <div role="alert" className="sn-alert sn-alert-error mb-4">
            {error}
          </div>
        )}

        {!currentSession ? (
          <>
            <ScenarioSelector onStart={handleStartSession} />
            <section className="sn-rise mt-6">
              <ConversationHistoryPanel
                sessions={historySessions}
                isLoading={historyLoading}
                isDisabled={isRecording}
                onDelete={handleHistoryDelete}
                onClearAll={handleHistoryClearAll}
              />
            </section>
          </>
        ) : (
          <>
            {/* Audio Device Selector - Only in desktop mode */}
            {isDesktop && (
              <div className="sn-card mb-4 p-4">
                <AudioDeviceSelector
                  isDesktop={isDesktop}
                  micDevices={micDevices}
                  systemDevices={[]}
                  selectedMicDevice={selectedMicDevice ?? ''}
                  selectedSystemDevice=""
                  captureMode="microphone"
                  onMicDeviceChange={setMicDevice}
                  onSystemDeviceChange={() => {}}
                  onCaptureModeChange={() => {}}
                  microphoneOnly={true}
                  onRefreshDevices={() => void refreshAudioDevices()}
                  isRefreshing={isRefreshingDevices}
                />
              </div>
            )}
            
            <ConversationSession
              session={currentSession}
              isRecording={isRecording}
              isProcessing={isProcessing}
              isSpeaking={isSpeaking}
              liveTranscript={liveTranscript}
              decks={decks}
              currentDeck={currentDeck}
              onSelectDeck={setCurrentDeck}
              onCreateDeck={createDeck}
              sourceLanguage={currentSession.language}
              targetLanguage="en"
              onStartRecording={handleStartRecording}
              onStopRecording={stopRecording}
              onSendMessage={sendMessage}
              onEndSession={handleEndSession}
              onSaveVocabulary={saveVocabulary}
            />
          </>
        )}

        {showSummary && sessionResult && (
          <SessionSummary
            session={sessionResult}
            onClose={handleCloseSummary}
          />
        )}
      </main>
    </div>
  );
}
