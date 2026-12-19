// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import {
  useTauriAudioCapture,
  selectDualChunk,
  createDualSelectState,
  MIC_HANGOVER_MS,
  type AudioChunkEvent,
} from '../useTauriAudioCapture';

// ---------------------------------------------------------------------------
// useTauriAudioCapture is the desktop capture path: Tauri events carry raw
// little-endian f32 PCM that must be stereo-downmixed, resampled to the
// 24kHz pipeline convention, i16-quantized, and buffered per SOURCE to 4096
// samples before the transcription seam sees a chunk. Untested until
// 2026-12-14. The Rust side is cargo-tested; this pins the TS half.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  listenMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => h.invokeMock(...args) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: (...args: unknown[]) => h.listenMock(...args) }));

type Handler = (event: { payload: AudioChunkEvent | string }) => void;

let handlers: Record<string, Handler>;
let unlistens: Record<string, ReturnType<typeof vi.fn>[]>;

function f32Bytes(samples: number[]): string {
  return Buffer.from(new Uint8Array(new Float32Array(samples).buffer)).toString('base64');
}

function monoPayload(sampleCount: number, value: number, source = 'mic', sampleRate = 24000): AudioChunkEvent {
  return {
    data: f32Bytes(Array(sampleCount).fill(value)),
    sample_rate: sampleRate,
    channels: 1,
    source,
  };
}

function emit(payload: AudioChunkEvent) {
  act(() => {
    handlers['audio-chunk']({ payload });
  });
}

