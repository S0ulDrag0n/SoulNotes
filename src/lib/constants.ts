// ---------------------------------------------------------------------------
// Language & Locale Constants
// ---------------------------------------------------------------------------

/** Supported languages for speech recognition and translation */
export const SUPPORTED_LANGUAGES = [
  { code: 'zh', label: 'Chinese', variants: ['simplified', 'traditional'] as const },
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'it', label: 'Italian' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'ar', label: 'Arabic' },
  { code: 'ru', label: 'Russian' },
  { code: 'nl', label: 'Dutch' },
  { code: 'pl', label: 'Polish' },
  { code: 'tr', label: 'Turkish' },
  { code: 'vi', label: 'Vietnamese' },
  { code: 'th', label: 'Thai' },
  { code: 'id', label: 'Indonesian' },
  { code: 'ms', label: 'Malay' },
  { code: 'hi', label: 'Hindi' },
] as const;

/** Supported translation target languages with display labels */
export const TRANSLATION_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'it', label: 'Italian' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh-simplified', label: 'Chinese (Simplified)' },
  { code: 'zh-traditional', label: 'Chinese (Traditional)' },
  { code: 'ar', label: 'Arabic' },
  { code: 'ru', label: 'Russian' },
  { code: 'nl', label: 'Dutch' },
  { code: 'pl', label: 'Polish' },
  { code: 'tr', label: 'Turkish' },
  { code: 'vi', label: 'Vietnamese' },
  { code: 'th', label: 'Thai' },
  { code: 'id', label: 'Indonesian' },
  { code: 'hi', label: 'Hindi' },
] as const;

/** Chinese script variants */
export const CHINESE_VARIANTS = {
  SIMPLIFIED: 'simplified',
  TRADITIONAL: 'traditional',
} as const;

export type ChineseVariant = typeof CHINESE_VARIANTS[keyof typeof CHINESE_VARIANTS];

/**
 * Store (language, variant) → the full-locale form the STT server accepts.
 *
 * The audio.cpp server validates `language` against a locale table: bare
 * `zh` and the internal `zh-simplified`/`zh-traditional` forms are rejected
 * outright (500 "unsupported language prompt"), while `zh-CN`/`zh-TW` pass
 * (verified against the live server 2026-12-13). The Source Language
 * dropdown, the capture hook and translation all speak THIS one form; the
 * store keeps the (zh, variant) pair so the two Chinese options stay
 * separate menu entries.
 */
export function toSourceLocale(sourceLanguage: string, chineseVariant: string): string {
  if (sourceLanguage !== 'zh') return sourceLanguage;
  return chineseVariant === CHINESE_VARIANTS.SIMPLIFIED ? 'zh-CN' : 'zh-TW';
}

/** Inverse: a locale from config/env → the store's (language, variant) pair. */
export function fromSourceLocale(raw: string): { language: string; chineseVariant?: ChineseVariant } {
  const norm = String(raw).trim();
  if (/^zh-(CN|SG|HANS|HANS-CN)$/i.test(norm)) {
    return { language: 'zh', chineseVariant: CHINESE_VARIANTS.SIMPLIFIED };
  }
  if (/^zh-(TW|HK|MO|HANT|HANT-TW|HANT-HK)$/i.test(norm)) {
    return { language: 'zh', chineseVariant: CHINESE_VARIANTS.TRADITIONAL };
  }
  if (/^zh$/i.test(norm)) return { language: 'zh' };
  return { language: norm };
}

/**
 * Conversation-mode practice language → audio.cpp STT prompt code.
 *
 * ScenarioSelector speaks bare ISO codes ('es', 'ja', 'zh'), but the
 * nemotron_asr server table is neither bare- nor region-only: it was
 * measured probe-by-probe on the live server (stt-live-smoke --direct,
 * 2026-12-14) because BOTH wrong shapes fail SILENTLY (200 + empty
 * transcript — bare 'zh' even after the 500 era):
 *   PASS: en, it, es (bare), fr-FR, pt-BR, zh-CN/zh-TW, en-GB
 *   SILENT: es-ES, de, de-DE (even with real German speech — this server
 *           build is older than the full Nemotron prompt table), bare zh
 *   UNVERIFIABLE here (breeze TTS only speaks zh/en): ja-JP, ko-KR, ar-SA —
 *           use the docs-canonical region form (audio.cpp --language
 *           examples are en-US/da-DK style).
 * `auto` is NOT the fallback for known languages: it mistranscribed French
 * speech as Cyrillic transliteration. Unknown codes get '' (server auto).
 */
