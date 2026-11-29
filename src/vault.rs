use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use rand::RngCore;
use std::fs;
use std::path::Path;
use std::sync::OnceLock;

static GLOBAL: OnceLock<Vault> = OnceLock::new();
const SEAL_PREFIX: &str = "enc1:";

#[derive(Clone)]
pub struct Vault {
    cipher: Aes256Gcm,
}

impl Vault {
    pub fn new(data_dir: &Path) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let key_path = data_dir.join("master.key");
        let key_bytes = if key_path.exists() {
            let hex_str = fs::read_to_string(&key_path)?.trim().to_string();
            hex::decode(hex_str)?
        } else {
            let mut key = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut key);
            fs::create_dir_all(data_dir)?;
            fs::write(&key_path, hex::encode(key))?;
            restrict_permissions(&key_path);
            key.to_vec()
        };

        restrict_permissions(&key_path);
        if key_bytes.len() != 32 {
            return Err("Master key must be exactly 32 bytes (256 bits)".into());
        }

        let cipher = Aes256Gcm::new_from_slice(&key_bytes)
            .map_err(|e| format!("Failed to initialize cipher: {}", e))?;

        Ok(Self { cipher })
    }

    pub fn encrypt(&self, plaintext: &str) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
        let mut iv = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut iv);
        let nonce = Nonce::from_slice(&iv);

        let ciphertext_and_tag = self
            .cipher
            .encrypt(nonce, plaintext.as_bytes())
            .map_err(|e| format!("Encryption error: {}", e))?;

        let mut payload = Vec::with_capacity(12 + ciphertext_and_tag.len());
        payload.extend_from_slice(&iv);
        payload.extend_from_slice(&ciphertext_and_tag);

        Ok(BASE64.encode(payload))
    }

    pub fn decrypt(&self, encrypted_b64: &str) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
        let payload = BASE64.decode(encrypted_b64.trim())?;
        if payload.len() < 28 {
            return Err("Encrypted payload too short (must contain 12-byte IV + 16-byte tag)".into());
        }

        let (iv, ciphertext_and_tag) = payload.split_at(12);
        let nonce = Nonce::from_slice(iv);

        let plaintext = self
            .cipher
            .decrypt(nonce, ciphertext_and_tag)
            .map_err(|e| format!("Decryption authentication failed: {}", e))?;

        Ok(String::from_utf8(plaintext)?)
    }
}


/// Owner-only access (0600) for secret files on Unix.
pub fn restrict_permissions(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

impl Vault {
    /// Makes this vault available to `seal_setting` / `open_setting`.
    pub fn install_global(&self) {
        let _ = GLOBAL.set(self.clone());
    }

    /// Encrypts a value for storage in the `settings` table. Empty values stay empty.
    /// Fails closed: if the vault is unavailable or encryption fails, nothing is stored in plaintext.
    pub fn seal_setting(plain: &str) -> Result<String, String> {
        if plain.is_empty() || plain.starts_with(SEAL_PREFIX) {
            return Ok(plain.to_string());
        }
        match GLOBAL.get() {
            Some(v) => v
                .encrypt(plain)
                .map(|c| format!("{SEAL_PREFIX}{c}"))
                .map_err(|_| "Could not encrypt the value".to_string()),
            #[cfg(test)]
            None => Ok(plain.to_string()),
            #[cfg(not(test))]
            None => Err("Secrets vault is not initialised".to_string()),
        }
    }

    /// Reverses `seal_setting`. Legacy plaintext values are returned unchanged.
    pub fn open_setting(raw: &str) -> String {
        match raw.strip_prefix(SEAL_PREFIX) {
            Some(b64) => GLOBAL.get().and_then(|v| v.decrypt(b64).ok()).unwrap_or_default(),
            None => raw.to_string(),
        }
    }

    pub fn is_sealed(raw: &str) -> bool {
        raw.starts_with(SEAL_PREFIX)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_roundtrip_and_legacy_plaintext() {
        let dir = std::env::temp_dir().join(format!("webdep-vault-test-{}", std::process::id()));
        let v = Vault::new(&dir).unwrap();
        v.install_global();
        let sealed = Vault::seal_setting("ghp_secret").unwrap();
        assert!(Vault::is_sealed(&sealed));
        assert!(!sealed.contains("ghp_secret"));
        assert_eq!(Vault::open_setting(&sealed), "ghp_secret");
        assert_eq!(Vault::open_setting("legacy-plain"), "legacy-plain");
        assert_eq!(Vault::seal_setting("").unwrap(), "");
        let _ = std::fs::remove_dir_all(dir);
    }
}
