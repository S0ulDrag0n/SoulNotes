// ---------------------------------------------------------------------------
// Client-side health reporting — capture pipeline → /api/stt/health
// ---------------------------------------------------------------------------
// Fire-and-forget: a health POST must never block or fail live capture.
// `target` names which endpoint the pipeline is running on ('primary' or the
// failover 'fallback') so the health surface attributes events correctly.
// ---------------------------------------------------------------------------

import { API_ROUTES } from '@/lib/constants';
import type { SttEndpointSource } from '@/lib/stt/failover';

interface SttEventBody {
  kind: 'error' | 'recovered';
  message?: string;
  backend?: string;
  /** Which endpoint this event describes (default: primary). */
  target?: SttEndpointSource;
}

export async function reportSttEvent(body: SttEventBody): Promise<boolean> {
  try {
    const response = await fetch(API_ROUTES.sttHealth, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return response.ok;
  } catch {
    // Never let health reporting interfere with capture.
    return false;
  }
}
