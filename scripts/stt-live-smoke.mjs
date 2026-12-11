// ---------------------------------------------------------------------------
// scripts/stt-live-smoke.mjs — prove the `/live` path streams, with NO microphone
// ---------------------------------------------------------------------------
// Live capture normally needs a human at a mic, so this script stands in for one:
// it synthesizes speech with the audio.cpp server's own TTS, resamples it to the
// 16kHz s16le mono the `/live` contract declares, pushes it at a 100ms cadence,
// and reports WHEN partial deltas arrive relative to the push and how long the
// final takes after commit.
//
//   node scripts/stt-live-smoke.mjs                            # web relay via next dev/start
//   node scripts/stt-live-smoke.mjs --app http://127.0.0.1:3457
//   node scripts/stt-live-smoke.mjs --direct                   # skip the app, call /live raw
//   node scripts/stt-live-smoke.mjs --text "..." --language en
//
// `--app` mode exercises the shipped web path (POST /api/stt/live + the SSE leg),
// which is the same route half the browser uses. Desktop's half is the in-app Rust
// relay (src-tauri/src/stt_live.rs) and needs the desktop app — its contract is
// covered by `cargo test -p app --lib` plus the manual QA checklist in
// plans/audiocpp-stt-migration.md.
//
// Healthy shape (measured on the LAN server, 2026-12-11): first delta <1s into a
// 15s push, many deltas during it, final within ~50ms of commit. If the first
// delta only appears AFTER the whole push, the body is not arriving incrementally
// (or the utterance is simply too short for the model to window).
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
function flag(name) {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? null : args[i + 1] ?? '';
}
const APP = (flag('app') ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const AUDIO = (flag('server') ?? process.env.STT_BASE_URL ?? 'http://10.61.46.95:10109').replace(/\/$/, '');
const MODEL = flag('model') || process.env.STT_TRANSCRIBE_MODEL || 'nemotron-asr-stream';
const LANGUAGE = flag('language') || process.env.STT_TRANSCRIBE_LANGUAGE || 'en';
const DIRECT = args.includes('--direct');
// The sample sentence follows --language: feeding English audio to a zh-CN pin
// makes the model hallucinate, which looks like a broken transport but isn't.
const ZH_TEXT =
  '大家早上好。感谢大家临时参加会议。我想先介绍一下本季度的营收情况，' +
  '然后再说明部署流程做了哪些改动，请把问题留到最后再提问。';
const EN_TEXT =
  'Good morning everyone. Thank you for joining on short notice today. I want to walk ' +
    'you through the quarterly numbers, and then I will explain what changed in the ' +
    'deployment pipeline. Please hold your questions until the end of the presentation.';
const TEXT = flag('text') || (LANGUAGE.toLowerCase().startsWith('zh') ? ZH_TEXT : EN_TEXT);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TARGET_RATE = 16000; // what buildLiveQuery declares — keep them in lockstep

// --- audio.cpp TTS → raw s16le mono at TARGET_RATE --------------------------

/** Minimal RIFF reader: the server always answers speech with 24kHz mono s16 WAV. */
function readWav(wav) {
  if (wav.toString('ascii', 0, 4) !== 'RIFF') throw new Error('TTS reply is not a WAV');
  let rate = wav.readUInt32LE(24);
  let offset = 12;
  let data = null;
  while (offset + 8 <= wav.length) {
    const id = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (id === 'fmt ') rate = wav.readUInt32LE(offset + 12);
    if (id === 'data') {
      data = wav.subarray(offset + 8, offset + 8 + size);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (!data) throw new Error('WAV has no data chunk');
  const view = new Int16Array(data.buffer, data.byteOffset, data.byteLength >> 1);
  return { pcm: Int16Array.from(view), rate };
}

/** Linear resampler (a smoke test does not need the app's exact-carry filter). */
function resample(pcm, from, to) {
  if (from === to) return pcm;
  const ratio = from / to;
  const out = new Int16Array(Math.floor((pcm.length - 1) / ratio) + 1);
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const next = pcm[Math.min(i0 + 1, pcm.length - 1)] ?? 0;
    out[i] = Math.round(pcm[i0] * (1 - frac) + next * frac);
  }
  return out;
}

function toBytes(pcm) {
  const bytes = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) bytes.writeInt16LE(pcm[i], i * 2);
  return bytes;
}

async function synthesize() {
  const res = await fetch(`${AUDIO}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'breeze-tts2', voice: 'alloy', input: TEXT, response_format: 'wav' }),
  });
  if (!res.ok) throw new Error(`TTS ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const { pcm, rate } = readWav(Buffer.from(await res.arrayBuffer()));
  const at16 = resample(pcm, rate, TARGET_RATE);
  console.log(`speech: ${(at16.length / TARGET_RATE).toFixed(2)}s (${pcm.length} samples @${rate}Hz → ${at16.length} @${TARGET_RATE}Hz)`);
  return toBytes(at16);
}

// --- SSE frame reader (shared by both transports) ---------------------------

function parseFrames(buffer, onFrame) {
  let rest = buffer;
  let blank = rest.indexOf('\n\n');
  while (blank !== -1) {
    const block = rest.slice(0, blank);
    rest = rest.slice(blank + 2);
    blank = rest.indexOf('\n\n');
    let name = 'message';
    const data = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) name = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
    }
    if (data.length) onFrame(name, data.join(''));
  }
  return rest;
}

