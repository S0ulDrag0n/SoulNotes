// ---------------------------------------------------------------------------
// Streaming-partial → final promotion race (2026-12-13 user-QA crash)
// ---------------------------------------------------------------------------
// Regression: the partial path pushed `currentMessageRef.current!` INTO a
// setState updater, and flushStreamingUpdate read the same ref inside its
// updater. Updaters run at React COMMIT time — when a final that already
// arrived in the same batch has nulled the ref. The result: a `null` entry
// landed in transcriptMessages and the NEXT update crashed on `msg.id` of
// null ("Cannot read properties of null (reading 'id')" during render —
// live capture UI dead after the FIRST utterance, the user's exact
// "stopped after one transcription").
//
// The fix binds the message/id into the updater closure BEFORE calling
// setState. These tests drive the real hook's wire handler with partial and
// final frames dispatched inside ONE act() batch — the window where the old
// code corrupted state — and assert the panel list never contains null and
// the partial is promoted in place (not duplicated).
// ---------------------------------------------------------------------------
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { SttSocketLike } from '@/lib/stt';

// Controllable fake transport, handed out by the mocked backend seam.
const { sockets, fakeBackend } = vi.hoisted(() => {
  const sockets: any[] = [];
  const fakeBackend = {
    id: 'fake-live',
    label: 'Fake live backend',
    openConnection: (_params: unknown) => ({
      url: 'fake://live',
      setupPayloads: [],
      commitPayload: JSON.stringify({ type: 'input_audio_buffer.commit' }),
      clearPayload: JSON.stringify({ type: 'input_audio_buffer.clear' }),
      encodeAudioFrame: (_pcm: Int16Array) => 'AAAA',
      // Test-authored JSON passes straight through as the decoded frame.
      parseServerMessage: (raw: string) => JSON.parse(raw),
      createSocket: () => {
        const socket: SttSocketLike = {
          readyState: 1, // OPEN — the hook awaits onopen below
          send: vi.fn(),
          close: vi.fn(),
          onopen: null,
          onclose: null,
          onerror: null,
          onmessage: null,
        };
        sockets.push(socket);
        setTimeout(() => socket.onopen?.({}), 0);
        return socket;
      },
    }),
    checkHealth: async () => ({ reachable: true, loadable: true }),
  };
  return { sockets, fakeBackend };
});

vi.mock('@/lib/stt', () => ({
  selectSttBackend: () => ({ backend: fakeBackend, warning: undefined }),
}));

// jsdom has no onnxruntime / notification provider / health reporting here.
vi.mock('@/lib/vad-service', () => ({
  getVadService: () => ({ initialize: () => Promise.resolve() }),
  downsample24to16: (x: unknown) => x,
  upsample16to24: (x: unknown) => x,
}));
vi.mock('@/lib/stt/health-client', () => ({ reportSttEvent: vi.fn(async () => {}) }));
vi.mock('@/contexts/NotificationContext', () => ({
  useNotifications: () => ({ notifyDebug: vi.fn() }),
}));

import { useRealtimeTranscription } from '../useRealtimeTranscription';

const partialFrame = (text: string) =>
  JSON.stringify({ transcript: { text, isFinal: false } });
const finalFrame = (text: string) =>
  JSON.stringify({ transcript: { text, isFinal: true } });

async function mount() {
  const utils = renderHook(() =>
    useRealtimeTranscription({
      baseUrl: 'http://stt.test',
      model: 'fake-asr',
      language: 'en',
      // External-audio mode: the transport seam is exercised without the
      // Web Audio graph (no getUserMedia/AudioContext in jsdom).
      useExternalAudio: true,
    })
  );
  await act(async () => {
    await utils.result.current.startTranscription();
  });
  const socket = sockets[sockets.length - 1];
  expect(socket).toBeTruthy();
  const deliver = (frame: string) => socket.onmessage?.({ data: frame });
  return { ...utils, deliver };
}

afterEach(() => {
  sockets.length = 0;
});

describe('useRealtimeTranscription — partial/final promotion', () => {
  it('promotes the streaming entry when partial+final land in one React batch (no null entry, no crash)', async () => {
    const { result, deliver } = await mount();

    // THE race window: both frames dispatched before React flushes the
    // partial's updater — the exact ordering that put `null` into
    // transcriptMessages pre-fix.
    await act(async () => {
      deliver(partialFrame('Good morning everyone'));
      deliver(finalFrame('Good morning everyone.'));
    });

    const messages = result.current.transcriptMessages;
    expect(messages).toHaveLength(1);
    for (const msg of messages) {
      expect(msg).not.toBeNull();
      expect(typeof msg.id).toBe('string');
    }
    expect(messages[0].text).toBe('Good morning everyone.');
    expect(result.current.transcript).toBe('Good morning everyone.');
  });

  it('flows across back-to-back utterances without corrupting the list', async () => {
    const { result, deliver } = await mount();

    await act(async () => {
      deliver(partialFrame('Morning all'));
    });
    await act(async () => {
      deliver(finalFrame('Morning all.'));
    });
    // Second utterance — this is where the old crash fired during render.
    await act(async () => {
      deliver(partialFrame('Thanks for joining'));
      deliver(finalFrame('Thanks for joining.'));
    });
    await act(async () => {
      deliver(partialFrame('Quick second point'));
    });

    const messages = result.current.transcriptMessages;
    expect(messages.every((m) => m !== null && typeof m.id === 'string')).toBe(true);
    expect(messages).toHaveLength(3);
    expect(messages[0].text).toBe('Morning all.');
    expect(messages[1].text).toBe('Thanks for joining.');
    expect(messages[2].text).toBe('Quick second point');
  });

  it('batched partial followed by discard drops the placeholder cleanly', async () => {
    const { result, deliver } = await mount();

    await act(async () => {
      deliver(partialFrame('Almost there'));
      deliver(JSON.stringify({ discardPartial: true }));
    });

    expect(result.current.transcriptMessages).toHaveLength(0);
  });

  it('consecutive streaming placeholders get unique ids even within one millisecond', async () => {
    // Same-millisecond placeholder ids (streaming-${Date.now()}) collided and
    // the final promote rewrote BOTH entries to the new text. Freezing
    // Date.now makes the collision deterministic (was a load-dependent flake).
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      const { result, deliver } = await mount();

      await act(async () => {
        deliver(partialFrame('First'));
      });
      await act(async () => {
        deliver(finalFrame('First.'));
      });
      await act(async () => {
        deliver(partialFrame('Second'));
      });
      await act(async () => {
        deliver(finalFrame('Second.'));
      });

      const messages = result.current.transcriptMessages;
      expect(messages).toHaveLength(2);
      expect(messages[0].text).toBe('First.');
      expect(messages[1].text).toBe('Second.');
      expect(new Set(messages.map((m) => m.id)).size).toBe(2);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
