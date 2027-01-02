// ---------------------------------------------------------------------------
// LLM Client - OpenAI-compatible chat completions (/v1/chat/completions)
// ---------------------------------------------------------------------------
// Single provider surface. Works against any server that implements the OpenAI
// chat-completions API: llama.cpp, LM Studio, vLLM, text-generation-webui,
// OpenRouter, and Ollama (which serves /v1/chat/completions + /v1/models
// natively on its own port — no separate "ollama" provider needed).
// ---------------------------------------------------------------------------

import {
  DEFAULT_OPENAI_COMPATIBLE_CONFIG,
  DEFAULT_SUMMARIZE_MAX_TOKENS,
  LLM_OPTIONS,
  resolveSummarizeMaxTokens,
} from './constants';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LLMConfig {
  baseUrl: string;
  apiToken?: string;

  // Model names per function
  translateModel: string;
  summarizeModel: string;
  conversationModel: string;
  /** Output token budget for summaries (default 8192, clamped). */
  summarizeMaxTokens?: number;
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMOptions {
  temperature?: number;
  topP?: number;
  numPredict?: number;
  stream?: boolean;
}

export interface LLMResponse {
  content: string;
}

export interface LLMStreamChunk {
  content: string;
  done: boolean;
}

// ---------------------------------------------------------------------------
// Model preflight
// ---------------------------------------------------------------------------

/**
 * A configured model is not available on the target server. Fail fast: some
 * servers (notably Ollama) attempt to PULL a missing model on first use, which
 * looks like an infinite hang rather than an error.
 */
export class ModelNotFoundError extends Error {
  /** HTTP-style status the API routes should surface this as. */
  statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'ModelNotFoundError';
  }
}

/**
 * Pure check: throws ModelNotFoundError when `model` is not in `available`.
 * Listed names can appear either bare (`deepseek-v4.1-flash:cloud`) or
 * with an owner prefix (`unsloth/qwen3.8:q4`), so both spellings match.
 */
export function assertModelAvailable(model: string, available: Iterable<string>): void {
  const names = new Set(available);
  if (names.has(model)) return;
  const short = model.includes('/') ? model.split('/').pop()! : model;
  const bare = new Set(Array.from(names, (n) => (n.includes('/') ? n.split('/').pop()! : n)));
  if (bare.has(short)) return;
  const list = Array.from(names).map((n) => `"${n}"`).join(', ') || '(none)';
  throw new ModelNotFoundError(
    `Model "${model}" is not available on the configured server. ` +
      `Load it on the server or point the setting at an existing model. ` +
      `Available: ${list}`
  );
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/**
 * OpenAI-compatible client. Uses the /v1/chat/completions and /v1/models
 * endpoints.
 */
export class LLMClient {
  private baseUrl: string;
  private apiToken?: string;
  private config: LLMConfig;
  private modelsCache: { at: number; names: Set<string> } | null = null;

  constructor(config: LLMConfig) {
    this.config = config;

    // Normalize: strip trailing slash, then a trailing /v1 — we add /v1 back
    // in request URLs, so a user-supplied "/v1" must not become "/v1/v1".
    let normalized = config.baseUrl.replace(/\/+$/, '');
    if (normalized.endsWith('/v1')) {
      normalized = normalized.slice(0, -3);
    }
    this.baseUrl = normalized;
    this.apiToken = config.apiToken;
  }

  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiToken) {
      headers['Authorization'] = `Bearer ${this.apiToken}`;
    }
    return headers;
  }

  /** Model ids currently known to the server (cached for 60s). */
  private async availableModels(): Promise<Set<string>> {
    if (this.modelsCache && Date.now() - this.modelsCache.at < 60_000) {
      return this.modelsCache.names;
    }

    const response = await fetch(`${this.baseUrl}/v1/models`, {
      method: 'GET',
      headers: this.getHeaders(),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      throw new Error(`Model listing failed (${response.status}): ${errorText}`);
    }

    const data = await response.json();
    // OpenAI shape is { data: [{ id }] }; some servers use { models: [{ id|name }] }.
    const raw: unknown[] = Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.models)
        ? data.models
        : [];
    const names = new Set(
      raw
        .map((m) => {
          const entry = m as { id?: unknown; name?: unknown };
          const value = typeof entry?.id === 'string' ? entry.id : entry?.name;
          return typeof value === 'string' ? value : null;
        })
        .filter((v): v is string => v !== null)
    );

    this.modelsCache = { at: Date.now(), names };
    return names;
  }

  /** Throws ModelNotFoundError when the model is missing on the server. */
  async assertModelAvailable(model: string): Promise<void> {
    assertModelAvailable(model, await this.availableModels());
  }

  private buildBody(
    model: string,
    messages: LLMMessage[],
    options: LLMOptions,
    stream: boolean,
  ): Record<string, unknown> {
    const body: Record<string, unknown> = { model, messages, stream };
    if (options.temperature !== undefined) body.temperature = options.temperature;
    if (options.topP !== undefined) body.top_p = options.topP;
    if (options.numPredict !== undefined) body.max_tokens = options.numPredict;
    return body;
  }

  /**
   * Send a chat request and get a complete response
   */
  async chat(
    model: string,
    messages: LLMMessage[],
    options: LLMOptions = {},
  ): Promise<LLMResponse> {
    const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(this.buildBody(model, messages, options, false)),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      throw new Error(`OpenAI-compatible API error (${response.status}): ${errorText}`);
    }

    const data = await response.json();
    const content = data.choices?.[0]?.message?.content ?? '';
    return { content };
  }

  /**
   * Send a chat request and stream the response
   */
  async *chatStream(
    model: string,
    messages: LLMMessage[],
    options: LLMOptions = {},
  ): AsyncGenerator<LLMStreamChunk> {
    const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(this.buildBody(model, messages, options, true)),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      throw new Error(`OpenAI-compatible API error (${response.status}): ${errorText}`);
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error('No response body');

    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data: ')) continue;

        const data = trimmed.slice(6);
        if (data === '[DONE]') {
          yield { content: '', done: true };
          return;
        }

        try {
          const parsed = JSON.parse(data);
          const delta = parsed.choices?.[0]?.delta?.content ?? '';
          if (delta) {
            yield { content: delta, done: false };
          }
          // Check for finish_reason
          if (parsed.choices?.[0]?.finish_reason === 'stop') {
            yield { content: '', done: true };
            return;
          }
        } catch {
          // Skip unparseable lines
        }
      }
    }

    yield { content: '', done: true };
  }

  /**
   * Convenience: translate using the configured translate model
   */
  async translate(messages: LLMMessage[]): Promise<LLMResponse> {
    if (!this.config.translateModel) {
      throw new Error('No translate model configured (set openai_compatible_translate_model)');
    }
    return this.chat(this.config.translateModel, messages, {
      temperature: LLM_OPTIONS.temperature,
      topP: LLM_OPTIONS.topP,
      numPredict: LLM_OPTIONS.numPredict,
    });
  }

  /**
   * Convenience: translate with streaming
   */
  async *translateStream(messages: LLMMessage[]): AsyncGenerator<LLMStreamChunk> {
    if (!this.config.translateModel) {
      throw new Error('No translate model configured (set openai_compatible_translate_model)');
    }
    yield* this.chatStream(this.config.translateModel, messages, {
      temperature: LLM_OPTIONS.temperature,
      topP: LLM_OPTIONS.topP,
      numPredict: LLM_OPTIONS.numPredict,
    });
  }

  /**
   * Convenience: summarize using the configured summarize model.
   * `options` can override the sampling/output budget (e.g. transcript
   * correction keeps the smaller 2048 budget).
   */
  async summarize(messages: LLMMessage[], options: LLMOptions = {}): Promise<LLMResponse> {
    if (!this.config.summarizeModel) {
      throw new Error('No summarize model configured (set openai_compatible_summarize_model)');
    }
    return this.chat(this.config.summarizeModel, messages, {
      temperature: LLM_OPTIONS.temperature,
      topP: LLM_OPTIONS.topP,
      numPredict: this.config.summarizeMaxTokens ?? DEFAULT_SUMMARIZE_MAX_TOKENS,
      ...options,
    });
  }

  /**
   * Convenience: conversation using the configured conversation model
   */
  async converse(messages: LLMMessage[]): Promise<LLMResponse> {
    if (!this.config.conversationModel) {
      throw new Error('No conversation model configured (set openai_compatible_conversation_model)');
    }
    return this.chat(this.config.conversationModel, messages, {
      temperature: 0.7,
      topP: LLM_OPTIONS.topP,
      numPredict: LLM_OPTIONS.numPredict,
    });
  }
}