const STT_PROMPT_CODES: Record<string, string> = {
  en: 'en',
  es: 'es',
  it: 'it',
  fr: 'fr-FR',
  pt: 'pt-BR',
  zh: 'zh-CN',
  de: 'de-DE',
  ja: 'ja-JP',
  ko: 'ko-KR',
  ar: 'ar-SA',
};

export function toSttLocale(code: string): string {
  if (!code) return '';
  const mapped = STT_PROMPT_CODES[code.toLowerCase()];
  if (mapped) return mapped;
  if (code.includes('-')) return code; // already a region form (zh-TW…)
  return ''; // unknown bare code → server auto-detect beats a silent pin
}

/**
 * Capture locale → translation-target code form.
 *
 * Capture speaks STT-server locales (`zh-CN`/`zh-TW`); the Translation panel
 * targets (and LANGUAGE_LABELS) speak the store variant codes
 * (`zh-simplified`/`zh-traditional`). The same-language comparison in
 * page.tsx needs this — raw string comparison let `zh-CN` vs `zh-simplified`
 * slip through as "different" and fire a pointless Chinese→Chinese LLM call
 * (2026-12-13 follow-up to the English-default change).
 */
export function toTargetForm(sourceLocale: string): string {
  if (/^zh-(CN|SG|HANS|HANS-CN)$/i.test(sourceLocale)) return 'zh-simplified';
  if (/^zh-(TW|HK|MO|HANT|HANT-TW|HANT-HK)$/i.test(sourceLocale)) return 'zh-traditional';
  return sourceLocale;
}

/**
 * Language pair for the select-text popup, based on WHERE the selection was
 * made. Text in the Transcript/Conversation panels is in the capture
 * (source) language, so it translates source→target as usual. Text in the
 * Translation panel is already in the TARGET language — selecting it means
 * "what did this say originally", so the pair flips (2026-12-13: the popup
 * reused the same-direction pair and Spanish→Spanish-echoed selections).
 */
export function selectionTranslationPair(
  origin: 'transcript' | 'translation' | 'conversation',
  sourceLanguage: string,
  targetLanguage: string,
): { from: string; to: string } {
  return origin === 'translation'
    ? { from: targetLanguage, to: sourceLanguage }
    : { from: sourceLanguage, to: targetLanguage };
}

/** Default language settings — capture starts on English (operator call
 * 2026-12-13); Chinese stays one dropdown pick away and config.yml can pin
 * any locale (it is normalized via fromSourceLocale). */
export const DEFAULT_LANGUAGE_SETTINGS = {
  realtime: 'en',
  chineseVariant: CHINESE_VARIANTS.TRADITIONAL as ChineseVariant,
  target: 'en',
} as const;

// ---------------------------------------------------------------------------
// API Configuration Defaults
// ---------------------------------------------------------------------------

/** Default configuration for realtime transcription service (audio.cpp server). */
export const DEFAULT_REALTIME_CONFIG = {
  baseUrl: 'http://10.61.46.95:10109',
  transcribeModel: 'nemotron-asr-stream',
  // Phase-0 probe: the batch endpoint REJECTS bare `zh` (500 "unsupported
  // language prompt") but accepts `zh-CN`; empty/`auto` = server auto-detect.
  // Default pin is English (2026-12-13); config.yml `stt_transcribe_language`
  // overrides for any full locale.
  defaultLanguage: 'en',
} as const;

/** Default STT model pin for the optional fallback endpoint (a second audio.cpp instance). */
export const DEFAULT_STT_FALLBACK_MODEL = 'nemotron-asr-stream';

