// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  isDesktop: false,
  setFullscreen: vi.fn(async () => {}),
}));

vi.mock('@/utils/platform', () => ({ isDesktopMode: () => mocks.isDesktop }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ setFullscreen: mocks.setFullscreen }),
}));

// eslint-disable-next-line import/first
import { useFullscreenMode } from '../useFullscreenMode';

let fullscreenElement: Element | null = null;
const requestFullscreen = vi.fn(async () => {
  fullscreenElement = document.documentElement;
  document.dispatchEvent(new Event('fullscreenchange'));
});
const exitFullscreen = vi.fn(async () => {
  fullscreenElement = null;
  document.dispatchEvent(new Event('fullscreenchange'));
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isDesktop = false;
  fullscreenElement = null;
  Object.defineProperty(document, 'fullscreenElement', {
    configurable: true,
    get: () => fullscreenElement,
  });
  Object.defineProperty(document.documentElement, 'requestFullscreen', {
    configurable: true,
    value: requestFullscreen,
  });
  Object.defineProperty(document, 'exitFullscreen', {
    configurable: true,
    value: exitFullscreen,
  });
});

describe('useFullscreenMode', () => {
  it('web: enters browser fullscreen, syncs native exit, and exits explicitly', async () => {
    const { result } = renderHook(() => useFullscreenMode());
    expect(result.current.isFullscreen).toBe(false);

    await act(async () => {
      await result.current.enter();
    });
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect(result.current.isFullscreen).toBe(true);

    // Browser Esc leaves fullscreen → state syncs back.
    act(() => {
      fullscreenElement = null;
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    expect(result.current.isFullscreen).toBe(false);

    await act(async () => {
      await result.current.enter();
    });
    expect(result.current.isFullscreen).toBe(true);
    await act(async () => {
      await result.current.exit();
    });
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
    expect(result.current.isFullscreen).toBe(false);
  });

  it('web: keeps the overlay when the browser denies fullscreen', async () => {
    requestFullscreen.mockRejectedValueOnce(new Error('denied'));
    const { result } = renderHook(() => useFullscreenMode());
    await act(async () => {
      await result.current.enter();
    });
    expect(result.current.isFullscreen).toBe(true);
  });

  it('desktop: toggles the Tauri window fullscreen', async () => {
    mocks.isDesktop = true;
    const { result, unmount } = renderHook(() => useFullscreenMode());

    await act(async () => {
      await result.current.enter();
    });
    expect(mocks.setFullscreen).toHaveBeenCalledWith(true);
    expect(result.current.isFullscreen).toBe(true);
    expect(requestFullscreen).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.toggle();
    });
    expect(mocks.setFullscreen).toHaveBeenCalledWith(false);
    expect(result.current.isFullscreen).toBe(false);

    // Unmounting while fullscreen restores the native window too.
    await act(async () => {
      await result.current.enter();
    });
    unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.setFullscreen).toHaveBeenLastCalledWith(false);
  });
});