async function startCapture(
  result: { current: ReturnType<typeof useTauriAudioCapture> },
  mode: 'microphone' | 'system' | 'dual',
  mic?: string,
  system?: string
) {
  await act(async () => {
    await result.current.startCapture(mode, mic, system);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  handlers = {};
  unlistens = {};
  h.invokeMock.mockResolvedValue(undefined);
  h.listenMock.mockImplementation(async (name: string, handler: Handler) => {
    handlers[name] = handler;
    const un = vi.fn();
    (unlistens[name] ??= []).push(un);
    return un;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function rendered() {
  return renderHook(() => useTauriAudioCapture());
}

describe('useTauriAudioCapture', () => {
  describe('startCapture command mapping', () => {
    it('microphone mode passes the mic device with isSystemAudio=false', async () => {
      const { result } = await rendered();
      await startCapture(result, 'microphone', 'mic-1');

      expect(h.invokeMock).toHaveBeenCalledWith('start_audio_capture', {
        deviceName: 'mic-1',
        isSystemAudio: false,
      });
      expect(result.current.isCapturing).toBe(true);
    });

    it('system mode passes the output device with isSystemAudio=true (null when unset)', async () => {
      const { result } = await rendered();
      await startCapture(result, 'system', undefined, 'speakers');

      expect(h.invokeMock).toHaveBeenCalledWith('start_audio_capture', {
        deviceName: 'speakers',
        isSystemAudio: true,
      });
    });

    it('dual mode invokes start_dual_audio_capture', async () => {
      const { result } = await rendered();
      await startCapture(result, 'dual', 'mic-1', 'speakers');

      expect(h.invokeMock).toHaveBeenCalledWith('start_dual_audio_capture', {
        micDevice: 'mic-1',
        systemDevice: 'speakers',
      });
    });

    it('restart while capturing stops the old session first', async () => {
      const { result } = await rendered();
      await startCapture(result, 'microphone', 'mic-1');
      await startCapture(result, 'dual', 'mic-1', 'speakers');

      const commands = h.invokeMock.mock.calls.map(c => c[0]);
      expect(commands).toEqual(['start_audio_capture', 'stop_audio_capture', 'start_dual_audio_capture']);
      // The old chunk listener was unlistened before the new one registered.
      expect(unlistens['audio-chunk']).toHaveLength(2);
      expect(unlistens['audio-chunk'][0]).toHaveBeenCalledTimes(1);
    });

    it('ignores a concurrent start while the first start is still in flight', async () => {
      let releaseInvoke: () => void = () => {};
      h.invokeMock.mockImplementationOnce(
        () => new Promise<void>((resolve) => { releaseInvoke = resolve; })
      );
      const { result } = await rendered();

      let first: Promise<void>;
      await act(async () => {
        first = result.current.startCapture('microphone', 'mic-1');
        // Second call arrives before the first start settles.
        await result.current.startCapture('dual', 'mic-1', 'speakers');
      });
      await act(async () => {
        releaseInvoke();
        await first!;
      });

      const starts = h.invokeMock.mock.calls.filter(c =>
        c[0] === 'start_audio_capture' || c[0] === 'start_dual_audio_capture'
      );
      expect(starts).toHaveLength(1);
      expect(unlistens['audio-chunk']).toHaveLength(1);
    });

    it('a failed start unlistens BOTH event handlers (no listener stacking)', async () => {
      h.invokeMock.mockRejectedValueOnce(new Error('no such device'));
      const { result } = await rendered();

      await expect(
        act(async () => {
          await result.current.startCapture('microphone', 'ghost');
        })
      ).rejects.toThrow('no such device');

      expect(result.current.isCapturing).toBe(false);
      expect(unlistens['audio-chunk'][0]).toHaveBeenCalledTimes(1);
      // 2026-12-14 fix: the audio-error listener used to leak on this path.
      expect(unlistens['audio-error'][0]).toHaveBeenCalledTimes(1);
    });
  });

  describe('audio chunk pipeline', () => {
    it('buffers to 1024 samples at 24kHz before invoking the callback once', async () => {
      const { result } = await rendered();
      const onChunk = vi.fn();
      result.current.setOnAudioChunk(onChunk);
      await startCapture(result, 'microphone');

      emit(monoPayload(512, 0.5));
      expect(onChunk).not.toHaveBeenCalled(); // below threshold: held

      emit(monoPayload(512, 0.5));
      expect(onChunk).toHaveBeenCalledTimes(1);

      const [combined, rate, source] = onChunk.mock.calls[0] as [Int16Array, number, string];
      expect(combined).toBeInstanceOf(Int16Array);
      expect(combined).toHaveLength(1024);
      expect(combined[0]).toBe(16383); // 0.5 -> 0.5 * 0x7FFF, truncated
      expect(rate).toBe(24000);
      expect(source).toBe('mic');
    });

    it('downmixes stereo by averaging L/R before quantizing', async () => {
      const { result } = await rendered();
      const onChunk = vi.fn();
      result.current.setOnAudioChunk(onChunk);
      await startCapture(result, 'microphone');

      // 2048 interleaved f32 = 1024 stereo frames -> 1024 mono samples.
      const interleaved = Array.from({ length: 2048 }, (_, i) => (i % 2 === 0 ? 0.4 : 0.6));
      emit({
        data: f32Bytes(interleaved),
        sample_rate: 24000,
        channels: 2,
        source: 'system',
      });

      expect(onChunk).toHaveBeenCalledTimes(1);
      const [combined, , source] = onChunk.mock.calls[0] as [Int16Array, number, string];
      expect(combined).toHaveLength(1024);
      expect(combined[0]).toBe(16383); // avg(0.4, 0.6) = 0.5
      expect(source).toBe('system');
    });

    it('downmixes multichannel audio (e.g. 4-channel loopback) to mono', async () => {
      const { result } = await rendered();
      const onChunk = vi.fn();
      result.current.setOnAudioChunk(onChunk);
      await startCapture(result, 'system');

      // 1024 4-channel frames -> 1024 mono samples.
      const interleaved = Array.from({ length: 1024 * 4 }, (_, i) => {
        const channel = i % 4;
        return channel === 0 ? 0.4 : channel === 3 ? 0.6 : 0.5;
      });
      emit({
        data: f32Bytes(interleaved),
        sample_rate: 24000,
        channels: 4,
        source: 'system',
      });

      expect(onChunk).toHaveBeenCalledTimes(1);
      const [combined] = onChunk.mock.calls[0] as [Int16Array, number, string];
      expect(combined).toHaveLength(1024);
      expect(combined[0]).toBe(16383); // avg(0.4, 0.5, 0.5, 0.6) = 0.5
    });

    it('ignores malformed audio chunks whose byte length is not a multiple of 4', async () => {
      const { result } = await rendered();
      const onChunk = vi.fn();
      result.current.setOnAudioChunk(onChunk);
      await startCapture(result, 'microphone');

      emit({
        data: Buffer.from([1, 2, 3]).toString('base64'),
        sample_rate: 24000,
        channels: 1,
        source: 'mic',
      });

      expect(onChunk).not.toHaveBeenCalled();
    });

    it('resamples 48kHz device audio down to the 24kHz convention', async () => {
      const { result } = await rendered();
      const onChunk = vi.fn();
      result.current.setOnAudioChunk(onChunk);
      await startCapture(result, 'microphone');

      // 8192 samples at 48kHz -> 4096 at 24kHz -> crosses the buffer threshold once.
      emit(monoPayload(8192, 0.25, 'mic', 48000));

      expect(onChunk).toHaveBeenCalledTimes(1);
      const [combined, rate] = onChunk.mock.calls[0] as [Int16Array, number];
      expect(combined).toHaveLength(4096);
      expect(rate).toBe(24000);
    });

    it('dual mode selects the clean mic source when the mic has speech', async () => {
      const { result } = await rendered();
      const onChunk = vi.fn();
      result.current.setOnAudioChunk(onChunk);
      await startCapture(result, 'dual', 'mic-1', 'speakers');

      emit(monoPayload(1024, 0.5, 'mic'));
      // Held briefly so it can pair with the system source.
      expect(onChunk).not.toHaveBeenCalled();

      emit(monoPayload(1024, 0.25, 'system'));

      expect(onChunk).toHaveBeenCalledTimes(1);
      const [combined, rate, source] = onChunk.mock.calls[0] as [Int16Array, number, string];
      expect(source).toBe('mic');
      expect(rate).toBe(24000);
      expect(combined).toHaveLength(1024);
      // Clean mic chunk (no speaker overlap added): 0.5 -> 16383.
      expect(combined[0]).toBe(16383);
    });

    it('dual selector picks quiet mic speech over loud speakers, and clean speakers when mic is room noise', () => {
      const micSpeech = new Int16Array(1024).fill(400);
      const speakers = new Int16Array(1024).fill(6000);
      const state = createDualSelectState();
      const chosenMic = selectDualChunk(micSpeech, speakers, state, 1000);
      expect(chosenMic.source).toBe('mic');
      expect(chosenMic.chunk).toBe(micSpeech);

      const quietState = createDualSelectState();
      const roomNoise = new Int16Array(1024).fill(50);
      const cleanSpeakers = new Int16Array(1024).fill(1000);
      const chosenSystem = selectDualChunk(roomNoise, cleanSpeakers, quietState, 1000);
      expect(chosenSystem.source).toBe('system');
      expect(chosenSystem.chunk).toBe(cleanSpeakers);
    });

    it('dual selector holds mic priority for the hangover window after speech ends', () => {
      const state = createDualSelectState();
      const micSpeech = new Int16Array(1024).fill(500);
      const micQuiet = new Int16Array(1024).fill(40);
      const system = new Int16Array(1024).fill(1000);

      expect(selectDualChunk(micSpeech, system, state, 1000).source).toBe('mic');
      // 200ms later mic is quiet, but hangover keeps priority.
      expect(selectDualChunk(micQuiet, system, state, 1200).source).toBe('mic');
      // After MIC_HANGOVER_MS the clean system audio resumes.
      expect(selectDualChunk(micQuiet, system, state, 1000 + MIC_HANGOVER_MS + 1).source).toBe('system');
    });

    it('dual mode still emits a single active source after the grace window', async () => {
      const { result } = await rendered();
      const onChunk = vi.fn();
      result.current.setOnAudioChunk(onChunk);
      await startCapture(result, 'dual', 'mic-1', 'speakers');

      emit(monoPayload(1024, 0.5, 'mic'));
      expect(onChunk).not.toHaveBeenCalled();

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 160));
      });

      expect(onChunk).toHaveBeenCalledTimes(1);
      const [combined, , source] = onChunk.mock.calls[0] as [Int16Array, number, string];
      expect(combined).toHaveLength(1024);
      expect(combined[0]).toBe(16383);
      expect(source).toBe('mic');
    });

    it('drops chunks while no callback is registered (they are not buffered)', async () => {
      const { result } = await rendered();
      await startCapture(result, 'microphone');

      emit(monoPayload(1024, 0.5)); // no callback yet -> dropped

      const onChunk = vi.fn();
      result.current.setOnAudioChunk(onChunk);
      emit(monoPayload(1024, 0.5)); // fresh full buffer -> exactly one send

      expect(onChunk).toHaveBeenCalledTimes(1);
      const [combined] = onChunk.mock.calls[0] as [Int16Array];
      expect(combined).toHaveLength(1024);
    });
  });

  describe('stopCapture and teardown', () => {
    it('stops the Rust side and unlistens both events', async () => {
      const { result } = await rendered();
      await startCapture(result, 'microphone');

      await act(async () => {
        await result.current.stopCapture();
      });

      expect(h.invokeMock).toHaveBeenLastCalledWith('stop_audio_capture');
      expect(unlistens['audio-chunk'][0]).toHaveBeenCalledTimes(1);
      expect(unlistens['audio-error'][0]).toHaveBeenCalledTimes(1);
      expect(result.current.isCapturing).toBe(false);
    });

    it('restart clears the partial per-source buffer (no stale audio leaks into the new session)', async () => {
      const { result } = await rendered();
      const onChunk = vi.fn();
      result.current.setOnAudioChunk(onChunk);
      await startCapture(result, 'microphone');

      emit(monoPayload(600, 0.5)); // partial, below the 1024 threshold
      await startCapture(result, 'microphone', 'mic-2'); // restart clears buffers

      emit(monoPayload(600, 0.5)); // 600 alone is below threshold;
      expect(onChunk).not.toHaveBeenCalled(); // 600+600 would have crossed
    });

    it('double stop is a no-op', async () => {
      const { result } = await rendered();
      await startCapture(result, 'microphone');

      await act(async () => {
        await result.current.stopCapture();
      });
      await act(async () => {
        await result.current.stopCapture();
      });
      // Exactly one stop beyond the initial start.
      expect(h.invokeMock.mock.calls.filter(c => c[0] === 'stop_audio_capture')).toHaveLength(1);
    });

    it('unmount unlistens registered handlers', async () => {
      const { result, unmount } = await rendered();
      await startCapture(result, 'microphone');
      expect(result.current.isCapturing).toBe(true);

      const unChunk = unlistens['audio-chunk'][0];
      const unError = unlistens['audio-error'][0];
      unmount();

      expect(unChunk).toHaveBeenCalledTimes(1);
      expect(unError).toHaveBeenCalledTimes(1);
    });
  });
});
