// Vitest globals are available - no explicit imports needed
import { renderHook } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { useIsDesktopMode } from '../useIsDesktopMode';

function Probe() {
  return <span>{useIsDesktopMode() ? 'desktop' : 'web'}</span>;
}

describe('useIsDesktopMode', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__TAURI__;
  });

  it('returns the real client value immediately on a client render', () => {
    (globalThis as Record<string, unknown>).__TAURI__ = {};
    const { result } = renderHook(() => useIsDesktopMode());
    expect(result.current).toBe(true);
  });

  it('uses the web snapshot during server rendering even when __TAURI__ is present', () => {
    (globalThis as Record<string, unknown>).__TAURI__ = {};
    // SSR/static prerender has no Tauri runtime; this snapshot must match the
    // generated HTML so hydration does not mismatch (#418).
    expect(renderToString(<Probe />)).toContain('web');
  });
});
