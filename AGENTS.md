# SoulNotes — Agent Context

Everything below is working knowledge for future agents (and for Andy).
Verify against the code before relying on a detail. This file was last
reconciled with the tree on 2026-12-30 (LLM section and speaker labels; earlier
passes on 2026-12-11 to 2026-12-19 covered audio, desktop capture, UI and
persistence).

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
  `vitest` remain the web gates. Backend modules (2026-12-18 split):
  `lib.rs` builder/command registry; `audio.rs` capture state + cpal devices;
  `wasapi_loopback.rs` Windows system audio (format-aware f32 conversion);
  `config.rs` AppConfig + secret-safe persistence (in-memory tokens are
  plaintext, encrypted only on disk; Settings saves preserve device/prompt/
  tts_base_url fields); `encryption.rs` AES-256-GCM v2 (random nonce; decrypts
  legacy v1); `llm.rs` OpenAI-compatible translate/summarize/conversation +
  `correct_transcript` / `chat_sessions` (per-request `Channel` streaming,
  shared SSE parser in `sse.rs`); `models.rs` `/v1/models`;
  `stt_live.rs` `/live` relay; `call_detect.rs` (Windows) WASAPI mic-usage
  poller that emits `call-activity` (`{ apps }`) every 2 s when the list
  changes — prompt only, never captures audio, excludes our own PID;
  `util.rs` helpers.
  Frontend desktop bootstrap lives in `DesktopRuntimeInit` (layout root) and
  re-runs after Settings save (transports installed once; live toggle re-applied).
  Desktop/web parity: config keys match (`stt_fallback_*`,
  `stt_degraded_ui_banner`, `stt_live_enabled` included); backup ZIP / CSV /
  Anki .apkg use `src/utils/download.ts` (native save dialog on desktop);
  parity gaps are intentional/known: desktop health badge is a shallow client
  probe (no deep/busy/server-side fallback probe) and desktop uses its own Rust
  `/live` relay rather than web's `/api/stt/live` or external `stt_live_ws_url`.
  Desktop audio IPC: Rust `AudioBatcher` (~50ms) + base64 `AudioChunk.data`
  (never go back to per-callback Vec<u8> JSON arrays — 200 events/s JSON
  flooded the webview and made transcription lag seconds); JS decodes base64
  and coalesces 1024 samples (~43ms) before VAD/live. Default desktop capture
  mode is `microphone` like web (dual only when saved/selected). Dual mode
  keeps mic and system separate: `useTauriAudioCapture` emits per-source chunks
  (never mixed/concatenated), and `useMultiSourceTranscription` runs two
  independent pipelines (own `VadService`, own transport) with source-tagged
  transcript messages merged chronologically (Mic/Speaker badges + highlight in
  `TranscriptPanel`). Because audio.cpp holds ONE inference lock per model, a
  global FIFO lease (`src/lib/stt/request-queue.ts`) serializes live utterances
  and batch requests so only one source request runs at a time; the other
  buffers and replays when its turn arrives. Single-source modes acquire
  immediately / start only the active pipeline (unchanged latency).
  The VAD `gateAndSend` chain is serialized (Silero ONNX session is not
  reentrant: overlap throws "Session already started"/"Session mismatch").
  External-audio auto-reset reconnect must use `setupExternalTranscription`,
  never the web `setupRealtimeTranscription` (it calls getUserMedia → permission
  popup and duplicates capture).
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
- **Browser code must never fetch an audio.cpp origin directly** (learned in manual QA
  2026-12-12, when it broke 100% of web capture): that host ships with CORS disabled, so a
  browser call to `http://<audio-host>/…` is always a CORS abort. Everything web goes
  through this app's `/api/*` — including the shim's socket OPEN gate, which on web probes
  `/api/stt/health?deep=0` and on desktop probes the origin directly over plugin-http
  (`openGateProbe` in `src/lib/stt/audiocpp.ts`, URLs pinned by
  `src/lib/stt/__tests__/audiocpp-open-gate.test.ts`). API-level tests cannot see this
  class of bug; only a browser can.
