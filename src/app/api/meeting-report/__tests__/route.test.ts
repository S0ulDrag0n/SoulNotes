// Vitest globals are available - no explicit imports needed
import { POST } from '../route';

// ---------------------------------------------------------------------------
// /api/meeting-report had no route-level test at all (2026-12-14 audit) and
// was the ONE LLM route with no model pre-flight. These pin: malformed-body
// 400, the new 503 pre-flight, and the defensive section parsing that keeps
// one fenced/prose-wrapped model reply from 500-ing the whole report after
// all three LLM calls were already paid for.
// ---------------------------------------------------------------------------

const { mockChat, mockAssertModelAvailable, ModelNotFoundError } = vi.hoisted(() => {
  class ModelNotFoundError extends Error {
    statusCode = 503;
    name = 'ModelNotFoundError';
  }
  return { mockChat: vi.fn(), mockAssertModelAvailable: vi.fn(), ModelNotFoundError };
});

vi.mock('@/lib/llm-client', () => ({
  LLMClient: vi.fn().mockImplementation(function (this: any) {
    this.chat = mockChat;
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

const baseBody = {
  transcript: 'The developer developer shipped the release',
  translation: 'The developer shipped the release',
  sourceLanguage: 'en',
  targetLanguage: 'es',
};

/** The route makes three chat() calls: vocabulary, phrases, terms. */
function queueSections(vocabulary: unknown, phrases: unknown, terms: unknown) {
  mockChat
    .mockResolvedValueOnce({ content: JSON.stringify({ vocabulary }) })
    .mockResolvedValueOnce({ content: JSON.stringify({ phrases }) })
    .mockResolvedValueOnce({ content: JSON.stringify({ terms }) });
}

async function jsonOf(response: Response): Promise<Record<string, unknown>> {
  return JSON.parse(await response.text());
}

describe('POST /api/meeting-report', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadConfig.mockReturnValue({});
    mockAssertModelAvailable.mockResolvedValue(undefined);
  });

  it('rejects a malformed JSON body with 400 (not a "failed to generate" 500)', async () => {
    const response = await POST(makeRequest(null, { invalidJson: true }));

    expect(response.status).toBe(400);
    expect((await jsonOf(response)).error).toBe('Invalid JSON body');
    expect(mockChat).not.toHaveBeenCalled();
  });

  it('rejects a missing transcript with 400', async () => {
    const response = await POST(makeRequest({ translation: 'x' }));

    expect(response.status).toBe(400);
    expect((await jsonOf(response)).error).toBe('Transcript is required');
    expect(mockChat).not.toHaveBeenCalled();
  });

  it('pre-flights the summarize pin and answers 503 with its name', async () => {
    mockAssertModelAvailable.mockRejectedValue(
      new ModelNotFoundError('Model not available: pinned-summarize-model')
    );

    const response = await POST(makeRequest(baseBody));

    expect(response.status).toBe(503);
    expect(await response.text()).toContain('pinned-summarize-model');
    // The pre-flight must gate the expensive calls.
    expect(mockChat).not.toHaveBeenCalled();
  });

  it('assembles the report from the three model sections', async () => {
    queueSections(
      [{ word: 'developer', translation: 'desarrollador', definition: 'def', difficulty: 'intermediate', usefulness: 'common' }],
      [{ phrase: 'ship it', translation: 'envíalo', usage: 'casual' }],
      [{ term: 'release', definition: 'deploy', field: 'technology' }]
    );

    const response = await POST(makeRequest(baseBody));
    expect(response.status).toBe(200);

    const report = await jsonOf(response);
    expect(report.vocabulary).toMatchObject([
      { word: 'developer', frequency: 2, isKnown: false, isSaved: false },
    ]);
    expect(report.keyPhrases).toHaveLength(1);
    expect(report.technicalTerms).toHaveLength(1);
    // Summary is derived from the TRANSLATION when present.
    expect(report.summary).toBe('The developer shipped the release');
  });

  it('tolerates a ```json fenced reply instead of 500-ing the report', async () => {
    mockChat
      .mockResolvedValueOnce({ content: '```json\n{"vocabulary": [{"word": "release", "translation": "lanzamiento"}]}\n```' })
      .mockResolvedValueOnce({ content: '{"phrases": []}' })
      .mockResolvedValueOnce({ content: '{"terms": []}' });

    const response = await POST(makeRequest(baseBody));

    expect(response.status).toBe(200);
    const report = await jsonOf(response);
    expect(report.vocabulary).toMatchObject([{ word: 'release', frequency: 1 }]);
  });

  it('tolerates prose around the JSON object (brace extraction)', async () => {
    mockChat
      .mockResolvedValueOnce({ content: 'Sure! Here you go:\n{"vocabulary": [{"word": "the", "translation": "el"}]}\nHope that helps.' })
      .mockResolvedValueOnce({ content: '{"phrases": []}' })
      .mockResolvedValueOnce({ content: '{"terms": []}' });

    const response = await POST(makeRequest(baseBody));

    expect(response.status).toBe(200);
    expect((await jsonOf(response)).vocabulary).toMatchObject([{ word: 'the' }]);
  });

  it('degrades a garbage section to empty instead of failing the whole report', async () => {
    mockChat
      .mockResolvedValueOnce({ content: 'I cannot analyze this text.' })
      .mockResolvedValueOnce({ content: '{"phrases": [{"phrase": "p", "translation": "t", "usage": "u"}]}' })
      .mockResolvedValueOnce({ content: '{"terms": []}' });

    const response = await POST(makeRequest(baseBody));

    expect(response.status).toBe(200);
    const report = await jsonOf(response);
    expect(report.vocabulary).toEqual([]);
    expect(report.keyPhrases).toHaveLength(1);
  });

  it('does not crash on a model-invented word missing from the transcript', async () => {
    queueSections([{ word: 'nonexistentword' }], [], []);

    const response = await POST(makeRequest(baseBody));

    expect(response.status).toBe(200);
    expect((await jsonOf(response)).vocabulary).toMatchObject([{ frequency: 1 }]);
  });

  it('falls back to the transcript for the summary when no translation is given', async () => {
    queueSections([], [], []);

    const response = await POST(
      makeRequest({ ...baseBody, translation: undefined })
    );

    expect((await jsonOf(response)).summary).toBe(baseBody.transcript.slice(0, 200));
  });

  it('other model failures surface as a clean 500', async () => {
    mockAssertModelAvailable.mockRejectedValue(new Error('connection refused'));

    const response = await POST(makeRequest(baseBody));

    expect(response.status).toBe(500);
    expect((await jsonOf(response)).error).toBe('Failed to generate meeting report');
  });
});
