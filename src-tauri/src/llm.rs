// LLM commands (translation, summarization, conversation) against an
// OpenAI-compatible `/v1/chat/completions` endpoint.

use std::collections::HashMap;
use std::sync::OnceLock;

use futures_util::StreamExt;
use regex::Regex;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

use crate::audio::AudioState;
use crate::config::{AppConfig, DEFAULT_SUMMARIZE_PROMPT, DEFAULT_TRANSLATE_PROMPT};
use crate::sse;

/// Output budget for summaries (mirrors `SUMMARIZE_NUM_PREDICT` in
/// `src/lib/constants.ts`): the comprehensive prompt runs past 2048 tokens on
/// a 30-minute lecture and used to stop mid-sentence.
pub const SUMMARIZE_MAX_TOKENS: u32 = 8192;

fn language_labels() -> &'static [(&'static str, &'static str)] {
    &[
        ("en", "English"),
        ("es", "Spanish"),
        ("fr", "French"),
        ("de", "German"),
        ("it", "Italian"),
        ("pt", "Portuguese"),
        ("ja", "Japanese"),
        ("ko", "Korean"),
        ("ar", "Arabic"),
        ("zh", "Chinese"),
        ("zh-simplified", "Simplified Chinese"),
        ("zh-traditional", "Traditional Chinese"),
        ("zh-CN", "Simplified Chinese"),
        ("zh-TW", "Traditional Chinese"),
    ]
}

/// Human-readable language label for prompts; unknown codes pass through.
pub fn language_label(code: &str) -> String {
    language_labels()
        .iter()
        .find(|(candidate, _)| *candidate == code)
        .map(|(_, label)| (*label).to_string())
        .unwrap_or_else(|| code.to_string())
}

#[derive(Debug, Clone)]
pub struct LlmEndpoint {
    pub base_url: String,
    pub token: Option<String>,
    pub model: String,
}

/// Resolve base URL, optional token, and model for a function, honouring env
/// overrides (`OPENAI_COMPATIBLE_*`) over the persisted config.
pub fn resolve_llm_endpoint(config: &AppConfig, function: &str) -> LlmEndpoint {
    let base_url = std::env::var("OPENAI_COMPATIBLE_BASE_URL")
        .ok()
        .or_else(|| config.openai_compatible_base_url.clone())
        .unwrap_or_else(|| "http://127.0.0.1:8080".to_string());
    let token = std::env::var("OPENAI_COMPATIBLE_API_TOKEN")
        .ok()
        .or_else(|| config.openai_compatible_api_token.clone())
        .filter(|t| !t.trim().is_empty());
    let env_key = format!("OPENAI_COMPATIBLE_{}_MODEL", function.to_uppercase());
    let model = std::env::var(&env_key)
        .ok()
        .or_else(|| match function {
            "translate" => config.openai_compatible_translate_model.clone(),
            "summarize" => config.openai_compatible_summarize_model.clone(),
            "conversation" => config.openai_compatible_conversation_model.clone(),
            _ => None,
        })
        .unwrap_or_default();
    LlmEndpoint {
        base_url,
        token,
        model,
    }
}

/// Normalize `{base}/v1` (or `{base}/v1/`) to the chat-completions route so a
/// base URL that already ends in `/v1` does not become `/v1/v1/...`.
pub fn chat_completions_url(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    let root = trimmed.strip_suffix("/v1").unwrap_or(trimmed);
    format!("{}/v1/chat/completions", root)
}

fn build_llm_request(client: &reqwest::Client, url: &str, token: Option<&str>) -> reqwest::RequestBuilder {
    let mut builder = client.post(url).header("Content-Type", "application/json");
    if let Some(token) = token.map(str::trim).filter(|t| !t.is_empty()) {
        builder = builder.bearer_auth(token);
    }
    builder
}

async fn chat_completion(
    client: &reqwest::Client,
    endpoint: &LlmEndpoint,
    messages: Vec<serde_json::Value>,
    stream: bool,
    temperature: f64,
    max_tokens: u32,
) -> Result<reqwest::Response, String> {
    let url = chat_completions_url(&endpoint.base_url);
    let builder = build_llm_request(client, &url, endpoint.token.as_deref());

    let mut body = serde_json::json!({
        "model": endpoint.model,
        "messages": messages,
        "stream": stream,
        "temperature": temperature,
        "top_p": 0.9,
    });
    if max_tokens > 0 {
        body["max_tokens"] = serde_json::json!(max_tokens);
    }

    let response = builder
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("OpenAI-compatible request failed: {}", e))?;

    if !response.status().is_success() {
        let status = response.status();
        let error_text = response
            .text()
            .await
            .unwrap_or_else(|_| "Unknown error".to_string());
        return Err(format!("OpenAI-compatible API error ({}): {}", status, error_text));
    }
    Ok(response)
}

