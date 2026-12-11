# Production Deployment Guide

> **Updated 2026-12-11 for the audio.cpp cutover.** The audio backend is no longer
> Speaches. All audio now comes from a single **audio.cpp** server (`stt_base_url`,
> default `http://10.61.46.95:10109`) serving batch STT, live `/live` partials and TTS.
> Every `SPEACHES_*` / `NEXT_PUBLIC_SPEACHES_*` variable in the 2026-11 revision of this
> file is **dead** — a mis-set one now fails loudly rather than quietly mis-routing, and a
> stale `config.yml` pin beats the built-in default, so clean those files out.
> Migration record: [`audiocpp-stt-migration.md`](audiocpp-stt-migration.md).

## Overview

This guide explains how to configure SoulNotes for production server deployment. The
built-in defaults already point at the working LAN services (`10.61.46.95`), so a fresh
install needs **no configuration at all**; override them with environment variables or
config files only when those services move.

## Server Configuration

### Services the app expects

| Service | Default URL | Purpose |
|---------|-------------|---------|
| audio.cpp (STT + TTS) | `http://10.61.46.95:10109` | `nemotron-asr-stream` (batch + `/live` partials), `breeze-tts2` speech |
| Ollama | `http://10.61.46.95:10102` | Translation, summarization, conversation |

Two things to know before you pin models:

- **Verify every model pin exists** on its host (`GET /v1/models` for audio.cpp,
  `GET /api/tags` for Ollama). A configured-but-missing Ollama model is treated as a pull
  request and hangs the first call instead of erroring.
- **Language codes must be full locales** (`zh-CN`). A bare `zh` is answered with a 500.
- `vibevoice-asr` / `vibevoice-tts` are broken packages on the current host — never pin them.

## Production Override Methods

### Method 1: Environment Variables (Recommended for Docker/Server)

Create a `.env.local` file (web/Next.js) or set environment variables in your deployment
environment. All names mirror `config.example.yml` in upper case:

```bash
# Ollama Configuration
OLLAMA_BASE_URL=http://YOUR_PRODUCTION_SERVER:10102
OLLAMA_API_TOKEN=your_api_token_here  # Optional: for authenticated instances
OLLAMA_TRANSLATE_MODEL=aya-expanse:latest
OLLAMA_SUMMARIZE_MODEL=phi4:latest
OLLAMA_CONVERSATION_MODEL=aya-expanse:latest

# Audio server (audio.cpp) — STT
STT_BASE_URL=http://YOUR_PRODUCTION_SERVER:10109
STT_TRANSCRIBE_MODEL=nemotron-asr-stream
STT_TRANSCRIBE_LANGUAGE=zh-CN
# STT_API_TOKEN=                       # only once the server enables bearer auth
STT_LIVE_ENABLED=true                  # partial deltas while speaking (default on)

# Audio server (audio.cpp) — TTS (shares STT_BASE_URL unless split)
TTS_MODEL=breeze-tts2
TTS_VOICE=alloy
```

There are **no client-side audio variables**: every `NEXT_PUBLIC_*` audio name was deleted
in the 2026-12 cutover, on purpose, so a mis-set deploy cannot bake a stale endpoint into
the browser bundle.

**Important:** Never commit `.env.local` to version control. It's already in `.gitignore`.

### Method 2: Configuration File (Recommended for Tauri Desktop App)

Create `config.local.yml` (it merges over `config.yml`; both are gitignored) — see
`config.example.yml` for the full annotated template:

```yaml
# SoulNotes Production Configuration
# Copy this to config.yml or use alongside config.example.yml

# Audio server (audio.cpp) — transcription + live partials + speech
stt_backend: "audio-cpp"
stt_base_url: "http://YOUR_PRODUCTION_SERVER:10109"
stt_transcribe_model: "nemotron-asr-stream"
stt_transcribe_language: "zh-CN"
stt_api_token: null
stt_live_enabled: true
tts_model: "breeze-tts2"
tts_voice: "alloy"

# Ollama (Translation & Summarization) Settings
ollama_base_url: "http://YOUR_PRODUCTION_SERVER:10102"
ollama_api_token: null  # Set your API token here if required
ollama_translate_model: "aya-expanse:latest"
ollama_summarize_model: "phi4:latest"
ollama_conversation_model: "aya-expanse:latest"

# Audio Device Settings (persisted automatically)
mic_device: null
system_audio_device: null
capture_mode: null
```

Two loader rules worth knowing: it is a line parser, so keep one `key: value` per line
(trailing `# comments` are stripped, but `null` in `config.local.yml` does **not** unset a
value set in `config.yml` — change the value instead).

**Important:** `config.yml` and `config.local.yml` are both in `.gitignore` and should never
be committed.

### Method 3: Docker Environment Variables

For Docker deployments, pass environment variables directly. The web app's `/api/*` routes
must be served by this container — the browser reaches the audio server through them (the
audio.cpp host has no CORS):

```bash
docker run -d \
  -e OLLAMA_BASE_URL=http://YOUR_PRODUCTION_SERVER:10102 \
  -e STT_BASE_URL=http://YOUR_PRODUCTION_SERVER:10109 \
  -v /srv/soulnotes/data:/app/data \
  -p 3000:3000 \
  soulnotes:latest
```

Or use a Docker Compose file:

