// ---------------------------------------------------------------------------
// Web live bridge — same-origin HTTP relay in front of the server's `/live` leg
// ---------------------------------------------------------------------------
// Phase 5's web half. The duplex `/live` call lives in `lib/stt/live-relay.ts`
// (inside the Next server that already serves this page), so the browser only
// needs this thin client of `POST /api/stt/live` (JSON actions, base64 audio)
// plus the SSE leg:
//
//   {action:'session'}                 → handle      GET /api/stt/live/stream (downlink)
//   {action:'audio',   session, audio}  ─┐ serialized, consecutive chunks
//   {action:'commit',  session}          ├ coalesced — a chunked request body
//   {action:'clear',   session}          ─┘ pushed by separate POSTs needs ORDER
//   {action:'close',   session}          → release
//
// Nothing here can lose final text: a fault on any leg is reported as a fault
// event and the adapter re-submits that utterance to batch transcription.
//
// No relay on this deployment (404 — a server built before Phase 5) ⇒ the
// factory resolves `null` and capture stays finals-only, exactly as shipped.
// ---------------------------------------------------------------------------

import type { SttServerParams } from './types';
import { bytesToBase64, type SttLiveChannel, type SttLiveEvent } from './live';

/** Control-plane request budget (a 100ms frame is ~4KB of base64). */
const REQUEST_TIMEOUT_MS = 15_000;

/** Default endpoint of the built-in relay (see app/api/stt/live/route.ts). */
export const LIVE_RELAY_PATH = '/api/stt/live';