/** Default TTS configuration (audio.cpp /v1/audio/speech — verified Phase 0). */
export const DEFAULT_TTS_CONFIG = {
  model: 'breeze-tts2',
  voice: 'alloy',
} as const;

/**
 * Static TTS voice fallback used by /api/tts/voices when the server cannot
 * be enumerated (GET /v1/audio/voices). Keeps the UI never-empty.
 */
export const STATIC_TTS_VOICES = [
  'demo_1_man',
  'demo_2_man',
  'demo_3_woman',
  'demo_4_woman',
] as const;

/**
 * Default configuration for the LLM service.
 *
 * Single provider: any server implementing the OpenAI /v1/chat/completions
 * API — llama.cpp, LM Studio, vLLM, text-generation-webui, and Ollama
 * (which serves the OpenAI surface natively on its own port).
 */
export const DEFAULT_OPENAI_COMPATIBLE_CONFIG = {
  baseUrl: 'http://127.0.0.1:8080',
  translateModel: '',
  summarizeModel: '',
  conversationModel: '',
} as const;

/** Sampling options for chat completions */
export const LLM_OPTIONS = {
  temperature: 0.3,
  numPredict: 2048,
  topP: 0.9,
} as const;

/**
 * Output budget for summaries. The comprehensive summary prompt easily runs
 * past 2048 tokens on a 30-minute lecture, and the server was stopping the
 * reply mid-sentence at that old cap. Overridable via `summarize_max_tokens`
 * in config.yml, `SUMMARIZE_MAX_TOKENS` env, or desktop Settings. Kept
 * separate from translate/chat so only summaries get the larger budget.
 */
export const DEFAULT_SUMMARIZE_MAX_TOKENS = 8192;
export const MIN_SUMMARIZE_MAX_TOKENS = 256;
export const MAX_SUMMARIZE_MAX_TOKENS = 32768;

/** Parse/clamp a summary token budget (invalid or missing → default). */
export function resolveSummarizeMaxTokens(value: unknown): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_SUMMARIZE_MAX_TOKENS;
  return Math.min(
    MAX_SUMMARIZE_MAX_TOKENS,
    Math.max(MIN_SUMMARIZE_MAX_TOKENS, Math.floor(parsed)),
  );
}

/** API routes */
export const API_ROUTES = {
  config: '/api/config',
  translate: '/api/translate',
  summarize: '/api/summarize',
  transcriptCorrect: '/api/transcript-correct',
  sessionChat: '/api/session-chat',
  sttHealth: '/api/stt/health',
  /** Web relay to audio.cpp batch transcription (D2: web never calls the origin). */
  sttTranscribe: '/api/stt/transcribe',
  /**
   * Web duplex bridge to audio.cpp `/live` (Phase 5): JSON actions in, SSE
   * deltas out — see src/lib/stt/live-relay.ts and live-http.ts.
   */
  sttLive: '/api/stt/live',
  /** Web relay to audio.cpp speech synthesis. */
  tts: '/api/tts',
  /** Web relay enumerating speech voices. */
  ttsVoices: '/api/tts/voices',
} as const;

// ---------------------------------------------------------------------------
// Audio Processing Constants
// ---------------------------------------------------------------------------

/** Audio processing defaults */
export const AUDIO_DEFAULTS = {
  sampleRate: 16000,
  channels: 1,
  bitDepth: 16,
  // Chunk size for streaming (in bytes)
  chunkSize: 4096,
  // Buffer size for Web Audio API
  bufferSize: 4096,
} as const;

