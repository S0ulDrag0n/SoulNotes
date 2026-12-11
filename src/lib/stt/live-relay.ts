// ---------------------------------------------------------------------------
// Server-side `/live` duplex bridge — the web half of Phase 5
// ---------------------------------------------------------------------------
// Same goal as `src-tauri/src/stt_live.rs` (which desktop compiles into the app
// binary), but hosted in the ALREADY-RUNNING Next server (`next start`), so web
// capture gets streaming partials with no new process, port, image or CORS
// exception:
//
//   browser                                this module (Next routes)      audio.cpp
//   POST /api/stt/live/session     →  registry entry
//   GET  /api/stt/live/stream      ←  one long-lived SSE downlink per tab
//   POST /api/stt/live/audio       →  chunked request body ───────────→  POST /v1/audio/
//   POST /api/stt/live/commit      →  end the body (terminating chunk)    transcriptions/live
//   POST /api/stt/live/clear       →  destroy the request (VAD reset)   ←  SSE deltas
//   POST /api/stt/live/close       →  tear the session down            (same connection)
//
// A browser cannot keep a request body open while reading the response (fetch
// request-streaming is half-duplex), so the duplex leg lives HERE: every append
// POST writes one chunk into a `Transfer-Encoding: chunked` body that stays open
// for the whole utterance. Utterances are delimited by commit/clear, so the
// model's single inference lock is held only while someone is speaking (and
// /api/stt/health keeps its shallow-probe posture via `trackInflightStt`).
//
// Nothing is ever lost: every fault goes down the SSE leg with a `retryable`
// flag, and `AudioCppSocket` re-submits that utterance's held PCM to the batch
// endpoint (plans/audiocpp-stt-migration.md §Phase 5). A stream that ends
// WITHOUT a `transcript.text.done` is itself reported as a fault, so the adapter
// can never be left waiting for a final that will not arrive.
//
// Node-only (raw http/https): the point of this module is handing a request body
// to the socket chunk-by-chunk on demand, which `fetch` will not do for us.
// ---------------------------------------------------------------------------

import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { URL } from 'node:url';
import { trackInflightStt } from './server-inflight';
import { buildLiveQuery } from './live';

/** SSE `event:` names on the browser downlink. */
export const LIVE_EVENT_TRANSCRIPT = 'transcript';
export const LIVE_EVENT_RELAY = 'relay';

/** Hard caps — the browser pipeline is the polite side; these are the ceiling. */
export const MAX_SESSIONS = 8;
/** 16kHz mono s16le: 16MB ≈ 8 minutes. The client force-commits every 60s. */
export const MAX_UTTERANCE_BYTES = 16 * 1024 * 1024;
/** Reap a session nobody has touched for this long. */
const IDLE_SESSION_MS = 5 * 60_000;
/** Downlink keep-alive comment cadence (proxies love dropping quiet streams). */
const HEARTBEAT_MS = 15_000;
/** Total budget for one `/live` request (the host allows 600s; a sentence doesn't). */
const UPSTREAM_TIMEOUT_MS = 120_000;

/** Busy/timeout shapes are worth retrying; 4xx means "this server can't do /live". */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * The upstream call seam. Defaults to node http/https by origin protocol;
 * tests inject a recorder so the whole utterance lifecycle is observable
 * without a server (the reqwest equivalent on desktop is tested in Rust).
 */
export interface LiveTransport {
  request(
    options: https.RequestOptions,
    onResponse: (response: http.IncomingMessage) => void,
  ): http.ClientRequest;
}

/** One utterance = one `/live` request. */
interface Utterance {
  request: http.ClientRequest;
  /** Bytes written into the request body so far. */
  bytes: number;
  /** Body finished (commit) or request destroyed (clear/close). */
  done: boolean;
  /** Destroyed on purpose (clear/close): its failure is not a fault. */
  aborted: boolean;
  /** We forwarded `transcript.text.done` — the final has landed. */
  sawFinal: boolean;
}

class LiveRelaySession {
  readonly id = randomUUID();
  /** SSE downlinks (one per tab; usually exactly one). */
  private readonly downlinks = new Set<Downlink>();
  private utterance: Utterance | null = null;
  private closed = false;
  private lastActivity = Date.now();

