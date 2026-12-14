import { DEFAULT_SUMMARIZE_PROMPT } from '@/lib/constants';
import { LLMClient, buildLLMConfig, ModelNotFoundError } from '@/lib/llm-client';
import { loadConfig } from '@/lib/load-config';

type SummarizeRequest = {
  text?: string;
};

export async function POST(req: Request) {
  // Same guard as /api/translate: malformed JSON answers 400, it does not
  // escape the handler as an opaque 500 (2026-12-14 audit).
  let body: SummarizeRequest;
  try {
    body = (await req.json()) as SummarizeRequest;
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const { text } = body ?? {};

  if (!text) {
    return new Response('Missing text', { status: 400 });
  }

  // Load config and build LLM client
  const rawConfig = loadConfig();
  const llmConfig = buildLLMConfig(rawConfig);
  const llm = new LLMClient(llmConfig);

  // Use configured prompt or default
  const promptTemplate = rawConfig.summarize_prompt ?? DEFAULT_SUMMARIZE_PROMPT;
  const prompt = promptTemplate.replace(/{text}/g, text);

  try {
    // Inside the try: the pre-flight ModelNotFoundError must surface as its
    // own 503 ("model X not available"), not as Next's generic 500 — the
    // translate and conversation routes already do it this way (2026-12-13).
    await llm.assertModelAvailable(llmConfig.summarizeModel);
    const response = await llm.summarize([{ role: 'user', content: prompt }]);
    return new Response(response.content, {
      headers: { 'Content-Type': 'text/plain' }
    });
  } catch (err) {
    if (err instanceof ModelNotFoundError) {
      return new Response(err.message, { status: err.statusCode });
    }
    return new Response('Summarization failed', { status: 500 });
  }
}