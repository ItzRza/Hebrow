// Hebrow — client-side E2EE (AES-256-GCM + Argon2id).
//
// Security model:
//   * `encrypt_with_password` / `decrypt_with_password` — E2EE for cloud sync.
//     The key is derived from the user's master password via Argon2id with a
//     random 16-byte salt. Neither the PocketBase host nor any server can
//     decrypt the payload.
//   * `encrypt_with_key` / `decrypt_with_key` — at-rest encryption for local
//     data (session/history), using the machine-local session key from
//     `state::load_or_create_session_key`.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

pub const SALT_LEN: usize = 16;
pub const NONCE_LEN: usize = 12;
pub const KEY_LEN: usize = 32;

#[derive(Debug, thiserror::Error)]
pub enum CryptoError {
    #[error("encryption failed: {0}")]
    Encrypt(String),
    #[error("decryption failed: {0}")]
    Decrypt(String),
    #[error("invalid key length")]
    InvalidKey,
    #[error("bad base64: {0}")]
    Base64(#[from] base64::DecodeError),
}

/// An authenticated, self-describing encrypted payload.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptedBlob {
    pub version: u8,
    /// base64 salt (16 bytes).
    pub salt: String,
    /// base64 nonce (12 bytes).
    pub nonce: String,
    /// base64 ciphertext + GCM tag.
    pub ciphertext: String,
}

fn osrng_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes
}

/// Derives a 32-byte key from a master password using Argon2id.
/// 64 MiB memory, 3 iterations, 4 lanes — OWASP-recommended parameters.
pub fn derive_key(master_password: &str, salt: &[u8]) -> Result<[u8; KEY_LEN], CryptoError> {
    let params = Params::new(64 * 1024, 3, 4, Some(KEY_LEN))
        .map_err(|e| CryptoError::Encrypt(e.to_string()))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0u8; KEY_LEN];
    argon2
        .hash_password_into(master_password.as_bytes(), salt, &mut key)
        .map_err(|e| CryptoError::Encrypt(e.to_string()))?;
    Ok(key)
}

/// E2EE encrypt with a master password (generates a fresh random salt).
pub fn encrypt_with_password(
    plaintext: &[u8],
    password: &str,
) -> Result<EncryptedBlob, CryptoError> {
    let salt = osrng_bytes::<SALT_LEN>();
    let mut key = derive_key(password, &salt)?;
    let blob = encrypt_with_key_impl(plaintext, &key, &salt)?;
    key.zeroize();
    Ok(blob)
}

/// E2EE decrypt with a master password.
pub fn decrypt_with_password(blob: &EncryptedBlob, password: &str) -> Result<Vec<u8>, CryptoError> {
    let salt = B64.decode(&blob.salt)?;
    let mut key = derive_key(password, &salt)?;
    let out = decrypt_with_key_impl(blob, &key)?;
    key.zeroize();
    Ok(out)
}

/// At-rest encrypt using an already-derived 32-byte key.
pub fn encrypt_with_key(plaintext: &[u8], key: &[u8]) -> Result<EncryptedBlob, CryptoError> {
    let salt = osrng_bytes::<SALT_LEN>();
    encrypt_with_key_impl(plaintext, key, &salt)
}

/// At-rest decrypt using an already-derived 32-byte key.
pub fn decrypt_with_key(blob: &EncryptedBlob, key: &[u8]) -> Result<Vec<u8>, CryptoError> {
    decrypt_with_key_impl(blob, key)
}

fn encrypt_with_key_impl(
    plaintext: &[u8],
    key: &[u8],
    salt: &[u8],
) -> Result<EncryptedBlob, CryptoError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| CryptoError::InvalidKey)?;
    let nonce_bytes = osrng_bytes::<NONCE_LEN>();
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext)
        .map_err(|e| CryptoError::Encrypt(e.to_string()))?;
    Ok(EncryptedBlob {
        version: 1,
        salt: B64.encode(salt),
        nonce: B64.encode(nonce_bytes),
        ciphertext: B64.encode(ciphertext),
    })
}

fn decrypt_with_key_impl(blob: &EncryptedBlob, key: &[u8]) -> Result<Vec<u8>, CryptoError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| CryptoError::InvalidKey)?;
    let nonce_bytes = B64.decode(&blob.nonce)?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = B64.decode(&blob.ciphertext)?;
    cipher
        .decrypt(nonce, ciphertext.as_ref())
        .map_err(|e| CryptoError::Decrypt(e.to_string()))
}

/// SHA-256 hex digest (integrity helper).
pub fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

// ---------------------------------------------------------------------------
// Tauri commands (exposed to the shell UI)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn encrypt_text(text: String, master_password: String) -> Result<EncryptedBlob, String> {
    encrypt_with_password(text.as_bytes(), &master_password).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn decrypt_text(blob: EncryptedBlob, master_password: String) -> Result<String, String> {
    let plain = decrypt_with_password(&blob, &master_password).map_err(|e| e.to_string())?;
    String::from_utf8(plain).map_err(|e| e.to_string())
}

/// Derives the AES key from (master_password, base64 salt) and returns it as
/// base64. Used to pre-seed the E2EE key before syncing bookmarks/tabs/notes.
#[tauri::command]
pub fn derive_key_hex(master_password: String, salt: String) -> Result<String, String> {
    let salt = B64.decode(&salt).map_err(|e| e.to_string())?;
    let key = derive_key(&master_password, &salt).map_err(|e| e.to_string())?;
    Ok(B64.encode(key))
}
