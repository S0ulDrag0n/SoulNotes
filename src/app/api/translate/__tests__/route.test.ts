// Vitest globals are available - no explicit imports needed
import { POST } from '../route';

// ---------------------------------------------------------------------------
// /api/translate had no route-level test at all (2026-12-14 audit). These pin
// the seams that broke in the field: the 503 pre-flight (a bad model pin must
// not look like a hang or a generic 500), prompt assembly (labels + config
// override + context), and the streaming body itself.
// ---------------------------------------------------------------------------

// vi.hoisted: the route's `err instanceof ModelNotFoundError` must compare
// against THE SAME class object the tests throw, and vi.mock factories run
// before plain top-level declarations.
const { mockTranslateStream, mockAssertModelAvailable, ModelNotFoundError } = vi.hoisted(() => {
  class ModelNotFoundError extends Error {
    statusCode = 503;
    name = 'ModelNotFoundError';
  }
  return {
    mockTranslateStream: vi.fn(),
    mockAssertModelAvailable: vi.fn(),
    ModelNotFoundError,
  };
});

vi.mock('@/lib/llm-client', () => ({
  LLMClient: vi.fn().mockImplementation(function (this: any) {
    this.translateStream = mockTranslateStream;
    this.assertModelAvailable = mockAssertModelAvailable;
  }),
  buildLLMConfig: vi.fn(() => ({
    baseUrl: 'http://localhost:10101',
    translateModel: 'pinned-translate-model',
  })),
  ModelNotFoundError,
}));

const mockLoadConfig = vi.fn(() => ({}));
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

/** Drains the streaming response into text. */
async function streamToChunks(response: Response): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  return out;
}

function fakeStream(chunks: Array<{ content?: string; done?: boolean }>) {
  return (async function* () {
    for (const chunk of chunks) yield chunk;
  })();
}

describe('POST /api/translate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadConfig.mockReturnValue({});
    mockAssertModelAvailable.mockResolvedValue(undefined);
  });

  it('rejects a malformed JSON body with 400 (used to escape as an opaque 500)', async () => {
    const response = await POST(makeRequest(null, { invalidJson: true }));

    expect(response.status).toBe(400);
    expect(await response.text()).toBe('Invalid JSON body');
    expect(mockTranslateStream).not.toHaveBeenCalled();
  });

  it('rejects a missing text field with 400', async () => {
    const response = await POST(makeRequest({ sourceLanguage: 'en', targetLanguage: 'es' }));

    expect(response.status).toBe(400);
    expect(await response.text()).toBe('Missing text');
    expect(mockTranslateStream).not.toHaveBeenCalled();
  });

  it('answers 503 with the pin name when the pre-flight fails', async () => {
    mockAssertModelAvailable.mockRejectedValue(
      new ModelNotFoundError('Model not available: pinned-translate-model')
    );

    const response = await POST(
      makeRequest({ text: 'hola', sourceLanguage: 'es', targetLanguage: 'en' })
    );

    expect(response.status).toBe(503);
    expect(await response.text()).toContain('pinned-translate-model');
    expect(mockTranslateStream).not.toHaveBeenCalled();
  });

  it('pre-flights the configured translate model before opening the stream', async () => {
    mockTranslateStream.mockReturnValue(fakeStream([{ content: 'hello' }, { done: true }]));

    await POST(makeRequest({ text: 'hola', sourceLanguage: 'es', targetLanguage: 'en' }));

    expect(mockAssertModelAvailable).toHaveBeenCalledWith('pinned-translate-model');
  });

  it('other pre-flight failures surface as a clean 500, not a hung stream', async () => {
    mockAssertModelAvailable.mockRejectedValue(new Error('connection refused'));

    const response = await POST(makeRequest({ text: 'hola' }));

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('Translation failed');
  });

  it('streams the translated deltas as text/plain', async () => {
    mockTranslateStream.mockReturnValue(
      fakeStream([{ content: 'Hello ' }, { content: 'world' }, { done: true }])
    );

    const response = await POST(
      makeRequest({ text: 'hola mundo', sourceLanguage: 'es', targetLanguage: 'en' })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/plain');
    expect(await streamToChunks(response)).toBe('Hello world');
  });

  it('builds the prompt from language LABELS (Spanish → English), not raw codes', async () => {
    mockTranslateStream.mockReturnValue(fakeStream([{ content: 'ok', done: true }]));

    await POST(makeRequest({ text: 'hola', sourceLanguage: 'es', targetLanguage: 'en' }));

    const prompt = mockTranslateStream.mock.calls[0][0][0].content as string;
    expect(prompt).toContain('from Spanish to English');
    expect(prompt).toContain('hola');
  });

  it('falls back to the raw code for an unknown language (no silent English)', async () => {
    mockTranslateStream.mockReturnValue(fakeStream([{ content: 'ok', done: true }]));

    await POST(makeRequest({ text: 'blah', sourceLanguage: 'qq', targetLanguage: 'zz' }));

    const prompt = mockTranslateStream.mock.calls[0][0][0].content as string;
    expect(prompt).toContain('from qq to zz');
  });

  it('honours a configured translate_prompt override', async () => {
    mockLoadConfig.mockReturnValue({
      translate_prompt: 'TERSE: {source_language}->{target_language}: {text}',
    });
    mockTranslateStream.mockReturnValue(fakeStream([{ content: 'ok', done: true }]));

    await POST(makeRequest({ text: 'gato', sourceLanguage: 'es', targetLanguage: 'en' }));

    const prompt = mockTranslateStream.mock.calls[0][0][0].content as string;
    expect(prompt).toBe('TERSE: Spanish->English: gato');
  });

  it('prepends optional context to help disambiguate the translation', async () => {
    mockTranslateStream.mockReturnValue(fakeStream([{ content: 'ok', done: true }]));

    await POST(
      makeRequest({
        text: 'banco',
        sourceLanguage: 'es',
        targetLanguage: 'en',
        context: 'talking about rivers',
      })
    );

    const prompt = mockTranslateStream.mock.calls[0][0][0].content as string;
    expect(prompt.startsWith('Context: talking about rivers\n\n')).toBe(true);
  });
});
