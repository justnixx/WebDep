use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::HashMap;
use std::sync::{Mutex, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::db::DbPool;
use super::password::{constant_time_eq, hash_password, random_token, verify_password};
use super::session::Session;
use super::totp::{sync_real_utc_offset, verify_totp_code};
use super::user::{User, USER_COLUMNS};

/// A paired device stays signed in this long (90 days) unless its owner revokes it first.
pub const DEVICE_SESSION_TTL_S: u64 = 60 * 60 * 24 * 90;

pub const ACCESS_REVOKE_CHANNEL: &str = "webdep_access_revoke";
/// Event kind: one or more of a user's sessions were deleted (sign-out or revoke).
pub const SESSIONS_ENDED: &str = "sessions_ended";

/// A session as shown to its owner or an admin (never the secret id itself).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    #[serde(rename = "ref")]
    pub session_ref: String,
    pub created_at: i64,
    pub last_active_at: i64,
    pub expires_at: i64,
    pub ip: String,
    pub user_agent: String,
    pub device: bool,
}

/// What the database stores for a session: the SHA-256 of the id in the browser's cookie. A
/// copy of the database (or a backup of it) therefore holds nothing that can be used to sign in.
/// Prefix of a stored recovery-code fingerprint.
const BACKUP_HASH_PREFIX: &str = "sha256:";

/// Fingerprint of a recovery code, normalised as users may type it (letters and digits, upper-case).
fn backup_code_hash(code: &str) -> String {
    use sha2::{Digest, Sha256};
    let norm: String = code.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_uppercase()).collect();
    hex::encode(Sha256::digest(norm.as_bytes()))
}

/// The JSON stored for a set of recovery codes: fingerprints only, never the codes.
pub fn hash_backup_codes(codes: &[String]) -> String {
    let hashed: Vec<String> = codes.iter().map(|c| format!("{BACKUP_HASH_PREFIX}{}", backup_code_hash(c))).collect();
    serde_json::to_string(&hashed).unwrap_or_else(|_| "[]".to_string())
}

pub fn session_key(session_id: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(session_id.as_bytes()))
}

/// Short, non-reversible reference for a session id.
pub fn session_ref(session_id: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(session_id.as_bytes()))[..16].to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessRevocationEvent {
    pub kind: String,
    pub user_id: i64,
    pub scope_type: Option<String>,
    pub scope_id: Option<i64>,
    pub reason: String,
    pub ts: i64,
}

async fn publish_revocation(db: &DbPool, event: &AccessRevocationEvent) {
    if let Ok(payload) = serde_json::to_string(event) {
        let _ = sqlx::query("SELECT pg_notify($1, $2)")
            .bind(ACCESS_REVOKE_CHANNEL)
            .bind(&payload)
            .execute(db)
            .await;
    }
}

#[derive(Clone, Default)]
pub(crate) struct FailureRecord {
    pub(crate) count: u32,
    pub(crate) first_at_s: u64,
    pub(crate) locked_until_s: u64,
}

const PRESENCE_TTL_MS: u64 = 95_000;

/// A pending app pairing: who signed in on the web, and the fingerprint (PKCE challenge) of the
/// secret only the app knows. The device token is made when the app redeems the code, never earlier.
pub(crate) struct PairEntry {
    pub user_id: i64,
    pub name: String,
    pub challenge: String,
    pub ip: String,
    pub expires_s: u64,
}

pub const PAIR_CODE_TTL_S: u64 = 60;
const PAIR_CODE_CAP: usize = 200;

/// Pending pairing codes, kept in memory only.
#[derive(Default)]
pub(crate) struct PairCodes(Mutex<HashMap<String, PairEntry>>);

impl PairCodes {
    /// Remembers a code until its `expires_s`. Expired codes are dropped on the way; a full table
    /// refuses new codes, so it cannot be used to grow memory.
    pub fn put(&self, code: String, entry: PairEntry, now: u64) -> bool {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, e| e.expires_s > now);
        if map.len() >= PAIR_CODE_CAP {
            return false;
        }
        map.insert(code, entry);
        true
    }

    /// Takes a code out for good: it can be tried once, right or wrong.
    pub fn take(&self, code: &str, now: u64) -> Option<PairEntry> {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(code).filter(|e| e.expires_s > now)
    }
}

pub struct Auth {
    pub(crate) db: DbPool,
    pub session_ttl_s: u64,
    pub session_idle_timeout_s: u64,
    pub force_secure_cookies: bool,
    pub(crate) mfa_challenges: Mutex<HashMap<String, (i64, u64)>>,
    pub(crate) passkey_challenges: Mutex<HashMap<String, (Option<i64>, String, u64)>>,
    pub(crate) failures: Mutex<HashMap<String, FailureRecord>>,
    /// One-time codes that let the iOS app collect a device token after a web sign-in.
    pub(crate) pair_codes: PairCodes,
    pub(crate) session_cache: RwLock<HashMap<String, (Session, User, u64)>>,
    pub(crate) session_presence: Mutex<HashMap<String, (i64, u64, bool)>>,
    pub(crate) revocation_tx: tokio::sync::broadcast::Sender<AccessRevocationEvent>,
}

impl Auth {
    #[cfg(test)]
    pub fn new(db: DbPool, session_ttl_s: u64) -> Self {
        Self::with_timeouts(db, session_ttl_s, 1800)
    }

    pub fn with_timeouts(db: DbPool, session_ttl_s: u64, session_idle_timeout_s: u64) -> Self {
        std::thread::spawn(|| {
            sync_real_utc_offset();
        });
        let (revocation_tx, _) = tokio::sync::broadcast::channel(128);
        Self {
            db,
            session_ttl_s,
            session_idle_timeout_s,
            force_secure_cookies: false,
            mfa_challenges: Mutex::new(HashMap::new()),
            passkey_challenges: Mutex::new(HashMap::new()),
            failures: Mutex::new(HashMap::new()),
            pair_codes: PairCodes::default(),
            session_cache: RwLock::new(HashMap::new()),
            session_presence: Mutex::new(HashMap::new()),
            revocation_tx,
        }
    }