- **Capture-chain rates are load-bearing:** the web worklet posts one 128-sample render
  quantum at a time (`public/worklets/audio-processor.worklet.js`), the pipeline convention
  is 24kHz, and `VadService` resamples to 16kHz internally — so it must carry sub-frame
  samples across calls or it classifies nothing and `gateAndSend` drops every chunk
  silently (blank panel, no error anywhere). The 100ms `REALTIME_AUDIO.sendBatchSamples`
  batcher sits AFTER that gate, so it never rescues VAD. Related: `public/models/ort-wasm-*`
  AND `public/models/ort.wasm.min.mjs` (imported by URL from the speaker worker)
  must be re-copied from `node_modules/onnxruntime-web/dist` whenever that dependency
  upgrades — mismatched glue⇄wasm shows up as `r._OrtGetInputOutputMetadata is not a
  function` plus "VAD initialization failed".
- **Silero model must be the official v4.0 ONNX export.** `public/models/silero_vad.onnx`
  (1,807,522 bytes, sha256 `a35ebf52…`) uses the split `h`/`c` [2,1,64] state contract
  that `vad-service.ts` now feeds. The file that shipped for a year (2,327,524 bytes,
  from `cb084d1`) declared the combined-state signature the old code fed AND returned
  valid-looking probabilities — but scored REAL speech at max 0.156, so the VAD gate
  never opened and `gateAndSend` silently dropped 100% of the microphone (blank panel,
  no error — the exact 2026-12-13 "no text ever appears" symptom). Both halves are now
  pinned: `src/lib/__tests__/vad-model-contract.test.ts` checks the exact bytes AND the
  `h`/`c`/`hn`/`cn` feed shapes. Any future model swap MUST re-verify max-probability on
  real speech in a browser (API tests cannot see a mis-scoring model).
- **Source language is always a full locale on the wire.** The store keeps the
  `(zh, variant)` pair; `toSourceLocale`/`fromSourceLocale` in `constants.ts` are the ONLY
  translators between that and the STT-server locale (`zh-CN`/`zh-TW`). The CapturePanel
  dropdown options and the config seed (both `page.tsx` and `desktop-bootstrap.ts`) speak
  the locale form. Never put a bare `zh` or the internal `zh-simplified`/`zh-traditional`
  on the wire — the audio.cpp server 500s them ("unsupported language prompt"); and a raw
  `zh-CN` in the store matched NO `<option>`, so the dropdown displayed "English" while
  capture streamed zh-CN (the second half of the 2026-12-13 blank-panel bug). Guarded by
  `src/lib/__tests__/source-locale.test.ts`.
- **One LLM client** for translate/summarize/conversation: the OpenAI-compatible
  client in `src/lib/llm-client.ts` (`/v1/chat/completions` + `/v1/models`). It
  replaced the Ollama SDK and the per-provider abstraction on 2026-12-09
  (`c0cb804`), so there are no `ollama_*` config keys and no `LLM_PROVIDER`
  switch any more. Keys: `openai_compatible_base_url`, `openai_compatible_api_token`,
  `openai_compatible_translate_model`, `openai_compatible_summarize_model`,
  `openai_compatible_conversation_model` (env mirrors `OPENAI_COMPATIBLE_*`) and
  `summarize_max_tokens` (summary output budget; default 8192, env
  `SUMMARIZE_MAX_TOKENS`); the three model pins default to empty and MUST be set. Any conforming server works:
  llama.cpp, LM Studio, vLLM, text-generation-webui, OpenRouter, or Ollama through
  its own `/v1` port. On Sarva, this checkout's `config.yml` points at the
  llama-swap proxy `http://10.61.46.95:10101` (pins such as
  `unsloth/Phi-4-mini-instruct-GGUF:Q4_K_M`); the native ollama on `:10102` serves
  a different model list (aya-expanse, deepseek-v4.1-flash:cloud, …). Both answer
  `/v1/models` — do not mix the two hosts' model names.
