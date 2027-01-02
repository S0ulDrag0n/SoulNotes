// Application configuration: model, defaults, secret handling and persistence.
//
// The in-memory `AppConfig` always holds PLAINTEXT API tokens. Encryption only
// happens on the way to disk (`persist_config`) and decryption on the way in
// (`load_config`). Callers (LLM client, JS bootstrap) therefore never see
// ciphertext by accident, and old encrypted config files still load.

use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::audio::AudioState;
use crate::encryption::{decrypt_token, encrypt_token};

/// Summary output token budget (mirrors `DEFAULT_SUMMARIZE_MAX_TOKENS` in
/// `src/lib/constants.ts`). Overridable via `summarize_max_tokens` in config.yml
/// and the desktop Settings modal; defaults to 8192 so long lectures finish.
pub const DEFAULT_SUMMARIZE_MAX_TOKENS: u32 = 8192;
pub const MIN_SUMMARIZE_MAX_TOKENS: u32 = 256;
pub const MAX_SUMMARIZE_MAX_TOKENS: u32 = 32768;

/// Parse/clamp a summary token budget (missing/zero → default).
pub fn resolve_summarize_max_tokens(value: Option<u32>) -> u32 {
    match value {
        Some(v) if v > 0 => v.clamp(MIN_SUMMARIZE_MAX_TOKENS, MAX_SUMMARIZE_MAX_TOKENS),
        _ => DEFAULT_SUMMARIZE_MAX_TOKENS,
    }
}

pub const DEFAULT_TRANSLATE_PROMPT: &str = "You are a professional translator. Translate the following text from {source_language} to {target_language}.\n\n## TRANSLATION GUIDELINES\n\n### Accuracy\n- Translate meaning and intent, not just words\n- Preserve the original tone (formal, casual, technical, etc.)\n- Maintain speaker attribution if present (e.g., \"John:\", \"Speaker 1:\")\n\n### Technical Terms\n- Keep domain-specific technical terms in their original form if commonly used\n- Provide brief context in parentheses for unfamiliar terms: \"term (context)\"\n- Preserve acronyms unless there's a well-known translation\n\n### Structure\n- Maintain original paragraph breaks and formatting\n- Preserve bullet points, numbering, and indentation\n- Keep timestamps or time references in original format\n\n### Idioms & Cultural Context\n- Translate idioms to their closest equivalent in the target language\n- If no equivalent exists, provide a literal translation with context\n- Preserve cultural references with brief explanation if needed\n\n### Output Format\n- Output ONLY the translated text\n- Use clear paragraph breaks with blank lines between paragraphs\n- Do not add explanations, notes, or commentary\n\n## TEXT TO TRANSLATE:\n{text}";

