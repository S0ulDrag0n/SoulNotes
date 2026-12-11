#!/usr/bin/env node
/**
 * tts-smoke.mjs — SoulNotes Phase-0 TTS verification for audio.cpp
 * (plans/audiocpp-stt-migration.md §4.2 step-0 smoke test + §14 Phase 0).
 *
 * SANCTIONED PHASE-0 DELIVERABLE — verification only. This script performs NO
 * repo changes and mutates no server state: it only issues GET requests and
 * POST /v1/audio/speech (+ POST /v1/audio/transcriptions under --stt-spot).
 * It NEVER calls /v1/models/load, /v1/models/unload, /v1/ui/*, or any admin route.
 * Successful audio lands in the OS temp dir — never in the repo.
 *
 * Usage:
 *   node scripts/tts-smoke.mjs [--stt-spot] [baseUrl]
 *
 *   baseUrl defaults to http://10.61.46.95:10109
 *   --stt-spot reconfirms the STT surface (GET /health already runs always;
 *   adds a 16 kHz silent-WAV batch transcription against nemotron-asr-stream).
 *
 * Requirements: node >= 18 (global fetch). No npm dependencies.
 *
 * Exit codes: 0 = at least one ladder model produced audio; 2 = none did
 * (TTS sub-phase halt per §4.2 gate); 3 = usage error.
 */

const argv = process.argv.slice(2);
const STT_SPOT = argv.includes('--stt-spot');
const pos = argv.filter((a) => !a.startsWith('--'));
const BASE = (pos[0] || 'http://10.61.46.95:10109').replace(/\/+$/, '');

const TTS_LADDER = ['breeze-tts2', 'higgs-audio-v3-tts', 'vibevoice-tts'];
const TTS_TEXT = 'Hello, this is a test of the speech synthesis system.';
const STT_MODEL = 'nemotron-asr-stream';
const VOICE_ENDPOINTS = ['/v1/voices', '/v1/audio/voices'];
const CALL_TIMEOUT_MS = 240_000; // generous — cold model loads can take tens of seconds

const log = (...a) => console.log(...a);
const h2 = (t) => log(`\n${'='.repeat(78)}\n${t}\n${'='.repeat(78)}`);

function fmtJson(x, max = 6000) {
  let s;
  try { s = JSON.stringify(x, null, 2); } catch { s = String(x); }
  if (s === undefined) s = 'undefined';
  return s.length > max ? `${s.slice(0, max)}\n…[truncated ${s.length - max} chars]` : s;
}

