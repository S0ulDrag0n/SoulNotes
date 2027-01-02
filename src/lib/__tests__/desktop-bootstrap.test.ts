// ---------------------------------------------------------------------------
// Desktop audio bootstrap (Phase 2) — get_config → store + transports
// ---------------------------------------------------------------------------
// The static-export desktop build has no /api/config, so this bootstrap is the
// ONLY thing that can honor a machine-local config.yml. Two properties matter:
//   1. Rust values win, and null/empty/absent values keep the constants
//      defaults (a desktop boot with NO config file still targets
//      http://10.61.46.95:10109 / nemotron-asr-stream / breeze-tts2);
//   2. the plugin-http transports are installed exactly once.
// ---------------------------------------------------------------------------
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { sentinelTransport, sentinelOriginFetch } = vi.hoisted(() => ({
  sentinelTransport: vi.fn(async () => new Response('{}')),
  sentinelOriginFetch: vi.fn(async () => new Response('{}')),
}));

vi.mock('@/lib/stt/transport-desktop', () => ({
  createDesktopTranscriptTransport: () => sentinelTransport,
  desktopOriginFetch: sentinelOriginFetch,
  desktopTtsSpeechFetch: vi.fn(),
  fetchDesktopVoices: vi.fn(),
}));

// eslint-disable-next-line import/first
import { bootstrapDesktopAudio, __resetDesktopBootstrapForTests } from '../desktop-bootstrap';
// eslint-disable-next-line import/first
import { getTranscriptTransport, getDesktopOriginFetch, setTranscriptTransport, setDesktopOriginFetch } from '../stt/transport';
// eslint-disable-next-line import/first
import { useAppStoreInternal } from '@/stores/appStore';
// eslint-disable-next-line import/first
import { DEFAULT_REALTIME_CONFIG, DEFAULT_TTS_CONFIG } from '../constants';
// eslint-disable-next-line import/first
import type { TauriAppConfig } from '../tauri';
// eslint-disable-next-line import/first
import { __resetLanguageSeedForTests, lockLanguageSeed } from '../language-seed';

const resetStore = () => useAppStoreInternal.getState().resetToDefaults();

async function bootstrap(config: TauriAppConfig | null, seedLanguage = true) {
  const getConfig = vi.fn(async () => config ?? ({} as TauriAppConfig));
  await bootstrapDesktopAudio({ getConfig, seedLanguage });
  return getConfig;
}