- Tests: **vitest** (web). No e2e framework yet.
- UI: **Aurora Glass** design system (`src/app/globals.css`) + stroke SVG icon
  set (`src/components/icons.tsx`) — see the UI section below.

## Persistence, file transcription, hydration, releases (2026-12-19)

- **Desktop hydration:** never call `isDesktopMode()` directly during render.
  Use `useIsDesktopMode()` (`useSyncExternalStore` with server snapshot `false`,
  then client value after hydration). Direct calls in `AppHeader`, home,
  conversation, `SttHealthBadge` made desktop controls appear only on the
  client and aborted hydration with React #418.
- **Session history:** IndexedDB DB `soulnotes-sessions` (v2: `sessions` +
  `conversationSessions` stores, `src/lib/session-db.ts`), `useSessionHistory`,
  and a debounced (600ms) autosave in `src/app/page.tsx` covering live
  recordings + uploaded files. `SessionHistoryPanel` (shown in the side
  drawer opened by the **History** button in the page header, so it adds no
  height to the page) supports search, inline rename, clear-all, expandable
  source-tagged details, Export .md, Load (hydrates saved translation/summary
  without re-calling the LLM; restores languages) and two-click Delete; the
  latest session auto-reopens on refresh.
  AI Conversation Partner sessions save on `endSession` and appear in
  `ConversationHistoryPanel` on `/conversation`. Backup ZIPs include/restore
  `sessions.json` + `conversationSessions.json`.
- **Pronunciation + gamification:** `src/lib/gamification-actions.ts` awards
  pronunciation attempt XP (`XP_VALUES.PRONUNCIATION_ATTEMPT` + quality +
  mastery bonus), updates daily streak/language progress/pronunciation averages
  + session minutes; `usePronunciationPractice` records learning-profile
  practice sessions too; `/dashboard` has `PronunciationCard` (score, attempts,
  mastered, practice link). Keep the pronunciation page's unmount cleanup on an
  empty-dep effect — depending on `session` used to end the drill after each
  attempt.
- **File transcription:** `CapturePanel` drop zone + file picker →
  `useFileTranscription` → `src/lib/stt/file-transcription.ts` decodes via
  `AudioContext.decodeAudioData`, mixes mono/16kHz PCM, segments ≤25s at quiet
  boundaries, and transcribes through the batch transport under the global STT
  queue lease. Results are imported through
  `useMultiSourceTranscription.importTranscript()` with `source: 'file'`.
  Limits: 100 MB / 30 min. `src-tauri/tauri.conf.json` sets
  `dragDropEnabled: false` so HTML5 drop works in the Tauri WebView.
- **Transcript import (2026-12-30; anarlog subtitle-parser borrow, MIT):**
  `src/lib/transcript-import.ts` parses WebVTT/SRT (cue timing, `<v Name>` /
  `Name:` speakers, caption markup stripped) into `source: 'file'` transcript
  messages; the same CapturePanel drop zone/picker accepts `.vtt`/`.srt`
  (≤10 MB) and `useFileTranscription` returns them without decoding or STT.
  Saved with `kind: 'transcript'` (title "Imported transcript" when empty).
  `buildSessionRecord` / `sessionMessagesToLive` now preserve `speakerName`
  on lines that have no voiceprint id.
- **Transcript editing + Markdown export:** `src/lib/transcript-edit.ts` +
  edit mode in `TranscriptPanel` (disabled while recording/transcribing): edit
  a line's text, reassign speaker (existing voiceprint/label, custom name,
  or **Apply to all** from the same speaker), **Merge ↑** into previous, and
  delete. Edits go through `useMultiSourceTranscription.setTranscriptMessages`
  (imported override) so autosave/history and translation/summary refresh.
  `src/lib/session-export.ts` formats a saved session as one Markdown file
  (metadata, transcript lines via `formatTranscriptForSave` — the same full
  date+time stamps/speaker/source format as Transcript → Save, plus
  translation and summary); `SessionHistoryPanel` has **Export .md** wired to
  `saveToFile`.
