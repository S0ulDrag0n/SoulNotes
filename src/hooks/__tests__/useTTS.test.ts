// ---------------------------------------------------------------------------
// useTTS tests (closes a coverage gap)
// ---------------------------------------------------------------------------
// audio.cpp era contract: web posts the configured model/voice to the /api/tts
// relay; 401/403 surface a distinct token message (never generic failure);
// voices come from /api/tts/voices with a static fallback; NO boot warm-up
// (mount alone must not hit the network); no build-time NEXT_PUBLIC_* reads.
// ---------------------------------------------------------------------------
import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let ttsConfig: { model: string; voice: string; baseUrl?: string } = { model: 'breeze-tts2', voice: 'alloy' };
let realtimeConfig: { baseUrl?: string; apiToken?: string } = {};
/** Flips the hook between the web relay path and the desktop plugin-http path. */
let desktopMode = false;

// Desktop-direct calls land on the tauri-plugin-http fetch (Phase 2).
const { pluginHttpFetch } = vi.hoisted(() => ({ pluginHttpFetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: pluginHttpFetch }));

vi.mock('@/stores', () => ({
  useAppState: () => ({ ttsConfig, realtimeConfig }),
}));

vi.mock('@/utils/platform', () => ({ isDesktopMode: () => desktopMode }));

// eslint-disable-next-line import/first
import { useTTS } from '../useTTS';

function makeFetch() {
  return vi.fn(async (input: unknown) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/api/tts/voices')) {
      return Response.json({ voices: ['demo_3_woman', 'demo_4_woman'] });
    }
    return new Response(new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]), {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
    });
  });
}