  constructor(
    private readonly origin: URL,
    readonly model: string,
    readonly language: string | null,
    private readonly apiToken: string | null,
    private readonly transport: LiveTransport,
  ) {}

  get active(): boolean {
    return !this.closed;
  }

  get idleMs(): number {
    return Date.now() - this.lastActivity;
  }

  get hasDownlink(): boolean {
    return this.downlinks.size > 0;
  }

  /** Attach a tab's SSE downlink; detaches when its stream closes. */
  addDownlink(downlink: Downlink): void {
    if (this.closed) {
      downlink.close();
      return;
    }
    this.downlinks.add(downlink);
    this.touch();
    downlink.send(LIVE_EVENT_RELAY, { type: 'relay.ready', session: this.id });
  }

  removeDownlink(downlink: Downlink): void {
    this.downlinks.delete(downlink);
  }

  /** Append 16kHz mono s16le bytes; opens the `/live` request on the first one. */
  appendAudio(bytes: Uint8Array): { ok: boolean; status?: number; error?: string } {
    if (this.closed) return { ok: false, status: 410, error: 'session closed' };
    this.touch();

    if (!this.utterance) this.utterance = this.startUtterance();
    const utterance = this.utterance;
    if (utterance.done) return { ok: false, status: 409, error: 'utterance already committed' };
    if (utterance.bytes + bytes.length > MAX_UTTERANCE_BYTES) {
      // Refuse the excess rather than let the host hit its 512MiB body cap.
      this.fault(`live utterance exceeded ${MAX_UTTERANCE_BYTES} bytes`, true);
      this.destroyUtterance();
      return { ok: false, status: 413, error: 'utterance too large' };
    }

    utterance.bytes += bytes.length;
    try {
      utterance.request.write(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      return { ok: true };
    } catch (err) {
      // The error/close handler owns the real fault report.
      this.destroyUtterance();
      this.fault(`live body write failed: ${describe(err)}`, true);
      return { ok: false, status: 502, error: 'body write failed' };
    }
  }

  /** Terminating chunk ⇒ the server finalizes and emits `transcript.text.done`. */
  commit(): void {
    if (this.closed) return;
    this.touch();
    const utterance = this.utterance;
    this.utterance = null;
    if (!utterance || utterance.done) return; // nothing in flight: a no-op commit
    try {
      utterance.request.end();
    } catch (err) {
      utterance.done = true;
      utterance.request.destroy();
      this.fault(`live end() failed: ${describe(err)}`, true);
    }
  }

  /** VAD anti-hallucination reset: abort the request, discard the transcript. */
  clear(): void {
    if (this.closed) return;
    this.touch();
    this.destroyUtterance();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.destroyUtterance();
    for (const downlink of this.downlinks) downlink.close();
    this.downlinks.clear();
  }

  // --- internals -----------------------------------------------------------

  /** Activity marker for the idle reaper (also bumped by downlink heartbeats,
   *  so a tab that is merely open keeps its session). */
  touch(): void {
    this.lastActivity = Date.now();
  }

  private destroyUtterance(): void {
    const utterance = this.utterance;
    this.utterance = null;
    if (!utterance || utterance.done) return;
    utterance.done = true;
    utterance.aborted = true; // deliberate: its death is not a fault
    try {
      utterance.request.destroy();
    } catch {
      // already gone
    }
  }

  private fault(message: string, retryable: boolean): void {
    this.broadcast(LIVE_EVENT_RELAY, {
      type: 'relay.error',
      message: message.slice(0, 300),
      retryable,
    });
  }

  private broadcast(event: string, payload: unknown, raw = false): void {
    for (const downlink of this.downlinks) {
      if (raw && typeof payload === 'string') downlink.sendRaw(event, payload);
      else downlink.send(event, payload);
    }
  }

  /** One `/live` request, fed chunk-by-chunk by later `appendAudio` calls. */
  private startUtterance(): Utterance {
    const target = new URL('/v1/audio/transcriptions/live', this.origin);
    const query = buildLiveQuery({ model: this.model, language: this.language ?? '' });
    for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);

    const headers: Record<string, string> = {
      'content-type': 'application/octet-stream',
      'transfer-encoding': 'chunked',
      accept: 'text/event-stream',
    };
    if (this.apiToken) headers.authorization = `Bearer ${this.apiToken}`;

    const utterance: Utterance = {
      request: null as unknown as http.ClientRequest,
      bytes: 0,
      done: false,
      aborted: false,
      sawFinal: false,
    };

    // The upstream holds the model lock for its whole life, so it counts as an
    // in-flight STT request (AGENTS.md: health probes stay shallow meanwhile).
    const settled = new Promise<void>((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        resolve();
      };

      const request = this.transport.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || (target.protocol === 'https:' ? 443 : 80),
          path: `${target.pathname}${target.search}`,
          method: 'POST',
          headers,
        },
        (response) => {
          const status = response.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            utterance.done = true;
            utterance.aborted = true; // no live text to lose; the fault is the report
            if (this.utterance === utterance) this.utterance = null;
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () => {
              const detail = Buffer.concat(chunks).toString('utf8').trim().slice(0, 240);
              this.fault(`POST /live -> ${status}${detail ? `: ${detail}` : ''}`, RETRYABLE_STATUS.has(status));
              finish();
            });
            response.on('error', finish);
            return;
          }