- **History load preserves languages/translation/summary (2027-01-02
  feedback):** boot-time language seeding (`/api/config` on web,
  `bootstrapDesktopAudio` on desktop) could resolve AFTER the latest session
  auto-restored, resetting the source language to the config default and
  clearing the saved translation / regenerating the summary (then autosaving
  the corrupted languages). `src/lib/language-seed.ts` locks seeding once
  `restoreSessionToWorkspace` runs (both web config and desktop bootstrap
  check it). `sessionMessagesToLive` also falls back to showing
  `record.transcript` as one line when a legacy record has no saved messages.
  Verified in the browser: a zh-CN→en session reloads with zh-CN/en selected,
  saved translation restored, summary not regenerated, and IndexedDB unchanged.
- **"This is me" microphone label:** `src/hooks/useMicLabel.ts`
  (localStorage `soulnotes_mic_label`) names lines with `source: 'mic'` in
  `TranscriptPanel`, `SessionHistoryPanel`, saved `transcript.md`, and session
  Markdown exports; `SpeakerPanel` edits it. Empty = normal Mic/speaker chips.
- **LLM transcript correction (review-and-apply, 2026-12-30; anarlog
  transcript-patch borrow, MIT):** `TranscriptCorrectionBar` in
  `TranscriptPanel` calls `POST /api/transcript-correct` (web) or Rust
  `correct_transcript` (desktop), both using the configured **summarize
  model** (no new config keys) and the shared prompt/parser contract in
  `src/lib/transcript-correction.ts` / `llm.rs` (JSON-only
  `{"corrections":[{"id","text"}]}`, conservative, no add/remove/reorder).
  Suggestions appear as a review list with checkboxes and are applied only
  when the user clicks Apply (through `applyTranscriptCorrections`).
- **Ask across saved sessions (chat + local search):** `src/lib/session-search.ts`
  tokenizes questions (English stop-words removed; CJK bigrams), scores saved
  sessions across title/summary/transcript/translation, returns snippets, and
  packs numbered excerpts into a budgeted context block. `useSessionChat`
  retrieves top 5 sessions locally and calls `POST /api/session-chat` (web) or
  Rust `chat_sessions` (desktop, **conversation model**, system prompt kept in
  sync with the route); no hits answers locally without an LLM call.
  `SessionChatPanel` lives in the **Ask** header drawer (`WorkspaceDrawer`,
  mounted from `page.tsx` so closing the drawer keeps the chat); source chips
  `[1] Title` load that session into the workspace. Chat history is in-memory.
- **Audio device refresh + recording timer (2027-01-02 feedback):**
  `useAudioDevices` now rescans desktop device lists every 3 s
  (`AUDIO_DEVICE_POLL_INTERVAL_MS`) and exposes `refreshDevices`/`isRefreshing`
  for a **Refresh** button in `AudioDeviceSelector` (also wired on
  `/conversation`). Polling keeps a still-connected selection, falls back to
  the first device when it vanishes, and skips state updates when the list is
  unchanged. `useRecordingTimer` (`src/hooks/useRecordingTimer.ts`) drives a
  `role="timer"` chip in `CapturePanel` while recording (mm:ss, h:mm:ss past
  an hour), resetting on stop.
- **Long summaries + configurable token budget (2027-01-02 feedback):**
  summaries default to **8192** output tokens instead of 2048 (which truncated
  a 30-minute lecture mid-sentence). Configurable via `summarize_max_tokens`
  in `config.yml` (`config.example.yml` documents it), `SUMMARIZE_MAX_TOKENS`
  env override, or the desktop **Settings → Summary Token Budget** field;
  clamped 256–32768, invalid/zero falls back to 8192
  (`resolveSummarizeMaxTokens` in `src/lib/constants.ts`, Rust
  `resolve_summarize_max_tokens` in `config.rs`; `AppConfig.summarize_max_tokens`
  is `Option<u32>`, preserved when Settings omits it). The web route flows it
  through `buildLLMConfig(...).summarizeMaxTokens`; desktop `summarize_text`
  reads the Rust config snapshot. Translate/conversation/correction keep the
  2048 default (transcript correction passes an explicit `numPredict: 2048`
  override on web too). The configured llama-swap model exposes
  `n_ctx: 131072`, so a full lecture transcript + long summary fit.
