// Hook for Tauri audio capture in desktop mode

import { useState, useRef, useCallback, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { downsampleBuffer } from '@/utils/audio';
import { REALTIME_AUDIO } from '@/lib/constants';
import type { CaptureMode } from '@/lib/types';

export type { CaptureMode };

export interface AudioChunkEvent {
  /** Base64-encoded little-endian f32 PCM bytes (batched ~50ms in Rust). */
  data: string;
  sample_rate: number;
  channels: number;
  source: string;
}

function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface UseTauriAudioCaptureReturn {
  isCapturing: boolean;
  startCapture: (
    captureMode: CaptureMode,
    micDevice?: string,
    systemDevice?: string
  ) => Promise<void>;
  stopCapture: () => Promise<void>;
  onAudioChunk: ((chunk: Int16Array, sampleRate: number, source: string) => void) | null;
  setOnAudioChunk: (callback: ((chunk: Int16Array, sampleRate: number, source: string) => void) | null) => void;
}

/** Downmix interleaved f32 frames to mono by averaging all channels. */
function downmixToMono(samples: Float32Array, channels: number): Float32Array {
  if (channels <= 1) return samples;
  const frames = Math.floor(samples.length / channels);
  const mono = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    let sum = 0;
    const base = frame * channels;
    for (let channel = 0; channel < channels; channel++) {
      sum += samples[base + channel];
    }
    mono[frame] = sum / channels;
  }
  return mono;
}

