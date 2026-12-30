// Desktop multi-source transcription wrapper: keeps mic and system audio in
// separate pipelines (separate VAD + STT connection) so overlapping speech is
// never mixed, tags each transcript message with its source, and merges them
// chronologically. The transport layer's global STT lease queues the two
// sources' requests so only one hits audio.cpp at a time.

import { useCallback, useMemo, useState } from 'react';
import {
  useRealtimeTranscription,
  type TranscriptMessage,
  type TranscriptSource,
  type UseRealtimeTranscriptionOptions,
} from './useRealtimeTranscription';
import { VadService } from '@/lib/vad-service';
import type { CaptureMode } from '@/lib/types';

export interface UseMultiSourceTranscriptionOptions
  extends Omit<UseRealtimeTranscriptionOptions, 'useExternalAudio' | 'source' | 'vadService'> {
  isDesktop: boolean;
}

export function useMultiSourceTranscription(options: UseMultiSourceTranscriptionOptions) {
  const { isDesktop, ...common } = options;
  // Two independent VAD instances (Silero sessions are not reentrant). On web
  // only the mic pipeline runs and keeps using the shared singleton via the
  // hook default — no extra model/session is created.
  const [vads] = useState(() =>
    isDesktop ? { mic: new VadService(), system: new VadService() } : null,
  );
  // Imported transcript (uploaded file / loaded history session). Live hooks
  // own the live transcript; this override lets non-live content reuse the
  // exact same panels, translation, and summarization pipeline.
  const [importedMessages, setImportedMessages] = useState<TranscriptMessage[] | null>(null);

  const mic = useRealtimeTranscription({
    ...common,
    useExternalAudio: isDesktop,
    ...(isDesktop && vads ? { source: 'mic' as const, vadService: vads.mic } : {}),
  });

  const system = useRealtimeTranscription({
    ...common,
    // On desktop both sources are native capture (external audio) pipelines.
    useExternalAudio: true,
    ...(isDesktop && vads ? { source: 'system' as const, vadService: vads.system } : {}),
  });

  const startTranscription = useCallback(
    async (mode: CaptureMode = 'microphone') => {
      setImportedMessages(null);
      const wantMic = !isDesktop || mode === 'microphone' || mode === 'dual';
      const wantSystem = isDesktop && (mode === 'system' || mode === 'dual');
      const tasks: Promise<void>[] = [];
      if (wantMic) tasks.push(mic.startTranscription());
      if (wantSystem) tasks.push(system.startTranscription());
      await Promise.all(tasks);
    },
    [isDesktop, mic.startTranscription, system.startTranscription],
  );

  const stopTranscription = useCallback(() => {
    mic.stopTranscription();
    if (isDesktop) system.stopTranscription();
  }, [isDesktop, mic.stopTranscription, system.stopTranscription]);

  const clearTranscript = useCallback(() => {
    setImportedMessages(null);
    mic.clearTranscript();
    if (isDesktop) system.clearTranscript();
  }, [isDesktop, mic.clearTranscript, system.clearTranscript]);

  const importTranscript = useCallback(
    (messages: TranscriptMessage[]) => {
      const normalized = messages.map((m) => ({
        ...m,
        timestamp: m.timestamp instanceof Date ? m.timestamp : new Date(m.timestamp),
        isStreaming: false,
      }));
      mic.clearTranscript();
      if (isDesktop) system.clearTranscript();
      setImportedMessages(normalized);
    },
    [isDesktop, mic.clearTranscript, system.clearTranscript],
  );

  // Workspace edits (text corrections, speaker reassignment, merges, deletes)
  // replace the displayed transcript through the same imported override that
  // uploads and loaded history use.
  const setTranscriptMessages = useCallback(
    (messages: TranscriptMessage[]) => {
      const normalized = messages.map((m) => ({
        ...m,
        timestamp: m.timestamp instanceof Date ? m.timestamp : new Date(m.timestamp),
        isStreaming: false,
      }));
      mic.clearTranscript();
      if (isDesktop) system.clearTranscript();
      setImportedMessages(normalized);
    },
    [isDesktop, mic.clearTranscript, system.clearTranscript],
  );

  const warmConnection = useCallback(() => {
    mic.warmConnection();
    if (isDesktop) system.warmConnection();
  }, [isDesktop, mic.warmConnection, system.warmConnection]);

  const sendAudioData = useCallback(
    (pcm16: Int16Array, source: TranscriptSource = 'mic') => {
      if (source === 'system' && isDesktop) {
        void system.sendAudioData(pcm16);
      } else {
        void mic.sendAudioData(pcm16);
      }
    },
    [isDesktop, mic.sendAudioData, system.sendAudioData],
  );

  const transcriptMessages = useMemo<TranscriptMessage[]>(() => {
    if (importedMessages) return importedMessages;
    if (!isDesktop) return mic.transcriptMessages;
    const merged = [...mic.transcriptMessages, ...system.transcriptMessages];
    return merged.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  }, [importedMessages, isDesktop, mic.transcriptMessages, system.transcriptMessages]);

  // Finalized transcript text only (streaming partials excluded, like the
  // single-source hook's transcript string) for translation/summarization.
  const transcript = useMemo(
    () =>
      transcriptMessages
        .filter((m) => !m.isStreaming)
        .map((m) => m.text)
        .join(' '),
    [transcriptMessages],
  );

  const isTranscribing = mic.isTranscribing || (isDesktop && system.isTranscribing);
  const isRealtime = mic.isRealtime || (isDesktop && system.isRealtime);
  const sttDegraded = mic.sttDegraded || (isDesktop && system.sttDegraded);
  const sttLastError = mic.sttLastError ?? (isDesktop ? system.sttLastError : null);
  const sttOnFallback = mic.sttOnFallback || (isDesktop && system.sttOnFallback);

  return {
    isRealtime,
    isTranscribing,
    transcript,
    transcriptMessages,
    startTranscription,
    stopTranscription,
    sendAudioData,
    clearTranscript,
    importTranscript,
    setTranscriptMessages,
    warmConnection,
    sttDegraded,
    sttLastError,
    sttOnFallback,
  };
}
