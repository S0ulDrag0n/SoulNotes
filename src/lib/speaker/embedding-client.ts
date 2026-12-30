// ---------------------------------------------------------------------------
// Main-thread client for the speaker-embedding worker
// (public/workers/speaker-worker.mjs). All inference happens in the worker, so
// the capture pipeline and UI never wait on ONNX. In environments without Web
// Workers (unit tests, SSR) `createSpeakerEmbeddingClient` resolves to null
// and speaker labels stay off.
// ---------------------------------------------------------------------------

export const SPEAKER_WORKER_URL = '/workers/speaker-worker.mjs';
const INIT_TIMEOUT_MS = 60_000;
const EMBED_TIMEOUT_MS = 15_000;

export interface SpeakerWindowEmbedding {
  embedding: Float32Array;
  startSeconds: number;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type SpeakerWorkerMessage =
  | { id: number; type: 'ready'; embeddingSize: number }
  | { id: number; type: 'embeddings'; embeddings: Float32Array[]; startSeconds: number[] }
  | { id: number; type: 'error'; message: string };

function timeoutError(what: string, ms: number): Error {
  return new Error(`${what} timed out after ${ms}ms`);
}

export class SpeakerEmbeddingClient {
  private readonly worker: Worker;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private initPromise: Promise<number> | null = null;
  private disposed = false;

  /** Web Workers need a real document; SSR and jsdom have none. */
  static isSupported(): boolean {
    return typeof Worker !== 'undefined' && typeof document !== 'undefined';
  }

  constructor(url: string = SPEAKER_WORKER_URL) {
    this.worker = new Worker(url, { type: 'module', name: 'soulnotes-speaker-worker' });
    this.worker.onmessage = (event: MessageEvent<SpeakerWorkerMessage>) => {
      const message = event.data;
      const pending = message && this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.type === 'error') pending.reject(new Error(message.message));
      else pending.resolve(message);
    };
    this.worker.onerror = (event) => {
      const error = new Error(event.message || 'speaker worker failed to load');
      this.failAll(error);
    };
    this.worker.onmessageerror = () => {
      this.failAll(new Error('speaker worker sent an unreadable message'));
    };
  }

  /** Load the model; resolves with the embedding size. Safe to call repeatedly. */
  init(timeoutMs: number = INIT_TIMEOUT_MS): Promise<number> {
    if (!this.initPromise) {
      this.initPromise = this.request({ type: 'init' }, [], timeoutMs)
        .then((message) => (message as { embeddingSize: number }).embeddingSize)
        .catch((error: Error) => {
          this.initPromise = null; // let a later call retry
          throw error;
        });
    }
    return this.initPromise;
  }

  /** Unit-length embeddings for overlapping windows of one utterance. */
  async embedWindows(
    pcm: Int16Array,
    sampleRate: number,
    options: { windowSeconds?: number; hopSeconds?: number } = {},
  ): Promise<SpeakerWindowEmbedding[]> {
    await this.init();
    // Copy: the buffer is transferred to the worker, and callers still own theirs.
    const copy = pcm.slice();
    const message = (await this.request(
      {
        type: 'embedWindows',
        pcm: copy,
        sampleRate,
        ...(options.windowSeconds ? { windowSeconds: options.windowSeconds } : {}),
        ...(options.hopSeconds ? { hopSeconds: options.hopSeconds } : {}),
      },
      [copy.buffer],
      EMBED_TIMEOUT_MS,
    )) as { embeddings: Float32Array[]; startSeconds: number[] };
    return message.embeddings.map((embedding, index) => ({
      embedding,
      startSeconds: message.startSeconds[index] ?? 0,
    }));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.failAll(new Error('speaker embedding client disposed'));
    this.worker.terminate();
  }

  private request(
    payload: { type: string } & Record<string, unknown>,
    transfer: Transferable[],
    timeoutMs: number,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.disposed) {
        reject(new Error('speaker embedding client disposed'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(timeoutError(payload.type === 'init' ? 'speaker model init' : 'speaker embedding', timeoutMs));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.worker.postMessage({ id, ...payload }, transfer);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private failAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }
}

let client: SpeakerEmbeddingClient | null = null;
let clientPromise: Promise<SpeakerEmbeddingClient | null> | null = null;

/** Shared lazily-created client; resolves null where workers are unavailable. */
export function getSpeakerEmbeddingClient(): Promise<SpeakerEmbeddingClient | null> {
  if (!SpeakerEmbeddingClient.isSupported()) return Promise.resolve(null);
  if (!clientPromise) {
    const created = new SpeakerEmbeddingClient();
    client = created;
    clientPromise = created
      .init()
      .then(() => created)
      .catch((error: Error) => {
        // A failed load must not stick: the next call creates a fresh worker.
        created.dispose();
        if (client === created) client = null;
        clientPromise = null;
        throw error;
      });
  }
  return clientPromise;
}

/** Test hook: drop the shared client (terminates its worker). */
export function __resetSpeakerEmbeddingClientForTests(): void {
  client?.dispose();
  client = null;
  clientPromise = null;
}
