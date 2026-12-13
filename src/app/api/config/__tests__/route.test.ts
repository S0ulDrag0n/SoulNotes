// ---------------------------------------------------------------------------
// GET /api/config — client-facing audio config surface (post-cutover shape)
// ---------------------------------------------------------------------------
// The browser must receive: resolved stt_* fields + relay paths + tts pin, a
// HAS-TOKEN boolean only, and NEVER the token or any legacy build-time audio
// value. (The route's inline fs reader only feeds the LLM/prompt fields, so
// mocking the shared loader fully controls the audio surface.)
// ---------------------------------------------------------------------------
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/load-config', () => ({
  loadConfig: () => ({}),
}));

import { GET } from '../route';

describe('GET /api/config (audio surface)', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns resolved stt/tts fields + relay paths and a hasApiToken boolean', async () => {
    vi.stubEnv('STT_BASE_URL', 'http://audio.test:10109');
    vi.stubEnv('STT_TRANSCRIBE_MODEL', 'nemotron-asr-stream');
    vi.stubEnv('STT_TRANSCRIBE_LANGUAGE', 'zh-CN');
    vi.stubEnv('STT_API_TOKEN', 'sekret-token');
    vi.stubEnv('TTS_MODEL', 'breeze-tts2');
    vi.stubEnv('TTS_VOICE', 'alloy');

    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.sttBackend).toBe('audio-cpp');
    expect(body.sttBaseUrl).toBe('http://audio.test:10109');
    expect(body.sttTranscribeModel).toBe('nemotron-asr-stream');
    expect(body.sttTranscribeLanguage).toBe('zh-CN');
    expect(body.sttRelayPath).toBe('/api/stt/transcribe');
    // Boolean posture only — the token itself is NEVER emitted.
    expect(body.sttHasApiToken).toBe(true);
    expect(JSON.stringify(body)).not.toContain('sekret-token');

    expect(body.ttsModel).toBe('breeze-tts2');
    expect(body.ttsVoice).toBe('alloy');
    expect(body.ttsRelayPath).toBe('/api/tts');
    expect(body.ttsVoicesPath).toBe('/api/tts/voices');
  });

  it('sttHasApiToken is false when no token is configured', async () => {
    vi.stubEnv('STT_API_TOKEN', '');
    const body = await (await GET()).json();
    expect(body.sttHasApiToken).toBe(false);
  });

  it('defaults land on the audio.cpp posture with no config at all', async () => {
    // loadConfig mocked to {} and no env → constants defaults.
    const body = await (await GET()).json();
    expect(body.sttBaseUrl).toBe('http://10.61.46.95:10109');
    expect(body.sttTranscribeModel).toBe('nemotron-asr-stream');
    expect(body.sttTranscribeLanguage).toBe('en'); // default pin 2026-12-13; wire always uses full locales
    expect(body.sttBackend).toBe('audio-cpp');
    expect(body.ttsModel).toBe('breeze-tts2');
    expect(body.ttsVoice).toBe('alloy');
  });
});
