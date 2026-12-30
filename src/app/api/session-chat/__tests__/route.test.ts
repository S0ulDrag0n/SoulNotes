// Vitest globals are available - no explicit imports needed
import { POST, buildSessionChatSystemPrompt } from '../route';

const { mockConverse, mockAssertModelAvailable, ModelNotFoundError } = vi.hoisted(() => {
  class ModelNotFoundError extends Error {
    statusCode = 503;
    name = 'ModelNotFoundError';
  }
  return { mockConverse: vi.fn(), mockAssertModelAvailable: vi.fn(), ModelNotFoundError };
});

vi.mock('@/lib/llm-client', () => ({
  LLMClient: vi.fn().mockImplementation(function (this: any) {
    this.converse = mockConverse;
    this.assertModelAvailable = mockAssertModelAvailable;
  }),
  buildLLMConfig: vi.fn(() => ({
    baseUrl: 'http://localhost:10101',
    conversationModel: 'pinned-chat-model',
  })),
  ModelNotFoundError,
}));

vi.mock('@/lib/load-config', () => ({
  loadConfig: () => ({}),
}));

function makeRequest(body: unknown, opts: { invalidJson?: boolean } = {}) {
  return {
    json: opts.invalidJson
      ? () => Promise.reject(new SyntaxError('Unexpected end'))
      : () => Promise.resolve(body),
  } as unknown as Request;
}

describe('POST /api/session-chat', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAssertModelAvailable.mockResolvedValue(undefined);
    mockConverse.mockResolvedValue({ content: 'The launch date moved to March [1].' });
  });

  it('validates the request body', async () => {
    expect((await POST(makeRequest(null, { invalidJson: true }))).status).toBe(400);
    const missing = await POST(makeRequest({ question: '  ' }));
    expect(missing.status).toBe(400);
    expect(await missing.text()).toBe('Missing question');
    expect(mockConverse).not.toHaveBeenCalled();
  });

  it('puts the retrieved context in the system prompt and sanitizes history', async () => {
    const response = await POST(
      makeRequest({
        question: 'When is the launch?',
        context: '### [1] Launch plan\nLaunch date: March',
        history: [
          { role: 'system', content: 'ignored' },
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: 'Hello!' },
          { role: 'user', content: '   ' },
        ],
      }),
    );

    expect(mockAssertModelAvailable).toHaveBeenCalledWith('pinned-chat-model');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/plain');
    expect(await response.text()).toBe('The launch date moved to March [1].');

    const sent = mockConverse.mock.calls[0][0] as Array<{ role: string; content: string }>;
    expect(sent[0].role).toBe('system');
    expect(sent[0].content).toContain('### [1] Launch plan');
    expect(sent[0].content).toContain('cite supporting sessions');
    expect(sent.slice(1).map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(sent.at(-1)).toEqual({ role: 'user', content: 'When is the launch?' });
  });

  it('returns 503 when the model is missing and 500 on other errors', async () => {
    mockAssertModelAvailable.mockRejectedValueOnce(new ModelNotFoundError('missing chat model'));
    const missing = await POST(makeRequest({ question: 'hi', context: '' }));
    expect(missing.status).toBe(503);
    expect(await missing.text()).toContain('missing chat model');

    mockConverse.mockRejectedValueOnce(new Error('boom'));
    const failed = await POST(makeRequest({ question: 'hi', context: '' }));
    expect(failed.status).toBe(500);
  });

  it('uses a placeholder when no context was found', () => {
    expect(buildSessionChatSystemPrompt('  ')).toContain('(no matching sessions found)');
  });
});
