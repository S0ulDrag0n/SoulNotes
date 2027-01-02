// Full-screen presentation mode: makes the OS/browser window fullscreen and
// toggles the minimal overlay (transcript + timer + translation only).
// Web uses the Fullscreen API (Esc exits natively); desktop uses the Tauri
// window API so the whole native window goes fullscreen.

import { useCallback, useEffect, useRef, useState } from 'react';
import { isDesktopMode } from '@/utils/platform';

export interface UseFullscreenModeReturn {
  isFullscreen: boolean;
  enter: () => Promise<void>;
  exit: () => Promise<void>;
  toggle: () => Promise<void>;
}

async function setTauriFullscreen(fullscreen: boolean): Promise<void> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setFullscreen(fullscreen);
  } catch {
    // Not running inside the Tauri shell (or permission unavailable): the
    // in-app overlay still covers the viewport.
  }
}

export function useFullscreenMode(): UseFullscreenModeReturn {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const isFullscreenRef = useRef(false);

  const enter = useCallback(async () => {
    if (isFullscreenRef.current) return;
    isFullscreenRef.current = true;
    setIsFullscreen(true);
    if (isDesktopMode()) {
      await setTauriFullscreen(true);
    } else if (typeof document !== 'undefined' && document.documentElement.requestFullscreen) {
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        // Fullscreen denied by the browser — keep the fixed overlay.
      }
    }
  }, []);

  const exit = useCallback(async () => {
    if (!isFullscreenRef.current) return;
    isFullscreenRef.current = false;
    setIsFullscreen(false);
    if (isDesktopMode()) {
      await setTauriFullscreen(false);
    } else if (typeof document !== 'undefined' && document.fullscreenElement) {
      try {
        await document.exitFullscreen?.();
      } catch {
        // ignore
      }
    }
  }, []);

  const toggle = useCallback(async () => {
    if (isFullscreenRef.current) await exit();
    else await enter();
  }, [enter, exit]);

  // Browser Esc exits native fullscreen; mirror that in React state.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onFullscreenChange = () => {
      if (!document.fullscreenElement && isFullscreenRef.current && !isDesktopMode()) {
        isFullscreenRef.current = false;
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  // Leaving the page while in fullscreen should restore the native window.
  useEffect(() => {
    return () => {
      if (!isFullscreenRef.current) return;
      isFullscreenRef.current = false;
      if (isDesktopMode()) {
        void setTauriFullscreen(false);
      } else if (typeof document !== 'undefined' && document.fullscreenElement) {
        void document.exitFullscreen?.().catch(() => {});
      }
    };
  }, []);

  return { isFullscreen, enter, exit, toggle };
}
