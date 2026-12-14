// Vitest globals are available - no explicit imports needed
import { POST } from '../route';

// ---------------------------------------------------------------------------
// /api/summarize had no route-level test at all (2026-12-14 audit). Same
// seams as /api/translate: malformed body must 400 (not escape as an opaque
// 500), the ModelNotFoundError pre-flight must surface as 503 (the
// 2026-12-13 fix), and the configured prompt override must reach the model.
// ---------------------------------------------------------------------------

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

const mockLoadConfig = vi.fn();
vi.mock('@/lib/load-config', () => ({
  loadConfig: () => mockLoadConfig(),
}));

function makeRequest(body: unknown, opts: { invalidJson?: boolean } = {}) {
  return {
    json: opts.invalidJson
      ? () => Promise.reject(new SyntaxError('Unexpected end of JSON input'))
      : () => Promise.resolve(body),
  } as unknown as Request;
}

describe('POST /api/summarize', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadConfig.mockReturnValue({});
    mockAssertModelAvailable.mockResolvedValue(undefined);
    mockSummarize.mockResolvedValue({ content: 'A concise summary.' });
  });

  it('rejects a malformed JSON body with 400 (used to escape as an opaque 500)', async () => {
    const response = await POST(makeRequest(null, { invalidJson: true }));

    expect(response.status).toBe(400);
    expect(await response.text()).toBe('Invalid JSON body');
    expect(mockSummarize).not.toHaveBeenCalled();
  });

  it('rejects a missing text field with 400', async () => {
    const response = await POST(makeRequest({}));

    expect(response.status).toBe(400);
    expect(await response.text()).toBe('Missing text');
    expect(mockSummarize).not.toHaveBeenCalled();
  });

  it('answers 503 with the pin name when the pre-flight fails', async () => {
    mockAssertModelAvailable.mockRejectedValue(
      new ModelNotFoundError('Model not available: pinned-summarize-model')
    );

    const response = await POST(makeRequest({ text: 'long transcript' }));

    expect(response.status).toBe(503);
    expect(await response.text()).toContain('pinned-summarize-model');
    expect(mockSummarize).not.toHaveBeenCalled();
  });

  it('other pre-flight failures surface as a clean 500', async () => {
    mockAssertModelAvailable.mockRejectedValue(new Error('connection refused'));

    const response = await POST(makeRequest({ text: 'long transcript' }));

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('Summarization failed');
  });

  it('pre-flights the configured summarize model before calling it', async () => {
    await POST(makeRequest({ text: 'long transcript' }));

    expect(mockAssertModelAvailable).toHaveBeenCalledWith('pinned-summarize-model');
  });

  it('returns the model summary as text/plain', async () => {
    const response = await POST(makeRequest({ text: 'long transcript' }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/plain');
    expect(await response.text()).toBe('A concise summary.');
  });

  it('substitutes {text} into the prompt template', async () => {
    await POST(makeRequest({ text: 'the meeting ran long' }));

    const prompt = mockSummarize.mock.calls[0][0][0].content as string;
    expect(prompt).toContain('the meeting ran long');
    expect(prompt).not.toContain('{text}');
  });

  it('honours a configured summarize_prompt override', async () => {
    mockLoadConfig.mockReturnValue({ summarize_prompt: 'TL;DR: {text}' });

    await POST(makeRequest({ text: 'alpha beta' }));

    const prompt = mockSummarize.mock.calls[0][0][0].content as string;
    expect(prompt).toBe('TL;DR: alpha beta');
  });
});