pub const DEFAULT_SUMMARIZE_PROMPT: &str = "Analyze the following transcribed content and create a comprehensive summary. First, identify the content type, then structure your response accordingly.\n\n## CONTENT TYPE DETECTION\nDetermine if this is:\n- MEETING: Multi-party discussion with decisions/action items\n- LECTURE: Educational presentation with concepts to learn\n- INTERVIEW: Q&A format between parties\n- PERSONAL: Single speaker notes, thoughts, or reminders\n- DISCUSSION: Multiple viewpoints on topics without formal decisions\n\n## OUTPUT FORMAT\n\n# [Appropriate Title Based on Content]\n\n## CONTENT TYPE: [Detected Type]\n\n## EXECUTIVE SUMMARY\n[2-3 sentence overview of the main purpose and outcome]\n\n## KEY INFORMATION\n\n### Main Topics Covered\n- [Topic with brief context]\n\n### Important Points\n- [Key point with attribution if identifiable]\n\n## ACTION ITEMS & COMMITMENTS\n- [ ] [Action item] - [Owner if identifiable] - [Due date if mentioned]\n- [ ] [Action item] - [Owner if identifiable] - [Due date if mentioned]\n\n## DECISIONS MADE\n- **Decision**: [What was decided]\n  - **Context**: [Why this decision was made]\n  - **Impact**: [Who/what is affected]\n\n## DEADLINES & TIME REFERENCES\n| When | What | Context |\n|------|------|--------|\n| [Date/Time] | [Event/Deadline] | [Additional context] |\n\n## SPEAKERS & CONTRIBUTIONS\n[If multiple speakers identified]\n- **[Speaker identifier]**: [Key points they made]\n\n## TECHNICAL TERMS & CONCEPTS\n- **[Term]**: [Definition or context from content]\n\n## OPEN QUESTIONS & FOLLOW-UPS\n- [ ] [Unresolved question requiring follow-up]\n- [ ] [Topic that needs further discussion]\n\n## PROACTIVE RECOMMENDATIONS\nBased on the content, consider:\n1. [Suggested next step]\n2. [Related topic to explore]\n3. [Potential risk or opportunity to address]\n\n## TONE & URGENCY\n- **Overall Tone**: [Formal/Casual/Technical/Collaborative/etc.]\n- **Urgency Level**: [High/Medium/Low] - [Reasoning]\n- **Emotional Indicators**: [Any notable emotional context]\n\n---\n\n## RULES:\n1. Adapt sections based on content type - omit irrelevant sections\n2. Extract ALL dates, times, and deadlines mentioned\n3. Preserve speaker attribution when identifiable\n4. Capture technical terms with their contextual meaning\n5. Be proactive - suggest follow-ups and highlight risks\n6. Use concrete, specific language - avoid vague statements\n7. If information is unclear, note it rather than guessing\n8. Maintain chronological order for events/deadlines\n9. Format action items as checkboxes for usability\n10. Output ONLY the summary - no meta-commentary\n\n## CONTENT TO ANALYZE:\n{text}";

// Config structure for YAML file
#[derive(Clone, serde::Serialize, serde::Deserialize, Debug)]
pub struct AppConfig {
    // STT (audio.cpp batch transcriptions). Renamed from the retired-vendor
    // fields in Phase 2; the serde aliases below keep existing user config.yml
    // files loading unchanged.
    #[serde(alias = "speaches_base_url")] // DEPRECATED-SPEACHES-COMPAT (sunset 2027-06)
    pub stt_base_url: Option<String>,
    #[serde(alias = "speaches_transcribe_model")] // DEPRECATED-SPEACHES-COMPAT (sunset 2027-06)
    pub stt_transcribe_model: Option<String>,
    #[serde(alias = "speaches_transcribe_language")] // DEPRECATED-SPEACHES-COMPAT (sunset 2027-06)
    pub stt_transcribe_language: Option<String>,
    /// Optional bearer token for the STT/TTS origin (the server has no auth
    /// today; forward-compatible with the future-auth posture in plan §7).
    pub stt_api_token: Option<String>,
    /// Streaming live capture (`POST /v1/audio/transcriptions/live`) through the
    /// in-app Rust relay (`stt_live`). `None`/`true` = streaming partials on
    /// with the batch finals path as automatic fallback; `false` = the shipped
    /// finals-only posture.
    pub stt_live_enabled: Option<bool>,
    // STT GPU-contention fallback posture (same flat keys as the web config)
    pub stt_fallback_backend: Option<String>,
    pub stt_fallback_base_url: Option<String>,
    pub stt_fallback_model: Option<String>,
    pub stt_fallback_on_gpu_failure: Option<bool>,
    /// Capture-panel degradation banner gate (default true).
    pub stt_degraded_ui_banner: Option<bool>,
    // TTS (audio.cpp /v1/audio/speech — always answers 24k mono WAV). When
    // tts_base_url is unset the JS bootstrap uses stt_base_url as the origin.
    pub tts_model: Option<String>,
    pub tts_voice: Option<String>,
    pub tts_base_url: Option<String>,
    // LLM backend: any server implementing the OpenAI /v1 API (includes
    // Ollama's /v1 compatibility surface).
    pub openai_compatible_base_url: Option<String>,
    pub openai_compatible_api_token: Option<String>,
    pub openai_compatible_translate_model: Option<String>,
    pub openai_compatible_summarize_model: Option<String>,
    pub openai_compatible_conversation_model: Option<String>,
    pub translate_prompt: Option<String>,
    pub summarize_prompt: Option<String>,
    /// Output token budget for summaries (defaults to 8192 when unset).
    pub summarize_max_tokens: Option<u32>,
    // Audio device settings - persisted for user convenience
    pub mic_device: Option<String>,
    pub system_audio_device: Option<String>,
    pub capture_mode: Option<String>, // "mic", "system", or "dual"
}