          const feed = createSseParser((payload) => {
            if (payload.includes('transcript.text.done')) utterance.sawFinal = true;
            // Verbatim single-line JSON: the client's mapLivePayload owns it.
            this.broadcast(LIVE_EVENT_TRANSCRIPT, payload, true);
          });
          response.on('data', (chunk: Buffer) => feed(chunk));
          response.on('end', () => {
            // A stream that ends without the final would otherwise hang the
            // adapter (it holds the utterance audio until the final lands).
            if (!utterance.aborted && !utterance.sawFinal && utterance.bytes > 0) {
              this.fault('POST /live ended without a final transcript', true);
            }
            if (this.utterance === utterance) this.utterance = null;
            finish();
          });
        },
      );

      utterance.request = request;
      request.setTimeout(UPSTREAM_TIMEOUT_MS, () => {
        request.destroy(new Error(`POST /live timed out after ${UPSTREAM_TIMEOUT_MS}ms`));
      });
      request.on('error', (err) => {
        const deliberate = utterance.aborted || (err as { code?: string }).code === 'ERR_STREAM_DESTROYED';
        if (!deliberate) this.fault(`POST /live failed: ${describe(err)}`, true);
        utterance.done = true;
        if (this.utterance === utterance) this.utterance = null;
        finish();
      });
      request.on('close', finish);
    });

    void trackInflightStt(() => settled);
    return utterance;
  }
}

// ---------------------------------------------------------------------------
// SSE helpers
// ---------------------------------------------------------------------------

/**
 * Pull complete `data:` payloads out of a chunked SSE stream. Comment lines and
 * other fields are dropped; frames may straddle TCP chunks. Exported for tests.
 */
export function createSseParser(onPayload: (payload: string) => void): (chunk: Buffer) => void {
  let buffer = '';
  return (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload && payload !== '[DONE]') onPayload(payload);
    }
  };
}

/** One browser `GET /api/stt/live/stream` response leg. */
export class Downlink {
  private closedFlag = false;
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly controller: ReadableStreamDefaultController<Uint8Array>,
    private readonly onDetach: () => void,
    /** Keeps the session alive for as long as the tab holds this leg open. */
    private readonly onBeat: () => void = () => undefined,
  ) {}

  send(event: string, payload: unknown): void {
    this.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  }

  /** Already-serialized data (a verbatim upstream payload must stay verbatim). */
  sendRaw(event: string, data: string): void {
    // A `/live` payload is a single JSON line by construction (the parser above
    // split on newlines), so it can never break the SSE framing.
    this.write(`event: ${event}\ndata: ${data}\n\n`);
  }

  start(): void {
    this.heartbeat = setInterval(() => {
      if (this.closedFlag) return;
      this.onBeat();
      this.write(': ping\n\n');
    }, HEARTBEAT_MS);
    // Do not let the keep-alive timer hold the process open.
    (this.heartbeat as unknown as { unref?: () => void })?.unref?.();
  }

  close(): void {
    if (this.closedFlag) return;
    void this.controller.close();
    this.detach();
  }

  private write(text: string): void {
    if (this.closedFlag) return;
    try {
      this.controller.enqueue(new TextEncoder().encode(text));
    } catch {
      this.detach(); // consumer gone (tab closed): stop writing into a dead stream
    }
  }

  private detach(): void {
    if (this.closedFlag) return;
    this.closedFlag = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.onDetach();
  }
}