- **Full-screen presentation mode (2027-01-02):** header **Full screen** button
  (next to Speakers) calls `useFullscreenMode` — desktop uses Tauri
  `getCurrentWindow().setFullscreen(true)` (`core:window:allow-set-fullscreen`
  in `src-tauri/capabilities/default.json`), web uses the Fullscreen API and
  syncs `fullscreenchange` so Esc exits. `FullscreenStudio` is portalled to
  `document.body` (`z-[100]`, above the app header, like `WorkspaceDrawer`) and
  shows ONLY the recording timer (`role="timer"`), the live transcript, and the
  translation, plus a small Exit full screen icon button (Esc also exits; body
  scroll locks while open). The timer is shared from the page
  (`useRecordingTimer(isRecording)` in `page.tsx`, passed to `CapturePanel` via
  `recordingElapsedSeconds` and to the overlay) so entering full screen
  mid-recording keeps the true elapsed time; CapturePanel keeps its own hook
  fallback for unit tests. The page stays mounted underneath, so capture,
  translation, and autosave continue.
- **Desktop call detection prompt:** `useCallDetection` listens to the Rust
  `call-activity` event on desktop, shows a **"{Zoom} is using your
  microphone"** banner in `CapturePanel` with Start recording / Dismiss
  (dismissed per app-list; resets when the call ends; hidden while recording).
  Preference localStorage `soulnotes_call_detection` (default on, checkbox in
  Settings → Meetings; immediate effect). Web is a no-op; it never starts a
  recording by itself and does not touch audio.cpp/LLM config.
- **Speaker labels (opt-in, 2026-12-30; anarlog borrow):** a voiceprint per
  voice, matched with anarlog's rule (MIT, attribution in
  `src/lib/speaker/matching.ts`): name a voice only when its cosine clears a
  floor AND beats the runner-up by 0.08. The floor is **0.52 here, not
  anarlog's 0.62** (`SPEAKER_MATCH_FLOOR`, calibrated on this model — see
  below). Pipeline: the audio.cpp adapter's
  per-utterance seam (`src/lib/stt/utterance-analyzer.ts`, set only while the
  feature is on) hands each committed utterance to
  `src/lib/speaker/identity-service.ts`, which embeds it in a **module Web
  Worker** (`public/workers/speaker-worker.mjs`, ECAPA-TDNN via ONNX Runtime Web
  loaded from `/models/` — inference never runs on the main thread) and puts
  `speaker: {id, score, uncertain}` on the `…transcription.completed` wire
  event. The adapter delivers wire events strictly in order (`outbox`), so a
  final waiting on its analysis (≤1.5 s) cannot be overtaken by the next
  utterance. Matching uses the mean of the utterance's ≤3 s windows; a turn is
  left unlabelled when its windows are far apart (<0.35) or confidently name
  two voices; a new voice is enrolled only from ≥1.5 s of coherent audio.
  Voiceprints live in IndexedDB `soulnotes-speakers`; `SpeakerPanel` (in the
  same drawer, behind the **Speakers** button, which shows On/Off) is the
  switch (localStorage `soulnotes_speaker_labels`) and
  the rename/forget list; names resolve at render time, so renaming relabels
  every line. Two voiceprints at least `SPEAKER_MATCH_FLOOR` apart are treated
  as one voice that was split and are merged on the spot (older id survives,
  removed ids alias to it, runs after every change and on load).
  Model + runtime files are pinned by
  `src/lib/speaker/__tests__/speaker-assets.test.ts`.
  Calibration on this model with the real weights: long clips of one voice score
  0.74–0.95 against each other and clearly different voices 0.02–0.26, BUT the
  short conversational lines of live speech (padded like the VAD path pads
  them) score a median of only ~0.6–0.7 and a 10th percentile near 0.5 against
  each other, whichever the noise level. With three voices interleaved, floor
  0.62 split one speaker into six voices; 0.50–0.55 kept each voice as exactly
  one; 0.58 began to split again — hence 0.52. Room noise (-60 to -40 dBFS) and
  trimming quiet windows changed nothing; utterance length is what matters.
  Known limits: two voices that are 0.5+ alike can merge or come back
  uncertain; a turn with two voices can be mislabelled or enrolled as a
  mixture; labels are a guess from timbre. Re-verify the floor on real voices
  after any model swap (tests cannot).
