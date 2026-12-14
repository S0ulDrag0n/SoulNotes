// Vitest globals are available - no explicit imports needed
import {
  installDesktopLiveChannel,
  resetDesktopLiveChannel,
} from '../live-desktop';
import { getSttLiveChannelFactory, bytesToBase64 } from '../live';
import type { SttLiveChannel, SttLiveEvent } from '../live';

// ---------------------------------------------------------------------------
// live-desktop.ts is the JS half of the desktop /live seam: it installs the
// Tauri-Channel-backed SttLiveChannelFactory and maps channel commands onto
// stt_live_* invokes (src-tauri/src/stt_live.rs is cargo-tested on the other
// side of that IPC). Untested until 2026-12-14. The fake Channel below stands
// in for @tauri-apps/api/core's Channel class; everything else is real.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  channels: [] as Array<{ onmessage?: (msg: unknown) => void }>,
  importThrows: false,
}));

vi.mock('@tauri-apps/api/core', () => {
  class FakeChannel {
    onmessage?: (msg: unknown) => void;
    constructor() {
      h.channels.push(this);
    }
  }
  const mod: Record<string, unknown> = { Channel: FakeChannel };
  // Stand in for a web build where the module is absent: even READING
  // invoke throws, tripping createTauriLiveChannel's import guard.
  Object.defineProperty(mod, 'invoke', {
    get() {
      if (h.importThrows) throw new Error("Cannot find module '@tauri-apps/api/core'");
      return (...args: unknown[]) => h.invoke(...args);
    },
    configurable: true,
  });
  return mod;
});

const params = {
  baseUrl: 'http://10.61.46.95:10109',
  model: 'nemotron-asr-stream',
  language: 'zh-CN',
  apiToken: 'tok',
};

async function openChannel(
  onEvent: (e: SttLiveEvent) => void = () => {},
  overrides: Partial<typeof params> = {}
): Promise<SttLiveChannel | null> {
  const factory = getSttLiveChannelFactory();
  if (!factory) throw new Error('no factory installed');
  return factory({ ...params, ...overrides }, onEvent);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.channels.length = 0;
  h.invoke.mockResolvedValue(undefined);
  resetDesktopLiveChannel();
});

afterEach(() => {
  resetDesktopLiveChannel();
});

describe('installDesktopLiveChannel', () => {
  it('install(true) provides the factory; install(false)/reset restore finals-only', () => {
    installDesktopLiveChannel(true);
    expect(getSttLiveChannelFactory()).toBeTypeOf('function');

    installDesktopLiveChannel(false);
    expect(getSttLiveChannelFactory()).toBeNull();

    installDesktopLiveChannel(true);
    resetDesktopLiveChannel();
    expect(getSttLiveChannelFactory()).toBeNull();
  });
});