    pub(crate) fn now_millis() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    }

    pub fn set_session_presence(&self, session_id: &str, user_id: i64, state_str: &str) {
        let now_ms = Self::now_millis();
        if let Ok(mut map) = self.session_presence.lock() {
            map.retain(|_, (_, seen_ms, _)| now_ms.saturating_sub(*seen_ms) <= PRESENCE_TTL_MS);
            match state_str {
                "offline" => {
                    map.remove(session_id);
                }
                "idle" => {
                    map.insert(session_id.to_string(), (user_id, now_ms, false));
                }
                _ => {
                    map.insert(session_id.to_string(), (user_id, now_ms, true));
                }
            }
        }
    }

    pub fn ensure_session_presence(&self, session_id: &str, user_id: i64) {
        let now_ms = Self::now_millis();
        if let Ok(mut map) = self.session_presence.lock() {
            if let Some(entry) = map.get_mut(session_id) {
                if now_ms.saturating_sub(entry.1) >= 15_000 {
                    entry.1 = now_ms;
                }
                return;
            }
            if map.len() > 256 {
                map.retain(|_, (_, seen_ms, _)| now_ms.saturating_sub(*seen_ms) <= PRESENCE_TTL_MS);
            }
            map.insert(session_id.to_string(), (user_id, now_ms, true));
        }
    }

    pub fn clear_user_presence(&self, user_id: i64) {
        self.invalidate_sessions();
        if let Ok(mut map) = self.session_presence.lock() {
            map.retain(|_, (uid, _, _)| *uid != user_id);
        }
    }

    pub fn presence_for_user(&self, user_id: i64) -> String {
        let now_ms = Self::now_millis();
        if let Ok(mut map) = self.session_presence.lock() {
            map.retain(|_, (_, seen_ms, _)| now_ms.saturating_sub(*seen_ms) <= PRESENCE_TTL_MS);
            let mut has_session = false;
            for &(uid, _, active) in map.values() {
                if uid == user_id {
                    if active {
                        return "online".to_string();
                    }
                    has_session = true;
                }
            }
            if has_session {
                return "idle".to_string();
            }
        }
        "offline".to_string()
    }

    pub fn invalidate_sessions(&self) {
        if let Ok(mut cache) = self.session_cache.write() {
            cache.clear();
        }
    }

    pub(crate) fn now_secs() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
    }

    pub fn check_lockout(&self, key: &str) -> Option<u64> {
        let now = Self::now_secs();
        let mut map = self.failures.lock().unwrap();
        if let Some(rec) = map.get_mut(key) {
            if rec.locked_until_s > now {
                return Some(rec.locked_until_s - now);
            }
            if now.saturating_sub(rec.first_at_s) > 600 {
                map.remove(key);
            }
        }
        None
    }

    pub fn record_failure(&self, key: &str) -> Option<u64> {
        let max_attempts = if key.starts_with("2fa:") || key.starts_with("2fa_user:") { 3 } else { 5 };
        self.record_failure_limit(key, max_attempts, 600)
    }

    /// Counts a failure under `key` (failures older than 10 minutes are forgotten) and locks the
    /// key for `lock_s` seconds once `max_attempts` is reached. Returns the lock time when it locks.
    pub fn record_failure_limit(&self, key: &str, max_attempts: u32, lock_s: u64) -> Option<u64> {
        let now = Self::now_secs();
        let mut map = self.failures.lock().unwrap();
        let entry = map.entry(key.to_string()).or_insert(FailureRecord {
            count: 0,
            first_at_s: now,
            locked_until_s: 0,
        });
        if now.saturating_sub(entry.first_at_s) > 600 {
            entry.count = 0;
            entry.first_at_s = now;
            entry.locked_until_s = 0;
        }
        entry.count += 1;
        if entry.count >= max_attempts {
            entry.locked_until_s = now + lock_s;
            return Some(lock_s);
        }
        None
    }

    /// Failures counted under `key` in its current 10-minute window (0 when none).
    pub fn failure_count(&self, key: &str) -> u32 {
        let now = Self::now_secs();
        let map = self.failures.lock().unwrap();
        map.get(key)
            .filter(|rec| now.saturating_sub(rec.first_at_s) <= 600)
            .map_or(0, |rec| rec.count)
    }

    pub fn clear_failures(&self, key: &str) {
        let mut map = self.failures.lock().unwrap();
        map.remove(key);
    }

    /// Lifts the pause after wrong passwords for an account that just got a new one. Sign-in counts
    /// under whatever was typed, so `names` holds the username and the email.
    pub fn clear_password_lockouts(&self, names: &[&str]) {
        let mut map = self.failures.lock().unwrap();
        for name in names.iter().map(|n| n.trim().to_lowercase()).filter(|n| !n.is_empty()) {
            let (per_address, per_name) = (format!("login:{name}|"), format!("loginuser:{name}"));
            map.retain(|key, _| !key.starts_with(&per_address) && *key != per_name);
        }
    }

    pub fn create_mfa_challenge(&self, user_id: i64) -> String {
        let now = Self::now_secs();
        let token = random_token(32);
        let mut map = self.mfa_challenges.lock().unwrap();
        map.retain(|_, (uid, exp)| *exp > now && *uid != user_id);
        map.insert(token.clone(), (user_id, now + 180));
        token
    }

    pub fn peek_mfa_challenge(&self, token: &str) -> Option<i64> {
        let now = Self::now_secs();
        let map = self.mfa_challenges.lock().unwrap();
        map.get(token).and_then(|(uid, exp)| if *exp > now { Some(*uid) } else { None })
    }

    pub fn consume_mfa_challenge(&self, token: &str) -> Option<i64> {
        let now = Self::now_secs();
        let mut map = self.mfa_challenges.lock().unwrap();
        map.retain(|_, (_, exp)| *exp > now);
        map.remove(token).map(|(uid, _)| uid)
    }

    /// Encrypts 2FA secrets and fingerprints recovery codes saved by older versions in plain text.
    /// Runs on every start and only touches rows still in the old form; skipped (nothing changed)
    /// when the vault cannot encrypt, so 2FA keeps working either way.
    pub async fn migrate_2fa_storage(&self) {
        let rows: Vec<(i64, Option<String>, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT id, totp_secret, totp_pending_secret, totp_backup_codes FROM users
             WHERE totp_secret IS NOT NULL OR totp_pending_secret IS NOT NULL OR totp_backup_codes IS NOT NULL",
        )
        .fetch_all(&self.db)
        .await
        .unwrap_or_default();
        let mut converted = 0;
        for (id, secret, pending, codes) in rows {
            let seal = |v: &Option<String>| -> Result<Option<String>, String> {
                match v.as_deref() {
                    Some(raw) if !raw.is_empty() && !crate::vault::Vault::is_sealed(raw) => {
                        crate::vault::Vault::seal_setting(raw).map(Some)
                    }
                    _ => Ok(v.clone()),
                }
            };
            let (Ok(new_secret), Ok(new_pending)) = (seal(&secret), seal(&pending)) else {
                tracing::warn!("Could not encrypt stored 2FA secrets (vault unavailable); left as they are");
                return;
            };
            let new_codes = codes.as_deref().map(|json| {
                let list: Vec<String> = serde_json::from_str(json).unwrap_or_default();
                let hashed: Vec<String> = list
                    .iter()
                    .map(|c| if c.starts_with(BACKUP_HASH_PREFIX) { c.clone() } else { format!("{BACKUP_HASH_PREFIX}{}", backup_code_hash(c)) })
                    .collect();
                serde_json::to_string(&hashed).unwrap_or_else(|_| json.to_string())
            });
            if new_secret == secret && new_pending == pending && new_codes == codes {
                continue;
            }
            let res = sqlx::query("UPDATE users SET totp_secret = $2, totp_pending_secret = $3, totp_backup_codes = $4 WHERE id = $1")
                .bind(id)
                .bind(&new_secret)
                .bind(&new_pending)
                .bind(&new_codes)
                .execute(&self.db)
                .await;
            if res.is_ok() {
                converted += 1;
            }
        }
        if converted > 0 {
            tracing::info!("Encrypted 2FA secrets and fingerprinted recovery codes for {converted} account(s)");
        }
    }

    pub async fn verify_user_2fa(&self, user_id: i64, code: &str) -> bool {
        let trimmed = code.trim();
        if trimmed.is_empty() {
            return false;
        }

        let row: Option<(Option<String>, String)> = sqlx::query_as(
            "SELECT totp_secret, COALESCE(totp_backup_codes, '[]') FROM users WHERE id = $1 AND totp_enabled = TRUE",
        )
        .bind(user_id)
        .fetch_optional(&self.db)
        .await
        .ok()
        .flatten();

        let (secret_opt, backup_json) = row.unwrap_or((None, "[]".to_string()));

        if let Some(secret) = secret_opt.map(|raw| crate::vault::Vault::open_setting(&raw)).filter(|s| !s.is_empty()) {
            if verify_totp_code(&secret, trimmed) {
                return true;
            }
        }

        let norm_input: String = trimmed
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .map(|c| c.to_ascii_uppercase())
            .collect();
        if norm_input.len() >= 8 {
            if let Ok(mut codes) = serde_json::from_str::<Vec<String>>(&backup_json) {
                let input_hash = backup_code_hash(&norm_input);
                if let Some(pos) = codes.iter().position(|c| match c.strip_prefix(BACKUP_HASH_PREFIX) {
                    Some(hash) => constant_time_eq(hash, &input_hash),
                    // Codes saved before they were hashed: compared as before.
                    None => {
                        let norm_c: String = c
                            .chars()
                            .filter(|ch| ch.is_ascii_alphanumeric())
                            .map(|ch| ch.to_ascii_uppercase())
                            .collect();
                        constant_time_eq(&norm_c, &norm_input)
                    }
                }) {
                    codes.remove(pos);
                    let updated_json = serde_json::to_string(&codes).unwrap_or_else(|_| "[]".to_string());
                    let _ = sqlx::query("UPDATE users SET totp_backup_codes = $1 WHERE id = $2")
                        .bind(updated_json)
                        .bind(user_id)
                        .execute(&self.db)
                        .await;
                    return true;
                }
            }
        }

        false
    }

    pub async fn ensure_admin(&self) {
        let (env_user, env_pass, reset_2fa) = crate::config::Config::read_dotenv_admin();

        let existing_main: Option<(i64, String, String)> = sqlx::query_as(
            "SELECT id, username, password_hash FROM users
             WHERE id = 1 OR LOWER(username) = LOWER($1)
             ORDER BY CASE WHEN id = 1 THEN 0 ELSE 1 END, id ASC
             LIMIT 1",
        )
        .bind(&env_user)
        .fetch_optional(&self.db)
        .await
        .ok()
        .flatten();

        if let Some((admin_id, current_username, current_hash)) = existing_main {
            let mut updated_session_needed = false;

            if current_username != env_user {
                let _ = sqlx::query("UPDATE users SET username = $1, disabled = FALSE WHERE id = $2")
                    .bind(&env_user)
                    .bind(admin_id)
                    .execute(&self.db)
                    .await;
                updated_session_needed = true;
            }

            if crate::config::Config::is_password_hash(&env_pass) {
                // `.env` holds the hash the panel saved: keep the account on it.
                if current_hash != env_pass {
                    let _ = sqlx::query("UPDATE users SET password_hash = $1, disabled = FALSE WHERE id = $2")
                        .bind(&env_pass)
                        .bind(admin_id)
                        .execute(&self.db)
                        .await;
                    updated_session_needed = true;
                }
            } else if current_hash.starts_with("scrypt$") || !verify_password(&env_pass, &current_hash) {
                if let Ok(hashed) = hash_password(&env_pass) {
                    let _ = sqlx::query("UPDATE users SET password_hash = $1, disabled = FALSE WHERE id = $2")
                        .bind(hashed)
                        .bind(admin_id)
                        .execute(&self.db)
                        .await;
                    updated_session_needed = true;
                }
            }

            if reset_2fa {
                let _ = sqlx::query(
                    "UPDATE users SET totp_enabled = FALSE, totp_secret = NULL, totp_pending_secret = NULL, totp_backup_codes = '[]' WHERE id = $1",
                )
                .bind(admin_id)
                .execute(&self.db)
                .await;
                crate::config::Config::sync_dotenv_admin(None, None);
                self.invalidate_sessions();
                return;
            }

            if updated_session_needed {
                self.invalidate_sessions();
            }
        } else if let Ok(hashed) = hash_password(&env_pass) {
            let now = Self::now_millis() as i64;
            let _ = sqlx::query(
                "INSERT INTO users(id, username, password_hash, disabled, created_at)
                 VALUES(1, $1, $2, FALSE, $3)
                 ON CONFLICT(id) DO NOTHING",
            )
            .bind(&env_user)
            .bind(hashed)
            .bind(now)
            .execute(&self.db)
            .await;
            let _ = sqlx::query(
                "SELECT setval(pg_get_serial_sequence('users', 'id'), COALESCE((SELECT MAX(id) FROM users), 1), true)",
            )
            .execute(&self.db)
            .await;
        }
    }

    pub async fn get_user_by_id(&self, id: i64) -> Option<User> {
        let row = sqlx::query(&format!("SELECT {USER_COLUMNS} FROM users WHERE id = $1"))
        .bind(id)
        .fetch_optional(&self.db)
        .await
        .ok()
        .flatten()?;

        let mut u = User::from_pg_row(&row).ok()?;
        u.grants = self.load_grants(&u).await?;
        u.presence = if u.disabled {
            "offline".to_string()
        } else {
            self.presence_for_user(u.id)
        };
        Some(u)
    }

    /// Main admin needs no grant rows. A load failure denies (returns None) rather than
    /// silently authorizing with empty grants.
    async fn load_grants(&self, user: &User) -> Option<super::grants::Grants> {
        if user.is_admin {
            return Some(Default::default());
        }
        match super::grants::load(&self.db, user.id).await {
            Ok(g) => Some(g),
            Err(e) => {
                tracing::warn!("Failed to load access grants for user {}: {}", user.id, e);
                None
            }
        }
    }

    /// Every user with their grants (for the admin user list).
    pub async fn list_users(&self) -> Result<Vec<User>, sqlx::Error> {
        let rows = sqlx::query(&format!("SELECT {USER_COLUMNS} FROM users ORDER BY id ASC"))
            .fetch_all(&self.db)
            .await?;
        let mut all_grants = super::grants::load_all(&self.db).await?;

        let mut list = Vec::with_capacity(rows.len());
        for row in rows {
            let mut u = User::from_pg_row(&row)?;
            if !u.is_admin {
                u.grants = all_grants.remove(&u.id).unwrap_or_default();
            }
            u.presence = if u.disabled {
                "offline".to_string()
            } else {
                self.presence_for_user(u.id)
            };
            list.push(u);
        }
        Ok(list)
    }

    /// Looks a user up by username or email (case-insensitive) and returns the password hash.
    /// The returned user carries no grants: load it by id before authorizing.
    pub async fn get_user_by_username(&self, login: &str) -> Option<(User, String)> {
        let row = sqlx::query(&format!(
            "SELECT {USER_COLUMNS}, password_hash FROM users
             WHERE LOWER(username) = LOWER($1) OR (email IS NOT NULL AND LOWER(email) = LOWER($1))
             ORDER BY (LOWER(username) = LOWER($1)) DESC LIMIT 1"
        ))
        .bind(login)
        .fetch_optional(&self.db)
        .await
        .ok()
        .flatten()?;

        let user = User::from_pg_row(&row).ok()?;
        let hash: String = row.try_get("password_hash").ok()?;
        Some((user, hash))
    }

    fn is_idle_expired(&self, sess: &Session, now_s: u64) -> bool {
        self.session_idle_timeout_s > 0
            && !sess.device
            && sess.last_active_at > 0
            && (now_s as i64).saturating_sub(sess.last_active_at) > (self.session_idle_timeout_s as i64)
    }

    #[cfg(test)]
    pub async fn create_session(&self, user_id: i64) -> Result<Session, sqlx::Error> {
        self.create_session_with_meta(user_id, "", "").await
    }

    /// Creates a session and records where it started (shown in the sessions list).
    pub async fn create_session_with_meta(&self, user_id: i64, ip: &str, user_agent: &str) -> Result<Session, sqlx::Error> {
        self.insert_session(user_id, ip, user_agent, self.session_ttl_s, false).await
    }

    pub(crate) fn put_pair_code(&self, code: String, entry: PairEntry) -> bool {
        self.pair_codes.put(code, entry, Self::now_secs())
    }

    pub(crate) fn take_pair_code(&self, code: &str) -> Option<PairEntry> {
        self.pair_codes.take(code, Self::now_secs())
    }

    /// A long-lived session for a paired device, sent as `Authorization: Bearer <id>`.
    pub async fn create_device_session(&self, user_id: i64, ip: &str, label: &str) -> Result<Session, sqlx::Error> {
        self.insert_session(user_id, ip, label, DEVICE_SESSION_TTL_S, true).await
    }

    async fn insert_session(&self, user_id: i64, ip: &str, user_agent: &str, ttl_s: u64, device: bool) -> Result<Session, sqlx::Error> {
        let session_id = random_token(32);
        let csrf_token = random_token(24);
        let now_s = Self::now_secs();
        let expires_at = (now_s + ttl_s) as i64;
        let last_active_at = now_s as i64;

        sqlx::query(
            "INSERT INTO sessions(id, user_id, expires_at, last_active_at, csrf_token, created_at, ip, user_agent, device)
             VALUES($1, $2, $3, $4, $5, $4, $6, $7, $8)",
        )
        .bind(session_key(&session_id))
        .bind(user_id)
        .bind(expires_at)
        .bind(last_active_at)
        .bind(&csrf_token)
        .bind(ip.chars().take(64).collect::<String>())
        .bind(user_agent.chars().take(200).collect::<String>())
        .bind(device)
        .execute(&self.db)
        .await?;

        self.set_session_presence(&session_id, user_id, "online");

        Ok(Session {
            id: session_id,
            user_id,
            expires_at,
            last_active_at,
            csrf_token,
            device,
        })
    }

    async fn touch_session_activity(&self, session_id: &str, prev_active: i64, now_s: u64) {
        let now_i64 = now_s as i64;
        if now_i64.saturating_sub(prev_active) < 30 {
            return;
        }
        if let Ok(mut cache) = self.session_cache.write() {
            if let Some((sess, _, _)) = cache.get_mut(session_id) {
                sess.last_active_at = now_i64;
            }
        }
        let _ = sqlx::query("UPDATE sessions SET last_active_at = $1 WHERE id = $2")
            .bind(now_i64)
            .bind(session_key(session_id))
            .execute(&self.db)
            .await;
    }

    pub async fn get_session(&self, session_id: &str) -> Option<(Session, User)> {
        self.get_session_with_touch(session_id, false).await
    }

    pub async fn get_session_with_touch(&self, session_id: &str, touch_activity: bool) -> Option<(Session, User)> {
        let now_s = Self::now_secs();

        #[allow(clippy::large_enum_variant)]
        enum CacheCheck {
            Miss,
            Expired,
            Hit(Session, User),
        }

        let cached = {
            if let Ok(cache) = self.session_cache.read() {
                if let Some((sess, usr, cached_until)) = cache.get(session_id) {
                    if *cached_until > now_s && sess.expires_at > (now_s as i64) && !usr.disabled {
                        if self.is_idle_expired(sess, now_s) {
                            CacheCheck::Expired
                        } else {
                            CacheCheck::Hit(sess.clone(), usr.clone())
                        }
                    } else {
                        CacheCheck::Miss
                    }
                } else {
                    CacheCheck::Miss
                }
            } else {
                CacheCheck::Miss
            }
        };

        match cached {
            CacheCheck::Expired => {
                self.delete_session(session_id).await;
                return None;
            }
            CacheCheck::Hit(mut out_sess, out_usr) => {
                let prev_active = out_sess.last_active_at;
                if touch_activity {
                    self.touch_session_activity(session_id, prev_active, now_s).await;
                    if (now_s as i64).saturating_sub(prev_active) >= 30 {
                        out_sess.last_active_at = now_s as i64;
                    }
                }
                self.ensure_session_presence(session_id, out_usr.id);
                return Some((out_sess, out_usr));
            }
            CacheCheck::Miss => {}
        }

        let row = sqlx::query(
            "SELECT id, user_id, expires_at, last_active_at, csrf_token, device FROM sessions WHERE id = $1 AND expires_at > $2",
        )
        .bind(session_key(session_id))
        .bind(now_s as i64)
        .fetch_optional(&self.db)
        .await
        .ok()
        .flatten()?;

        let session = Session {
            id: session_id.to_string(),
            user_id: row.try_get(1).ok()?,
            expires_at: row.try_get(2).ok()?,
            last_active_at: row.try_get(3).ok()?,
            csrf_token: row.try_get(4).ok()?,
            device: row.try_get(5).ok()?,
        };
        // Loads profile and grants; a grant load failure denies the session.
        let user = self.get_user_by_id(session.user_id).await?;
        let mut valid = (!user.disabled).then_some((session, user))?;
        if self.is_idle_expired(&valid.0, now_s) {
            self.delete_session(session_id).await;
            return None;
        }
        if touch_activity && (now_s as i64).saturating_sub(valid.0.last_active_at) >= 30 {
            self.touch_session_activity(session_id, valid.0.last_active_at, now_s).await;
            valid.0.last_active_at = now_s as i64;
        }
        self.ensure_session_presence(session_id, valid.1.id);
        if let Ok(mut cache) = self.session_cache.write() {
            if cache.len() > 256 {
                cache.retain(|_, (_, _, exp)| *exp > now_s);
            }
            cache.insert(
                session_id.to_string(),
                (valid.0.clone(), valid.1.clone(), now_s + 30),
            );
        }
        Some(valid)
    }

    pub async fn delete_session(&self, session_id: &str) {
        if let Ok(mut cache) = self.session_cache.write() {
            cache.remove(session_id);
        }
        if let Ok(mut map) = self.session_presence.lock() {
            map.remove(session_id);
        }
        let owner: Option<i64> = sqlx::query_scalar("DELETE FROM sessions WHERE id = $1 RETURNING user_id")
            .bind(session_key(session_id))
            .fetch_optional(&self.db)
            .await
            .ok()
            .flatten();
        if let Some(user_id) = owner {
            self.notify_sessions_ended(user_id).await;
        }
    }

    /// Tells open streams that some of a user's sessions are gone; each checks whether its own is.
    /// Call it after the rows are deleted.
    async fn notify_sessions_ended(&self, user_id: i64) {
        self.notify_revocation(AccessRevocationEvent {
            kind: SESSIONS_ENDED.to_string(),
            user_id,
            scope_type: None,
            scope_id: None,
            reason: "Signed out".to_string(),
            ts: Self::now_secs() as i64,
        })
        .await;
    }

    /// Live sessions of a user. Session ids are secrets, so each is identified by a short hash.
    pub async fn list_user_sessions(&self, user_id: i64) -> Vec<SessionInfo> {
        let now = Self::now_secs() as i64;
        let rows: Vec<(String, i64, i64, i64, String, String, bool)> = sqlx::query_as(
            "SELECT id, created_at, last_active_at, expires_at, ip, user_agent, device FROM sessions
             WHERE user_id = $1 AND expires_at > $2 ORDER BY last_active_at DESC",
        )
        .bind(user_id)
        .bind(now)
        .fetch_all(&self.db)
        .await
        .unwrap_or_default();
        rows.into_iter()
            .map(|(id, created_at, last_active_at, expires_at, ip, user_agent, device)| SessionInfo {
                session_ref: session_ref(&id),
                created_at,
                last_active_at,
                expires_at,
                ip,
                user_agent,
                device,
            })
            .collect()
    }

    /// Signs out one session of a user, found by its short hash. Returns whether it existed.
    pub async fn revoke_session_by_ref(&self, user_id: i64, reference: &str) -> bool {
        let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM sessions WHERE user_id = $1")
            .bind(user_id)
            .fetch_all(&self.db)
            .await
            .unwrap_or_default();
        // The table holds keys (hashes), so remove the row by key and drop every cached session.
        match ids.into_iter().find(|key| session_ref(key) == reference) {
            Some(key) => {
                self.invalidate_sessions();
                let _ = sqlx::query("DELETE FROM sessions WHERE id = $1")
                    .bind(&key)
                    .execute(&self.db)
                    .await;
                self.notify_sessions_ended(user_id).await;
                true
            }
            None => false,
        }
    }

    pub async fn revoke_other_sessions(&self, user_id: i64, keep_session_id: &str) -> usize {
        self.invalidate_sessions();
        if let Ok(mut map) = self.session_presence.lock() {
            map.retain(|sid, (uid, _, _)| *uid != user_id || sid == keep_session_id);
        }
        let removed = sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND id != $2")
            .bind(user_id)
            .bind(session_key(keep_session_id))
            .execute(&self.db)
            .await
            .map(|r| r.rows_affected() as usize)
            .unwrap_or(0);
        self.notify_sessions_ended(user_id).await;
        removed
    }

    pub async fn revoke_all_user_sessions(&self, user_id: i64, reason: &str) -> usize {
        self.invalidate_sessions();
        self.clear_user_presence(user_id);
        let removed = sqlx::query("DELETE FROM sessions WHERE user_id = $1")
            .bind(user_id)
            .execute(&self.db)
            .await
            .map(|r| r.rows_affected() as usize)
            .unwrap_or(0);
        self.notify_revocation(AccessRevocationEvent {
            kind: "session_revoked".to_string(),
            user_id,
            scope_type: None,
            scope_id: None,
            reason: reason.to_string(),
            ts: Self::now_secs() as i64,
        })
        .await;
        removed
    }

    pub fn subscribe_revocations(&self) -> tokio::sync::broadcast::Receiver<AccessRevocationEvent> {
        self.revocation_tx.subscribe()
    }

    pub async fn notify_revocation(&self, event: AccessRevocationEvent) {
        self.invalidate_sessions();
        let _ = self.revocation_tx.send(event.clone());
        publish_revocation(&self.db, &event).await;
    }

    pub fn start_revocation_listener(&self) {
        let db = self.db.clone();
        let tx = self.revocation_tx.clone();
        tokio::spawn(async move {
            loop {
                match sqlx::postgres::PgListener::connect_with(&db).await {
                    Ok(mut listener) => {
                        if let Err(err) = listener.listen(ACCESS_REVOKE_CHANNEL).await {
                            tracing::warn!("PgListener subscribe {} failed: {}", ACCESS_REVOKE_CHANNEL, err);
                            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                            continue;
                        }
                        loop {
                            match listener.recv().await {
                                Ok(notif) => {
                                    if let Ok(ev) = serde_json::from_str::<AccessRevocationEvent>(notif.payload()) {
                                        let _ = tx.send(ev);
                                    }
                                }
                                Err(err) => {
                                    tracing::warn!("PgListener recv error: {}", err);
                                    break;
                                }
                            }
                        }
                    }
                    Err(err) => {
                        tracing::warn!("PgListener connect error: {}", err);
                    }
                }
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            }
        });
    }

    pub async fn can_access_project_for_user(&self, user: &User, project_id: i64) -> bool {
        !user.disabled && user.can_access_project(project_id)
    }

    pub async fn has_power_for_scope(
        &self,
        user: &User,
        power: &str,
        scope_type: &str,
        scope_id: Option<i64>,
    ) -> bool {
        self.has_any_power_for_scope(user, &[power], scope_type, scope_id)
            .await
    }

    /// `project` / `database` with an id check that app's grants; anything else (or no id)
    /// checks panel-level powers.
    pub async fn has_any_power_for_scope(
        &self,
        user: &User,
        powers: &[&str],
        scope_type: &str,
        scope_id: Option<i64>,
    ) -> bool {
        if user.disabled {
            return false;
        }
        match (scope_type, scope_id) {
            (super::grants::SCOPE_PROJECT, Some(pid)) => user.has_project_power(pid, powers),
            (super::grants::SCOPE_DATABASE, Some(db_id)) => user.has_database_power(db_id, None, powers),
            _ => user.has_any_power(powers),
        }
    }

    pub fn user_has_database_power(
        user: &User,
        powers: &[&str],
        db_id: i64,
        linked_project_id: Option<i64>,
    ) -> bool {
        !user.disabled && user.has_database_power(db_id, linked_project_id, powers)
    }

    pub fn user_can_view_db_credentials(user: &User, db_id: i64, linked_project_id: Option<i64>) -> bool {
        Self::user_has_database_power(user, &["databases_manage", "env"], db_id, linked_project_id)
    }

    pub async fn has_database_power_for_user(
        &self,
        user: &User,
        powers: &[&str],
        db_id: i64,
        linked_project_id: Option<i64>,
    ) -> bool {
        Self::user_has_database_power(user, powers, db_id, linked_project_id)
    }

    /// True when the user holds a database power at panel level, on any database, or on
    /// any project they can reach.
    pub async fn can_list_databases_for_user(&self, user: &User) -> bool {
        const DB_POWERS: [&str; 2] = ["databases", "databases_manage"];
        !user.disabled
            && (user.has_any_power(&DB_POWERS)
                || user.grants.databases.values().chain(user.grants.projects.values()).any(|set| {
                    set.contains(super::grants::ALL_POWERS) || DB_POWERS.iter().any(|p| set.contains(*p))
                }))
    }

    pub async fn can_view_db_credentials_for_user(
        &self,
        user: &User,
        db_id: i64,
        linked_project_id: Option<i64>,
    ) -> bool {
        Self::user_can_view_db_credentials(user, db_id, linked_project_id)
    }

    pub async fn count_active_sessions(&self, user_id: i64) -> usize {
        let now_s = Self::now_secs() as i64;
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM sessions WHERE user_id = $1 AND expires_at > $2",
        )
        .bind(user_id)
        .bind(now_s)
        .fetch_one(&self.db)
        .await
        .unwrap_or(1) as usize
    }

    pub async fn purge_expired_sessions(&self) {
        let now_s = Self::now_secs();
        let idle_cutoff = (now_s as i64).saturating_sub(self.session_idle_timeout_s as i64);
        if let Ok(mut cache) = self.session_cache.write() {
            cache.retain(|_, (sess, _, exp)| *exp > now_s && !self.is_idle_expired(sess, now_s));
        }
        let _ = sqlx::query("DELETE FROM sessions WHERE expires_at <= $1")
            .bind(now_s as i64)
            .execute(&self.db)
            .await;
        if self.session_idle_timeout_s > 0 {
            let _ = sqlx::query("DELETE FROM sessions WHERE NOT device AND last_active_at > 0 AND last_active_at <= $1")
                .bind(idle_cutoff)
                .execute(&self.db)
                .await;
        }
    }

    pub fn prune_in_memory(&self) {
        let now_s = Self::now_secs();
        let now_ms = Self::now_millis();

        if let Ok(mut mfa) = self.mfa_challenges.lock() {
            mfa.retain(|_, (_, exp)| *exp > now_s);
        }
        if let Ok(mut pk) = self.passkey_challenges.lock() {
            pk.retain(|_, (_, _, exp)| *exp > now_s);
        }
        if let Ok(mut fails) = self.failures.lock() {
            fails.retain(|_, rec| {
                rec.locked_until_s > now_s || now_s.saturating_sub(rec.first_at_s) < 900
            });
            if fails.len() > 2048 {
                fails.clear();
            }
        }
        if let Ok(mut cache) = self.session_cache.write() {
            cache.retain(|_, (_, _, exp)| *exp > now_s);
            if cache.len() > 1024 {
                cache.clear();
            }
        }
        if let Ok(mut presence) = self.session_presence.lock() {
            presence.retain(|_, (_, seen_ms, _)| now_ms.saturating_sub(*seen_ms) < PRESENCE_TTL_MS);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_session_presence_transitions() {
        let db = crate::pg_control::test_db::isolated_pool().await;
        let auth = Auth::new(db, 3600);
        auth.ensure_admin().await;

        assert_eq!(auth.presence_for_user(2), "offline");
        auth.set_session_presence("sid-a", 2, "online");
        assert_eq!(auth.presence_for_user(2), "online");

        auth.set_session_presence("sid-b", 2, "idle");
        assert_eq!(auth.presence_for_user(2), "online");

        auth.set_session_presence("sid-a", 2, "idle");
        assert_eq!(auth.presence_for_user(2), "idle");

        auth.set_session_presence("sid-a", 2, "offline");
        assert_eq!(auth.presence_for_user(2), "idle");

        auth.set_session_presence("sid-b", 2, "offline");
        assert_eq!(auth.presence_for_user(2), "offline");
    }

    #[tokio::test]
    async fn test_session_idle_expiration_and_activity_refresh() {
        let db = crate::pg_control::test_db::isolated_pool().await;
        let auth = Auth::with_timeouts(db.clone(), 3600, 120);
        auth.ensure_admin().await;

        let sess = auth.create_session(1).await.unwrap();
        assert!(auth.get_session(&sess.id).await.is_some());

        let now_i64 = Auth::now_secs() as i64;
        sqlx::query("UPDATE sessions SET last_active_at = $1 WHERE id = $2")
            .bind(now_i64 - 60)
            .bind(session_key(&sess.id))
            .execute(&db)
            .await
            .unwrap();
        auth.invalidate_sessions();
        let (refreshed, _) = auth
            .get_session_with_touch(&sess.id, true)
            .await
            .expect("session should refresh within idle window");
        assert!(refreshed.last_active_at >= now_i64 - 1);

        sqlx::query("UPDATE sessions SET last_active_at = $1 WHERE id = $2")
            .bind(now_i64 - 200)
            .bind(session_key(&sess.id))
            .execute(&db)
            .await
            .unwrap();
        auth.invalidate_sessions();
        assert!(auth.get_session(&sess.id).await.is_none());
    }

    #[tokio::test]
    async fn sessions_are_stored_hashed_and_still_work() {
        let db = crate::pg_control::test_db::isolated_pool().await;
        let auth = Auth::with_timeouts(db.clone(), 3600, 0);
        auth.ensure_admin().await;
        let sess = auth.create_session(1).await.unwrap();

        let stored: Vec<String> = sqlx::query_scalar("SELECT id FROM sessions WHERE user_id = 1")
            .fetch_all(&db)
            .await
            .unwrap();
        assert!(!stored.contains(&sess.id), "the cookie value must not be in the database");
        assert_eq!(stored, vec![session_key(&sess.id)]);

        // Signing in with the cookie value works; the hash itself is not a valid cookie value.
        assert!(auth.get_session(&sess.id).await.is_some());
        auth.invalidate_sessions();
        assert!(auth.get_session(&session_key(&sess.id)).await.is_none());

        // Listing and revoking by reference still work.
        let listed = auth.list_user_sessions(1).await;
        assert_eq!(listed.len(), 1);
        assert!(auth.revoke_session_by_ref(1, &listed[0].session_ref).await);
        assert!(auth.get_session(&sess.id).await.is_none());
    }

    #[tokio::test]
    async fn device_sessions_outlive_the_idle_timeout_and_can_be_revoked() {
        let db = crate::pg_control::test_db::isolated_pool().await;
        let auth = Auth::with_timeouts(db.clone(), 3600, 120);
        auth.ensure_admin().await;

        let web = auth.create_session(1).await.unwrap();
        let dev = auth.create_device_session(1, "203.0.113.5", "WebDep app: iPhone").await.unwrap();
        assert!(dev.device && !web.device);
        assert!(dev.expires_at > web.expires_at);

        // Idle for far longer than the idle timeout: the browser session dies, the device lives.
        let old = Auth::now_secs() as i64 - 10_000;
        sqlx::query("UPDATE sessions SET last_active_at = $1")
            .bind(old)
            .execute(&db)
            .await
            .unwrap();
        auth.invalidate_sessions();
        auth.purge_expired_sessions().await;
        assert!(auth.get_session(&web.id).await.is_none());
        assert!(auth.get_session(&dev.id).await.is_some());

        let listed = auth.list_user_sessions(1).await;
        assert_eq!(listed.len(), 1);
        assert!(listed[0].device);
        assert!(auth.revoke_session_by_ref(1, &listed[0].session_ref).await);
        assert!(auth.get_session(&dev.id).await.is_none());
    }

    #[tokio::test]
    async fn failures_lock_only_the_key_they_were_counted_under() {
        let db = crate::pg_control::test_db::isolated_pool().await;
        let auth = Auth::with_timeouts(db, 3600, 0);
        // The attacker's own (user, address) pair locks after 5 failures...
        for _ in 0..4 {
            assert_eq!(auth.record_failure_limit("login:admin|203.0.113.9", 5, 600), None);
        }
        assert_eq!(auth.record_failure_limit("login:admin|203.0.113.9", 5, 600), Some(600));
        assert!(auth.check_lockout("login:admin|203.0.113.9").is_some());
        // ...while the real admin on another address is unaffected.
        assert!(auth.check_lockout("login:admin|198.51.100.4").is_none());
        // The per-address key trips on guessing across usernames; a per-username key only slows down.
        for _ in 0..29 {
            auth.record_failure_limit("loginip:203.0.113.9", 30, 600);
        }
        assert_eq!(auth.record_failure_limit("loginip:203.0.113.9", 30, 600), Some(600));
        for _ in 0..99 {
            auth.record_failure_limit("loginuser:admin", 100, 60);
        }
        assert_eq!(auth.record_failure_limit("loginuser:admin", 100, 60), Some(60));
        auth.clear_failures("login:admin|203.0.113.9");
        assert!(auth.check_lockout("login:admin|203.0.113.9").is_none());
    }
}

#[cfg(test)]
mod backup_code_tests {
    use super::*;

    #[test]
    fn recovery_codes_are_stored_as_fingerprints_and_match_as_typed() {
        let stored: Vec<String> = serde_json::from_str(&hash_backup_codes(&["ABCD-1234".to_string()])).unwrap();
        assert!(stored[0].starts_with(BACKUP_HASH_PREFIX));
        assert!(!stored[0].contains("ABCD"), "the code itself is not kept");
        let hash = stored[0].strip_prefix(BACKUP_HASH_PREFIX).unwrap();
        assert_eq!(backup_code_hash("abcd 1234"), hash, "spaces, dashes and case do not matter");
        assert_ne!(backup_code_hash("ABCD-1235"), hash);
    }
}

#[cfg(test)]
mod pair_code_tests {
    use super::*;

    fn entry(expires_s: u64) -> PairEntry {
        PairEntry { user_id: 1, name: "iPhone".into(), challenge: "c".repeat(43), ip: "203.0.113.5".into(), expires_s }
    }

    #[test]
    fn a_code_works_once() {
        let codes = PairCodes::default();
        assert!(codes.put("abc".into(), entry(1060), 1000));
        assert!(codes.take("abc", 1010).is_some());
        assert!(codes.take("abc", 1010).is_none(), "second use must fail");
    }

    #[test]
    fn a_code_expires() {
        let codes = PairCodes::default();
        assert!(codes.put("abc".into(), entry(1060), 1000));
        assert!(codes.take("abc", 1061).is_none());
    }

    #[test]
    fn a_wrong_code_does_not_disturb_a_right_one() {
        let codes = PairCodes::default();
        assert!(codes.put("abc".into(), entry(1060), 1000));
        assert!(codes.take("nope", 1010).is_none());
        assert!(codes.take("abc", 1010).is_some());
    }

    #[test]
    fn the_table_is_capped() {
        let codes = PairCodes::default();
        for i in 0..PAIR_CODE_CAP {
            assert!(codes.put(format!("c{i}"), entry(1060), 1000));
        }
        assert!(!codes.put("one-too-many".into(), entry(1060), 1000));
        // Once the old ones expire there is room again.
        assert!(codes.put("later".into(), entry(2060), 1100));
    }
}
