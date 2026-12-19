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

type ChunkCallback = (chunk: Int16Array, sampleRate: number, source: string) => void;
type ChunkCallbackRef = { current: ChunkCallback | null };

interface SampleBuffer {
  chunks: Int16Array[];
  sampleCount: number;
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

/** Remove exactly `count` samples from the front of a per-source buffer. */
function takeSamples(buffer: SampleBuffer, count: number): Int16Array | null {
  if (count <= 0 || buffer.sampleCount < count) return null;
  const out = new Int16Array(count);
  let written = 0;
  while (written < count && buffer.chunks.length > 0) {
    const chunk = buffer.chunks[0];
    const need = count - written;
    if (chunk.length <= need) {
      out.set(chunk, written);
      written += chunk.length;
      buffer.chunks.shift();
    } else {
      out.set(chunk.subarray(0, need), written);
      buffer.chunks[0] = chunk.subarray(need);
      written += need;
    }
  }
  buffer.sampleCount -= count;
  return out;
}

export interface DualSelectState {
  /** Slow-adapting microphone noise floor (int16 RMS). */
  micNoiseFloor: number;
  /** Timestamp until which mic priority stays engaged after speech. */
  micActiveUntil: number;
}

export function createDualSelectState(): DualSelectState {
  return { micNoiseFloor: 80, micActiveUntil: 0 };
}

/** RMS of an int16 chunk (0..32768). */
export function chunkRms(samples: Int16Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i] || 0;
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / samples.length);
}

/** Speech priority hangover: keep mic active across short word/pause gaps. */
export const MIC_HANGOVER_MS = 500;

/**
 * Clean source selector for dual capture. Mixing overlapping speech + speaker
 * echo in one mono stream garbles ASR, so choose the clean source per chunk:
 *   - mic has local speech (above adaptive noise floor) → send mic only
 *   - otherwise → send system audio only
 * Mic keeps priority for 500ms after speech ends so speaker audio doesn't leak
 * into short gaps between words.
 */
export function selectDualChunk(
  mic: Int16Array,
  system: Int16Array,
  state: DualSelectState,
  now: number,
): { chunk: Int16Array; source: 'mic' | 'system' } {
  const micRms = chunkRms(mic);

  // Slowly adapt the mic noise floor so constant room/speaker bleed doesn't
  // latch mic priority forever; speech spikes still clear the threshold.
  const adaptingFast = micRms < Math.max(600, state.micNoiseFloor * 3);
  const alpha = adaptingFast ? 0.04 : 0.002;
  state.micNoiseFloor = Math.max(
    20,
    Math.min(1200, state.micNoiseFloor * (1 - alpha) + micRms * alpha),
  );

  const speechThreshold = Math.max(220, state.micNoiseFloor * 2.2);
  if (micRms >= speechThreshold) {
    state.micActiveUntil = now + MIC_HANGOVER_MS;
  }
  if (now < state.micActiveUntil) {
    return { chunk: mic, source: 'mic' };
  }
  // No mic speech: omit mic room noise entirely and send the clean system feed.
  return { chunk: system, source: 'system' };
}

/**
 * Drain queued per-source chunks in dual mode: pair mic+system chunks and emit
 * their mix; if the other source goes quiet (e.g. loopback yields no packets),
 * flush the remaining source alone after a short grace period so speech from
 * one source is never blocked waiting for the other.
 */
function flushDualMix(
  queues: Map<string, Int16Array[]>,
  lastSeen: Map<string, number>,
  stateRef: { current: DualSelectState },
  onChunkRef: ChunkCallbackRef,
  targetSampleRate: number,
  force: boolean,
  timerRef: { current: ReturnType<typeof setTimeout> | null },
): void {
  const micQueue = queues.get('mic') ?? [];
  const systemQueue = queues.get('system') ?? [];
  queues.set('mic', micQueue);
  queues.set('system', systemQueue);

  const emit = (chunk: Int16Array, source: 'mic' | 'system') => {
    onChunkRef.current?.(chunk, targetSampleRate, source);
  };

  while (micQueue.length > 0 && systemQueue.length > 0) {
    const selected = selectDualChunk(
      micQueue.shift()!,
      systemQueue.shift()!,
      stateRef.current,
      Date.now(),
    );
    emit(selected.chunk, selected.source);
  }

  const now = Date.now();
  const micRecent = now - (lastSeen.get('mic') ?? 0) <= 300;
  const systemRecent = now - (lastSeen.get('system') ?? 0) <= 300;

  if (force || !systemRecent) {
    while (micQueue.length > 0) emit(micQueue.shift()!, 'mic');
  }
  if (force || !micRecent) {
    while (systemQueue.length > 0) emit(systemQueue.shift()!, 'system');
  }

  if (!force && (micQueue.length > 0 || systemQueue.length > 0) && !timerRef.current) {
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      flushDualMix(queues, lastSeen, stateRef, onChunkRef, targetSampleRate, true, timerRef);
    }, 120);
  }
}

