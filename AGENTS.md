# SoulNotes — Agent Context

Everything below is working knowledge for future agents (and for Andy).
Verify against the code before relying on a detail — this file was last
reconciled with the tree on 2026-12-11.

## What this app is

A speech/learning studio: live microphone transcription, real-time
translation, meeting summaries, an AI conversation partner, and a
spaced-repetition vocabulary flashcard system. Shipped as a Next.js web app
and wrapped as a Windows desktop app via Tauri (`src-tauri/`).

## Stack

- **Next.js** (web + API routes) with **Tailwind v4**
- **Tauri** (Rust) for the desktop shell — the Rust toolchain DOES work in this
  sandbox (`cargo 1.92`, verified 2026-12-11: `cargo test -p app --lib` runs in
  `src-tauri/`), so desktop changes are gateable locally; `next build` +
  `vitest` remain the web gates
- **Transcription + TTS (2026-12 cutover)**: a single **audio.cpp** server
  (0xShug0/audio.cpp, `audiocpp_server`) behind `stt_base_url` (default
  `http://10.61.46.95:10109`) serves batch STT (`/v1/audio/transcriptions`,
  pin `nemotron-asr-stream`) and speech (`/v1/audio/speech`, pin
  `breeze-tts2`, voice `alloy`, replies always audio/wav 24kHz mono). Live
  capture streams **partial deltas** through a duplex bridge that ships **inside
  this app** on both platforms: desktop uses its OWN Rust relay
  (`src-tauri/src/stt_live.rs`: one full-duplex
  `POST /v1/audio/transcriptions/live` per utterance, SSE republished over a
  Tauri `Channel` — compiled into the executable), web uses an in-server relay
  (`src/lib/stt/live-relay.ts` behind `/api/stt/live` + `/api/stt/live/stream`,
  driven by `src/lib/stt/live-http.ts`) riding the same Next process that serves
  the page — nothing to deploy, no new port, no CORS. Neither route is a
  container: the 2026-12-11 Phase-4 spike CLOSED the container route (the
  `audio.cpp-server-frontends` bridge materializes each text frame as one whole
  request and cannot stream a `/live` body — do NOT put the host behind that
  listener again; details + raw evidence in `plans/audiocpp-stt-migration.md`).
  A live fault re-submits that utterance to batch, so finals are never lost.
  Language codes must be full locales (`zh-CN`; bare `zh` gets a 500;
  empty/`auto` = server auto-detect). The server holds ONE inference lock per
  model: health probes stay SHALLOW while a live session runs (a deep probe
  contends the lock; 503 `server_busy` is the contention signal).
  `vibevoice-asr`/`vibevoice-tts` are broken packages on this host (missing
  tokenizer.json) — never pin them. Server has NO auth today; `stt_api_token`
  is wired end-to-end for the day bearer auth is enabled (401/403 surface as
  a distinct "token rejected" state, never "offline"). Server CORS is
  disabled: web rides the Next relays (`/api/stt/transcribe`, `/api/tts`,
  `/api/tts/voices`), desktop rides `@tauri-apps/plugin-http` (Rust fetch —
  no CORS). The previous WS audio backend was purged 2026-12; migration
  record = `plans/audiocpp-stt-migration.md`.
- **Ollama** for LLM work (translate/summarize/conversation). On Sarva, the
  native ollama is `<your-ollama-host>:10102 (LAN deployment)` (models: aya-expanse, llava,
  minicpm-v locally; deepseek-v4.1-flash:cloud, glm-5.3-flash:cloud,
  glm-5.3:cloud, kimi-k3.1-pro:cloud via ollama.com). The llama-swap proxy on
  `:10101` serves a different 19-model list (Qwen3.x, Gemma4, Kat-Coder…) —
  do not mix the two model names.
- Tests: **vitest** (web). No e2e framework yet.

## Config model (important)

- `config.example.yml` is the committed template; the loader reads
  `config.yml` (first of: repo root, `config/`, `/app/data/config.yml`) and,
  since 2026-11-12, merges `config.local.yml` over it for machine-local
  overrides (`config.local.yml` is gitignored; `config.yml` is NOT — never
  commit tokens in it).
- `config.yml` is machine-local and uncommitted — don't `git add` it.
- Env vars override config (`LLM_PROVIDER`, `OLLAMA_BASE_URL`, …) — see
  `buildLLMConfig()` in `src/lib/llm-client.ts`.
