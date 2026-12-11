// ---------------------------------------------------------------------------
// /api/stt/live — web duplex bridge to audio.cpp `/live` (Phase 5, web half)
// ---------------------------------------------------------------------------
// One endpoint, five actions, plus the SSE leg in ./stream/route.ts:
//
//   POST {action:'session', model?, language?}      → {session}
//   POST {action:'audio',   session, audio_b64}     → {ok:true}
//   POST {action:'commit',  session}                → {ok:true}
//   POST {action:'clear',   session}                → {ok:true}
//   POST {action:'close',   session}                → {ok:true}
//
// WHY a relay at all: the browser cannot hold a `/live` request body open while
// reading its SSE response (fetch request-streaming is half-duplex). This route
// owns the duplex call for it (see `@/lib/stt/live-relay`), inside the Next
// server that already serves the page — no new process, port, image or CORS
// exception. Audio arrives base64 in JSON (the same shape /api/stt/transcribe
// accepts): ~4KB per 100ms frame, and one endpoint keeps the contract small.
//
// The configured bearer token (stt_api_token) is attached SERVER-SIDE and never
// reaches the client, and the model/origin pins come from config — no URL
// pass-through. No-auth posture matches /api/stt/transcribe and /api/stt/health.
//
// Faults are NOT answered here beyond the HTTP status: the live outcome travels
// on the SSE leg (`relay.error`, with `retryable`), which is what the adapter's
// batch-resubmit ladder keys on.
// ---------------------------------------------------------------------------

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { resolveSttRuntimeConfig } from '@/lib/stt/runtime-config';
import {
  closeLiveSession,
  getLiveSession,
  liveSessionIds,
  openLiveSession,
} from '@/lib/stt/live-relay';

interface LiveRequestBody {
  action?: unknown;
  session?: unknown;
  model?: unknown;
  language?: unknown;
  audio_b64?: unknown;
}

/** Decode base64 PCM without a Buffer round-trip per call. */
function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Test seam: the module surface (also handy when debugging a live session). */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as LiveRequestBody | null;
  const action = typeof body?.action === 'string' ? body.action : '';
  const sessionId = typeof body?.session === 'string' ? body.session : '';

  if (action === 'session') {
    const stt = resolveSttRuntimeConfig();
    const opened = openLiveSession({
      baseUrl: stt.baseUrl,
      model: typeof body?.model === 'string' && body.model.trim() ? body.model.trim() : stt.model,
      language: typeof body?.language === 'string' ? body.language : stt.language,
      apiToken: stt.apiToken,
    });
    if (!opened.ok) {
      return Response.json({ error: { message: opened.message } }, { status: opened.status });
    }
    return Response.json({ session: opened.session.id, model: opened.session.model });
  }

  if (!sessionId) {
    return Response.json({ error: { message: 'session is required' } }, { status: 400 });
  }
  const session = getLiveSession(sessionId);
  if (!session) {
    // The client treats this as "the leg is gone" and falls back to batch.
    return Response.json({ error: { message: 'unknown session' } }, { status: 404 });
  }

  switch (action) {
    case 'audio': {
      const b64 = typeof body?.audio_b64 === 'string' ? body.audio_b64 : '';
      if (!b64) {
        return Response.json({ error: { message: 'audio_b64 is required' } }, { status: 400 });
      }
      let bytes: Uint8Array;
      try {
        bytes = decodeBase64(b64);
      } catch {
        return Response.json({ error: { message: 'audio_b64 is not valid base64' } }, { status: 400 });
      }
      const appended = session.appendAudio(bytes);
      if (!appended.ok) {
        return Response.json(
          { error: { message: appended.error ?? 'append failed' } },
          { status: appended.status ?? 502 },
        );
      }
      return Response.json({ ok: true, bytes: bytes.length });
    }
    case 'commit':
      session.commit();
      return Response.json({ ok: true });
    case 'clear':
      session.clear();
      return Response.json({ ok: true });
    case 'close':
      closeLiveSession(sessionId);
      return Response.json({ ok: true });
    default:
      return Response.json(
        { error: { message: `unknown action "${action}"`, sessions: liveSessionIds().length } },
        { status: 400 },
      );
  }
}
