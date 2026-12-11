// ---------------------------------------------------------------------------
// /api/stt/live/stream — the SSE leg of the web `/live` bridge (Phase 5)
// ---------------------------------------------------------------------------
// GET /api/stt/live/stream?session=<id>  →  text/event-stream, open until the
// tab closes it or the session is reaped.
//
// Frame kinds (see @/lib/stt/live-relay):
//   event: transcript   data: {verbatim audio.cpp `/live` payload}
//   event: relay        data: {"type":"relay.ready"|"relay.error","retryable":bool}
//   : ping                          — keep-alive comment every 15s
//
// `transcript` payloads are forwarded verbatim: the adapter's `mapLivePayload`
// owns the incremental-delta → cumulative-partial mapping, so this route must
// not interpret them. Faults travel here rather than as HTTP statuses because
// the utterance is long since past its POST.
// ---------------------------------------------------------------------------

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { attachDownlink, getLiveSession, type Downlink } from '@/lib/stt/live-relay';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const sessionId = url.searchParams.get('session') ?? '';
  const session = sessionId ? getLiveSession(sessionId) : null;
  if (!session) {
    return Response.json({ error: { message: 'unknown session' } }, { status: 404 });
  }

  // Assigned inside `start`, which the stream machinery calls before we return
  // the Response — but typed optional because `cancel` could in principle run
  // against a stream that never started.
  let downlink: Downlink | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      downlink = attachDownlink(session, controller as ReadableStreamDefaultController<Uint8Array>);
      // The tab going away (reload, tab closed, fetch aborted) detaches the
      // downlink; the relay then releases the session so the model lock frees.
      request.signal.addEventListener('abort', () => downlink?.close(), { once: true });
    },
    // A consumer that cancels without an abort signal (proxy hiccup, reader
    // dropped) takes the leg with it — same cleanup, different signal.
    cancel: () => downlink?.close(),
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      // No buffering anywhere on the path (nginx `X-Accel-Buffering` included):
      // a buffered delta is worse than no delta.
      'cache-control': 'no-cache, no-store, no-transform, must-revalidate',
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    },
  });
}