impl Default for AppConfig {
    fn default() -> Self {
        AppConfig {
            // audio.cpp posture (plans/audiocpp-stt-migration.md): the desktop
            // boots with NO config file at all against this host.
            stt_base_url: Some("http://10.61.46.95:10109".to_string()),
            stt_transcribe_model: Some("nemotron-asr-stream".to_string()),
            stt_transcribe_language: Some("en".to_string()), // full locales only; bare `zh` is rejected
            stt_api_token: None, // server has no auth today
            stt_live_enabled: Some(true), // in-app /live relay; batch finals as fallback
            stt_fallback_backend: None,
            stt_fallback_base_url: None,
            stt_fallback_model: None,
            stt_fallback_on_gpu_failure: None,
            stt_degraded_ui_banner: None,
            tts_model: Some("breeze-tts2".to_string()),
            tts_voice: Some("alloy".to_string()),
            tts_base_url: None, // JS uses stt_base_url as the TTS origin
            openai_compatible_base_url: Some("http://127.0.0.1:8080".to_string()),
            openai_compatible_api_token: None,
            openai_compatible_translate_model: None,
            openai_compatible_summarize_model: None,
            openai_compatible_conversation_model: None,
            translate_prompt: Some(DEFAULT_TRANSLATE_PROMPT.to_string()),
            summarize_prompt: Some(DEFAULT_SUMMARIZE_PROMPT.to_string()),
            summarize_max_tokens: Some(DEFAULT_SUMMARIZE_MAX_TOKENS),
            mic_device: None,
            system_audio_device: None,
            capture_mode: None,
        }
    }
}

/// Config path next to the executable (fallback: working directory).
pub fn config_path() -> PathBuf {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            return exe_dir.join("config.yml");
        }
    }
    PathBuf::from("config.yml")
}

fn decrypt_secret(field: &mut Option<String>, label: &str) {
    let Some(token) = field.clone() else {
        return;
    };
    if token.is_empty() {
        return;
    }
    match decrypt_token(&token) {
        Ok(Some(plain)) => *field = Some(plain),
        Ok(None) => *field = None,
        Err(e) => {
            // Never hand ciphertext to HTTP clients: treat a corrupt token as unset.
            log::warn!("Failed to decrypt {}: {} — treating as unset", label, e);
            *field = None;
        }
    }
}

/// Decrypt all secret fields in place (plaintext values pass through).
pub fn decrypt_config_secrets(config: &mut AppConfig) {
    decrypt_secret(&mut config.openai_compatible_api_token, "OpenAI-compatible API token");
    decrypt_secret(&mut config.stt_api_token, "STT API token");
}

/// Produce an on-disk copy with secrets encrypted. Never mutates the input.
pub fn encrypt_config_secrets(config: &AppConfig) -> Result<AppConfig, String> {
    let mut stored = config.clone();
    for (field, label) in [
        (&mut stored.openai_compatible_api_token, "OpenAI-compatible API token"),
        (&mut stored.stt_api_token, "STT API token"),
    ] {
        if let Some(token) = field.as_deref() {
            if !token.is_empty() {
                *field = Some(
                    encrypt_token(token)
                        .map_err(|e| format!("Failed to encrypt {}: {}", label, e))?,
                );
                log::info!("{} encrypted for storage", label);
            }
        }
    }
    Ok(stored)
}

/// Load config from disk, decrypting secrets. Missing/invalid files fall back
/// to built-in defaults (zero-config boot posture).
pub fn load_config(path: &Path) -> AppConfig {
    log::info!("Loading config from: {:?}", path);
    if path.exists() {
        match fs::read_to_string(path) {
            Ok(content) => match serde_yaml::from_str::<AppConfig>(&content) {
                Ok(mut config) => {
                    decrypt_config_secrets(&mut config);
                    return config;
                }
                Err(e) => log::error!("Failed to parse config YAML: {}", e),
            },
            Err(e) => log::error!("Failed to read config file: {}", e),
        }
    } else {
        log::info!("Config file not found, using defaults");
    }
    AppConfig::default()
}

