# Models Directory

This directory contains model files used by the application.

## Files

### silero_vad.onnx
Silero VAD (Voice Activity Detection) model (~2.2MB). Used by the desktop (Tauri) audio
pipeline to detect speech in real-time and filter out silence/noise before sending audio
to the Whisper transcription server.

- Source: https://github.com/snakers4/silero-vad
- Input: 512 samples at 16kHz (32ms frames)
- Output: Speech probability (0.0-1.0)
- Stateful: carries hidden state [2, 1, 128] across frames

### ONNX Runtime WASM files
These files are required by `onnxruntime-web` for running inference in the browser/Tauri webview:

- `ort-wasm-simd-threaded.wasm` — main WASM binary (SIMD+threading)
- `ort-wasm-simd-threaded.jsep.wasm` — JavaScript Engine Sidecar Plugin
- `ort-wasm-simd-threaded.mjs` — WASM module loader
- `ort-wasm-simd-threaded.jsep.mjs` — JSEP module loader
- `ort.wasm.min.mjs` — the ONNX Runtime Web JS module; the speaker worker imports it by URL

These are copied from `node_modules/onnxruntime-web/dist/` during setup.
When upgrading `onnxruntime-web`, re-copy these files to this directory
(`src/lib/speaker/__tests__/speaker-assets.test.ts` fails when `ort.wasm.min.mjs` drifts).

### speaker_ecapa_voxceleb_fp16.onnx
Speaker-embedding model (42.3 MB) used by the opt-in **Speaker Labels** feature. It runs in a
Web Worker (`public/workers/speaker-worker.mjs`), never on the main thread.

- Source: [Pawls2theWall/equivl-ecapa-voxceleb-onnx](https://huggingface.co/Pawls2theWall/equivl-ecapa-voxceleb-onnx)
  — an ONNX export of SpeechBrain's `spkrec-ecapa-voxceleb` (trained on VoxCeleb 1 + 2)
- Licence: Apache-2.0 (the weights are SpeechBrain's; cite SpeechBrain, arXiv:2106.04624)
- Input: `waveform` float32 `[1, samples]`, 16 kHz mono (the filterbank front end is inside the graph)
- Output: `embedding` float32 `[192]`; compare two with cosine similarity
- sha256: `c59760b0a30dd905e3757cbb9ddf5dde22f9a099dc3e74de77c263cbb202e67c`