```yaml
services:
  soulnotes:
    image: soulnotes:latest
    environment:
      - OLLAMA_BASE_URL=http://YOUR_PRODUCTION_SERVER:10102
      - STT_BASE_URL=http://YOUR_PRODUCTION_SERVER:10109
    volumes:
      - /srv/soulnotes/data:/app/data
    ports:
      - "3000:3000"
```

The container reads config from `/app/data/config.yml` (that is why the volume is there),
and `STT_BASE_URL` overrides it when set.

## Configuration Priority

SoulNotes resolves configuration in the following order (highest to lowest priority):

1. **Environment Variables** - Override everything else
2. **Configuration File** (`config.yml`, then `config.local.yml` merged over it, then
   `/app/data/config.yml` for the container — first one found wins)
3. **Code Defaults** - `http://10.61.46.95:10109` (audio.cpp) and
   `http://10.61.46.95:10102` (Ollama)

A **config value always beats a default**, which is how a stale `config.yml` pins an app to
a retired server while looking correct in the Settings UI. Check `/api/config` (web) or the
Settings panel (desktop) after any host move.

## Production Server Requirements

### Network Configuration

- Ensure your production server is accessible from client machines
- Open ports 10102 (Ollama) and 10109 (audio.cpp) in your firewall
- Consider using HTTPS for production deployments (requires reverse proxy)
- Clients only need the **web app's** port (3000) plus direct access to 10102/10109 for the
  desktop build; browsers reach both services through the app's own `/api/*` routes

### Example Production Setup

```
Production Server: your-server.example
├── audio.cpp Service → http://your-server.example:10109   (STT + TTS)
└── Ollama Service    → http://your-server.example:10102

Client Configuration (.env.local or config.local.yml):
├── STT_BASE_URL=http://your-server.example:10109
└── OLLAMA_BASE_URL=http://your-server.example:10102
```

## Testing Production Configuration

### Web/Next.js

1. Create `.env.local` with production URLs (or `config.yml`)
2. Run `npm run build && npm start`
3. Confirm resolution: `curl http://localhost:3000/api/config` — it echoes the effective
   audio/Ollama pins (never the token)
4. Confirm reachability: `curl http://localhost:3000/api/stt/health` should report
   `audio.cpp (Nemotron ASR)` healthy; the capture badge shows the same
5. Speak one sentence with capture open — words should appear **while still speaking**
   (live partials; `scripts/stt-live-smoke.mjs --app http://localhost:3000` proves the same
   transport without a microphone)

### Tauri Desktop App

1. Create `config.local.yml` next to the executable (or omit it entirely — the built-in
   defaults point at the working server)
2. Launch the application
3. Check Settings panel to verify URLs are correct (the desktop app has no `/api/config`;
   it reads Rust `AppConfig` instead)
4. Test transcription and AI services

### Docker

1. Set environment variables in docker-compose.yml or run command
2. Start the container
3. Access the web interface and verify services are connected (steps 3–5 above)

## Troubleshooting

### Connection Refused Errors

- Verify the production server IP is correct (`GET /api/config`)
- Check firewall rules allow traffic on ports 10102 and 10109
- Ensure services (Ollama, audio.cpp) are running on the production server

### Services Not Responding

- Check that Ollama and audio.cpp services are running
- Verify the models specified in configuration are available (`GET /v1/models` on audio.cpp,
  `GET /api/tags` on Ollama) — a missing pin reads as a hang, not an error
- A 500 on transcription usually means a bare language code: use `zh-CN`, not `zh`
- `503 server_busy` means the single per-model inference lock is contended; the app backs off
  and keeps health probes shallow during live capture
- Check server logs for errors

### Capture shows only finals, never words while speaking

Live partials ride the app's own relay: `/api/stt/live` + `/api/stt/live/stream` on web, a
compiled-in Rust relay on desktop. If those routes are missing (older server build) or
`stt_live_enabled` is false, the app stays finals-only by design — nothing is lost, and any
live fault re-submits the utterance to batch transcription automatically.

### CORS Issues (Web Deployment)

None to configure: the browser never calls the audio server or Ollama directly — web rides
this app's `/api/*` routes, and the desktop build uses Tauri's HTTP plugin (Rust fetch).
The audio.cpp host can keep CORS disabled.

## Security Considerations

1. **Never commit production IPs or API tokens to version control**
2. Use `.env.local`, `config.yml` and `config.local.yml` for sensitive configuration (all
   three are gitignored)
3. Consider using HTTPS for production deployments
4. Implement authentication if exposing services publicly — the audio.cpp server has **no
   auth today** and its management UI can load/unload models, so keep 10109 restricted to
   app hosts. SoulNotes is auth-ready: set `stt_api_token` the day bearer auth is enabled and
   every call attaches it (401/403 surface as a distinct "token rejected" state)
5. Regularly rotate API tokens if using authenticated Ollama instances

## Quick Reference

### Files to Create for Production

| File | Location | Purpose |
|------|----------|---------|
| `.env.local` | Project root | Web/Next.js environment overrides |
| `config.yml` / `config.local.yml` | Repo root, `config/`, or `/app/data/` | Full configuration (desktop + web) |

### Files to NEVER Commit

- `.env.local`
- `.env.*.local`
- `config.yml`, `config.local.yml`
- Any file containing production server IPs or API tokens
