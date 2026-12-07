use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use aes_gcm::{
    Aes256Gcm, Key, Nonce,
    aead::{Aead, AeadCore, KeyInit, OsRng as AeadOsRng},
};
use anyhow::{Result, anyhow, bail};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use data_encoding::{BASE32, BASE64};
use rand::{TryRngCore, rngs::OsRng};
use subtle::ConstantTimeEq;
use tokio::time::sleep;
use totp_lite::{DEFAULT_STEP, Sha1, totp_custom};
use user_models::{UserTwoFactorInformation, UserTwoFactorInformationBackupCode};

const TOTP_CODE_DIGITS: u32 = 6;
const BACKUP_CODE_LENGTH: usize = 8;
const TOTP_SECRET_LENGTH: usize = 20;

pub(crate) async fn verify_with_minimum_time<F, T>(min_duration: Duration, operation: F) -> T
where
    F: FnOnce() -> T,
{
    let start = Instant::now();
    let result = operation();
    let elapsed = start.elapsed();

    if elapsed < min_duration {
        let sleep_time = min_duration - elapsed;
        sleep(sleep_time).await;
    }

    result
}

pub(crate) fn generate_totp_secret() -> String {
    common_utils::generate_session_id(Some(TOTP_SECRET_LENGTH))
}

pub(crate) fn verify_totp_code(code: &str, secret: &str) -> Option<i64> {
    let secret_bytes = match BASE32.decode(secret.as_bytes()) {
        Ok(bytes) => bytes,
        Err(_) => vec![0; TOTP_SECRET_LENGTH],
    };

    let current_step = (SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        / DEFAULT_STEP) as i64;

    let mut matched_step = None;

    for step in [current_step - 1, current_step, current_step + 1] {
        let step_start_time = step as u64 * DEFAULT_STEP;
        let expected_code = totp_custom::<Sha1>(
            DEFAULT_STEP,
            TOTP_CODE_DIGITS,
            &secret_bytes,
            step_start_time,
        );

        let is_equal: bool = expected_code.as_bytes().ct_eq(code.as_bytes()).into();
        if is_equal {
            matched_step = Some(step);
        }
    }

    matched_step
}

fn generate_backup_codes(count: u8) -> Vec<String> {
    let mut rng = OsRng;
    (0..count)
        .map(|_| {
            (0..BACKUP_CODE_LENGTH)
                .map(|_| {
                    let chars = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
                    let mut random_byte = [0u8; 1];
                    rng.try_fill_bytes(&mut random_byte)
                        .expect("Failed to generate random byte");
                    let idx = (random_byte[0] as usize) % chars.len();
                    chars[idx] as char
                })
                .collect()
        })
        .collect()
}

pub(crate) fn generate_hashed_backup_codes(
    count: u8,
) -> (Vec<String>, Vec<UserTwoFactorInformationBackupCode>) {
    let backup_codes = generate_backup_codes(count);
    let hashed_backup_codes = backup_codes
        .iter()
        .map(|code| UserTwoFactorInformationBackupCode {
            used_at: None,
            code: hash_backup_code(code),
        })
        .collect();
    (backup_codes, hashed_backup_codes)
}

pub(crate) fn encrypt_totp_secret(secret: &str, key: &str) -> Result<String> {
    let key_hash = ring::digest::digest(&ring::digest::SHA256, key.as_bytes());
    let cipher_key = Key::<Aes256Gcm>::from_slice(key_hash.as_ref());
    let cipher = Aes256Gcm::new(cipher_key);

    let nonce = Aes256Gcm::generate_nonce(&mut AeadOsRng);

    let ciphertext = cipher
        .encrypt(&nonce, secret.as_bytes())
        .map_err(|e| anyhow!("Encryption failed: {}", e))?;

    let mut result = nonce.to_vec();
    result.extend_from_slice(&ciphertext);
    Ok(BASE64.encode(&result))
}

pub(crate) fn decrypt_totp_secret(encrypted_secret: &str, key: &str) -> Result<String> {
    let encrypted_bytes = BASE64.decode(encrypted_secret.as_bytes())?;

    if encrypted_bytes.len() < 12 {
        bail!("Invalid encrypted data: too short");
    }

    let key_hash = ring::digest::digest(&ring::digest::SHA256, key.as_bytes());
    let cipher_key = Key::<Aes256Gcm>::from_slice(key_hash.as_ref());
    let cipher = Aes256Gcm::new(cipher_key);

    let (nonce_bytes, cipher_text) = encrypted_bytes.split_at(12);
    let nonce = Nonce::from_slice(nonce_bytes);

    let plaintext = cipher
        .decrypt(nonce, cipher_text)
        .map_err(|e| anyhow!("Decryption failed: {}", e))?;

    String::from_utf8(plaintext).map_err(|e| anyhow!("Invalid UTF-8: {}", e))
}

fn hash_backup_code(code: &str) -> String {
    let salt = SaltString::generate();
    Argon2::default()
        .hash_password(code.as_bytes(), &salt)
        .unwrap()
        .to_string()
}

pub(crate) fn find_unused_backup_code(
    two_factor_info: &UserTwoFactorInformation,
    code: &str,
) -> Option<usize> {
    let mut matched_index = None;

    for (index, backup_code) in two_factor_info.backup_codes.iter().enumerate() {
        let is_unused = backup_code.used_at.is_none();
        let code_matches = verify_backup_code(code, &backup_code.code);

        if is_unused && code_matches && matched_index.is_none() {
            matched_index = Some(index);
        }
    }

    matched_index
}

fn verify_backup_code(code: &str, hash: &str) -> bool {
    if let Ok(parsed_hash) = PasswordHash::new(hash) {
        Argon2::default()
            .verify_password(code.as_bytes(), &parsed_hash)
            .is_ok()
    } else {
        false
    }
}