export async function createHttpLiveChannel(
  params: SttServerParams,
  onEvent: (event: SttLiveEvent) => void,
  relayPath: string = LIVE_RELAY_PATH,
): Promise<SttLiveChannel | null> {
  const endpoint = relayPath.trim().replace(/\/$/, '');
  const fault = (message: string, retryable: boolean) =>
    onEvent({ kind: 'fault', retryable, message: message.slice(0, 200) });

  // --- 1. session handle ----------------------------------------------------
  let sessionId: string;
  try {
    const res = await post(endpoint, {
      action: 'session',
      model: params.model,
      language: (params.language ?? '').trim() || null,
    });
    const body = (await res.json().catch(() => null)) as { session?: unknown } | null;
    if (!res.ok || typeof body?.session !== 'string' || !body.session) {
      // 404 = relay routes absent on this server build, 503 = relay at capacity:
      // both are ordinary finals-only states, not faults to ladder over.
      console.warn(`[stt.live.web] live relay unusable (${res.status}) — staying finals-only`);
      return null;
    }
    sessionId = body.session;
  } catch (err) {
    console.warn(
      '[stt.live.web] live relay session failed — staying finals-only:',
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }

  // --- 2. SSE downlink (verbatim `/live` payloads + relay faults) -----------
  const abort = new AbortController();
  let closed = false;

  let stream: Response;
  try {
    stream = await fetch(`${endpoint}/stream?session=${encodeURIComponent(sessionId)}`, {
      method: 'GET',
      headers: { accept: 'text/event-stream' },
      signal: abort.signal,
    });
  } catch (err) {
    void post(endpoint, { action: 'close', session: sessionId }).catch(() => undefined);
    console.warn(
      '[stt.live.web] live relay stream failed — staying finals-only:',
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
  if (!stream.ok || !stream.body) {
    void post(endpoint, { action: 'close', session: sessionId }).catch(() => undefined);
    console.warn(`[stt.live.web] live relay stream status ${stream.status} — staying finals-only`);
    return null;
  }

  void pumpDownlink(stream, onEvent, () => !closed);

  // --- 3. serialized uplink (order is everything for a chunked body) --------
  type Task = { kind: 'audio'; chunks: Uint8Array[] } | { kind: 'commit' | 'clear' };
  const tasks: Task[] = [];
  let running = false;

  const drain = async () => {
    if (running) return;
    running = true;
    while (tasks.length && !closed) {
      const task = tasks.shift() as Task;
      const payload =
        task.kind === 'audio'
          ? { action: 'audio', session: sessionId, audio_b64: bytesToBase64(concatBytes(task.chunks)) }
          : { action: task.kind, session: sessionId };
      try {
        const res = await post(endpoint, payload);
        if (!res.ok) {
          // 404/410: the session died server-side (reaped, or the server
          // restarted). The adapter's ladder re-submits this utterance to batch.
          fault(`live relay ${task.kind} -> ${res.status}`, res.status >= 500 || res.status === 409);
        }
      } catch (err) {
        if (closed) break;
        fault(
          `live relay ${task.kind} failed: ${err instanceof Error ? err.message : String(err)}`,
          true,
        );
      }
    }
    running = false;
  };

  return {
    append(bytes: Uint8Array) {
      if (closed || bytes.length === 0) return;
      const last = tasks[tasks.length - 1];
      // Coalesce while the previous POST is in flight: one request per gap
      // between VAD frames instead of one per audio frame.
      if (last && last.kind === 'audio') last.chunks.push(bytes);
      else tasks.push({ kind: 'audio', chunks: [bytes] });
      void drain();
    },
    commit() {
      if (closed) return;
      tasks.push({ kind: 'commit' });
      void drain();
    },
    clear() {
      if (closed) return;
      // Undispatched audio for the discarded utterance must never reach `/live`.
      for (let i = tasks.length - 1; i >= 0; i--) {
        if (tasks[i].kind === 'audio') tasks.splice(i, 1);
      }
      tasks.push({ kind: 'clear' });
      void drain();
    },
    close() {
      if (closed) return;
      closed = true;
      tasks.length = 0;
      abort.abort();
      void post(endpoint, { action: 'close', session: sessionId }).catch(() => undefined);
    },
  };
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function timeoutSignal(): AbortSignal | undefined {
  try {
    return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      : undefined;
  } catch {
    return undefined;
  }
}

function post(url: string, payload: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: timeoutSignal(),
  });
}

/**
 * Read the SSE downlink until it ends. `transcript` frames are forwarded
 * verbatim as data events; `relay.error` frames become faults.
 */
async function pumpDownlink(
  stream: Response,
  onEvent: (event: SttLiveEvent) => void,
  isLive: () => boolean,
): Promise<void> {
  const reader = stream.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const handle = (name: string, data: string) => {
    if (name === 'transcript') {
      onEvent({ kind: 'data', payload: data });
      return;
    }
    if (name !== 'relay') return; // heartbeat comments, relay.ready, future events
    try {
      const frame = JSON.parse(data) as { type?: unknown; message?: unknown; retryable?: unknown };
      if (frame?.type !== 'relay.error') return;
      onEvent({
        kind: 'fault',
        retryable: frame.retryable !== false,
        message: `live relay: ${String(frame.message ?? 'error')}`,
      });
    } catch {
      // An unparseable relay frame cannot be acted on; a lost delta still has
      // the batch final behind it.
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !isLive()) break;
      buffer += decoder.decode(value, { stream: true });

      let blank = buffer.indexOf('\n\n');
      while (blank !== -1) {
        const block = buffer.slice(0, blank);
        buffer = buffer.slice(blank + 2);
        blank = buffer.indexOf('\n\n');

        let name = 'message';
        const dataLines: string[] = [];
        for (const line of block.split('\n')) {
          const trimmed = line.replace(/\r$/, '');
          if (trimmed.startsWith(':')) continue; // heartbeat comment
          if (trimmed.startsWith('event:')) name = trimmed.slice(6).trim();
          else if (trimmed.startsWith('data:')) dataLines.push(trimmed.slice(5).trim());
        }
        if (dataLines.length) handle(name, dataLines.join('\n'));
      }
    }
  } catch {
    // Aborted by close(), or the connection dropped: reported just below.
  }

  if (isLive()) {
    onEvent({
      kind: 'fault',
      retryable: true,
      message: 'live relay stream ended — the server leg is gone for now',
    });
  }
}
