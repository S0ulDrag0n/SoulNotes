// Vitest globals are available - no explicit imports needed
import { POST } from '../route';

// ---------------------------------------------------------------------------
// /api/stt/live is the web bridge's control plane (2026-12-14 audit: the
// relay itself had 22 tests, the HTTP contract riding on top had none).
// The live adapter keys its batch-fallback off EXACT statuses/shapes:
// 404 unknown-session means "the leg is gone", so those mappings are pinned.
// The relay is mocked here; its own suite covers its behavior.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => {
  const session = {
    id: 'sess-1',
    model: 'nemotron-asr-stream',
    appendAudio: vi.fn(() => ({ ok: true })),
    commit: vi.fn(),
    clear: vi.fn(),
  };
  return {
    session,
    openLiveSession: vi.fn(),
    getLiveSession: vi.fn(() => session),
    closeLiveSession: vi.fn(),
    liveSessionIds: vi.fn(() => ['sess-1']),
    resolveSttRuntimeConfig: vi.fn(() => ({
      baseUrl: 'http://audio-host:10109',
      model: 'nemotron-asr-stream',
      language: 'en',
      apiToken: null,
    })),
  };
});

vi.mock('@/lib/stt/live-relay', () => ({
  openLiveSession: h.openLiveSession,
  getLiveSession: h.getLiveSession,
  closeLiveSession: h.closeLiveSession,
  liveSessionIds: h.liveSessionIds,
}));

vi.mock('@/lib/stt/runtime-config', () => ({
  resolveSttRuntimeConfig: h.resolveSttRuntimeConfig,
}));

function post(body: unknown) {
  return POST(new Request('http://x/api/stt/live', { method: 'POST', body: JSON.stringify(body) }));
}

describe('POST /api/stt/live', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.getLiveSession.mockReturnValue(h.session);
    h.resolveSttRuntimeConfig.mockReturnValue({
      baseUrl: 'http://audio-host:10109',
      model: 'nemotron-asr-stream',
      language: 'en',
      apiToken: null,
    });
  });

  it('opens a session with the configured model/language by default', async () => {
    h.openLiveSession.mockReturnValue({ ok: true, session: h.session });

    const response = await post({ action: 'session' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ session: 'sess-1', model: 'nemotron-asr-stream' });
    expect(h.openLiveSession).toHaveBeenCalledWith({
      baseUrl: 'http://audio-host:10109',
      model: 'nemotron-asr-stream',
      language: 'en',
      apiToken: null,
    });
  });

  it('honours explicit model (trimmed) and language overrides', async () => {
    h.openLiveSession.mockReturnValue({ ok: true, session: h.session });

    await post({ action: 'session', model: '  nemotron-asr-stream ', language: 'zh-CN' });

    const args = h.openLiveSession.mock.calls[0][0];
    expect(args.model).toBe('nemotron-asr-stream');
    expect(args.language).toBe('zh-CN');
  });

  it('surfaces relay open failures with the relay status (busy = 503)', async () => {
    h.openLiveSession.mockReturnValue({ ok: false, status: 503, message: 'server_busy' });

    const response = await post({ action: 'session' });

    expect(response.status).toBe(503);
    expect((await response.json()).error.message).toBe('server_busy');
  });

  it('rejects a malformed JSON body with 400 (session required)', async () => {
    const response = await POST(
      new Request('http://x/api/stt/live', { method: 'POST', body: '{oops' })
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toBe('session is required');
    expect(h.openLiveSession).not.toHaveBeenCalled();
  });

  it('400s non-session actions with no session id', async () => {
    const response = await post({ action: 'audio' });

    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toBe('session is required');
    expect(h.getLiveSession).not.toHaveBeenCalled();
  });

  it('404s unknown sessions (the client reads this as "leg gone" → batch fallback)', async () => {
    h.getLiveSession.mockReturnValue(null);

    const response = await post({ action: 'commit', session: 'gone' });

    expect(response.status).toBe(404);
    expect((await response.json()).error.message).toBe('unknown session');
  });

  it('audio action decodes base64 and reports the byte count', async () => {
    const response = await post({ action: 'audio', session: 'sess-1', audio_b64: 'AAECAwQF' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, bytes: 6 });
    const bytes = h.session.appendAudio.mock.calls[0][0] as Uint8Array;
    expect(Array.from(bytes)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('400s missing or invalid base64 audio', async () => {
    const missing = await post({ action: 'audio', session: 'sess-1' });
    expect(missing.status).toBe(400);
    expect((await missing.json()).error.message).toBe('audio_b64 is required');

    const invalid = await post({ action: 'audio', session: 'sess-1', audio_b64: 'not base64!!' });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.message).toBe('audio_b64 is not valid base64');
    expect(h.session.appendAudio).not.toHaveBeenCalled();
  });

  it('passes append failures through with the relay status', async () => {
    h.session.appendAudio.mockReturnValue({ ok: false, error: 'upstream closed', status: 502 });

    const response = await post({ action: 'audio', session: 'sess-1', audio_b64: 'AA==' });

    expect(response.status).toBe(502);
    expect((await response.json()).error.message).toBe('upstream closed');
  });

  it('commit / clear / close drive the session and answer ok', async () => {
    await expect((await post({ action: 'commit', session: 'sess-1' })).json()).resolves.toEqual({ ok: true });
    expect(h.session.commit).toHaveBeenCalledTimes(1);

    await expect((await post({ action: 'clear', session: 'sess-1' })).json()).resolves.toEqual({ ok: true });
    expect(h.session.clear).toHaveBeenCalledTimes(1);

    await expect((await post({ action: 'close', session: 'sess-1' })).json()).resolves.toEqual({ ok: true });
    expect(h.closeLiveSession).toHaveBeenCalledWith('sess-1');
  });

  it('400s an unknown action for a known session', async () => {
    const response = await post({ action: 'frobnicate', session: 'sess-1' });

    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toContain('frobnicate');
  });
});