- **Desktop releases:** `.github/workflows/release.yml` (Windows runner) runs
  on `v*` tags or manual dispatch, verifies tag ⇄ `package.json` ⇄
  `src-tauri/tauri.conf.json`, runs Vitest, builds, uploads artifacts, and
  attaches `SoulNotes.exe`, MSI/NSIS installers, and `SHA256SUMS.txt` to the
  GitHub Release.

## Config model (important)

- `config.example.yml` is the committed template; the loader reads
  `config.yml` (first of: repo root, `config/`, `/app/data/config.yml`) and,
  since 2026-11-12, merges `config.local.yml` over it for machine-local
  overrides (BOTH are gitignored — `.gitignore` lists `config.yml` too).
- `config.yml`/`config.local.yml` are machine-local and uncommitted — never
  `git add` them (they hold tokens).
- The loader (`src/lib/load-config.ts`) is a hand-rolled **line parser**, not a
  YAML library: one `key: value` per line, quotes and trailing `# comments`
  stripped by `parseYamlScalar` (added 2026-12-11 — before that, copying a
  documented line like `tts_voice: "alloy"   # …` stored the comment AS the pin,
  which only surfaced as a 400/500 later). `src/lib/__tests__/
  config-example-parse.test.ts` keeps the template and the parser from drifting
  apart again. A `null` in `config.local.yml` does NOT unset a value set in
  `config.yml` (the merge loop skips nulls) — change the value, don't null it.
- Env vars override config for the LLM keys (`OPENAI_COMPATIBLE_BASE_URL`,
  `OPENAI_COMPATIBLE_API_TOKEN`, `OPENAI_COMPATIBLE_TRANSLATE_MODEL`, …) — see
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
- Missing model pins must fail fast, not hang: some servers (notably Ollama)
  PULL a pinned model on first use, which looks like an infinite hang. Every LLM
  route therefore calls `LLMClient.assertModelAvailable(pinnedModel)` before
  chatting. It lists `/v1/models` (cached 60 s; accepts `data`/`models` shapes and
  owner-prefixed ids) and throws `ModelNotFoundError`, which the routes map to a
  503 naming the model and the available list. Keep the call inside the route's
  try block, and extend that route's hoisted `llm-client` mock factory when adding
  `instanceof` checks.
- Auth semantics are house-convention: routes call `requireAuth`/`requireUser`
  which THROW `AuthError`; every `catch` must translate `error instanceof
  AuthError` into `error.statusCode` (see `src/app/api/board/route.ts` for
  the canonical shape).
