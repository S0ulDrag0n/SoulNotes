// Guards boot-time language seeding from clobbering a restored history
// session's languages. The web /api/config fetch and the desktop
// bootstrapDesktopAudio() IPC call are async, so they can resolve AFTER the
// latest-saved session has been auto-restored — previously they reset the
// source language to the config default, which cleared the saved translation
// and triggered a fresh summary (and autosaved the corrupted languages).
// Once a session is restored we lock the seed; whichever finishes first, the
// session's languages win.

let locked = false;

export function lockLanguageSeed(): void {
  locked = true;
}

export function isLanguageSeedLocked(): boolean {
  return locked;
}

/** Test helper: re-arm the lock between tests. */
export function __resetLanguageSeedForTests(): void {
  locked = false;
}
