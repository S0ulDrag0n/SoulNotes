// Vitest globals are available - no explicit imports needed
import {
  SpeakerEmbeddingClient,
  SPEAKER_WORKER_URL,
  __resetSpeakerEmbeddingClientForTests,
  getSpeakerEmbeddingClient,
} from '../embedding-client';

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  sent: Array<Record<string, unknown>> = [];

  constructor(
    readonly url: string,
    readonly options: { type?: string; name?: string } | undefined,
  ) {
    FakeWorker.instances.push(this);
  }

  postMessage(message: Record<string, unknown>): void {
    this.sent.push(message);
    const id = message.id as number;
    queueMicrotask(() => {
      if (message.type === 'init') {
        this.onmessage?.({ data: { id, type: 'ready', embeddingSize: 192 } });
        return;
      }
      const pcm = message.pcm as Int16Array;
      this.onmessage?.({
        data: {
          id,
          type: 'embeddings',
          embeddings: [Float32Array.from([1, 0, 0]), Float32Array.from([0.7, 0.7, 0])],
          startSeconds: [0, pcm.length / 16000 / 2],
        },
      });
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

describe('SpeakerEmbeddingClient', () => {
  beforeEach(() => {
    FakeWorker.instances.length = 0;
  });

  afterEach(() => {
    __resetSpeakerEmbeddingClientForTests();
    vi.unstubAllGlobals();
  });

  it('is a module worker at the pinned URL and initialises once', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new SpeakerEmbeddingClient();
    expect(FakeWorker.instances[0].url).toBe(SPEAKER_WORKER_URL);
    expect(FakeWorker.instances[0].options).toMatchObject({ type: 'module' });

    expect(await client.init()).toBe(192);
    expect(await client.init()).toBe(192);
    expect(FakeWorker.instances[0].sent.filter((m) => m.type === 'init')).toHaveLength(1);
  });

  it('embeds windows and transfers a copy, leaving the caller buffer intact', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new SpeakerEmbeddingClient();
    const pcm = Int16Array.from([1, 2, 3, 4]);
    const windows = await client.embedWindows(pcm, 24000, { hopSeconds: 3 });

    expect(windows).toHaveLength(2);
    expect(windows[1].startSeconds).toBeGreaterThan(0);
    expect(pcm).toEqual(Int16Array.from([1, 2, 3, 4]));
    const request = FakeWorker.instances.at(-1)!.sent.find((m) => m.type === 'embedWindows')!;
    expect(request).toMatchObject({ sampleRate: 24000, hopSeconds: 3 });
    expect(request.pcm).not.toBe(pcm);
  });

  it('rejects pending work when the worker errors', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new SpeakerEmbeddingClient();
    const pending = client.init();
    FakeWorker.instances.at(-1)!.onerror?.({ message: 'model missing' });
    await expect(pending).rejects.toThrow('model missing');
  });

  it('resolves to null where workers do not exist', async () => {
    vi.stubGlobal('Worker', undefined);
    expect(await getSpeakerEmbeddingClient()).toBeNull();
  });
});
