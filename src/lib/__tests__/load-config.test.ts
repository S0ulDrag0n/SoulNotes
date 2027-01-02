// Tests for the shared config loader: YAML line-parsing, the new neutral
// stt_*/tts_* key set, config.local.yml merging, and the labelled
// DEPRECATED-SPEACHES-COMPAT shim (read-side aliases + warn-once).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// ---------------------------------------------------------------------------
// fs mock: loadConfig reads config.yml / config.local.yml from disk.
// Tests script the file table via setFiles(); no real fs is touched.
// ---------------------------------------------------------------------------
let files: Record<string, string> = {}

// The mock factory runs at import time — it must only touch `files` inside
// closures (called during tests, after assignment), never eagerly.
vi.mock('fs', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('fs')
  const existsSync = (p: string) => String(p) in files
  const readFileSync = (p: string) => {
    const key = String(p)
    if (!(key in files)) throw new Error(`ENOENT: ${key}`)
    return files[key]
  }
  const actualDefault = (actual.default ?? {}) as Record<string, unknown>
  return {
    ...actual,
    existsSync,
    readFileSync,
    default: { ...actualDefault, existsSync, readFileSync },
  }
})

vi.mock('path', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('path')
  // Deterministic join for tests: join(cwd, name) → 'name' (last segment
  // only) so the mocked file table can be keyed by filename.
  const join = (...parts: unknown[]) =>
    String(parts[parts.length - 1] ?? '').replace(/^.*[\\/]/, '')
  const actualDefault = (actual.default ?? {}) as Record<string, unknown>
  return { ...actual, join, default: { ...actualDefault, join } }
})

// Import AFTER vi.mock hoisting (vitest hoists vi.mock anyway).
import { loadConfig, __resetDeprecatedKeyWarning } from '../load-config'
import { applyDeprecatedKeyMap, DEPRECATED_KEY_MAP } from '../deprecated-audio-config'

function configPathOf(filename: string): string {
  // CONFIG_PATHS.primary is 'config.yml' relative to cwd — join mock maps it
  // to 'config.yml' directly.
  return filename
}