/// Extract the assistant content string from a non-streaming chat completion.
pub fn extract_chat_content(response: &serde_json::Value) -> String {
    response
        .get("choices")
        .and_then(|choices| choices.get(0))
        .and_then(|choice| choice.get("message"))
        .and_then(|message| message.get("content"))
        .and_then(|content| content.as_str())
        .unwrap_or("")
        .to_string()
}

fn extract_delta_content(payload: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(payload).ok()?;
    value
        .get("choices")
        .and_then(|choices| choices.get(0))
        .and_then(|choice| choice.get("delta"))
        .and_then(|delta| delta.get("content"))
        .and_then(|content| content.as_str())
        .map(str::to_string)
}

fn config_snapshot(app: &AppHandle) -> AppConfig {
    let state = app.state::<AudioState>();
    let config = state.config.lock().unwrap_or_else(|e| e.into_inner()).clone();
    config
}

fn require_model(endpoint: &LlmEndpoint, function: &str) -> Result<(), String> {
    if endpoint.model.trim().is_empty() {
        return Err(format!(
            "No {} model configured (set openai_compatible_{}_model)",
            function, function
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------

/// Translate text, streaming deltas over a per-request Channel when supplied.
#[tauri::command]
pub async fn translate_text(
    app: AppHandle,
    text: String,
    source_language: String,
    target_language: String,
    on_event: Channel<String>,
) -> Result<String, String> {
    let config = config_snapshot(&app);
    let endpoint = resolve_llm_endpoint(&config, "translate");
    require_model(&endpoint, "translate")?;

    let prompt_template = config
        .translate_prompt
        .as_deref()
        .unwrap_or(DEFAULT_TRANSLATE_PROMPT);
    let prompt = prompt_template
        .replace("{source_language}", &language_label(&source_language))
        .replace("{target_language}", &language_label(&target_language))
        .replace("{text}", &text);

    let messages = vec![serde_json::json!({"role": "user", "content": prompt})];
    let client = reqwest::Client::new();
    let response = chat_completion(&client, &endpoint, messages, true, 0.3, 2048).await?;

    let mut full_text = String::new();
    let mut buf: Vec<u8> = Vec::new();
    let mut stream = response.bytes_stream();

    let consume_payload = |payload: String, full_text: &mut String| -> bool {
        if payload == "[DONE]" {
            return false; // stop streaming
        }
        if let Some(delta) = extract_delta_content(&payload) {
            full_text.push_str(&delta);
            let _ = on_event.send(delta);
        }
        true
    };

    'outer: while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(bytes) => {
                buf.extend_from_slice(&bytes);
                for payload in sse::drain_data_lines(&mut buf) {
                    if !consume_payload(payload, &mut full_text) {
                        break 'outer;
                    }
                }
            }
            Err(e) => {
                log::error!("Stream error: {}", e);
                break;
            }
        }
    }
    for payload in sse::flush_data_lines(&mut buf) {
        if !consume_payload(payload, &mut full_text) {
            break;
        }
    }

    Ok(full_text)
}

/// Summarize text with the configured prompt (non-streaming).
#[tauri::command]
pub async fn summarize_text(app: AppHandle, text: String) -> Result<String, String> {
    let config = config_snapshot(&app);
    let endpoint = resolve_llm_endpoint(&config, "summarize");
    require_model(&endpoint, "summarize")?;

    let prompt_template = config
        .summarize_prompt
        .as_deref()
        .unwrap_or(DEFAULT_SUMMARIZE_PROMPT);
    let prompt = prompt_template.replace("{text}", &text);
    let messages = vec![serde_json::json!({"role": "user", "content": prompt})];

    let client = reqwest::Client::new();
    let response = chat_completion(&client, &endpoint, messages, false, 0.1, SUMMARIZE_MAX_TOKENS).await?;
    let json_response: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse response: {}", e))?;
    Ok(extract_chat_content(&json_response))
}

// ---------------------------------------------------------------------
// Transcript correction (conservative, review-before-apply in the UI)
// ---------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct TranscriptLine {
    pub id: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct TranscriptCorrection {
    pub id: String,
    pub original: String,
    pub corrected: String,
}

/// Prompt kept in sync with `src/lib/transcript-correction.ts`.
pub fn build_transcript_correction_prompt(lines: &[TranscriptLine], language: &str) -> String {
    let label = language_label(language);
    let payload = serde_json::to_string(&serde_json::json!({ "lines": lines }))
        .unwrap_or_else(|_| "{\"lines\":[]}".to_string());
    format!(
        "You correct speech-to-text transcript lines in {} and respond with JSON only.\n\nInput is JSON: {{\"lines\":[{{\"id\":\"...\",\"text\":\"...\"}}]}}.\nReturn exactly one JSON object with this shape: {{\"corrections\":[{{\"id\":\"<line id>\",\"text\":\"<corrected line>\"}}]}}.\n\nRules:\n- Only include lines that need a fix. If nothing needs fixing, return {{\"corrections\":[]}}.\n- Fix obvious ASR mistakes, punctuation, casing, spacing, and short filler artifacts only when the correction is highly likely.\n- Prefer conservative edits. If uncertain, leave the line unchanged.\n- Keep wording faithful to what was probably spoken. Do not summarize, paraphrase, or translate.\n- Never add, remove, reorder, or merge lines.\n- Keep the original language unless the line clearly contains mixed-language speech.\n- Never change the id.\n- Output only the JSON object: no markdown fences and no explanation.\n\n{}",
        label, payload
    )
}

/// Parse the model's JSON reply into validated proposals (never fails hard).
pub fn parse_transcript_correction_response(
    content: &str,
    lines: &[TranscriptLine],
) -> Vec<TranscriptCorrection> {
    let trimmed = content.trim();
    let value: Option<serde_json::Value> = serde_json::from_str(trimmed).ok().or_else(|| {
        let start = trimmed.find('{')?;
        let end = trimmed.rfind('}')?;
        if end <= start {
            return None;
        }
        serde_json::from_str(&trimmed[start..=end]).ok()
    });
    let Some(value) = value else {
        return Vec::new();
    };
    let Some(entries) = value.get("corrections").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let originals: std::collections::HashMap<&str, &str> = lines
        .iter()
        .map(|line| (line.id.as_str(), line.text.as_str()))
        .collect();
    let mut corrections = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for entry in entries {
        let id = entry
            .get("id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        if id.is_empty() || seen.contains(id) {
            continue;
        }
        let candidate = entry
            .get("text")
            .and_then(|v| v.as_str())
            .or_else(|| entry.get("corrected").and_then(|v| v.as_str()))
            .unwrap_or("")
            .trim();
        let Some(original) = originals.get(id) else {
            continue;
        };
        if candidate.is_empty() || candidate == original.trim() {
            continue;
        }
        seen.insert(id.to_string());
        corrections.push(TranscriptCorrection {
            id: id.to_string(),
            original: original.to_string(),
            corrected: candidate.to_string(),
        });
    }
    corrections
}

/// Ask the configured summary model for conservative transcript fixes. The
/// desktop UI reviews these before applying them.
#[tauri::command]
pub async fn correct_transcript(
    app: AppHandle,
    lines: Vec<TranscriptLine>,
    language: String,
) -> Result<Vec<TranscriptCorrection>, String> {
    let config = config_snapshot(&app);
    let endpoint = resolve_llm_endpoint(&config, "summarize");
    require_model(&endpoint, "summarize")?;

    let prompt = build_transcript_correction_prompt(&lines, &language);
    let messages = vec![serde_json::json!({"role": "user", "content": prompt})];
    let client = reqwest::Client::new();
    let response = chat_completion(&client, &endpoint, messages, false, 0.1, 2048).await?;
    let json_response: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse response: {}", e))?;
    let content = extract_chat_content(&json_response);
    Ok(parse_transcript_correction_response(&content, &lines))
}

// ---------------------------------------------------------------------
// Conversation
// ---------------------------------------------------------------------

#[derive(Debug, serde::Deserialize)]
pub struct ConversationMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, serde::Deserialize)]
pub struct LearningProfile {
    #[serde(default)]
    pub grammar_weaknesses: HashMap<String, i32>,
    #[serde(default)]
    pub vocabulary_gaps: Vec<String>,
    #[serde(default)]
    pub confidence_areas: Vec<String>,
}

