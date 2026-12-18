// Vitest globals are available - no explicit imports needed
import { render } from '@testing-library/react';
import { DesktopRuntimeInit } from '../DesktopRuntimeInit';

const h = vi.hoisted(() => ({
  isDesktop: false,
  bootstrap: vi.fn(async () => {}),
}));

vi.mock('@/utils/platform', () => ({
  isDesktopMode: () => h.isDesktop,
}));

vi.mock('@/lib/desktop-bootstrap', () => ({
  bootstrapDesktopAudio: () => h.bootstrap(),
}));

describe('DesktopRuntimeInit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.isDesktop = false;
  });

  it('bootstraps the desktop runtime once when running in Tauri', () => {
    h.isDesktop = true;
    render(<DesktopRuntimeInit />);
    expect(h.bootstrap).toHaveBeenCalledTimes(1);
  });

  it('does nothing in the browser build', () => {
    render(<DesktopRuntimeInit />);
    expect(h.bootstrap).not.toHaveBeenCalled();
  });
});