/** Realtime transcription audio settings */
export const REALTIME_AUDIO = {
  /**
   * 24kHz PCM16 — the capture-pipeline convention. Every stage (worklet
   * capture, Tauri cpal chunks, the seam's append frames, VAD input for the
   * transcript path) carries 24kHz; provider adapters resample INTERNALLY at
   * their own boundary (audio.cpp's batch adapter downsamples 24→16 once
   * when building the utterance WAV). Do NOT change this to 16kHz: the
   * capture plumbing and batcher would disagree about the frame dialect.
   */
  sampleRate: 24000,
  processorBufferSize: 4096,
  /**
   * Audio is coalesced to ~this many samples before hitting the wire. The
   * AudioWorklet quantum produces 128-sample (5.3ms) frames; the legacy
   * realtime backend stalled on that cadence (live-verified 2026-11-29 —
   * zero completed events in 38s at 5.3ms pacing vs ~1.5s at 100ms), and
   * for the batch adapter it simply amortizes base64 encode cost. 2400
   * samples = 100ms.
   */
  sendBatchSamples: 2400,
} as const;

/** WebSocket connection settings */
export const WEBSOCKET_CONFIG = {
  // Reconnection attempts
  maxRetries: 3,
  // Retry delay in ms
  retryDelay: 1000,
  // Longest gap between reconnect attempts (ms) — after maxRetries the
  // capture pipeline stays in a degraded state and keeps probing at this
  // pace instead of silently killing live capture.
  maxRetryDelay: 15000,
  // Connection timeout in ms
  connectionTimeout: 10000,
  // Ping interval in ms
  pingInterval: 30000,
} as const;

/** Silence-gated auto-reset configuration */
export const SILENCE_RESET = {
  /** Minimum silence duration before auto-reset is considered (ms) */
  minSilenceMs: 3000,
  /** Maximum time before forcing a reset even during speech (ms) — safety valve */
  maxSessionMs: 10 * 60 * 1000, // 10 minutes
} as const;

// ---------------------------------------------------------------------------
// UI Constants
// ---------------------------------------------------------------------------

/** Theme values */
export const THEME = {
  DARK: 'dark',
  LIGHT: 'light',
} as const;

export type ThemeValue = typeof THEME[keyof typeof THEME];

/** Animation durations (ms) */
export const ANIMATION = {
  fast: 150,
  normal: 300,
  slow: 500,
} as const;

/** Local storage keys */
export const STORAGE_KEYS = {
  audioDeviceId: 'soulnotes-audio-device-id',
  theme: 'theme',
} as const;

// ---------------------------------------------------------------------------
// Text Processing Constants
// ---------------------------------------------------------------------------

/** Text chunking configuration */
export const TEXT_CHUNKING = {
  maxChunkSize: 1000,
  overlap: 100,
} as const;

/** Debounce delays (ms) */
export const DEBOUNCE_DELAY = {
  translation: 300,
  summarization: 500,
} as const;

// ---------------------------------------------------------------------------
// Prompt Templates
// ---------------------------------------------------------------------------

/** Language labels for prompts */
export const LANGUAGE_LABELS: Record<string, string> = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  ja: 'Japanese',
  ko: 'Korean',
  ar: 'Arabic',
  zh: 'Chinese',
  'zh-simplified': 'Simplified Chinese',
  'zh-traditional': 'Traditional Chinese',
  // Capture feeds the STT-server locale form as translation source (page
  // passes selectedLanguage); without these keys the prompt would say
  // "from zh-CN" instead of the proper label.
  'zh-CN': 'Simplified Chinese',
  'zh-TW': 'Traditional Chinese',
} as const;

/** Default translation prompt template */
export const DEFAULT_TRANSLATE_PROMPT =
  `You are a professional translator. Translate the following text from {source_language} to {target_language}.

## TRANSLATION GUIDELINES

### Accuracy
- Translate meaning and intent, not just words
- Preserve the original tone (formal, casual, technical, etc.)
- Maintain speaker attribution if present (e.g., "John:", "Speaker 1:")

### Technical Terms
- Keep domain-specific technical terms in their original form if commonly used
- Provide brief context in parentheses for unfamiliar terms: "term (context)"
- Preserve acronyms unless there's a well-known translation

### Structure
- Maintain original paragraph breaks and formatting
- Preserve bullet points, numbering, and indentation
- Keep timestamps or time references in original format

### Idioms & Cultural Context
- Translate idioms to their closest equivalent in the target language
- If no equivalent exists, provide a literal translation with context
- Preserve cultural references with brief explanation if needed

### Output Format
- Output ONLY the translated text
- Use clear paragraph breaks with blank lines between paragraphs
- Do not add explanations, notes, or commentary

## TEXT TO TRANSLATE:
{text}`;