function truncText(s, n = 400) {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…[+${t.length - n} chars]` : t;
}

async function timedFetch(url, opts = {}) {
  const t0 = Date.now();
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  return { res, ms: Date.now() - t0 };
}

async function bodySnippet(res, limit = 600) {
  try { return truncText(await res.clone().text(), limit); }
  catch { return '<unreadable body>'; }
}

function hex(buf, n = 12) {
  return Array.from(new Uint8Array(buf, 0, Math.min(n, buf.byteLength)))
    .map((b) => b.toString(16).padStart(2, '0')).join(' ');
}

/** Parse a canonical RIFF/WAVE header; null when the bytes are not WAV. */
function parseWavHead(buf) {
  const dv = new DataView(buf);
  const tag = (o, n) => {
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(dv.getUint8(o + i));
    return s;
  };
  if (buf.byteLength < 44 || tag(0, 4) !== 'RIFF' || tag(8, 4) !== 'WAVE') return null;
  let fmtOff = -1;
  let off = 12;
  while (off + 8 <= Math.min(buf.byteLength, 1024)) {
    const id = tag(off, 4);
    const sz = dv.getUint32(off + 4, true);
    if (id === 'fmt ') { fmtOff = off + 8; break; }
    off += 8 + sz + (sz & 1);
  }
  if (fmtOff < 0 || fmtOff + 16 > buf.byteLength) return null;
  return {
    riff: true,
    fmt: true,
    audioFormat: dv.getUint16(fmtOff, true),
    channels: dv.getUint16(fmtOff + 2, true),
    sampleRate: dv.getUint32(fmtOff + 4, true),
    bits: dv.getUint16(fmtOff + 14, true),
  };
}

/** Minimal ID3v2 / MPEG frame-sync sniff (is this actually mp3?). */
function sniffMp3(buf) {
  const u8 = new Uint8Array(buf);
  if (u8.length >= 3 && u8[0] === 0x49 && u8[1] === 0x44 && u8[2] === 0x33) return true; // ID3
  for (let i = 0; i < Math.min(u8.length - 1, 1024); i++) {
    if (u8[i] === 0xff && (u8[i + 1] & 0xe0) === 0xe0) return true;
  }
  return false;
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

function resolveRef(spec, openapi) {
  if (!spec || typeof spec !== 'object') return spec;
  if (typeof spec.$ref === 'string') {
    const segs = spec.$ref.replace(/^#\//, '').split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
    let cur = openapi;
    for (const s of segs) { cur = cur?.[s]; if (cur === undefined) return undefined; }
    return cur;
  }
  if (spec.allOf && Array.isArray(spec.allOf)) {
    const props = {}; let req = [];
    for (let part of spec.allOf) {
      part = resolveRef(part, openapi);
      Object.assign(props, part?.properties ?? {});
      req = req.concat(part?.required ?? []);
    }
    return { type: 'object', properties: props, required: [...new Set(req)] };
  }
  return spec;
}

function sampleValueFor(name, prop) {
  if (prop && Array.isArray(prop.enum) && prop.enum.length) {
    const prefer = ['alloy', 'mp3', 'wav', 'pcm'];
    const hit = prefer.find((p) => prop.enum.map(String).includes(p));
    return hit ?? prop.enum[0];
  }
  if (/response_?format/i.test(name)) return 'mp3';
  if (/voice|speaker/i.test(name)) return 'alloy';
  switch (prop?.type) {
    case 'string': return 'x';
    case 'integer': case 'number': return 1;
    case 'boolean': return false;
    case 'array': return [];
    default: return 'x';
  }
}

function resolveVoicesFromSchema(bodySchema, openapi) {
  const found = [];
  const props = bodySchema?.properties ?? {};
  for (const [k, vRaw] of Object.entries(props)) {
    const v = resolveRef(vRaw, openapi);
    if (/voice|speaker/i.test(k) && v && Array.isArray(v.enum) && v.enum.length) {
      found.push({ field: k, enum: v.enum.map(String) });
    }
  }
  return found;
}

function walkVoiceEnums(node, pathStr, out, depth = 0) {
  if (depth > 6 || !node || typeof node !== 'object') return;
  if (/voice|speaker/i.test(String(pathStr)) && Array.isArray(node.enum) && node.enum.length) {
    out.push({ path: pathStr, enum: node.enum.map(String).slice(0, 30) });
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'enum') continue;
    if (v && typeof v === 'object') walkVoiceEnums(v, `${pathStr}/${k}`, out, depth + 1);
  }
}

async function getJson(url) {
  const { res, ms } = await timedFetch(url, { method: 'GET' });
  const ct = res.headers.get('content-type') || '';
  if (!res.ok) return { ok: false, status: res.status, ms, snippet: await bodySnippet(res) };
  if (!ct.includes('json')) return { ok: false, status: res.status, ms, snippet: `non-JSON content-type: ${ct}` };
  try { return { ok: true, status: res.status, ms, json: await res.json() }; }
  catch (e) { return { ok: false, status: res.status, ms, snippet: `json parse failed: ${e}` }; }
}

// ---------------------------------------------------------------------------
// (a) GET /health
// ---------------------------------------------------------------------------
async function getHealth() {
  h2(`STEP A — GET ${BASE}/health`);
  const r = await getJson(`${BASE}/health`);
  if (r.ok) log(`HTTP ${r.status} (${r.ms} ms)\n${fmtJson(r.json)}`);
  else log(`FAILED HTTP ${r.status} (${r.ms ?? '?'} ms): ${r.snippet}`);
  return r;
}

// ---------------------------------------------------------------------------
// (b) GET /v1/models  (+ ?include_params=true per plan §4.2/§4.3)
// ---------------------------------------------------------------------------
function normalizeModels(json) {
  const raw = Array.isArray(json) ? json : json?.data || json?.models || [];
  return (Array.isArray(raw) ? raw : []).map((m) => ({
    id: m?.id ?? m?.model_id ?? m?.name ?? '(unknown)',
    task: m?.task ?? m?.modality ?? m?.type,
    mode: m?.mode ?? m?.device ?? m?.backend,
    loaded: m?.loaded ?? m?.resident ?? m?.ready,
    raw: m,
  }));
}

function printModelTable(models) {
  const pad = (s, n) => String(s ?? '').padEnd(n);
  log(pad('id', 28) + pad('task', 16) + pad('mode', 12) + 'loaded');
  for (const m of models) log(pad(m.id, 28) + pad(m.task, 16) + pad(m.mode, 12) + String(m.loaded ?? '-'));
}

async function getModels() {
  h2(`STEP B — GET ${BASE}/v1/models`);
  let r = await getJson(`${BASE}/v1/models`);
  if (r.ok) {
    const models = normalizeModels(r.json);
    log(`HTTP ${r.status} (${r.ms} ms) — ${models.length} model(s):`);
    printModelTable(models);
  } else {
    log(`/v1/models FAILED HTTP ${r.status}: ${r.snippet} — falling back to /health models array`);
    const rH = await getJson(`${BASE}/health`);
    const models = normalizeModels(rH.ok ? (rH.json?.models ?? rH.json) : []);
    log(`health fallback — ${models.length} model(s):`);
    printModelTable(models);
    r = { ok: true, models, includeParams: null };
    return r;
  }

  let includeParams = null;
  try {
    const rp = await getJson(`${BASE}/v1/models?include_params=true`);
    if (rp.ok) {
      includeParams = rp.json;
      const pm = normalizeModels(rp.json);
      log(`\nGET /v1/models?include_params=true (${rp.ms} ms) — per-model params:`);
      log(fmtJson(includeParams, 12000));
      const withParams = pm.filter((m) => m.raw && Object.keys(pick(m.raw, ['params', 'parameters', 'config', 'voices', 'supported_voices', 'voice']) || m.raw.params || m.raw.parameters || m.raw.voices || m.raw.supported_voices || m.raw.voice)).length;
      log(`(models carrying params/voices metadata: ${withParams}/${pm.length})`);
    } else {
      log(`\nGET /v1/models?include_params=true FAILED HTTP ${rp.status}: ${rp.snippet}`);
    }
  } catch (e) { log(`\nGET /v1/models?include_params=true threw: ${e}`); }

  return { ok: true, models: normalizeModels(r.json), includeParams };
}

// ---------------------------------------------------------------------------
// (c) openapi.json — extract the /v1/audio/speech contract
// ---------------------------------------------------------------------------
function extractSpeechContract(openapi) {
  const pathItem = openapi?.paths?.['/v1/audio/speech'];
  const post = pathItem?.post ?? pathItem?.get;
  const out = { contract: null, rawJson: null, errors: [] };
  if (!post) { out.errors.push('openapi.json has no paths./v1/audio/speech operation'); return out; }
  const ctJson = post.requestBody?.content?.['application/json'];
  const spec = resolveRef(ctJson?.schema, openapi);
  const required = Array.isArray(spec?.required) ? spec.required : [];
  const props = {};
  for (const [k, vRaw] of Object.entries(spec?.properties ?? {})) {
    const v = resolveRef(vRaw, openapi);
    props[k] = {
      type: v?.type,
      enum: Array.isArray(v?.enum) ? v.enum : undefined,
      default: v?.default,
      format: v?.format,
      description: typeof v?.description === 'string' ? truncText(v.description, 160) : undefined,
    };
  }
  const responses = {};
  for (const [code, rRaw] of Object.entries(post.responses ?? {})) {
    const r = resolveRef(rRaw, openapi);
    responses[code] = {
      description: truncText(r?.description, 120),
      contentTypes: Object.keys(r?.content ?? {}),
      schema: r?.content ? Object.fromEntries(Object.entries(r.content).map(([k, c]) => [k, pick(resolveRef(c?.schema, openapi) ?? {}, ['type', 'format', 'enum'])])) : {},
    };
  }
  const voiceFields = resolveVoicesFromSchema(spec, openapi);
  const voiceEnums = [];
  walkVoiceEnums(pathItem, 'paths./v1/audio/speech', voiceEnums);
  if (openapi?.paths?.['/v1/voices']) voiceEnums.push({ path: 'paths./v1/voices (endpoint exists)', enum: [] });
  if (openapi?.paths?.['/v1/audio/voices']) voiceEnums.push({ path: 'paths./v1/audio/voices (endpoint exists)', enum: [] });
  out.contract = { required, properties: props, responses, voiceFields, voiceEnums };
  out.rawJson = JSON.stringify({ 'paths./v1/audio/speech': pathItem }, null, 2);
  return out;
}

async function openapiContract() {
  h2(`STEP C — openapi contract: POST /v1/audio/speech`);
  const r = await getJson(`${BASE}/openapi.json`);
  if (!r.ok) {
    log(`openapi.json unreachable (HTTP ${r.status}): ${r.snippet}`);
    return { contract: null, rawJson: null, errors: ['openapi.json unreachable'] };
  }
  log(`openapi.json fetched (${r.ms} ms, openapi=${r.json?.openapi ?? r.json?.swagger ?? '?'})`);
  const ex = extractSpeechContract(r.json);
  log(`\n--- extracted /v1/audio/speech contract (trimmed) ---\n${fmtJson(ex.contract, 8000)}`);
  return ex;
}

// ---------------------------------------------------------------------------
// voice discovery (schema enums → include_params → /v1/voices endpoints)
// ---------------------------------------------------------------------------
async function discoverVoice(contractEx, modelsInfo) {
  const notes = [];
  const fromSchema = contractEx?.contract?.voiceFields ?? [];
  for (const vf of fromSchema) {
    notes.push(`openapi voice field "${vf.field}" enum: [${vf.enum.join(', ')}]`);
    if (vf.enum.includes('alloy')) return { voice: 'alloy', how: notes[notes.length - 1], notes };
    return { voice: String(vf.enum[0]), how: notes[notes.length - 1], notes };
  }
  const ip = modelsInfo?.includeParams;
  if (ip !== null && ip !== undefined) {
    const enums = [];
    walkVoiceEnums(ip, 'v1/models?include_params=true', enums);
    for (const e of enums) notes.push(`${e.path} → [${e.enum.join(', ')}]`);
    if (enums.length) {
      const all = enums[0].enum.map(String);
      const v = all.includes('alloy') ? 'alloy' : all[0];
      return { voice: v, how: `include_params voice enum (${enums[0].path})`, notes };
    }
    notes.push('include_params contained no voice/speaker enums');
  }
  for (const ep of VOICE_ENDPOINTS) {
    try {
      const r = await getJson(`${BASE}${ep}`);
      if (r.ok) {
        notes.push(`GET ${ep} → HTTP ${r.status} body: ${truncText(JSON.stringify(r.json), 500)}`);
        const arr = Array.isArray(r.json) ? r.json : r.json?.data || r.json?.voices || [];
        const first = Array.isArray(arr) ? arr.map((x) => (typeof x === 'string' ? x : x?.id ?? x?.name ?? x?.voice)).find(Boolean) : undefined;
        if (first) return { voice: String(first), how: `GET ${ep}`, notes };
      } else {
        notes.push(`GET ${ep} → HTTP ${r.status}: ${r.snippet}`);
      }
    } catch (e) { notes.push(`GET ${ep} threw: ${e}`); }
  }
  notes.push('voice discovery exhausted (schema enum, include_params, /v1/voices, /v1/audio/voices)');
  return { voice: null, how: 'none found', notes };
}

// ---------------------------------------------------------------------------
// (d) TTS call + ladder walk
// ---------------------------------------------------------------------------
async function saveToTemp(buf, name) {
  try {
    const os = await import('node:os');
    const path = await import('node:path');
    const fs = await import('node:fs/promises');
    const file = path.join(os.tmpdir(), name);
    await fs.writeFile(file, Buffer.from(buf));
    return file;
  } catch (e) { return `save failed: ${e}`; }
}

async function ttsCall(model, body, saveTag) {
  const t0 = Date.now();
  const rec = { model, requestBody: body };
  try {
    const { res, ms } = await timedFetch(`${BASE}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'audio/mpeg, audio/*, audio/wav, */*' },
      body: JSON.stringify(body),
    });
    const ct = res.headers.get('content-type') || '';
    rec.status = res.status;
    rec.contentType = ct;
    rec.ms = ms;
    if (!res.ok) {
      rec.error = await bodySnippet(res, 500);
      log(`  ✗ ${model} [${saveTag}] HTTP ${res.status} (${ms} ms) ct="${ct}" body: ${truncText(rec.error, 220)}`);
      return rec;
    }
    const buf = await res.arrayBuffer();
    rec.bytes = buf.byteLength;
    rec.hex12 = hex(buf);
    rec.wav = parseWavHead(buf);
    rec.mp3Looks = sniffMp3(buf);
    rec.ok = buf.byteLength >= 1024;
    if (rec.ok && saveTag.startsWith('call')) {
      const ext = ct.includes('mpeg') ? 'mp3' : ct.includes('wav') ? 'wav' : rec.mp3Looks ? 'mp3' : 'audio';
      rec.saved = await saveToTemp(buf, `soulnotes-tts-smoke-${model}-${saveTag}.${ext}`);
    }
    const wavStr = rec.wav
      ? `WAV fmt=${rec.wav.audioFormat} sr=${rec.wav.sampleRate} ch=${rec.wav.channels} bits=${rec.wav.bits}`
      : rec.mp3Looks ? 'mp3-sync' : 'not-WAV';
    log(`  ${rec.ok ? '✓' : '✗'} ${model} [${saveTag}] HTTP ${res.status} (${ms} ms) ct="${ct}" bytes=${buf.byteLength} ${wavStr} first12=${rec.hex12} saved=${rec.saved ?? '-'}`);
    return rec;
  } catch (e) {
    rec.status = null;
    rec.ms = Date.now() - t0;
    rec.error = String(e?.name ?? 'Error') + ': ' + String(e?.cause?.message ?? e?.message ?? e);
    log(`  ✗ ${model} [${saveTag}] threw after ${rec.ms} ms: ${rec.error}`);
    return rec;
  }
}

