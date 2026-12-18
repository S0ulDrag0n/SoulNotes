// Encryption module for secure storage of sensitive data like API tokens.
// Uses AES-256-GCM with a machine-specific key derived from the machine ID.
//
// Current format: "enc:v2:aes256gcm:<base64(nonce || ciphertext)>" with a
// random 96-bit nonce per encryption (nonce reuse breaks GCM confidentiality
// and authenticity).
// Legacy format:  "enc:v1:aes256gcm:<base64(ciphertext)>" used a fixed nonce
// derived from the key. It is still decrypted for backward compatibility with
// config files written by older builds; the next save upgrades it to v2.

use aes_gcm::{
    aead::{Aead, KeyInit, OsRng, rand_core::RngCore},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use sha2::{Digest, Sha256};

/// Prefix for newly encrypted tokens in config.
const ENCRYPTED_PREFIX: &str = "enc:v2:aes256gcm:";
/// Legacy prefix (fixed nonce) — decrypt-only.
const LEGACY_ENCRYPTED_PREFIX: &str = "enc:v1:aes256gcm:";
/// Application salt for key derivation.
const APP_SALT: &[u8] = b"SoulNotes-Encryption-Salt-v1";
const NONCE_LEN: usize = 12;

/// Get a machine-specific key for encryption.
/// Uses the machine ID combined with an application salt.
fn get_machine_key() -> Result<[u8; 32], String> {
    let machine_id = machine_uid::get()
        .map_err(|e| format!("Failed to get machine ID: {}", e))?;

    let mut hasher = Sha256::new();
    hasher.update(machine_id.as_bytes());
    hasher.update(APP_SALT);

    let key = hasher.finalize();
    Ok(key.into())
}

fn new_cipher() -> Result<(Aes256Gcm, [u8; 32]), String> {
    let key = get_machine_key()?;
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|e| format!("Failed to create cipher: {}", e))?;
    Ok((cipher, key))
}

/// Encrypt a token using AES-256-GCM with a random nonce.
/// Returns a base64-encoded string with the v2 prefix; empty input stays empty.
pub fn encrypt_token(token: &str) -> Result<String, String> {
    if token.is_empty() {
        return Ok(String::new());
    }

    let (cipher, _key) = new_cipher()?;

    // Random 96-bit nonce, stored in front of the ciphertext.
    let mut nonce_bytes = [0u8; NONCE_LEN];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from(nonce_bytes);

    let ciphertext = cipher
        .encrypt(&nonce, token.as_bytes())
        .map_err(|e| format!("Encryption failed: {}", e))?;

    let mut payload = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    payload.extend_from_slice(&nonce_bytes);
    payload.extend_from_slice(&ciphertext);
    Ok(format!("{}{}", ENCRYPTED_PREFIX, BASE64.encode(payload)))
}

/// Decrypt a token that was encrypted with encrypt_token (v2) or the legacy
/// deterministic v1 format.
/// Returns None for empty input (or a missing token); returns Some(plaintext)
/// for plain-text backward compatibility.
pub fn decrypt_token(token: &str) -> Result<Option<String>, String> {
    if token.is_empty() {
        return Ok(None);
    }

    if let Some(encoded) = token.strip_prefix(ENCRYPTED_PREFIX) {
        let payload = BASE64
            .decode(encoded)
            .map_err(|e| format!("Base64 decode failed: {}", e))?;
        if payload.len() <= NONCE_LEN {
            return Err("Encrypted token payload is truncated".to_string());
        }
        let (nonce_bytes, ciphertext) = payload.split_at(NONCE_LEN);
        let mut nonce_array = [0u8; NONCE_LEN];
        nonce_array.copy_from_slice(nonce_bytes);
        let nonce = Nonce::from(nonce_array);
        let (cipher, _key) = new_cipher()?;
        let plaintext = cipher
            .decrypt(&nonce, ciphertext)
            .map_err(|e| format!("Decryption failed: {}", e))?;
        return String::from_utf8(plaintext)
            .map(Some)
            .map_err(|e| format!("Invalid UTF-8 in decrypted token: {}", e));
    }

    if let Some(encoded) = token.strip_prefix(LEGACY_ENCRYPTED_PREFIX) {
        let ciphertext = BASE64
            .decode(encoded)
            .map_err(|e| format!("Base64 decode failed: {}", e))?;
        let (cipher, key) = new_cipher()?;
        // Legacy fixed nonce: first 12 bytes of SHA-256(key).
        let mut nonce_bytes = [0u8; NONCE_LEN];
        let key_hash = Sha256::digest(&key);
        nonce_bytes.copy_from_slice(&key_hash[..NONCE_LEN]);
        let nonce = Nonce::from(nonce_bytes);
        let plaintext = cipher
            .decrypt(&nonce, ciphertext.as_slice())
            .map_err(|e| format!("Decryption failed: {}", e))?;
        return String::from_utf8(plaintext)
            .map(Some)
            .map_err(|e| format!("Invalid UTF-8 in decrypted token: {}", e));
    }

    // Not encrypted - return as-is for backward compatibility.
    Ok(Some(token.to_string()))
}

