// ---------------------------------------------------------------------------
// stt_live — desktop streaming STT relay into audio.cpp `/live`
// ---------------------------------------------------------------------------
// plans/audiocpp-stt-migration.md Phase 4 successor: the audio.cpp server has
// no WebSocket, but `POST /v1/audio/transcriptions/live` streams deltas while
// the request body is still being pushed (chunked raw PCM in, SSE out on the
// same connection). Browsers cannot drive that shape (fetch request-streaming
// is half-duplex) — a native client can. This module is the desktop's native
// half: JS pushes 16kHz mono PCM16 chunks per utterance over `stt_live_*`
// commands; a tokio task holds the full-duplex reqwest call and forwards the
// upstream SSE payload lines verbatim to the webview through a Channel event.
//
// Lifecycle (mirrors the input_audio_buffer dialect):
//   open   — registers the session; NO upstream call yet (the single model
//            inference lock must not be held while nobody speaks).
//   append — lazily starts one `/live` request on the first chunk; every
//            further chunk is written as a chunked body part.
//   commit — drops the body sender: reqwest sends the terminating chunk; the
//            server finalizes and the pump keeps streaming until `[DONE]`.
//   clear  — aborts the in-flight request (VAD anti-hallucination reset); the
//            server's stream-error path releases the model lock.
//   close  — tears the session down entirely.
//
// Events to JS (Channel<LiveEvent>):
//   Data{payload}            — one upstream SSE `data:` payload, verbatim JSON
//                              (transcript.text.delta / .done — the JS side
//                              fabricates the wire-shaped events from them).
//   Fault{retryable,message} — upstream refused or died. `retryable=false`
//                              means "this server/build cannot do /live" and
//                              the JS side latches back to batch finals-only.
// ---------------------------------------------------------------------------

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::sync::mpsc;

use crate::sse;
use crate::util::truncate_chars;

/// One shared HTTP client with a bounded connect timeout (a dead host must not
/// hang the live relay forever; streaming responses stay open as long as the
/// server keeps sending).
fn http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

/// Liveness of a pump task. Tauri's `JoinHandle` wrapper exposes no
/// `is_finished`, so each task flips this flag false (however it returns) by
/// dropping the guard it holds — that is how finished pumps get reaped.
#[derive(Clone)]
struct PumpAlive(Arc<AtomicBool>);

