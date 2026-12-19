// Hook driving uploaded audio/video file transcription.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  decodeAudioFileToPcm16,
  isSupportedAudioFile,
  MAX_FILE_BYTES,
  transcribePcm16Chunks,
} from '@/lib/stt/file-transcription';
import { generateMessageId } from '@/utils/text';
import type { TranscriptMessage } from './useRealtimeTranscription';

export interface TranscribeFileOptions {
  baseUrl: string;
  model: string;
  language?: string;
  apiToken?: string;
}

export function useFileTranscription() {
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const clearError = useCallback(() => setError(null), []);

  const transcribe = useCallback(
    async (file: File, options: TranscribeFileOptions): Promise<TranscriptMessage[] | null> => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setIsTranscribing(true);
      setError(null);
      setProgress('Decoding audio…');
      const startedAt = Date.now();

      try {
        if (!isSupportedAudioFile(file)) {
          throw new Error(
            'Unsupported file type. Upload an audio or video file (WAV, MP3, M4A, OGG, FLAC, MP4, WebM).',
          );
        }
        if (file.size > MAX_FILE_BYTES) {
          throw new Error('File is too large. The limit is 100 MB.');
        }

        const pcm16 = await decodeAudioFileToPcm16(file);
        if (controller.signal.aborted) return null;
        setProgress('Transcribing audio…');

        const chunks = await transcribePcm16Chunks(pcm16, {
          ...options,
          signal: controller.signal,
          onProgress: (completed, total) =>
            setProgress(`Transcribing part ${completed} of ${total}…`),
        });
        if (controller.signal.aborted) return null;

        const messages: TranscriptMessage[] = chunks
          .filter((chunk) => chunk.text.trim())
          .map((chunk) => ({
            id: `file-${generateMessageId()}`,
            text: chunk.text.trim(),
            timestamp: new Date(startedAt + Math.round(chunk.startSeconds * 1000)),
            source: 'file',
            isStreaming: false,
          }));

        if (messages.length === 0) {
          throw new Error('No speech was detected in this file.');
        }
        return messages;
      } catch (err) {
        if (controller.signal.aborted) return null;
        setError(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsTranscribing(false);
          setProgress(null);
        }
      }
    },
    [],
  );

  useEffect(() => {
    return () => {
      const controller = abortRef.current;
      abortRef.current = null;
      controller?.abort();
    };
  }, []);

  return { isTranscribing, progress, error, clearError, transcribe };
}
