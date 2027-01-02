// Tests for LLM Client
// Vitest globals are available (configured in vitest.config.ts with globals: true)

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { LLMClient, buildLLMConfig, type LLMConfig } from '../llm-client'
import { DEFAULT_OPENAI_COMPATIBLE_CONFIG } from '../constants'

// ---------------------------------------------------------------------------
// buildLLMConfig
// ---------------------------------------------------------------------------

describe('buildLLMConfig', () => {
  const originalEnv = process.env

  beforeEach(() => {
    // Reset env vars before each test
    vi.resetModules()
    process.env = { ...originalEnv }
    // Remove any LLM-related env vars that might interfere
    delete process.env.OPENAI_COMPATIBLE_BASE_URL
    delete process.env.OPENAI_COMPATIBLE_API_TOKEN
    delete process.env.OPENAI_COMPATIBLE_TRANSLATE_MODEL
    delete process.env.OPENAI_COMPATIBLE_SUMMARIZE_MODEL
    delete process.env.OPENAI_COMPATIBLE_CONVERSATION_MODEL
    delete process.env.SUMMARIZE_MAX_TOKENS
  })

  afterEach(() => {
    process.env = originalEnv
    vi.restoreAllMocks()
  })

  it('should use defaults when no config or env vars provided', () => {
    const config = buildLLMConfig({})
    expect(config.baseUrl).toBe(DEFAULT_OPENAI_COMPATIBLE_CONFIG.baseUrl)
    expect(config.translateModel).toBe(DEFAULT_OPENAI_COMPATIBLE_CONFIG.translateModel)
    expect(config.summarizeModel).toBe(DEFAULT_OPENAI_COMPATIBLE_CONFIG.summarizeModel)
    expect(config.conversationModel).toBe(DEFAULT_OPENAI_COMPATIBLE_CONFIG.conversationModel)
  })

  it('should use env vars over config file values', () => {
    process.env.OPENAI_COMPATIBLE_BASE_URL = 'http://my-llm:1234'
    process.env.OPENAI_COMPATIBLE_API_TOKEN = 'test-token'
    process.env.OPENAI_COMPATIBLE_TRANSLATE_MODEL = 'my-translate-model'

    const config = buildLLMConfig({
      openai_compatible_base_url: 'http://from-config:5678',
      openai_compatible_translate_model: 'config-translate',
    })

    // Env var takes precedence
    expect(config.baseUrl).toBe('http://my-llm:1234')
    expect(config.apiToken).toBe('test-token')
    expect(config.translateModel).toBe('my-translate-model')
  })

  it('should use config file values when no env vars set', () => {
    const config = buildLLMConfig({
      openai_compatible_base_url: 'http://from-config:5678',
      openai_compatible_api_token: 'config-token',
      openai_compatible_translate_model: 'config-translate',
      openai_compatible_summarize_model: 'config-summarize',
      openai_compatible_conversation_model: 'config-conversation',
    })

    expect(config.baseUrl).toBe('http://from-config:5678')
    expect(config.apiToken).toBe('config-token')
    expect(config.translateModel).toBe('config-translate')
    expect(config.summarizeModel).toBe('config-summarize')
    expect(config.conversationModel).toBe('config-conversation')
  })

  it('should leave model names empty when not configured', () => {
    const config = buildLLMConfig({})
    expect(config.translateModel).toBe('')
    expect(config.summarizeModel).toBe('')
    expect(config.conversationModel).toBe('')
  })

  it('resolves the summary token budget from config/env, clamps, and defaults to 8192', () => {
    expect(buildLLMConfig({}).summarizeMaxTokens).toBe(8192)
    expect(buildLLMConfig({ summarize_max_tokens: '4096' }).summarizeMaxTokens).toBe(4096)
    expect(buildLLMConfig({ summarize_max_tokens: '   ' }).summarizeMaxTokens).toBe(8192)
    expect(buildLLMConfig({ summarize_max_tokens: 'not-a-number' }).summarizeMaxTokens).toBe(8192)
    expect(buildLLMConfig({ summarize_max_tokens: '10' }).summarizeMaxTokens).toBe(256)
    expect(buildLLMConfig({ summarize_max_tokens: '999999' }).summarizeMaxTokens).toBe(32768)

    process.env.SUMMARIZE_MAX_TOKENS = '2048'
    expect(buildLLMConfig({ summarize_max_tokens: '4096' }).summarizeMaxTokens).toBe(2048)
  })

  it('should fall back to default base URL when not configured', () => {
    const config = buildLLMConfig({})
    expect(config.baseUrl).toBe(DEFAULT_OPENAI_COMPATIBLE_CONFIG.baseUrl)
  })
})

// ---------------------------------------------------------------------------
// URL normalization
// ---------------------------------------------------------------------------