describe('createTauriLiveChannel', () => {
  it('opens the Rust session with trimmed params (empty strings -> null)', async () => {
    installDesktopLiveChannel();
    const channel = await openChannel(() => {}, { language: '  ', apiToken: undefined });
    expect(channel).not.toBeNull();

    expect(h.invoke).toHaveBeenCalledTimes(1);
    const [cmd, args] = h.invoke.mock.calls[0];
    expect(cmd).toBe('stt_live_open');
    expect(args).toMatchObject({
      baseUrl: params.baseUrl,
      model: params.model,
      language: null, // blank -> server auto-detect
      apiToken: null,
    });
    expect(String(args.sessionId)).toMatch(/^stt-live-/);
    // The Channel object was handed to Rust as onEvent.
    expect(args.onEvent).toBe(h.channels[0]);
  });

  it('republishes Rust Channel events verbatim to onEvent', async () => {
    installDesktopLiveChannel();
    const events: SttLiveEvent[] = [];
    await openChannel((e) => events.push(e), { language: ' zh-CN ', apiToken: ' tok ' });

    expect(h.invoke.mock.calls[0][1]).toMatchObject({ language: 'zh-CN', apiToken: 'tok' });

    h.channels[0].onmessage!({ kind: 'data', payload: '{"type":"transcript.text.delta"}' });
    h.channels[0].onmessage!({ kind: 'fault', retryable: false, message: 'no /live' });

    expect(events).toEqual([
      { kind: 'data', payload: '{"type":"transcript.text.delta"}' },
      { kind: 'fault', retryable: false, message: 'no /live' },
    ]);
  });

  it('a rejected open resolves null (finals-only posture, warned not thrown)', async () => {
    installDesktopLiveChannel();
    h.invoke.mockRejectedValueOnce(new Error('command stt_live_open not found'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(openChannel()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(
      '[stt.live.desktop] live relay unavailable — staying finals-only:',
      'command stt_live_open not found'
    );
  });

  it('maps append/commit/clear/close onto commands with the sessionId', async () => {
    installDesktopLiveChannel();
    const channel = (await openChannel())!;
    const sessionId = h.invoke.mock.calls[0][1].sessionId;
    h.invoke.mockClear();

    const pcm = new Uint8Array([1, 2, 3, 250]);
    channel.append(pcm);
    channel.commit();
    channel.clear();
    channel.close();

    const calls = h.invoke.mock.calls.map(([cmd, args]) => [cmd, (args as object)?.['sessionId']]);
    expect(calls).toEqual([
      ['stt_live_append', sessionId],
      ['stt_live_commit', sessionId],
      ['stt_live_clear', sessionId],
      ['stt_live_close', sessionId],
    ]);
    // PCM crosses IPC base64-encoded, byte-exact.
    expect(h.invoke.mock.calls[0][1].audioB64).toBe(bytesToBase64(pcm));
  });

  it('close is idempotent (Rust session closed exactly once)', async () => {
    installDesktopLiveChannel();
    const channel = (await openChannel())!;
    h.invoke.mockClear();

    channel.close();
    channel.close();

    expect(h.invoke.mock.calls.filter(([cmd]) => cmd === 'stt_live_close')).toHaveLength(1);
  });

  it('a failed append surfaces as a retryable fault (adapter batch-falls back)', async () => {
    installDesktopLiveChannel();
    const events: SttLiveEvent[] = [];
    const channel = (await openChannel((e) => events.push(e)))!;
    h.invoke.mockClear();
    h.invoke.mockRejectedValueOnce(new Error('channel closed '.repeat(40)));

    channel.append(new Uint8Array([7]));
    await vi.waitFor(() => expect(events).toHaveLength(1));

    expect(events[0]).toMatchObject({ kind: 'fault', retryable: true });
    expect(String((events[0] as { message: string }).message)).toContain('stt_live_append');
    // Fault messages are capped at 200 chars before hitting the UI.
    expect((events[0] as { message: string }).message.length).toBeLessThanOrEqual(200);
  });

  it('commands racing a close fail silently', async () => {
    installDesktopLiveChannel();
    const events: SttLiveEvent[] = [];
    const channel = (await openChannel((e) => events.push(e)))!;
    channel.close();
    h.invoke.mockClear();
    h.invoke.mockRejectedValue(new Error('session gone'));

    channel.append(new Uint8Array([7]));
    await new Promise((r) => setTimeout(r, 0));

    expect(events).toEqual([]); // teardown raced the command: nothing to report
  });

  it('resolves null outside a Tauri runtime (module import failure)', async () => {
    installDesktopLiveChannel();
    h.importThrows = true;
    try {
      await expect(openChannel()).resolves.toBeNull();
      expect(h.invoke).not.toHaveBeenCalled();
    } finally {
      h.importThrows = false;
    }
  });

  it('successive sessions get distinct sessionIds', async () => {
    installDesktopLiveChannel();
    await openChannel();
    await openChannel();

    const ids = h.invoke.mock.calls.map(([, args]) => args.sessionId);
    expect(new Set(ids).size).toBe(2);
  });
});