/// Persist config to disk with secrets encrypted.
pub fn persist_config(path: &Path, config: &AppConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let stored = encrypt_config_secrets(config)?;
    let yaml = serde_yaml::to_string(&stored).map_err(|e| e.to_string())?;
    fs::write(path, yaml).map_err(|e| e.to_string())?;
    log::info!("Config saved to: {:?}", path);
    Ok(())
}

/// The Settings modal only edits STT/TTS/LLM settings; fields it does not
/// send (null/absent) must keep their persisted values instead of being wiped.
pub fn preserve_unmanaged_fields(incoming: &mut AppConfig, existing: &AppConfig) {
    // Tokens: absent (None) means "not supplied" — clear by sending "".
    if incoming.openai_compatible_api_token.is_none() {
        incoming.openai_compatible_api_token = existing.openai_compatible_api_token.clone();
    }
    if incoming.stt_api_token.is_none() {
        incoming.stt_api_token = existing.stt_api_token.clone();
    }
    if incoming.translate_prompt.is_none() {
        incoming.translate_prompt = existing.translate_prompt.clone();
    }
    if incoming.summarize_prompt.is_none() {
        incoming.summarize_prompt = existing.summarize_prompt.clone();
    }
    if incoming.summarize_max_tokens.is_none() {
        incoming.summarize_max_tokens = existing.summarize_max_tokens;
    }
    if incoming.mic_device.is_none() {
        incoming.mic_device = existing.mic_device.clone();
    }
    if incoming.system_audio_device.is_none() {
        incoming.system_audio_device = existing.system_audio_device.clone();
    }
    if incoming.capture_mode.is_none() {
        incoming.capture_mode = existing.capture_mode.clone();
    }
    if incoming.tts_base_url.is_none() {
        incoming.tts_base_url = existing.tts_base_url.clone();
    }
    if incoming.stt_live_enabled.is_none() {
        incoming.stt_live_enabled = existing.stt_live_enabled;
    }
    if incoming.stt_fallback_backend.is_none() {
        incoming.stt_fallback_backend = existing.stt_fallback_backend.clone();
    }
    if incoming.stt_fallback_base_url.is_none() {
        incoming.stt_fallback_base_url = existing.stt_fallback_base_url.clone();
    }
    if incoming.stt_fallback_model.is_none() {
        incoming.stt_fallback_model = existing.stt_fallback_model.clone();
    }
    if incoming.stt_fallback_on_gpu_failure.is_none() {
        incoming.stt_fallback_on_gpu_failure = existing.stt_fallback_on_gpu_failure;
    }
    if incoming.stt_degraded_ui_banner.is_none() {
        incoming.stt_degraded_ui_banner = existing.stt_degraded_ui_banner;
    }
}

// ---------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------

/// Get config from memory (tokens are already decrypted).
#[tauri::command]
pub fn get_config(app: AppHandle) -> AppConfig {
    let state = app.state::<AudioState>();
    let config = state.config.lock().unwrap_or_else(|e| e.into_inner()).clone();
    config
}

/// Save config to YAML file. Secrets are encrypted on disk, plaintext in memory.
#[tauri::command]
pub fn save_config(app: AppHandle, mut config: AppConfig) -> Result<(), String> {
    let state = app.state::<AudioState>();
    let existing = state.config.lock().unwrap_or_else(|e| e.into_inner()).clone();

    // Callers may send either plaintext or already-encrypted tokens.
    decrypt_config_secrets(&mut config);
    preserve_unmanaged_fields(&mut config, &existing);

    persist_config(&config_path(), &config)?;

    *state.config.lock().unwrap_or_else(|e| e.into_inner()) = config;
    Ok(())
}

/// Get default config values.
#[tauri::command]
pub fn get_default_config() -> AppConfig {
    AppConfig::default()
}