impl PumpAlive {
    fn new() -> Self {
        Self(Arc::new(AtomicBool::new(true)))
    }
    fn alive(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
    fn guard(&self) -> PumpGuard {
        PumpGuard(self.0.clone())
    }
}

struct PumpGuard(Arc<AtomicBool>);

impl Drop for PumpGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// One live-streaming session (per capture wire-session on the JS side).
struct LiveSession {
    base_url: String,
    model: String,
    language: Option<String>,
    api_token: Option<String>,
    on_event: Channel<LiveEvent>,
    /// Body sender of the CURRENT utterance (None between utterances).
    body_tx: Option<mpsc::UnboundedSender<Vec<u8>>>,
    /// Pump tasks: the current one plus any committing utterance still
    /// streaming its tail (a new utterance must not swallow the previous
    /// utterance's final).
    pumps: Vec<(PumpAlive, tauri::async_runtime::JoinHandle<()>)>,
}

/// Managed state: session id → session. The map itself stays private — the
/// five `stt_live_*` commands below are the only surface.
#[derive(Default)]
pub struct LiveSessions(Mutex<HashMap<String, LiveSession>>);

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LiveEvent {
    /// One upstream SSE payload, verbatim.
    Data { payload: String },
    /// Upstream/transport failure. Non-retryable ⇒ latch off live mode.
    Fault { retryable: bool, message: String },
}

/// Query params for the `/live` route. `language` is omitted when empty or
/// `auto` (server auto-detect); sample_rate is DECLARED TRUTHFULLY: the JS
/// side downsamples the 24kHz pipeline to 16kHz before pushing.
fn live_query(model: &str, language: Option<&str>) -> Vec<(String, String)> {
    let mut q = vec![
        ("model".to_string(), model.to_string()),
        ("sample_rate".to_string(), "16000".to_string()),
        ("channels".to_string(), "1".to_string()),
        ("sample_format".to_string(), "s16le".to_string()),
    ];
    if let Some(lang) = language.map(|l| l.trim()).filter(|l| !l.is_empty() && !l.eq_ignore_ascii_case("auto")) {
        q.push(("language".to_string(), lang.to_string()));
    }
    q
}

/// Pull every complete `data:` payload out of the SSE buffer (in place).
/// Comment lines, non-`data` fields, and the `[DONE]` sentinel are dropped.
fn take_sse_payloads(buf: &mut Vec<u8>) -> Vec<String> {
    sse::drain_data_lines(buf)
        .into_iter()
        .filter(|payload| payload != "[DONE]")
        .collect()
}

/// Forward payloads verbatim; returns false if the webview channel is gone.
fn forward_payloads(payloads: Vec<String>, on_event: &Channel<LiveEvent>) -> bool {
    for payload in payloads {
        if on_event.send(LiveEvent::Data { payload }).is_err() {
            return false;
        }
    }
    true
}

/// True when an HTTP status means "worth retrying" (busy/timeout) rather than
/// "this endpoint cannot do /live" (4xx shapes).
fn fault_retryable(status: u16) -> bool {
    matches!(status, 408 | 425 | 429 | 500..=504)
}

/// Owns ONE `/live` request end to end: streamed body from `rx`, SSE pump to
/// the Channel. Ends on `[DONE]`/stream end, or faults out.
async fn run_utterance(
    base_url: String,
    model: String,
    language: Option<String>,
    api_token: Option<String>,
    rx: mpsc::UnboundedReceiver<Vec<u8>>,
    on_event: Channel<LiveEvent>,
    alive: PumpAlive,
) {
    // Flips `alive` false on any exit path, so `ensure_utterance` can reap us.
    let _guard = alive.guard();

    let fault = |_kind: &'static str, message: String, retryable: bool| {
        let _ = on_event.send(LiveEvent::Fault { retryable, message });
    };

    // Body stream ends (⇒ terminating chunk) when the sender is dropped.
    let body = reqwest::Body::wrap_stream(futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|chunk| (Ok::<_, std::io::Error>(chunk), rx))
    }));

    let url = format!("{}/v1/audio/transcriptions/live", base_url.trim_end_matches('/'));
    let mut req = http_client()
        .post(&url)
        .query(&live_query(&model, language.as_deref()))
        .header(reqwest::header::CONTENT_TYPE, "application/octet-stream");
    if let Some(token) = api_token.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        req = req.bearer_auth(token);
    }

    let stream = match req.body(body).send().await {
        Ok(res) => {
            let status = res.status();
            if !status.is_success() {
                let body_text = res.text().await.unwrap_or_default();
                let detail = if body_text.is_empty() {
                    format!("POST /live -> {}", status.as_u16())
                } else {
                    format!(
                        "POST /live -> {}: {}",
                        status.as_u16(),
                        truncate_chars(&body_text, 240)
                    )
                };
                fault("http", detail, fault_retryable(status.as_u16()));
                return;
            }
            res.bytes_stream()
        }
        Err(err) => {
            // Transport-level failure (dns/refused/reset): the SERVER may be
            // fine — retryable, never latch the feature off for a flake.
            fault("connect", format!("POST /live failed: {err}"), true);
            return;
        }
    };
    // `bytes_stream()` is an opaque (not necessarily Unpin) stream — pin it in
    // place so `StreamExt::next` can poll it.
    let mut stream = std::pin::pin!(stream);

    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = futures_util::StreamExt::next(&mut stream).await {
        match chunk {
            Ok(bytes) => {
                buf.extend_from_slice(&bytes);
                if !forward_payloads(take_sse_payloads(&mut buf), &on_event) {
                    return; // webview gone: drop the body stream, server idles out
                }
            }
            Err(err) => {
                fault("stream", format!("/live stream broke: {err}"), true);
                return;
            }
        }
    }
    // Some servers omit the newline after the last frame; flush it so a final
    // `transcript.text.done` is never dropped at EOF.
    let trailing: Vec<String> = sse::flush_data_lines(&mut buf)
        .into_iter()
        .filter(|payload| payload != "[DONE]")
        .collect();
    let _ = forward_payloads(trailing, &on_event);
}