- **Tauri `frontendDist` is `.next/server/app`** and needs both `.next/static`
  and `public/` copied into it by `scripts/copy-static.js` (models/ort-wasm,
  worklets, icons). Missing `public/models/silero_vad.onnx` makes built desktop
  capture fail VAD → no utterance commits while speaking (2026-12-18 bug).
  Also keep `@tauri-apps/*` npm versions pinned to the Rust crate versions or
  `tauri build` refuses to run. `npm run tauri:build` / `tauri:dev` run
  `scripts/sync-tauri-config.js` first: it copies root `config.yml` into
  `target/release` and `target/debug` so stale configs left by old builds do
  not override the current project config (target/ is gitignored and not
  bundled into installers). `src-tauri/capabilities/default.json` HTTP scope
  must use `http://*:*/*` / `https://*:*/*`: `http://**` does not match URLs
  with an explicit port (plugin-http throws "url not allowed on the configured
  scope").
- **`npm run build` ends with `scripts/prune-standalone.js`, and that is load-bearing.**
  The runtime config read is `join(process.cwd(), CONFIG_PATHS.primary)` — unresolvable
  to Next's file tracer (imported constant, not a literal), so with `output:
  'standalone'` it copies the ENTIRE project into `.next/standalone`: measured 22.6 GB
  (duplicate Rust `target/`) plus byte-identical `config.yml`/`config.local.yml`, i.e.
  tokens in a deployable artifact. The guard allow-lists
  `server.js`/`package.json`/`node_modules`/`.next`/`public` and reports what it removed
  (22,589 MB → 92.5 MB). `outputFileTracingExcludes` does NOT help on Windows (Next
  matches un-normalised backslash paths — measured, not guessed). `.dockerignore` covers
  the same leak on the context side. Images built before 2026-12-11 may contain the
  operator's real tokens — rebuild, don't reuse.

## UI design system ("Aurora Glass", 2026-12-18)

- Tokens + component classes live in `src/app/globals.css` (`--sn-*`, `.sn-*`,
  `@layer components`, transform/opacity animations, reduced-motion kill
  switch). Pure CSS — no external images/fonts/JS — so it renders identically in
  the browser and the Tauri WebView. Use `.sn-bg-grad` for the gradient
  background (`bg-[var(--sn-grad)]` compiles to `background-color`).
- Icons: `src/components/icons.tsx` is the single stroke-based SVG family
  (24px viewBox, `currentColor`, `aria-hidden`). Emoji UI glyphs were replaced
  everywhere; `ScenarioIcon` / `AchievementIcon` map the legacy emoji fields in
  `types/conversation.ts` / `types/gamification.ts` without changing stored
  data. Add new UI icons here (platform emoji render differently on web vs Tauri).
- `AppHeader` is a 3-column grid (`minmax(0,1fr) auto minmax(0,1fr)`) so the nav
  stays truly centred and never overflows: logo mark <640px, wordmark ≥640px,
  tab labels ≥1024px. The light/dark toggle (`useTheme()`) is in the header on
  **every** mode; `StatusBar` no longer carries a theme chip (desktop settings
  gear sits next to the toggle). Home hero stacks status pills below the
  headline until `lg`.
- Mobile: audited from 320px up — `.sn-main` padding, 16px inputs ≤640px, coarse
  pointer touch targets, safe-area padding, `min-w-0` on split panels, wrapping
  toolbars/modals, and responsive kicker tracking (0.2em base, 0.13em ≤640px).
  Layout/style bugs need a browser check; API tests cannot see CSS.

## Verified working (2026-12-30)

- `npx vitest run`: 132 files, 1303 tests green (two consecutive runs; includes the audio-purge grep
  gate covering `src/`, the config examples, README.md and AGENTS.md, the
  live-capture seam tests, the web `/live` relay suite, the config-template⇄loader
  parse gate, the OPEN-gate probe-URL pair (`audiocpp-open-gate.test.ts`) and the
  VAD frame-accounting pair that runs the real AudioWorklet cadence
  (`vad-service-frames.test.ts`))
- `npm run build`: clean (Next standalone + Tauri static copy + standalone prune);
  `/api/stt/live` and `/api/stt/live/stream` appear as dynamic (`ƒ`) routes
- `npx tsc --noEmit` is NOT a clean gate today: 22 type errors, all inside
  `__tests__` files (0 in production code). `npm run build` is the enforced type
  gate.
- Browser QA 2026-12-18: Aurora Glass redesign + mobile sweep verified at
  320–1280px (centred non-overflowing header, theme toggle from every mode,
  kicker fits from 280px up, no horizontal overflow on all pages)
- Secondary tools stay out of the page flow: `WorkspaceDrawer`
  (`src/components/WorkspaceDrawer.tsx`, `.sn-drawer*` in `globals.css`) is a
  right-hand overlay (full-width on phones) opened by the Transcribe header's
  **History** / **Speakers** buttons. Escape, the backdrop and Close dismiss it,
  focus moves in on open and back to the trigger on close, and the page behind
  it does not scroll. It renders through a portal onto `document.body`: the
  page sits inside `relative z-10` (app/layout.tsx), a stacking context that is
  always painted below the app header (`z-50`), so anything rendered inside
  the page — whatever its own z-index — has the header's theme toggle drawn
  over its top-right corner (that made the drawer impossible to close on
  phones, 2026-12-30). Keep page-level overlays portalled; centred modals
  rendered inside pages still have the header above their backdrop.
  Verified 2026-12-30 at 320/375/768/1280px: no horizontal overflow, and the
  Close button is the top-most element where it is drawn.
- `node .next/standalone/server.js` with **no config file and no env overrides**:
  `/api/config` resolved the built-in defaults correctly (`audio-cpp`,
  `http://10.61.46.95:10109`, `nemotron-asr-stream`, `zh-CN` → default since
  2026-12-13 is `en`, live on, `breeze-tts2`,
  `alloy`) and `/api/stt/health` came back `ok` — the "works out of the box" gate,
  web half (desktop half is asserted in `src-tauri/src/lib.rs`)