// --- transport A: the shipped web relay (app routes) ------------------------

async function runThroughApp(audio) {
  const opened = await (
    await fetch(`${APP}/api/stt/live`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'session', model: MODEL, language: LANGUAGE }),
    })
  ).json();
  if (!opened.session) throw new Error(`session failed: ${JSON.stringify(opened)}`);
  console.log(`relay: ${APP}/api/stt/live session=${opened.session}`);

  const events = [];
  const leg = await fetch(`${APP}/api/stt/live/stream?session=${opened.session}`, {
    headers: { accept: 'text/event-stream' },
  });
  if (!leg.ok) throw new Error(`stream ${leg.status}: ${(await leg.text()).slice(0, 200)}`);
  const pump = (async () => {
    const reader = leg.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = parseFrames(buffer, (name, data) => events.push({ name, data, at: Date.now() }));
    }
  })();

  const send = async (body) => {
    const res = await fetch(`${APP}/api/stt/live`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`action ${body.action} -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
  };

  await sleep(300); // let the downlink announce itself before any audio
  const push = async (bytes) => send({ action: 'audio', session: opened.session, audio_b64: bytes.toString('base64') });
  const finish = () => send({ action: 'commit', session: opened.session });
  const teardown = () => send({ action: 'close', session: opened.session }).catch(() => undefined);
  return { events, push, finish, teardown, done: pump };
}

// --- transport B: raw /live (bypasses this repo entirely) -------------------

async function runDirect(audio) {
  const url = new URL('/v1/audio/transcriptions/live', AUDIO);
  url.searchParams.set('model', MODEL);
  url.searchParams.set('sample_rate', String(TARGET_RATE));
  url.searchParams.set('channels', '1');
  url.searchParams.set('sample_format', 's16le');
  if (LANGUAGE && LANGUAGE !== 'auto') url.searchParams.set('language', LANGUAGE);

  const events = [];
  const controller = new AbortController();
  const FRAME = TARGET_RATE * 2 * 0.1; // 100ms of s16le mono
  let offset = 0;
  let pushed = 0;
  const body = new ReadableStream({
    async pull(frame) {
      if (offset >= audio.length) {
        pushed = Date.now();
        frame.close();
        return;
      }
      const end = Math.min(offset + FRAME, audio.length);
      const chunk = audio.subarray(offset, end);
      offset = end;
      frame.enqueue(new Uint8Array(chunk));
      await sleep(100);
    },
    cancel: () => controller.abort(),
  });

  console.log(`direct: ${url}`);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', accept: 'text/event-stream' },
    body,
    duplex: 'half',
    signal: controller.signal,
  });
  if (!res.ok) throw new Error(`POST /live -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const done = (async () => {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done: over, value } = await reader.read();
      if (over) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = parseFrames(buffer, (name, data) => events.push({ name, data, at: Date.now() }));
    }
  })();

  // The raw leg has no commit: the body closing IS the terminating chunk.
  return {
    events,
    push: async () => undefined, // already streamed by the body generator
    finish: async () => undefined,
    teardown: () => controller.abort(),
    done,
    pushStart: () => 0,
    pushedAt: () => pushed,
    streamPush: true,
  };
}