describe('useTTS (audio.cpp relay contract)', () => {
  beforeEach(() => {
    ttsConfig = { model: 'breeze-tts2', voice: 'alloy' };
    realtimeConfig = {};
    desktopMode = false;
    pluginHttpFetch.mockReset();
    vi.stubGlobal('fetch', makeFetch());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('mount performs NO network warm-up (cold model must not load for silent users)', () => {
    renderHook(() => useTTS());
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it('generateAudio posts the configured model/voice to /api/tts and returns WAV bytes', async () => {
    ttsConfig = { model: 'custom-tts', voice: 'demo_4_woman' };
    const { result } = renderHook(() => useTTS());

    let audio: ArrayBuffer | null = null;
    await act(async () => {
      audio = await result.current.generateAudio('hello world', 'en');
    });

    const fetchMock = vi.mocked(fetch);
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/tts'));
    expect(call).toBeTruthy();
    const init = call![1] as RequestInit;
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('custom-tts');
    expect(body.voice).toBe('demo_4_woman');
    expect(body.input).toBe('hello world');
    // Server ignores response_format — the client must not send one.
    expect(body.response_format).toBeUndefined();
    // 60s abort wired.
    expect(init.signal).toBeDefined();
    expect(audio).toBeInstanceOf(ArrayBuffer);
  });

  it('401 surfaces a distinct token-rejected message (never a generic offline)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'tts_auth_failed' }, { status: 401 })));
    const { result } = renderHook(() => useTTS());

    await act(async () => {
      const audio = await result.current.generateAudio('hi', 'en');
      expect(audio).toBeNull();
    });

    await waitFor(() => {
      expect(result.current.error).toMatch(/rejected the configured API token/);
    });
  });

  it('fetchVoices reads /api/tts/voices…', async () => {
    const { result } = renderHook(() => useTTS());
    let voices: string[] = [];
    await act(async () => {
      voices = await result.current.fetchVoices();
    });
    expect(voices).toEqual(['demo_3_woman', 'demo_4_woman']);
  });

  it('…and falls back to the static voice set when enumeration fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })));
    const { result } = renderHook(() => useTTS());
    let voices: string[] = [];
    await act(async () => {
      voices = await result.current.fetchVoices();
    });
    expect(voices.length).toBeGreaterThan(0);
    expect(voices).toContain('demo_1_man');
  });

  it('does not read NEXT_PUBLIC_SPEACHES_* build-time vars', async () => {
    vi.stubEnv('NEXT_PUBLIC_SPEACHES_TTS_MODEL', 'build-time-bug');
    const { result } = renderHook(() => useTTS());
    await act(async () => {
      await result.current.generateAudio('x', 'en');
    });
    const call = vi.mocked(fetch).mock.calls.find((c) => String(c[0]).includes('/api/tts'));
    const body = JSON.parse(String((call![1] as RequestInit).body));
    expect(body.model).toBe('breeze-tts2'); // store config, not env
    vi.unstubAllEnvs();
  });
});

// ---------------------------------------------------------------------------
// Desktop branch (Phase 2) — plugin-http direct to the audio.cpp origin
// ---------------------------------------------------------------------------
describe('useTTS desktop branch (tauri-plugin-http direct)', () => {
  const BASE = 'http://10.61.46.95:10109';

  beforeEach(() => {
    desktopMode = true;
    ttsConfig = { model: 'breeze-tts2', voice: 'alloy', baseUrl: BASE };
    realtimeConfig = {};
    pluginHttpFetch.mockReset();
    pluginHttpFetch.mockResolvedValue(
      new Response(new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'audio/wav' },
      }),
    );
    // The relay must never be used on desktop; fail loudly if it is.
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('desktop must not use the /api/tts relay');
    }));
  });

  afterEach(() => {
    desktopMode = false;
    vi.unstubAllGlobals();
  });

  it('POSTs {model,input,voice} to {baseUrl}/v1/audio/speech and returns WAV bytes', async () => {
    ttsConfig = { model: 'higgs-audio-v3-tts', voice: 'demo_4_woman', baseUrl: BASE };
    const { result } = renderHook(() => useTTS());

    let audio: ArrayBuffer | null = null;
    await act(async () => {
      audio = await result.current.generateAudio('hello 世界', 'zh');
    });

    expect(pluginHttpFetch).toHaveBeenCalledTimes(1);
    const call = pluginHttpFetch.mock.calls[0];
    expect(String(call[0])).toBe(`${BASE}/v1/audio/speech`);
    const init = call[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({ model: 'higgs-audio-v3-tts', input: 'hello 世界', voice: 'demo_4_woman' });
    expect(body.response_format).toBeUndefined(); // server always answers WAV
    expect(init.signal).toBeDefined(); // 60s abort wired
    expect(audio).toBeInstanceOf(ArrayBuffer);
  });

  it('falls back to realtimeConfig.baseUrl when ttsConfig carries no origin', async () => {
    ttsConfig = { model: 'breeze-tts2', voice: 'alloy' };
    realtimeConfig = { baseUrl: 'http://shared-host:10109' };
    const { result } = renderHook(() => useTTS());
    await act(async () => {
      await result.current.generateAudio('hi', 'en');
    });
    expect(String(pluginHttpFetch.mock.calls[0][0])).toBe('http://shared-host:10109/v1/audio/speech');
  });

  it('attaches the bearer ONLY when realtimeConfig.apiToken is set', async () => {
    realtimeConfig = { baseUrl: BASE, apiToken: 'desktop-token' };
    const { result } = renderHook(() => useTTS());
    await act(async () => {
      await result.current.generateAudio('hi', 'en');
    });
    const headers = (pluginHttpFetch.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer desktop-token');
  });

  it('sends no authorization header when no token is configured (server has no auth today)', async () => {
    const { result } = renderHook(() => useTTS());
    await act(async () => {
      await result.current.generateAudio('hi', 'en');
    });
    const headers = (pluginHttpFetch.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers.authorization).toBeUndefined();
  });

  it('a 401 from the origin surfaces the distinct token-rejected message', async () => {
    pluginHttpFetch.mockResolvedValue(Response.json({ error: 'unauthorized' }, { status: 401 }));
    const { result } = renderHook(() => useTTS());

    await act(async () => {
      const audio = await result.current.generateAudio('hi', 'en');
      expect(audio).toBeNull();
    });

    await waitFor(() => {
      expect(result.current.error).toMatch(/rejected the configured API token/);
    });
    expect(result.current.error).not.toMatch(/offline|unreachable/i);
  });

  it('mount performs NO warm-up on desktop either (cold model stays lazy)', () => {
    renderHook(() => useTTS());
    expect(pluginHttpFetch).not.toHaveBeenCalled();
  });

  it('fetchVoices enumerates /v1/audio/voices over plugin-http (not /v1/voices)', async () => {
    pluginHttpFetch.mockResolvedValue(Response.json({ voices: ['demo_2_man', 'demo_3_woman'] }));
    const { result } = renderHook(() => useTTS());
    let voices: string[] = [];
    await act(async () => {
      voices = await result.current.fetchVoices();
    });
    expect(String(pluginHttpFetch.mock.calls[0][0])).toBe(`${BASE}/v1/audio/voices`);
    expect(voices).toEqual(['demo_2_man', 'demo_3_woman']);
  });

  it('fetchVoices keeps the static 4-voice fallback when the origin enumeration fails', async () => {
    pluginHttpFetch.mockRejectedValue(new Error('connect failed'));
    const { result } = renderHook(() => useTTS());
    let voices: string[] = [];
    await act(async () => {
      voices = await result.current.fetchVoices();
    });
    expect(voices).toEqual(['demo_1_man', 'demo_2_man', 'demo_3_woman', 'demo_4_woman']);
  });

  it('an empty voices payload also falls back to the static set (UI can always speak)', async () => {
    pluginHttpFetch.mockResolvedValue(Response.json({ voices: [] }));
    const { result } = renderHook(() => useTTS());
    let voices: string[] = [];
    await act(async () => {
      voices = await result.current.fetchVoices();
    });
    expect(voices).toContain('demo_1_man');
    expect(voices).toHaveLength(4);
  });
});