// ---------------------------------------------------------------------------
// Registry (globalThis slot: Next may bundle each route separately)
// ---------------------------------------------------------------------------

interface RelayStore {
  sessions: Map<string, LiveRelaySession>;
  sweptAt: number;
}

const GLOBAL_KEY = '__soulnotesLiveRelay';

function store(): RelayStore {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = { sessions: new Map<string, LiveRelaySession>(), sweptAt: 0 };
  return g[GLOBAL_KEY] as RelayStore;
}

export interface OpenSessionInput {
  baseUrl: string;
  model: string;
  language?: string | null;
  apiToken?: string | null;
  /** Test seam; defaults to node http/https by the origin's protocol. */
  transport?: LiveTransport;
}

export type OpenSessionResult =
  | { ok: true; session: LiveRelaySession }
  | { ok: false; status: number; message: string };

/** Create a session, after sweeping dead ones and enforcing the cap. */
export function openLiveSession(input: OpenSessionInput): OpenSessionResult {
  const relay = store();
  sweep(relay);

  if (relay.sessions.size >= MAX_SESSIONS) {
    return { ok: false, status: 503, message: `live relay holds ${MAX_SESSIONS} sessions already` };
  }
  let origin: URL;
  try {
    origin = new URL(input.baseUrl);
  } catch {
    return { ok: false, status: 500, message: `configured stt_base_url is not a URL: ${input.baseUrl}` };
  }

  const session = new LiveRelaySession(
    origin,
    input.model,
    (input.language ?? '').trim() || null,
    (input.apiToken ?? '').trim() || null,
    input.transport ?? (origin.protocol === 'https:' ? https : http),
  );
  relay.sessions.set(session.id, session);
  return { ok: true, session };
}

/** Look up a session (missing = the tab lost its handle and must re-open). */
export function getLiveSession(id: string): LiveRelaySession | null {
  const relay = store();
  const session = relay.sessions.get(id);
  if (!session) return null;
  if (!session.active) {
    relay.sessions.delete(id);
    return null;
  }
  return session;
}

/** Drop a session (explicit close, or a downlink that will never return). */
export function closeLiveSession(id: string): void {
  const relay = store();
  const session = relay.sessions.get(id);
  if (!session) return;
  relay.sessions.delete(id);
  session.close();
}

/** Attach a tab downlink (closed automatically with the stream). */
export function attachDownlink(
  session: LiveRelaySession,
  controller: ReadableStreamDefaultController<Uint8Array>,
): Downlink {
  const downlink = new Downlink(
    controller,
    () => {
      session.removeDownlink(downlink);
      // A tab that vanished mid-utterance must not keep holding the model lock.
      if (!session.hasDownlink) closeLiveSession(session.id);
    },
    () => session.touch(),
  );
  session.addDownlink(downlink);
  downlink.start();
  return downlink;
}

/** Reap idle/closed sessions (amortized across calls). */
function sweep(relay: RelayStore): void {
  const now = Date.now();
  if (now - relay.sweptAt < 30_000) return;
  relay.sweptAt = now;
  for (const [id, session] of relay.sessions) {
    if (!session.active || session.idleMs > IDLE_SESSION_MS) {
      relay.sessions.delete(id);
      session.close();
    }
  }
}

/** Test seam: the ids currently registered. */
export function liveSessionIds(): string[] {
  return [...store().sessions.keys()];
}

/** Test seam: drop every session (the registry lives on globalThis on purpose). */
export function resetLiveRelay(): void {
  const relay = store();
  for (const session of relay.sessions.values()) session.close();
  relay.sessions.clear();
  relay.sweptAt = 0;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
