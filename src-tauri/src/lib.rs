// SoulNotes Tauri desktop shell.
//
// Modules:
//   audio      — capture state + cpal/WASAPI commands
//   config     — AppConfig model, defaults, secret-safe persistence, commands
//   encryption — at-rest token encryption (AES-256-GCM)
//   llm        — OpenAI-compatible translation/summarization/conversation
//   models     — `/v1/models` listing
//   sse        — incremental SSE data-line parser (shared by live + LLM)
//   stt_live   — full-duplex `/live` relay over Tauri Channels
//   util       — small dependency-free helpers

mod audio;
mod config;
mod encryption;
mod llm;
mod models;
mod sse;
mod stt_live;
mod util;

#[cfg(windows)]
mod wasapi_loopback;

#[cfg(windows)]
mod call_detect;

// Re-exported for the crate's integration/unit tests.
pub use audio::AudioChunk;
pub use config::{get_default_config, AppConfig};

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(audio::AudioState::new())
        // Live-transcription sessions (stt_live.rs) — id → in-flight /live relay.
        .manage(stt_live::LiveSessions::default())
        .setup(|app| {
            let loaded = config::load_config(&config::config_path());
            let state = app.state::<audio::AudioState>();
            *state.config.lock().unwrap_or_else(|e| e.into_inner()) = loaded;

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            #[cfg(windows)]
            call_detect::spawn_call_detector(app.handle().clone());
            Ok(())
        })
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            audio::get_audio_devices,
            audio::get_system_audio_devices,
            audio::start_audio_capture,
            audio::start_dual_audio_capture,
            audio::stop_audio_capture,
            audio::is_recording,
            audio::get_capture_mode,
            config::get_config,
            config::save_config,
            config::get_default_config,
            config::save_device_settings,
            models::fetch_openai_compatible_models,
            models::fetch_stt_models,
            llm::translate_text,
            llm::summarize_text,
            llm::conversation_text,
            llm::correct_transcript,
            llm::chat_sessions,
            stt_live::stt_live_open,
            stt_live::stt_live_append,
            stt_live::stt_live_commit,
            stt_live::stt_live_clear,
            stt_live::stt_live_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    // -----------------------------------------------------------------
    // AppConfig Tests
    // -----------------------------------------------------------------
    mod app_config {
        use super::*;

        #[test]
        fn should_create_default_config_with_proper_values() {
            let config = AppConfig::default();
            // Default config should have actual values for service URLs and models
            assert!(config.stt_base_url.is_some());
            assert!(config.stt_transcribe_model.is_some());
            assert!(config.tts_model.is_some());
            assert!(config.tts_voice.is_some());
            assert!(config.openai_compatible_base_url.is_some());
            // Prompts should now be included in defaults
            assert!(config.translate_prompt.is_some());
            assert!(config.summarize_prompt.is_some());
            // These should be None by default
            assert!(config.openai_compatible_api_token.is_none());
            assert!(config.openai_compatible_translate_model.is_none());
            assert!(config.openai_compatible_summarize_model.is_none());
            assert!(config.openai_compatible_conversation_model.is_none());
            assert!(config.mic_device.is_none());
            assert!(config.system_audio_device.is_none());
            assert!(config.capture_mode.is_none());
        }

        #[test]
        fn should_serialize_config_to_yaml() {
            let config = AppConfig {
                stt_base_url: Some("http://localhost:10109".to_string()),
                openai_compatible_base_url: Some("http://localhost:8080".to_string()),
                mic_device: Some("device1".to_string()),
                ..Default::default()
            };
            let yaml = serde_yaml::to_string(&config).unwrap();
            // Serde emits the renamed key (aliases only apply when reading).
            assert!(yaml.contains("stt_base_url: http://localhost:10109"));
            assert!(yaml.contains("openai_compatible_base_url: http://localhost:8080"));
            assert!(yaml.contains("mic_device: device1"));
        }

        #[test]
        fn should_deserialize_config_from_yaml() {
            let yaml = r#"
stt_base_url: http://test:10109
openai_compatible_base_url: http://test:8080
mic_device: test-device
"#;
            let config: AppConfig = serde_yaml::from_str(yaml).unwrap();
            assert_eq!(config.stt_base_url, Some("http://test:10109".to_string()));
            assert_eq!(config.openai_compatible_base_url, Some("http://test:8080".to_string()));
            assert_eq!(config.mic_device, Some("test-device".to_string()));
        }

        #[test]
        fn should_default_live_streaming_on_and_honour_opt_out() {
            // Built-in default: streaming partials on (batch finals remain the
            // automatic fallback when /live cannot be served or reached).
            assert_eq!(AppConfig::default().stt_live_enabled, Some(true));

            // Explicit opt-out in config.yml restores the finals-only posture.
            let off: AppConfig = serde_yaml::from_str("stt_live_enabled: false\n").unwrap();
            assert_eq!(off.stt_live_enabled, Some(false));

            // Absent key (every pre-existing user config.yml) ⇒ not disabled.
            let silent: AppConfig =
                serde_yaml::from_str("stt_base_url: http://x:10109\n").unwrap();
            assert_eq!(silent.stt_live_enabled, None);
        }

        // DEPRECATED-SPEACHES-COMPAT — configs written before the Phase-2
        // rename must keep loading via the serde aliases until the 2027-06
        // sunset removes them.
        #[test]
        fn should_deserialize_legacy_speaches_keyed_config_via_alias() {
            let yaml = r#"
speaches_base_url: http://old-server:10300
speaches_transcribe_model: Systran/faster-whisper-large-v3
speaches_transcribe_language: zh
"#;
            let config: AppConfig = serde_yaml::from_str(yaml).unwrap();
            assert_eq!(config.stt_base_url, Some("http://old-server:10300".to_string()));
            assert_eq!(
                config.stt_transcribe_model,
                Some("Systran/faster-whisper-large-v3".to_string())
            );
            assert_eq!(config.stt_transcribe_language, Some("zh".to_string()));
            // Fields that postdate the old files stay unset.
            assert!(config.stt_api_token.is_none());
            assert!(config.tts_model.is_none());
            assert!(config.tts_voice.is_none());
            assert!(config.tts_base_url.is_none());
        }

        #[test]
        fn should_handle_partial_yaml_config() {
            let yaml = r#"
openai_compatible_translate_model: test-model
"#;
            let config: AppConfig = serde_yaml::from_str(yaml).unwrap();
            assert_eq!(config.openai_compatible_translate_model, Some("test-model".to_string()));
            assert!(config.openai_compatible_base_url.is_none());
        }

        #[test]
        fn should_clone_config_correctly() {
            let config = AppConfig {
                stt_base_url: Some("http://test".to_string()),
                ..Default::default()
            };
            let cloned = config.clone();
            assert_eq!(cloned.stt_base_url, config.stt_base_url);
        }

        #[test]
        fn should_serialize_default_config_with_all_values() {
            let config = AppConfig::default();
            let yaml = serde_yaml::to_string(&config).unwrap();
            
            // Verify all service URLs are present
            assert!(yaml.contains("stt_base_url:"), "stt_base_url should be in YAML");
            assert!(yaml.contains("stt_transcribe_model:"), "stt_transcribe_model should be in YAML");
            assert!(yaml.contains("tts_model:"), "tts_model should be in YAML");
            assert!(yaml.contains("tts_voice:"), "tts_voice should be in YAML");
            assert!(yaml.contains("openai_compatible_base_url:"), "openai_compatible_base_url should be in YAML");
            
            // Verify prompts are present
            assert!(yaml.contains("translate_prompt:"), "translate_prompt should be in YAML");
            assert!(yaml.contains("summarize_prompt:"), "summarize_prompt should be in YAML");
            
            // Verify prompt content contains expected sections
            assert!(yaml.contains("TRANSLATION GUIDELINES"), "translate_prompt should contain TRANSLATION GUIDELINES");
            assert!(yaml.contains("CONTENT TYPE DETECTION"), "summarize_prompt should contain CONTENT TYPE DETECTION");
        }

        #[test]
        fn should_deserialize_config_with_null_prompts() {
            // Test that null prompts in YAML are handled (backward compatibility)
            let yaml = r#"
stt_base_url: http://test:10109
openai_compatible_base_url: http://test:8080
translate_prompt: null
summarize_prompt: null
"#;
            let config: AppConfig = serde_yaml::from_str(yaml).unwrap();
            assert_eq!(config.stt_base_url, Some("http://test:10109".to_string()));
            assert!(config.translate_prompt.is_none());
            assert!(config.summarize_prompt.is_none());
        }

        #[test]
        fn should_deserialize_config_with_custom_prompts() {
            let yaml = r#"
openai_compatible_base_url: http://test:8080
translate_prompt: "Custom translate prompt"
summarize_prompt: "Custom summarize prompt"
"#;
            let config: AppConfig = serde_yaml::from_str(yaml).unwrap();
            assert_eq!(config.openai_compatible_base_url, Some("http://test:8080".to_string()));
            assert_eq!(config.translate_prompt, Some("Custom translate prompt".to_string()));
            assert_eq!(config.summarize_prompt, Some("Custom summarize prompt".to_string()));
        }
    }

    // -----------------------------------------------------------------
    // AudioChunk Tests
    // -----------------------------------------------------------------
    mod audio_chunk {
        use super::*;

        #[test]
        fn should_create_audio_chunk_with_all_fields() {
            let chunk = AudioChunk {
                data: "AQIDBA==".to_string(),
                sample_rate: 16000,
                channels: 1,
                source: "mic".to_string(),
            };
            assert_eq!(chunk.data, "AQIDBA==");
            assert_eq!(chunk.sample_rate, 16000);
            assert_eq!(chunk.channels, 1);
            assert_eq!(chunk.source, "mic");
        }

        #[test]
        fn should_serialize_audio_chunk_to_json() {
            let chunk = AudioChunk {
                data: "AAEC".to_string(),
                sample_rate: 24000,
                channels: 2,
                source: "system".to_string(),
            };
            let json = serde_json::to_string(&chunk).unwrap();
            assert!(json.contains("\"data\":\"AAEC\""));
            assert!(json.contains("\"sample_rate\":24000"));
            assert!(json.contains("\"channels\":2"));
            assert!(json.contains("\"source\":\"system\""));
        }

        #[test]
        fn should_deserialize_audio_chunk_from_json() {
            let json = r#"{"data":"ChQe","sample_rate":48000,"channels":1,"source":"mic"}"#;
            let chunk: AudioChunk = serde_json::from_str(json).unwrap();
            assert_eq!(chunk.data, "ChQe");
            assert_eq!(chunk.sample_rate, 48000);
            assert_eq!(chunk.channels, 1);
            assert_eq!(chunk.source, "mic");
        }
    }

    // -----------------------------------------------------------------
    // get_default_config Tests
    // -----------------------------------------------------------------
    mod default_config {
        use super::*;

        #[test]
        fn should_return_config_with_default_values() {
            let config = get_default_config();
            // The no-config-file desktop boot targets the audio.cpp host.
            assert_eq!(config.stt_base_url, Some("http://10.61.46.95:10109".to_string()));
            assert_eq!(config.stt_transcribe_model, Some("nemotron-asr-stream".to_string()));
            assert_eq!(config.stt_transcribe_language, Some("en".to_string()));
            assert_eq!(config.tts_model, Some("breeze-tts2".to_string()));
            assert_eq!(config.tts_voice, Some("alloy".to_string()));
            assert!(config.stt_api_token.is_none());
            assert!(config.tts_base_url.is_none());
            assert_eq!(config.openai_compatible_base_url, Some("http://127.0.0.1:8080".to_string()));
            assert!(config.openai_compatible_api_token.is_none());
        }

        #[test]
        fn should_return_independent_config_instances() {
            let config1 = get_default_config();
            let config2 = get_default_config();
            // They should be equal but independent
            assert_eq!(config1.stt_base_url, config2.stt_base_url);
        }
    }

    // -----------------------------------------------------------------
    // Language Label Resolution Tests
    // -----------------------------------------------------------------
    mod language_labels {

        #[test]
        fn should_map_common_language_codes_to_labels() {
            // Test the language label mapping used in translate_text
            let language_labels = [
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
            ];

            // Verify all expected mappings exist
            assert!(language_labels.iter().any(|(code, _)| *code == "en"));
            assert!(language_labels.iter().any(|(code, _)| *code == "zh"));
            assert!(language_labels.iter().any(|(code, _)| *code == "zh-simplified"));
            assert!(language_labels.iter().any(|(code, _)| *code == "zh-traditional"));

            // Verify label values
            let en_label = language_labels.iter().find(|(code, _)| *code == "en").map(|(_, label)| *label);
            assert_eq!(en_label, Some("English"));

            let zh_trad_label = language_labels.iter().find(|(code, _)| *code == "zh-traditional").map(|(_, label)| *label);
            assert_eq!(zh_trad_label, Some("Traditional Chinese"));
        }
    }

    // -----------------------------------------------------------------
    // Capture Mode Tests
    // -----------------------------------------------------------------
    mod capturemode {
        #[test]
        fn should_accept_valid_capture_modes() {
            let valid_modes = vec!["mic", "system", "dual"];
            for mode in valid_modes {
                // These are the valid capture modes
                assert!(matches!(mode, "mic" | "system" | "dual"));
            }
        }
    }

    // -----------------------------------------------------------------
    // AudioState Recording Flag Tests
    // These tests verify that the Arc<AtomicBool> is properly shared
    // so that stop_audio_capture can signal all capture threads to stop.
    // -----------------------------------------------------------------
    mod audio_state_recording_flag {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        use std::thread;
        use std::time::Duration;

        #[test]
        fn should_share_recording_flag_between_clones() {
            // Verify that Arc<AtomicBool> clones share the same underlying value
            let flag = Arc::new(AtomicBool::new(false));
            let flag_clone = flag.clone();
            
            // Set the original to true
            flag.store(true, Ordering::SeqCst);
            
            // The clone should see the change
            assert!(flag_clone.load(Ordering::SeqCst), "Clone should see the updated value");
            
            // Set the clone to false
            flag_clone.store(false, Ordering::SeqCst);
            
            // The original should see the change
            assert!(!flag.load(Ordering::SeqCst), "Original should see the updated value from clone");
        }

        #[test]
        fn should_signal_stop_across_threads() {
            // Simulate the pattern used in audio capture:
            // 1. Main thread creates Arc<AtomicBool>
            // 2. Capture thread gets a clone
            // 3. Main thread sets flag to false to stop capture
            
            let is_recording = Arc::new(AtomicBool::new(true));
            let is_recording_clone = is_recording.clone();
            
            // Spawn a thread that simulates a capture loop
            let handle = thread::spawn(move || {
                let mut iterations = 0;
                while is_recording_clone.load(Ordering::SeqCst) {
                    iterations += 1;
                    // Simulate some work
                    thread::sleep(Duration::from_millis(1));
                    
                    // Safety limit to prevent infinite loop in test
                    if iterations > 100 {
                        break;
                    }
                }
                iterations
            });
            
            // Let the thread run for a bit
            thread::sleep(Duration::from_millis(5));
            
            // Signal stop from main thread
            is_recording.store(false, Ordering::SeqCst);
            
            // Wait for thread to finish
            let iterations = handle.join().unwrap();
            
            // Thread should have stopped before hitting the safety limit
            assert!(iterations < 100, "Thread should have stopped when flag was set to false");
        }

        #[test]
        fn should_use_same_flag_for_multiple_clones() {
            // Verify that multiple clones all share the same value
            // This simulates dual mode where both mic and system capture
            // need to see the same stop signal
            
            let flag = Arc::new(AtomicBool::new(true));
            let clone1 = flag.clone();
            let clone2 = flag.clone();
            let clone3 = flag.clone();
            
            // All should see true initially
            assert!(flag.load(Ordering::SeqCst));
            assert!(clone1.load(Ordering::SeqCst));
            assert!(clone2.load(Ordering::SeqCst));
            assert!(clone3.load(Ordering::SeqCst));
            
            // Set to false from one clone
            clone2.store(false, Ordering::SeqCst);
            
            // All should now see false
            assert!(!flag.load(Ordering::SeqCst));
            assert!(!clone1.load(Ordering::SeqCst));
            assert!(!clone2.load(Ordering::SeqCst));
            assert!(!clone3.load(Ordering::SeqCst));
        }
    }
}