describe('LLMClient URL normalization', () => {
  // We test this indirectly through the chat method, capturing the fetch URL.

  const makeClient = (baseUrl: string) => {
    const config: LLMConfig = {
      baseUrl,
      translateModel: 'test-model',
      summarizeModel: 'test-model',
      conversationModel: 'test-model',
    }
    return new LLMClient(config)
  }

  const mockChatFetch = () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ choices: [{ message: { content: 'test' } }] }),
    })
    vi.stubGlobal('fetch', mockFetch)
    return mockFetch
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should strip trailing slash from base URL', async () => {
    const client = makeClient('http://localhost:8080/')
    const mockFetch = mockChatFetch()

    await client.chat('test-model', [{ role: 'user', content: 'hello' }])

    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:8080/v1/chat/completions',
      expect.any(Object)
    )
  })

  it('should strip /v1 suffix to prevent double /v1/v1', async () => {
    const client = makeClient('http://localhost:8080/v1')
    const mockFetch = mockChatFetch()

    await client.chat('test-model', [{ role: 'user', content: 'hello' }])

    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:8080/v1/chat/completions',
      expect.any(Object)
    )
  })

  it('should handle base URL without /v1', async () => {
    const client = makeClient('http://localhost:8080')
    const mockFetch = mockChatFetch()

    await client.chat('test-model', [{ role: 'user', content: 'hello' }])

    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:8080/v1/chat/completions',
      expect.any(Object)
    )
  })

  it('should handle base URL with /v1 and trailing slash', async () => {
    const client = makeClient('http://localhost:8080/v1/')
    const mockFetch = mockChatFetch()

    await client.chat('test-model', [{ role: 'user', content: 'hello' }])

    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:8080/v1/chat/completions',
      expect.any(Object)
    )
  })
})

// ---------------------------------------------------------------------------
// LLMClient - convenience methods
// ---------------------------------------------------------------------------

describe('LLMClient convenience methods', () => {
  it('should throw error when translate model is empty', async () => {
    const config: LLMConfig = {
      baseUrl: 'http://localhost:8080',
      translateModel: '', // empty
      summarizeModel: 'sum-model',
      conversationModel: 'conv-model',
    }
    const client = new LLMClient(config)

    await expect(client.translate([{ role: 'user', content: 'hello' }]))
      .rejects.toThrow('No translate model configured')
  })

  it('should throw error when summarize model is empty', async () => {
    const config: LLMConfig = {
      baseUrl: 'http://localhost:8080',
      translateModel: 'trans-model',
      summarizeModel: '', // empty
      conversationModel: 'conv-model',
    }
    const client = new LLMClient(config)

    await expect(client.summarize([{ role: 'user', content: 'hello' }]))
      .rejects.toThrow('No summarize model configured')
  })

  it('should throw error when conversation model is empty', async () => {
    const config: LLMConfig = {
      baseUrl: 'http://localhost:8080',
      translateModel: 'trans-model',
      summarizeModel: 'sum-model',
      conversationModel: '', // empty
    }
    const client = new LLMClient(config)

    await expect(client.converse([{ role: 'user', content: 'hello' }]))
      .rejects.toThrow('No conversation model configured')
  })
})

// ---------------------------------------------------------------------------
// Model preflight via /v1/models
// ---------------------------------------------------------------------------

describe('LLMClient.assertModelAvailable', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should fetch model list from /v1/models and pass for available model', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: [{ id: 'test-model' }, { id: 'other-model' }] }),
    })
    vi.stubGlobal('fetch', mockFetch)

    const client = new LLMClient({
      baseUrl: 'http://localhost:8080',
      translateModel: 'test-model',
      summarizeModel: 'test-model',
      conversationModel: 'test-model',
    })

    await expect(client.assertModelAvailable('test-model')).resolves.toBeUndefined()
    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:8080/v1/models',
      expect.any(Object)
    )
  })

  it('should throw ModelNotFoundError for missing model', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: [{ id: 'other-model' }] }),
    })
    vi.stubGlobal('fetch', mockFetch)

    const client = new LLMClient({
      baseUrl: 'http://localhost:8080',
      translateModel: 'test-model',
      summarizeModel: 'test-model',
      conversationModel: 'test-model',
    })

    await expect(client.assertModelAvailable('test-model')).rejects.toThrow(
      'not available on the configured server'
    )
  })

  it('should cache the model list (single fetch for repeated calls)', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: [{ id: 'test-model' }] }),
    })
    vi.stubGlobal('fetch', mockFetch)

    const client = new LLMClient({
      baseUrl: 'http://localhost:8080',
      translateModel: 'test-model',
      summarizeModel: 'test-model',
      conversationModel: 'test-model',
    })

    await client.assertModelAvailable('test-model')
    await client.assertModelAvailable('test-model')

    expect(mockFetch).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// Auth header + request body
// ---------------------------------------------------------------------------