- Audio keys are provider-neutral (2026-12 cutover): `stt_backend` (only
  `audio-cpp`), `stt_base_url` (default `http://10.61.46.95:10109`),
  `stt_transcribe_model`, `stt_transcribe_language`, `stt_api_token`,
  `tts_model`, `tts_voice`, `tts_base_url` (defaults to `stt_base_url`) —
  plus unchanged `stt_fallback_*` / `stt_degraded_ui_banner`, and the live-capture
  pair `stt_live_enabled` (default true; the in-app `/live` bridge on BOTH platforms) /
  `stt_live_ws_url` (optional: points the WEB client at an EXTERNAL `/live` WS bridge
  instead of this server's own `/api/stt/live` relay — only needed when the web app is
  served from somewhere other than this Next server). Env mirrors
  are the upper-case names (`STT_BASE_URL`, …). The legacy
  DEPRECATED-SPEACHES-COMPAT `speaches_*` keys are still read (warn-once
  shim, sunset 2027-06), and **config still beats built-in defaults**: a
  `config.yml` pinning the retired `:10300` host wins over the `:10109`
  default — fix such files (Settings UI or edit) before trusting the health
  badge. All `NEXT_PUBLIC_*` audio env vars are DEAD (no aliases,
  deliberately — a mis-set deploy must fail loudly).
- If a configured ollama model does not exist on the server, ollama attempts
  to PULL it on first call — that looks like an infinite hang rather than an
  error. After changing pins, verify against `GET /api/tags` on the ollama
  host before assuming the app is broken.
- Auth semantics are house-convention: routes call `requireAuth`/`requireUser`
  which THROW `AuthError`; every `catch` must translate `error instanceof
  AuthError` into `error.statusCode` (see `src/app/api/board/route.ts` for
  the canonical shape).

## Verified working (2026-12-11)

- `npx vitest run`: 45 files, 668 tests green (includes the audio-purge grep
  gate covering `src/`, the config examples, README.md and AGENTS.md, plus the
  live-capture seam tests and the web `/live` relay suite)
- `npm run build`: clean (Next standalone + Tauri static copy); `/api/stt/live`
  and `/api/stt/live/stream` appear as dynamic (`ƒ`) routes
- `cargo test -p app --lib` (in `src-tauri/`): 31 passed
- `node scripts/tts-smoke.mjs`: live TTS smoke against the audio.cpp server
  (`breeze-tts2` / voice `alloy`) — contract recorded in
  `plans/audiocpp-stt-migration.md`
- `node scripts/stt-live-smoke.mjs --app http://127.0.0.1:3457`: **live partials
  through the web relay, measured against the real server** — 35 deltas during a
  15s push (first at 718ms), final 25ms after commit, 48/48 words. `--direct`
  skips this repo and calls `/live` itself (it also proves `sample_rate=16000` is
  honoured). No microphone needed: the script synthesizes speech with the
  server's own TTS.
- Live API smoke through `next dev` with `config.yml` pointed at Sarva:
  `POST /api/translate` ja→en via `deepseek-v4.1-flash:cloud` returns natural
  English in <1s

## Test locally (what works headless)

Run JS commands from the **uppercase** `D:\SoulNotes` cwd — a lowercase drive
letter breaks vitest file collection in this sandbox (known environment
quirk).

```
npm ci && npx vitest run && npm run build   # from D:\SoulNotes (uppercase!)
cd src-tauri && cargo test -p app --lib     # Rust config/serde gate
node scripts/tts-smoke.mjs                  # live audio.cpp server smoke
node scripts/stt-live-smoke.mjs --app http://127.0.0.1:3457   # live /live partials
npx next dev -p 3457   # then curl the /api/* routes
```

The microphone path (getUserMedia) cannot be exercised from a headless
sandbox — audio needs a human at the wheel. Live capture itself CAN be driven
headless (`stt-live-smoke.mjs` synthesizes the speech), so "the mic is broken"
and "the `/live` transport is broken" are separable questions.

Migration record: `plans/audiocpp-stt-migration.md` (audio-backend cutover,
Phases 0–3 landed 2026-12-11; Phase 4 websocket-streaming spike closed
2026-12-11 — the bridge cannot stream `/live`; Phase 5 shipped the same day:
partial deltas through in-app duplex bridges on BOTH platforms — desktop's Rust
relay `src-tauri/src/stt_live.rs`, web's in-server relay
`src/lib/stt/live-relay.ts` behind `/api/stt/live` — with batch finals as the
automatic fallback).