function audioOk(rec) { return !!rec && rec.status === 200 && rec.bytes >= 1024; }

async function runLadder(modelsInfo, contractEx) {
  h2(`STEP D — TTS fallback ladder walk (ladder: ${TTS_LADDER.join(' → ')})`);
  const present = new Set(modelsInfo.models.map((m) => String(m.id)));
  const known = modelsInfo.models.length > 0;
  const ladder = known ? TTS_LADDER.filter((m) => present.has(m)) : TTS_LADDER;
  const skipped = known ? TTS_LADDER.filter((m) => !present.has(m)) : [];
  if (!known) log('NOTE: model list unavailable — probing the whole ladder anyway.');
  if (skipped.length) log(`Skipping (absent from /v1/models): ${skipped.join(', ')}`);
  if (!ladder.length) {
    log('Ladder is empty after presence filtering — probing the whole ladder anyway.');
    ladder.push(...TTS_LADDER);
  }

  // First probe call without a voice (schema may not require one).
  const baseBody = (m, extra = {}) => ({ model: m, input: TTS_TEXT, ...extra });
  const discovered = await discoverVoice(contractEx, modelsInfo);
  log(`\nVoice discovery: ${discovered.how}`);
  for (const n of discovered.notes) log(`  • ${n}`);

  const results = [];
  let winner = null;
  for (const model of ladder) {
    h2(`LADDER MODEL — ${model}`);
    let rec = await ttsCall(model, baseBody(model), 'call1-cold');
    if (rec.status === 200 && audioOk(rec)) {
      rec.warm = await ttsCall(model, baseBody(model), 'call2-warm');
      results.push(rec);
      if (!winner) winner = rec;
      continue;
    }
    const voiceReq = (rec.status >= 400 && /voice/i.test(rec.error ?? '')) ||
      (contractEx?.contract?.required ?? []).some((f) => /voice|speaker/i.test(f));
    if (!audioOk(rec) && voiceReq) {
      if (!discovered.voice) {
        log(`  → ${model} appears to REQUIRE a voice but none was discoverable — recording error, continuing ladder.`);
        results.push(rec);
        continue;
      }
      log(`  → voice required/rejected — retrying with voice="${discovered.voice}" (${discovered.how})`);
      const withVoice = baseBody(model, { voice: discovered.voice });
      const rec2 = await ttsCall(model, withVoice, 'call1-cold-voice');
      if (audioOk(rec2)) rec2.warm = await ttsCall(model, withVoice, 'call2-warm-voice');
      results.push(rec);
      if (audioOk(rec2)) { rec2.voiceUsed = discovered.voice; results.push(rec2); if (!winner) winner = rec2; }
      else results.push(rec2);
      continue;
    }
    results.push(rec);
  }

  // response_format variants on the FIRST successful model only.
  if (winner) {
    const withVoice = winner.voiceUsed ? { voice: winner.voiceUsed } : {};
    h2(`STEP D2 — response_format variants on winner "${winner.model}"`);
    winner.fmtVariants = [];
    for (const fmt of ['mp3', 'pcm']) {
      const body = baseBody(winner.model, { response_format: fmt, ...withVoice });
      const rec = await ttsCall(winner.model, body, `fmt-${fmt}`);
      const parsed = rec.wav ? `WAV sr=${rec.wav.sampleRate} ch=${rec.wav.channels} bits=${rec.wav.bits} fmtTag=${rec.wav.audioFormat}` : rec.mp3Looks ? 'mp3-sync' : 'unknown';
      log(`    response_format=${fmt} → status=${rec.status} ct="${rec.contentType}" bytes=${rec.bytes ?? '-'} ${parsed} first12=${rec.hex12 ?? '-'}`);
      winner.fmtVariants.push({ response_format: fmt, status: rec.status, contentType: rec.contentType, bytes: rec.bytes, wav: rec.wav, mp3Looks: rec.mp3Looks, hex12: rec.hex12, error: rec.error });
    }
  }
  return { results, winner, skipped };
}