describe('LLMClient auth header and request body', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should include Authorization header when API token is set', async () => {
    const config: LLMConfig = {
      baseUrl: 'http://localhost:8080',
      apiToken: 'my-secret-token',
      translateModel: 'test-model',
      summarizeModel: 'test-model',
      conversationModel: 'test-model',
    }
    const client = new LLMClient(config)

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ choices: [{ message: { content: 'response' } }] }),
    })
    vi.stubGlobal('fetch', mockFetch)

    await client.chat('test-model', [{ role: 'user', content: 'hello' }])

    const callArgs = mockFetch.mock.calls[0]
    const body = JSON.parse(callArgs[1].body)
    expect(body.model).toBe('test-model')
    expect(callArgs[1].headers.Authorization).toBe('Bearer my-secret-token')
  })

  it('should not include Authorization header when no API token', async () => {
    const config: LLMConfig = {
      baseUrl: 'http://localhost:8080',
      // No API token
      translateModel: 'test-model',
      summarizeModel: 'test-model',
      conversationModel: 'test-model',
    }
    const client = new LLMClient(config)

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ choices: [{ message: { content: 'response' } }] }),
    })
    vi.stubGlobal('fetch', mockFetch)

    await client.chat('test-model', [{ role: 'user', content: 'hello' }])

    const callArgs = mockFetch.mock.calls[0]
    expect(callArgs[1].headers.Authorization).toBeUndefined()
  })

  it('should pass optional parameters to the API', async () => {
    const config: LLMConfig = {
      baseUrl: 'http://localhost:8080',
      translateModel: 'test-model',
      summarizeModel: 'test-model',
      conversationModel: 'test-model',
    }
    const client = new LLMClient(config)

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ choices: [{ message: { content: 'response' } }] }),
    })
    vi.stubGlobal('fetch', mockFetch)

    await client.chat('test-model', [{ role: 'user', content: 'hello' }], {
      temperature: 0.7,
      topP: 0.9,
      numPredict: 100,
    })

    const callArgs = mockFetch.mock.calls[0]
    const body = JSON.parse(callArgs[1].body)
    expect(body.temperature).toBe(0.7)
    expect(body.top_p).toBe(0.9)
    expect(body.max_tokens).toBe(100)
    expect(body.stream).toBe(false)
  })

  it('summarize requests the long-form output budget (8192 tokens)', async () => {
    const client = new LLMClient({
      baseUrl: 'http://localhost:8080',
      translateModel: 'test-model',
      summarizeModel: 'sum-model',
      conversationModel: 'test-model',
    })
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ choices: [{ message: { content: 'summary' } }] }),
    })
    vi.stubGlobal('fetch', mockFetch)

    await client.summarize([{ role: 'user', content: 'long lecture transcript' }])

    const body = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(body.model).toBe('sum-model')
    expect(body.max_tokens).toBe(8192)
  })

  it('summarize honours a configured summary token budget and explicit overrides', async () => {
    const client = new LLMClient({
      baseUrl: 'http://localhost:8080',
      translateModel: 'test-model',
      summarizeModel: 'sum-model',
      conversationModel: 'test-model',
      summarizeMaxTokens: 4096,
    })
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ choices: [{ message: { content: 'summary' } }] }),
    })
    vi.stubGlobal('fetch', mockFetch)

    await client.summarize([{ role: 'user', content: 'long lecture' }])
    expect(JSON.parse(mockFetch.mock.calls[0][1].body).max_tokens).toBe(4096)

    // Explicit override (transcript correction) wins over the summary budget.
    await client.summarize([{ role: 'user', content: 'fix me' }], { numPredict: 2048 })
    expect(JSON.parse(mockFetch.mock.calls[1][1].body).max_tokens).toBe(2048)
  })

  it('should not include optional parameters when undefined', async () => {
    const config: LLMConfig = {
      baseUrl: 'http://localhost:8080',
      translateModel: 'test-model',
      summarizeModel: 'test-model',
      conversationModel: 'test-model',
    }
    const client = new LLMClient(config)

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ choices: [{ message: { content: 'response' } }] }),
    })
    vi.stubGlobal('fetch', mockFetch)

    await client.chat('test-model', [{ role: 'user', content: 'hello' }])

    const callArgs = mockFetch.mock.calls[0]
    const body = JSON.parse(callArgs[1].body)
    expect(body.temperature).toBeUndefined()
    expect(body.top_p).toBeUndefined()
    expect(body.max_tokens).toBeUndefined()
  })

  it('should throw descriptive error on API failure', async () => {
    const config: LLMConfig = {
      baseUrl: 'http://localhost:8080',
      translateModel: 'test-model',
      summarizeModel: 'test-model',
      conversationModel: 'test-model',
    }
    const client = new LLMClient(config)

    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: () => Promise.resolve('Unauthorized'),
    })
    vi.stubGlobal('fetch', mockFetch)

    await expect(client.chat('test-model', [{ role: 'user', content: 'hello' }]))
      .rejects.toThrow('OpenAI-compatible API error (401)')
  })
})
