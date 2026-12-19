// ---------------------------------------------------------------------------
// Global STT request queue (FIFO lease)
// ---------------------------------------------------------------------------
// audio.cpp serves ONE inference lock per model. Two live streams hitting the
// server at once starve the second one (~10s first-delta delay measured).
// Desktop dual-source capture therefore keeps mic/system pipelines separate but
// queues their requests so only one utterance request runs at a time. Single-
// source mode acquires synchronously, so its behavior/latency is unchanged.

type Release = () => void;

let held = false;
const waiters: Array<(release: Release) => void> = [];

function makeRelease(): Release {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = waiters.shift();
    if (next) {
      next(makeRelease());
    } else {
      held = false;
    }
  };
}

/**
 * Try to take the lease without waiting. Returns a release function when the
 * queue is free (single-source hot path stays synchronous), null otherwise.
 */
export function tryAcquireSttLease(): Release | null {
  if (held) return null;
  held = true;
  return makeRelease();
}

/** Queue for a lease; resolves when the previous holders release. */
export function acquireSttLease(): Promise<Release> {
  const immediate = tryAcquireSttLease();
  if (immediate) return Promise.resolve(immediate);
  return new Promise<Release>((resolve) => {
    waiters.push(resolve);
  });
}

/** Test helper: clear queue state between tests. */
export function __resetSttRequestQueueForTests(): void {
  held = false;
  waiters.length = 0;
}
