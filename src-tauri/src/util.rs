// Small shared helpers with no domain dependencies.

/// Truncate a string to at most `max` characters (never splits a UTF-8
/// sequence — slicing by byte length can panic on non-ASCII error bodies).
pub fn truncate_chars(input: &str, max: usize) -> String {
    if input.chars().count() <= max {
        return input.to_string();
    }
    let mut out: String = input.chars().take(max).collect();
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_chars_keeps_short_text() {
        assert_eq!(truncate_chars("hello", 10), "hello");
    }

    #[test]
    fn truncate_chars_handles_multibyte_boundaries() {
        let long = "错误消息".repeat(100);
        let out = truncate_chars(&long, 10);
        assert_eq!(out.chars().count(), 11); // 10 chars + ellipsis
        assert!(out.ends_with('…'));
    }
}
