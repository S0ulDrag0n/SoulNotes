// ---------------------------------------------------------------------------
// STT backend registry + config-driven selection
// ---------------------------------------------------------------------------
// `stt_backend` in config.yml (or config.local.yml / STT_BACKEND env) names
// the engine the capture pipeline drives. Adding a second backend = one
// entry in STT_BACKENDS + its config keys; capture logic does not change.
// Since the 2026-12 audio.cpp cutover the only registered engine is
// `audio-cpp` — the previous WebSocket engine was fully purged (rollback is
// git-revert based, never a config flip).
// ---------------------------------------------------------------------------

import { AUDIO_CPP_BACKEND } from './audiocpp';
import type { SttBackend } from './types';

export const DEFAULT_STT_BACKEND_ID: string = AUDIO_CPP_BACKEND.id;

/** All registered STT backends, keyed by config id. */
export const STT_BACKENDS: Record<string, SttBackend> = {
  [AUDIO_CPP_BACKEND.id]: AUDIO_CPP_BACKEND,
};

export interface SttBackendSelection {
  backend: SttBackend;
  requestedId: string;
  resolvedId: string;
  /** Set when the configured id did not resolve and we fell back. */
  warning?: string;
}

/**
 * Resolve the configured backend id to a registered backend.
 * Empty/missing → default. Unknown → default + warning (never throws):
 * the app keeps working and the health surface shows the mismatch.
 */
export function selectSttBackend(requestedId?: string | null): SttBackendSelection {
  const requested = (requestedId ?? '').trim();
  const backend = requested ? STT_BACKENDS[requested] : STT_BACKENDS[DEFAULT_STT_BACKEND_ID];

  if (backend) {
    return { backend, requestedId: requested, resolvedId: backend.id };
  }

  const available = Object.keys(STT_BACKENDS).join(', ');
  return {
    backend: STT_BACKENDS[DEFAULT_STT_BACKEND_ID],
    requestedId: requested,
    resolvedId: DEFAULT_STT_BACKEND_ID,
    warning: `Unknown STT backend "${requested}"; falling back to "${DEFAULT_STT_BACKEND_ID}" (available: ${available})`,
  };
}
