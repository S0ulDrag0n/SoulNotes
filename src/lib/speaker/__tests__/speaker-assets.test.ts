// Vitest globals are available - no explicit imports needed
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

// Guards the speaker-label model + runtime files the worker loads by URL.
//
// `public/models/speaker_ecapa_voxceleb_fp16.onnx` is the ECAPA-TDNN export
// from Pawls2theWall/equivl-ecapa-voxceleb-onnx (Apache-2.0; SpeechBrain
// weights). A different file means different score scales: the matching
// thresholds in src/lib/speaker/identity-service.ts were calibrated on this
// exact model, so an intentional swap must re-verify them on real voices.
describe('speaker-label assets', () => {
  const models = (name: string) => join(process.cwd(), 'public', 'models', name);

  it('ships the known ECAPA export byte-for-byte', () => {
    const buf = readFileSync(models('speaker_ecapa_voxceleb_fp16.onnx'));
    expect(buf.byteLength).toBe(42_324_080);
    // sha256 published with the model (Hugging Face LFS pointer).
    expect(createHash('sha256').update(buf).digest('hex')).toBe(
      'c59760b0a30dd905e3757cbb9ddf5dde22f9a099dc3e74de77c263cbb202e67c',
    );
  });

  it('ships the worker and an ONNX Runtime JS module matching the installed version', () => {
    // The worker imports ORT from /models/ (it cannot resolve npm packages),
    // so its JS module must track node_modules like the wasm glue already does.
    const shipped = readFileSync(models('ort.wasm.min.mjs'));
    const installed = readFileSync(
      join(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist', 'ort.wasm.min.mjs'),
    );
    expect(shipped.equals(installed)).toBe(true);
    expect(existsSync(join(process.cwd(), 'public', 'workers', 'speaker-worker.mjs'))).toBe(true);
  });
});
