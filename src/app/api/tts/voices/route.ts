// ---------------------------------------------------------------------------
// GET /api/tts/voices — enumerate speech voices from the audio.cpp server
// ---------------------------------------------------------------------------
// Phase-0 verified: `GET {base}/v1/audio/voices` → `{voices: [...]}`.
// (`/v1/voices` is 404 on this server — do NOT add it.) When enumeration
// fails we merge the STATIC_TTS_VOICES fallback so the Settings UI is never
// empty — "the UI must never be unable to speak because a models endpoint
// changed shape."
//
// The optional bearer token is attached server-side; nothing token-shaped is
// ever returned.
// ---------------------------------------------------------------------------

export const runtime = 'nodejs';

import { resolveTtsRuntimeConfig } from '@/lib/stt/runtime-config';
import { probeModelIds } from '@/lib/stt/wire';
import { STATIC_TTS_VOICES } from '@/lib/constants';

export async function GET() {
  const tts = resolveTtsRuntimeConfig();

  let voices: string[] = [];
  let models: string[] = [];
  let upstreamOk = false;

  try {
    const probe = await probeModelIds(tts.baseUrl, {
      token: tts.apiToken ?? undefined,
      includeParams: true,
    });
    voices = probe.voiceIds;
    models = probe.modelIds;
    upstreamOk = probe.reachable && voices.length > 0;
  } catch {
    // handled by the static fallback below
  }

  const usingFallback = voices.length === 0;
  if (usingFallback) {
    voices = [...STATIC_TTS_VOICES];
  }
  if (models.length === 0) {
    models = [tts.model];
  }

  return Response.json({
    voices,
    models,
    /** True when the server could not be enumerated and static ids answered. */
    fallback: usingFallback,
    /** Whether the configured (not merely reachable) server answered. */
    upstreamOk,
    defaultVoice: tts.voice,
    defaultModel: tts.model,
  });
}
