// ---------------------------------------------------------------------------
// STT health badge — real transcription state for the capture panel
// ---------------------------------------------------------------------------
// Polls /api/stt/health (primary probe: reachable / loadable / last error,
// plus the configured fallback endpoint's probe) and folds in the live
// capture hook's degraded state so a mid-session failure is visible
// immediately, not on the next poll. When live capture has failed over, the
// badge says so — the primary probe is then only context.
// ---------------------------------------------------------------------------

"use client";

import { useCallback, useEffect, useState } from 'react';
import { API_ROUTES } from '@/lib/constants';
import { useIsDesktopMode } from '@/hooks/useIsDesktopMode';
import { useAppState } from '@/stores/appStore';
import { probeDesktopSttHealth, type DesktopSttHealth } from '@/lib/stt/health-client';

interface SttHealthResponse {
  status: 'ok' | 'degraded' | 'down' | 'unknown';
  detail: string;
  lastError: { message: string; at: number; source: 'probe' | 'client' } | null;
  backend: string;
  backendLabel: string;
  backendKnown: boolean;
  backendWarning: string | null;
  model: string;
  probedAt: string | null;
  probe?: {
    reachable: boolean;
    loadable: boolean;
    inferenceOk: boolean | null;
    error: string | null;
    detail: string | null;
  } | null;
  fallback?: {
    configured: boolean;
    enabled: boolean;
    backend: string | null;
    backendLabel: string | null;
    baseUrl: string | null;
    model: string | null;
    warning: string | null;
    status: 'ok' | 'degraded' | 'down' | 'unknown' | null;
    detail: string | null;
    probedAt: string | null;
  } | null;
}

/** Desktop's client probe answers the same shape (minus the fallback block). */
function desktopToResponse(h: DesktopSttHealth): SttHealthResponse {
  return {
    status: h.status,
    detail: h.detail,
    lastError: h.lastError,
    backend: h.backend,
    backendLabel: h.backendLabel,
    backendKnown: h.backendKnown,
    backendWarning: h.backendWarning,
    model: h.model,
    probedAt: h.probedAt,
    probe: h.probe,
    // No server-side event store on desktop; the live props carry session state.
    fallback: null,
  };
}

const POLL_INTERVAL_MS = 30_000;
const DESKTOP_POLL_INTERVAL_MS = 10_000;
const RETRY_DOWN_MS = 3_000;

const BADGE_STYLES: Record<SttHealthResponse['status'], { dot: string; label: string; pill: string }> = {
  ok: {
    dot: 'bg-[var(--sn-ok)]',
    label: 'STT ready',
    pill: 'sn-chip sn-chip-ok',
  },
  degraded: {
    dot: 'bg-[var(--sn-warn)]',
    label: 'STT degraded',
    pill: 'sn-chip sn-chip-warn',
  },
  down: {
    dot: 'bg-[var(--sn-danger)]',
    label: 'STT down',
    pill: 'sn-chip sn-chip-danger',
  },
  unknown: {
    dot: 'bg-[var(--sn-faint)]',
    label: 'STT? checking',
    pill: 'sn-chip',
  },
};