// ---------------------------------------------------------------------
// Tauri Audio Capture Hook
// ---------------------------------------------------------------------
export function useTauriAudioCapture(): UseTauriAudioCaptureReturn {
  const [isCapturing, setIsCapturing] = useState(false);
  // Use a ref to track isCapturing to avoid stale closure issues in callbacks
  const isCapturingRef = useRef(false);
  const onAudioChunkRef = useRef<((chunk: Int16Array, sampleRate: number, source: string) => void) | null>(null);
  const unlistenRef = useRef<UnlistenFn | null>(null);
  const unlistenErrorRef = useRef<UnlistenFn | null>(null);
  const isStartingRef = useRef(false);
  const isStoppingRef = useRef(false);

  // Audio buffers per source to accumulate chunks before sending (match web audio buffer size)
  // In dual mode, we need separate buffers for mic and system audio
  const audioBuffersRef = useRef<Map<string, { chunks: Int16Array[]; sampleCount: number }>>(new Map());
  // Desktop capture chunks arrive in ~50ms Rust batches. Keep the JS-side
  // coalescing small (1024 samples ≈ 43ms at 24kHz) so VAD/live partials react
  // quickly instead of waiting for the web ScriptProcessor's 170ms buffer.
  const TARGET_BUFFER_SIZE = Math.min(REALTIME_AUDIO.processorBufferSize, 1024);

  // ---------------------------------------------------------------------
  // Set audio chunk callback
  // ---------------------------------------------------------------------
  const setOnAudioChunk = useCallback((callback: ((chunk: Int16Array, sampleRate: number, source: string) => void) | null) => {
    onAudioChunkRef.current = callback;
  }, []);

  // ---------------------------------------------------------------------
  // Start audio capture
  // ---------------------------------------------------------------------
  const startCapture = useCallback(async (
    captureMode: CaptureMode,
    micDevice?: string,
    systemDevice?: string
  ): Promise<void> => {
    // Serialize starts: a second call while listeners are still being
    // registered would stack listeners and issue overlapping Rust starts.
    if (isStartingRef.current) return;

    // If already capturing, stop first to restart with new parameters
    if (isCapturingRef.current) {
      try {
        await invoke('stop_audio_capture');
      } catch {
        // Continue even if stop fails
      }
      audioBuffersRef.current.clear();
      if (unlistenRef.current) {
        unlistenRef.current();
        unlistenRef.current = null;
      }
      if (unlistenErrorRef.current) {
        unlistenErrorRef.current();
        unlistenErrorRef.current = null;
      }
      setIsCapturing(false);
      isCapturingRef.current = false;
    }

    isStartingRef.current = true;

    try {
      // Set up event listener for audio chunks before starting capture
      unlistenRef.current = await listen<AudioChunkEvent>('audio-chunk', (event) => {
        const { data, sample_rate, source } = event.payload;

        if (!onAudioChunkRef.current) {
          return;
        }

        // The data is base64 of little-endian f32 sample bytes.
        if (typeof data !== 'string' || !data) {
          return;
        }
        let byteData: Uint8Array;
        try {
          byteData = decodeBase64(data);
        } catch {
          return;
        }
        if (byteData.byteLength < 4 || byteData.byteLength % 4 !== 0) {
          return;
        }
        const f32Data = new Float32Array(
          byteData.buffer,
          byteData.byteOffset,
          byteData.byteLength / 4
        );

        const channels = Math.max(1, Math.floor(event.payload.channels) || 1);
        const monoData = downmixToMono(f32Data, channels);

        // Resample from native sample rate to 24kHz (pipeline convention).
        const targetSampleRate = REALTIME_AUDIO.sampleRate; // 24000
        const resampledData = sample_rate && sample_rate !== targetSampleRate
          ? downsampleBuffer(monoData, sample_rate, targetSampleRate)
          : monoData;

        // Convert f32 to i16 (same as web audio does)
        const i16Data = new Int16Array(resampledData.length);
        for (let i = 0; i < resampledData.length; i++) {
          const sample = Math.max(-1, Math.min(1, resampledData[i]));
          i16Data[i] = sample < 0 ? sample * 0x8000 : sample * 0x7FFF;
        }

        // Buffer per source to match web audio buffer size (4096 samples).
        let bufferState = audioBuffersRef.current.get(source);
        if (!bufferState) {
          bufferState = { chunks: [], sampleCount: 0 };
          audioBuffersRef.current.set(source, bufferState);
        }
        bufferState.chunks.push(i16Data);
        bufferState.sampleCount += i16Data.length;

        if (bufferState.sampleCount >= TARGET_BUFFER_SIZE) {
          const combined = new Int16Array(bufferState.sampleCount);
          let offset = 0;
          for (const chunk of bufferState.chunks) {
            combined.set(chunk, offset);
            offset += chunk.length;
          }
          bufferState.chunks = [];
          bufferState.sampleCount = 0;
          onAudioChunkRef.current(combined, targetSampleRate, source);
        }
      });

      // Also listen for audio errors. Stored into the ref immediately so a
      // failing invoke below cannot leave the listener subscribed forever.
      const unlistenError = await listen<string>('audio-error', (event) => {
        console.error('[TauriAudio] Audio error:', event.payload);
      });
      unlistenErrorRef.current = unlistenError;

      // Start the appropriate capture based on mode
      if (captureMode === 'dual') {
        await invoke('start_dual_audio_capture', {
          micDevice: micDevice || null,
          systemDevice: systemDevice || null,
        });
      } else if (captureMode === 'system') {
        await invoke('start_audio_capture', {
          deviceName: systemDevice || null,
          isSystemAudio: true,
        });
      } else {
        await invoke('start_audio_capture', {
          deviceName: micDevice || null,
          isSystemAudio: false,
        });
      }

      setIsCapturing(true);
      isCapturingRef.current = true;
    } catch (error) {
      // Clean up BOTH event listeners on failure (no listener leaks).
      if (unlistenRef.current) {
        unlistenRef.current();
        unlistenRef.current = null;
      }
      if (unlistenErrorRef.current) {
        unlistenErrorRef.current();
        unlistenErrorRef.current = null;
      }
      audioBuffersRef.current.clear();
      throw error;
    } finally {
      isStartingRef.current = false;
    }
  }, []);

  // ---------------------------------------------------------------------
  // Stop audio capture
  // ---------------------------------------------------------------------
  const stopCapture = useCallback(async (): Promise<void> => {
    // Prevent double-stops
    if (isStoppingRef.current || !isCapturingRef.current) {
      return;
    }

    isStoppingRef.current = true;

    try {
      await invoke('stop_audio_capture');
    } catch (error) {
      console.error('[TauriAudio] Stop error:', error);
      // Continue with cleanup even if stop fails
    }

    audioBuffersRef.current.clear();

    if (unlistenRef.current) {
      try {
        unlistenRef.current();
      } catch {
        // Ignore cleanup errors
      }
      unlistenRef.current = null;
    }
    if (unlistenErrorRef.current) {
      try {
        unlistenErrorRef.current();
      } catch {
        // Ignore cleanup errors
      }
      unlistenErrorRef.current = null;
    }

    setIsCapturing(false);
    isCapturingRef.current = false;
    isStoppingRef.current = false;
  }, []);

  // ---------------------------------------------------------------------
  // Cleanup on unmount
  // ---------------------------------------------------------------------
  useEffect(() => {
    return () => {
      if (unlistenRef.current) {
        unlistenRef.current();
        unlistenRef.current = null;
      }
      if (unlistenErrorRef.current) {
        unlistenErrorRef.current();
        unlistenErrorRef.current = null;
      }
    };
  }, []);

  return {
    isCapturing,
    startCapture,
    stopCapture,
    onAudioChunk: onAudioChunkRef.current,
    setOnAudioChunk,
  };
}
