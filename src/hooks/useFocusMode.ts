// Focus mode: overlays the workspace with only the recording timer, live
// transcript, and translation. Identical on web and desktop — it fills the
// existing app window without switching the browser or OS into native
// fullscreen (Esc or the exit button returns to the normal workspace).

import { useCallback, useState } from 'react';

export interface UseFocusModeReturn {
  isFocusMode: boolean;
  enter: () => void;
  exit: () => void;
  toggle: () => void;
}

export function useFocusMode(): UseFocusModeReturn {
  const [isFocusMode, setIsFocusMode] = useState(false);
  const enter = useCallback(() => setIsFocusMode(true), []);
  const exit = useCallback(() => setIsFocusMode(false), []);
  const toggle = useCallback(() => setIsFocusMode((prev) => !prev), []);
  return { isFocusMode, enter, exit, toggle };
}
