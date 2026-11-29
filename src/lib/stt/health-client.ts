// ---------------------------------------------------------------------------
// Client-side health reporting — capture pipeline → /api/stt/health
// ---------------------------------------------------------------------------
// Fire-and-forget: a health POST must never block or fail live capture.
// ---------------------------------------------------------------------------

import { API_ROUTES } from '@/lib/constants';

interface SttEventBody {
  kind: 'error' | 'recovered';
  message?: string;
  backend?: string;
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