// ---------------------------------------------------------------------
// Tauri Audio Capture Hook
// ---------------------------------------------------------------------
export function useTauriAudioCapture(): UseTauriAudioCaptureReturn {
  const [isCapturing, setIsCapturing] = useState(false);
  // Use a ref to track isCapturing to avoid stale closure issues in callbacks
  const isCapturingRef = useRef(false);
  const onAudioChunkRef = useRef<ChunkCallback | null>(null);
  const unlistenRef = useRef<UnlistenFn | null>(null);
  const unlistenErrorRef = useRef<UnlistenFn | null>(null);
  const isStartingRef = useRef(false);
  const isStoppingRef = useRef(false);
  const isDualModeRef = useRef(false);

  // Audio buffers per source to accumulate chunks before sending
  const audioBuffersRef = useRef<Map<string, SampleBuffer>>(new Map());
  // Dual-mode mixer: fixed-size chunks ready per source + last-seen timestamps
  const readyQueuesRef = useRef<Map<string, Int16Array[]>>(new Map());
  const lastSourceAtRef = useRef<Map<string, number>>(new Map());
  const dualSelectStateRef = useRef<DualSelectState>(createDualSelectState());
  const dualFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Desktop capture chunks arrive in ~50ms Rust batches. Keep the JS-side
  // coalescing small (1024 samples ≈ 43ms at 24kHz) so VAD/live partials react
  // quickly instead of waiting for the web ScriptProcessor's 170ms buffer.
  const TARGET_BUFFER_SIZE = Math.min(REALTIME_AUDIO.processorBufferSize, 1024);

  const resetAudioState = useCallback(() => {
    audioBuffersRef.current.clear();
    readyQueuesRef.current.clear();
    lastSourceAtRef.current.clear();
    dualSelectStateRef.current = createDualSelectState();
    if (dualFlushTimerRef.current) {
      clearTimeout(dualFlushTimerRef.current);
      dualFlushTimerRef.current = null;
    }
  }, []);

  // ---------------------------------------------------------------------
  // Set audio chunk callback
  // ---------------------------------------------------------------------
  const setOnAudioChunk = useCallback((callback: ChunkCallback | null) => {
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
      resetAudioState();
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
    isDualModeRef.current = captureMode === 'dual';
    resetAudioState();
    if (isDualModeRef.current) {
      const startedAt = Date.now();
      lastSourceAtRef.current.set('mic', startedAt);
      lastSourceAtRef.current.set('system', startedAt);
    }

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

        if (isDualModeRef.current) {
          lastSourceAtRef.current.set(source, Date.now());
        }

        let bufferState = audioBuffersRef.current.get(source);
        if (!bufferState) {
          bufferState = { chunks: [], sampleCount: 0 };
          audioBuffersRef.current.set(source, bufferState);
        }
        bufferState.chunks.push(i16Data);
        bufferState.sampleCount += i16Data.length;

        if (!isDualModeRef.current) {
          // Single source (mic or system): emit whatever accumulated once the
          // threshold is crossed (same pacing as before).
          if (bufferState.sampleCount >= TARGET_BUFFER_SIZE) {
            const combined = takeSamples(bufferState, bufferState.sampleCount);
            if (combined) onAudioChunkRef.current(combined, targetSampleRate, source);
          }
          return;
        }

        // Dual mode: feed fixed-size chunks into the mixer so mic and system
        // audio are summed sample-aligned instead of concatenated.
        while (bufferState.sampleCount >= TARGET_BUFFER_SIZE) {
          const chunk = takeSamples(bufferState, TARGET_BUFFER_SIZE);
          if (!chunk) break;
          const queue = readyQueuesRef.current.get(source) ?? [];
          queue.push(chunk);
          readyQueuesRef.current.set(source, queue);
        }
        if ((readyQueuesRef.current.get(source)?.length ?? 0) > 0) {
          flushDualMix(
            readyQueuesRef.current,
            lastSourceAtRef.current,
            dualSelectStateRef,
            onAudioChunkRef,
            targetSampleRate,
            false,
            dualFlushTimerRef,
          );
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
      resetAudioState();
      throw error;
    } finally {
      isStartingRef.current = false;
    }
  }, [resetAudioState]);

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

    resetAudioState();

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
  }, [resetAudioState]);

  // ---------------------------------------------------------------------
  // Cleanup on unmount
  // ---------------------------------------------------------------------
  useEffect(() => {
    return () => {
      resetAudioState();
      if (unlistenRef.current) {
        unlistenRef.current();
        unlistenRef.current = null;
      }
      if (unlistenErrorRef.current) {
        unlistenErrorRef.current();
        unlistenErrorRef.current = null;
      }
    };
  }, [resetAudioState]);

  return {
    isCapturing,
    startCapture,
    stopCapture,
    onAudioChunk: onAudioChunkRef.current,
    setOnAudioChunk,
  };
}
