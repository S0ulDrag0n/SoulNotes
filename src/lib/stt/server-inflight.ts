// ---------------------------------------------------------------------------
// In-flight STT batch counter (server-side)
// ---------------------------------------------------------------------------
// The /api/stt/transcribe relay increments this while a batch transcription
// runs against audio.cpp. /api/stt/health reads it to skip its DEEP probe
// while live capture is mid-utterance — audio.cpp holds one inference lock
// per model, and a deep probe fired during live capture would either queue
// behind the lock or bounce a spurious 503 into the badge.
//
// Held on a globalThis slot rather than a module binding: Next may bundle
// each route separately, and both routes must observe the same counter in
// one node process.
// ---------------------------------------------------------------------------

const GLOBAL_KEY = '__soulnotesSttInflight';

function store(): { count: number } {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = { count: 0 };
  return g[GLOBAL_KEY] as { count: number };
}

/** Wrap a promise so the counter tracks one inference request. */
export async function trackInflightStt<T>(fn: () => Promise<T>): Promise<T> {
  const s = store();
  s.count += 1;
  try {
    return await fn();
  } finally {
    s.count -= 1;
  }
}

/** Number of STT batch POSTs currently in flight (health-route gate). */
export function inflightSttCount(): number {
  return store().count;
}
