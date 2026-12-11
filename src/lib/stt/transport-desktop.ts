// ---------------------------------------------------------------------------
// Desktop transports — direct audio.cpp calls via tauri-plugin-http
// ---------------------------------------------------------------------------
// Phase 2 of plans/audiocpp-stt-migration.md. The static-export desktop build
// has no Next server routes to ride, and the audio.cpp host has CORS
// disabled — so every desktop call to the origin goes through the
// `@tauri-apps/plugin-http` fetch (Rust reqwest: no CORS, `http://**` is
// allowed in src-tauri/capabilities/default.json). The npm package major must
// match the Rust crate (`tauri-plugin-http = "2"` in src-tauri/Cargo.toml).
//
// The lazy dynamic import keeps this module (and its native-bridge dependency)
// out of web bundles and out of jsdom tests unless a desktop path runs.
// ---------------------------------------------------------------------------

import {
  buildTranscribeForm,
  type SttBatchRequest,
  type TranscriptTransport,
  type OriginFetch,
} from './transport';

/** Lazy plugin fetch — resolved on first use so import order can't break web. */
async function pluginFetch(): Promise<OriginFetch> {
  const mod = await import('@tauri-apps/plugin-http');
  return mod.fetch as OriginFetch;
}

function authHeaders(apiToken?: string): Record<string, string> {
  const trimmed = (apiToken ?? '').trim();
  return trimmed ? { authorization: `Bearer ${trimmed}` } : {};
}

/**
 * Desktop STT transport: POST the multipart form straight to
 * `{baseUrl}/v1/audio/transcriptions` over plugin-http. Bearer attached only
 * when a token is configured (server has no auth today — §7 future-auth).
 * Returns the plugin's standard `Response`; the adapter only reads
 * `status` / `json()` / `text()`.
 */
export function createDesktopTranscriptTransport(): TranscriptTransport {
  return async (req: SttBatchRequest): Promise<Response> => {
    const doFetch = await pluginFetch();
    const url = new URL('/v1/audio/transcriptions', req.baseUrl).toString();
    return doFetch(url, {
      method: 'POST',
      body: buildTranscribeForm(req),
      headers: authHeaders(req.apiToken),
      signal: req.signal,
    });
  };
}

/**
 * Desktop TTS call: POST `{model, input, voice?}` JSON to
 * `{baseUrl}/v1/audio/speech`. The server IGNORES `response_format` and always
 * answers audio/wav 24k mono (Phase-0 verified), so none is sent. The caller
 * owns the abort (useTTS wires the 60s cold-model budget).
 */
export async function desktopTtsSpeechFetch(opts: {
  baseUrl: string;
  body: Record<string, string>;
  apiToken?: string;
  signal: AbortSignal;
}): Promise<Response> {
  const doFetch = await pluginFetch();
  const url = new URL('/v1/audio/speech', opts.baseUrl).toString();
  return doFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(opts.apiToken) },
    body: JSON.stringify(opts.body),
    signal: opts.signal,
  });
}

/**
 * Desktop voice enumeration: `GET {baseUrl}/v1/audio/voices` →
 * `{voices: string[]}`. NOTE: this server exposes `/v1/audio/voices`, NOT
 * `/v1/voices` (binding fact — do not "fix" the path). Errors/shape drift
 * reject or return [] and the caller merges the static 4-voice fallback, so
 * the UI can always speak.
 */
export async function fetchDesktopVoices(opts: {
  baseUrl: string;
  apiToken?: string;
}): Promise<string[]> {
  const doFetch = await pluginFetch();
  const url = new URL('/v1/audio/voices', opts.baseUrl).toString();
  const res = await doFetch(url, { method: 'GET', headers: authHeaders(opts.apiToken) });
  if (!res.ok) throw new Error(`GET /v1/audio/voices returned ${res.status}`);
  const payload = (await res.json().catch(() => null)) as { voices?: unknown } | null;
  const voices = Array.isArray(payload?.voices)
    ? (payload.voices as unknown[]).filter((v): v is string => typeof v === 'string')
    : [];
  return voices;
}

/**
 * The plugin-http fetch itself, exported as the desktop origin-fetch companion
 * (transport.setDesktopOriginFetch): the audio-cpp shim's GET /health OPEN
 * gate and the shallow health probes must also bypass the webview CORS check.
 */
export const desktopOriginFetch: OriginFetch = (input, init) =>
  pluginFetch().then((doFetch) => doFetch(input, init));
