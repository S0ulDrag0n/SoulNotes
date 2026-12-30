// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import {
  CALL_DETECTION_PREF_KEY,
  isCallDetectionEnabled,
  normalizeDetectedApps,
  setCallDetectionEnabled,
} from '@/lib/call-detection';

const mocks = vi.hoisted(() => ({
  isDesktop: true,
  emit: null as null | ((payload: unknown) => void),
  unlisten: vi.fn(),
}));

vi.mock('@/utils/platform', () => ({ isDesktopMode: () => mocks.isDesktop }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (_event: string, callback: (event: { payload: unknown }) => void) => {
    mocks.emit = (payload) => callback({ payload });
    return mocks.unlisten;
  }),
}));

// eslint-disable-next-line import/first
import { useCallDetection } from '../useCallDetection';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.isDesktop = true;
  mocks.emit = null;
});

describe('call-detection helpers', () => {
  it('defaults to enabled and persists the opt-out', () => {
    expect(isCallDetectionEnabled()).toBe(true);
    setCallDetectionEnabled(false);
    expect(localStorage.getItem(CALL_DETECTION_PREF_KEY)).toBe('0');
    expect(isCallDetectionEnabled()).toBe(false);
    setCallDetectionEnabled(true);
    expect(isCallDetectionEnabled()).toBe(true);
  });

  it('normalizes, deduplicates, sorts, and caps detected app names', () => {
    expect(normalizeDetectedApps([' Zoom ', 'teams', 'ZOOM', 4, '', 'Discord', 'Slack', 'Edge', 'Chrome'])).toEqual(
      ['Chrome', 'Discord', 'Edge', 'Slack', 'teams'],
    );
    expect(normalizeDetectedApps('nope')).toEqual([]);
  });
});

describe('useCallDetection', () => {
  it('shows detected apps, dismisses until the list changes, and hides while recording', async () => {
    const { result, rerender } = renderHook(({ recording }) => useCallDetection(recording), {
      initialProps: { recording: false },
    });

    // Let the dynamic import of the event API resolve and register.
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.emit).not.toBeNull();

    act(() => mocks.emit!({ apps: ['Zoom'] }));
    expect(result.current.apps).toEqual(['Zoom']);

    act(() => result.current.dismiss());
    expect(result.current.apps).toEqual([]);

    // Leaving the call clears the dismissed key; the next call prompts again.
    act(() => mocks.emit!({ apps: [] }));
    act(() => mocks.emit!({ apps: ['Zoom'] }));
    expect(result.current.apps).toEqual(['Zoom']);

    rerender({ recording: true });
    expect(result.current.apps).toEqual([]);

    rerender({ recording: false });
    act(() => mocks.emit!({ apps: ['Zoom', 'msedge'] }));
    expect(result.current.apps).toEqual(['msedge', 'Zoom']);
  });

  it('stays quiet on the web or when disabled', async () => {
    mocks.isDesktop = false;
    const web = renderHook(() => useCallDetection(false));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.emit).toBeNull();
    expect(web.result.current.apps).toEqual([]);
    web.unmount();

    mocks.isDesktop = true;
    mocks.emit = null;
    setCallDetectionEnabled(false);
    const { result } = renderHook(() => useCallDetection(false));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.emit).toBeNull();

    // Re-enabling through the shared preference fires the change event and
    // the hook resumes listening.
    act(() => setCallDetectionEnabled(true));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.emit).not.toBeNull();
    act(() => mocks.emit!({ apps: ['Zoom'] }));
    expect(result.current.apps).toEqual(['Zoom']);
  });
});
