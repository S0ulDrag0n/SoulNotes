// Incremental Server-Sent Events `data:` line parser.
//
// Both the `/live` relay (`stt_live.rs`) and streaming chat completions
// (`llm.rs`) consume SSE frames that may straddle arbitrary TCP/HTTP chunk
// boundaries. Keeping the framing logic in one place means a split JSON
// payload is never handed to a caller half-finished.

/// Drain every complete `data:` line from `buf` (in place). Comment lines and
/// other SSE fields are ignored. `[DONE]` sentinels are returned verbatim so
/// each caller can decide how to treat them.
pub fn drain_data_lines(buf: &mut Vec<u8>) -> Vec<String> {
    let mut out = Vec::new();
    while let Some(nl) = buf.iter().position(|&b| b == b'\n') {
        let line: Vec<u8> = buf.drain(..=nl).collect();
        if let Some(payload) = data_line_payload(&line) {
            out.push(payload);
        }
    }
    out
}

/// Flush a trailing unterminated line at end-of-stream (some servers omit the
/// final newline on the last `data:` frame).
pub fn flush_data_lines(buf: &mut Vec<u8>) -> Vec<String> {
    if buf.is_empty() {
        return Vec::new();
    }
    let line = std::mem::take(buf);
    data_line_payload(&line).into_iter().collect()
}

fn data_line_payload(line: &[u8]) -> Option<String> {
    let line = String::from_utf8_lossy(line);
    let line = line.trim_end_matches(['\r', '\n']);
    let payload = line.strip_prefix("data:")?.trim();
    if payload.is_empty() {
        None
    } else {
        Some(payload.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payload_split_across_chunks_is_not_emitted_early() {
        let mut buf = Vec::new();
        buf.extend_from_slice(b"data: {\"type\":\"delta\",\"text\":\"Hel");
        assert!(drain_data_lines(&mut buf).is_empty());
        buf.extend_from_slice(b"lo\"}\n\ndata: [DONE]\n\n");
        assert_eq!(
            drain_data_lines(&mut buf),
            vec![
                "{\"type\":\"delta\",\"text\":\"Hello\"}".to_string(),
                "[DONE]".to_string()
            ]
        );
    }

    #[test]
    fn comments_and_crlf_are_ignored() {
        let mut buf = Vec::new();
        buf.extend_from_slice(b": keep-alive\r\nevent: message\r\ndata: {\"a\":1}\r\n\r\n");
        assert_eq!(drain_data_lines(&mut buf), vec!["{\"a\":1}".to_string()]);
    }

    #[test]
    fn flush_emits_unterminated_trailing_frame() {
        let mut buf = b"data: {\"last\":true}".to_vec();
        assert_eq!(
            flush_data_lines(&mut buf),
            vec!["{\"last\":true}".to_string()]
        );
        assert!(buf.is_empty());
    }
}
