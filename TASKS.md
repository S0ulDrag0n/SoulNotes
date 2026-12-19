# SoulNotes — Enhancement & Cleanup Backlog

Created 2026-11-12 from a full working session (unit tests, build, live API
smoke). Everything here was verified by touching the code — items marked
"found during testing" are real observations from running the app headless.

## Cleanup

- [x] `config.local.yml` is documented in the README but the loader never read it — **fixed 2026-11-12**: `loadConfig()` now merges `config.local.yml` over the primary `config.yml`.
- [x] Missing-model config pins hang as an ollama PULL — document: verify model pins against `GET /api/tags` (documented in AGENTS.md; consider a startup model-existence check, below).
- [ ] Startup model validation: on boot (or on first call), check configured model names against `GET /api/tags` and surface a clear "model X not configured" error instead of hanging.
- [x] `config.yml` is not gitignored while it can hold API tokens — **already done**: `.gitignore:52` ignores `config.yml` (and `config.local.yml`); `config.example.yml` is the committed template. Closed 2026-12-11 after AGENTS.md was found to claim the opposite.
- [x] STT backend dead in deployment: the legacy `:10300` audio backend returned STT 500s from early Oct 2026 — **resolved 2026-12-11 by the audio.cpp cutover**: `stt_base_url` now defaults to `http://10.61.46.95:10109` (`nemotron-asr-stream`), the old engine is fully purged, and its legacy config keys are read only through the labelled deprecation shim (sunset 2027-06). Record: `plans/audiocpp-stt-migration.md`.
- [ ] Archive stale plans: `plans/` holds ten design docs (phase1–3, capture-mode fixes, mic-silence analysis…). Move superseded ones into `plans/archive/<year>/` with a one-line status header (done/superseded + date).
- [ ] Route-level tests: `summarize`, `conversation`, `translate`, `meeting-report` have no direct vitest coverage of their request/response contracts — add small route tests against a fake LLM client (pattern exists in `__tests__`).

## Enhancements (high value first)

- [x] **STT backend for the WS pipeline** — **done / superseded 2026-12-11 by the audio.cpp cutover** (`plans/audiocpp-stt-migration.md`): the seam + health + fallback machinery that landed 2026-11-29 stayed intact and now drives the audio.cpp engine — `stt_backend` has a single registered value `audio-cpp` (`src/lib/stt`), the WS transport was replaced by **VAD-bounded batch finals** against `/v1/audio/transcriptions` (No WS exists on the server, and the Phase-4 websocket-image spike closed 2026-12-11 — **Phase 5 shipped partial deltas anyway** through a duplex `/live` relay built into the app itself: Rust in the desktop executable (`src-tauri/src/stt_live.rs`), route handlers in the web server (`src/lib/stt/live-relay.ts` behind `/api/stt/live`), gated by `stt_live_enabled` with batch finals as the automatic fallback), `/api/stt/health` + the capture badge report reachable/loadable/inference + last error, transient failures retry with capped backoff into a degraded state, and the flat `stt_fallback_*` keys can point failover at a **second audio.cpp instance** (`src/lib/stt/failover.ts`). The legacy sidecar-container deployment step is obsolete — that backend was purged. Remaining sub-item: file-drop `oneshot` transcription is still not wired (no multipart consumer UI yet).
- [ ] **File-drop transcription**: accept an audio/video file (or URL) instead of live mic only — reuses the same STT + summarize pipeline, makes the app usable from a phone recording.
- [ ] **Model picker on settings page** populated from `GET /api/tags` (live list, matches what actually exists; see the ollama section in AGENTS.md).
- [ ] **Tauri release pipeline**: CI job that builds the Windows exe (needs a Rust runner); publish artifacts per tag — the README advertises a desktop app but there is no build path recorded.
- [ ] **Session persistence**: conversation sessions survive refresh (currently in-memory store/reload behavior — confirm what survives).
- [ ] **Model-pin pre-flight** (found 2026-11-12): a configured-but-missing ollama model makes ollama attempt a PULL on first call, which reads as an infinite hang in the UI — validate configured models against `GET /api/tags` at boot and show a clear settings error.
- [ ] **Pronunciation page polish**: wire scoring feedback into the gamification DB (xp/streak) consistently with FlashcardReview.
- [ ] **README quick-start audit**: run the README steps on a clean machine path and fix whatever drifted (Docker mount names, port numbers, config keys).

## Follow-ups — audio.cpp cutover (opened 2026-12-11; record: `plans/audiocpp-stt-migration.md`)

- [ ] **Phase 4 — websocket true-streaming spike** (restores partial deltas): gated on redeploying the audio.cpp host with the `0xShug0/audio.cpp-server-frontends` websocket-listener image; spike drives `/live` incremental-body streaming through the existing seam. Non-blocking; finals-only ships meanwhile.
- [ ] **Bearer-auth enablement**: the app is wired end-to-end (`stt_api_token`, 401/403 → distinct "token rejected" states on badge/live/TTS). Flip the key the day the admin enables a bearer frontend — zero app changes needed.
- [ ] **Server ops asks (ALL OPTIONAL / non-blocking — plan decision D4)** on `10.61.46.95`: model residency `lazy_load: false` for `nemotron-asr-stream` + `breeze-tts2`; `busy_timeout` 300s → ~30s; fix or hide the broken `vibevoice-asr`/`vibevoice-tts` packages (missing tokenizer.json — they burn the inference lock on load attempts); pin the server image tag (currently `dev`); security: the server has zero auth with ui-management enabled on the LAN — firewall-ACL :10109 or add a bearer frontend.
- [ ] **Desktop/mic manual-QA checklist (Phase 2 leftovers, human at the wheel)**: {web `next dev`, desktop build} × {mic, system, dual} × {en, zh} — finals ≤2s after a pause; no duplicate lines; amber degraded badge/banner when the server stops; busy contention (two capture sessions → second sees 503 `server_busy`, first uninterrupted); cold model first utterance after server restart; TTS speaks (`breeze-tts2`/`alloy`, audio/wav playback) and the voice combo enumerates from `/v1/audio/voices`; desktop boots with **no config file** and points at 10.61.46.95 out of the box; desktop badge healthy without `/api/*` routes; plugin-http reaches the LAN IP over plain http.

## Notes for humans reviewing this repo

- Tests: `npx vitest run` (98 files / 1130 tests). Build: `npm run build`. Rust gate: `cd src-tauri && cargo test -p app --lib` (56 tests). LLM features need
  `config.yml` pointed at a live ollama — see AGENTS.md for the Sarva specifics.
- The mic-based flows are the only ones a headless reviewer can't execute —
  everything API-side is curl-able.
