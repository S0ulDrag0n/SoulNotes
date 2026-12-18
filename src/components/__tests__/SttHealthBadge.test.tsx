// Vitest globals are available - no explicit imports needed
import '@testing-library/jest-dom';
import { render, screen, waitFor, act } from '@testing-library/react';
import { SttHealthBadge } from '../SttHealthBadge';

// ---------------------------------------------------------------------------
// SttHealthBadge (203 lines) — first suite. Polls /api/stt/health on web and
// probes the origin on desktop (transport seam); folds in the live capture
// hook's degraded / onFallback props. The platform + probe-client modules are
// the seams; the store is real.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  isDesktop: false,
  probeDesktopSttHealth: vi.fn(),
}));

vi.mock('@/utils/platform', () => ({ isDesktopMode: () => h.isDesktop }));
vi.mock('@/lib/stt/health-client', () => ({
  probeDesktopSttHealth: (...args: unknown[]) => h.probeDesktopSttHealth(...args),
}));

// eslint-disable-next-line import/first
import { useAppStoreInternal } from '@/stores/appStore';

function healthPayload(over: Record<string, unknown> = {}) {
  return {
    status: 'ok',
    detail: 'reachable',
    lastError: null,
    backend: 'audio-cpp',
    backendLabel: 'audio.cpp',
    backendKnown: true,
    backendWarning: null,
    model: 'nemotron-asr-stream',
    probedAt: '2026-01-01T00:00:00Z',
    probe: { reachable: true, loadable: true, inferenceOk: true, error: null, detail: null },
    fallback: null,
    ...over,
  };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  h.isDesktop = false;
  useAppStoreInternal.getState().resetToDefaults();
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => healthPayload() }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SttHealthBadge (web)', () => {
  it('polls /api/stt/health and shows the ok state', async () => {
    render(<SttHealthBadge />);

    await waitFor(() => expect(screen.getByTestId('stt-health-badge')).toHaveAttribute('data-status', 'ok'));
    expect(screen.getByTestId('stt-health-badge')).toHaveTextContent('STT ready');
    expect(fetchMock).toHaveBeenCalledWith('/api/stt/health');
  });

  it('shows degraded / down payload states', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => healthPayload({ status: 'down', detail: 'connection refused' }),
    });
    render(<SttHealthBadge />);

    await waitFor(() => expect(screen.getByTestId('stt-health-badge')).toHaveAttribute('data-status', 'down'));
    expect(screen.getByTestId('stt-health-badge')).toHaveTextContent('STT down');
  });

  it('a failed health fetch leaves the badge in the unknown ("checking") state', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    render(<SttHealthBadge />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('stt-health-badge')).toHaveAttribute('data-status', 'unknown');
    expect(screen.getByTestId('stt-health-badge')).toHaveTextContent('STT? checking');
  });

  it('the degraded prop wins over a healthy poll and re-probes immediately', async () => {
    render(<SttHealthBadge degraded liveError="live socket closed" />);

    // No waitFor needed for the degraded label — it applies synchronously.
    expect(screen.getByTestId('stt-health-badge')).toHaveAttribute('data-status', 'degraded');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // The live error is surfaced in the title tooltip.
    expect(screen.getByTestId('stt-health-badge').getAttribute('title')).toContain('live socket closed');
  });

  it('onFallback: shows "STT on fallback" even when the primary probe is healthy', async () => {
    render(<SttHealthBadge onFallback />);

    const badge = screen.getByTestId('stt-health-badge');
    expect(badge).toHaveTextContent('STT on fallback');
    expect(badge).toHaveAttribute('data-on-fallback', 'true');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  });
});

describe('SttHealthBadge (desktop)', () => {
  it('probes the origin through the desktop client with the store config', async () => {
    h.isDesktop = true;
    useAppStoreInternal.getState().updateRealtimeConfig({
      baseUrl: 'http://10.61.46.95:10109',
      transcribeModel: 'nemotron-asr-stream',
    });
    h.probeDesktopSttHealth.mockResolvedValue(healthPayload());

    render(<SttHealthBadge />);

    await waitFor(() => expect(screen.getByTestId('stt-health-badge')).toHaveAttribute('data-status', 'ok'));
    expect(fetchMock).not.toHaveBeenCalled(); // no /api route on the static desktop build
    expect(h.probeDesktopSttHealth).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://10.61.46.95:10109', model: 'nemotron-asr-stream' })
    );
  });
});