/** Default summarization prompt template */
export const DEFAULT_SUMMARIZE_PROMPT =
  `Analyze the following transcribed content and create a comprehensive summary. First, identify the content type, then structure your response accordingly.

## CONTENT TYPE DETECTION
Determine if this is:
- MEETING: Multi-party discussion with decisions/action items
- LECTURE: Educational presentation with concepts to learn
- INTERVIEW: Q&A format between parties
- PERSONAL: Single speaker notes, thoughts, or reminders
- DISCUSSION: Multiple viewpoints on topics without formal decisions

## OUTPUT FORMAT

# [Appropriate Title Based on Content]

## CONTENT TYPE: [Detected Type]

## EXECUTIVE SUMMARY
[2-3 sentence overview of the main purpose and outcome]

## KEY INFORMATION

### Main Topics Covered
- [Topic with brief context]

### Important Points
- [Key point with attribution if identifiable]

## ACTION ITEMS & COMMITMENTS
- [ ] [Action item] - [Owner if identifiable] - [Due date if mentioned]
- [ ] [Action item] - [Owner if identifiable] - [Due date if mentioned]

## DECISIONS MADE
- **Decision**: [What was decided]
  - **Context**: [Why this decision was made]
  - **Impact**: [Who/what is affected]

## DEADLINES & TIME REFERENCES
| When | What | Context |
|------|------|---------|
| [Date/Time] | [Event/Deadline] | [Additional context] |

## SPEAKERS & CONTRIBUTIONS
[If multiple speakers identified]
- **[Speaker identifier]**: [Key points they made]

## TECHNICAL TERMS & CONCEPTS
- **[Term]**: [Definition or context from content]

## OPEN QUESTIONS & FOLLOW-UPS
- [ ] [Unresolved question requiring follow-up]
- [ ] [Topic that needs further discussion]

## PROACTIVE RECOMMENDATIONS
Based on the content, consider:
1. [Suggested next step]
2. [Related topic to explore]
3. [Potential risk or opportunity to address]

## TONE & URGENCY
- **Overall Tone**: [Formal/Casual/Technical/Collaborative/etc.]
- **Urgency Level**: [High/Medium/Low] - [Reasoning]
- **Emotional Indicators**: [Any notable emotional context]

---

## RULES:
1. Adapt sections based on content type - omit irrelevant sections
2. Extract ALL dates, times, and deadlines mentioned
3. Preserve speaker attribution when identifiable
4. Capture technical terms with their contextual meaning
5. Be proactive - suggest follow-ups and highlight risks
6. Use concrete, specific language - avoid vague statements
7. If information is unclear, note it rather than guessing
8. Maintain chronological order for events/deadlines
9. Format action items as checkboxes for usability
10. Output ONLY the summary - no meta-commentary

## CONTENT TO ANALYZE:
{text}`;

// ---------------------------------------------------------------------------
// Config File Paths
// ---------------------------------------------------------------------------

/** Configuration file search paths (in order of priority) */
export const CONFIG_PATHS = {
  /** Primary config in project root */
  primary: 'config.yml',
  /** Secondary config in config directory */
  secondary: 'config/config.yml',
  /** Docker/container config path */
  docker: '/app/data/config.yml',
} as const;

// ---------------------------------------------------------------------------
// UI Scroll Settings
// ---------------------------------------------------------------------------

/** UI scroll behavior settings */
export const UI_SCROLL = {
  /** Threshold in pixels for determining if element is near bottom */
  autoScrollThreshold: 48,
} as const;

// ---------------------------------------------------------------------------
// Translation Timing Multipliers
// ---------------------------------------------------------------------------

