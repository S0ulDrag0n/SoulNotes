/**
 * Shared types for Zustand stores
 */

import type { SttFallbackConfig } from '@/lib/stt/failover';
import type { CaptureMode } from '@/lib/types';

export type { CaptureMode };

export type ChineseVariant = 'simplified' | 'traditional';

export interface RealtimeConfig {
  baseUrl: string;
  transcribeModel: string;
  defaultLanguage: string;
  /** Registered STT engine id (src/lib/stt registry) used by the capture pipeline. */
  backendId: string;
  /**
   * Optional bearer for the audio.cpp server. Populated on DESKTOP only
   * (from `get_config`); on web the server relays hold the token so the
   * browser never sees it.
   */
  apiToken?: string;
  /** Web relay path for batch transcription (web capture rides this). */
  relayPath?: string;
  /** True when the server has a bearer token configured (token never sent). */
  hasApiToken?: boolean;
  /**
   * GPU-contention fallback posture resolved server-side from the
   * stt_fallback_* config keys (null when no fallback server is configured).
   * Live capture fails over to this endpoint when the primary keeps failing.
   */
  sttFallback: SttFallbackConfig | null;
  /** Gate for the capture-panel degradation banner (stt_degraded_ui_banner). */
  sttDegradedUiBanner: boolean;
}

/** Speech-synthesis pin (audio.cpp /v1/audio/speech — always answers WAV). */
export interface TtsConfig {
  model: string;
  voice: string;
  /**
   * Speech origin — desktop-only (from `get_config`'s tts_base_url override,
   * else stt_base_url). Absent on web, where the /api/tts relay resolves the
   * origin server-side.
   */
  baseUrl?: string;
}

export interface TranscriptMessage {
  id: string;
  text: string;
  timestamp: Date;
  /** Desktop source provenance (mic vs speakers/system audio). */
  source?: 'mic' | 'system' | 'file';
  /** True while this entry is still a live streaming partial. */
  isStreaming?: boolean;
}

export type ActivePanel = 'translation' | 'summary';