// ---------------------------------------------------------------------------
// Config loading helper
// ---------------------------------------------------------------------------

type RawAppConfig = {
  openai_compatible_base_url?: string;
  openai_compatible_api_token?: string;
  openai_compatible_translate_model?: string;
  openai_compatible_summarize_model?: string;
  openai_compatible_conversation_model?: string;
  summarize_max_tokens?: string | number;
};

/**
 * Build an LLMConfig from raw config + env vars
 * Follows the same precedence: env var > config file > defaults
 */
export function buildLLMConfig(raw: RawAppConfig): LLMConfig {
  return {
    baseUrl:
      process.env.OPENAI_COMPATIBLE_BASE_URL ??
      raw.openai_compatible_base_url ??
      DEFAULT_OPENAI_COMPATIBLE_CONFIG.baseUrl,
    apiToken:
      process.env.OPENAI_COMPATIBLE_API_TOKEN ??
      raw.openai_compatible_api_token ??
      undefined,

    translateModel:
      process.env.OPENAI_COMPATIBLE_TRANSLATE_MODEL ??
      raw.openai_compatible_translate_model ??
      DEFAULT_OPENAI_COMPATIBLE_CONFIG.translateModel,

    summarizeModel:
      process.env.OPENAI_COMPATIBLE_SUMMARIZE_MODEL ??
      raw.openai_compatible_summarize_model ??
      DEFAULT_OPENAI_COMPATIBLE_CONFIG.summarizeModel,

    conversationModel:
      process.env.OPENAI_COMPATIBLE_CONVERSATION_MODEL ??
      raw.openai_compatible_conversation_model ??
      DEFAULT_OPENAI_COMPATIBLE_CONFIG.conversationModel,

    // Summary output budget: env override > config file > built-in 8192.
    summarizeMaxTokens: resolveSummarizeMaxTokens(
      process.env.SUMMARIZE_MAX_TOKENS?.trim()
        ? process.env.SUMMARIZE_MAX_TOKENS
        : raw.summarize_max_tokens,
    ),
  };
}
