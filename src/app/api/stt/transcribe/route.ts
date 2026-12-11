// ---------------------------------------------------------------------------
// /api/stt/transcribe — web relay to the audio.cpp batch transcription
// ---------------------------------------------------------------------------
// Web-only posture (D2): the browser NEVER talks to the audio.cpp origin
// directly (its CORS is disabled). This relay accepts the adapter's batch
// request and re-POSTs multipart to a FIXED path (`/v1/audio/transcriptions`)
// on the config-resolved origin — no URL pass-through. The optional bearer
// token (stt_api_token) is attached here, server-side, and never reaches
// the client.
//
// No-auth posture matches sibling /api/stt/health; if app-wide auth lands
// later both routes take it together.
//
// Error shaping (adapter contract):
//   upstream 503 / server_busy → 503 { error: { code: 'server_busy' } }
//   upstream 401/403           → same status + { error: { code: 'token_rejected' } }
//   other statuses/bodies      → passed through (status + JSON/text) so the
//                                adapter's language-rejection retry can see
//                                the upstream message.
// ---------------------------------------------------------------------------

export const runtime = 'nodejs';

import { resolveSttRuntimeConfig } from '@/lib/stt/runtime-config';
import { trackInflightStt } from '@/lib/stt/server-inflight';

const UPSTREAM_TIMEOUT_MS = 35_000;

function upstreamTimeout(): AbortSignal | undefined {
  try {
    return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Extract {model, language, wav bytes} from either multipart or JSON+base64. */
async function readBatchRequest(
  request: Request,
): Promise<{ model?: string; language?: string; wav: Uint8Array; filename: string } | null> {
  const contentType = request.headers.get('content-type') ?? '';

  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData().catch(() => null);
    if (!form) return null;
    const file = form.get('file');
    if (typeof file === 'string' || file == null || typeof (file as Blob).arrayBuffer !== 'function') return null;
    const wav = new Uint8Array(await (file as Blob).arrayBuffer());
    const model = typeof form.get('model') === 'string' ? String(form.get('model')) : undefined;
    const language =
      typeof form.get('language') === 'string' ? String(form.get('language')) : undefined;
    const filename = file instanceof File && file.name ? file.name : 'utterance.wav';
    return { model, language, wav, filename };
  }

  // Alternate shape (documented): JSON with base64 WAV — tolerant intake.
  if (contentType.includes('application/json')) {
    const body = (await request.json().catch(() => null)) as {
      model?: unknown;
      language?: unknown;
      wav_base64?: unknown;
      audio_base64?: unknown;
    } | null;
    const b64 = (body?.wav_base64 ?? body?.audio_base64) as string | undefined;
    if (typeof b64 !== 'string' || !b64) return null;
    const binary = atob(b64);
    const wav = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) wav[i] = binary.charCodeAt(i);
    return {
      model: typeof body?.model === 'string' ? body.model : undefined,
      language: typeof body?.language === 'string' ? body.language : undefined,
      wav,
      filename: 'utterance.wav',
    };
  }

  // Last resort: raw WAV bytes with model/language as query params.
  const url = new URL(request.url);
  const raw = new Uint8Array(await request.arrayBuffer().catch(() => new ArrayBuffer(0)));
  if (raw.length === 0) return null;
  return {
    model: url.searchParams.get('model') ?? undefined,
    language: url.searchParams.get('language') ?? undefined,
    wav: raw,
    filename: 'utterance.wav',
  };
}

export async function POST(request: Request) {
  const stt = resolveSttRuntimeConfig();
  const parsed = await readBatchRequest(request);
  if (!parsed || parsed.wav.length === 0) {
    return Response.json(
      { error: { message: 'Expected multipart (file/model[/language]), JSON {wav_base64,model}, or raw WAV bytes' } },
      { status: 400 },
    );
  }

  const form = new FormData();
  form.append('model', parsed.model ?? stt.model);
  form.append('file', new Blob([parsed.wav], { type: 'audio/wav' }), parsed.filename);
  // Language forwarded only when present — absent = server auto-detect
  // (the adapter owns normalization + the language-rejection retry).
  const language = (parsed.language ?? '').trim();
  if (language && language.toLowerCase() !== 'auto') form.append('language', language);

  const headers: Record<string, string> = {};
  if (stt.apiToken) headers.authorization = `Bearer ${stt.apiToken}`;

  try {
    const upstream = await trackInflightStt(() =>
      fetch(new URL('/v1/audio/transcriptions', stt.baseUrl), {
        method: 'POST',
        body: form,
        headers,
        signal: upstreamTimeout(),
      }),
    );

    if (upstream.status === 401 || upstream.status === 403) {
      return Response.json(
        { error: { code: 'token_rejected', message: `audio.cpp rejected the configured token (${upstream.status})` } },
        { status: upstream.status },
      );
    }

    const bodyText = await upstream.text().catch(() => '');

    if (upstream.status === 503 || /server_busy/i.test(bodyText)) {
      return Response.json(
        { error: { code: 'server_busy', message: 'audio.cpp is busy — a live session holds the model' } },
        { status: 503 },
      );
    }

    if (!upstream.ok) {
      // Pass the upstream message through: the adapter's language-rejection
      // retry keys on a "language"-mentioning 500 body.
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(bodyText);
      } catch {
        parsedBody = { error: { message: bodyText.slice(0, 400) || `audio.cpp ${upstream.status}` } };
      }
      return Response.json(parsedBody, { status: upstream.status });
    }

    // Success: forward the JSON payload ({text, timing} verified Phase 0).
    try {
      return Response.json(JSON.parse(bodyText), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    } catch {
      return Response.json({ text: '' }, { status: 200 });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return Response.json(
      { error: { message: `STT relay could not reach ${stt.baseUrl}: ${message}` } },
      { status: 502 },
    );
  }
}