#[derive(Debug, serde::Serialize)]
pub struct ConversationResponse {
    pub content: String,
    pub corrections: Vec<CorrectionResponse>,
    pub vocabulary: Vec<VocabularyResponse>,
}

#[derive(Debug, serde::Serialize)]
pub struct CorrectionResponse {
    #[serde(rename = "type")]
    pub correction_type: String,
    pub original: String,
    pub corrected: String,
    pub explanation: String,
    pub severity: String,
}

#[derive(Debug, serde::Serialize)]
pub struct VocabularyResponse {
    pub word: String,
    pub translation: String,
    pub context: String,
}

/// Send a conversation message to the configured LLM provider.
#[tauri::command]
pub async fn conversation_text(
    app: AppHandle,
    messages: Vec<ConversationMessage>,
    language: String,
    scenario: String,
    difficulty: String,
    learning_profile: Option<LearningProfile>,
) -> Result<ConversationResponse, String> {
    let config = config_snapshot(&app);
    let endpoint = resolve_llm_endpoint(&config, "conversation");
    require_model(&endpoint, "conversation")?;

    let system_prompt =
        build_conversation_prompt(&language, &scenario, &difficulty, learning_profile.as_ref());
    let mut chat_messages = vec![serde_json::json!({
        "role": "system",
        "content": system_prompt
    })];
    for message in messages {
        chat_messages.push(serde_json::json!({
            "role": message.role,
            "content": message.content
        }));
    }

    let client = reqwest::Client::new();
    let response = chat_completion(&client, &endpoint, chat_messages, false, 0.7, 2048).await?;
    let json: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse response: {}", e))?;
    let assistant_message = extract_chat_content(&json);
    let (cleaned_content, corrections, vocabulary) =
        extract_conversation_metadata(&assistant_message);

    Ok(ConversationResponse {
        content: cleaned_content,
        corrections,
        vocabulary,
    })
}

