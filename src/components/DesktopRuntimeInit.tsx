'use client';

import { useEffect } from 'react';
import { isDesktopMode } from '@/utils/platform';
import { bootstrapDesktopAudio } from '@/lib/desktop-bootstrap';

/**
 * Root-level desktop runtime initializer. Mounted by the app layout so every
 * mode (including deep links to /conversation, /flashcards, …) resolves the
 * Rust config and installs the desktop transports — not just the home page.
 */
export function DesktopRuntimeInit() {
  useEffect(() => {
    if (isDesktopMode()) {
      void bootstrapDesktopAudio();
    }
  }, []);

  return null;
}