function printResultsTable(results) {
  h2('STEP E — RESULTS TABLE');
  const pad = (s, n) => String(s ?? '').padEnd(n);
  log(pad('model', 24) + pad('call', 20) + pad('status', 8) + pad('ms', 8) + pad('ct', 22) + pad('bytes', 9) + 'wav(sr/ch/bits)');
  for (const r of results) {
    const rows = [r, r.warm].filter(Boolean);
    for (const c of rows) {
      const callTag = c === r.warm ? 'call2-warm' : (r.requestBody && Object.keys(r.requestBody).includes('voice') && c === r ? 'call1-cold+v' : 'call1-cold');
      const wav = c.wav ? `${c.wav.sampleRate}/${c.wav.channels}/${c.wav.bits}` : (c.mp3Looks ? 'mp3' : c.error ? 'ERR' : '-');
      log(pad(c.model, 24) + pad(callTag, 20) + pad(c.status, 8) + pad(c.ms, 8) + pad(truncText(c.contentType, 20), 22) + pad(c.bytes ?? '-', 9) + wav);
    }
  }
  for (const r of results) {
    if (r.error) log(`  error ${r.model} [${JSON.stringify(r.requestBody)}]: ${truncText(r.error, 300)}`);
    const vs = r.warm?.bytes;
    if (vs !== undefined) log(`  bytes ${r.model} call2-warm=${vs}`);
    log(`  body  ${r.model}: ${JSON.stringify(r.requestBody)}`);
    if (r.warm?.requestBody) log(`  body  ${r.model} (warm): ${JSON.stringify(r.warm.requestBody)}`);
  }
}