/// Ensure an utterance request exists; start one on first append after open/commit.
fn ensure_utterance(session: &mut LiveSession) {
    let needs_new = match &session.body_tx {
        Some(tx) => tx.is_closed(),
        None => true,
    };
    if !needs_new {
        return;
    }
    // Reap finished pump tasks; deliberately KEEP a committing utterance's task
    // alive so its final `transcript.text.done` still reaches the wire even
    // though the next utterance is already starting (the two requests
    // serialize on the server's single inference lock).
    session.pumps.retain(|(alive, _)| alive.alive());
    let (tx, rx) = mpsc::unbounded_channel::<Vec<u8>>();
    session.body_tx = Some(tx);
    let alive = PumpAlive::new();
    let handle = tauri::async_runtime::spawn(run_utterance(
        session.base_url.clone(),
        session.model.clone(),
        session.language.clone(),
        session.api_token.clone(),
        rx,
        session.on_event.clone(),
        alive.clone(),
    ));
    session.pumps.push((alive, handle));
}

/// Tear down a session's in-flight utterance(s) — shared by clear/close/replace.
fn abort_session(session: &mut LiveSession) {
    if let Some(tx) = session.body_tx.take() {
        drop(tx);
    }
    for (_, handle) in session.pumps.drain(..) {
        handle.abort();
    }
}

#[tauri::command]
pub fn stt_live_open(
    state: tauri::State<'_, LiveSessions>,
    session_id: String,
    base_url: String,
    model: String,
    language: Option<String>,
    api_token: Option<String>,
    on_event: Channel<LiveEvent>,
) -> Result<(), String> {
    let mut sessions = state.0.lock().map_err(|e| e.to_string())?;
    // Re-opening an existing id must not leak its in-flight pumps/tasks.
    if let Some(mut previous) = sessions.remove(&session_id) {
        abort_session(&mut previous);
    }
    sessions.insert(
        session_id,
        LiveSession {
            base_url,
            model,
            language,
            api_token,
            on_event,
            body_tx: None,
            pumps: Vec::new(),
        },
    );
    Ok(())
}

#[tauri::command]
pub fn stt_live_append(
    state: tauri::State<'_, LiveSessions>,
    session_id: String,
    audio_b64: String,
) -> Result<(), String> {
    let bytes = B64
        .decode(audio_b64.as_bytes())
        .map_err(|e| format!("bad audio_b64: {e}"))?;
    let mut sessions = state.0.lock().map_err(|e| e.to_string())?;
    let session = sessions.get_mut(&session_id).ok_or("unknown session_id")?;
    ensure_utterance(session);
    match session.body_tx.as_ref().map(|tx| tx.send(bytes)) {
        Some(Ok(())) => Ok(()),
        // Sender closed between ensure and send (pump faulted): report a
        // retryable fault — the JS side retries next chunk or latches.
        Some(Err(_)) => {
            let _ = session.on_event.send(LiveEvent::Fault {
                retryable: true,
                message: "utterance task ended mid-push".to_string(),
            });
            Ok(())
        }
        None => Err("session has no body sender".to_string()),
    }
}

#[tauri::command]
pub fn stt_live_commit(state: tauri::State<'_, LiveSessions>, session_id: String) -> Result<(), String> {
    let mut sessions = state.0.lock().map_err(|e| e.to_string())?;
    let session = sessions.get_mut(&session_id).ok_or("unknown session_id")?;
    // Dropping the sender ⇒ stream ends ⇒ terminating chunk ⇒ final done.
    // The pump keeps forwarding events until `[DONE]`.
    if let Some(tx) = session.body_tx.take() {
        drop(tx);
    }
    Ok(())
}