describe('bootstrapDesktopAudio', () => {
  beforeEach(() => {
    resetStore();
    __resetDesktopBootstrapForTests();
    __resetLanguageSeedForTests();
    setTranscriptTransport(null);
    setDesktopOriginFetch(null);
  });

  afterEach(() => {
    setTranscriptTransport(null);
    setDesktopOriginFetch(null);
    __resetDesktopBootstrapForTests();
    __resetLanguageSeedForTests();
    useAppStoreInternal.getState().resetToDefaults();
  });

  it('applies Rust get_config values over the store defaults', async () => {
    await bootstrap({
      stt_base_url: 'http://192.168.1.9:10109',
      stt_transcribe_model: 'custom-asr',
      stt_transcribe_language: 'en',
      stt_api_token: 'bearer-x',
      tts_model: 'higgs-audio-v3-tts',
      tts_voice: 'demo_3_woman',
      tts_base_url: 'http://192.168.1.9:10110',
    });

    const { realtimeConfig, ttsConfig, sourceLanguage } = useAppStoreInternal.getState();
    expect(realtimeConfig.baseUrl).toBe('http://192.168.1.9:10109');
    expect(realtimeConfig.transcribeModel).toBe('custom-asr');
    expect(realtimeConfig.defaultLanguage).toBe('en');
    expect(realtimeConfig.apiToken).toBe('bearer-x');
    expect(realtimeConfig.hasApiToken).toBe(true);
    // Backend id stays the registered engine (Rust has no stt_backend field).
    expect(realtimeConfig.backendId).toBe('audio-cpp');
    expect(ttsConfig.model).toBe('higgs-audio-v3-tts');
    expect(ttsConfig.voice).toBe('demo_3_woman');
    expect(ttsConfig.baseUrl).toBe('http://192.168.1.9:10110');
    // Source-language selector follows the configured language (web parity).
    expect(sourceLanguage).toBe('en');
  });

  it('keeps every built-in default when Rust returns nulls/empties (no config file)', async () => {
    await bootstrap({
      stt_base_url: null as unknown as string,
      stt_transcribe_model: '',
      stt_transcribe_language: '   ',
      tts_model: '',
      tts_voice: '',
    });

    const { realtimeConfig, ttsConfig, sourceLanguage } = useAppStoreInternal.getState();
    expect(realtimeConfig.baseUrl).toBe(DEFAULT_REALTIME_CONFIG.baseUrl);
    expect(realtimeConfig.baseUrl).toBe('http://10.61.46.95:10109');
    expect(realtimeConfig.transcribeModel).toBe(DEFAULT_REALTIME_CONFIG.transcribeModel);
    expect(realtimeConfig.defaultLanguage).toBe(DEFAULT_REALTIME_CONFIG.defaultLanguage);
    expect(realtimeConfig.apiToken).toBeUndefined();
    expect(realtimeConfig.hasApiToken).toBe(false);
    expect(ttsConfig.model).toBe(DEFAULT_TTS_CONFIG.model);
    expect(ttsConfig.voice).toBe(DEFAULT_TTS_CONFIG.voice);
    expect(sourceLanguage).toBe('en');
  });

  it('does not seed the source language over a session restored from history', async () => {
    useAppStoreInternal.getState().setSourceLanguage('zh', 'simplified');
    useAppStoreInternal.getState().setTargetLanguage('en');
    lockLanguageSeed();
    await bootstrap({ stt_transcribe_language: 'en' });
    expect(useAppStoreInternal.getState().sourceLanguage).toBe('zh');
    expect(useAppStoreInternal.getState().chineseVariant).toBe('simplified');
    expect(useAppStoreInternal.getState().targetLanguage).toBe('en');
  });

  it('TTS origin defaults to the (possibly overridden) STT origin', async () => {
    await bootstrap({ stt_base_url: 'http://audio-only:10109' });
    expect(useAppStoreInternal.getState().ttsConfig.baseUrl).toBe('http://audio-only:10109');
  });

  it('survives a throwing get_config (defaults intact, transports still installed)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await bootstrapDesktopAudio({ getConfig: async () => { throw new Error('no rust'); } });
    expect(useAppStoreInternal.getState().realtimeConfig.baseUrl).toBe('http://10.61.46.95:10109');
    expect(getTranscriptTransport()).toBe(sentinelTransport);
    warn.mockRestore();
  });

  it('installs the transcript transport + origin-fetch companion exactly once', async () => {
    await bootstrap({ stt_base_url: 'http://first:10109' });
    expect(getTranscriptTransport()).toBe(sentinelTransport);
    expect(getDesktopOriginFetch()).toBe(sentinelOriginFetch);

    // A second bootstrap (e.g. remount) must not re-install transports…
    await bootstrap({ stt_base_url: 'http://second:10109' });
    expect(getTranscriptTransport()).toBe(sentinelTransport);
    // …while config values still refresh.
    expect(useAppStoreInternal.getState().realtimeConfig.baseUrl).toBe('http://second:10109');
  });

  it('the web relay transport is NOT installed on web (seam default untouched)', () => {
    // Guards the plug-point semantics the desktop bootstrap depends on.
    expect(getTranscriptTransport()).not.toBe(sentinelTransport);
  });

  it('clearing the STT token in config clears the runtime token too', async () => {
    await bootstrap({ stt_api_token: 'stale-token' });
    expect(useAppStoreInternal.getState().realtimeConfig.apiToken).toBe('stale-token');
    expect(useAppStoreInternal.getState().realtimeConfig.hasApiToken).toBe(true);

    await bootstrap({ stt_api_token: '' });
    expect(useAppStoreInternal.getState().realtimeConfig.apiToken).toBeUndefined();
    expect(useAppStoreInternal.getState().realtimeConfig.hasApiToken).toBe(false);
  });

  it('refresh with seedLanguage=false keeps the current source language selection', async () => {
    await bootstrap({ stt_transcribe_language: 'zh-CN' });
    expect(useAppStoreInternal.getState().sourceLanguage).toBe('zh');

    useAppStoreInternal.getState().setSourceLanguage('ja');
    await bootstrap({ stt_transcribe_language: 'zh-CN' }, false);
    expect(useAppStoreInternal.getState().sourceLanguage).toBe('ja');
    expect(useAppStoreInternal.getState().realtimeConfig.defaultLanguage).toBe('zh-CN');
  });

  it('maps the STT fallback posture and degraded-banner gate from config', async () => {
    await bootstrap({
      stt_fallback_backend: 'audio-cpp',
      stt_fallback_base_url: 'http://fallback:10109',
      stt_fallback_model: 'fallback-asr',
      stt_fallback_on_gpu_failure: false,
      stt_degraded_ui_banner: false,
    });

    const { realtimeConfig } = useAppStoreInternal.getState();
    expect(realtimeConfig.sttFallback).toEqual({
      enabled: false,
      backendId: 'audio-cpp',
      baseUrl: 'http://fallback:10109',
      model: 'fallback-asr',
    });
    expect(realtimeConfig.sttDegradedUiBanner).toBe(false);

    // Absent fallback key → null posture and banner default true.
    await bootstrap({});
    expect(useAppStoreInternal.getState().realtimeConfig.sttFallback).toBeNull();
    expect(useAppStoreInternal.getState().realtimeConfig.sttDegradedUiBanner).toBe(true);
  });

  it('a later refresh with empty TTS/STT values restores built-in defaults', async () => {
    await bootstrap({
      stt_base_url: 'http://custom:10109',
      stt_transcribe_model: 'custom-model',
      tts_model: 'custom-tts',
      tts_voice: 'custom-voice',
    });
    await bootstrap({});
    const { realtimeConfig, ttsConfig } = useAppStoreInternal.getState();
    expect(realtimeConfig.baseUrl).toBe(DEFAULT_REALTIME_CONFIG.baseUrl);
    expect(realtimeConfig.transcribeModel).toBe(DEFAULT_REALTIME_CONFIG.transcribeModel);
    expect(ttsConfig.model).toBe(DEFAULT_TTS_CONFIG.model);
    expect(ttsConfig.voice).toBe(DEFAULT_TTS_CONFIG.voice);
  });
});
