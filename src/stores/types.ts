/**
 * Shared types for Zustand stores
 */

import type { SttFallbackConfig } from '@/lib/stt/failover';

export type ChineseVariant = 'simplified' | 'traditional';

export interface RealtimeConfig {
  baseUrl: string;
  transcribeModel: string;
  defaultLanguage: string;
  /** Registered STT engine id (src/lib/stt registry) used by the capture pipeline. */
  backendId: string;
  /**
   * GPU-contention fallback posture resolved server-side from the
   * stt_fallback_* config keys (null when no fallback server is configured).
   * Live capture fails over to this endpoint when the primary keeps failing.
   */
  sttFallback: SttFallbackConfig | null;
  /** Gate for the capture-panel degradation banner (stt_degraded_ui_banner). */
  sttDegradedUiBanner: boolean;
}

export interface TranscriptMessage {
  id: string;
  text: string;
  timestamp: Date;
}

// Match the CaptureMode from useAudioDevices hook
export type CaptureMode = 'microphone' | 'system' | 'dual';
export type ActivePanel = 'translation' | 'summary';