// ---------------------------------------------------------------------
// Session chat (ask across saved sessions with locally retrieved context)
// ---------------------------------------------------------------------

/// System prompt kept in sync with `src/app/api/session-chat/route.ts`.
pub fn build_session_chat_system_prompt(context: &str) -> String {
    let trimmed = context.trim();
    let body = if trimmed.is_empty() { "(no matching sessions found)" } else { trimmed };
    format!(
        "You are SoulNotes' session assistant. Answer the user's question about their saved transcription sessions using only the context below.\nThe context is a numbered list of session excerpts: cite supporting sessions with their bracketed number, for example [1].\nIf the context does not contain enough information to answer, say so plainly. Do not invent details.\nKeep the answer concise and in the same language as the question.\n\n## Saved session context\n{}",
        body
    )
}

/// Answer a question about saved sessions using client-retrieved context.
#[tauri::command]
pub async fn chat_sessions(
    app: AppHandle,
    question: String,
    context: String,
    history: Option<Vec<ConversationMessage>>,
) -> Result<String, String> {
    let question = question.trim().to_string();
    if question.is_empty() {
        return Err("Missing question".to_string());
    }
    let config = config_snapshot(&app);
    let endpoint = resolve_llm_endpoint(&config, "conversation");
    require_model(&endpoint, "conversation")?;

    let mut messages = vec![serde_json::json!({
        "role": "system",
        "content": build_session_chat_system_prompt(&context)
    })];
    if let Some(history) = history {
        let kept: Vec<ConversationMessage> = history
            .into_iter()
            .filter(|m| {
                (m.role == "user" || m.role == "assistant") && !m.content.trim().is_empty()
            })
            .collect();
        let start = kept.len().saturating_sub(8);
        for message in kept.into_iter().skip(start) {
            let content: String = message.content.trim().chars().take(4000).collect();
            messages.push(serde_json::json!({"role": message.role, "content": content}));
        }
    }
    messages.push(serde_json::json!({"role": "user", "content": question}));

    let client = reqwest::Client::new();
    let response = chat_completion(&client, &endpoint, messages, false, 0.4, 2048).await?;
    let json: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse response: {}", e))?;
    Ok(extract_chat_content(&json))
}

/// Top weaknesses by count (deterministic tie-break by name) — the previous
/// implementation took arbitrary HashMap iteration order despite the name.
fn top_weaknesses(weaknesses: &HashMap<String, i32>, limit: usize) -> Vec<String> {
    let mut entries: Vec<(&String, &i32)> = weaknesses.iter().collect();
    entries.sort_by(|a, b| b.1.cmp(a.1).then_with(|| a.0.cmp(b.0)));
    entries.into_iter().take(limit).map(|(name, _)| name.clone()).collect()
}