export function SttHealthBadge({
  degraded = false,
  liveError = null,
  onFallback = false,
}: {
  /** Live capture is retrying after a transient failure. */
  degraded?: boolean;
  /** Last realtime failure message from the capture pipeline. */
  liveError?: string | null;
  /** Live capture is running on the configured fallback STT server this session. */
  onFallback?: boolean;
}) {
  const [health, setHealth] = useState<SttHealthResponse | null>(null);
  const isDesktop = useIsDesktopMode();
  // Desktop probes the origin itself (the static export has no /api routes),
  // so it needs the resolved endpoint the Phase-2 bootstrap put in the store.
  const { realtimeConfig } = useAppState();
  const desktopBaseUrl = isDesktop ? realtimeConfig.baseUrl : '';
  const desktopModel = isDesktop ? realtimeConfig.transcribeModel : '';
  const desktopApiToken = isDesktop ? realtimeConfig.apiToken ?? '' : '';

  const refresh = useCallback(async () => {
    if (isDesktop) {
      // SHALLOW client probe over tauri-plugin-http (transport seam) — never a
      // deep inference call: the audio.cpp model holds one inference lock.
      // Busy is not derivable client-side; the badge reports reachability +
      // pin presence, and 401/403 surfaces as degraded-with-token-detail.
      try {
        const probed = await probeDesktopSttHealth({
          baseUrl: desktopBaseUrl,
          model: desktopModel,
          ...(desktopApiToken ? { apiToken: desktopApiToken } : {}),
        });
        setHealth(desktopToResponse(probed));
      } catch (err) {
        console.warn('[SttHealthBadge] desktop probe failed:', err);
      }
      return;
    }
    try {
      const response = await fetch(API_ROUTES.sttHealth);
      if (!response.ok) return;
      const data = (await response.json()) as SttHealthResponse;
      setHealth(data);
    } catch {
      // Badge stays stale rather than disrupting the page.
    }
  }, [isDesktop, desktopBaseUrl, desktopModel, desktopApiToken]);

  useEffect(() => {
    if (isDesktop && !desktopBaseUrl) return; // wait for the get_config bootstrap
    refresh();
    const interval = isDesktop ? DESKTOP_POLL_INTERVAL_MS : POLL_INTERVAL_MS;
    const id = setInterval(refresh, interval);
    return () => clearInterval(id);
  }, [isDesktop, desktopBaseUrl, refresh]);

  // A failed probe is not cached, but recover quickly instead of waiting for
  // the full poll interval (e.g. server just came up or transient hiccup).
  useEffect(() => {
    if (health?.status !== 'down') return;
    const id = setTimeout(refresh, RETRY_DOWN_MS);
    return () => clearTimeout(id);
  }, [health, refresh]);

  // Fetch a fresh probe right away when live capture degrades or recovers.
  useEffect(() => {
    if (!degraded) return;
    refresh();
  }, [degraded, refresh]);

  // Desktop has no server-side fallback probe; reflect the configured posture
  // from the bootstrap-resolved config instead of claiming none is configured.
  const desktopFallbackConfig = isDesktop ? realtimeConfig.sttFallback : null;
  const fallback = health?.fallback ?? (desktopFallbackConfig
    ? {
        configured: true,
        enabled: desktopFallbackConfig.enabled,
        backend: desktopFallbackConfig.backendId,
        backendLabel: desktopFallbackConfig.backendId,
        baseUrl: desktopFallbackConfig.baseUrl,
        model: desktopFallbackConfig.model,
        warning: null,
        status: null,
        detail: null,
        probedAt: null,
      }
    : null);

  // While mid-session on the fallback endpoint, capture health comes from the
  // fallback server, not the (likely still-down) primary — show amber with a
  // distinct label instead of the primary's "down".
  let effectiveStatus: SttHealthResponse['status'] = degraded
    ? 'degraded'
    : health?.status ?? 'unknown';
  if (onFallback && !degraded) {
    effectiveStatus = 'degraded';
  }
  const styles = BADGE_STYLES[effectiveStatus];
  const badgeLabel = onFallback && !degraded ? 'STT on fallback' : styles.label;

  // lastError is informational even when status is ok (it says what broke before).
  const errorLine = liveError ?? health?.lastError?.message ?? health?.probe?.error ?? null;
  const fallbackLine = fallback?.configured
    ? `Fallback: ${fallback.backendLabel ?? fallback.backend ?? 'unknown'} (model: ${fallback.model ?? 'unknown'}) — ${
        fallback.enabled
          ? `probe status: ${fallback.status ?? 'unknown'}`
          : fallback.warning ?? 'not active'
      }`
    : 'No fallback STT server configured (stt_fallback_base_url).';
  const detailParts = [
    health?.backendLabel,
    health?.model,
    health?.probedAt ? `probed ${health.probedAt}` : null,
    effectiveStatus === 'ok' && !onFallback ? null : errorLine,
    health?.backendWarning,
    fallbackLine,
  ].filter(Boolean);

  const titleParts: string[] = [];
  if (onFallback) {
    titleParts.push(
      'Live capture is running on the fallback STT server; the primary probe shows:',
      `${health?.status ?? 'unknown'} — ${health?.detail ?? 'no detail'}`,
    );
  } else {
    titleParts.push(`STT backend: ${health?.backendLabel ?? 'unknown'} (model: ${health?.model ?? 'unknown'})`);
  }
  for (const part of detailParts) {
    if (part) titleParts.push(part);
  }
  if (errorLine && effectiveStatus === 'ok') {
    titleParts.push(`Last error: ${errorLine}`);
  }
  const title = titleParts.join('\n');

  return (
    <span
      role="status"
      aria-label={`STT health: ${badgeLabel}`}
      title={title}
      data-testid="stt-health-badge"
      data-status={effectiveStatus}
      data-on-fallback={onFallback ? 'true' : undefined}
      className={`${styles.pill} shrink-0`}
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${styles.dot}`} />
      <span>{badgeLabel}</span>
    </span>
  );
}
