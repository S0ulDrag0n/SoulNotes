// Vitest globals are available - no explicit imports needed
import { POST } from '../route';

const { mockSummarize, mockAssertModelAvailable, ModelNotFoundError } = vi.hoisted(() => {
  class ModelNotFoundError extends Error {
    statusCode = 503;
    name = 'ModelNotFoundError';
  }
  return { mockSummarize: vi.fn(), mockAssertModelAvailable: vi.fn(), ModelNotFoundError };
});

vi.mock('@/lib/llm-client', () => ({
  LLMClient: vi.fn().mockImplementation(function (this: any) {
    this.summarize = mockSummarize;
    this.assertModelAvailable = mockAssertModelAvailable;
  }),
  buildLLMConfig: vi.fn(() => ({
    baseUrl: 'http://localhost:10101',
    summarizeModel: 'pinned-summarize-model',
  })),
  ModelNotFoundError,
}));

vi.mock('@/lib/load-config', () => ({
  loadConfig: () => ({}),
}));

function makeRequest(body: unknown, opts: { invalidJson?: boolean } = {}) {
  return {
    json: opts.invalidJson
      ? () => Promise.reject(new SyntaxError('Unexpected end of JSON input'))
      : () => Promise.resolve(body),
  } as unknown as Request;
}

describe('POST /api/transcript-correct', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAssertModelAvailable.mockResolvedValue(undefined);
    mockSummarize.mockResolvedValue({
      content: JSON.stringify({ corrections: [{ id: 'm1', text: 'I went to the store.' }] }),
    });
  });

  it('rejects malformed JSON and missing lines with 400', async () => {
    const bad = await POST(makeRequest(null, { invalidJson: true }));
    expect(bad.status).toBe(400);

    const empty = await POST(makeRequest({ lines: [] }));
    expect(empty.status).toBe(400);
    expect(await empty.text()).toBe('Missing lines');
    expect(mockSummarize).not.toHaveBeenCalled();
  });

  it('pre-flights the summarize model and returns structured corrections', async () => {
    const response = await POST(
      makeRequest({
        lines: [
          { id: 'm1', text: 'i went too the store' },
          { id: 'm2', text: 'All good.' },
        ],
        language: 'en',
      }),
    );

    expect(mockAssertModelAvailable).toHaveBeenCalledWith('pinned-summarize-model');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      corrections: [
        { id: 'm1', original: 'i went too the store', corrected: 'I went to the store.' },
      ],
    });
    const prompt = mockSummarize.mock.calls[0][0][0].content as string;
    expect(prompt).toContain('i went too the store');
    expect(prompt).toContain('English');
  });

  it('returns 503 when the configured model is missing and 500 on other failures', async () => {
    mockAssertModelAvailable.mockRejectedValueOnce(new ModelNotFoundError('missing model'));
    const missing = await POST(makeRequest({ lines: [{ id: 'm1', text: 'x' }] }));
    expect(missing.status).toBe(503);
    expect(await missing.text()).toContain('missing model');

    mockSummarize.mockRejectedValueOnce(new Error('connection refused'));
    const failed = await POST(makeRequest({ lines: [{ id: 'm1', text: 'x' }] }));
    expect(failed.status).toBe(500);
  });
});
