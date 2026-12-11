// ---------------------------------------------------------------------------
// audio.cpp transport seam (final posture — no browser-direct mode)
// ---------------------------------------------------------------------------
// Web: every batch transcription POST rides the Next server relay
// `/api/stt/transcribe` (D2 — the audio.cpp host needs no CORS changes, and
// the bearer token never reaches the browser).
//
// Desktop (Phase 2): a `TranscriptTransport` backed by `tauri-plugin-http`
// fetch (Rust reqwest — no CORS, talks to `params.baseUrl` directly, bearer
// attached from `get_config`). Phase 2 plugs it in with a single
// `setTranscriptTransport(...)` call at desktop bootstrap; nothing else in
// the adapter or capture pipeline changes.
// ---------------------------------------------------------------------------

import { isDesktopMode } from '@/utils/platform';

/** One batch transcription request handed to the active transport. */
export interface SttBatchRequest {
  /** audio.cpp origin (used by the desktop transport; the web relay resolves its own). */
  baseUrl: string;
  /** Transcription model pin. */
  model: string;
  /**
   * Language code already normalized for the server (`zh-CN`, `en`, …).
   * Omitted/undefined ⇒ no `language` field is sent ⇒ server auto-detect.
   * (The adapter normalizes via `normalizeAsrLanguage` and owns the
   * language-rejection retry that re-sends without this field.)
   */
  language?: string;
  /** Bearer token (desktop-only plumbing; web relays inject the server-side key). */
  apiToken?: string;
  /** Mono PCM16 WAV blob (16kHz — the adapter resamples once at build time). */
  wav: Blob;
  /** Abort signal owned by the caller (close/teardown). */
  signal: AbortSignal;
}

export type TranscriptTransport = (req: SttBatchRequest) => Promise<Response>;

/**
 * Normalize a UI/app language code to what the audio.cpp batch endpoint
 * accepts. Phase-0 verified: `zh` is REJECTED (500 "unsupported language
 * prompt") while `zh-CN` and `en` are accepted — the app's UI code for
 * Chinese is `zh`, so map it (and its script variants) here, at the seam.
 * Empty/`auto` → undefined = server auto-detect.
 */
export function normalizeAsrLanguage(language: string | undefined): string | undefined {
  const raw = (language ?? '').trim();
  if (!raw || raw.toLowerCase() === 'auto') return undefined;
  const lower = raw.toLowerCase();
  if (lower === 'zh' || lower === 'zh-cn' || lower === 'zh-simplified' || lower === 'chinese') return 'zh-CN';
  if (lower === 'zh-traditional') return 'zh-CN';
  return raw;
}

/** Build the multipart body shared by all transports. */
export function buildTranscribeForm(req: SttBatchRequest): FormData {
  const form = new FormData();
  form.append('model', req.model);
  form.append('file', req.wav, 'utterance.wav');
  const lang = (req.language ?? '').trim();
  if (lang) form.append('language', lang);
  return form;
}

let warnedDesktopTransport = false;

/** Web posture: server-side relay only. Also the desktop Phase-1 stand-in. */
export const relayTranscriptTransport: TranscriptTransport = async (req) => {
  if (isDesktopMode() && !warnedDesktopTransport) {
    warnedDesktopTransport = true;
    console.warn(
      '[stt.transport] desktop direct transport (tauri-plugin-http) lands in Phase 2 — ' +
      'falling back to the web relay /api/stt/transcribe, which is absent in the static export.',
    );
  }
  return fetch('/api/stt/transcribe', {
    method: 'POST',
    body: buildTranscribeForm(req),
    signal: req.signal,
  });
};

let activeTransport: TranscriptTransport | null = null;

/** Phase-2 plug point: install the desktop plugin-http transport (null = default). */
export function setTranscriptTransport(transport: TranscriptTransport | null): void {
  activeTransport = transport;
}

export function getTranscriptTransport(): TranscriptTransport {
  return activeTransport ?? relayTranscriptTransport;
}

// ---------------------------------------------------------------------------
// Desktop origin fetch companion (Phase 2)
// ---------------------------------------------------------------------------
// The batch transport above covers transcription POSTs only. The audio-cpp
// shim's OPEN-gate (`GET /health`) and the shallow health probes also talk to
// the audio.cpp origin directly — on desktop the webview origin
// (`http://tauri.localhost`) is CORS-blocked from a plain-http LAN server, so
// those calls must ride `tauri-plugin-http` (Rust reqwest, no CORS) too.
// Additive to the seam: absent on web (global fetch), installed once by the
// desktop bootstrap alongside setTranscriptTransport.
// ---------------------------------------------------------------------------

export type OriginFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

let desktopOriginFetch: OriginFetch | null = null;

/** Phase-2 plug point: install the desktop plugin-http origin fetch (null = default). */
export function setDesktopOriginFetch(fetchFn: OriginFetch | null): void {
  desktopOriginFetch = fetchFn;
}

export function getDesktopOriginFetch(): OriginFetch | null {
  return desktopOriginFetch;
}