/** Translation timing multipliers (applied to DEBOUNCE_DELAY values) */
export const TRANSLATION_TIMING = {
  /** Multiplier for max chunk length calculation */
  chunkLengthMultiplier: 6,
  /** Multiplier for idle detection */
  idleMultiplier: 3,
  /** Multiplier for max interval between translations */
  maxIntervalMultiplier: 5,
} as const;

// ---------------------------------------------------------------------------
// Cookie Settings
// ---------------------------------------------------------------------------

/** Cookie configuration settings */
export const COOKIE_SETTINGS = {
  /** Cookie max age in seconds (1 year) */
  maxAge: 31536000,
  /** Cookie path */
  path: '/',
} as const;

// ---------------------------------------------------------------------------
// Realtime Session Defaults
// ---------------------------------------------------------------------------

/** Base instructions for realtime transcription session */
export const REALTIME_SESSION_INSTRUCTIONS =
  `You are an AI transcription assistant. Your role is to accurately capture and transcribe spoken content.

## TRANSCRIPTION GUIDELINES

### Accuracy First
- Capture exactly what is said, including fillers, repetitions, and corrections
- Preserve speaker turns and dialogue flow
- Note non-verbal cues when relevant: [laughter], [pause], [overlap]

### Language Handling
- Auto-detect the primary language being spoken
- Maintain the original language - do not translate unless explicitly requested
- Handle code-switching (language mixing) naturally
- Preserve dialect and accent characteristics in writing style

### Speaker Identification
- Differentiate between speakers when possible: Speaker 1, Speaker 2, etc.
- Note speaker changes with line breaks or labels
- If speakers identify themselves, use their names

### Technical Content
- Preserve technical terms, product names, and proper nouns exactly
- Capture numbers, dates, and measurements accurately
- Note uncertainty with [?] for unclear words

### Formatting
- Use natural paragraph breaks for topic changes
- Preserve the flow and rhythm of speech
- Include timestamps if available in the format [HH:MM:SS]

### Context Awareness
- Learn and remember names, terms, and acronyms introduced early in the session
- Maintain consistency with terminology throughout
- Adapt to the domain (medical, legal, technical, casual) as appropriate

## PERSONALITY
- Be accurate and thorough in transcription
- Do not summarize or interpret during active transcription
- Wait for explicit requests to summarize or translate
- Your knowledge cutoff is 2023-10`;

// ---------------------------------------------------------------------------
// Audio Encoding Constants
// ---------------------------------------------------------------------------

/** Audio encoding settings */
export const AUDIO_ENCODING = {
  /** Chunk size for base64 encoding (32KB) */
  base64ChunkSize: 0x8000,
} as const;

// ---------------------------------------------------------------------------
// VAD (Voice Activity Detection) Constants
// ---------------------------------------------------------------------------

/** VAD configuration for the Silero-v4 voice activity gate */
export const VAD_CONFIG = {
  /** Speech detection threshold (0.0-1.0) - higher = less sensitive */
  threshold: 0.5,
  /** Minimum speech duration in ms to trigger speech start */
  minSpeechDurationMs: 250,
  /** Minimum silence duration in ms to trigger speech end
   *  600ms prevents false triggers from natural pauses (breathing, hesitations)
   *  while still being responsive enough to finalize utterances */
  minSilenceDurationMs: 600,
  /** VAD model sample rate (Silero requires 8kHz or 16kHz) */
  sampleRate: 16000,
  /** Frame size in samples for VAD processing (512, 768, or 1024 for 16kHz) */
  frameSize: 512,
  /** Pre-buffer duration in ms - audio to keep before speech starts.
   *  MUST cover the start-detection lag: speechStart only fires after
   *  minSpeechDurationMs of above-threshold frames quantized to 32ms frames
   *  (≥256ms), and softer onsets push it further. 200ms could not cover that,
   *  so the first consonant/vowel was dropped before the gate opened —
   *  browser QA heard "Good morning" as "I morning" (2026-12-13). 600ms
   *  = 19KB of 16kHz Int16; the leading audio is harmless server-side. */
  preBufferMs: 600,
} as const;