#[tauri::command]
pub fn stt_live_clear(state: tauri::State<'_, LiveSessions>, session_id: String) -> Result<(), String> {
    let mut sessions = state.0.lock().map_err(|e| e.to_string())?;
    let session = sessions.get_mut(&session_id).ok_or("unknown session_id")?;
    // Hard reset: kill every in-flight request (the server's stream-error path
    // releases the model lock) so no stale deltas reach the wire.
    abort_session(session);
    Ok(())
}

#[tauri::command]
pub fn stt_live_close(state: tauri::State<'_, LiveSessions>, session_id: String) -> Result<(), String> {
    let mut sessions = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(mut session) = sessions.remove(&session_id) {
        abort_session(&mut session);
    }
    Ok(())
}

// ---------------------------------------------------------------------
// Tests (pure helpers only — the reqwest/Channel paths need a live server)
// ---------------------------------------------------------------------
#[cfg(test)]
mod tests {
    use super::*;

    fn q_map(model: &str, language: Option<&str>) -> HashMap<String, String> {
        live_query(model, language).into_iter().collect()
    }

    #[test]
    fn live_query_declares_16k_mono_s16le() {
        let q = q_map("nemotron-asr-stream", Some("zh-CN"));
        assert_eq!(q.get("model").map(String::as_str), Some("nemotron-asr-stream"));
        assert_eq!(q.get("sample_rate").map(String::as_str), Some("16000"));
        assert_eq!(q.get("channels").map(String::as_str), Some("1"));
        assert_eq!(q.get("sample_format").map(String::as_str), Some("s16le"));
        assert_eq!(q.get("language").map(String::as_str), Some("zh-CN"));
    }

    #[test]
    fn live_query_omits_empty_or_auto_language() {
        for lang in [Some(""), Some("   "), Some("auto"), Some("AUTO"), None] {
            let q = q_map("m", lang);
            assert!(!q.contains_key("language"), "language must be omitted for {:?}", lang);
        }
    }

    #[test]
    fn sse_payloads_across_chunk_boundaries() {
        let mut buf: Vec<u8> = Vec::new();
        buf.extend_from_slice(b"data: {\"type\":\"transcript.text.delta\",\"delta\":\"Hel");
        // frame not terminated yet — nothing may be emitted
        assert!(take_sse_payloads(&mut buf).is_empty());
        buf.extend_from_slice(b"lo\"}\n\ndata: {\"type\":\"transcript.text.done\",\"text\":\"Hello\"}\n\n");
        let got = take_sse_payloads(&mut buf);
        assert_eq!(got.len(), 2);
        assert!(got[0].contains("\"delta\":\"Hello\""));
        assert!(got[1].contains("transcript.text.done"));
    }

    #[test]
    fn sse_skips_done_comments_and_cr() {
        let mut buf: Vec<u8> = Vec::new();
        buf.extend_from_slice(b": keep-alive\r\ndata: [DONE]\r\n\r\ndata: {\"a\":1}\r\n");
        let got = take_sse_payloads(&mut buf);
        assert_eq!(got, vec!["{\"a\":1}".to_string()]);
    }

    #[test]
    fn busy_and_timeout_are_retryable_route_shapes_are_not() {
        assert!(fault_retryable(503)); // server_busy — lock contention, not a shape problem
        assert!(fault_retryable(500));
        assert!(!fault_retryable(400)); // e.g. offline model entry
        assert!(!fault_retryable(404)); // route absent on this server build
    }

    #[test]
    fn live_event_serializes_with_kind_tag() {
        let json = serde_json::to_value(LiveEvent::Fault { retryable: false, message: "x".into() }).unwrap();
        assert_eq!(json["kind"], "fault");
        assert_eq!(json["retryable"], false);
        let json = serde_json::to_value(LiveEvent::Data { payload: "{\"a\":1}".into() }).unwrap();
        assert_eq!(json["kind"], "data");
        assert_eq!(json["payload"], "{\"a\":1}");
    }
}