/// Check if a token uses any encrypted format.
pub fn is_encrypted(token: &str) -> bool {
    token.starts_with(ENCRYPTED_PREFIX) || token.starts_with(LEGACY_ENCRYPTED_PREFIX)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Produce a legacy (v1, fixed-nonce) ciphertext for backward-compat tests.
    fn encrypt_legacy(token: &str) -> String {
        let (cipher, key) = new_cipher().unwrap();
        let mut nonce_bytes = [0u8; NONCE_LEN];
        let key_hash = Sha256::digest(&key);
        nonce_bytes.copy_from_slice(&key_hash[..NONCE_LEN]);
        let nonce = Nonce::from(nonce_bytes);
        let ciphertext = cipher.encrypt(&nonce, token.as_bytes()).unwrap();
        format!("{}{}", LEGACY_ENCRYPTED_PREFIX, BASE64.encode(ciphertext))
    }

    #[test]
    fn test_encrypt_decrypt_token() {
        let original = "my-secret-api-token-12345";

        let encrypted = encrypt_token(original).expect("Encryption should succeed");

        assert!(encrypted.starts_with(ENCRYPTED_PREFIX));
        assert!(is_encrypted(&encrypted));
        assert_ne!(encrypted, original);

        let decrypted = decrypt_token(&encrypted).expect("Decryption should succeed");
        assert_eq!(decrypted, Some(original.to_string()));
    }

    #[test]
    fn test_encrypt_empty_token() {
        let encrypted = encrypt_token("").expect("Should handle empty token");
        assert_eq!(encrypted, "");

        let decrypted = decrypt_token("").expect("Should handle empty token");
        assert_eq!(decrypted, None);
    }

    #[test]
    fn test_decrypt_plain_token() {
        let plain = "plain-token";
        let result = decrypt_token(plain).expect("Should handle plain token");
        assert_eq!(result, Some(plain.to_string()));
    }

    #[test]
    fn test_is_encrypted() {
        assert!(is_encrypted("enc:v2:aes256gcm:somebase64data"));
        assert!(is_encrypted("enc:v1:aes256gcm:somebase64data"));
        assert!(!is_encrypted("plain-token"));
        assert!(!is_encrypted(""));
    }

    #[test]
    fn encryption_uses_fresh_nonce_each_time() {
        let token = "test-token";
        let encrypted1 = encrypt_token(token).expect("Should encrypt");
        let encrypted2 = encrypt_token(token).expect("Should encrypt");

        // Random nonce ⇒ different ciphertexts for the same plaintext.
        assert_ne!(encrypted1, encrypted2);
        assert_eq!(decrypt_token(&encrypted1).unwrap(), Some(token.to_string()));
        assert_eq!(decrypt_token(&encrypted2).unwrap(), Some(token.to_string()));
    }

    #[test]
    fn legacy_v1_tokens_still_decrypt() {
        let token = "legacy-secret";
        let legacy = encrypt_legacy(token);
        assert!(is_encrypted(&legacy));
        assert_eq!(
            decrypt_token(&legacy).expect("Legacy decryption should succeed"),
            Some(token.to_string())
        );
    }

    #[test]
    fn tampered_or_truncated_ciphertext_is_rejected() {
        let encrypted = encrypt_token("secret").unwrap();
        let mut tampered = encrypted.clone();
        tampered.push('A');
        assert!(decrypt_token(&tampered).is_err());

        let truncated = format!("{}AAAA", ENCRYPTED_PREFIX);
        assert!(decrypt_token(&truncated).is_err());
    }
}
