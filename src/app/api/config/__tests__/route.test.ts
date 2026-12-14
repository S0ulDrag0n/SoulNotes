// ---------------------------------------------------------------------------
// GET /api/config — client-facing config surface (post-cutover shape)
// ---------------------------------------------------------------------------
// The browser must receive: resolved stt_* fields + relay paths + tts pin, a
// HAS-TOKEN boolean only, the LLM pins + prompts, and NEVER any token or
// legacy build-time audio value. Since the 2026-12-14 DRY pass the route
// reads the SHARED load-config loader (its old inline parser copy had
// drifted: no inline-comment stripping, no config.local.yml merge), so
// mocking @/lib/load-config controls the whole file-fed surface.
// ---------------------------------------------------------------------------
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ fileConfig: {} as Record<string, string> }));

vi.mock('@/lib/load-config', () => ({
  loadConfig: () => ({ ...h.fileConfig }),
}));

import { GET } from '../route';

describe('GET /api/config (audio surface)', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    h.fileConfig = {};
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

describe('GET /api/config (LLM + prompt surface)', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    h.fileConfig = {};
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('config-file LLM pins and prompts reach the client', async () => {
    h.fileConfig = {
      openai_compatible_base_url: 'http://llm.host:11434/v1',
      openai_compatible_translate_model: 'aya-expanse',
      openai_compatible_summarize_model: 'glm-5.3:cloud',
      openai_compatible_conversation_model: 'kimi-k3.1-pro:cloud',
      translate_prompt: 'Translate like a native:',
      summarize_prompt: 'Summarize for notes:',
    };

    const body = await (await GET()).json();

    expect(body).toMatchObject({
      openaiCompatibleBaseUrl: 'http://llm.host:11434/v1',
      openaiCompatibleTranslateModel: 'aya-expanse',
      openaiCompatibleSummarizeModel: 'glm-5.3:cloud',
      openaiCompatibleConversationModel: 'kimi-k3.1-pro:cloud',
      translatePrompt: 'Translate like a native:',
      summarizePrompt: 'Summarize for notes:',
    });
  });

  it('env vars outrank the config file', async () => {
    h.fileConfig = { openai_compatible_translate_model: 'from-file' };
    vi.stubEnv('OPENAI_COMPATIBLE_TRANSLATE_MODEL', 'from-env');

    const body = await (await GET()).json();
    expect(body.openaiCompatibleTranslateModel).toBe('from-env');
  });

  it('the LLM api token NEVER crosses to the client', async () => {
    h.fileConfig = { openai_compatible_api_token: 'llm-sekret' };

    const body = await (await GET()).json();
    expect(JSON.stringify(body)).not.toContain('llm-sekret');
    expect(body).not.toHaveProperty('openaiCompatibleApiToken');
  });

  it('built-in prompts are the fallback when the file sets none', async () => {
    const { DEFAULT_TRANSLATE_PROMPT, DEFAULT_SUMMARIZE_PROMPT } = await import('@/lib/constants');
    const body = await (await GET()).json();
    expect(body.translatePrompt).toBe(DEFAULT_TRANSLATE_PROMPT);
    expect(body.summarizePrompt).toBe(DEFAULT_SUMMARIZE_PROMPT);
  });
});