describe('loadConfig (new neutral key set)', () => {
  beforeEach(() => {
    files = {}
    __resetDeprecatedKeyWarning()
  })

  it('parses the stt_*/tts_* keys of the audio.cpp era', () => {
    files[configPathOf('config.yml')] = `
stt_backend: "audio-cpp"
stt_base_url: "http://10.61.46.95:10109"
stt_transcribe_model: "nemotron-asr-stream"
stt_transcribe_language: "zh-CN"
stt_api_token: "sekret"
tts_model: "breeze-tts2"
tts_voice: "alloy"
tts_base_url: "http://tts-only:10109"
`
    const config = loadConfig()
    expect(config.stt_backend).toBe('audio-cpp')
    expect(config.stt_base_url).toBe('http://10.61.46.95:10109')
    expect(config.stt_transcribe_model).toBe('nemotron-asr-stream')
    expect(config.stt_transcribe_language).toBe('zh-CN')
    expect(config.stt_api_token).toBe('sekret')
    expect(config.tts_model).toBe('breeze-tts2')
    expect(config.tts_voice).toBe('alloy')
    expect(config.tts_base_url).toBe('http://tts-only:10109')
  })

  it('keeps the fallback-posture keys parseable (contention posture)', () => {
    files[configPathOf('config.yml')] = `
stt_fallback_backend: "audio-cpp"
stt_fallback_base_url: "http://second-host:10109"
stt_fallback_model: "nemotron-asr-stream"
stt_fallback_on_gpu_failure: true
stt_degraded_ui_banner: true
`
    const config = loadConfig()
    expect(config.stt_fallback_backend).toBe('audio-cpp')
    expect(config.stt_fallback_base_url).toBe('http://second-host:10109')
    expect(config.stt_fallback_model).toBe('nemotron-asr-stream')
    expect(config.stt_fallback_on_gpu_failure).toBe('true')
    expect(config.stt_degraded_ui_banner).toBe('true')
  })

  it('null/~ values stay unset (optional token/base overrides)', () => {
    files[configPathOf('config.yml')] = `
stt_api_token: null
tts_base_url: ~
stt_base_url: "http://audio:10109"
`
    const config = loadConfig()
    expect(config.stt_api_token).toBeUndefined()
    expect(config.tts_base_url).toBeUndefined()
    expect(config.stt_base_url).toBe('http://audio:10109')
  })

  it('config.local.yml overrides merge over the committed config', () => {
    files[configPathOf('config.yml')] = `stt_base_url: "http://committed:10109"`
    files[configPathOf('config.local.yml')] = `stt_base_url: "http://machine-local:10109"`
    const config = loadConfig()
    expect(config.stt_base_url).toBe('http://machine-local:10109')
  })

  it('parses summarize_max_tokens and lets config.local.yml override it', () => {
    files[configPathOf('config.yml')] = `summarize_max_tokens: 8192   # default`
    expect(loadConfig().summarize_max_tokens).toBe('8192')

    files[configPathOf('config.local.yml')] = `summarize_max_tokens: 4096`
    expect(loadConfig().summarize_max_tokens).toBe('4096')
  })

  it('unknown keys are ignored, known ones survive', () => {
    files[configPathOf('config.yml')] = `
stt_base_url: "http://audio:10109"
some_future_key: "whatever"
`
    const config = loadConfig()
    expect(config.stt_base_url).toBe('http://audio:10109')
    expect('some_future_key' in config).toBe(false)
  })

  it('strips the inline documentation comments the committed example ships', () => {
    // These lines are copied verbatim from config.example.yml: documenting a
    // value on its own line is the house style, so the loader must not fold the
    // comment into the pin (that used to produce a "mysteriously" 400-ing model).
    files[configPathOf('config.yml')] = `
stt_transcribe_language: "zh-CN"
tts_voice: "alloy"                   # GET /v1/audio/voices enumerates the rest
stt_fallback_model: "nemotron-asr-stream"  # fallback endpoint's model pin
stt_degraded_ui_banner: true         # capture panel banner while degraded / on fallback
stt_live_ws_url: null                # only needed if web is served elsewhere
`
    const config = loadConfig()
    expect(config.stt_transcribe_language).toBe('zh-CN')
    expect(config.tts_voice).toBe('alloy')
    expect(config.stt_fallback_model).toBe('nemotron-asr-stream')
    expect(config.stt_degraded_ui_banner).toBe('true')
    expect(config.stt_live_ws_url).toBeUndefined()
  })

  it('keeps a # that is part of the value (quoted, or unquoted without a space)', () => {
    files[configPathOf('config.yml')] = `
stt_api_token: "tok#en"   # bearer token
stt_base_url: http://host:10109/#anchor
tts_voice: al#loy
`
    const config = loadConfig()
    expect(config.stt_api_token).toBe('tok#en')
    expect(config.stt_base_url).toBe('http://host:10109/#anchor')
    expect(config.tts_voice).toBe('al#loy')
  })

  it('treats a value that is only a comment as unset', () => {
    files[configPathOf('config.yml')] = `
stt_api_token: # set this when the audio server grows bearer auth
stt_base_url: "http://audio:10109"
`
    const config = loadConfig()
    expect(config.stt_api_token).toBeUndefined()
    expect(config.stt_base_url).toBe('http://audio:10109')
  })

  it('strips inline comments in the config.local.yml override layer too', () => {
    files[configPathOf('config.yml')] = `tts_voice: "alloy"   # default voice`
    files[configPathOf('config.local.yml')] = `tts_voice: 'shimmer'   # this machine's voice`
    expect(loadConfig().tts_voice).toBe('shimmer')
  })

  it('returns {} when no config file exists', () => {
    expect(loadConfig()).toEqual({})
  })
})