/// Save device settings to config via the same serialization/encryption path
/// as `save_config` (no duplicate file-writing logic).
#[tauri::command]
pub fn save_device_settings(
    app: AppHandle,
    mic_device: Option<String>,
    system_audio_device: Option<String>,
    capture_mode: Option<String>,
) -> Result<(), String> {
    let state = app.state::<AudioState>();
    let mut config = state.config.lock().unwrap_or_else(|e| e.into_inner()).clone();
    config.mic_device = mic_device;
    config.system_audio_device = system_audio_device;
    config.capture_mode = capture_mode;

    persist_config(&config_path(), &config)?;
    *state.config.lock().unwrap_or_else(|e| e.into_inner()) = config;
    log::info!("Device settings saved");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_config_path(name: &str) -> PathBuf {
        let mut path = std::env::temp_dir();
        path.push(format!(
            "soulnotes-config-test-{}-{}.yml",
            std::process::id(),
            name
        ));
        path
    }

    #[test]
    fn persist_encrypts_both_tokens_and_load_decrypts_them() {
        let path = temp_config_path("roundtrip");
        let mut config = AppConfig::default();
        config.openai_compatible_api_token = Some("llm-secret".to_string());
        config.stt_api_token = Some("stt-secret".to_string());

        persist_config(&path, &config).expect("persist");

        let raw = fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("llm-secret"));
        assert!(!raw.contains("stt-secret"));

        let loaded = load_config(&path);
        assert_eq!(loaded.openai_compatible_api_token.as_deref(), Some("llm-secret"));
        assert_eq!(loaded.stt_api_token.as_deref(), Some("stt-secret"));

        let _ = fs::remove_file(path);
    }

    #[test]
    fn load_plaintext_legacy_tokens_still_works() {
        let path = temp_config_path("plaintext");
        fs::write(
            &path,
            "stt_api_token: plaintoken\nopenai_compatible_api_token: legacyplain\n",
        )
        .unwrap();
        let loaded = load_config(&path);
        assert_eq!(loaded.stt_api_token.as_deref(), Some("plaintoken"));
        assert_eq!(
            loaded.openai_compatible_api_token.as_deref(),
            Some("legacyplain")
        );
        let _ = fs::remove_file(path);
    }

    #[test]
    fn preserve_unmanaged_fields_keeps_prompts_devices_and_tts_origin() {
        let existing = AppConfig {
            openai_compatible_api_token: Some("keep-llm".to_string()),
            stt_api_token: Some("keep-stt".to_string()),
            translate_prompt: Some("custom translate".to_string()),
            summarize_prompt: Some("custom summarize".to_string()),
            mic_device: Some("mic-1".to_string()),
            system_audio_device: Some("spk-1".to_string()),
            capture_mode: Some("dual".to_string()),
            tts_base_url: Some("http://tts:10110".to_string()),
            stt_live_enabled: Some(false),
            ..Default::default()
        };
        let mut incoming = AppConfig::default();
        incoming.translate_prompt = None;
        incoming.summarize_prompt = None;
        incoming.mic_device = None;
        incoming.system_audio_device = None;
        incoming.capture_mode = None;
        incoming.tts_base_url = None;
        incoming.stt_live_enabled = None;

        preserve_unmanaged_fields(&mut incoming, &existing);

        assert_eq!(incoming.openai_compatible_api_token.as_deref(), Some("keep-llm"));
        assert_eq!(incoming.stt_api_token.as_deref(), Some("keep-stt"));
        assert_eq!(incoming.translate_prompt.as_deref(), Some("custom translate"));
        assert_eq!(incoming.summarize_prompt.as_deref(), Some("custom summarize"));
        assert_eq!(incoming.mic_device.as_deref(), Some("mic-1"));
        assert_eq!(incoming.system_audio_device.as_deref(), Some("spk-1"));
        assert_eq!(incoming.capture_mode.as_deref(), Some("dual"));
        assert_eq!(incoming.tts_base_url.as_deref(), Some("http://tts:10110"));
        assert_eq!(incoming.stt_live_enabled, Some(false));
    }

    #[test]
    fn fallback_posture_and_banner_gate_deserialize_from_yaml() {
        let yaml = r#"
stt_base_url: http://primary:10109
stt_fallback_backend: audio-cpp
stt_fallback_base_url: http://fallback:10109
stt_fallback_model: fallback-asr
stt_fallback_on_gpu_failure: true
stt_degraded_ui_banner: false
"#;
        let config: AppConfig = serde_yaml::from_str(yaml).unwrap();
        assert_eq!(config.stt_fallback_backend.as_deref(), Some("audio-cpp"));
        assert_eq!(config.stt_fallback_base_url.as_deref(), Some("http://fallback:10109"));
        assert_eq!(config.stt_fallback_model.as_deref(), Some("fallback-asr"));
        assert_eq!(config.stt_fallback_on_gpu_failure, Some(true));
        assert_eq!(config.stt_degraded_ui_banner, Some(false));
    }

    #[test]
    fn preserve_unmanaged_fields_keeps_fallback_and_banner_settings() {
        let existing = AppConfig {
            stt_fallback_backend: Some("audio-cpp".to_string()),
            stt_fallback_base_url: Some("http://fallback:10109".to_string()),
            stt_fallback_model: Some("fallback-asr".to_string()),
            stt_fallback_on_gpu_failure: Some(false),
            stt_degraded_ui_banner: Some(false),
            ..Default::default()
        };
        let mut incoming = AppConfig::default();
        incoming.stt_fallback_backend = None;
        incoming.stt_fallback_base_url = None;
        incoming.stt_fallback_model = None;
        incoming.stt_fallback_on_gpu_failure = None;
        incoming.stt_degraded_ui_banner = None;

        preserve_unmanaged_fields(&mut incoming, &existing);
        assert_eq!(incoming.stt_fallback_base_url.as_deref(), Some("http://fallback:10109"));
        assert_eq!(incoming.stt_fallback_model.as_deref(), Some("fallback-asr"));
        assert_eq!(incoming.stt_fallback_on_gpu_failure, Some(false));
        assert_eq!(incoming.stt_degraded_ui_banner, Some(false));
    }

    #[test]
    fn preserve_unmanaged_fields_accepts_explicit_values() {
        let existing = AppConfig {
            capture_mode: Some("dual".to_string()),
            ..Default::default()
        };
        let mut incoming = AppConfig {
            capture_mode: Some("mic".to_string()),
            ..Default::default()
        };
        preserve_unmanaged_fields(&mut incoming, &existing);
        assert_eq!(incoming.capture_mode.as_deref(), Some("mic"));
    }

    #[test]
    fn summarize_max_tokens_resolves_defaults_clamps_and_preserves() {
        assert_eq!(resolve_summarize_max_tokens(None), DEFAULT_SUMMARIZE_MAX_TOKENS);
        assert_eq!(resolve_summarize_max_tokens(Some(0)), DEFAULT_SUMMARIZE_MAX_TOKENS);
        assert_eq!(resolve_summarize_max_tokens(Some(4096)), 4096);
        assert_eq!(resolve_summarize_max_tokens(Some(10)), MIN_SUMMARIZE_MAX_TOKENS);
        assert_eq!(resolve_summarize_max_tokens(Some(999999)), MAX_SUMMARIZE_MAX_TOKENS);

        let parsed: AppConfig = serde_yaml::from_str("summarize_max_tokens: 4096\n").unwrap();
        assert_eq!(parsed.summarize_max_tokens, Some(4096));

        let existing = AppConfig {
            summarize_max_tokens: Some(4096),
            ..Default::default()
        };
        let mut incoming = AppConfig::default();
        incoming.summarize_max_tokens = None;
        preserve_unmanaged_fields(&mut incoming, &existing);
        assert_eq!(incoming.summarize_max_tokens, Some(4096));

        let mut explicit = AppConfig::default();
        explicit.summarize_max_tokens = Some(12000);
        preserve_unmanaged_fields(&mut explicit, &existing);
        assert_eq!(explicit.summarize_max_tokens, Some(12000));
    }
}
