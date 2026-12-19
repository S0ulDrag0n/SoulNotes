// Hydration-safe desktop detection for rendered UI.
//
// Static/SSR prerendering runs in Node where `__TAURI__` does not exist, so a
// render-time `isDesktopMode()` call returns false on the server and true on
// the first desktop client render — React then aborts hydration with error
// #418 (desktop-only controls such as the Settings gear / device selectors
// appear on the client but not in the generated HTML).
//
// `useSyncExternalStore` uses the server snapshot (false) for SSR and the
// hydration pass, then immediately re-renders with the real client value.
// Client-only renders (tests, SPA navigation) read the real value directly.

import { useSyncExternalStore } from 'react';
import { isDesktopMode } from '@/utils/platform';

const subscribe = () => () => {};

export function useIsDesktopMode(): boolean {
  return useSyncExternalStore(subscribe, isDesktopMode, () => false);
}
