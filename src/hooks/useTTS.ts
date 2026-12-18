// src/hooks/useTTS.ts
//
// Speech synthesis against the audio.cpp server (`breeze-tts2` era).
// - Model + voice come from the resolved app config (populated from
//   /api/config on web; Phase 2 plumbs the desktop `get_config` bootstrap).
// - Web rides the `/api/tts` relay (the audio.cpp host has no CORS). Desktop
//   (Phase 2) posts directly to `{ttsConfig.baseUrl ?? realtimeConfig.baseUrl}
//   /v1/audio/speech` over `tauri-plugin-http` — no relay in the static export.
// - The server IGNORES `response_format` and always answers audio/wav.
// - NO auto-warm at boot (cold model load is 11–18s and would fire for
//   users who never speak); a 60s abort bounds the first-utterance cost.

import { useState, useCallback, useRef } from 'react';
import { API_ROUTES } from '@/lib/constants';
import { useAppState } from '@/stores';
import { isDesktopMode } from '@/utils/platform';
import { desktopTtsSpeechFetch, fetchDesktopVoices } from '@/lib/stt/transport-desktop';

interface UseTTSReturn {
  isGenerating: boolean;
  isPlaying: boolean;
  error: string | null;
  generateAudio: (text: string, language: string) => Promise<ArrayBuffer | null>;
  playAudio: (audioData: ArrayBuffer) => void;
  stopAudio: () => void;
  /** Available voices from the server, merged with the static fallback. */
  voices: string[];
  /** Fetch (or return cached) voice list — safe to call from Settings UI. */
  fetchVoices: () => Promise<string[]>;
}

/** audio.cpp cold model load measured 11–18s; abort generously after 60s. */
const TTS_ABORT_MS = 60_000;

/** Static voice fallback so the UI can always speak (mirrors /api/tts/voices). */
const STATIC_VOICES = ['demo_1_man', 'demo_2_man', 'demo_3_woman', 'demo_4_woman'];

export function useTTS(): UseTTSReturn {
  const [isGenerating, setIsGenerating] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [voices, setVoices] = useState<string[]>([]);

  // `realtimeConfig` supplies the desktop bearer token (web relays hold theirs
  // server-side) and is optional by design — some host pages/tests mount TTS
  // without it, which only removes the desktop-direct option.
  const { ttsConfig, realtimeConfig } = useAppState();
  const desktopBaseUrl = ttsConfig.baseUrl ?? realtimeConfig?.baseUrl ?? '';
  const sttApiToken = realtimeConfig?.apiToken ?? '';

  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const voicesCacheRef = useRef<{ key: string; list: string[] } | null>(null);
  const voicesKey = `${desktopBaseUrl}|${sttApiToken}`;

  const getAudioContext = useCallback(() => {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    }
    return audioContextRef.current;
  }, []);

  const fetchVoices = useCallback(async (): Promise<string[]> => {
    if (voicesCacheRef.current?.key === voicesKey) return voicesCacheRef.current.list;
    // Desktop enumerates the origin directly over plugin-http (no /api route in
    // the static export); web rides the /api/tts/voices relay.
    const useDesktop = isDesktopMode() && desktopBaseUrl;
    try {
      let list: string[];
      if (useDesktop) {
        const fetched = await fetchDesktopVoices({
          baseUrl: desktopBaseUrl,
          ...(sttApiToken ? { apiToken: sttApiToken } : {}),
        });
        list = fetched.length > 0 ? fetched : [...STATIC_VOICES];
      } else {
        const response = await fetch(API_ROUTES.ttsVoices);
        if (!response.ok) throw new Error(`voices API error: ${response.status}`);
        const data = await response.json();
        list = Array.isArray(data?.voices) && data.voices.length > 0
          ? (data.voices as unknown[]).filter((v): v is string => typeof v === 'string')
          : [...STATIC_VOICES];
      }
      voicesCacheRef.current = { key: voicesKey, list };
      setVoices(list);
      return list;
    } catch (err) {
      // Static fallback keeps the UI able to speak no matter the API shape.
      voicesCacheRef.current = { key: voicesKey, list: [...STATIC_VOICES] };
      setVoices([...STATIC_VOICES]);
      console.warn('[useTTS] voice enumeration failed, using static fallback:', err);
      return [...STATIC_VOICES];
    }
  }, [desktopBaseUrl, sttApiToken, voicesKey]);

  const generateAudio = useCallback(async (text: string, _language: string): Promise<ArrayBuffer | null> => {
    if (!text.trim()) return null;

    setIsGenerating(true);
    setError(null);

    // audio.cpp lazy-loads models → the first speak after a server restart
    // can take tens of seconds; bound it instead of hanging the session.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TTS_ABORT_MS);

    try {
      // NOTE: no response_format — the server ignores it and always answers
      // WAV (Phase-0 verified). `voice` omitted ≡ server default voice.
      const payload: Record<string, string> = {
        model: ttsConfig.model,
        input: text,
      };
      if (ttsConfig.voice) payload.voice = ttsConfig.voice;

      // Desktop rides tauri-plugin-http straight to the audio.cpp origin (the
      // static export has no /api/tts relay, and the host has no CORS). Web
      // keeps the server relay so the bearer token never reaches a browser.
      const response = isDesktopMode() && desktopBaseUrl
        ? await desktopTtsSpeechFetch({
            baseUrl: desktopBaseUrl,
            body: payload,
            ...(sttApiToken ? { apiToken: sttApiToken } : {}),
            signal: abort.signal,
          })
        : await fetch(API_ROUTES.tts, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: abort.signal,
          });

      if (response.status === 401 || response.status === 403) {
        throw new Error('The audio server rejected the configured API token (stt_api_token)');
      }
      if (!response.ok) {
        let detail = '';
        try {
          const body = await response.json();
          detail = typeof body?.message === 'string' ? `: ${body.message}` : '';
        } catch {
          // body-less error
        }
        throw new Error(`TTS API error: ${response.status}${detail}`);
      }

      const audioBuffer = await response.arrayBuffer();
      if (audioBuffer.byteLength === 0) throw new Error('TTS returned no audio');
      return audioBuffer;
    } catch (err) {
      const message = abort.signal.aborted
        ? 'TTS timed out after 60s (the audio server may be cold-loading the model)'
        : err instanceof Error
          ? err.message
          : 'Failed to generate audio';
      setError(message);
      return null;
    } finally {
      clearTimeout(timer);
      setIsGenerating(false);
    }
  }, [ttsConfig, desktopBaseUrl, sttApiToken]);

  const playAudio = useCallback((audioData: ArrayBuffer) => {
    const audioContext = getAudioContext();

    // Stop any currently playing audio
    if (sourceRef.current) {
      sourceRef.current.stop();
      sourceRef.current = null;
    }

    // Decode and play
    audioContext.decodeAudioData(audioData)
      .then((audioBuffer) => {
        const source = audioContext.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(audioContext.destination);

        source.onended = () => {
          setIsPlaying(false);
          sourceRef.current = null;
        };

        sourceRef.current = source;
        setIsPlaying(true);
        source.start(0);
      })
      .catch((err) => {
        setError(`Failed to decode audio: ${err.message}`);
        setIsPlaying(false);
      });
  }, [getAudioContext]);

  const stopAudio = useCallback(() => {
    if (sourceRef.current) {
      sourceRef.current.stop();
      sourceRef.current = null;
    }
    setIsPlaying(false);
  }, []);

  return {
    isGenerating,
    isPlaying,
    error,
    generateAudio,
    playAudio,
    stopAudio,
    voices,
    fetchVoices,
  };
}
