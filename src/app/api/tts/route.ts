// ---------------------------------------------------------------------------
// /api/tts — web relay to the audio.cpp speech endpoint
// ---------------------------------------------------------------------------
// Phase-0 verified contract: `POST {base}/v1/audio/speech` with JSON
// exactly `{"model": "breeze-tts2", "input": "<text>"}` (voice optional —
// omitted ≡ "alloy") → 200 `audio/wav` 24kHz mono s16le.
// **`response_format` is IGNORED by this server — always WAV** — so no
// mp3/pcm handling exists anywhere on this path.
//
// Cold model load is 11–18s, hence the 60s upstream budget; the client uses
// a 60s abort too. We deliberately do NOT auto-warm the model at boot.
//
// The bearer token (stt_api_token) is attached server-side and never echoed
// to the client. 401/403 from upstream → 401/403 + `{error:'tts_auth_failed'}`.
// ---------------------------------------------------------------------------

export const runtime = 'nodejs';

import { resolveTtsRuntimeConfig } from '@/lib/stt/runtime-config';

/** Cold TTS model load measured 11–18s; allow generous headroom. */
const UPSTREAM_TIMEOUT_MS = 60_000;

function upstreamTimeout(): AbortSignal | undefined {
  try {
    return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
      : undefined;
  } catch {
    return undefined;
  }
}

export async function POST(request: Request) {
  const tts = resolveTtsRuntimeConfig();

  const body = (await request.json().catch(() => null)) as {
    input?: unknown;
    text?: unknown;
    model?: unknown;
    voice?: unknown;
  } | null;

  const input = typeof body?.input === 'string' ? body.input : typeof body?.text === 'string' ? body.text : '';
  if (!input.trim()) {
    return Response.json({ error: 'missing_input', message: 'Provide "input" text to speak.' }, { status: 400 });
  }

  // Server-side defaults come from resolved config; caller values win so a
  // session can speak with a UI-selected model/voice without a redeploy.
  const payload: Record<string, string> = {
    model: (typeof body?.model === 'string' && body.model.trim()) ? body.model.trim() : tts.model,
    input,
  };
  const voice = (typeof body?.voice === 'string' && body.voice.trim()) ? body.voice.trim() : tts.voice;
  // Phase-0: omitted voice ≡ "alloy" (byte-identical), so only send a voice
  // when one is actually configured/selected.
  if (voice) payload.voice = voice;
  // NOTE: response_format intentionally not sent — this server ignores it and
  // always answers WAV.

  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (tts.apiToken) headers.authorization = `Bearer ${tts.apiToken}`;

  try {
    const upstream = await fetch(new URL('/v1/audio/speech', tts.baseUrl), {
      method: 'POST',
      body: JSON.stringify(payload),
      headers,
      signal: upstreamTimeout(),
    });

    if (upstream.status === 401 || upstream.status === 403) {
      return Response.json({ error: 'tts_auth_failed' }, { status: upstream.status });
    }

    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => '');
      return Response.json(
        { error: 'tts_failed', message: `audio.cpp ${upstream.status}${detail ? `: ${detail.slice(0, 300)}` : ''}` },
        { status: upstream.status === 503 ? 503 : 502 },
      );
    }

    const audio = await upstream.arrayBuffer();
    if (audio.byteLength === 0) {
      return Response.json({ error: 'tts_empty', message: 'audio.cpp returned no audio bytes.' }, { status: 502 });
    }

    return new Response(audio, {
      status: 200,
      headers: {
        // Always WAV from this server (response_format is ignored upstream).
        'content-type': upstream.headers.get('content-type') ?? 'audio/wav',
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return Response.json(
      { error: 'tts_unreachable', message: `TTS relay could not reach ${tts.baseUrl}: ${message}` },
      { status: 502 },
    );
  }
}