// ---------------------------------------------------------------------------
// --stt-spot — STT reconfirm (plan §14 Phase 0)
// ---------------------------------------------------------------------------
function buildSilentWav16k(seconds = 0.5) {
  const sr = 16000;
  const n = Math.max(1, Math.floor(sr * seconds));
  const dataBytes = n * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);  // PCM
  buf.writeUInt16LE(1, 22);  // mono
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

async function sttSpotCheck() {
  h2('STEP F — STT SPOT-CHECK (--stt-spot): silent 16 kHz WAV → POST /v1/audio/transcriptions');
  const wav = buildSilentWav16k(0.5);
  log(`silent WAV: ${wav.length} bytes (0.5 s @ 16 kHz mono s16le, all zeros)`);
  let text = null;
  try {
    const form = new FormData();
    form.append('model', STT_MODEL);
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'silent-16k.wav');
    const t0 = Date.now();
    const res = await fetch(`${BASE}/v1/audio/transcriptions`, { method: 'POST', body: form, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    const ms = Date.now() - t0;
    const bodyText = await res.text();
    log(`HTTP ${res.status} (${ms} ms) ct="${res.headers.get('content-type')}" body: ${truncText(bodyText, 500)}`);
    try { text = JSON.parse(bodyText)?.text ?? null; } catch { /* non-JSON */ }
    const pass = res.status === 200;
    log(`STT reconfirm: ${pass ? 'PASS' : 'FAIL'} — HTTP ${res.status}, text=${JSON.stringify(text)}`);
    return { pass, status: res.status, ms, text };
  } catch (e) {
    log(`STT reconfirm threw: ${e?.name}: ${e?.cause?.message ?? e?.message ?? e}`);
    return { pass: false, status: null, error: String(e) };
  }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main() {
  log(`SoulNotes Phase-0 TTS smoke — audio.cpp verification`);
  log(`base=${BASE}  node=${process.version}  stt-spot=${STT_SPOT}  ${new Date().toISOString()}`);
  log('read-only + speech POSTs only: NO /v1/models/load|unload, NO /v1/ui/*, NO admin routes.');

  const health = await getHealth();
  const modelsInfo = await getModels();
  const contractEx = await openapiContract();
  const { results, winner, skipped } = await runLadder(modelsInfo, contractEx);
  printResultsTable(results);

  const stt = STT_SPOT ? await sttSpotCheck() : { ran: false };

  h2('STEP G — VERDICT');
  if (winner) {
    const body = winner.voiceUsed ? { model: winner.model, input: '<text>', voice: winner.voiceUsed } : { model: winner.model, input: '<text>' };
    log(`VERDICT: TTS PIN = ${winner.model}`);
    log(`  working request shape: POST ${BASE}/v1/audio/speech`);
    log(`    ${JSON.stringify(body)}`);
    log(`  cold=${winner.ms} ms  warm=${winner.warm?.ms ?? '-'} ms  bytes=${winner.bytes}  ct="${winner.contentType}"`);
    log(`  audio: ${winner.wav ? `WAV sr=${winner.wav.sampleRate} ch=${winner.wav.channels} bits=${winner.wav.bits}` : winner.mp3Looks ? 'mp3' : 'unparsed'}`);
    if (winner.fmtVariants?.length) {
      const baseLooksMp3 = winner.mp3Looks, baseIsWav = !!winner.wav;
      for (const v of winner.fmtVariants) {
        const kind = v.wav ? `WAV sr=${v.wav.sampleRate} ch=${v.wav.channels} bits=${v.wav.bits} fmtTag=${v.wav.audioFormat}` : v.mp3Looks ? 'mp3' : 'unknown';
        log(`  response_format="${v.response_format}" → status=${v.status} ct="${v.contentType}" bytes=${v.bytes ?? '-'} ${kind}`);
      }
      const sameShape = winner.fmtVariants.every((v) => (!!v.wav === baseIsWav) && (v.mp3Looks === baseLooksMp3) && (v.contentType === winner.contentType));
      log(`  response_format honored? ${sameShape ? 'NO — content-type/header bytes unchanged across mp3|pcm (ignored → same container)' : 'PARTIAL/YES — response shape changed between variants (see lines above)'}`);
      log(`  baseline (no response_format) was: ct="${winner.contentType}" ${baseIsWav ? 'WAV' : baseLooksMp3 ? 'mp3' : 'unknown'}`);
    }
  } else {
    log('VERDICT: NO TTS MODEL PRODUCED AUDIO — TTS sub-phase HALTS per plan §4.2 (STT phases unaffected).');
  }
  log(`ladder skipped (absent from /v1/models): ${skipped.length ? skipped.join(', ') : 'none'}`);
  if (STT_SPOT) log(`STT reconfirm: ${stt.pass ? 'PASS' : 'FAIL'} (HTTP ${stt.status}, ${stt.ms} ms, text=${JSON.stringify(stt.text)})`);
  else log('STT reconfirm: not run (pass --stt-spot)');

  process.exit(winner ? 0 : 2);
}

main().catch((e) => {
  console.error('FATAL:', e?.cause?.stack ?? e?.stack ?? e);
  process.exit(3);
});
