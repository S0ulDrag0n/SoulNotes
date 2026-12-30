// POST /api/session-chat — answer a question about saved sessions using the
// client's locally retrieved context. Uses the configured conversation model.

import type { LLMMessage } from '@/lib/llm-client';
import { LLMClient, buildLLMConfig, ModelNotFoundError } from '@/lib/llm-client';
import { loadConfig } from '@/lib/load-config';

interface SessionChatRequest {
  question?: unknown;
  context?: unknown;
  history?: unknown;
}

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

const MAX_HISTORY_TURNS = 8;
const MAX_TURN_CHARS = 4000;

function sanitizeHistory(input: unknown): ChatTurn[] {
  if (!Array.isArray(input)) return [];
  const turns: ChatTurn[] = [];
  for (const entry of input) {
    if (!entry || typeof entry !== 'object') continue;
    const role = (entry as { role?: unknown }).role;
    const content = (entry as { content?: unknown }).content;
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') continue;
    const trimmed = content.trim();
    if (!trimmed) continue;
    turns.push({ role, content: trimmed.slice(0, MAX_TURN_CHARS) });
  }
  return turns.slice(-MAX_HISTORY_TURNS);
}

export function buildSessionChatSystemPrompt(context: string): string {
  const body = context.trim() || '(no matching sessions found)';
  return [
    "You are SoulNotes' session assistant. Answer the user's question about their saved transcription sessions using only the context below.",
    'The context is a numbered list of session excerpts: cite supporting sessions with their bracketed number, for example [1].',
    'If the context does not contain enough information to answer, say so plainly. Do not invent details.',
    'Keep the answer concise and in the same language as the question.',
    '',
    '## Saved session context',
    body,
  ].join('\n');
}

export async function POST(req: Request) {
  let body: SessionChatRequest;
  try {
    body = (await req.json()) as SessionChatRequest;
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (!question) {
    return new Response('Missing question', { status: 400 });
  }
  const context = typeof body?.context === 'string' ? body.context : '';
  const history = sanitizeHistory(body?.history);

  const rawConfig = loadConfig();
  const llmConfig = buildLLMConfig(rawConfig);
  const llm = new LLMClient(llmConfig);

  const messages: LLMMessage[] = [
    { role: 'system', content: buildSessionChatSystemPrompt(context) },
    ...history,
    { role: 'user', content: question },
  ];

  try {
    await llm.assertModelAvailable(llmConfig.conversationModel);
    const response = await llm.converse(messages);
    return new Response(response.content, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  } catch (err) {
    if (err instanceof ModelNotFoundError) {
      return new Response(err.message, { status: err.statusCode });
    }
    return new Response('Session chat failed', { status: 500 });
  }
}
