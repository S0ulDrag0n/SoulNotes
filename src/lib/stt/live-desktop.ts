// ---------------------------------------------------------------------------
// Desktop live bridge — Tauri IPC in front of the app's own Rust `/live` relay
// ---------------------------------------------------------------------------
// `src-tauri/src/stt_live.rs` (compiled into this app) owns one full-duplex
// `POST /v1/audio/transcriptions/live` per utterance with reqwest — the shape a
// webview cannot drive — and republishes the SSE payloads on a Tauri `Channel`.
// This module is the thin JS half of that seam: same `SttLiveChannel` handle the
// adapter uses for the WebSocket bridge, so `audiocpp.ts` stays platform-blind.
//
// Nothing here deploys or launches: no port, no process, no CORS. Lazy dynamic
// import keeps `@tauri-apps/api` out of web bundles and out of jsdom tests, and
// a build without the Rust commands simply resolves `null` (finals-only).
// ---------------------------------------------------------------------------

import type { SttServerParams } from './types';
import {
  bytesToBase64,
  setSttLiveChannelFactory,
  type SttLiveChannel,
  type SttLiveChannelFactory,
  type SttLiveEvent,
} from './live';

/** Wire shape of `stt_live::LiveEvent` (serde tag = "kind"). */
type RustLiveEvent =
  | { kind: 'data'; payload: string }
  | { kind: 'fault'; retryable: boolean; message: string };

let sessionCounter = 0;

async function createTauriLiveChannel(
  params: SttServerParams,
  onEvent: (event: SttLiveEvent) => void,
): Promise<SttLiveChannel | null> {
  let invoke: typeof import('@tauri-apps/api/core').invoke;
  let Channel: typeof import('@tauri-apps/api/core').Channel;
  try {
    const core = await import('@tauri-apps/api/core');
    invoke = core.invoke;
    Channel = core.Channel;
  } catch {
    return null; // not a Tauri runtime (web build, unit tests)
  }

  const sessionId = `stt-live-${Date.now().toString(36)}-${++sessionCounter}`;
  const events = new Channel<RustLiveEvent>();
  events.onmessage = (message) => onEvent(message as SttLiveEvent);

  try {
    // Explicit nulls: the Rust commands take Option<String> arguments.
    await invoke('stt_live_open', {
      sessionId,
      baseUrl: params.baseUrl,
      model: params.model,
      language: params.language?.trim() || null,
      apiToken: params.apiToken?.trim() || null,
      onEvent: events,
    });
  } catch (err) {
    // App build without the commands, or an unusable origin: finals-only.
    console.warn(
      '[stt.live.desktop] live relay unavailable — staying finals-only:',
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }

  let closed = false;
  const command = (name: string, args: Record<string, unknown> = {}) =>
    invoke(name, { sessionId, ...args }).catch((err: unknown) => {
      if (closed) return; // teardown raced the command: nothing to report
      onEvent({
        kind: 'fault',
        retryable: true,
        message: `${name}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200),
      });
    });

  return {
    append(bytes: Uint8Array) {
      // Fire-and-forget: the Rust side queues chunks on an unbounded channel,
      // and the audio loop must never await IPC.
      void command('stt_live_append', { audioB64: bytesToBase64(bytes) });
    },
    commit() {
      void command('stt_live_commit');
    },
    clear() {
      void command('stt_live_clear');
    },
    close() {
      if (closed) return;
      closed = true;
      void command('stt_live_close');
    },
  };
}

/**
 * Desktop plug point (called from `lib/desktop-bootstrap.ts`): install the
 * in-app live bridge. `enabled = false` (`stt_live_enabled: false`) restores the
 * shipped finals-only posture with no other code change.
 */
export function installDesktopLiveChannel(enabled = true): void {
  setSttLiveChannelFactory(enabled ? (createTauriLiveChannel as SttLiveChannelFactory) : null);
}

/** Test seam: clear the installed factory (web/jsdom default). */
export function resetDesktopLiveChannel(): void {
  setSttLiveChannelFactory(null);
}
