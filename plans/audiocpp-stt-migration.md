# SoulNotes STT+TTS Migration: Speaches → audio.cpp (FULL PURGE)

> **Status (2026-12-11): IMPLEMENTED — Phases 0–3 landed and green** (Phase 0
> server/TTS verification; Phase 1 web cutover + purge; Phase 2 desktop with
> `cargo test -p app --lib` 24 passed; Phase 3 docs & repo-hygiene sweep —
> vitest 43 files / 616 tests, `npm run build` clean). **Phase 4
> (websocket true-streaming spike) CLOSED 2026-12-11 — NOT PROVEN, per its own
> exit rule the finals-only posture stands permanently unless a native streaming
> relay is separately approved** (verdict + evidence in the Phase 4 section
> below). OPTIONAL ops asks (§13) are untouched and non-blocking.
>
> **Phase-0 probe corrections to this design doc (body below kept as the
> design of record):**
> - TTS pin `breeze-tts2` is **VERIFIED** via `scripts/tts-smoke.mjs` (was "unprobed"); `vibevoice-tts` is broken on this host (missing tokenizer.json) like `vibevoice-asr`, so the practical operator ladder is `breeze-tts2` → `higgs-audio-v3-tts`.
> - Speech responses are **always `audio/wav` 24 kHz mono** — `response_format` is ignored server-side (the plan's "keep mp3" note is moot).
> - Voices enumerate from **`GET /v1/audio/voices`** (surfaced on web via `/api/tts/voices`), not `/v1/voices`.
> - STT language codes must be **full locales**: `zh-CN` works, bare `zh` → 500; empty/`auto` = auto-detect. Defaults updated to `zh-CN` (§5.1/§6.1 said `zh`).

**Status: DECISION-LOCKED.** All decisions D1–D5, TTS and Auth are resolved (§Decisions). There are **no open questions** in this document. Supersedes the 2026-12-10 draft (which was a rollback-preserving, TTS-excluding migration). All file:line citations re-verified against the tree on 2026-12-10.
**Target server:** `http://10.61.46.95:10109` (0xShug0/audio.cpp, `audiocpp_server`, CUDA, version `dev`). Works out of the box: this origin is the **built-in default** — zero env ceremony required on desktop, zero config required to boot.
**STT model pin:** `nemotron-asr-stream` (verified working). `vibevoice-asr` is broken server-side (missing tokenizer.json) — never pin it.
**TTS model pin:** `breeze-tts2` (default, **unprobed** — the TTS phase self-verifies via a 3-call smoke test first; fallback ladder `higgs-audio-v3-tts` → `vibevoice-tts`).
**Non-goals:** LLM/Ollama layer, gamification, vocab/SRS, mic/WS true-streaming (conditional Phase 4 spike only).

---

## 1. Executive summary

Three user directives shape this plan and they supersede the previous draft's conservative posture:

1. **Speaches must be fully removed.** Not a rollback-preserving migration: at the end of the final phase **no Speaches backend is registered, no `speaches_*` key is live config, no `NEXT_PUBLIC_SPEACHES_*` env exists, and no code path reaches a Speaches server.** The only permitted residue is a clearly-labelled, warn-once **deprecation-mapping shim** in the JS config loader so an existing machine's `config.yml` is read correctly instead of silently ignored. **Rollback is git-revert based**, not a config flip (§11).
2. **Desktop and web must both be fully functional against audio.cpp.** Web talks to audio.cpp **only through Next server routes** (`/api/stt/transcribe`, `/api/tts`) — no host CORS changes, no browser-direct mode. Desktop talks to audio.cpp **directly through `tauri-plugin-http`** (already initialized at [`src-tauri/src/lib.rs:1330`](../src-tauri/src/lib.rs) with `http://**`/`https://**` capabilities in [`src-tauri/capabilities/default.json:8-27`](../src-tauri/capabilities/default.json)) — only the npm package and a small transport helper are missing.
3. **Easy for the end user.** Built-in defaults point at `http://10.61.46.95:10109` / `nemotron-asr-stream` / `breeze-tts2` / `alloy`; the desktop app works out of the box with no config file at all (after closing the `/api/config` static-export gap, §7); SettingsModal stays a handful of fields. All server-admin asks are **OPTIONAL, non-blocking** recommendations (§13).

**Auth today:** none (user directive). **Auth-ready for later:** one optional bearer key `stt_api_token` (§8) — deployed empty today; when set, it is attached by the web relays and by desktop's plugin-http requests, and `401/403` surfaces as a distinct user-visible error state (never a generic "offline").

**Architecture (one line):** the existing STT seam ([`SttConnection`/`SttBackend`](../src/lib/stt/types.ts:53-66, 100-109)) gains one additive optional member `createSocket?()`; the new `audio-cpp` backend hands the capture pipeline a local transport shim that speaks the same frame dialect and fabricates OpenAI-realtime-shaped `completed` events from VAD-bounded batch POSTs — so the entire capture machinery (dedupe, batcher, error-streak failover, degraded state, reconnect, VAD gating) is reused untouched. Kokoro TTS's last Speaches dependency ([`useTTS.ts`](../src/hooks/useTTS.ts)) moves to audio.cpp's OpenAI-style `/v1/audio/speech` (§4).

```mermaid
flowchart LR
  subgraph Target
    M2[Mic 24kHz worklet] --> V2[VAD gate shared web+desktop]
    T2[Tauri cpal 24k chunks] --> V2
    V2 --> H2[useRealtimeTranscription seam-driven]
    H2 --> SH2[audiocpp transport shim - local]
    SH2 -- batch WAV 16k --> R2{transport}
    R2 -- web --> A2[Next relay /api/stt/transcribe]
    R2 -- desktop --> P2[tauri-plugin-http fetch - no CORS]
    TTS[useTTS] --> R3{transport}
    R3 -- web --> A3[Next relay /api/tts]
    R3 -- desktop --> P3[tauri-plugin-http fetch]
    A2 --> AC[audio.cpp 10.61.46.95 10109]
    P2 --> AC
    A3 --> AC
    P3 --> AC
    AC -. removed .-> SPX[Speaches 10300 - GONE]
  end
```

### Why the rejected options stay rejected

| Option | Verdict | Why |
|---|---|---|
| Server-side SSE relay of `/live` as primary | Rejected | Unusable in the desktop static export without unverifiable Rust streaming work; `tauri-plugin-http` fetch almost certainly buffers request bodies, which is exactly what `/live` incremental-body streaming needs. The plugin already covers the batch path. |
| Redeploy with websocket-frontend image as primary | Deferred to conditional Phase 4 | The bridge's "one text frame = one HTTP request" model is the inverse of `/live`'s single-request-streaming-body; upstream lists it as unverified. Not a foundation for a locked plan. |
| Hybrid (keep live on Speaches) | Rejected absolutely | Speaches STT has 500'd in deployment since Oct 2026 (AGENTS.md) **and full purge is now mandated** — no Speaches path may ship. |
| Browser-direct web calls with a CORS allowlist | Removed from plan (future optimization only) | D2: relay-only on web. A host `cors_origins` ask is no longer required by anything we ship; browser-direct may be revisited post-migration purely as a latency optimization. |

---

## 2. Decisions (LOCKED)

| # | Decision | Locked value | Rationale (one line) |
|---|---|---|---|
| **D1** | Live mode for go-live | **Finals-only** (VAD-bounded finals, no partial deltas). True streaming = Phase 4 conditional spike (websocket-frontends image + upstream bridge verification), explicitly non-blocking. | audio.cpp has no WebSocket; finals land ~1–2s after pause vs. the dead-in-prod status quo of *never*. |
| **D2** | Transport | **Web = server-side Next relay only** (`/api/stt/transcribe` + `/api/tts` + `GET /api/tts/models`). **Desktop = `tauri-plugin-http` direct** (Rust reqwest; npm package + helper are the only additions). No `stt_browser_direct` mode anywhere. | Zero host-CORS dependency on either runtime; both work day one against the server as deployed. |
| **D3** | Rust `AppConfig` additions | **Accepted** despite no local Rust toolchain; every Rust-touching phase is CI-gated on `cargo check`. | Without Rust fields desktop cannot select audio.cpp or learn TTS pins; the fields are additive `Option<String>` — the lowest-risk Rust shape. |
| **D4** | Server admin asks | **Recommendations, never prerequisites** — model residency (`lazy_load:false`), `busy_timeout` 300s→~30s, fix/hide `vibevoice-asr`, image-tag pin, security note. All in the OPTIONAL ops appendix §13. | The user directive "easy for the end user" forbids host-side prerequisites; the plan must land with the server exactly as-is. |
| **D5** | Failover | **Unset by default** (no Speaches sidecar — Speaches is gone). Existing failover/retry machinery stays wired, pointed at an OPTIONAL second `stt_fallback_*` endpoint running audio.cpp. | Honest degraded state beats failover theater; the machinery is already provider-neutral ([`failover.ts`](../src/lib/stt/failover.ts)). |
| **TTS** | Backend + pin | **audio.cpp `/v1/audio/speech`; default `breeze-tts2`; fallback ladder `higgs-audio-v3-tts` → `vibevoice-tts`; model+voice configurable (`tts_model`, `tts_voice`); voices enumerated at runtime from `/v1/models?include_params=true` (and `/v1/voices` if present) with static fallback `{model: breeze-tts2, voice: alloy}`.** Phase T0 = 3-call smoke test (one per ladder entry) as the **first step of the TTS phase**, before any code depends on the result. | Unprobed contract must self-verify; configurable pin lets an operator switch without a code change; the static fallback guarantees the UI never breaks. |
| **TTS base URL** | Shares `stt_base_url` | One origin key (`stt_base_url`) is the "audio.cpp server"; `tts_base_url` exists only as an OPTIONAL override (default = `stt_base_url`). | Same host → one key is simpler out-of-the-box (directive 5); the override costs ~5 lines and future-proofs a split deployment. |
| **Auth** | Single shared key `stt_api_token` | **One bearer token config key** for all audio.cpp traffic (STT batch, TTS speech, `/v1/models`, `/health`), empty today. Two keys (`stt_api_token` + `tts_api_token`) rejected: one server, one token — two keys only create drift risk. Attached web-side by the relay routes (token never reaches the browser), desktop-side by plugin-http requests sourced from `get_config`. `401/403` → distinct UI error state. | Simplest config surface that is future-auth-ready; per-service tokens buy nothing while STT+TTS are one process behind one port. |
| **Rollback** | git-revert based | No config-flip rollback exists after Phase 1; recovery = `git revert` of the phase commit range + a read-only deprecated-key shim that makes old `config.yml` files work under both old and new code. | Direct consequence of the full-purge directive (§11). |
| **UX** | Finals-only accepted, no component redesign | `appendTranscript` streaming path simply goes idle; finals arrive as discrete panel entries. Optional one-line CapturePanel hint. | Zero component churn (draft §6 conclusion retained). |

---

## 3. Adapter & seam design

### 3.1 The seam amendment (the only contract change)

The hook constructs sockets in exactly four places — [`useRealtimeTranscription.ts:834, 1159, 1244, 1253`](../src/hooks/useRealtimeTranscription.ts) (re-verified) — and then uses property-style handlers (`onopen/onmessage/onclose/onerror`) and numeric `readyState` only. One additive member suffices:

```ts
// src/lib/stt/types.ts — ADDITIVE ONLY
/** Minimal structural WebSocket the capture pipeline actually relies on.
 *  Native WebSocket satisfies this; backends may supply their own. */
export interface SttSocketLike {
  readonly readyState: number;            // mirrors WebSocket 0..3
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: Event) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
}

export interface SttConnection {           // existing members at types.ts:53-66 unchanged
  url: string;                             // pseudo-url for shims (log only)
  /** NEW (optional): backend-provided transport. Absent ⇒ pipeline opens WebSocket(url) as today. */
  createSocket?(): SttSocketLike;
  setupPayloads: string[];
  encodeAudioFrame(pcm16: Int16Array): string;
  commitPayload: string;
  clearPayload: string;
  parseServerMessage(raw: string): SttWireDecoded | null;
}
```

`SttServerParams` ([types.ts:16-25](../src/lib/stt/types.ts)) gains optional `apiToken?: string` (§8) — unused on web (relay injects server-side), populated on desktop from `get_config`. `SttCheckHealthParams` gains the same optional field.

**Hook changes are mechanical (≈15 lines):** one helper `openWireSocket(connection)` returning `connection.createSocket ? connection.createSocket() : new WebSocket(connection.url)` at the four sites; retype `wsRef`/`preWarmedWsRef`/`sendWirePayload`'s param to `SttSocketLike`. `dedupe.ts`, `audio-batcher.ts`, `failover.ts`, `retry.ts`, VAD plumbing, degraded-state, error-streak — zero logic changes. The seam test's fake backend (no `createSocket`) keeps passing.

### 3.2 New module `src/lib/stt/wire.ts` (the relocation target)

Deleting [`speaches.ts`](../src/lib/stt/speaches.ts) must not lose reusable helpers. **Exact move list** (all relocated into one neutral module, [`src/lib/stt/wire.ts`](../src/lib/stt)):

| From (speaches.ts) | To wire.ts as | Notes |
|---|---|---|
| `parseSpeachesMessage` ([speaches.ts:62-133](../src/lib/stt/speaches.ts)) | `parseOpenAIRealtimeMessage` | Logic byte-identical; audio.cpp shim fabricates these event shapes, and Phase 4 SSE would too. |
| `buildSilenceWavBytes` ([speaches.ts:164-193](../src/lib/stt/speaches.ts)) | `buildPcmWavBytes(int16: Int16Array, sampleRate: number)` | Generalized from silence-only to arbitrary PCM; `buildSilenceProbeWav(sampleCount?, sampleRate?)` thin wrapper retained for health probes. |
| `isModelPinned` ([speaches.ts:195-205](../src/lib/stt/speaches.ts)) | `isModelPinned` | Unchanged. |
| `parseModelList` ([speaches.ts:211-227](../src/lib/stt/speaches.ts)) | `parseModelList` (exported) | Reused by health + TTS model/voice enumeration. |
| `listSpeachesModels` ([speaches.ts:229-249](../src/lib/stt/speaches.ts)) | `probeModelIds(baseUrl, opts?: {token?, includeParams?})` | `GET /v1/models` (optionally `?include_params=true`), falls back to `GET /health` `models` array; optional bearer. Shared by STT health, SettingsModal combos, and TTS voice enumeration. |
| `buildRealtimeUrl`, `sessionInstructions`, `openSpeachesConnection` ([speaches.ts:139-158](../src/lib/stt/speaches.ts)), `probeSpeachesInference`, `probeSpeachesHealth` ([speaches.ts:251-346](../src/lib/stt/speaches.ts)), `SPEACHES_BACKEND` ([speaches.ts:352-357](../src/lib/stt/speaches.ts)) | **DELETED** | No WebSocket realtime backend exists anymore; audio.cpp health probe is written fresh (§9). |
| `int16ToBase64` | stays in [`src/utils/audio.ts`](../src/utils/audio.ts) | Already neutral. |

### 3.3 New adapter `src/lib/stt/audiocpp.ts`

The adapter owns both producer and consumer of the frame dialect, so it **defines** `append/commit/clear` JSON frames (identical shape to the old Speaches encoding — the shim decodes its own frames; the base64 round-trip on 100ms batches is negligible) and fabricates wire-compatible `conversation.item.input_audio_transcription.completed` events with synthesized `item_id: acpp-<seq>` so [`dedupe`](../src/lib/stt/dedupe.ts) keeps working untouched.

```ts
// src/lib/stt/audiocpp.ts (sketch — full logic lives here, hook stays clean)
export function openAudioCppConnection(params: SttServerParams): SttConnection {
  const tx = new AudioCppTransport(params);
  return {
    url: `${params.baseUrl}/v1/audio/transcriptions (audio-cpp batch shim)`, // never opened; log-only
    createSocket: () => tx.createSocket(),
    setupPayloads: [],                              // batch: no handshake; socket opens after GET /health
    encodeAudioFrame: (pcm16) =>
      JSON.stringify({ type: 'input_audio_buffer.append', audio: int16ToBase64(pcm16) }),
    commitPayload: JSON.stringify({ type: 'input_audio_buffer.commit' }),
    clearPayload:  JSON.stringify({ type: 'input_audio_buffer.clear' }),
    parseServerMessage: parseOpenAIRealtimeMessage, // relocated verbatim
  };
}

class AudioCppSocket implements SttSocketLike {
  readyState = 0; // CONNECTING → OPEN after cheap GET /health (token-attached if configured)
  send(raw: string) {
    const frame = JSON.parse(raw);
    switch (frame.type) {
      case 'input_audio_buffer.append':  this.buffer24k(base64ToInt16(frame.audio)); break; // 24k pipeline convention
      case 'input_audio_buffer.commit':  void this.transcribeNow(); break;
      case 'input_audio_buffer.clear':   this.buffer.clear(); break;                        // SILENCE_RESET semantics
    }
    if (this.buffer.durationSec >= 60) void this.transcribeNow();                           // max-buffer safety valve
  }
  private async transcribeNow() {
    const pcm24 = this.buffer.drain(); if (!pcm24) return;
    const wav = new Blob([buildPcmWavBytes(downsample24to16(pcm24), 16000)], { type: 'audio/wav' });
    const ac = new AbortController(); this.inflight = ac;                    // close() aborts
    try {
      const res = await postSttBatch(this.params, wav, ac.signal);           // §3.4 transport
      const body = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 403) {                        // §8 future-auth
        this.emit(JSON.stringify({ type: 'error', error: { message: `AUTH_REQUIRED: audio.cpp rejected the token (${res.status})` } })); return;
      }
      if (res.status === 503 || /server_busy/.test(String(body?.error?.code ?? ''))) {
        this.emit(JSON.stringify({ type: 'error', error: { message: `audio.cpp busy (${res.status})` } })); return; // feeds hook error-streak
      }
      if (!res.ok) { this.emit(JSON.stringify({ type: 'error', error: { message: `audio.cpp ${res.status}` } })); return; }
      const text = String(body?.text ?? '').trim();
      if (!text) return;                                                     // silence → no completed event
      this.emit(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: `acpp-${++this.utteranceSeq}`,
        transcript: text,
      }));
    } catch (e) { this.emit(JSON.stringify({ type: 'error', error: { message: String(e) } })); }
  }
  close() { this.inflight?.abort(); this.buffer.clear(); this.readyState = 3;
            queueMicrotask(() => this.onclose?.({ code: 1000, reason: '' })); }
}
```

Backend registration ([`registry.ts:10-18`](../src/lib/stt/registry.ts)) becomes — **this is the purge point**:

```ts
import { AUDIO_CPP_BACKEND } from './audiocpp';
export const DEFAULT_STT_BACKEND_ID: string = AUDIO_CPP_BACKEND.id;      // 'audio-cpp'
export const STT_BACKENDS: Record<string, SttBackend> = { 'audio-cpp': AUDIO_CPP_BACKEND };
```

[`index.ts:15`](../src/lib/stt/index.ts) drops the `SPEACHES_BACKEND` re-export and exports `AUDIO_CPP_BACKEND`.

### 3.4 Transport resolver (final — no browser-direct)

```ts
// src/lib/stt/transport.ts (new, ~40 lines, also used by useTTS via tts transport)
export async function postSttBatch(params: SttServerParams, wav: Blob, signal: AbortSignal): Promise<Response> {
  const form = new FormData();
  form.append('model', params.model);
  form.append('file', wav, 'utterance.wav');
  if (params.language && params.language !== 'auto') form.append('language', params.language);
  if (isDesktopMode()) {
    const { fetch } = await import('@tauri-apps/plugin-http');             // Rust reqwest — no CORS
    const headers: Record<string,string> = {};
    if (params.apiToken) headers.authorization = `Bearer ${params.apiToken}`;
    return fetch(new URL('/v1/audio/transcriptions', params.baseUrl), { method: 'POST', body: form, headers, signal });
  }
  return fetch('/api/stt/transcribe', { method: 'POST', body: form, signal }); // web: relay only (D2)
}
```

**New web route `src/app/api/stt/transcribe/route.ts`** (~45 lines, `export const runtime = 'nodejs'`): accepts the multipart, resolves `resolveSttRuntimeConfig()`, re-POSTs **only** to `baseUrl + '/v1/audio/transcriptions'` (fixed path, no URL pass-through), attaches `authorization` when `stt_api_token` is set, passes status + JSON through, and increments a module-level in-flight counter that `/api/stt/health` reads (§9). No-auth posture matches sibling `/api/stt/health`; if auth is added app-wide later, both routes take it together.

### 3.5 Live design notes (retained from draft, still correct)

- **Frame batching unchanged:** [`createPcm16FrameBatcher(REALTIME_AUDIO.sendBatchSamples)`](../src/lib/stt/audio-batcher.ts) @100ms → `encodeAudioFrame`. In batch mode the cadence only amortizes base64 cost.
- **VAD commit/clear mapping:** desktop path already drives it ([speechEnd → sendCommitAndClear](../src/hooks/useRealtimeTranscription.ts:1112-1120)); `clear` drops the buffer = the SILENCE_RESET anti-hallucination semantic ([`constants.ts:169-174`](../src/lib/constants.ts) comment to be reworded, semantics kept). Auto-reset close/reconnect ([useRealtimeTranscription.ts:716-807](../src/hooks/useRealtimeTranscription.ts)) maps onto shim `close()`/fresh socket — cheap for a stateless batch transport.
- **Web VAD gating is part of shipping audio.cpp on web** (Phase 1): today the web worklet path streams continuously and leaned on the old server's server-VAD ([useRealtimeTranscription.ts:877-960](../src/hooks/useRealtimeTranscription.ts)); batch needs client utterance boundaries. Factor the desktop VAD-gate block ([1069-1133](../src/hooks/useRealtimeTranscription.ts)) into a shared `gateAndSend(pcm16)` and route the worklet `onmessage` ([890-909](../src/hooks/useRealtimeTranscription.ts)) through it. VAD-not-ready passthrough ([1129-1133](../src/hooks/useRealtimeTranscription.ts)) stays as the interim fallback.
- **Timeout policy:** `AbortSignal.timeout(30_000)` per batch POST (nemotron warm RTF ≈0.03; cold ≈5.6s). Max-buffer 60s bounds request size. `busy_timeout` lowering is an OPTIONAL ops ask (§13) — until then a wedged server hits the client abort and surfaces as an error event, which is degraded-but-honest.
- **Pre-warm:** shim socket reaches OPEN after `GET /health` resolves (ms). Cold-start mitigation is server residency pin (§13 O1); optionally a ~40ms silent-batch warm POST on socket open until the pin is confirmed.
- **Failover unchanged:** shim emits wire-shaped `error` events → error-streak ([useRealtimeTranscription.ts:446-471](../src/hooks/useRealtimeTranscription.ts)) → [`shouldFailoverToFallback`](../src/lib/stt/failover.ts) → degraded badge/banner + optional second audio.cpp endpoint (D5, unset by default).

---

## 4. TTS migration design (Speaches Kokoro → audio.cpp)

**Today:** [`useTTS.ts:15-16`](../src/hooks/useTTS.ts) bakes `NEXT_PUBLIC_SPEACHES_BASE_URL`/`NEXT_PUBLIC_SPEACHES_TTS_MODEL` at build time and POSTs browser-direct to `/v1/audio/speech` ([useTTS.ts:57-66](../src/hooks/useTTS.ts)) with a hardcoded voice map (every language → `alloy`, [useTTS.ts:41-54](../src/hooks/useTTS.ts)). This is the last Speaches runtime dependency.

**Target contract (audio.cpp, OpenAI-style):** `POST {ttsBaseUrl}/v1/audio/speech` with JSON `{ model, input, voice, response_format: 'mp3' }` → audio bytes. `response_format` support beyond mp3 is unprobed — keep mp3 (the playback path decodes via `AudioContext.decodeAudioData`, [useTTS.ts:92-110](../src/hooks/useTTS.ts), which handles mp3 fine).

### 4.1 Pin, ladder, configurability

- Default pin: **`breeze-tts2`** (encoded in `DEFAULT_TTS_CONFIG`, §5).
- **Fallback ladder (operator-run, in order):** `breeze-tts2` → `higgs-audio-v3-tts` → `vibevoice-tts`. Set `tts_model` to the first that passes; no code change required.
- `tts_model` + `tts_voice` are first-class config keys (yaml + env `TTS_MODEL`/`TTS_VOICE` + desktop Settings + Rust `AppConfig`).

### 4.2 Step-0 smoke test (MANDATORY acceptance gate — the contract is unprobed)

Because no probing was authorized in the planning phase, the **first step of the TTS implementation step** is a script, [`scripts/tts-smoke.mjs`](../scripts/) (dev-only, excluded from vitest):

1. Exactly **3 calls**, one per ladder entry, against `GET /v1/models?include_params=true` first (record available ids/params), then `POST /v1/audio/speech` with fixed input `"你好，世界 hello world"` and voice `alloy`.
2. Record per-call: HTTP status, bytes, content-type, latency (two sequential calls per model to separate lazy-load cost from warm latency).
3. **Gate:** first ladder entry returning ≥1KB audio → encode as `DEFAULT_TTS_CONFIG.model` if it isn't already the default; adjust `DEFAULT_TTS_CONFIG.voice` to the first voice id the server advertises (static fallback `alloy`). All three failing → **TTS sub-phase halts and reports**; the STT phases are independent and still ship.
4. Results land in `plans/audiocpp-verify-2026-12.md` alongside the STT contract snapshots.

### 4.3 Runtime voice/model enumeration + static fallback

- New shared helper (in [`wire.ts`](../src/lib/stt/wire.ts)): `probeModelIds(baseUrl, { includeParams: true, token? })` → `{ modelIds: string[], voiceIds: string[] }`; reads `?include_params=true` voice params when present, else tries `GET /v1/voices`, else returns `{ modelIds: [], voiceIds: [] }`.
- Web surface: **`GET /api/tts/models`** (new, ~25 lines, node runtime) runs the helper server-side with the optional token and merges in the static fallback so the response is never empty.
- Desktop: webview calls the same helper directly via `tauri-plugin-http` (no CORS), or `fetch_stt_models` invoke for the plain model list (§7).
- **UI rule:** model/voice Settings inputs are combo boxes (free text + suggestions) populated best-effort; when enumeration fails the static defaults `{ model: 'breeze-tts2', voice: 'alloy' }` render anyway. **The UI must never be unable to speak because a models endpoint changed shape.**

### 4.4 Transport & hook rewrite

- **New web route `src/app/api/tts/route.ts`** (node runtime, ~50 lines): accepts `{ model?, voice?, input, response_format? }`, resolves `resolveTtsRuntimeConfig()` (§5.2), fills `model`/`voice` server-side when absent, attaches the bearer token when set, forwards to `{ttsBaseUrl}/v1/audio/speech`, streams the audio bytes back with content-type. `401/403` from upstream → forward as 401/403 + JSON `{ error: 'tts_auth_failed' }`.
- **`useTTS.ts` rewrite:** delete the module-level `NEXT_PUBLIC_*` reads ([useTTS.ts:15-16](../src/hooks/useTTS.ts)). Read `{ ttsModel, ttsVoice }` from `useAppState()` (populated by §5.3 bootstrap on both runtimes). `generateAudio` body: `{ model: ttsModel, input: text, voice: ttsVoice, response_format: 'mp3' }` → drop the language voice-map (it only ever produced `alloy`). Transport: `isDesktopMode() ? plugin-http fetch(ttsBaseUrl + '/v1/audio/speech', {headers: bearer}) : fetch('/api/tts')`. Error mapping: 401/403 → `"Audio server rejected the API token (401). Check Settings → API token."` (distinct state, never "offline"); other failures keep the existing `setError` path.
- **Latency caveat:** audio.cpp lazy-loads models → the **first** speak after server restart can take tens of seconds (model load) where Kokoro was instant. Mitigations: 60s abort on the TTS POST; optional residency pin in §13 O1 (covers `nemotron-asr-stream` **and** the TTS pin); document in README ("first utterance may be slow after a server restart"). Do **not** auto-warm at app boot (would load the model for users who never use TTS).

---

## 5. Config & identity rename (provider-neutral keys) + sample-rate strategy

### 5.1 New key set (replaces all `speaches_*`)

| New key | Env | Default | Notes |
|---|---|---|---|
| `stt_backend` | `STT_BACKEND` | `"audio-cpp"` | already neutral ([load-config.ts:46](../src/lib/load-config.ts)); only registered value is `audio-cpp` |
| `stt_base_url` | `STT_BASE_URL` | `http://10.61.46.95:10109` | audio.cpp origin; **also the TTS origin unless `tts_base_url` overrides** (§2 TTS-base-URL decision) |
| `stt_transcribe_model` | `STT_TRANSCRIBE_MODEL` | `nemotron-asr-stream` | |
| `stt_transcribe_language` | `STT_TRANSCRIBE_LANGUAGE` | `zh` | audio.cpp accepts ISO/locale codes; omit when unresolvable → auto-detect (verify code spellings in Phase 0) |
| `stt_api_token` | `STT_API_TOKEN` | `null` | OPTIONAL bearer for **all** audio.cpp calls (§8); never emitted by `/api/config` |
| `tts_model` | `TTS_MODEL` | `breeze-tts2` | |
| `tts_voice` | `TTS_VOICE` | `alloy` | |
| `tts_base_url` | `TTS_BASE_URL` | `null` (= `stt_base_url`) | OPTIONAL split-deployment override |
| `stt_fallback_*` (existing 4 keys) | `STT_FALLBACK_*` | unset | unchanged machinery; recommended fallback backend id `audio-cpp` on a second instance |

**Removed outright:** `speaches_base_url`, `speaches_transcribe_model`, `speaches_transcribe_language` (as live keys), `SPEACHES_BASE_URL`, `SPEACHES_TRANSCRIBE_MODEL`, `SPEACHES_TRANSCRIBE_LANGUAGE`, `NEXT_PUBLIC_SPEACHES_BASE_URL`, `NEXT_PUBLIC_SPEACHES_TRANSCRIBE_MODEL`, `NEXT_PUBLIC_SPEACHES_TTS_MODEL`, `NEXT_PUBLIC_TTS_MODEL`. **No `stt_browser_direct`** (D2).

**Deprecated-key shim (the ONLY allowed Speaches residue in code).** In [`src/lib/load-config.ts`](../src/lib/load-config.ts) `loadConfig()`: a `DEPRECATED_KEY_MAP = { speaches_base_url: 'stt_base_url', speaches_transcribe_model: 'stt_transcribe_model', speaches_transcribe_language: 'stt_transcribe_language' }` applied post-parse — a deprecated key supplies its new key **only when the new key is absent**; first application per process logs `console.warn('config.yml: deprecated speaches_* key(s) mapped to stt_* — rename them; support ends 2027-06')`. Read-only: the app **never re-emits** `speaches_*` on save. Precedence everywhere: `stt_*` env → `stt_*` yaml (incl. mapped deprecated aliases) → built-in default. Env has **no** deprecated aliases (Docker env is deploy-time; README documents the rename — a silent env alias would hide a broken deployment). The map block carries a `// DEPRECATED-SPEACHES-COMPAT — remove after 2027-06` marker; the grep gate (§10) allow-lists exactly these lines.

### 5.2 Config touchpoints (verified file:line)

| File | Change |
|---|---|
| [`src/lib/load-config.ts:29-34`](../src/lib/load-config.ts) | `RawAppConfig`: delete the three `speaches_*` fields; add `stt_base_url?`, `stt_transcribe_model?`, `stt_transcribe_language?`, `stt_api_token?`, `tts_model?`, `tts_voice?`, `tts_base_url?` |
| [`src/lib/load-config.ts:42-46`](../src/lib/load-config.ts) | `KNOWN_CONFIG_KEYS`: replace the three `speaches_*` entries with the seven new keys (shared by the main-file pass and the `config.local.yml` merge pass — one edit covers both) |
| `src/lib/load-config.ts` (end of `loadConfig`) | add `DEPRECATED_KEY_MAP` shim (§5.1) |
| [`src/lib/stt/runtime-config.ts:63-77`](../src/lib/stt/runtime-config.ts) | primary resolution → `STT_BASE_URL`/`STT_TRANSCRIBE_MODEL`/`STT_TRANSCRIBE_LANGUAGE` chains; add `apiToken` to `ResolvedSttRuntimeConfig`; header comment ([:7-16](../src/lib/stt/runtime-config.ts)) rewritten. **New sibling `resolveTtsRuntimeConfig()`** in the same module: `baseUrl = TTS_BASE_URL ?? tts_base_url ?? (stt chain)`, `model = TTS_MODEL ?? tts_model ?? DEFAULT_TTS_CONFIG.model`, `voice = TTS_VOICE ?? tts_voice ?? DEFAULT_TTS_CONFIG.voice`, `apiToken = stt token chain` |
| [`src/lib/constants.ts:71-75`](../src/lib/constants.ts) | `DEFAULT_REALTIME_CONFIG = { baseUrl: 'http://10.61.46.95:10109', transcribeModel: 'nemotron-asr-stream', defaultLanguage: 'zh' }` |
| [`src/lib/constants.ts:78`](../src/lib/constants.ts) | `DEFAULT_STT_FALLBACK_MODEL = 'nemotron-asr-stream'` (fallback = second audio.cpp instance; D5 keeps it unset) |
| [`src/lib/constants.ts:81-83`](../src/lib/constants.ts) | `DEFAULT_TTS_CONFIG = { model: 'breeze-tts2', voice: 'alloy' }` |
| [`src/lib/constants.ts:130-150`](../src/lib/constants.ts) | `REALTIME_AUDIO` comments rewritten: 24kHz is the **pipeline convention**; provider adapters resample internally. Keep `sampleRate: 24000` and `sendBatchSamples: 2400` values unchanged |
| [`src/app/api/config/route.ts:103-110`](../src/app/api/config/route.ts) | response shape: `sttBackend`, `sttBaseUrl`, `sttTranscribeModel`, `sttTranscribeLanguage`, `sttRelayPath: '/api/stt/transcribe'`, `ttsModel`, `ttsVoice`, `ttsRelayPath: '/api/tts'`, `sttFallback`, `sttDegradedUiBanner`. **Delete `speachesBaseUrl/speachesTranscribeModel/speachesTranscribeLanguage`.** No token fields (mirror the `openaiCompatibleApiToken` non-exposure at [:117](../src/app/api/config/route.ts)) |
| [`src/app/page.tsx:172-184`](../src/app/page.tsx) | read `data.sttBaseUrl`, `data.sttTranscribeModel`, `data.sttTranscribeLanguage`, `data.sttBackend` (no legacy fallbacks) + new: `updateTtsConfig({ model: data.ttsModel, voice: data.ttsVoice })`; [:182-184](../src/app/page.tsx) source-language read follows the rename |
| [`src/hooks/useConversation.ts:60-65`](../src/hooks/useConversation.ts) | **bug-class fix:** delete the `NEXT_PUBLIC_SPEACHES_*` reads; consume `useAppState().realtimeConfig` (`baseUrl`, `transcribeModel`, `defaultLanguage`→overridable by `currentSession?.language`, **and `backendId`** — today it passes none and would silently pick the wrong engine). Model/language must flow through the resolved config exactly like [page.tsx](../src/app/page.tsx) — on desktop this means the §6 bootstrap, on web `/api/config` |
| [`src/hooks/useTTS.ts:15-16, 41-66`](../src/hooks/useTTS.ts) | full rewrite per §4.4 |
| [`.env.example:15-26`](../.env.example) | `SPEACHES_*` + `NEXT_PUBLIC_SPEACHES_*` blocks → `STT_BASE_URL=http://10.61.46.95:10109`, `STT_TRANSCRIBE_MODEL=nemotron-asr-stream`, `STT_TRANSCRIBE_LANGUAGE=zh`, `# STT_API_TOKEN=` (commented — optional), `TTS_MODEL=breeze-tts2`, `TTS_VOICE=alloy`. Delete the "Client-side (NEXT_PUBLIC_)" section header + all three `NEXT_PUBLIC_SPEACHES_*` lines |
| [`config.example.yml:7-43`](../config.example.yml) | new `# Audio server (audio.cpp) — STT + TTS` block: `stt_backend: "audio-cpp"`, `stt_base_url: "http://10.61.46.95:10109"`, `stt_transcribe_model: "nemotron-asr-stream"`, `stt_transcribe_language: "zh"`, `stt_api_token: null`, `tts_model: "breeze-tts2"`, `tts_voice: "alloy"`; fallback block rewritten (optional second audio.cpp instance; **note: `vibevoice-asr` is not a usable model**); one comment line: "legacy speaches_* keys are read with a deprecation warning until 2027-06" |
| [`README.md:116-142, 175-191`](../README.md) | Docker env blocks + env table: `SPEACHES_*`/`NEXT_PUBLIC_SPEACHES_*` rows replaced by `STT_*`/`TTS_*`; add a **breaking change** note (2026-12: Speaches removed; client-side `NEXT_PUBLIC_*` audio vars deleted) |
| [`TASKS.md:13`](../TASKS.md), [`TASKS.md:19`](../TASKS.md) | the two open Speaches items: mark the STT-dead item resolved-by-migration with a pointer to this plan; rewrite the `:19` seam-history note's provider wording (seam stays; Speaches example goes) |
| [`AGENTS.md:20-25`](../AGENTS.md) | **doc-update task with prepared wording** (do not rewrite owner-controlled decisions unilaterally): replace the Transcription bullet — "a VAD-bounded batch pipeline drives the audio.cpp server (`stt_base_url`, `http://10.61.46.95:10109`, model `nemotron-asr-stream`); Speaches was fully removed 2026-12; TTS uses the same server (`tts_model`)" |
| [`plans/production-deployment.md`](../plans/production-deployment.md) | historical plan doc — add a one-line `> SUPERSEDED 2026-12: Speaches removed; see plans/audiocpp-stt-migration.md` header; body left as history (grep gate excludes `plans/`) |

**Why killing `NEXT_PUBLIC_*` is itself a fix:** `NEXT_PUBLIC_*` values are inlined at **build time** — the desktop static export and every Docker image bake whatever origin the builder's `.env.local` had (this is exactly how the desktop app got stuck pointing at stale `:10300` defaults, §6). All three consumers ([`useConversation.ts:61-62`](../src/hooks/useConversation.ts), [`useTTS.ts:15-16`](../src/hooks/useTTS.ts)) are moved to runtime-resolved config (`/api/config` on web, `get_config` on desktop), so a machine's `config.yml` is the single source of truth and the footgun class is gone.

### 5.3 `appStore` / `RealtimeConfig`

[`stores/types.ts:9-23`](../src/stores/types.ts): `RealtimeConfig` gains `apiToken?: string` (populated desktop-only; web relays hold the token server-side — the browser never sees it). Add a `ttsConfig: { model: string; voice: string }` slice + `updateTtsConfig` action. [`appStore.ts:46-51`](../src/stores/appStore.ts): defaults become `DEFAULT_REALTIME_CONFIG` values (now audio.cpp) + `backendId: DEFAULT_STT_BACKEND_ID` (now `'audio-cpp'`) + `ttsConfig: DEFAULT_TTS_CONFIG`.

### 5.4 Sample-rate strategy (unchanged conclusion)

**Everything in the capture pipeline stays 24kHz PCM16; the 24→16kHz conversion happens exactly once, inside the audio.cpp adapter, at WAV-build time.**

- [`REALTIME_AUDIO.sampleRate = 24000`](../src/lib/constants.ts:137) unchanged; comment rewritten (§5.2). Web capture requests 24kHz getUserMedia/AudioContext ([useRealtimeTranscription.ts:820-825, 871](../src/hooks/useRealtimeTranscription.ts)); Tauri path resamples to 24kHz in [useTauriAudioCapture.ts:137-148](../src/hooks/useTauriAudioCapture.ts) — both untouched; the Rust side needs no sample-rate change.
- VAD stays 16kHz internally ([`VAD_CONFIG.sampleRate`](../src/lib/constants.ts:475), [`downsample24to16`](../src/lib/vad-service.ts:439)) — detection only, never feeds the transcript.
- Adapter buffers 24k and calls `downsample24to16` once per utterance in `transcribeNow`; the WAV header truthfully stamps 16000, and the batch multipart route infers rate from the header (the trust-based `sample_rate` param hazard exists only on the `/live` route — no Phase-1 exposure).
- `upsample16to24` ([vad-service.ts:464](../src/lib/vad-service.ts)) — desktop VAD pre-buffer path only ([useRealtimeTranscription.ts:1082-1090](../src/hooks/useRealtimeTranscription.ts)); unchanged.

---

## 6. Desktop (static export) — closing the `/api/config` gap

The static export has no Node runtime: `/api/config` and `/api/stt/health` 404, so `realtimeConfig` is frozen at `DEFAULT_REALTIME_CONFIG`, and the Rust `AppConfig` is consumed **only** by SettingsModal/useAudioDevices — never plumbed to the app store (pre-existing gap). Post-migration the built-in defaults happen to already point at audio.cpp, so desktop would *appear* to work — but a machine-specific `stt_base_url`/token/TTS pin would be silently ignored. Close the gap properly:

1. **Desktop bootstrap (required):** in [`page.tsx`](../src/app/page.tsx) mount effect, when `isDesktopMode()`, call [`tauri.getConfig()`](../src/lib/tauri.ts) and `updateRealtimeConfig({ baseUrl, transcribeModel, defaultLanguage, backendId, apiToken })` + `updateTtsConfig({ model, voice })` from the snake_case `get_config` payload (`stt_base_url`, `stt_transcribe_model`, `stt_transcribe_language`, `stt_backend`, `stt_api_token`, `tts_model`, `tts_voice`).
2. **HTTP transport (required, tiny):** add `@tauri-apps/plugin-http` (^2) to [`package.json:17-31`](../package.json) (the only missing piece — Rust plugin init at [lib.rs:1330](../src-tauri/src/lib.rs), permissions at [capabilities/default.json:8-27](../src-tauri/capabilities/default.json) already present). Transport branches use it (§3.4, §4.4). The `http://tauri.localhost` vs `tauri://localhost` origin-scheme question ([tauri.conf.json:6-11](../src-tauri/tauri.conf.json)) is **moot** — Rust-side fetch has no webview origin.
3. **Health badge in desktop (required):** [`SttHealthBadge.tsx:86-101`](../src/components/SttHealthBadge.tsx) polls `/api/stt/health` → 404 today. Desktop branch: run `selectSttBackend(realtimeConfig.backendId).backend.checkHealth({ baseUrl, model, apiToken, deep: false })` **in the webview** over plugin-http (shallow only — never grabs the single inference lock), then render via the same pure [`mapHealthStatus`](../src/lib/stt/health.ts) with `reported: null` (the existing `degraded`/`liveError`/`onFallback` props already carry live state). `401/403` from the probe → status `degraded` with detail `"audio.cpp rejected the API token (401)"` — **not** "down/offline". Badge label strings ([SttHealthBadge.tsx:49-70](../src/components/SttHealthBadge.tsx)) are provider-neutral already; the `backendLabel` now reads `audio.cpp (Nemotron ASR)`.
4. **`reportSttEvent` POST 404s ([health-client.ts:20-32](../src/lib/stt/health-client.ts)):** already fail-silent; accepted. Desktop badge = client probe + live props; no server-side event store. Documented in code comment.

### 6.1 Rust `AppConfig`, models command, Rust tests (all CI-gated — D3)

| File | Change |
|---|---|
| [`src-tauri/src/lib.rs:119-136`](../src-tauri/src/lib.rs) | **Delete** `speaches_base_url`/`speaches_transcribe_model`/`speaches_transcribe_language` ([:120-122](../src-tauri/src/lib.rs)). **Add** `stt_backend`, `stt_base_url`, `stt_transcribe_model`, `stt_transcribe_language`, `stt_api_token`, `tts_model`, `tts_voice` as `Option<String>`, with `#[serde(alias = "speaches_base_url")]` (etc. on the three transcribe fields) so an existing desktop `config.yml` still resolves — mirror of the JS shim; serde_yaml silently ignores other unknown keys |
| [`src-tauri/src/lib.rs:146-161`](../src-tauri/src/lib.rs) | `Default`: `stt_backend: Some("audio-cpp")`, `stt_base_url: Some("http://10.61.46.95:10109")`, `stt_transcribe_model: Some("nemotron-asr-stream")`, `stt_transcribe_language: Some("zh")`, `stt_api_token: None`, `tts_model: Some("breeze-tts2")`, `tts_voice: Some("alloy")` |
| [`src-tauri/src/lib.rs:781-814`](../src-tauri/src/lib.rs) | `fetch_speaches_models` → **`fetch_stt_models`**: identical reqwest `GET {base}/v1/models`, now attaches `Bearer` when `api_token` is `Some`; `ModelInfo.provider = "audio-cpp"`; error strings say "audio.cpp server". Re-registration [:1345](../src-tauri/src/lib.rs) renamed |
| [`src-tauri/src/lib.rs:1371-1551`](../src-tauri/src/lib.rs) | Rust unit tests: rename every `speaches_*` assertion to `stt_*` (occurrences at :1372-1373, :1391, :1397, :1405, :1410, :1428, :1432, :1441-1442, :1458, :1464, :1538-1540, :1550); update expected default values to the §6.1 defaults; **add** a test: yaml containing `speaches_base_url: http://x` deserializes into `stt_base_url` (alias proof); `get_config`/`save_config` need no change beyond the struct derives |
| [`src/lib/tauri.ts:147-178`](../src/lib/tauri.ts) | both `getConfig` type literals: replace `speaches_*` (:156-158, :171-173) with the seven new snake_case fields |
| [`src/test/mocks/tauri.ts:65-67`](../src/test/mocks/tauri.ts) | `get_config` mock: `speaches_base_url` → `stt_base_url: 'http://127.0.0.1:10109'`, add `stt_transcribe_model: 'nemotron-asr-stream'`, `stt_backend: 'audio-cpp'`, `tts_model: 'breeze-tts2'`, `tts_voice: 'alloy'` |
| [`src-tauri/config.example.yml:4-7`](../src-tauri/config.example.yml) | key rename block matching root `config.example.yml` |
| [`src-tauri/config.yml:4-7`](../src-tauri/config.yml) | machine-local desktop config — rename keys here too (it sits beside the executable); untracked? treat as local, still update so the shipped exe reads it |

### 6.2 SettingsModal (stay SIMPLE per directive 5)

[`src/components/SettingsModal.tsx`](../src/components/SettingsModal.tsx) — keys saved via `invoke('save_config', { config: settings })` at [:233](../src/components/SettingsModal.tsx) flow **verbatim into `config.yml`**, so the field names below are the yaml keys:

- `Settings` interface + defaults (:23-41): `speaches_base_url`→`stt_base_url`, `speaches_transcribe_model`→`stt_transcribe_model`; **add** `tts_model`, `tts_voice`, `stt_api_token` (password input). No language field (stays config.yml-only, as today).
- Model-list state + fetch (:176-177, :193-194, :253-281, :290-297): provider token `'speaches'`→`'stt'`, invoke `'fetch_speaches_models'`→`'fetch_stt_models'` (:267), pass `apiToken: settings.stt_api_token || null` (:272), label `'Speaches'`→`'Audio server'` (:297). One fetched model list feeds **both** the STT model combo and the TTS model combo (same server).
- `get_config` read (:207-219): new field names.
- Section (:422-450, :487-488): `renderSpeachesSection`→`renderAudioSection`, header "Audio Server (Transcription + Speech)", section fields: STT server URL, STT model (combo), TTS model (combo), TTS voice (text, placeholder `alloy`), API token (password, placeholder "leave empty if the server needs no token").
- [`src/components/SttHealthBadge.tsx`](../src/components/SttHealthBadge.tsx): §6.1.3 desktop branch.

---

## 7. Future-auth design (optional bearer today, wired end-to-end)

**Key:** single `stt_api_token` (§2 decision). **Deployed empty** — zero behavior change today.

Attachment matrix:

| Caller | Where token comes from | Attached at |
|---|---|---|
| Web live capture | server (`resolveSttRuntimeConfig().apiToken`) | `/api/stt/transcribe` relay header |
| Web TTS | server (`resolveTtsRuntimeConfig().apiToken`) | `/api/tts` + `GET /api/tts/models` relay headers |
| Web health | server | `probeAudioCppHealth({ apiToken })` from `/api/stt/health` |
| Desktop everything | `get_config` → `realtimeConfig.apiToken` / `ttsConfig` fetch / `getConfig` in Settings | `transport.ts` + `useTTS` + Settings model fetch + badge probe — all via plugin-http headers |

`SttServerParams.apiToken` / `SttCheckHealthParams.apiToken` are the seam-visible plumbing; the web browser process **never** sees the token (relays hold it); the desktop webview does (local-machine threat model — same trust level as today's `config.yml` on disk; credential-store integration explicitly out of scope).

**Distinct error state (never "offline"):** adapter shim emits `AUTH_REQUIRED: …` error frames (§3.3) → badge/degraded banner shows "token rejected"; `useTTS` maps 401/403 to the §4.4 message; `probeAudioCppHealth` returns `{ reachable: true, loadable: false, error: 'audio.cpp rejected the API token (401) — set stt_api_token' }` so `mapHealthStatus` reports amber **degraded with an actionable detail**, not red "down". Unit tests cover each surface (§10).

---

## 8. Speaches removal — the purge table

Ordering: rows are grouped by phase that lands them (P1 web cutover+purge, P2 desktop, P3 docs). **Every citation re-verified 2026-12-10.**

### P1 — Web + shared JS

| File:line | Change |
|---|---|
| [`src/lib/stt/speaches.ts`](../src/lib/stt/speaches.ts) (whole file) | **DELETE** after relocating §3.2 table contents to `wire.ts` |
| **new** `src/lib/stt/wire.ts` | relocated parse/WAV/pin/model-list helpers (§3.2) |
| **new** `src/lib/stt/audiocpp.ts` | adapter + shim + `probeAudioCppHealth` (§3.3, §9) |
| **new** `src/lib/stt/transport.ts` | `postSttBatch` (§3.4) |
| [`src/lib/stt/types.ts:53-66`](../src/lib/stt/types.ts) | add `SttSocketLike` + `createSocket?` + `apiToken?`; header comment (:11-12, :23-24) de-Speaches'd |
| [`src/hooks/useRealtimeTranscription.ts`](../src/hooks/useRealtimeTranscription.ts) | socket-factory at :834, :1159, :1244, :1253; retype refs to `SttSocketLike`; comment de-Speaches (:45, :94-95, :114-116, :121-123, :149-151, :295-297, :451-453) |
| [`src/lib/stt/registry.ts:10-18`](../src/lib/stt/registry.ts) | `STT_BACKENDS = { 'audio-cpp': AUDIO_CPP_BACKEND }`; `DEFAULT_STT_BACKEND_ID = 'audio-cpp'` |
| [`src/lib/stt/index.ts:15`](../src/lib/stt/index.ts) | `SPEACHES_BACKEND` export → `AUDIO_CPP_BACKEND` |
| [`src/lib/stt/failover.ts:3-7`](../src/lib/stt/failover.ts) | header comment: sidecar recommendation becomes "a second audio.cpp endpoint/model" |
| [`src/lib/stt/dedupe.ts:3-8`](../src/lib/stt/dedupe.ts), [`src/lib/stt/audio-batcher.ts:4-8`](../src/lib/stt/audio-batcher.ts) | comment rewording ("the legacy realtime backend") — semantics preserved |
| [`src/lib/constants.ts:71-83, 130-150`](../src/lib/constants.ts) | new defaults + comment rewrite (§5.2) |
| [`src/lib/load-config.ts:29-46`](../src/lib/load-config.ts) | key rename + deprecated shim (§5.1-5.2) |
| [`src/lib/stt/runtime-config.ts:7-16, 63-77`](../src/lib/stt/runtime-config.ts) | `STT_*`/`TTS_*` resolution + `apiToken` + `resolveTtsRuntimeConfig()` |
| [`src/app/api/config/route.ts:103-110`](../src/app/api/config/route.ts) | response shape (§5.2) |
| **new** `src/app/api/stt/transcribe/route.ts` | web STT relay (§3.4) |
| **new** `src/app/api/tts/route.ts` + `src/app/api/tts/models/route.ts` | web TTS relay + models/voice surface (§4.4, §4.3) |
| [`src/app/page.tsx:172-184`](../src/app/page.tsx) | `stt*`/`tts*` reads; §6 desktop bootstrap lands in P2 |
| [`src/hooks/useConversation.ts:60-65`](../src/hooks/useConversation.ts) | kill `NEXT_PUBLIC_SPEACHES_*`; consume resolved `realtimeConfig` incl. `backendId` (§5.2) |
| [`src/hooks/useTTS.ts:15-16, 41-66`](../src/hooks/useTTS.ts) | full rewrite (§4.4) |
| [`src/stores/types.ts:9-23`](../src/stores/types.ts), [`src/stores/appStore.ts:46-51`](../src/stores/appStore.ts) | `apiToken?`, `ttsConfig` slice, new defaults (§5.3) |
| [`.env.example:15-26`](../.env.example) | new vars (§5.2) |
| [`config.example.yml:7-43`](../config.example.yml) | new blocks (§5.2) |

### P2 — Desktop (CI `cargo check`)

| File:line | Change |
|---|---|
| [`package.json:17-31`](../package.json) | + `@tauri-apps/plugin-http` ^2 |
| [`src-tauri/src/lib.rs:119-161`](../src-tauri/src/lib.rs) | AppConfig field swap + defaults (§6.1) |
| [`src-tauri/src/lib.rs:781-814, 1345`](../src-tauri/src/lib.rs) | `fetch_stt_models` (§6.1) |
| [`src-tauri/src/lib.rs:1371-1551`](../src-tauri/src/lib.rs) | Rust test rewrites (§6.1) |
| [`src/lib/tauri.ts:147-178`](../src/lib/tauri.ts) | typing (§6.1) |
| [`src/test/mocks/tauri.ts:65-67`](../src/test/mocks/tauri.ts) | mock (§6.1) |
| [`src/components/SettingsModal.tsx:23-41, 176-219, 253-297, 422-450, 487-488`](../src/components/SettingsModal.tsx) | §6.2 |
| [`src/components/SttHealthBadge.tsx:86-101`](../src/components/SttHealthBadge.tsx) | desktop branch + auth-error detail (§6.1.3) |
| [`src/app/page.tsx`](../src/app/page.tsx) | desktop `getConfig` bootstrap (§6.1) |
| [`src-tauri/config.example.yml:4-7`](../src-tauri/config.example.yml), [`src-tauri/config.yml:4-7`](../src-tauri/config.yml) | key rename |

### P3 — Docs & final sweep

| File:line | Change |
|---|---|
| [`README.md:116-142, 175-191`](../README.md) | env table + docker blocks + breaking-change note |
| [`TASKS.md:13, 19`](../TASKS.md) | Speaches items rewritten (§5.2) |
| [`AGENTS.md:20-25`](../AGENTS.md) | prepared wording (§5.2) — owner-approved doc edit |
| [`plans/production-deployment.md`](../plans/production-deployment.md) | superseded-header only |
| test files | §10 table |

**Grep gate definition (§10):** case-insensitive `speaches` across `src/`, `src-tauri/` (src, capabilities, example config), `*.example.yml`, `.env.example`, `README.md`, `TASKS.md`, `package.json` → **zero matches except the `DEPRECATED-SPEACHES-COMPAT`-marked shim lines in `load-config.ts` and the shim's unit test.** Historical `plans/*.md` bodies and `AGENTS.md`/`plans/production-deployment.md` headers are exempt by design (historical record; AGENTS.md gets updated in P3 regardless so even it ends clean pending owner sign-off).

---

## 9. Health & observability (rewritten for audio.cpp)

`probeAudioCppHealth({ baseUrl, model, apiToken?, deep })` — fresh implementation mirroring the old probe's *structure* (the code itself relocates per §3.2):

1. **Reachable:** `GET {baseUrl}/health` (5s timeout; returns `{status, backend, models, version}` on audio.cpp — recon-confirmed). Echo `version` in `detail` (surfaces the `dev`-build drift). 404/timeout → `reachable: false`.
2. **Loadable:** `probeModelIds()` (`/v1/models` → fallback `/health.models`); `isModelPinned(model, ids)` → `loadable`, `availableModels` capped at 20.
3. **Deep (opt-in):** POST `buildSilenceProbeWav(640, 16000)` to `/v1/audio/transcriptions` (4×5s budget). **Busy policy:** HTTP 503 / `server_busy` body → `{ reachable: true, loadable: true, inferenceOk: false, detail: 'audio.cpp busy — a live session holds the model' }` so `mapHealthStatus` reports **ok-with-busy-detail**, not false-degraded. Non-busy failure → `loadable: false` → degraded. **401/403 policy:** §7 distinct detail.
4. **Probe-during-live avoidance (web):** `/api/stt/health` GET ([route.ts:109-149](../src/app/api/stt/health/route.ts), `deep` computed at [:113-115](../src/app/api/stt/health/route.ts)) skips deep while the transcribe relay's in-flight counter > 0. Desktop probes are shallow-only (§6.1.3). Cache TTL 15s ([health.ts:107](../src/lib/stt/health.ts)) unchanged.

`/api/stt/health` response shape otherwise unchanged (already backend-agnostic via [`selectSttBackend`](../src/app/api/stt/health/route.ts:111)); `backendLabel` now reads `audio.cpp (Nemotron ASR)`; the fallback block stays (D5 optional second audio.cpp endpoint).

---

## 10. Test plan (new / rewritten / deleted — exact)

**Deleted outright:** none of the test *files*. Within [`seam.test.ts`](../src/lib/stt/__tests__/seam.test.ts), the `describe('speaches backend connection contract')` block (:79-253) **WS-URL-builder cases** (`buildRealtimeUrl` wss cases at :80-97) and `describe('speaches model pin matching')` (:256-266) are deleted from that file — the first because the function is gone, the others **moved** (see audiocpp.test.ts, wire.test.ts below), not dropped.

**Rewritten (assertions flipped to the new default/provider):**

| File | Specifics |
|---|---|
| [`seam.test.ts:11-76`](../src/lib/stt/__tests__/seam.test.ts) | "defaults to speaches" (:12-15), registered-id cases (:23-25, :30-34), unknown-backend fallback (:38-43), second-backend + `DEFAULT_STT_BACKEND_ID` (:66-68), registry shape (:73-76) → all `'speaches'`→`'audio-cpp'`; import :6 dropped; add: registry keys are exactly `['audio-cpp']` |
| [`health-mapping.test.ts:304-405`](../src/lib/stt/__tests__/health-mapping.test.ts) | every `vi.stubEnv('SPEACHES_*')` (:306-307, :356-357, :389, :404) → `STT_BASE_URL`/`STT_TRANSCRIBE_MODEL`; `STT_BACKEND` values (:305, :355, :388) → `'audio-cpp'`; `body.backend` expectations (:314, :333, :371) → `'audio-cpp'`; **new** cases: deep-busy → ok-with-busy-detail; `/v1/models` missing → `/health.models` fallback; 401 → degraded w/ token detail; version echo |
| [`failover.test.ts`](../src/lib/stt/__tests__/failover.test.ts) | mechanical `'speaches'`→`'audio-cpp'` id literals (:18, :68, :73, :79, :88, :93, :99, :108) + `defaultFallbackModel` fixtures (:92-93) → `'nemotron-asr-stream'`; header comment (:180) reworded — logic coverage unchanged |
| [`dedupe.test.ts:3-8`](../src/lib/stt/__tests__/dedupe.test.ts), [`audio-batcher.test.ts:3-8`](../src/lib/stt/__tests__/audio-batcher.test.ts) | comments only |
| [`load-config.test.ts:105-116`](../src/lib/__tests__/load-config.test.ts) | fixtures → `stt_base_url`/`stt_transcribe_model`/`stt_transcribe_language`; **new tests:** deprecated `speaches_base_url` maps to `stt_base_url` when new key absent (and warns once); new key wins when both present; `tts_model`/`tts_voice`/`stt_api_token` parse; `config.local.yml` merge of new keys |
| [`tauri.test.ts`](../src/lib/__tests__/tauri.test.ts), [`stores.test.tsx`](../src/lib/__tests__/stores.test.tsx) | getConfig typing flows new fields; `appStore` defaults now `audio-cpp`/10109/nemotron + `ttsConfig` present |

**New:**

| File | Covers |
|---|---|
| `src/lib/stt/__tests__/wire.test.ts` | relocated `parseOpenAIRealtimeMessage` (moved item_id/nested-shape cases from seam.test.ts :153-253), `isModelPinned` (moved :256-266), `buildPcmWavBytes` header math (16k stamp, mono, s16le), `probeModelIds` (`include_params` voices, `/health.models` fallback, bearer header) |
| `src/lib/stt/__tests__/audiocpp.test.ts` | frame encode = append/commit/clear contract; append×N → commit → stubbed fetch `{text}` → `onmessage` `…completed` w/ `item_id: acpp-1`; `clear` drops buffer; 503/`server_busy` → error decode "busy"; **401/403 → error decode `AUTH_REQUIRED`**; abort-on-close; 30s timeout → error event; socket OPEN gated on `/health`; 60s max-buffer forced commit |
| `src/app/api/tts/__tests__/route.test.ts` | relay fills model/voice from resolved config, forwards upstream audio bytes, **401/403 pass-through shape**, never echoes token to client |
| `src/app/api/stt/transcribe/__tests__/route.test.ts` | multipart forwarded to fixed `/v1/audio/transcriptions` on config baseUrl (no URL pass-through), bearer attached when configured, in-flight counter observed by health route |
| `src/hooks/__tests__/useConversation.test.ts` | **closes an existing coverage gap**: consumes `realtimeConfig` (baseUrl/model/backendId) from store — never env |
| `src/hooks/__tests__/useTTS.test.ts` | **closes an existing coverage gap**: web → POST `/api/tts` w/ configured model/voice; desktop branch → plugin-http fetch (mocked); 401/403 → distinct auth error string; no `NEXT_PUBLIC_*` reads remain (assert on config-absent behavior) |
| `src/lib/__tests__/config-route-shape.test.ts` | `/api/config` JSON contract: `sttBaseUrl/sttTranscribeModel/sttTranscribeLanguage/sttRelayPath/ttsModel/ttsVoice/ttsRelayPath` present; **no `speaches*` keys; no token fields** |

**Grep gate (CI + local):** `npx --yes ripgrep -i speaches src src-tauri/src src-tauri/capabilities src-tauri/config.example.yml config.example.yml .env.example README.md TASKS.md` → allowed output = only `DEPRECATED-SPEACHES-COMPAT`-tagged lines (loader map + its test). Wire it as a vitest test (`src/lib/__tests__/no-speaches.test.ts`) reading the tree so it runs inside `npx vitest run`.

**Manual QA (mic/WS needs a human — headless limit, AGENTS.md):** matrix {web `next dev`, desktop build} × {mic, system, dual} × {en, zh}: finals ≤2s after pause; no duplicate lines (dedupe); degraded banner on server-stop test; busy contention (two capture tabs → second goes amber-busy, first uninterrupted); **cold model (server restart) first utterance**; **TTS: first speak after restart (lazy-load latency), configured `tts_model`/`tts_voice` respected, voice combo populated or static fallback**; long utterance >60s safety valve; desktop: badge healthy w/o `/api` routes; plugin-http POST reaches the LAN IP over plain http; **auth drill (optional, if admin enables bearer): empty token → distinct "token rejected" states on live/TTS/badge, not "offline"**.

---

## 11. Rollback (git-revert based)

**The config-flip rollback is gone by design** — after Phase P1 no build contains a Speaches backend to flip to.

- **Safe points:** each phase lands as an independent, green commit; tag `pre-audiocpp-cutover` at the Phase-0 tip. Rollback = `git revert <P1..Pn range>` (or `git reset` to the tag pre-release). Tests are reverted with the code (they encode the new contracts).
- **User config recovery:** the migration **never rewrites any machine's `config.yml`** — new keys are additive in that file and the deprecated shim (§5.1) reads old `speaches_*` keys under the **new** code, while the **old** code (post-revert) naturally reads them too. A user who updated their config to `stt_base_url` and then reverts gets the old code's built-in default unless the shim-era keys were also written — mitigation: `config.example.yml` carries both blocks until 2027-06 so users keep both in sync; README breaking-change note states "to roll back, restore the pre-migration binary/repo tag; your config.yml keeps working (deprecated keys are read with a warning)."
- **Desktop:** rollback = install the previous `.msi` (keeps reading `speaches_*` from the same local config.yml — old fields were never deleted from user files by the new build; the new Rust fields are additive-in-file, ignored by old binaries via serde's unknown-key tolerance… note: old binary *needs* `speaches_*` present; SettingsModal save under new code writes only new keys → mitigation on rollback: restore the old binary **and** restore `config.yml` from the pre-migration copy; the shim in the *new* code keeps the file useful either way — document both paths in the revert note).
- **Data:** no stores, no DBs, no persisted transcripts touched — transcript data lives app-side and is format-agnostic to the STT provider.

---

## 12. Risks & unknowns

| # | Risk / unknown | Mitigation |
|---|---|---|
| **RT** | **TTS contract/voice ids unprobed** (`/v1/audio/speech` param names, `include_params` shape, voice ids, mp3 support) — the pin ladder itself is a guess | Phase-T0 smoke test is a hard gate **before** code depends on results; static fallback `{breeze-tts2, alloy}` + combo-box inputs; operator-configurable pin; all three failing halts TTS sub-phase only (STT ships independently) |
| **R1** | Single inference lock per model → concurrent sessions/TTS+STT contention (503 busy) | shallow probes during live (§9); busy→ok-with-detail mapping; honest degraded (D5); OPTIONAL ops asks §13 |
| **R2** | `vibevoice-asr` broken (missing tokenizer.json) — someone pins it | registry/config examples name only `nemotron-asr-stream`; probe shows `loadable:false` with actionable error |
| **R3** | `dev`-build server drift (no image tag pin) → behavior changes under the adapter | OPTIONAL tag-pin ask §13; defensive parsing (tolerant wire parser, `/health.models` fallback); Phase-0 snapshots OpenAPI/responses in `plans/audiocpp-verify-2026-12.md` |
| **R4** | Relay adds a no-auth LAN hop | matches existing STT-route posture; forwards a **fixed path** on the config-resolved origin (no URL pass-through); §13 security note flags the upstream exposure; future-auth §8 ready |
| **R5** | `@tauri-apps/plugin-http` FormData/Blob multipart support | first desktop smoke early in P2; fallback = tiny Rust `#[tauri::command]` reqwest multipart (new, CI-gated) — deliberately not the default |
| **R6** | **No local Rust toolchain** — lib.rs edit unverifiable in sandbox | D3: every P2 commit gated on CI `cargo check` + `cargo test`; fields are additive `Option<String>` (lowest-risk shape); web ships independently if CI toolchain stalls |
| **R7** | Breaking config change strands a deployment (docker `-e SPEACHES_*` silently ignored) | README breaking-change note + `STT_*` env with **no silent env aliases** (a mis-set env fails loudly at the health badge, which now tells the truth) |
| **R8** | Shim drift: a user's old `config.yml` maps an old `speaches_base_url` pointing at the dead `:10300` into `stt_base_url` → app "works" against a dead server | warn-once message names the mapped value so the operator sees the stale origin immediately; badge goes red-down with the concrete URL in the error |
| **R9** | `language` code mismatch (`zh` vs `zh-CN` vs `auto`) | Phase-0 curl confirms accepted codes; adapter omits `language` when unresolvable (audio.cpp auto-detects) |
| **R10** | Partials-free UX regression for heavy users | D1 locked — accepted; Phase 4 spike is the only delta-restoration path |
| **R11** | Double resample quality (VAD 16k detection + adapter 24k→16k) | transcript audio resampled exactly once (§5.4); VAD resample affects detection only |
| **R12** | `page.tsx` desktop bootstrap + `useConversation` store dependency regress startup/config wiring | new store-wiring unit tests (§10) + existing stores tests; `/api/config` shape contract test |

---

## 13. OPTIONAL ops appendix — host `10.61.46.95` admin (recommendations, NOT prerequisites — D4)

The plan ships and is accepted **without any of these**. Each improves quality of life only:

| # | Ask | Value / rationale |
|---|---|---|
| O1 | Model residency | `nemotron-asr-stream` **and** the TTS pin (`breeze-tts2` or chosen) with `lazy_load: false` — removes ~5.6s cold STT loads and the tens-of-seconds cold TTS first utterance (§4.4) |
| O2 | `busy_timeout` | 300s → ~30s so busy servers answer fast; client's 30s abort currently converts a hang into an error event either way — this only sharpens the UX |
| O3 | Fix or hide `vibevoice-asr` | restore `tokenizer.json` or deregister; per-request load re-attempts burn the inference lock |
| O4 | **Security note (worth raising today, still optional to the plan):** the server has **zero auth + ui-management enabled** (model load/unload/upload reachable by anyone on the LAN) | deploy a `bearer_auth` frontend or firewall-ACL 10109 to SoulNotes hosts; disable ui-management remote access. **SoulNotes is future-auth-ready (§8) the day this lands — flip `stt_api_token`, zero app changes** |
| O5 | Pin the image tag | `dev` → explicit release tag (≥0.9.7, ideally 0.9.8) to stop behavior drift under the adapter |
| O6 | Capacity note | one inference lock per model → one active SoulNotes live session per pinned model; a second instance (pointed at by `stt_fallback_base_url` or a second client's `stt_base_url`) per concurrent user |
| O7 | CORS allowlist | **Not required** (D2 = relay-only). Revisit only if browser-direct is ever pursued as a latency optimization; then allowlist `http://localhost:3000` + the confirmed webview origin |

---

## 14. Phased sequence + acceptance gates

Every phase: `npx vitest run` **and** `npm run build` green (the sandbox gates per AGENTS.md); Rust-touching phases additionally CI-`cargo check`/`cargo test` (R6); mic/WS/TTS-audio behaviors are manual-QA rows (§10) — human at the wheel.

**Phase 0 — Server + TTS verification (no repo changes).**
STT contract curl snapshots (`GET /health`, `GET /v1/models`, batch transcribe of a known WAV in `en`+`zh`, concurrent-call busy shape) + **TTS smoke via `scripts/tts-smoke.mjs`** (3 calls, ladder order, per §4.2) — results recorded in `plans/audiocpp-verify-2026-12.md`.
**Accept:** STT batch + language codes confirmed (adapter parsers adjusted if not); **TTS pin decided** (first passing ladder entry) or TTS sub-phase formally halted with findings while STT proceeds.

**Phase 1 — Web cutover + full JS/Speaches purge (single green commit series).**
Adapter + seam + registry flip + `wire.ts` extraction + `speaches.ts` deletion + config rename + loader shim + both relays + `/api/config` shape + `page.tsx` + `useConversation` fix + `useTTS` rewrite (web path; desktop branch present but exercised in P2) + constants/appStore + `.env.example`/`config.example.yml` + P1 test rows.
**Accept:** vitest + build green; **grep gate green across `src/` (shim lines excepted)**; `git grep -n NEXT_PUBLIC_SPEACHES` empty; on `next dev` with a `config.local.yml`-less boot: badge shows `audio.cpp (Nemotron ASR)`, capture yields finals ≤2s after pause (manual), TTS speaks with `breeze-tts2` (manual); auth-error drill with a deliberately bogus `stt_api_token`: badge/TTS show the distinct token state (manual).
**End of P1: no web code path, config key, or env name references Speaches except the marked shim.**

**Phase 2 — Desktop (CI `cargo check` + `cargo test` gated).**
`@tauri-apps/plugin-http` + Rust `AppConfig`/defaults/`fetch_stt_models`/Rust tests + `tauri.ts` typing + `page.tsx` desktop bootstrap + badge desktop branch + SettingsModal + mocks + `src-tauri` config examples.
**Accept:** npm gates + cargo CI green; desktop build boots **with no config file** and captures against 10.61.46.95 (manual matrix rows); desktop TTS via plugin-http (manual); settings save writes new keys only; alias test proves an old `config.yml` still resolves on desktop; **`git grep -in speaches src-tauri/src src-tauri/capabilities` empty (shim exists only JS-side; Rust aliases live in the same marked-deprecation spirit via `#[serde(alias)]` with a `// DEPRECATED-SPEACHES-COMPAT` comment — grep gate allow-lists those lines too).**

**Phase 3 — Docs + final sweep.**
README env table + breaking note; `TASKS.md` rows; `AGENTS.md:20-25` prepared wording (owner-approved); `plans/production-deployment.md` superseded header; verify built-in defaults one last time (fresh boot, no config: web **and** desktop point at 10109 out of the box).
**Accept:** full-repo grep gate per §8 definition green (all tracked code/config + README + TASKS.md; AGENTS.md clean once the owner accepts; `plans/` historical bodies exempt by rule); `npx vitest run` + `npm run build` green. **End state: Speaches is gone from the product.**

**Phase 4 — Conditional true-streaming spike (non-blocking, separately approved later).**
Spike the `audio.cpp-server-frontends` websocket bridge driving `/live` incremental request-body streaming. Proven → reimplement `AudioCppSocket` over real WS (frames → streamed POST body; SSE `transcript.text.delta/partial/done` → wire-shaped delta/completed events with stable `seg_<n>` ids for dedupe) — zero hook/contract changes, partials light up through the existing streaming path. Not proven → Phase 4 closes permanently; finals-only stands.

> **SPIKE VERDICT (2026-12-11): NOT PROVEN — Phase 4 closes permanently.**
> Empirically against `ghcr.io/0xshug0/audio.cpp-server-frontends:cpu` (latest, digest
> `sha256:17bebc29…b839`) running `nemotron_asr` q8_0 in `mode:streaming`, fed with real
> TTS speech chunked in real time (100ms cadence). Throwaway probes lived in
> `%TEMP%\opencode\audiocpp-spike\` (never in the repo, per directive). Raw findings:
> 1. **The endpoint streams fine** — same image, plain HTTP listener, raw HTTP/1.1
>    `Transfer-Encoding: chunked` POST → HTTP 200, first `transcript.text.delta` at
>    **708ms into a 7.6s push** (ttft_ms 703), deltas throughout, `transcript.text.done`
>    only after the terminating chunk. `/live` + nemotron are healthy; the blocker is
>    purely transport.
> 2. **The websocket bridge cannot drive it.** Protocol is one text frame = one fully
>    materialized request: (a) every BINARY WS frame is rejected outright —
>    `binary WebSocket messages are not supported` (76/76 paced PCM frames); (b) an
>    envelope frame with no body dispatches the `/live` request **instantly** (empty
>    body → 400), so follow-on frames can never extend a request body; (c) one frame
>    carrying the full base64 body → 400 `live transcription requires an incrementally
>    delivered body (Transfer-Encoding: chunked)` at 45ms. There is no multi-frame
>    request-body mode to build streaming on.
> 3. **Regressed side-finding:** with `--frontend-listener websocket` active, even
>    *plain chunked-HTTP* `/live` on the same listener returns the same 400 (verified via
>    hand-rolled raw-socket chunked POST, node http, and curl `-X POST -T -`). Redeploying
>    the host on that image would therefore **remove** the only working `/live` path
>    (native clients) rather than enable a browser-facing one. Also note upstream's own
>    `-T -` example ships as **PUT**, which this build 404s (route is POST-only).
> 4. Upstream corroborates: `api.md` (§ live) — browsers can't drive `/live` at all
>    (fetch request-streaming is half-duplex); "A WebSocket transport … **could be added**
>    alongside this" — i.e. does not exist.
> Remaining path to partial deltas = a **native full-duplex relay** (desktop: Rust sidecar
> holding the chunked POST + SSE read, bridging to a local WS; web: would need a
> long-lived Next relay, which the static-export posture rejects — §Rejected). Design
> only; not built (no approval). If upstream ever ships a live-WS listener, revisit.

**Phase 5 — Live capture with partial deltas (BUILT 2026-12-11, desktop **and** web; owner
directive "I need performant live transcriptions to work" + "no separate app/container").**

Phase 4 closed the *image-swap* route. It did not close the transport itself: the reason
browsers cannot drive `/live` is that fetch request-streaming is half-duplex — **a native
client can**, and the app already has one: its own Rust side. So the relay is not a
sidecar process or a container, it is compiled into `SoulNotes.exe`. The web half uses the
same trick one level up: the web deployment already runs a long-lived Node process
(`next start`, `output: 'standalone'`), so its duplex leg is a route inside that server.

Shipped shape (no new process, port, image, or CORS change):

| Piece | File | Role |
|---|---|---|
| Rust relay | [`src-tauri/src/stt_live.rs`](../src-tauri/src/stt_live.rs) | one full-duplex `POST /live` per utterance (reqwest `Body::wrap_stream` + SSE pump), driven by `stt_live_open/append/commit/clear/close` commands; SSE payloads republished verbatim on a Tauri `Channel<LiveEvent>` |
| JS bridge | [`src/lib/stt/live-desktop.ts`](../src/lib/stt/live-desktop.ts) | IPC handle + `base64` PCM chunks; resolves `null` on a build without the commands (finals-only) |
| Seam | [`src/lib/stt/live.ts`](../src/lib/stt/live.ts) | `SttLiveChannel`/factory registry, exact-carry 24→16 streaming resampler, `/live` query, delta→**cumulative** mapping, optional WebSocket bridge for web |
| Adapter | [`src/lib/stt/audiocpp.ts`](../src/lib/stt/audiocpp.ts) | streams the utterance, maps `transcript.text.delta` → `conversation.item.input_audio_transcription.delta`, `.done` → `completed` with `acpp-<n>` item ids; keeps utterance audio until the final lands |
| Pipeline | [`useRealtimeTranscription.ts`](../src/hooks/useRealtimeTranscription.ts) | a final now **supersedes** its own partial line instead of duplicating it; `input_audio_buffer.cleared` (new `SttWireDecoded.discardPartial`) drops an abandoned partial |

Invariants worth keeping:
- **Lazily opened, promptly closed.** The model's single inference lock is taken on the
  first audio chunk of an utterance and released at the terminating chunk, so idle capture
  sessions no longer block TTS/batch calls, and the server's 30s idle / 600s total bounds
  cannot trip while nobody speaks.
- **Finals are never lost.** The adapter holds each utterance's PCM until the live final
  arrives; a bridge fault re-submits that audio to `POST /v1/audio/transcriptions`. A
  non-retryable fault (400/404: this server cannot do `/live`) or `LIVE_FAULT_LIMIT`
  retryable faults latches the session back to the shipped finals-only posture.
- **`sample_rate=16000` is declared truthfully** — the adapter resamples as it streams
  (fractional carry, verified sample-for-sample against the one-shot `downsample24to16`).
- The hook's `commit`-then-`clear` speech-end pair must not abort a committing request
  (that trailing `clear` is bookkeeping); only a lone `clear` is the VAD reset.

Config: `stt_live_enabled` (default **true**; both platforms obey it;
`STT_LIVE_ENABLED`) and `stt_live_ws_url` (`STT_LIVE_WS_URL`) — the latter is only an
**override** now: when set, the web client uses an external WS bridge instead of this
server's `/api/stt/live`. `/api/config` publishes `sttLiveRelayPath` so the client never
hard-codes the route. Rust `AppConfig.stt_live_enabled`, and
the desktop Settings modal exposes **Live partial transcription** in the Audio Server
section (the bridge is installed at app start, so toggling it needs an app restart).

Measured (local CPU spike with the same protocol, `nemotron_asr` q8_0, WS client → relay →
`/live`): first delta **700ms** into a 7.6s utterance, deltas streaming *during* the push,
final **+118ms** after commit, second utterance identical (per-utterance lifecycle).

**Web: bridge built the same day, inside the same process.** Phase 4's note claimed a web
relay would be rejected by "the static-export posture" — that was wrong: `next.config.ts` is
`output: 'standalone'` and the Dockerfile runs `npm run start`, so the web deployment *is*
a long-lived Node process. The relay therefore lives in that process as route handlers —
still no new port, image or CORS exception (and no `ws` dependency, since a browser cannot
open a WebSocket against a framework route but it can hold an SSE response):

| Piece | File | Role |
|---|---|---|
| Server relay | [`src/lib/stt/live-relay.ts`](../src/lib/stt/live-relay.ts) | per-session registry (globalThis, 8-session cap, idle sweep) + the duplex leg: `node:http` chunked `POST /live` per utterance, SSE parsed and broadcast to the tab; upstream counted in `trackInflightStt` so health stays shallow |
| Routes | [`app/api/stt/live/route.ts`](../src/app/api/stt/live/route.ts) + [`live/stream/route.ts`](../src/app/api/stt/live/stream/route.ts) | `POST` actions `session`/`audio` (`audio_b64`)/`commit`/`clear`/`close` + the `text/event-stream` downlink (`event: transcript` verbatim payloads, `event: relay` faults with `retryable`) |
| Browser client | [`src/lib/stt/live-http.ts`](../src/lib/stt/live-http.ts) | drives those routes as a `SttLiveChannel`: one serialized task queue (consecutive frames coalesced, `clear` drops undispatched audio) — order is what makes separate POSTs safe as one request body |

`/api/config` now publishes `sttLiveRelayPath`, and `page.tsx` installs the HTTP bridge by
default on web; `stt_live_ws_url` (with `createWsLiveChannel`) remains as the override for
deployments that serve the web app from somewhere other than this Next server. If the relay
routes are absent (older server build ⇒ 404) or at capacity (503), the factory resolves
`null` and web stays finals-only — no fault noise.

Measured against the **real** server (`10.61.46.95:10109`, `nemotron-asr-stream`) through the
relay: TTS-generated speech pushed at 100ms/frame → **zh-CN**: first delta **405ms** into a
13s push, 34 deltas during it, final +30ms after commit, all 56 characters correct;
**English**: first delta **715ms** into a 13s push, 36 deltas, final +20ms, 41/41 words. A
short (3s) utterance decodes in one burst just before the final — the model windows, not the
bridge: the same utterance through the desktop relay behaves identically. Per audio POST the
server logs 3–5ms, so the relay adds no meaningful latency.

### Gate audit (2026-12-11) — what has actually been executed

| Gate (per the phase above) | Status | Evidence |
|---|---|---|
| P0 STT + TTS contract snapshots | done | `plans/audiocpp-verify-2026-12.md`, `scripts/tts-smoke.mjs` green |
| P1 `src/` grep gate, `NEXT_PUBLIC_SPEACHES` empty | re-run green | `git grep -in speaches -- ':!plans'` → 12 files, every hit a `DEPRECATED-SPEACHES-COMPAT` line, a test that names the word, or the gate itself; `NEXT_PUBLIC_SPEACHES` outside tests/plans/README-note: none |
| P1/P2 vitest + build + cargo | green | 46 files / 675 tests; `npm run build` exit 0; `cargo test -p app --lib` 31 |
| P2 `git grep -in speaches src-tauri/src` allow-listed only | green | 6 hits, all `#[serde(alias)]` / shim tests with the marker comment |
| P3 docs sweep (`README`, `TASKS.md`, `plans/production-deployment.md`) | green after item 4 above | AGENTS.md's stale "config.yml is NOT gitignored" claim also corrected (`.gitignore:52` ignores it) |
| P3 full-repo grep gate definition | green | see P1 row; `plans/` historical bodies exempt by rule |
| P3 fresh boot, no config → defaults (web **and** desktop) | green | web: pruned standalone booted with no config → `:10109` / `nemotron-asr-stream` / `zh-CN` / live on / `breeze-tts2` / `alloy`; desktop: Rust default assertion `src-tauri/src/lib.rs:1622` |
| P5 web relay on the **production** server | green | `stt-live-smoke.mjs --app` against `node .next/standalone/server.js`: 390ms first delta, 34 deltas, 56/56 chars |
| §10 manual QA matrix + Live capture QA rows 1–10 | **open — needs a human** | microphone, desktop build, contention and auth-drill rows cannot run headless |

### Live capture QA (manual — the mic path cannot run headless)

1. Desktop, `config.yml` → `stt_base_url` at the audio.cpp host, no `stt_live_enabled` key
   (default on). Start capture, speak one sentence. Expect: words appear **while still
   speaking** (~1s behind), one panel entry per utterance (no doubled text), no duplicate
   entries after a pause.
2. Say two sentences with a pause. Expect two entries; the second starts a fresh `/live`
   request (watch for `POST /live` per utterance in the server log).
3. While capture is running, trigger a TTS playback / use the Translate panel. Expect both
   to still work (lock is only held during speech).
4. Restart the audio.cpp server mid-capture and keep talking. Expect: a `live fault` warn in
   devtools, then finals keep arriving (batch re-submit), and after 2 faults the session
   logs `finals-only for this session`.
5. Point `stt_base_url` at a server build without `/live` (or any 400): first utterance
   faults non-retryable → one warn, then finals-only for the rest of the session.
6. Set `stt_live_enabled: false` (or uncheck **Live partial transcription** in the
   desktop Settings → Audio Server and restart the app) → behaviour identical to the
   2026-12 finals-only release.
7. Long silence (>30s) with capture open: no server-side idle timeout errors (audio stops
   flowing at VAD silence, and the VAD reset clears the utterance).
8. `zh-CN` and `en` both produce partials; a bare `zh` pin must not be used (500).
9. Press **Stop** while still speaking: the partial words already shown stay in the panel
   (they are not dropped when the session tears down).
10. **Web** (`npm run build && npm start`, then open the page in a browser): the same
    capture flow now streams partials — `/api/stt/live` + `/api/stt/live/stream` appear in
    devtools' Network tab (the stream row stays pending for the whole session, audio POSTs
    are ~4ms each). Relay faults show as `[stt.live.web]` / `live relay` warns and finals
    keep arriving. `stt_live_enabled: false` restores the previous finals-only web posture
    with no route traffic at all.

### Do-not-touch list (all phases)
LLM/Ollama layer ([`llm-client.ts`](../src/lib/llm-client.ts)), gamification/vocab/SRS, [`wasapi_loopback.rs`](../src-tauri/src/wasapi_loopback.rs) + Rust audio capture (cpal), Silero model files, `TranscriptPanel`/`OutputPanel` internals, [`dedupe.ts`](../src/lib/stt/dedupe.ts)/[`audio-batcher.ts`](../src/lib/stt/audio-batcher.ts)/[`retry.ts`](../src/lib/stt/retry.ts) logic, [`failover.ts`](../src/lib/stt/failover.ts) logic (comment only), [`health.ts`](../src/lib/stt/health.ts) mapping semantics (busy/auth detail mapping added via probe `detail`, not mapper changes), VAD service, `REALTIME_AUDIO` numeric values.

---

## Changelog vs the 2026-12-10 draft

- Full-purge scope mandated: Speaches rollback backend, `speaches_*` live chain, hybrid posture, "DO NOT MIGRATE TTS" section, and the "when to delete speaches.ts: never" stance are **removed/reversed**; TTS migration is now in-scope with a self-verifying smoke gate; rollback converted from config-flip to git-revert.
- "Decision needed from user" deleted → **"Decisions (LOCKED)"** (§2): D1–D5, TTS pin/ladder, shared `stt_base_url`, single `stt_api_token`.
- `stt_browser_direct` optionality deleted (D2); CORS asks demoted to the OPTIONAL appendix.
- Phases reordered: purge lands in Phase 1 (was "never"), desktop in Phase 2 (was 1b), TTS folded into Phase 1 web-side with Phase-0 smoke gate; docs sweep as Phase 3.
- New sections: TTS design (§4), future-auth (§7), purge table (§8), git-revert rollback (§11), OPTIONAL ops appendix (§13, was "asked actions" incl. one blocking item — nothing blocks now).

## Post-landing fixes (2026-12-11, after Phases 0–5)

1. **Web `/live` bridge** — Phase 5's web half, in the same Next process
   (`src/lib/stt/live-relay.ts` + `/api/stt/live{,/stream}` + `src/lib/stt/live-http.ts`).
   Measured live against the real server: zh-CN first delta **405ms**, 34 deltas,
   final +30ms, 56/56 characters; English 715ms / 36 deltas / 41 words.
   `scripts/stt-live-smoke.mjs` re-proves it headless (server TTS as the voice);
   `--direct` isolates the transport, and its `sample_rate=16000` declaration is
   confirmed by a clean transcript of 16kHz audio.
2. **`load-config.ts` ate inline comments** — the line parser had no comment
   handling, so copying a documented line from `config.example.yml`
   (`tts_voice: "alloy"   # …`) stored the comment text AS the pin. That is how a
   correct-looking config produces a mystery 400/500. Fixed with
   `parseYamlScalar` (quotes + ` #` comments, `key: # note` = unset), applied to
   both the `config.yml` and `config.local.yml` loops, and pinned by
   `src/lib/__tests__/config-example-parse.test.ts`, which now parses the shipped
   template through the real rules.
3. **Machine config files were still pinned to the retired host** —
   `config.yml` *and* `config.local.yml` carried the legacy
   `speaches_base_url: http://10.61.46.95:10300` + `Systran/faster-whisper-large-v3`
   + bare `zh` (which the server answers with a 500). Both now use the neutral
   key set at `:10109` / `nemotron-asr-stream` / `zh-CN`, with the live + TTS keys
   written out. The warn-once shim no longer fires on this machine. (Backups:
   `%TEMP%\opencode\config-backups-20261211`.)
4. **`plans/production-deployment.md` still described the retired backend** — the
   Phase-3 gate required a superseded header there and it never landed, so the doc
   told operators to deploy `SPEACHES_BASE_URL=…:10300` and the dead
   `NEXT_PUBLIC_SPEACHES_*` client vars (exactly the poisoned-config class of bug in
   item 2). Rewritten to the current shape: audio.cpp `:10109`, neutral `STT_*` /
   `TTS_*` keys, no client-side audio vars, a `/api/config` + `/api/stt/health` +
   live-partial verification procedure, "only finals" troubleshooting, and the
   correct CORS answer (none — web rides this app's `/api/*`, desktop uses Tauri
   plugin-http, so the audio host keeps CORS disabled).
5. **The standalone build artifact contained machine secrets** (off-plan, found
   running Phase 3's "fresh boot, no config" gate). `output: 'standalone'` + the
   runtime config read at `join(process.cwd(), CONFIG_PATHS.primary)`
   ([`load-config.ts:107`](../src/lib/load-config.ts),
   [`api/config/route.ts:28`](../src/app/api/config/route.ts)) is unresolvable to the
   file tracer — the joined segment is an imported constant, not a literal — so it
   emitted **the whole project root** per route: every `.nft.json` listed 14,983
   files, `.next/standalone` reached **22.6 GB** (a duplicate of the Rust `target/`)
   including byte-identical copies of gitignored `config.yml` / `config.local.yml`.
   `COPY --from=builder /app/.next` in the Dockerfile ships all of it, and there was
   no `.dockerignore` either, so `COPY . .` sent the same 22 GB + tokens as build
   context. `outputFileTracingExcludes` is NOT a fix here: Next resolves the pattern
   against the app dir and hands picomatch a backslash-separated path without
   normalising the pattern (`collect-build-traces.js:510-521`), so nothing matches on
   Windows — verified by measurement, not inference. Landed instead:
   [`scripts/prune-standalone.js`](../scripts/prune-standalone.js) (wired into
   `npm run build`, allow-lists `server.js`/`package.json`/`node_modules`/`.next`/
   `public`, deletes and reports everything else, warns loudly when a config file was
   copied) and a `.dockerignore`. Measured: standalone **22,589 MB → 92.5 MB**, zero
   `config*.yml`/`.env*` inside, build exit 0.
   **Operational note: any image built before this guard may contain the operator's
   real tokens — rebuild rather than reuse.**
6. **Phase 3's remaining gate closed, and with it the last headless Phase-5 proof** —
   the pruned standalone bundle (which therefore has *no* `config.yml`) was booted as
   `node .next/standalone/server.js` with no env overrides: `/api/config` resolved
   `audio-cpp` / `http://10.61.46.95:10109` / `nemotron-asr-stream` / `zh-CN` /
   `sttLiveEnabled=true` / `breeze-tts2` / `alloy` from built-in defaults alone (the
   desktop half is pinned by `src-tauri/src/lib.rs:1622`), and
   `scripts/stt-live-smoke.mjs --app http://127.0.0.1:3499` streamed partials **on the
   production server for the first time** — first delta **390ms**, 34 deltas, 56/56
   characters, final +20ms. Previously the web relay had only ever run under `next dev`.

## Manual QA found three real bugs (2026-12-12)

Every headless gate in this plan was green while **web capture was 100% broken**. None of
these were reachable from an API-level test: they live in browser-only code paths (CORS
policy, AudioWorklet cadence, `public/models` binary pairing). The QA row that surfaced
them is §Live capture QA row 10, run by a human.

7. **The shim's OPEN gate called the audio origin from the browser** (`ebced80`) —
   `openWhenHealthy` did `GET http://<audio-host>/health` to decide whether the socket may
   open. Desktop is fine (plugin-http = Rust fetch, no CORS); in a browser the host's
   disabled CORS makes it a guaranteed abort, so the socket reported "STT transport error"
   and recording never started. Web now probes **this app's** `/api/stt/health?deep=0`
   (shallow — opening a session must not contend the model's single inference lock) and
   reads the audio server's verdict from the body, mapping a rejected-token `detail` to
   `AUTH_REQUIRED` per §7; desktop keeps the direct origin probe with the bearer token, and
   no bearer token ever goes to the app's own route. **Why the suite missed it:** the seam
   tests stubbed fetch on a `url.includes('/health')` substring, which matched both URLs —
   green while the product was broken. Pinned by
   [`audiocpp-open-gate.test.ts`](../src/lib/stt/__tests__/audiocpp-open-gate.test.ts),
   which asserts the **URL** on both platforms.
   **Rule going forward: no browser code may fetch an audio.cpp origin directly.**

8. **`public/models` wasm pair did not match `onnxruntime-web`** (`3b76353`) — the runtime
   was 1.26.0, the committed binaries were 2026-05-24 (1.23-era), producing
   `r._OrtGetInputOutputMetadata is not a function`. Consequence was nearly silent: Silero
   never loaded and the pipeline logged "VAD initialization failed, audio will pass through
   without VAD". Re-synced from `node_modules/onnxruntime-web/dist` (byte-identical), which
   is what `public/models/README.md` already prescribed on upgrade. This is what was hiding
   bug 9.

9. **VAD swallowed the entire web microphone** (`74cc4d9`) — `processInt16` inferred only
   frames of ≥384 samples and **kept no remainder**, while the web capture chain hands it one
   AudioWorklet render quantum at a time (128 samples → ~85 after the 24→16kHz downsample).
   So nothing was ever classified, `isSpeech` never flipped, and `gateAndSend` dropped every
   chunk: **no partials, no finals, no error, blank panel** — and because the wire's 100 ms
   batcher sits *after* the gate, finals-only capture died the same way. Desktop never hit
   it (cpal delivers multi-ms buffers), and with bug 8 present the code took the passthrough
   branch, which is why it read as a VAD-quality question rather than data loss.
   `VadService` now carries sub-frame audio until a full 512-sample frame exists
   (`resetFull` drops the remainder, `reset` keeps it), making chunk size the caller's
   business. Pinned by
   [`vad-service-frames.test.ts`](../src/lib/__tests__/vad-service-frames.test.ts), which
   feeds the real 85-sample worklet cadence — 5 of its 7 cases fail against the old loop.
   **Do-not-touch note:** the list above says leave the VAD service and the model files
   alone; both were touched deliberately, and only because these were total-capture failures
   and the new tests fail against the old code.

**Also worth knowing (not bugs):** `npm start` cannot serve this app at all — `next start`
refuses `output: 'standalone'` and 404s every API route — and the standalone bundle does
**not** contain `.next/static` unless it is copied in, so
`node .next/standalone/server.js` shows a blank page with asset 404s (its API routes are
fine, which is why headless smokes never noticed). Use `npx next dev -p <port>` for
interactive browser QA.