- `node scripts/stt-live-smoke.mjs --app http://127.0.0.1:3499` (that same production
  standalone server, no config): live partials work **outside `next dev` too** — first
  delta 390ms, 34 deltas, 56/56 characters
- `cargo test -p app --lib` (in `src-tauri/`): 63 passed (includes transcript-correction
  and session-chat prompt/parser tests and a live COM smoke of the call detector's
  mic-session enumeration)
- Speaker labels (2026-12-30, real model in a real browser): on web `next dev`
  (headless Edge) and in the built desktop app (CDP), uploaded clips of three
  voices were labelled Speaker A / B / C, a further clip of the first voice
  matched A, naming A relabelled its transcript line and the voices survived a
  reload; no console errors. **Not yet checked with a live microphone** — the
  first live-mic report (2026-12-30) was "a different speaker every time";
  reproduced offline with padded short lines and fixed by lowering the floor to
  0.52 and merging split voiceprints. Still needs a human re-check with a live
  microphone (see the manual-QA checklist in TASKS.md).
- `node scripts/tts-smoke.mjs`: live TTS smoke against the audio.cpp server
  (`breeze-tts2` / voice `alloy`) — contract recorded in
  `plans/audiocpp-stt-migration.md`
- `node scripts/stt-live-smoke.mjs --app http://127.0.0.1:3457`: **live partials
  through the web relay, measured against the real server with this machine's
  `config.yml`** — first delta inside 1s of a ~13s push (zh-CN 405ms, en 716ms),
  34–36 deltas during the push, final ≤30ms after commit, full text (56/56
  characters zh-CN, 41/41 words en). `--direct` skips this repo and calls `/live`
  itself (it also proves `sample_rate=16000` is honoured). No microphone needed:
  the script synthesizes speech with the server's own TTS, and its sample
  sentence follows `--language`.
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

**Do not hand a human tester `npm start`** (found 2026-12-12): `next start` refuses
`output: 'standalone'` — it prints the refusal and then 404s every `/api/*` route — and
`node .next/standalone/server.js`, while its API routes are fine, 404s every
`/_next/static/*` asset because Next does not copy `.next/static` into the standalone
bundle, so the page renders blank. Those two half-failures are why headless smokes never
caught either. For browser QA use `npx next dev -p <port>`: it serves assets correctly and
reads `config.yml` (a hand-booted standalone server falls back to built-in defaults).

**If dev styling vanishes** (page renders unstyled and the served CSS lacks
`.sn-*` rules), it is a stale/corrupted Turbopack cache, not a code bug: kill the
process listening on port 3000, delete `.next/dev` and `.next/turbopack`, then
restart `npx next dev` (never delete those dirs while the server is running).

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
