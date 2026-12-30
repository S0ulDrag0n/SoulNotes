# SoulNotes — Enhancement & Cleanup Backlog

Created 2026-11-12 from a full working session (unit tests, build, live API
smoke). Everything here was verified by touching the code — items marked
"found during testing" are real observations from running the app headless.

## Cleanup

- [x] `config.local.yml` is documented in the README but the loader never read it — **fixed 2026-11-12**: `loadConfig()` now merges `config.local.yml` over the primary `config.yml`.
- [x] Missing-model config pins hang as an ollama PULL — document and guard: model pins are checked against the configured LLM server's `/v1/models` before each request (see AGENTS.md).
- [x] Startup model validation: check configured model names against the server's model list and surface a clear "model X not configured" error instead of hanging. — **done 2026-12-19 audit**: `LLMClient.assertModelAvailable` pre-flight (lists `/v1/models`, cached 60 s) across the LLM routes + `model-preflight.test.ts`.
- [x] Desktop hydration mismatch (React #418): desktop rendering checks now use the hydration-safe `useIsDesktopMode()` hook (server snapshot false, client value after hydration) — fixed 2026-12-19.
- [x] `config.yml` is not gitignored while it can hold API tokens — **already done**: `.gitignore:52` ignores `config.yml` (and `config.local.yml`); `config.example.yml` is the committed template. Closed 2026-12-11 after AGENTS.md was found to claim the opposite.
- [x] STT backend dead in deployment: the legacy `:10300` audio backend returned STT 500s from early Oct 2026 — **resolved 2026-12-11 by the audio.cpp cutover**: `stt_base_url` now defaults to `http://10.61.46.95:10109` (`nemotron-asr-stream`), the old engine is fully purged, and its legacy config keys are read only through the labelled deprecation shim (sunset 2027-06). Record: `plans/audiocpp-stt-migration.md`.
- [x] Archive stale plans: completed/superseded plans moved to `plans/archive/2026/` with a status header; active records (`audiocpp-stt-migration.md`, deployment + prompt + manual-test docs) stay in `plans/` (2026-12-19).
- [x] Route-level tests: `summarize`, `conversation`, `translate`, and `meeting-report` have direct vitest coverage against a fake LLM client (2026-12-19; conversation also now rejects malformed JSON/missing messages with 400 and has 503 pre-flight coverage).

## Enhancements (high value first)

- [x] **STT backend for the WS pipeline** — **done / superseded 2026-12-11 by the audio.cpp cutover** (`plans/audiocpp-stt-migration.md`): the seam + health + fallback machinery that landed 2026-11-29 stayed intact and now drives the audio.cpp engine — `stt_backend` has a single registered value `audio-cpp` (`src/lib/stt`), the WS transport was replaced by **VAD-bounded batch finals** against `/v1/audio/transcriptions` (No WS exists on the server, and the Phase-4 websocket-image spike closed 2026-12-11 — **Phase 5 shipped partial deltas anyway** through a duplex `/live` relay built into the app itself: Rust in the desktop executable (`src-tauri/src/stt_live.rs`), route handlers in the web server (`src/lib/stt/live-relay.ts` behind `/api/stt/live`), gated by `stt_live_enabled` with batch finals as the automatic fallback), `/api/stt/health` + the capture badge report reachable/loadable/inference + last error, transient failures retry with capped backoff into a degraded state, and the flat `stt_fallback_*` keys can point failover at a **second audio.cpp instance** (`src/lib/stt/failover.ts`). The legacy sidecar-container deployment step is obsolete — that backend was purged. Remaining sub-item: file-drop `oneshot` transcription is still not wired (no multipart consumer UI yet).
- [x] **File-drop transcription** — **done 2026-12-19**: drag/drop or choose an audio/video file in CapturePanel; browser decodes to 16kHz mono, splits into ≤25s quiet-boundary chunks, transcribes through the same batch transport/queue with progress + error states, then feeds translation/summarization and session history.
- [ ] **Model picker on settings page**: populate the model fields from the configured LLM server's `/v1/models` (the same list the pre-flight reads) instead of hand-typed pins; see the LLM section in AGENTS.md.
- [x] **Tauri release pipeline**: GitHub Actions workflow `.github/workflows/release.yml` builds on a Windows runner, verifies tag/package/tauri versions match, runs tests, uploads `app.exe` + MSI/NSIS installers as artifacts, and attaches them (+ `SHA256SUMS.txt`) to a GitHub Release for `v*` tags (2026-12-19).
- [x] **Session persistence** — **done 2026-12-19**: transcription sessions and AI Conversation Partner sessions persist in IndexedDB (`soulnotes-sessions`). The Session History panel supports search, inline rename, clear-all, expandable details, load/delete, and auto-reopens the latest session on refresh; Conversation Partner has its own history panel. Settings backups include both `sessions.json` and `conversationSessions.json` and restore them.
- [x] **Model-pin pre-flight** (found 2026-11-12): a configured-but-missing model can make some servers (notably Ollama) attempt a PULL on first call, which reads as an infinite hang in the UI — **done**: LLM requests run `assertModelAvailable` (against `/v1/models`) and surface a 503 naming the missing model.
- [x] **Pronunciation page polish** — **done 2026-12-19**: pronunciation attempts award XP (score quality + mastery bonus), update daily streak, language progress, averages, session minutes; learning-profile practice sessions record pronunciation results; dashboard shows a Pronunciation card with score/attempts/mastered/practice link; unmount cleanup no longer ends the active drill after one attempt.
- [ ] **Speaker identity (voiceprints)** — in progress 2026-12-30: port anarlog's mutual-best-match rule (MIT, attribution kept), run a speaker-embedding model per finished utterance, and let the user name a voice from the transcript. Check `src/lib/speaker/` for what has landed.
- [ ] **README quick-start audit**: run the README steps on a clean machine path and fix whatever drifted (Docker mount names, port numbers, config keys). The LLM section was corrected 2026-12-30 (single OpenAI-compatible backend); the rest is unaudited.
- [ ] `npx tsc --noEmit` reports 22 type errors, all in `__tests__` files (production code is clean; `npm run build` passes). Fix the test typings or stop quoting it as a gate.
- [ ] Anki export (`src/lib/anki-export.ts`) points `sql.js` at `https://sql.js.org/dist/` for its wasm file, so export looks broken offline — self-host the wasm and verify.

## Follow-ups — audio.cpp cutover (opened 2026-12-11; record: `plans/audiocpp-stt-migration.md`)

- [x] **Phase 4/5 — live streaming**: the container/websocket-frontend route was closed; partial deltas ship via the in-app duplex `/live` relays (Rust on desktop, Next server routes on web) with batch fallback — see `plans/audiocpp-stt-migration.md`.
- [ ] **Bearer-auth enablement**: the app is wired end-to-end (`stt_api_token`, 401/403 → distinct "token rejected" states on badge/live/TTS). Flip the key the day the admin enables a bearer frontend — zero app changes needed.
- [ ] **Server ops asks (ALL OPTIONAL / non-blocking — plan decision D4)** on `10.61.46.95`: model residency `lazy_load: false` for `nemotron-asr-stream` + `breeze-tts2`; `busy_timeout` 300s → ~30s; fix or hide the broken `vibevoice-asr`/`vibevoice-tts` packages (missing tokenizer.json — they burn the inference lock on load attempts); pin the server image tag (currently `dev`); security: the server has zero auth with ui-management enabled on the LAN — firewall-ACL :10109 or add a bearer frontend.
- [ ] **Desktop/mic manual-QA checklist (Phase 2 leftovers, human at the wheel)**: {web `next dev`, desktop build} × {mic, system, dual} × {en, zh} — finals ≤2s after a pause; no duplicate lines; amber degraded badge/banner when the server stops; busy contention (two capture sessions → second sees 503 `server_busy`, first uninterrupted); cold model first utterance after server restart; TTS speaks (`breeze-tts2`/`alloy`, audio/wav playback) and the voice combo enumerates from `/v1/audio/voices`; desktop boots with **no config file** and points at 10.61.46.95 out of the box; desktop badge healthy without `/api/*` routes; plugin-http reaches the LAN IP over plain http.

## Notes for humans reviewing this repo

- Tests: `npx vitest run` (108 files / 1183 tests). Build: `npm run build`. Rust gate: `cd src-tauri && cargo test -p app --lib` (56 tests). LLM features need
  `config.yml` pointed at a live OpenAI-compatible server — see AGENTS.md for the Sarva specifics.
- The mic-based flows are the only ones a headless reviewer can't execute —
  everything API-side is curl-able.