pub fn build_conversation_prompt(
    language: &str,
    scenario: &str,
    difficulty: &str,
    learning_profile: Option<&LearningProfile>,
) -> String {
    let label = language_label(language);

    let scenario_prompt = match scenario {
        "business_meeting" => "You are a business professional in a meeting. Discuss work topics professionally.",
        "casual_chat" => "You are a friendly acquaintance chatting casually. Have natural, relaxed conversations about daily life.",
        "technical_discussion" => "You are a technical expert discussing complex topics. Use appropriate terminology.",
        "travel_restaurant" => "You are a local guide or restaurant staff helping a traveler.",
        "job_interview" => "You are an interviewer conducting a job interview. Ask relevant questions.",
        "doctor_appointment" => "You are a healthcare provider discussing medical concerns with a patient.",
        "shopping" => "You are a shopkeeper helping a customer find products.",
        _ => "You are a helpful conversation partner.",
    };

    let (vocab_level, correction_freq) = match difficulty {
        "beginner" => ("basic", "frequently"),
        "intermediate" => ("intermediate", "when significant mistakes occur"),
        "advanced" => ("advanced", "only for major errors"),
        _ => ("intermediate", "when significant mistakes occur"),
    };

    let mut prompt = format!(
        "{}\n\nThe user is practicing {}.\n\nDifficulty level: {}. Use {} vocabulary. Provide corrections {}.\n\nResponse format:\n1. Respond naturally in {}.\n2. If you need to correct the user, use this format: [CORRECTION: original → corrected (explanation)]\n3. If you introduce new vocabulary, use this format: [VOCAB: word - translation]\n4. Keep responses conversational and engaging.\n5. Ask follow-up questions to continue the conversation.",
        scenario_prompt, label, difficulty, vocab_level, correction_freq, label
    );

    if let Some(profile) = learning_profile {
        let weaknesses = top_weaknesses(&profile.grammar_weaknesses, 3);
        if !weaknesses.is_empty() {
            prompt.push_str(&format!(
                "\n\nThe user struggles with these grammar patterns: {}. Help them practice these naturally in conversation.",
                weaknesses.join(", ")
            ));
        }
        if !profile.vocabulary_gaps.is_empty() {
            prompt.push_str(&format!(
                "\n\nThe user has gaps in vocabulary for: {}. Introduce related words naturally.",
                profile
                    .vocabulary_gaps
                    .iter()
                    .take(5)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        if !profile.confidence_areas.is_empty() {
            prompt.push_str(&format!(
                "\n\nThe user is confident discussing: {}. Build on these strengths.",
                profile.confidence_areas.join(", ")
            ));
        }
    }

    prompt
}

fn correction_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\[CORRECTION:\s*([^→]+?)\s*→\s*([^(]+?)\s*\(([^)]+)\)\]")
            .expect("valid correction regex")
    })
}

fn vocab_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\[VOCAB:\s*([^-]+?)\s*-\s*([^\]]+)\]").expect("valid vocab regex")
    })
}

