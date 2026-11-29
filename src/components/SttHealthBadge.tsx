// ---------------------------------------------------------------------------
// STT health badge — real transcription state for the capture panel
// ---------------------------------------------------------------------------
// Polls /api/stt/health (backend probe: reachable / loadable / last error)
// and folds in the live capture hook's degraded state so a mid-session
// failure is visible immediately, not on the next poll.
// ---------------------------------------------------------------------------

"use client";

import { useCallback, useEffect, useState } from 'react';
import { API_ROUTES } from '@/lib/constants';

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
}

const POLL_INTERVAL_MS = 30_000;

const BADGE_STYLES: Record<SttHealthResponse['status'], { dot: string; label: string; pill: string }> = {
  ok: {
    dot: 'bg-[#4d8a4c]',
    label: 'STT ready',
    pill: 'border-[#4d8a4c]/40 bg-[#4d8a4c]/10 text-[#2c4a2b] dark:border-[#4d8a4c]/40 dark:bg-[#4d8a4c]/15 dark:text-[#b6d8b3]',
  },
  degraded: {
    dot: 'bg-[#c98a1e]',
    label: 'STT degraded',
    pill: 'border-[#c98a1e]/40 bg-[#c98a1e]/10 text-[#6b4a10] dark:border-[#c98a1e]/40 dark:bg-[#c98a1e]/15 dark:text-[#e8c98c]',
  },
  down: {
    dot: 'bg-[#b3402f]',
    label: 'STT down',
    pill: 'border-[#b3402f]/40 bg-[#b3402f]/10 text-[#6b241a] dark:border-[#b3402f]/40 dark:bg-[#b3402f]/15 dark:text-[#e8a99e]',
  },
  unknown: {
    dot: 'bg-[#8b7a5a]',
    label: 'STT? checking',
    pill: 'border-black/10 bg-black/5 text-[#5c4d39] dark:border-white/10 dark:bg-white/5 dark:text-[#c8b7a0]',
  },
};

export function SttHealthBadge({
  degraded = false,
  liveError = null,
}: {
  /** Live capture is retrying after a transient failure. */
  degraded?: boolean;
  /** Last realtime failure message from the capture pipeline. */
  liveError?: string | null;
}) {
  const [health, setHealth] = useState<SttHealthResponse | null>(null);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(API_ROUTES.sttHealth);
      if (!response.ok) return;
      const data = (await response.json()) as SttHealthResponse;
      setHealth(data);
    } catch {
      // Badge stays stale rather than disrupting the page.
    }
  }, []);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  // Fetch a fresh probe right away when live capture degrades or recovers.
  useEffect(() => {
    if (!degraded) return;
    refresh();
  }, [degraded, refresh]);

  const effectiveStatus: SttHealthResponse['status'] = degraded
    ? 'degraded'
    : health?.status ?? 'unknown';
  const styles = BADGE_STYLES[effectiveStatus];

  // lastError is informational even when status is ok (it says what broke before).
  const errorLine = liveError ?? health?.lastError?.message ?? health?.probe?.error ?? null;
  const detailParts = [
    health?.backendLabel,
    health?.model,
    health?.probedAt ? `probed ${health.probedAt}` : null,
    effectiveStatus === 'ok' ? null : errorLine,
    health?.backendWarning,
  ].filter(Boolean);

  const title = [
    `STT backend: ${health?.backendLabel ?? 'unknown'} (model: ${health?.model ?? 'unknown'})`,
    ...detailParts,
    errorLine && effectiveStatus === 'ok' ? `Last error: ${errorLine}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <span
      role="status"
      aria-label={`STT health: ${styles.label}`}
      title={title}
      data-testid="stt-health-badge"
      data-status={effectiveStatus}
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium ${styles.pill}`}
    >
      <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${styles.dot}`} />
      <span>{styles.label}</span>
    </span>
  );
}
