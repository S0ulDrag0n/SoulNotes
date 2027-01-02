// POST /api/transcript-correct — conservative LLM proofreading of transcript
// lines. Returns only proposed changes for the client to review before apply.
// Uses the configured summarization model (no new config keys; local AI setup
// stays unchanged).

import {
  buildTranscriptCorrectionPrompt,
  parseTranscriptCorrectionResponse,
  sanitizeCorrectionLines,
} from '@/lib/transcript-correction';
import { LLMClient, buildLLMConfig, ModelNotFoundError } from '@/lib/llm-client';
import { loadConfig } from '@/lib/load-config';
import { LLM_OPTIONS } from '@/lib/constants';

interface TranscriptCorrectRequest {
  lines?: unknown;
  language?: string;
}

export async function POST(req: Request) {
  let body: TranscriptCorrectRequest;
  try {
    body = (await req.json()) as TranscriptCorrectRequest;
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const lines = sanitizeCorrectionLines(body?.lines);
  if (lines.length === 0) {
    return new Response('Missing lines', { status: 400 });
  }
  const language = typeof body?.language === 'string' ? body.language : '';

  const rawConfig = loadConfig();
  const llmConfig = buildLLMConfig(rawConfig);
  const llm = new LLMClient(llmConfig);

  try {
    await llm.assertModelAvailable(llmConfig.summarizeModel);
    // Correction output is small; keep the original 2048 budget regardless of
    // the user's summary token budget.
    const response = await llm.summarize(
      [{ role: 'user', content: buildTranscriptCorrectionPrompt(lines, language) }],
      { numPredict: LLM_OPTIONS.numPredict },
    );
    const corrections = parseTranscriptCorrectionResponse(response.content, lines);
    return Response.json({ corrections });
  } catch (err) {
    if (err instanceof ModelNotFoundError) {
      return new Response(err.message, { status: err.statusCode });
    }
    return new Response('Transcript correction failed', { status: 500 });
  }
}