// ---------------------------------------------------------------------------
// DEPRECATED-SPEACHES-COMPAT shim (§5.1) — the ONLY allowed legacy residue.
// The 'speaches' spellings below live inside this labelled test block, which
// the no-speaches gate test exempts by path.
// ---------------------------------------------------------------------------
describe('DEPRECATED-SPEACHES-COMPAT — deprecated-key mapping shim', () => {
  beforeEach(() => {
    files = {}
    __resetDeprecatedKeyWarning()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('maps legacy keys onto new keys when the new key is absent (and warns once, naming the value)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    files[configPathOf('config.yml')] = `
speaches_base_url: http://dead-server:10300
speaches_transcribe_model: faster-whisper-large-v3
speaches_transcribe_language: en
`
    const config = loadConfig()
    expect(config.stt_base_url).toBe('http://dead-server:10300')
    expect(config.stt_transcribe_model).toBe('faster-whisper-large-v3')
    expect(config.stt_transcribe_language).toBe('en')
    // Legacy keys are consumed, never re-emitted.
    expect('speaches_base_url' in config).toBe(false)
    expect('speaches_transcribe_model' in config).toBe(false)
    // Warn-once naming the stale value (an operator sees the dead origin).
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('http://dead-server:10300')
    expect(warn.mock.calls[0][0]).toContain('2027-06')
  })

  it('new keys win when both spellings are present (no silent downgrade)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    files[configPathOf('config.yml')] = `
speaches_base_url: http://dead:10300
stt_base_url: http://audiocpp:10109
`
    const config = loadConfig()
    expect(config.stt_base_url).toBe('http://audiocpp:10109')
    expect('speaches_base_url' in config).toBe(false)
    // Nothing was actually mapped → no warning fires.
    expect(warn).not.toHaveBeenCalled()
  })

  it('config.local.yml legacy keys also map (local override layer)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    files[configPathOf('config.yml')] = `openai_compatible_base_url: http://llm:8080`
    files[configPathOf('config.local.yml')] = `speaches_base_url: http://local-legacy:10300`
    const config = loadConfig()
    expect(config.stt_base_url).toBe('http://local-legacy:10300')
  })

  it('applyDeprecatedKeyMap is a pure read-side transform on a plain object', () => {
    __resetDeprecatedKeyWarning()
    const config: Record<string, string | undefined> = {
      speaches_transcribe_model: 'legacy-model',
      stt_transcribe_model: 'new-model',
    }
    applyDeprecatedKeyMap(config)
    expect(config.stt_transcribe_model).toBe('new-model')
    expect('speaches_transcribe_model' in config).toBe(false)
    expect(Object.keys(DEPRECATED_KEY_MAP)).toHaveLength(3)
  })
})

// ---------------------------------------------------------------------------
// Pure parsing-logic unit (the exact loops loadConfig runs) — kept for the
// generic YAML-line handling (quotes, nulls, comments, multi-line markers).
// ---------------------------------------------------------------------------
describe('parseYamlConfig (loadConfig parsing logic)', () => {
  function parseYamlConfig(yaml: string): Record<string, string> {
    const config: Record<string, string> = {}
    const lines = yaml.split('\n')

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue

      const colonIndex = trimmed.indexOf(':')
      if (colonIndex === -1) continue

      const key = trimmed.slice(0, colonIndex).trim()
      let value = trimmed.slice(colonIndex + 1).trim()

      if ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }

      if (value === 'null' || value === '~') continue
      if (value.startsWith('|')) continue

      config[key] = value
    }

    return config
  }

  it('should parse basic key-value pairs', () => {
    const yaml = `openai_compatible_base_url: http://my-llm:8080
openai_compatible_api_token: my-token
openai_compatible_translate_model: llama3
`
    const config = parseYamlConfig(yaml)

    expect(config['openai_compatible_base_url']).toBe('http://my-llm:8080')
    expect(config['openai_compatible_api_token']).toBe('my-token')
    expect(config['openai_compatible_translate_model']).toBe('llama3')
  })

  it('should handle quoted values', () => {
    const yaml = `openai_compatible_base_url: "http://localhost:8080"
openai_compatible_api_token: 'my-secret-token'
`
    const config = parseYamlConfig(yaml)

    expect(config['openai_compatible_base_url']).toBe('http://localhost:8080')
    expect(config['openai_compatible_api_token']).toBe('my-secret-token')
  })

  it('should skip null and tilde values', () => {
    const yaml = `openai_compatible_api_token: null
openai_compatible_base_url: ~
openai_compatible_translate_model: llama3
`
    const config = parseYamlConfig(yaml)

    expect(config['openai_compatible_api_token']).toBeUndefined()
    expect(config['openai_compatible_base_url']).toBeUndefined()
    expect(config['openai_compatible_translate_model']).toBe('llama3')
  })

  it('should skip comments and empty lines', () => {
    const yaml = `# This is a comment
openai_compatible_base_url: http://localhost:8080

# Another comment
openai_compatible_translate_model: llama3
`
    const config = parseYamlConfig(yaml)

    expect(Object.keys(config)).toHaveLength(2)
    expect(config['openai_compatible_base_url']).toBe('http://localhost:8080')
    expect(config['openai_compatible_translate_model']).toBe('llama3')
  })

  it('should skip multi-line string indicators', () => {
    const yaml = `translate_prompt: |
  This is a multi-line
  prompt that should be skipped
openai_compatible_base_url: http://localhost:8080
`
    const config = parseYamlConfig(yaml)

    expect(config['translate_prompt']).toBeUndefined()
    expect(config['openai_compatible_base_url']).toBe('http://localhost:8080')
  })

  it('should parse all known config keys (audio.cpp era)', () => {
    const yaml = `openai_compatible_base_url: http://localhost:8080
openai_compatible_api_token: oc-token
openai_compatible_translate_model: my-model
openai_compatible_summarize_model: my-model
openai_compatible_conversation_model: my-model
stt_base_url: http://10.61.46.95:10109
stt_transcribe_model: nemotron-asr-stream
stt_transcribe_language: zh-CN
tts_model: breeze-tts2
tts_voice: alloy
`
    const config = parseYamlConfig(yaml)

    expect(config['openai_compatible_base_url']).toBe('http://localhost:8080')
    expect(config['openai_compatible_api_token']).toBe('oc-token')
    expect(config['openai_compatible_translate_model']).toBe('my-model')
    expect(config['stt_base_url']).toBe('http://10.61.46.95:10109')
    expect(config['stt_transcribe_language']).toBe('zh-CN')
    expect(config['tts_model']).toBe('breeze-tts2')
  })

  it('should handle empty input', () => {
    const config = parseYamlConfig('')
    expect(Object.keys(config)).toHaveLength(0)
  })
})
