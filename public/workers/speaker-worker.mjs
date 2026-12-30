// SoulNotes speaker-embedding worker.
//
// Runs one ECAPA-TDNN speaker-embedding model off the main thread so its
// inference never blocks audio capture or the UI. It is loaded as a static
// module worker (see SPEAKER_WORKER_URL in src/lib/speaker/embedding-client.ts).
//
// Model: SpeechBrain spkrec-ecapa-voxceleb (trained on VoxCeleb 1 + 2,
// Apache-2.0), ONNX export by Pawls2theWall/equivl-ecapa-voxceleb-onnx. The
// graph takes raw 16 kHz mono float waveform [1, samples] and returns a
// 192-dim embedding; the filterbank front end and its normalisation are part
// of the graph (so input gain does not matter). ONNX Runtime Web is imported
// from /models/ — the same glue + wasm files the main-thread VAD uses — and
// must be re-copied from node_modules/onnxruntime-web/dist when that
// dependency is upgraded.
//
// Protocol (every reply carries the request id):
//   -> { id, type: 'init' }
//   <- { id, type: 'ready', embeddingSize }
//   -> { id, type: 'embedWindows', pcm: Int16Array, sampleRate, windowSeconds?, hopSeconds? }
//   <- { id, type: 'embeddings', embeddings: Float32Array[], startSeconds: number[] }
//   <- { id, type: 'error', message }

const MODEL_URL = '/models/speaker_ecapa_voxceleb_fp16.onnx';
const ORT_URL = '/models/ort.wasm.min.mjs';
const TARGET_RATE = 16000;
const DEFAULT_WINDOW_SECONDS = 3;
const DEFAULT_HOP_SECONDS = 1.5;
/** Shorter windows than this carry too little voice to be worth embedding. */
const MIN_WINDOW_SECONDS = 2;

let ort = null;
let session = null;
let initPromise = null;

function post(message, transfer) {
  self.postMessage(message, transfer || []);
}

/** Linear-interpolation resampler (only ever used for 24 kHz -> 16 kHz). */
function resample(pcm, from, to) {
  if (from === to) return pcm;
  const length = Math.floor((pcm.length * to) / from);
  const out = new Int16Array(length);
  const ratio = from / to;
  for (let i = 0; i < length; i++) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(pcm.length - 1, left + 1);
    const frac = position - left;
    out[i] = Math.round(pcm[left] * (1 - frac) + pcm[right] * frac);
  }
  return out;
}

async function init() {
  ort = await import(ORT_URL);
  ort.env.wasm.wasmPaths = '/models/';
  // One thread: the wasm build in /models is the single-threaded glue, and
  // inference already runs off the main thread because this is a worker.
  ort.env.wasm.numThreads = 1;
  const response = await fetch(MODEL_URL);
  if (!response.ok) {
    throw new Error(`speaker model fetch failed (${response.status})`);
  }
  session = await ort.InferenceSession.create(await response.arrayBuffer(), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  return session.outputNames.length;
}

/** One unit-length embedding for a window of 16 kHz PCM16. */
async function embedWindow(pcm) {
  const waveform = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) waveform[i] = pcm[i] / 32768;
  const feeds = {};
  feeds[session.inputNames[0]] = new ort.Tensor('float32', waveform, [1, waveform.length]);
  const outputs = await session.run(feeds);
  const data = outputs[session.outputNames[0]].data;
  let norm = 0;
  for (let i = 0; i < data.length; i++) {
    if (!Number.isFinite(data[i])) return null;
    norm += data[i] * data[i];
  }
  norm = Math.sqrt(norm);
  if (!(norm > 0)) return null;
  const embedding = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) embedding[i] = data[i] / norm;
  return embedding;
}

function postError(id, err) {
  post({ id, type: 'error', message: err instanceof Error ? err.message : String(err) });
}

self.onmessage = async (event) => {
  const message = event.data;
  if (!message || typeof message.id !== 'number') return;
  try {
    if (message.type === 'init') {
      if (!initPromise) initPromise = init();
      await initPromise;
      post({ id: message.id, type: 'ready', embeddingSize: 192 });
      return;
    }
    if (message.type === 'embedWindows') {
      if (!initPromise) initPromise = init();
      await initPromise;
      const pcm = message.pcm;
      if (!(pcm instanceof Int16Array) || pcm.length === 0) {
        post({ id: message.id, type: 'embeddings', embeddings: [], startSeconds: [] });
        return;
      }
      const rate = Number(message.sampleRate) > 0 ? Number(message.sampleRate) : TARGET_RATE;
      const pcm16 = rate === TARGET_RATE ? pcm : resample(pcm, rate, TARGET_RATE);
      const window = Math.round((message.windowSeconds || DEFAULT_WINDOW_SECONDS) * TARGET_RATE);
      const hop = Math.round((message.hopSeconds || DEFAULT_HOP_SECONDS) * TARGET_RATE);
      const minimum = Math.round(MIN_WINDOW_SECONDS * TARGET_RATE);
      const embeddings = [];
      const startSeconds = [];
      if (pcm16.length <= window) {
        const embedding = await embedWindow(pcm16);
        if (embedding) {
          embeddings.push(embedding);
          startSeconds.push(0);
        }
      } else {
        for (let start = 0; start < pcm16.length; start += hop) {
          const end = Math.min(pcm16.length, start + window);
          if (end - start < minimum) break;
          const embedding = await embedWindow(pcm16.subarray(start, end));
          if (embedding) {
            embeddings.push(embedding);
            startSeconds.push(start / TARGET_RATE);
          }
          if (end === pcm16.length) break;
        }
      }
      post(
        { id: message.id, type: 'embeddings', embeddings, startSeconds },
        embeddings.map((embedding) => embedding.buffer),
      );
      return;
    }
    postError(message.id, new Error(`unknown request type: ${String(message.type)}`));
  } catch (err) {
    // A failed init must not poison later retries.
    if (message.type === 'init' || !session) initPromise = null;
    postError(message.id, err);
  }
};
