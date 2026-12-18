// Model listing commands for OpenAI-compatible and audio.cpp servers.

use crate::util::truncate_chars;

#[derive(serde::Serialize, serde::Deserialize)]
struct OpenAIModelsResponse {
    #[serde(default)]
    data: Vec<OpenAIModel>,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct OpenAIModel {
    id: String,
    #[serde(default)]
    #[allow(dead_code)]
    owned_by: Option<String>,
}

/// Model info returned to the frontend.
#[derive(serde::Serialize)]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub provider: String,
}

/// Normalize a server base URL (with or without trailing slash / `/v1`) to
/// the OpenAI-style model list endpoint.
pub fn models_url(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    let root = trimmed.strip_suffix("/v1").unwrap_or(trimmed);
    format!("{}/v1/models", root)
}

/// Shared model-list fetch: one HTTP path for every provider (auth included).
async fn fetch_models(
    base_url: String,
    api_token: Option<String>,
    provider: &str,
    label: &str,
) -> Result<Vec<ModelInfo>, String> {
    let client = reqwest::Client::new();
    let mut request = client.get(models_url(&base_url));
    if let Some(token) = api_token.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        request = request.bearer_auth(token);
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("Failed to connect to {}: {}", label, e))?;

    if !response.status().is_success() {
        let status = response.status();
        let error_text = response
            .text()
            .await
            .unwrap_or_else(|_| "Unknown error".to_string());
        return Err(format!(
            "{} API error ({}): {}",
            label,
            status,
            truncate_chars(&error_text, 500)
        ));
    }

    let body: OpenAIModelsResponse = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse {} response: {}", label, e))?;

    Ok(body
        .data
        .into_iter()
        .map(|model| ModelInfo {
            id: model.id.clone(),
            name: model.id,
            provider: provider.to_string(),
        })
        .collect())
}

/// Fetch available models from an OpenAI-compatible server.
#[tauri::command]
pub async fn fetch_openai_compatible_models(
    base_url: String,
    api_token: Option<String>,
) -> Result<Vec<ModelInfo>, String> {
    fetch_models(base_url, api_token, "openai-compatible", "OpenAI-compatible server").await
}

/// Fetch available models from the configured STT server (audio.cpp serves the
/// same OpenAI `/v1/models` envelope). The token argument is applied when set.
#[tauri::command]
pub async fn fetch_stt_models(
    base_url: String,
    api_token: Option<String>,
) -> Result<Vec<ModelInfo>, String> {
    fetch_models(base_url, api_token, "audio-cpp", "STT server").await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn models_url_normalizes_base_variants() {
        assert_eq!(models_url("http://host:10109"), "http://host:10109/v1/models");
        assert_eq!(models_url("http://host:10109/"), "http://host:10109/v1/models");
        assert_eq!(models_url("http://host:10109/v1"), "http://host:10109/v1/models");
        assert_eq!(models_url("http://host:10109/v1/"), "http://host:10109/v1/models");
    }
}