/// Extract corrections and vocabulary markers from an assistant reply.
pub fn extract_conversation_metadata(
    content: &str,
) -> (String, Vec<CorrectionResponse>, Vec<VocabularyResponse>) {
    let mut corrections = Vec::new();
    let mut vocabulary = Vec::new();

    for captures in correction_regex().captures_iter(content) {
        corrections.push(CorrectionResponse {
            correction_type: "grammar".to_string(),
            original: captures[1].trim().to_string(),
            corrected: captures[2].trim().to_string(),
            explanation: captures[3].trim().to_string(),
            severity: "moderate".to_string(),
        });
    }

    for captures in vocab_regex().captures_iter(content) {
        vocabulary.push(VocabularyResponse {
            word: captures[1].trim().to_string(),
            translation: captures[2].trim().to_string(),
            context: String::new(),
        });
    }

    let cleaned = correction_regex().replace_all(content, "");
    let cleaned = vocab_regex().replace_all(&cleaned, "");
    let cleaned = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");

    (cleaned, corrections, vocabulary)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_label_handles_full_locale_and_legacy_forms() {
        assert_eq!(language_label("en"), "English");
        assert_eq!(language_label("zh-CN"), "Simplified Chinese");
        assert_eq!(language_label("zh-TW"), "Traditional Chinese");
        assert_eq!(language_label("zh-simplified"), "Simplified Chinese");
        assert_eq!(language_label("ja"), "Japanese");
        assert_eq!(language_label("custom-code"), "custom-code");
    }

    #[test]
    fn chat_completions_url_normalizes_v1_and_trailing_slashes() {
        assert_eq!(
            chat_completions_url("http://127.0.0.1:8080"),
            "http://127.0.0.1:8080/v1/chat/completions"
        );
        assert_eq!(
            chat_completions_url("http://127.0.0.1:8080/"),
            "http://127.0.0.1:8080/v1/chat/completions"
        );
        assert_eq!(
            chat_completions_url("http://127.0.0.1:8080/v1"),
            "http://127.0.0.1:8080/v1/chat/completions"
        );
        assert_eq!(
            chat_completions_url("http://127.0.0.1:8080/v1/"),
            "http://127.0.0.1:8080/v1/chat/completions"
        );
    }

    #[test]
    fn extract_chat_content_handles_valid_and_empty_shapes() {
        let valid = serde_json::json!({
            "choices": [{ "message": { "content": "hello" } }]
        });
        assert_eq!(extract_chat_content(&valid), "hello");
        assert_eq!(extract_chat_content(&serde_json::json!({})), "");
        assert_eq!(extract_chat_content(&serde_json::json!({"choices": []})), "");
    }

    #[test]
    fn transcript_correction_prompt_and_parser_round_trip() {
        let lines = vec![
            TranscriptLine { id: "m1".into(), text: "i went too the store".into() },
            TranscriptLine { id: "m2".into(), text: "All good.".into() },
        ];
        let prompt = build_transcript_correction_prompt(&lines, "zh-CN");
        assert!(prompt.contains("Simplified Chinese"));
        assert!(prompt.contains("i went too the store"));
        assert!(prompt.contains("Never change the id"));

        let reply = "```json\n{\"corrections\":[{\"id\":\"m1\",\"text\":\"I went to the store.\"},{\"id\":\"m2\",\"text\":\"All good.\"},{\"id\":\"nope\",\"text\":\"x\"}]}\n```";
        let corrections = parse_transcript_correction_response(reply, &lines);
        assert_eq!(
            corrections,
            vec![TranscriptCorrection {
                id: "m1".into(),
                original: "i went too the store".into(),
                corrected: "I went to the store.".into(),
            }]
        );

        assert!(parse_transcript_correction_response("not json", &lines).is_empty());
        assert!(parse_transcript_correction_response("{\"corrections\":\"x\"}", &lines).is_empty());
    }

    #[test]
    fn session_chat_prompt_includes_context_and_placeholder() {
        let prompt = build_session_chat_system_prompt("### [1] Launch plan\nLaunch date: March");
        assert!(prompt.contains("### [1] Launch plan"));
        assert!(prompt.contains("cite supporting sessions"));
        assert!(build_session_chat_system_prompt("  ").contains("(no matching sessions found)"));
    }

    #[test]
    fn conversation_prompt_uses_top_weighted_weaknesses_deterministically() {
        let profile = LearningProfile {
            grammar_weaknesses: HashMap::from([
                ("articles".to_string(), 2),
                ("tense".to_string(), 9),
                ("prepositions".to_string(), 5),
                ("plurals".to_string(), 5),
            ]),
            vocabulary_gaps: vec![],
            confidence_areas: vec![],
        };
        let prompt = build_conversation_prompt("zh-CN", "casual_chat", "beginner", Some(&profile));
        assert!(prompt.contains("grammar patterns: tense, plurals, prepositions"));
        assert!(!prompt.contains("articles"));
        assert!(prompt.contains("Simplified Chinese"));
    }

    #[test]
    fn extract_conversation_metadata_parses_markers_and_cleans_reply() {
        let reply = "Nice work! [CORRECTION: I goes → I go (subject-verb agreement)] [VOCAB: journey - 旅行] Keep practicing.";
        let (cleaned, corrections, vocabulary) = extract_conversation_metadata(reply);

        assert_eq!(corrections.len(), 1);
        assert_eq!(corrections[0].original, "I goes");
        assert_eq!(corrections[0].corrected, "I go");
        assert_eq!(corrections[0].explanation, "subject-verb agreement");
        assert_eq!(vocabulary.len(), 1);
        assert_eq!(vocabulary[0].word, "journey");
        assert_eq!(vocabulary[0].translation, "旅行");
        assert!(!cleaned.contains("CORRECTION"));
        assert!(!cleaned.contains("VOCAB"));
        assert!(cleaned.starts_with("Nice work!"));
    }
}
