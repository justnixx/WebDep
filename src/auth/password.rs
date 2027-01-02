use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use rand::RngCore;

pub fn hash_password(password: &str) -> Result<String, String> {
    let salt = SaltString::generate(&mut OsRng);
    let argon2 = Argon2::default();
    let hash = argon2
        .hash_password(password.as_bytes(), &salt)
        .map_err(|e| e.to_string())?;
    Ok(hash.to_string())
}

pub fn verify_password(password: &str, hash_str: &str) -> bool {
    if let Ok(parsed) = PasswordHash::new(hash_str) {
        Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok()
    } else {
        false
    }
}

/// Checking a password is slow on purpose. Done on the threads that answer requests, a flood of
/// sign-ins would stop the whole panel, so it runs beside them and only two at a time.
static AT_ONCE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

/// `verify_password` for request handlers. Without a hash (an unknown user) it takes as long as
/// with one, so the time of an answer doesn't tell which accounts exist.
pub async fn verify_password_apart(password: &str, hash: Option<&str>) -> bool {
    static NOBODY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    let (password, hash) = (password.to_string(), hash.map(str::to_string));
    let _turn = AT_ONCE.acquire().await;
    tokio::task::spawn_blocking(move || match hash {
        Some(hash) => verify_password(&password, &hash),
        None => {
            verify_password(&password, NOBODY.get_or_init(|| hash_password("nobody").unwrap_or_default()));
            false
        }
    })
    .await
    .unwrap_or(false)
}

/// `hash_password` for request handlers.
pub async fn hash_password_apart(password: &str) -> Result<String, String> {
    let password = password.to_string();
    let _turn = AT_ONCE.acquire().await;
    tokio::task::spawn_blocking(move || hash_password(&password)).await.map_err(|e| e.to_string())?
}

pub fn random_token(byte_len: usize) -> String {
    let mut bytes = vec![0u8; byte_len];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

pub fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.bytes().zip(b.bytes()) {
        diff |= x ^ y;
    }
    diff == 0
}


