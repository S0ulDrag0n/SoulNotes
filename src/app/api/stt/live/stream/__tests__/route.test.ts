// Vitest globals are available - no explicit imports needed
import { GET } from '../route';

// ---------------------------------------------------------------------------
// /api/stt/live/stream is the SSE downlink of the web /live bridge
// (2026-12-14 audit: no test pinned that a dropped consumer releases the
// session — the thing that frees the model's single inference lock).
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => {
  const session = { id: 'sess-1' };
  return {
    session,
    getLiveSession: vi.fn(() => session),
    attachDownlink: vi.fn(),
  };
});

vi.mock('@/lib/stt/live-relay', () => ({
  getLiveSession: h.getLiveSession,
  attachDownlink: h.attachDownlink,
}));

function get(url: string, init?: RequestInit) {
  return GET(new Request(url, init));
}

describe('GET /api/stt/live/stream', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.getLiveSession.mockReturnValue(h.session);
    h.attachDownlink.mockReturnValue({ close: vi.fn() });
  });

  it('400→404: no session param means unknown session', async () => {
    const response = await get('http://x/api/stt/live/stream');

    expect(response.status).toBe(404);
    expect((await response.json()).error.message).toBe('unknown session');
    expect(h.attachDownlink).not.toHaveBeenCalled();
  });

  it('404s a session the relay no longer knows', async () => {
    h.getLiveSession.mockReturnValue(null);

    const response = await get('http://x/api/stt/live/stream?session=old');

    expect(response.status).toBe(404);
    expect(h.attachDownlink).not.toHaveBeenCalled();
  });

  it('answers as unbuffered text/event-stream and attaches the downlink', async () => {
    const response = await get('http://x/api/stt/live/stream?session=sess-1');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(response.headers.get('cache-control')).toContain('no-cache');
    // start() runs synchronously during stream construction:
    expect(h.attachDownlink).toHaveBeenCalledWith(h.session, expect.anything());
  });

  it('closing the tab (abort) detaches the downlink, freeing the model lock', async () => {
    const close = vi.fn();
    h.attachDownlink.mockReturnValue({ close });
    const controller = new AbortController();

    const response = await get('http://x/api/stt/live/stream?session=sess-1', {
      signal: controller.signal,
    });
    expect(close).not.toHaveBeenCalled();

    controller.abort();
    expect(close).toHaveBeenCalledTimes(1);

    response.body?.cancel().catch(() => {});
  });

  it('a consumer cancel (dropped reader) also detaches the downlink', async () => {
    const close = vi.fn();
    h.attachDownlink.mockReturnValue({ close });

    const response = await get('http://x/api/stt/live/stream?session=sess-1');
    await response.body!.cancel();

    expect(close).toHaveBeenCalledTimes(1);
  });
});