// --- driver -----------------------------------------------------------------

/**
 * Count translatable "units": CJK characters (Chinese/Japanese/Korean are not
 * space-separated) plus latin words. A naive whitespace split makes a perfect
 * Chinese transcript look like 5/1.
 */
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g;
function units(text) {
  const cjk = (text.match(CJK) ?? []).length;
  const latin = (text.replace(CJK, ' ').match(/[A-Za-z0-9]+/g) ?? []).length;
  return cjk + latin;
}

async function main() {
  console.log(`server=${AUDIO} model=${MODEL} language=${LANGUAGE}${DIRECT ? ' mode=--direct' : ` app=${APP}`}`);
  const audio = await synthesize();
  const transport = DIRECT ? await runDirect(audio) : await runThroughApp(audio);
  const frames = transport.events;

  const started = Date.now();
  const FRAME = TARGET_RATE * 2 * 0.1;
  if (transport.streamPush) {
    // --direct: the request body pushes at its own 100ms cadence; just wait out
    // the audio duration (the body closes itself = the terminating chunk).
    const seconds = (audio.length / FRAME) * 0.1;
    await sleep(Math.max(0, seconds * 1000 + 300 - (Date.now() - started)));
  } else {
    for (let i = 0; i < audio.length; i += FRAME) {
      await transport.push(audio.subarray(i, Math.min(i + FRAME, audio.length)));
      await sleep(100);
    }
  }
  const pushedAt = Date.now();
  console.log(`pushed ${(audio.length / (TARGET_RATE * 2)).toFixed(2)}s of audio`);
  await transport.finish();

  let firstDelta = null;
  let deltas = 0;
  let finalText = null;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && !finalText) {
    await sleep(100);
    for (const frame of frames.splice(0)) {
      if (frame.name === 'relay') {
        const parsed = JSON.parse(frame.data);
        if (parsed.type === 'relay.ready') continue;
        console.log(`  relay ${parsed.retryable ? 'fault (retryable)' : 'FAULT'}: ${parsed.message}`);
        continue;
      }
      let payload;
      try {
        payload = JSON.parse(frame.data);
      } catch {
        continue;
      }
      if (payload.type === 'transcript.text.delta') {
        deltas += 1;
        if (firstDelta === null) {
          firstDelta = frame.at - started;
          console.log(`  first delta after ${firstDelta}ms: "${payload.delta ?? payload.text ?? ''}"`);
        }
      } else if (payload.type === 'transcript.text.done') {
        finalText = payload.text ?? '';
        console.log(`  final +${((frame.at - pushedAt) / 1000).toFixed(2)}s after commit: ${finalText}`);
      }
    }
  }
  await transport.teardown();
  await Promise.race([transport.done, sleep(1000)]);

  const words = units(finalText ?? '');
  const expected = units(TEXT);
  const verdict = finalText && deltas > 1 && words > expected * 0.6;
  console.log('---');
  console.log(`deltas=${deltas} firstDeltaMs=${firstDelta ?? 'never'} units=${words}/${expected}`);
  console.log(
    verdict
      ? 'PASS — /live streamed partials and delivered the final'
      : 'CHECK — no partials during the push, or no final: see the header notes',
  );
  process.exit(verdict ? 0 : 1);
}

main().catch((err) => {
  console.error('SMOKE FAILED:', err);
  process.exit(1);
});
