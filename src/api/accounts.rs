//! Self-service accounts: public registration requests, admin review of those requests,
//! and the signed-in user's own profile.
//!
//! Registration never creates a user directly: it stores a request (with the password
//! already hashed) that an admin, or a user holding `requests_review`, approves or
//! rejects. Self-registration can be switched off with the `allow_registration` setting.

use axum::{
    extract::{Path as AxPath, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use sqlx::Row;

use super::common::*;
use super::users::{insert_account, validate_display_name, validate_email, validate_username, NewAccount, MIN_PASSWORD_LEN};
use crate::auth::hash_password_apart;

type ApiError = (StatusCode, String);

const REGISTRATION_SETTING: &str = "allow_registration";
/// Comma-separated email domains allowed to request an account (empty: any domain).
const REGISTRATION_DOMAINS_SETTING: &str = "registration_email_domains";
const MAX_PENDING_PER_IP_PER_HOUR: i64 = 3;
/// Requests accepted per hour from everyone together, so a flood can't bury real ones.
const MAX_REQUESTS_PER_HOUR: i64 = 30;
const MAX_PENDING_TOTAL: i64 = 500;
/// How long a password reset link works.
const RESET_LINK_TTL_MS: i64 = 24 * 3_600_000;
const REVIEW_POWER: &str = "requests_review";

fn db_error(e: sqlx::Error) -> ApiError {
    if let sqlx::Error::Database(ref d) = e {
        if d.is_unique_violation() {
            return (StatusCode::CONFLICT, "That username or email is already in use.".into());
        }
    }
    crate::api::common::internal_err(&e)
}

/// Self-registration is on unless an admin turned it off.
pub(crate) async fn registration_enabled(state: &AppState) -> bool {
    sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
        .bind(REGISTRATION_SETTING)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
        .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "false" | "0" | "off" | "no"))
        .unwrap_or(true)
}

// ---------------------------------------------------------------------------
// Bot check for self-registration: a small proof of work (no third-party service).
// The browser finds a nonce so that SHA-256("<challenge>:<nonce>") starts with
// `difficulty` zero bits; each challenge works once and expires after 10 minutes.
// ---------------------------------------------------------------------------
const CHALLENGE_TTL_MS: u64 = 600_000;
const MAX_OPEN_CHALLENGES: usize = 5_000;

fn challenge_difficulty() -> u32 {
    if cfg!(test) { 4 } else { 16 }
}

fn challenges() -> &'static std::sync::Mutex<std::collections::HashMap<String, u64>> {
    static MAP: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, u64>>> = std::sync::OnceLock::new();
    MAP.get_or_init(Default::default)
}

fn now_ms_u64() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

pub(crate) fn leading_zero_bits(bytes: &[u8]) -> u32 {
    let mut bits = 0;
    for b in bytes {
        if *b == 0 {
            bits += 8;
        } else {
            bits += b.leading_zeros();
            break;
        }
    }
    bits
}

pub(crate) fn pow_ok(challenge: &str, nonce: &str, difficulty: u32) -> bool {
    use sha2::{Digest, Sha256};
    nonce.len() <= 32 && leading_zero_bits(&Sha256::digest(format!("{challenge}:{nonce}").as_bytes())) >= difficulty
}

pub(crate) async fn registration_challenge_handler() -> Result<Json<serde_json::Value>, ApiError> {
    let now = now_ms_u64();
    let token = crate::auth::password::random_token(24);
    let mut map = challenges().lock().map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Busy".to_string()))?;
    map.retain(|_, exp| *exp > now);
    if map.len() >= MAX_OPEN_CHALLENGES {
        return Err((StatusCode::TOO_MANY_REQUESTS, "Too many account requests. Try again later.".into()));
    }
    map.insert(token.clone(), now + CHALLENGE_TTL_MS);
    Ok(Json(serde_json::json!({ "challenge": token, "difficulty": challenge_difficulty() })))
}

fn consume_challenge(challenge: &str, nonce: &str) -> bool {
    let Ok(mut map) = challenges().lock() else { return false };
    match map.remove(challenge) {
        Some(exp) if exp > now_ms_u64() => pow_ok(challenge, nonce, challenge_difficulty()),
        _ => false,
    }
}

async fn allowed_email_domains(state: &AppState) -> Vec<String> {
    sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
        .bind(REGISTRATION_DOMAINS_SETTING)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
        .unwrap_or_default()
        .split(|c: char| c == ',' || c.is_whitespace())
        .map(|d| d.trim().trim_start_matches('@').to_ascii_lowercase())
        .filter(|d| !d.is_empty())
        .collect()
}

#[derive(Deserialize)]
pub(crate) struct BlocksQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    page: i64,
}

/// Blocked addresses (Admin › Sign-in Rules).
pub(crate) async fn login_blocks_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<BlocksQuery>,
) -> Result<Json<crate::auth::blocks::LoginBlocks>, ApiError> {
    verify_admin(&state, &headers).await?;
    Ok(Json(state.auth.login_blocks(&q.q, &q.kind, q.page).await.map_err(db_error)?))
}

#[derive(Deserialize)]
pub(crate) struct UnblockPayload {
    #[serde(default)]
    addresses: Vec<String>,
    #[serde(default)]
    all: bool,
}

pub(crate) async fn unblock_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(p): Json<UnblockPayload>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let actor = verify_admin(&state, &headers).await?;
    if !p.all && (p.addresses.is_empty() || p.addresses.len() > 200) {
        return Err((StatusCode::BAD_REQUEST, "Choose 1 to 200 addresses.".into()));
    }
    let count = state.auth.unblock((!p.all).then_some(p.addresses.as_slice())).await.map_err(db_error)?;
    let detail = if p.all { "Unblocked every address".to_string() } else { format!("Unblocked {}", p.addresses.join(", ").chars().take(500).collect::<String>()) };
    log_audit(&state, &actor.username, "auth.unblock", None, Some(&detail)).await;
    Ok(Json(serde_json::json!({ "ok": true, "count": count })))
}

pub(crate) async fn registration_status_handler(State(state): State<AppState>) -> Json<serde_json::Value> {
    Json(serde_json::json!({ "enabled": registration_enabled(&state).await }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegisterPayload {
    username: String,
    email: String,
    password: String,
    #[serde(default)]
    display_name: String,
    #[serde(default)]
    challenge: String,
    #[serde(default)]
    nonce: String,
}

const REGISTER_ACK: &str = "Request sent. You can sign in once an admin approves it.";

pub(crate) async fn register_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<RegisterPayload>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !registration_enabled(&state).await {
        return Err((StatusCode::FORBIDDEN, "Self-registration is turned off. Ask an admin for an account.".into()));
    }
    let username = validate_username(&payload.username)?;
    let email = validate_email(&payload.email)?
        .ok_or_else(|| (StatusCode::BAD_REQUEST, "Enter your email address.".to_string()))?;
    let display_name = validate_display_name(&payload.display_name)?;
    if payload.password.len() < MIN_PASSWORD_LEN {
        return Err((StatusCode::BAD_REQUEST, format!("Password must be at least {MIN_PASSWORD_LEN} characters.")));
    }
    if !consume_challenge(&payload.challenge, &payload.nonce) {
        return Err((StatusCode::BAD_REQUEST, "The bot check expired. Send the request again.".into()));
    }
    let domains = allowed_email_domains(&state).await;
    let email_domain = email.rsplit('@').next().unwrap_or_default();
    if !domains.is_empty() && !domains.iter().any(|d| d == email_domain) {
        return Err((StatusCode::FORBIDDEN, "Account requests are limited to certain email domains. Ask an admin for an account.".into()));
    }

    let ip = client_ip(&headers);
    let hour_ago = now() - 3_600_000;
    let (from_ip, total, last_hour): (i64, i64, i64) = sqlx::query_as(
        "SELECT COUNT(*) FILTER (WHERE ip = $1 AND created_at > $2 AND status = 'pending'),
                COUNT(*) FILTER (WHERE status = 'pending'),
                COUNT(*) FILTER (WHERE created_at > $2)
         FROM registration_requests",
    )
    .bind(&ip)
    .bind(hour_ago)
    .fetch_one(&state.db)
    .await
    .map_err(db_error)?;
    if from_ip >= MAX_PENDING_PER_IP_PER_HOUR || total >= MAX_PENDING_TOTAL || last_hour >= MAX_REQUESTS_PER_HOUR {
        return Err((StatusCode::TOO_MANY_REQUESTS, "Too many account requests. Try again later.".into()));
    }

    // Same answer whether or not the name or email is taken, so the form can't be used
    // to discover accounts.
    let taken: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = $2 OR LOWER(username) = $2)
             OR EXISTS(SELECT 1 FROM registration_requests WHERE status = 'pending' AND (LOWER(username) = LOWER($1) OR LOWER(email) = $2))",
    )
    .bind(&username)
    .bind(&email)
    .fetch_one(&state.db)
    .await
    .map_err(db_error)?;
    if taken {
        return Ok(Json(serde_json::json!({ "ok": true, "message": REGISTER_ACK })));
    }

    let hash = hash_password_apart(&payload.password).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let inserted = sqlx::query(
        "INSERT INTO registration_requests(email, username, display_name, password_hash, ip, created_at)
         VALUES($1, $2, $3, $4, $5, $6)",
    )
    .bind(&email)
    .bind(&username)
    .bind(&display_name)
    .bind(&hash)
    .bind(&ip)
    .bind(now())
    .execute(&state.db)
    .await;
    match inserted {
        Ok(_) => {
            log_audit(&state, &username, "account.request", Some(&username), Some(&format!("Requested an account ({email})"))).await;
            crate::maintenance::notify(
                &state.db,
                "account.request",
                format!("WebDep: {username} ({email}) asked for an account. Review it in Admin > Requests."),
            )
            .await;
        }
        // A concurrent identical request: same neutral answer.
        Err(sqlx::Error::Database(d)) if d.is_unique_violation() => {}
        Err(e) => return Err(db_error(e)),
    }
    Ok(Json(serde_json::json!({ "ok": true, "message": REGISTER_ACK })))
}

/// Status of the newest request matching a login name/email whose stored password matches,
/// used to explain a failed sign-in ("waiting for approval" / "declined").
pub(crate) async fn request_status_for_login(state: &AppState, login: &str, password: &str) -> Option<String> {
    let rows = sqlx::query(
        "SELECT status, password_hash FROM registration_requests
         WHERE status IN ('pending', 'rejected') AND (LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1))
         ORDER BY created_at DESC LIMIT 3",
    )
    .bind(login.trim())
    .fetch_all(&state.db)
    .await
    .ok()?;
    for r in rows {
        let hash: String = r.try_get(1).ok()?;
        if crate::auth::verify_password_apart(password, Some(&hash)).await {
            return r.try_get::<String, _>(0).ok();
        }
    }
    None
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RequestItem {
    id: i64,
    email: String,
    username: String,
    display_name: String,
    status: String,
    reason: Option<String>,
    ip: Option<String>,
    created_at: i64,
    reviewed_by: Option<String>,
    reviewed_at: Option<i64>,
}

#[derive(Deserialize)]
pub(crate) struct RequestListQuery {
    status: Option<String>,
}

async fn verify_reviewer(state: &AppState, headers: &HeaderMap) -> Result<User, ApiError> {
    let u = require_current_user(state, headers).await?;
    if !u.has_power(REVIEW_POWER) {
        return Err((StatusCode::FORBIDDEN, "You don't have permission to review account requests.".into()));
    }
    Ok(u)
}

pub(crate) async fn list_requests_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<RequestListQuery>,
) -> Result<Json<Vec<RequestItem>>, ApiError> {
    verify_reviewer(&state, &headers).await?;
    let pending_only = q.status.as_deref() != Some("all");
    let rows = sqlx::query(
        "SELECT r.id, r.email, r.username, r.display_name, r.status, r.reason, r.ip, r.created_at, u.username, r.reviewed_at
         FROM registration_requests r LEFT JOIN users u ON u.id = r.reviewed_by
         WHERE ($1 = FALSE OR r.status = 'pending')
         ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 500",
    )
    .bind(pending_only)
    .fetch_all(&state.db)
    .await
    .map_err(db_error)?;
    let list = rows
        .into_iter()
        .filter_map(|r| {
            Some(RequestItem {
                id: r.try_get(0).ok()?,
                email: r.try_get(1).ok()?,
                username: r.try_get(2).ok()?,
                display_name: r.try_get(3).ok()?,
                status: r.try_get(4).ok()?,
                reason: r.try_get(5).ok()?,
                ip: r.try_get(6).ok()?,
                created_at: r.try_get(7).ok()?,
                reviewed_by: r.try_get(8).ok()?,
                reviewed_at: r.try_get(9).ok()?,
            })
        })
        .collect();
    Ok(Json(list))
}

pub(crate) async fn approve_request_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let actor = verify_reviewer(&state, &headers).await?;
    let mut tx = state.db.begin().await.map_err(db_error)?;
    let row = sqlx::query(
        "SELECT email, username, display_name, password_hash FROM registration_requests
         WHERE id = $1 AND status = 'pending' FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_error)?
    .ok_or_else(|| (StatusCode::NOT_FOUND, "Request not found or already reviewed.".to_string()))?;
    let email: String = row.try_get(0).map_err(db_error)?;
    let username: String = row.try_get(1).map_err(db_error)?;
    let display_name: String = row.try_get(2).map_err(db_error)?;
    let hash: String = row.try_get(3).map_err(db_error)?;

    // The user chose this password, so no forced change. New accounts start with no access.
    let user_id = insert_account(
        &mut tx,
        &NewAccount {
            username: &username,
            email: Some(&email),
            display_name: &display_name,
            password_hash: &hash,
            role: "user",
            must_change_password: false,
        },
    )
    .await
    .map_err(db_error)?;
    sqlx::query("UPDATE registration_requests SET status = 'approved', reviewed_by = $1, reviewed_at = $2, user_id = $3 WHERE id = $4")
        .bind(actor.id)
        .bind(now())
        .bind(user_id)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;

    log_audit(&state, &actor.username, "account.approve", Some(&username), Some("Approved account request")).await;
    state.cache.invalidate_all();
    Ok(Json(serde_json::json!({ "ok": true, "userId": user_id })))
}

#[derive(Deserialize)]
pub(crate) struct RejectPayload {
    #[serde(default)]
    reason: String,
}

pub(crate) async fn reject_request_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Json(payload): Json<RejectPayload>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let actor = verify_reviewer(&state, &headers).await?;
    let reason: String = payload.reason.trim().chars().take(300).collect();
    let username: Option<String> = sqlx::query_scalar(
        "UPDATE registration_requests SET status = 'rejected', reason = NULLIF($1, ''), reviewed_by = $2, reviewed_at = $3
         WHERE id = $4 AND status = 'pending' RETURNING username",
    )
    .bind(&reason)
    .bind(actor.id)
    .bind(now())
    .bind(id)
    .fetch_optional(&state.db)
    .await
    .map_err(db_error)?;
    let username = username.ok_or_else(|| (StatusCode::NOT_FOUND, "Request not found or already reviewed.".to_string()))?;
    log_audit(&state, &actor.username, "account.reject", Some(&username), Some("Rejected account request")).await;
    state.cache.invalidate_all();
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub(crate) async fn delete_request_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let actor = verify_admin(&state, &headers).await?;
    let username: Option<String> = sqlx::query_scalar("DELETE FROM registration_requests WHERE id = $1 RETURNING username")
        .bind(id)
        .fetch_optional(&state.db)
        .await
        .map_err(db_error)?;
    if let Some(name) = username {
        log_audit(&state, &actor.username, "account.request_delete", Some(&name), Some("Deleted account request")).await;
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ---------------------------------------------------------------------------
// Password reset links (no email): an admin creates a one-time link and gives it to the user.
// ---------------------------------------------------------------------------
fn token_hash(token: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(token.as_bytes()))
}

pub(crate) async fn create_reset_link_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let actor = verify_admin(&state, &headers).await?;
    let target = state
        .auth
        .get_user_by_id(id)
        .await
        .ok_or_else(|| (StatusCode::NOT_FOUND, "User not found".to_string()))?;
    if target.is_main_admin {
        return Err((StatusCode::BAD_REQUEST, "The main admin's password is set in the panel's .env file (ADMIN_PASSWORD).".into()));
    }
    if target.is_admin && !actor.is_main_admin {
        return Err((StatusCode::FORBIDDEN, "Only the main admin can reset an admin's password.".into()));
    }
    let token = crate::auth::password::random_token(32);
    let now = now();
    let mut tx = state.db.begin().await.map_err(db_error)?;
    sqlx::query("UPDATE password_resets SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL")
        .bind(id)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    sqlx::query("INSERT INTO password_resets(user_id, token_hash, created_by, created_at, expires_at) VALUES($1, $2, $3, $4, $5)")
        .bind(id)
        .bind(token_hash(&token))
        .bind(actor.id)
        .bind(now)
        .bind(now + RESET_LINK_TTL_MS)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    log_audit(&state, &actor.username, "user.reset_link", Some(&target.username), Some("Created a password reset link (valid 24 hours)")).await;
    Ok(Json(serde_json::json!({ "token": token, "expiresAt": now + RESET_LINK_TTL_MS })))
}

#[derive(Deserialize)]
pub(crate) struct ResetPayload {
    token: String,
    password: String,
}

pub(crate) async fn reset_password_handler(
    State(state): State<AppState>,
    Json(p): Json<ResetPayload>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if p.password.len() < MIN_PASSWORD_LEN {
        return Err((StatusCode::BAD_REQUEST, format!("Password must be at least {MIN_PASSWORD_LEN} characters.")));
    }
    let invalid = || (StatusCode::BAD_REQUEST, "This reset link is invalid or has expired. Ask an admin for a new one.".to_string());
    let now = now();
    let mut tx = state.db.begin().await.map_err(db_error)?;
    let user_id: Option<i64> = sqlx::query_scalar(
        "UPDATE password_resets SET used_at = $2 WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2 RETURNING user_id",
    )
    .bind(token_hash(p.token.trim()))
    .bind(now)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_error)?;
    let user_id = user_id.ok_or_else(invalid)?;
    let hash = hash_password_apart(&p.password).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let (username, email): (String, String) = sqlx::query_as(
        "UPDATE users SET password_hash = $1, must_change_password = FALSE WHERE id = $2 RETURNING username, COALESCE(email, '')",
    )
    .bind(hash)
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    state.auth.lift_blocks_of(&[&username, &email]).await;
    state.auth.revoke_all_user_sessions(user_id, "Password reset with a reset link").await;
    log_audit(&state, &username, "user.password_reset", Some(&username), Some("Set a new password with a reset link")).await;
    Ok(Json(serde_json::json!({ "ok": true, "username": username })))
}

// ---------------------------------------------------------------------------
// Sessions: your own, and (for admins) anyone's.
// ---------------------------------------------------------------------------
pub(crate) async fn my_sessions_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let user = require_current_user(&state, &headers).await?;
    let current = extract_session_id(&headers)
        // The list is made from the stored keys, so this one has to be too.
        .map(|s| crate::auth::manager::session_ref(&crate::auth::manager::session_key(&s)));
    let list = state.auth.list_user_sessions(user.id).await;
    Ok(Json(serde_json::json!({ "sessions": list, "current": current })))
}

pub(crate) async fn revoke_my_session_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(reference): AxPath<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let user = require_current_user(&state, &headers).await?;
    if !state.auth.revoke_session_by_ref(user.id, &reference).await {
        return Err((StatusCode::NOT_FOUND, "Session not found".into()));
    }
    log_audit(&state, &user.username, "session.revoke", Some(&user.username), Some("Signed out one of their sessions")).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn session_admin_target(state: &AppState, headers: &HeaderMap, id: i64) -> Result<(User, User), ApiError> {
    let actor = verify_admin(state, headers).await?;
    let target = state
        .auth
        .get_user_by_id(id)
        .await
        .ok_or_else(|| (StatusCode::NOT_FOUND, "User not found".to_string()))?;
    if target.is_admin && !actor.is_main_admin && target.id != actor.id {
        return Err((StatusCode::FORBIDDEN, "Only the main admin can see another admin's sessions.".into()));
    }
    Ok((actor, target))
}

pub(crate) async fn user_sessions_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (_, target) = session_admin_target(&state, &headers, id).await?;
    Ok(Json(serde_json::json!({ "sessions": state.auth.list_user_sessions(target.id).await })))
}

pub(crate) async fn revoke_user_sessions_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (actor, target) = session_admin_target(&state, &headers, id).await?;
    let n = state.auth.revoke_all_user_sessions(target.id, "Signed out everywhere by an admin").await;
    log_audit(&state, &actor.username, "session.revoke_all", Some(&target.username), Some(&format!("Signed out {n} session(s)"))).await;
    Ok(Json(serde_json::json!({ "ok": true, "revoked": n })))
}

pub(crate) async fn revoke_user_session_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath((id, reference)): AxPath<(i64, String)>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (actor, target) = session_admin_target(&state, &headers, id).await?;
    if !state.auth.revoke_session_by_ref(target.id, &reference).await {
        return Err((StatusCode::NOT_FOUND, "Session not found".into()));
    }
    log_audit(&state, &actor.username, "session.revoke", Some(&target.username), Some("Signed out one session")).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfilePayload {
    display_name: Option<String>,
    email: Option<String>,
}

pub(crate) async fn update_profile_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<ProfilePayload>,
) -> Result<Json<User>, ApiError> {
    let user = require_current_user(&state, &headers).await?;
    if let Some(raw) = payload.display_name.as_deref() {
        sqlx::query("UPDATE users SET display_name = $1 WHERE id = $2")
            .bind(validate_display_name(raw)?)
            .bind(user.id)
            .execute(&state.db)
            .await
            .map_err(db_error)?;
    }
    if let Some(raw) = payload.email.as_deref() {
        sqlx::query("UPDATE users SET email = $1 WHERE id = $2")
            .bind(validate_email(raw)?)
            .bind(user.id)
            .execute(&state.db)
            .await
            .map_err(db_error)?;
    }
    state.auth.invalidate_sessions();
    log_audit(&state, &user.username, "user.update", Some(&user.username), Some("Updated own profile")).await;
    let updated = state
        .auth
        .get_user_by_id(user.id)
        .await
        .ok_or_else(|| (StatusCode::NOT_FOUND, "User not found".to_string()))?;
    Ok(Json(updated))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use serde_json::json;
    use tower::ServiceExt;

    async fn call(
        router: &axum::Router,
        method: Method,
        uri: &str,
        session: Option<(&str, &str)>,
        body: serde_json::Value,
    ) -> (StatusCode, serde_json::Value) {
        let mut req = Request::builder().method(method).uri(uri).header(header::CONTENT_TYPE, "application/json");
        if let Some((sid, csrf)) = session {
            req = req.header(header::COOKIE, format!("nd_session={sid}")).header("x-csrf-token", csrf);
        }
        let res = router.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    /// Fetches a bot-check challenge and solves it.
    async fn solve(router: &axum::Router) -> serde_json::Value {
        let (_, c) = call(router, Method::GET, "/api/auth/register/challenge", None, json!({})).await;
        let challenge = c["challenge"].as_str().unwrap().to_string();
        let difficulty = c["difficulty"].as_u64().unwrap() as u32;
        let nonce = (0u64..).find(|n| super::pow_ok(&challenge, &n.to_string(), difficulty)).unwrap();
        json!({ "challenge": challenge, "nonce": nonce.to_string() })
    }

    #[test]
    fn counts_leading_zero_bits() {
        assert_eq!(super::leading_zero_bits(&[0, 0x0f]), 12);
        assert_eq!(super::leading_zero_bits(&[0x80]), 0);
        assert_eq!(super::leading_zero_bits(&[0, 0]), 16);
    }

    #[tokio::test]
    async fn reset_links_sessions_and_two_factor_policy() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));

        let (_, u) = call(&router, Method::POST, "/api/users", admin_s,
            json!({"username": "resetme", "password": "OldPass1234", "mustChangePassword": false})).await;
        let uid = u["id"].as_i64().unwrap();

        // Disabled accounts are only revealed to someone with the right password.
        call(&router, Method::PUT, &format!("/api/users/{uid}"), admin_s, json!({"disabled": true})).await;
        let (st, _) = call(&router, Method::POST, "/api/auth/login", None, json!({"username": "resetme", "password": "wrong-pass"})).await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);
        let (st, _) = call(&router, Method::POST, "/api/auth/login", None, json!({"username": "resetme", "password": "OldPass1234"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        call(&router, Method::PUT, &format!("/api/users/{uid}"), admin_s, json!({"disabled": false})).await;

        // Reset link: works once, then never again.
        let (st, link) = call(&router, Method::POST, &format!("/api/users/{uid}/reset-link"), admin_s, json!({})).await;
        assert_eq!(st, StatusCode::OK);
        let token = link["token"].as_str().unwrap().to_string();
        let (st, _) = call(&router, Method::POST, "/api/auth/reset", None, json!({"token": token, "password": "NewPass5678"})).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&router, Method::POST, "/api/auth/reset", None, json!({"token": token, "password": "Again9999"})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let (st, _) = call(&router, Method::POST, "/api/auth/login", None, json!({"username": "resetme", "password": "NewPass5678"})).await;
        assert_eq!(st, StatusCode::OK);

        // Sessions: listed for the admin and revocable.
        let (_, list) = call(&router, Method::GET, &format!("/api/users/{uid}/sessions"), admin_s, json!({})).await;
        assert_eq!(list["sessions"].as_array().unwrap().len(), 1);
        let (st, _) = call(&router, Method::DELETE, &format!("/api/users/{uid}/sessions"), admin_s, json!({})).await;
        assert_eq!(st, StatusCode::OK);
        let (_, list) = call(&router, Method::GET, &format!("/api/users/{uid}/sessions"), admin_s, json!({})).await;
        assert!(list["sessions"].as_array().unwrap().is_empty());

        // Required 2FA: a user without it can only reach the setup endpoints.
        crate::auth::policy::set_for_test("everyone");
        let sess = state.auth.create_session(uid).await.unwrap();
        let s = Some((sess.id.as_str(), sess.csrf_token.as_str()));
        let (st, body) = call(&router, Method::GET, "/api/projects", s, json!({})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert_eq!(body["code"], "two_factor_required");
        let (st, me) = call(&router, Method::GET, "/api/auth/me", s, json!({})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(me["twoFactorRequired"], true);
        crate::auth::policy::set_for_test("off");
        let (st, _) = call(&router, Method::GET, "/api/projects", s, json!({})).await;
        assert_eq!(st, StatusCode::OK);

        // An admin without 2FA can't require it for admins (would lock themselves out).
        let (st, _) = call(&router, Method::PUT, "/api/settings", admin_s, json!({"require_2fa": "admins"})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
    }

    /// Accounts made by hand, with two-factor required: first the own password, then the
    /// authenticator, then the panel.
    #[tokio::test]
    async fn first_sign_in_with_a_temporary_password_and_required_two_factor() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));

        for (policy, role) in [("admins", "admin"), ("everyone", "admin"), ("everyone", "user")] {
            let name = format!("first-{policy}-{role}");
            let (st, u) = call(&router, Method::POST, "/api/users", admin_s,
                json!({"username": name, "email": format!("{name}@x.io"), "password": "TempPass123", "mustChangePassword": true, "role": role})).await;
            assert_eq!(st, StatusCode::OK, "{u}");
            let uid = u["id"].as_i64().unwrap();
            crate::auth::policy::set_for_test(policy);
            let (st, login) = call(&router, Method::POST, "/api/auth/login", None, json!({"username": name, "password": "TempPass123"})).await;
            assert_eq!((st, &login["twoFactorRequired"]), (StatusCode::OK, &json!(true)));
            let sess = state.auth.create_session(uid).await.unwrap();
            let s = Some((sess.id.as_str(), sess.csrf_token.as_str()));

            let (_, body) = call(&router, Method::GET, "/api/projects", s, json!({})).await;
            assert_eq!(body["code"], "password_change_required");
            let (st, _) = call(&router, Method::POST, "/api/auth/2fa/setup", s, json!({"password": "TempPass123"})).await;
            assert_eq!(st, StatusCode::FORBIDDEN, "the password comes first");
            let (st, body) = call(&router, Method::POST, "/api/auth/password", s, json!({"current": "TempPass123", "next": "OwnPass12345"})).await;
            assert_eq!(st, StatusCode::OK, "{policy} {role}: {body}");

            let (_, body) = call(&router, Method::GET, "/api/projects", s, json!({})).await;
            assert_eq!(body["code"], "two_factor_required");
            let (st, setup) = call(&router, Method::POST, "/api/auth/2fa/setup", s, json!({"password": "OwnPass12345"})).await;
            assert_eq!(st, StatusCode::OK);
            assert!(setup["secret"].as_str().is_some_and(|x| x.len() >= 16));
            sqlx::query("UPDATE users SET totp_enabled = TRUE WHERE id = $1").bind(uid).execute(&state.db).await.unwrap();
            state.auth.invalidate_sessions();
            let (st, _) = call(&router, Method::GET, "/api/projects", s, json!({})).await;
            assert_eq!(st, StatusCode::OK);
            crate::auth::policy::set_for_test("off");
        }
    }

    /// Wrong passwords block the address, and an admin can lift the block.
    #[tokio::test]
    async fn wrong_passwords_block_the_address_until_an_admin_lifts_it() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));
        for name in ["blockme", "helper"] {
            call(&router, Method::POST, "/api/users", admin_s, json!({"username": name, "email": format!("{name}@x.io"), "password": "RightPass123", "mustChangePassword": false})).await;
        }
        let login = |u: &str, p: &str| call(&router, Method::POST, "/api/auth/login", None, json!({"username": u, "password": p}));
        for i in 0..5 {
            // Signing in to an own account in between wins no tries back.
            assert_eq!(login("helper", "RightPass123").await.0, StatusCode::OK);
            let want = if i < 4 { StatusCode::UNAUTHORIZED } else { StatusCode::TOO_MANY_REQUESTS };
            assert_eq!(login("blockme", "WrongPass123").await.0, want, "try {i}");
        }
        let (st, body) = login("blockme", "RightPass123").await;
        assert_eq!(st, StatusCode::TOO_MANY_REQUESTS, "{body}");
        let helper = sqlx::query_scalar::<_, i64>("SELECT id FROM users WHERE username = 'helper'").fetch_one(&state.db).await.unwrap();
        let helper = state.auth.create_session(helper).await.unwrap();
        let helper_s = Some((helper.id.as_str(), helper.csrf_token.as_str()));
        assert_eq!(call(&router, Method::GET, "/api/login-blocks", helper_s, json!({})).await.0, StatusCode::FORBIDDEN);
        assert_eq!(call(&router, Method::POST, "/api/login-blocks/unblock", helper_s, json!({"all": true})).await.0, StatusCode::FORBIDDEN);
        // Requests without a connection, as here, come from "unknown".
        let (_, list) = call(&router, Method::GET, "/api/login-blocks", admin_s, json!({})).await;
        let first = &list["items"][0];
        assert_eq!((&first["address"], &first["level"], &first["name"]), (&json!("unknown"), &json!(1), &json!("blockme")));
        assert_eq!(call(&router, Method::POST, "/api/login-blocks/unblock", admin_s, json!({"addresses": ["unknown"]})).await.0, StatusCode::OK);
        assert_eq!(login("blockme", "RightPass123").await.0, StatusCode::OK);
        // Blocked completely: nothing answers any more, except for people who are signed in.
        while !state.auth.note_refused("203.0.113.5").await {}
        sqlx::query("UPDATE login_blocks SET address = 'unknown'").execute(&state.db).await.unwrap();
        state.auth.load_gate().await;
        for path in ["/", "/api/theme", "/api/auth/me"] {
            assert_eq!(call(&router, Method::GET, path, None, json!({})).await.0, StatusCode::FORBIDDEN, "{path}");
        }
        assert_eq!(login("blockme", "RightPass123").await.0, StatusCode::FORBIDDEN);
        assert_eq!(call(&router, Method::GET, "/api/projects", helper_s, json!({})).await.0, StatusCode::OK);
        assert_eq!(call(&router, Method::POST, "/api/login-blocks/unblock", admin_s, json!({"all": true})).await.0, StatusCode::OK);
        assert_eq!(login("blockme", "RightPass123").await.0, StatusCode::OK);
        let ip: String = sqlx::query_scalar("SELECT ip FROM audit WHERE action = 'auth.login' AND target = 'blockme' LIMIT 1").fetch_one(&state.db).await.unwrap();
        assert_eq!(ip, "unknown", "the audit log has the visitor's address");
        assert_eq!(login(&"a".repeat(5000), "x").await.0, StatusCode::BAD_REQUEST);
    }

    /// Setting a password is a way to sign in as that person.
    #[tokio::test]
    async fn a_password_is_only_set_for_someone_without_more_access() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));
        let (_, app) = call(&router, Method::POST, "/api/projects", admin_s, json!({"name": "Vault", "slug": "takeover-vault", "repo_url": ""})).await;
        let app_id = app["project"]["id"].as_i64().or(app["id"].as_i64()).unwrap();
        let mut ids = Vec::new();
        for (name, panel, powers) in [("ed", vec!["users_edit"], vec!["logs"]), ("same", vec![], vec!["logs"]), ("more", vec![], vec!["logs", "env"]), ("panel", vec!["users_create"], vec![])] {
            let grants = if powers.is_empty() { json!([]) } else { json!([{"scope": "project", "id": app_id, "powers": powers}]) };
            let (st, u) = call(&router, Method::POST, "/api/users", admin_s, json!({
                "username": format!("takeover-{name}"), "email": format!("takeover-{name}@x.io"), "password": "FirstPass123",
                "mustChangePassword": false, "panelPowers": panel, "grants": grants})).await;
            assert_eq!(st, StatusCode::OK, "{u}");
            ids.push(u["id"].as_i64().unwrap());
        }
        let ed = state.auth.create_session(ids[0]).await.unwrap();
        let ed_s = Some((ed.id.as_str(), ed.csrf_token.as_str()));
        for (id, by, want) in [(ids[1], ed_s, StatusCode::OK), (ids[2], ed_s, StatusCode::FORBIDDEN), (ids[3], ed_s, StatusCode::FORBIDDEN), (ids[2], admin_s, StatusCode::OK)] {
            let (st, body) = call(&router, Method::PUT, &format!("/api/users/{id}"), by, json!({"password": "SecondPass123"})).await;
            assert_eq!(st, want, "{body}");
        }
        // Editing anything else is still fine.
        let (st, _) = call(&router, Method::PUT, &format!("/api/users/{}", ids[2]), ed_s, json!({"displayName": "More"})).await;
        assert_eq!(st, StatusCode::OK);
    }

    #[tokio::test]
    async fn panel_backups_are_deleted_by_admins_and_kept_by_number() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));
        let (_, u) = call(&router, Method::POST, "/api/users", admin_s,
            json!({"username": "reader", "email": "reader@x.io", "password": "ReaderPass12", "mustChangePassword": false})).await;
        let user = state.auth.create_session(u["id"].as_i64().unwrap()).await.unwrap();
        let user_s = Some((user.id.as_str(), user.csrf_token.as_str()));

        let dir = crate::maintenance::backup_dir(state.cluster.data_dir());
        std::fs::create_dir_all(&dir).unwrap();
        // Names of its own: other tests may use the same folder.
        let (gone, kept) = (dir.join("manual-4102444800.dump"), dir.join("manual-4102444801.dump"));
        let foreign = dir.join("notes-4102444800.txt");
        for file in [&gone, &kept, &foreign] {
            std::fs::write(file, "x").unwrap();
        }

        let url = "/api/system/backups/manual-4102444800.dump";
        let (st, _) = call(&router, Method::DELETE, url, user_s, json!({})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert!(gone.exists());
        let (st, _) = call(&router, Method::DELETE, url, admin_s, json!({})).await;
        assert_eq!(st, StatusCode::OK);
        assert!(!gone.exists() && kept.exists(), "only the chosen one");
        let (st, _) = call(&router, Method::DELETE, url, admin_s, json!({})).await;
        assert_eq!(st, StatusCode::NOT_FOUND);
        for name in ["notes-4102444800.txt", "..%2Fmanual-4102444801.dump"] {
            let (st, _) = call(&router, Method::DELETE, &format!("/api/system/backups/{name}"), admin_s, json!({})).await;
            assert_eq!(st, StatusCode::BAD_REQUEST, "{name}");
        }
        assert!(kept.exists() && foreign.exists());
        let _ = std::fs::remove_file(kept);
        let _ = std::fs::remove_file(foreign);

        // How many are kept: shown with the list, changed in the settings.
        let (_, list) = call(&router, Method::GET, "/api/system/backups", admin_s, json!({})).await;
        assert_eq!((&list["keepDaily"], &list["keepManual"]), (&json!(7), &json!(20)));
        let (st, _) = call(&router, Method::PUT, "/api/settings", admin_s, json!({"db_backup_keep": "3", "db_manual_backup_keep": "5"})).await;
        assert_eq!(st, StatusCode::OK);
        let (_, list) = call(&router, Method::GET, "/api/system/backups", admin_s, json!({})).await;
        assert_eq!((&list["keepDaily"], &list["keepManual"]), (&json!(3), &json!(5)));
        let (st, _) = call(&router, Method::PUT, "/api/settings", admin_s, json!({"db_manual_backup_keep": "0"})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn a_new_password_lifts_the_pause_after_wrong_ones() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));
        let (_, u) = call(&router, Method::POST, "/api/users", admin_s,
            json!({"username": "pausedone", "email": "pausedone@x.io", "password": "OldPass1234", "mustChangePassword": false})).await;
        let uid = u["id"].as_i64().unwrap();
        let login = |who: &'static str, pw: &'static str| call(&router, Method::POST, "/api/auth/login", None, json!({"username": who, "password": pw}));

        for _ in 0..5 {
            login("PausedOne", "wrong-pass").await;
        }
        assert_eq!(login("pausedone", "OldPass1234").await.0, StatusCode::TOO_MANY_REQUESTS);
        call(&router, Method::PUT, &format!("/api/users/{uid}"), admin_s, json!({"password": "ByAdmin1234"})).await;
        assert_eq!(login("pausedone", "ByAdmin1234").await.0, StatusCode::OK);

        for _ in 0..5 {
            login("pausedone@x.io", "wrong-pass").await;
        }
        assert_eq!(login("pausedone@x.io", "ByAdmin1234").await.0, StatusCode::TOO_MANY_REQUESTS);
        let (_, link) = call(&router, Method::POST, &format!("/api/users/{uid}/reset-link"), admin_s, json!({})).await;
        call(&router, Method::POST, "/api/auth/reset", None, json!({"token": link["token"], "password": "ByLink12345"})).await;
        assert_eq!(login("pausedone@x.io", "ByLink12345").await.0, StatusCode::OK);
    }

    #[tokio::test]
    async fn registration_approval_and_delegated_access() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));

        // Register: needs a solved bot check; neutral ack; duplicate is silent.
        let (st, _) = call(&router, Method::POST, "/api/auth/register", None,
            json!({"username": "bot", "email": "bot@x.io", "password": "BotPass1234"})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "no bot check");
        let reg = |extra: serde_json::Value| {
            let mut v = json!({"username": "priya", "email": "Priya@Acme.io", "password": "PriyaPass123", "displayName": "Priya"});
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            v
        };
        let (st, _) = call(&router, Method::POST, "/api/auth/register", None, reg(solve(&router).await)).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&router, Method::POST, "/api/auth/register", None, reg(solve(&router).await)).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&router, Method::POST, "/api/auth/login", None, json!({"username": "priya", "password": "PriyaPass123"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        let (_, list) = call(&router, Method::GET, "/api/requests", admin_s, json!({})).await;
        let list = list.as_array().unwrap();
        assert_eq!(list.len(), 1, "duplicate request was not stored");
        let req_id = list[0]["id"].as_i64().unwrap();
        let (st, approved) = call(&router, Method::POST, &format!("/api/requests/{req_id}/approve"), admin_s, json!({})).await;
        assert_eq!(st, StatusCode::OK);
        let priya_id = approved["userId"].as_i64().unwrap();

        // Approved account signs in by email and starts with no app access.
        let (st, login) = call(&router, Method::POST, "/api/auth/login", None, json!({"username": "priya@acme.io", "password": "PriyaPass123"})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(login["user"]["access"]["projects"], json!({}));

        // Self-registration toggle.
        let (st, _) = call(&router, Method::PUT, "/api/settings", admin_s, json!({"allow_registration": "false"})).await;
        assert!(st.is_success());
        let mut late = json!({"username": "late", "email": "late@x.io", "password": "LatePass123"});
        late.as_object_mut().unwrap().extend(solve(&router).await.as_object().unwrap().clone());
        let (st, _) = call(&router, Method::POST, "/api/auth/register", None, late).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // Delegation: a lead with deploy + manage on one app can give deploy, not env.
        let (_, shop) = call(&router, Method::POST, "/api/projects", admin_s, json!({"name": "Shop", "slug": "acct-shop", "repo_url": ""})).await;
        let (_, blog) = call(&router, Method::POST, "/api/projects", admin_s, json!({"name": "Blog", "slug": "acct-blog", "repo_url": ""})).await;
        let (shop_id, blog_id) = (shop["id"].as_i64().unwrap(), blog["id"].as_i64().unwrap());
        let (st, lead) = call(&router, Method::POST, "/api/users", admin_s, json!({
            "username": "lead", "password": "LeadPass123", "mustChangePassword": false,
            "grants": [{"scope": "project", "id": shop_id, "powers": ["deploy", "access_manage"]}]
        })).await;
        assert_eq!(st, StatusCode::OK);
        let lead_id = lead["id"].as_i64().unwrap();
        let lead_sess = state.auth.create_session(lead_id).await.unwrap();
        let lead_s = Some((lead_sess.id.as_str(), lead_sess.csrf_token.as_str()));
        let path = format!("/api/access/project/{shop_id}/{priya_id}");
        let (st, _) = call(&router, Method::PUT, &path, lead_s, json!({"powers": ["deploy"]})).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&router, Method::PUT, &path, lead_s, json!({"powers": ["env"]})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _) = call(&router, Method::PUT, &format!("/api/access/project/{blog_id}/{priya_id}"), lead_s, json!({"powers": []})).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "no manage access on the other app");
        let priya = state.auth.get_user_by_id(priya_id).await.unwrap();
        assert!(priya.has_project_power(shop_id, &["deploy"]));
        assert!(!priya.has_project_power(shop_id, &["env"]));
        assert!(!priya.can_access_project(blog_id));

        let (st, _) = call(&router, Method::GET, "/api/panel/logs", lead_s, json!({})).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "the panel's log is for people who manage the system");
        let (st, _) = call(&router, Method::GET, "/api/panel/logs", admin_s, json!({})).await;
        assert_eq!(st, StatusCode::OK);

        // Temporary passwords block everything but the password change.
        let (_, temp) = call(&router, Method::POST, "/api/users", admin_s, json!({"username": "newbie", "password": "TempPass123"})).await;
        let temp_sess = state.auth.create_session(temp["id"].as_i64().unwrap()).await.unwrap();
        let temp_s = Some((temp_sess.id.as_str(), temp_sess.csrf_token.as_str()));
        let (st, body) = call(&router, Method::GET, "/api/projects", temp_s, json!({})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert_eq!(body["code"], "password_change_required");
        let (st, _) = call(&router, Method::POST, "/api/auth/password", temp_s, json!({"current": "TempPass123", "next": "OwnPass4567", "revokeOtherSessions": false})).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&router, Method::GET, "/api/projects", temp_s, json!({})).await;
        assert_eq!(st, StatusCode::OK);
    }

    /// "This device" in My Account: the current session is one of the listed ones.
    #[tokio::test]
    async fn own_sessions_mark_the_current_one() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let here = state.auth.create_session(1).await.unwrap();
        let other = state.auth.create_session(1).await.unwrap();
        let (st, body) = call(&router, Method::GET, "/api/auth/sessions", Some((here.id.as_str(), here.csrf_token.as_str())), json!({})).await;
        assert_eq!(st, StatusCode::OK);
        let marked: Vec<_> = body["sessions"].as_array().unwrap().iter().filter(|s| s["ref"] == body["current"]).collect();
        assert_eq!(marked.len(), 1, "{body}");
        let other_ref = crate::auth::manager::session_ref(&crate::auth::manager::session_key(&other.id));
        assert_ne!(body["current"], json!(other_ref));
    }

    #[tokio::test]
    async fn create_permissions_ownership_ips_and_limits() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));
        let node: i64 = sqlx::query_scalar(
            "INSERT INTO nodes(name, region, tags_json, status, is_local, public_ip, mesh_ip, wg_pubkey, wg_endpoint,
                node_token_hash, node_version, capabilities_json, metrics_json, last_seen_at, created_at, updated_at)
             VALUES('core', 'default', '[]', 'online', TRUE, '', '10.200.0.1', '', '', 'h', 'v', '{}', '{}', 0, 0, 0)
             RETURNING id",
        )
        .fetch_one(&state.db)
        .await
        .unwrap();

        let (st, u) = call(&router, Method::POST, "/api/users", admin_s,
            json!({"username": "maker", "password": "MakerPass123", "mustChangePassword": false, "panelPowers": ["create_services"]})).await;
        assert_eq!(st, StatusCode::OK, "{u}");
        let uid = u["id"].as_i64().unwrap();
        let sess = state.auth.create_session(uid).await.unwrap();
        let s = Some((sess.id.as_str(), sess.csrf_token.as_str()));

        // Only the kinds they were given.
        let (st, _) = call(&router, Method::POST, "/api/projects", s,
            json!({"name": "Site", "slug": "maker-site", "repo_url": "", "project_kind": "website"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _) = call(&router, Method::POST, "/api/databases", s,
            json!({"name": "makerdb", "dbName": "makerdb", "dbUser": "maker", "dbPassword": "MakerDbPass1"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, svc) = call(&router, Method::POST, "/api/projects", s,
            json!({"name": "Api", "slug": "maker-api", "repo_url": "", "project_kind": "service"})).await;
        assert_eq!(st, StatusCode::OK, "{svc}");
        let svc_id = svc["id"].as_i64().unwrap();

        // The creator owns it: every service power, including delete.
        let powers: Vec<String> = sqlx::query_scalar(
            "SELECT powers_json FROM access_grants WHERE user_id = $1 AND scope_type = 'project' AND scope_id = $2",
        )
        .bind(uid)
        .bind(svc_id)
        .fetch_all(&state.db)
        .await
        .unwrap();
        assert_eq!(powers.len(), 1);
        assert!(powers[0].contains("app_delete") && powers[0].contains("services_manage"), "{}", powers[0]);
        let (st, _) = call(&router, Method::GET, &format!("/api/projects/{svc_id}"), s, json!({})).await;
        assert_eq!(st, StatusCode::OK);

        // Node IPs and the app's IP: admin only, must be one of the node's addresses.
        let (st, _) = call(&router, Method::POST, &format!("/api/cluster/nodes/{node}/ips"), s, json!({"ip": "203.0.113.7"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, ips) = call(&router, Method::POST, &format!("/api/cluster/nodes/{node}/ips"), admin_s, json!({"ip": "203.0.113.7", "label": "main"})).await;
        assert_eq!(st, StatusCode::OK, "{ips}");
        let ip_id = ips["ips"][0]["id"].as_i64().unwrap();
        let (st, _) = call(&router, Method::POST, &format!("/api/cluster/nodes/{node}/ips"), admin_s, json!({"ip": "not-an-ip"})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let (st, _) = call(&router, Method::PUT, &format!("/api/projects/{svc_id}/ip"), admin_s, json!({"ip": "198.51.100.1"})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let (st, _) = call(&router, Method::PUT, &format!("/api/projects/{svc_id}/ip"), s, json!({"ip": "203.0.113.7"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, app) = call(&router, Method::PUT, &format!("/api/projects/{svc_id}/ip"), admin_s, json!({"ip": "203.0.113.7"})).await;
        assert_eq!(st, StatusCode::OK, "{app}");
        assert_eq!(app["bind_ip"], "203.0.113.7");
        let (st, _) = call(&router, Method::DELETE, &format!("/api/cluster/nodes/{node}/ips/{ip_id}"), admin_s, json!({})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "an IP in use can't be removed");
        call(&router, Method::PUT, &format!("/api/projects/{svc_id}/ip"), admin_s, json!({"ip": ""})).await;
        let (st, _) = call(&router, Method::DELETE, &format!("/api/cluster/nodes/{node}/ips/{ip_id}"), admin_s, json!({})).await;
        assert_eq!(st, StatusCode::OK);

        // Resource limits: admin only, validated.
        let (st, _) = call(&router, Method::PUT, &format!("/api/projects/{svc_id}/limits"), s, json!({"cpu": 50})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _) = call(&router, Method::PUT, &format!("/api/projects/{svc_id}/limits"), admin_s, json!({"cpu": -5})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let (st, app) = call(&router, Method::PUT, &format!("/api/projects/{svc_id}/limits"), admin_s, json!({"cpu": 150, "memoryMb": 512})).await;
        assert_eq!(st, StatusCode::OK, "{app}");
        assert_eq!(app["cpu_limit"], 150);
        assert_eq!(app["memory_limit_mb"], 512);
    }

    #[tokio::test]
    async fn app_limits_creation_admin_tab_and_guards() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));
        let (_, u) = call(&router, Method::POST, "/api/users", admin_s,
            json!({"username": "limiter", "password": "LimiterPass123", "mustChangePassword": false, "panelPowers": ["create_websites"]})).await;
        let sess = state.auth.create_session(u["id"].as_i64().unwrap()).await.unwrap();
        let s = Some((sess.id.as_str(), sess.csrf_token.as_str()));

        // Limits chosen at creation are stored; bad values are refused; empty means none.
        let (st, _) = call(&router, Method::POST, "/api/projects", s,
            json!({"name": "Bad", "slug": "limit-bad", "repo_url": "", "cpu_limit": -5})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let (st, plain) = call(&router, Method::POST, "/api/projects", s,
            json!({"name": "Plain", "slug": "limit-plain", "repo_url": ""})).await;
        assert_eq!(st, StatusCode::OK, "{plain}");
        assert_eq!((plain["cpu_limit"].as_i64(), plain["disk_limit_mb"].as_i64(), plain["backup_limit"].as_i64()), (Some(0), Some(0), Some(0)));
        let (st, site) = call(&router, Method::POST, "/api/projects", s,
            json!({"name": "Capped", "slug": "limit-capped", "repo_url": "", "cpu_limit": 50, "memory_limit_mb": 256, "disk_limit_mb": 1, "backup_limit": 2})).await;
        assert_eq!(st, StatusCode::OK, "{site}");
        let id = site["id"].as_i64().unwrap();
        assert_eq!((site["cpu_limit"].as_i64(), site["memory_limit_mb"].as_i64(), site["disk_limit_mb"].as_i64(), site["backup_limit"].as_i64()),
            (Some(50), Some(256), Some(1), Some(2)));

        // Only admins change limits afterwards, and only admins see the App Configs list.
        let (st, _) = call(&router, Method::PUT, &format!("/api/projects/{id}/limits"), s, json!({"cpu": 1})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _) = call(&router, Method::GET, "/api/limits", s, json!({})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, list) = call(&router, Method::GET, "/api/limits", admin_s, json!({})).await;
        assert_eq!(st, StatusCode::OK);
        let row = list["limits"].as_array().unwrap().iter().find(|r| r["name"] == "Capped").expect("listed");
        assert_eq!((row["kind"].as_str(), row["cpu"].as_i64(), row["diskMb"].as_i64(), row["backups"].as_i64()), (Some("website"), Some(50), Some(1), Some(2)));
        let (st, _) = call(&router, Method::PUT, &format!("/api/projects/{id}/limits"), admin_s, json!({"backups": -1})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let (st, app) = call(&router, Method::PUT, &format!("/api/projects/{id}/limits"), admin_s,
            json!({"cpu": 0, "memoryMb": 0, "diskMb": 1, "backups": 2})).await;
        assert_eq!(st, StatusCode::OK, "{app}");
        assert_eq!(app["cpu_limit"], 0, "0 clears a limit");

        // Backup limit: at the limit, a new backup is refused.
        for _ in 0..2 {
            sqlx::query("INSERT INTO backups(project_id, kind, path, size_bytes, note, created_at) VALUES($1, 'full-snapshot', '', 0, 'n', 0)")
                .bind(id)
                .execute(&state.db)
                .await
                .unwrap();
        }
        let (st, _) = call(&router, Method::POST, &format!("/api/projects/{id}/backup"), admin_s, json!({})).await;
        assert_eq!(st, StatusCode::CONFLICT);

        // Disk limit: over it, the app can't be started.
        let dir = std::path::PathBuf::from(site["deploy_dir"].as_str().unwrap());
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("big.bin"), vec![0u8; 2 * 1024 * 1024]).unwrap();
        let (st, _) = call(&router, Method::POST, &format!("/api/projects/{id}/start"), admin_s, json!({})).await;
        assert_eq!(st, StatusCode::CONFLICT);
        let _ = std::fs::remove_dir_all(&dir);

        // Databases have limits too.
        let db_id: i64 = sqlx::query_scalar(
            "INSERT INTO databases(name, engine, db_name, db_user, db_password, port, is_superuser, access_mode, allowed_ips, domain, status, data_dir, created_at, updated_at)
             VALUES('Limited DB', 'postgres', 'ldb', 'lu', 'x', 5999, FALSE, 'local', '', '', 'stopped', '', 0, 0) RETURNING id",
        )
        .fetch_one(&state.db)
        .await
        .unwrap();
        let (st, res) = call(&router, Method::PUT, &format!("/api/databases/{db_id}/limits"), admin_s,
            json!({"cpu": 100, "memoryMb": 512, "diskMb": 4096})).await;
        assert_eq!(st, StatusCode::OK, "{res}");
        assert_eq!(res["appliesOnRestart"], true);
        let (_, list) = call(&router, Method::GET, "/api/limits", admin_s, json!({})).await;
        let row = list["limits"].as_array().unwrap().iter().find(|r| r["name"] == "Limited DB").expect("db listed");
        assert_eq!((row["kind"].as_str(), row["diskMb"].as_i64()), (Some("database"), Some(4096)));
    }

    #[tokio::test]
    async fn archive_backups_build_in_the_background_and_report_status() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));

        let (st, site) = call(&router, Method::POST, "/api/projects", admin_s,
            json!({"name": "Bk", "slug": "bk-archive", "repo_url": ""})).await;
        assert_eq!(st, StatusCode::OK, "{site}");
        let id = site["id"].as_i64().unwrap();
        let deploy = std::path::PathBuf::from(site["deploy_dir"].as_str().unwrap());
        std::fs::create_dir_all(deploy.join("app/sub")).unwrap();
        std::fs::write(deploy.join("app/hello.txt"), "hi").unwrap();

        let (st, bad) = call(&router, Method::POST, &format!("/api/projects/{id}/backup"), admin_s,
            json!({"ignore": ["../x"]})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{bad}");

        let (st, started) = call(&router, Method::POST, &format!("/api/projects/{id}/backup"), admin_s, json!({"note": "first"})).await;
        assert_eq!(st, StatusCode::OK, "{started}");
        assert_eq!(started["status"], "running");
        let bid = started["backupId"].as_i64().unwrap();

        // It finishes in the background.
        let mut item = serde_json::Value::Null;
        for _ in 0..50 {
            let (_, list) = call(&router, Method::GET, &format!("/api/projects/{id}/backups"), admin_s, json!({})).await;
            item = list.as_array().unwrap().iter().find(|b| b["id"] == bid).cloned().unwrap_or_default();
            if item["status"] == "complete" || item["status"] == "failed" {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert_eq!(item["status"], "complete", "{item}");
        assert_eq!(item["format"], "archive");
        assert_eq!(item["fileCount"], 1);
        assert_eq!(item["createdBy"], "admin");
        assert_eq!(item["checksumSha256"].as_str().unwrap().len(), 64);
        assert!(item["size"].as_u64().unwrap() > 0);

        // The archive lives outside the app's own folder.
        let archive = crate::backups::archive_path(state.cluster.data_dir(), id, bid);
        assert!(archive.is_file());
        assert!(!archive.starts_with(&deploy));

        // The archive downloads as a file whose bytes match its checksum.
        let (sid, csrf) = admin_s.unwrap();
        let dl = router
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/projects/{id}/backups/{bid}/download"))
                    .header(header::COOKIE, format!("nd_session={sid}"))
                    .header("x-csrf-token", csrf)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dl.status(), StatusCode::OK);
        assert!(dl.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().contains(&format!("-{bid}.tar.gz")));
        let bytes = axum::body::to_bytes(dl.into_body(), 64 * 1024 * 1024).await.unwrap();
        assert_eq!(bytes.len() as u64, std::fs::metadata(&archive).unwrap().len());
        assert_eq!(format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(&bytes)), item["checksumSha256"].as_str().unwrap());

        // A locked backup can't be deleted; once unlocked, deleting removes the archive too.
        let (st, _) = call(&router, Method::PUT, &format!("/api/projects/{id}/backups/{bid}/lock"), admin_s, json!({"locked": true})).await;
        assert_eq!(st, StatusCode::OK);
        let (_, list) = call(&router, Method::GET, &format!("/api/projects/{id}/backups"), admin_s, json!({})).await;
        assert!(list.as_array().unwrap().iter().any(|b| b["id"] == bid && b["locked"] == true));
        let (st, _) = call(&router, Method::DELETE, &format!("/api/projects/{id}/backups/{bid}"), admin_s, json!({})).await;
        assert_eq!(st, StatusCode::CONFLICT);
        assert!(archive.is_file());
        let (st, _) = call(&router, Method::PUT, &format!("/api/projects/{id}/backups/{bid}/lock"), admin_s, json!({"locked": false})).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&router, Method::PUT, &format!("/api/projects/{id}/backups/99999/lock"), admin_s, json!({"locked": true})).await;
        assert_eq!(st, StatusCode::NOT_FOUND);
        let (st, _) = call(&router, Method::DELETE, &format!("/api/projects/{id}/backups/{bid}"), admin_s, json!({})).await;
        assert_eq!(st, StatusCode::OK);
        assert!(!archive.exists());

        // Only one backup runs at a time.
        sqlx::query("INSERT INTO backups(project_id, status, created_at) VALUES($1, 'running', 1)").bind(id).execute(&state.db).await.unwrap();
        let (st, _) = call(&router, Method::POST, &format!("/api/projects/{id}/backup"), admin_s, json!({})).await;
        assert_eq!(st, StatusCode::CONFLICT);
        let _ = std::fs::remove_dir_all(&deploy);
    }

    #[tokio::test]
    async fn restoring_a_backup_replaces_files_and_env_and_refuses_damaged_archives() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));

        let (st, site) = call(&router, Method::POST, "/api/projects", admin_s,
            json!({"name": "Rs", "slug": "rs-restore", "repo_url": ""})).await;
        assert_eq!(st, StatusCode::OK, "{site}");
        let id = site["id"].as_i64().unwrap();
        let deploy = std::path::PathBuf::from(site["deploy_dir"].as_str().unwrap());
        let app = deploy.join("app");
        std::fs::create_dir_all(app.join("keep")).unwrap();
        std::fs::write(app.join("hello.txt"), "v1").unwrap();
        std::fs::write(app.join("keep/inner.txt"), "inner").unwrap();
        state.projects.set_env_var(id, "FOO", "1", true).await.unwrap();

        // Back up.
        let (_, started) = call(&router, Method::POST, &format!("/api/projects/{id}/backup"), admin_s, json!({})).await;
        let bid = started["backupId"].as_i64().unwrap();
        for _ in 0..50 {
            let (_, list) = call(&router, Method::GET, &format!("/api/projects/{id}/backups"), admin_s, json!({})).await;
            if list.as_array().unwrap().iter().any(|b| b["id"] == bid && b["status"] == "complete") {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }

        // The app changes after the backup: edit, add, delete, and a new env var.
        std::fs::write(app.join("hello.txt"), "v2").unwrap();
        std::fs::write(app.join("extra.txt"), "added later").unwrap();
        std::fs::remove_file(app.join("keep/inner.txt")).unwrap();
        state.projects.set_env_var(id, "BAR", "2", true).await.unwrap();

        async fn wait_restore(router: &axum::Router, id: i64, admin_s: Option<(&str, &str)>) -> serde_json::Value {
            let mut last = serde_json::Value::Null;
            for _ in 0..100 {
                let (_, status) = call(router, Method::GET, &format!("/api/projects/{id}/backups/restore-status"), admin_s, json!({})).await;
                if status["state"] == "done" || status["state"] == "failed" {
                    return status;
                }
                last = status;
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            last
        }

        // Restore: replaces everything.
        let (st, res) = call(&router, Method::POST, &format!("/api/projects/{id}/backups/restore"), admin_s, json!({"backupId": bid})).await;
        assert_eq!(st, StatusCode::OK, "{res}");
        assert_eq!(res["status"], "running");
        let done = wait_restore(&router, id, admin_s).await;
        assert_eq!(done["state"], "done", "{done}");
        assert_eq!(std::fs::read_to_string(app.join("hello.txt")).unwrap(), "v1");
        assert_eq!(std::fs::read_to_string(app.join("keep/inner.txt")).unwrap(), "inner");
        assert!(!app.join("extra.txt").exists(), "files that weren't in the backup are removed");
        let env = state.projects.get_env_map(id).await;
        assert!(env.contains_key("FOO") && !env.contains_key("BAR"), "env is replaced, not merged");
        let undo: Vec<_> = std::fs::read_dir(deploy.join(".pre-restore")).unwrap().flatten().collect();
        assert_eq!(undo.len(), 1);
        assert_eq!(std::fs::read_to_string(undo[0].path().join("extra.txt")).unwrap(), "added later", "the previous state is kept for undo");

        // A damaged archive is refused and the live files are not touched.
        std::fs::write(app.join("hello.txt"), "live").unwrap();
        let archive = crate::backups::archive_path(state.cluster.data_dir(), id, bid);
        let mut bytes = std::fs::read(&archive).unwrap();
        let mid = bytes.len() / 2;
        bytes[mid] ^= 0xFF;
        std::fs::write(&archive, &bytes).unwrap();
        let (st, _) = call(&router, Method::POST, &format!("/api/projects/{id}/backups/restore"), admin_s, json!({"backupId": bid})).await;
        assert_eq!(st, StatusCode::OK);
        let failed = wait_restore(&router, id, admin_s).await;
        assert_eq!(failed["state"], "failed", "{failed}");
        assert!(failed["message"].as_str().unwrap().contains("damaged"), "{failed}");
        assert_eq!(std::fs::read_to_string(app.join("hello.txt")).unwrap(), "live", "live files untouched");

        // An incomplete backup can't be restored.
        let running: i64 = sqlx::query_scalar("INSERT INTO backups(project_id, status, created_at) VALUES($1, 'failed', 1) RETURNING id")
            .bind(id)
            .fetch_one(&state.db)
            .await
            .unwrap();
        let (st, _) = call(&router, Method::POST, &format!("/api/projects/{id}/backups/restore"), admin_s, json!({"backupId": running})).await;
        assert_eq!(st, StatusCode::CONFLICT);
        let _ = std::fs::remove_dir_all(&deploy);
    }

    #[tokio::test]
    async fn older_folder_backups_and_env_only_backups_restore_safely() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));

        let (st, site) = call(&router, Method::POST, "/api/projects", admin_s,
            json!({"name": "Old", "slug": "old-backups", "repo_url": ""})).await;
        assert_eq!(st, StatusCode::OK, "{site}");
        let id = site["id"].as_i64().unwrap();
        let deploy = std::path::PathBuf::from(site["deploy_dir"].as_str().unwrap());
        let app = deploy.join("app");
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(app.join("live.txt"), "live").unwrap();
        std::fs::write(app.join("extra.txt"), "added later").unwrap();

        // A folder backup: files/ and backup.env.
        let old = deploy.join("backups/backup-1");
        std::fs::create_dir_all(old.join("files")).unwrap();
        std::fs::write(old.join("files/live.txt"), "from the old backup").unwrap();
        std::fs::write(old.join("backup.env"), "OLD=1\n").unwrap();
        let old_id: i64 = sqlx::query_scalar(
            "INSERT INTO backups(project_id, kind, path, size_bytes, note, created_at) VALUES($1, 'full-snapshot', $2, 10, 'old', 1) RETURNING id",
        )
        .bind(id)
        .bind(old.to_string_lossy().to_string())
        .fetch_one(&state.db)
        .await
        .unwrap();

        async fn restore_and_wait(router: &axum::Router, id: i64, backup_id: i64, admin_s: Option<(&str, &str)>) -> serde_json::Value {
            let (st, res) = call(router, Method::POST, &format!("/api/projects/{id}/backups/restore"), admin_s, json!({"backupId": backup_id})).await;
            assert_eq!(st, StatusCode::OK, "{res}");
            for _ in 0..100 {
                let (_, status) = call(router, Method::GET, &format!("/api/projects/{id}/backups/restore-status"), admin_s, json!({})).await;
                if status["state"] == "done" || status["state"] == "failed" {
                    return status;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            serde_json::Value::Null
        }

        let done = restore_and_wait(&router, id, old_id, admin_s).await;
        assert_eq!(done["state"], "done", "{done}");
        assert_eq!(std::fs::read_to_string(app.join("live.txt")).unwrap(), "from the old backup");
        assert!(!app.join("extra.txt").exists(), "folder backups replace files instead of merging");
        assert!(state.projects.get_env_map(id).await.contains_key("OLD"));

        // An environment-only backup restores the variables and leaves every file alone.
        state.projects.set_env_var(id, "NEWER", "1", true).await.unwrap();
        std::fs::write(app.join("later.txt"), "keep me").unwrap();
        let env_dir = deploy.join("backups/backup-2");
        std::fs::create_dir_all(&env_dir).unwrap();
        std::fs::write(env_dir.join("backup.env"), "ONLY=1\n").unwrap();
        let env_id: i64 = sqlx::query_scalar(
            "INSERT INTO backups(project_id, kind, path, size_bytes, note, created_at) VALUES($1, 'env-only', $2, 5, 'env', 2) RETURNING id",
        )
        .bind(id)
        .bind(env_dir.to_string_lossy().to_string())
        .fetch_one(&state.db)
        .await
        .unwrap();
        let done = restore_and_wait(&router, id, env_id, admin_s).await;
        assert_eq!(done["state"], "done", "{done}");
        assert!(done["message"].as_str().unwrap().contains("environment variables"), "{done}");
        assert_eq!(std::fs::read_to_string(app.join("later.txt")).unwrap(), "keep me", "files untouched");
        let env = state.projects.get_env_map(id).await;
        assert!(env.contains_key("ONLY") && !env.contains_key("NEWER"));

        // Deleting the app removes its archives.
        let archive_dir = crate::backups::archive_dir(state.cluster.data_dir(), id);
        std::fs::create_dir_all(&archive_dir).unwrap();
        std::fs::write(archive_dir.join("backup-9.tar.gz"), "x").unwrap();
        let (st, _) = call(&router, Method::DELETE, &format!("/api/projects/{id}"), admin_s, json!({"confirm": "old-backups"})).await;
        assert_eq!(st, StatusCode::OK);
        assert!(!archive_dir.exists());
        let _ = std::fs::remove_dir_all(&deploy);
    }

    #[tokio::test]
    async fn app_pairing_codes_are_one_time_and_bound_to_the_apps_secret() {
        use base64::Engine;
        use sha2::{Digest, Sha256};
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));
        let challenge_of = |v: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(v.as_bytes()));
        let verifier = "v".repeat(43);

        // A code needs a signed-in browser session and a well-formed challenge.
        let (st, _) = call(&router, Method::POST, "/api/auth/device-pair/code", None, json!({"name": "iPhone", "challenge": challenge_of(&verifier)})).await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);
        let (st, _) = call(&router, Method::POST, "/api/auth/device-pair/code", admin_s, json!({"name": "iPhone", "challenge": "short"})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // Wrong secret: refused, and the code is burned, so the right secret no longer works either.
        let (st, body) = call(&router, Method::POST, "/api/auth/device-pair/code", admin_s, json!({"name": "iPhone", "challenge": challenge_of(&verifier)})).await;
        assert_eq!(st, StatusCode::OK);
        let code = body["code"].as_str().unwrap().to_string();
        let (st, _) = call(&router, Method::POST, "/api/auth/device-pair/redeem", None, json!({"code": code, "verifier": "x".repeat(43)})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let (st, _) = call(&router, Method::POST, "/api/auth/device-pair/redeem", None, json!({"code": code, "verifier": verifier})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // Right secret: a device token, once.
        let (_, body) = call(&router, Method::POST, "/api/auth/device-pair/code", admin_s, json!({"name": "iPhone", "challenge": challenge_of(&verifier)})).await;
        let code = body["code"].as_str().unwrap().to_string();
        let (st, tok) = call(&router, Method::POST, "/api/auth/device-pair/redeem", None, json!({"code": code, "verifier": verifier})).await;
        assert_eq!(st, StatusCode::OK);
        let token = tok["token"].as_str().unwrap().to_string();
        let (st, _) = call(&router, Method::POST, "/api/auth/device-pair/redeem", None, json!({"code": code, "verifier": verifier})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // The new device token is a device session, which cannot start another pairing.
        let (device, _) = state.auth.get_session(&token).await.unwrap();
        assert!(device.device);
        let dev_s = Some((device.id.as_str(), device.csrf_token.as_str()));
        let (st, _) = call(&router, Method::POST, "/api/auth/device-pair/code", dev_s, json!({"name": "other", "challenge": challenge_of(&verifier)})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
    }

    async fn get_cached(router: &axum::Router, uri: &str, session: Option<(&str, &str)>) -> (StatusCode, String, serde_json::Value) {
        let mut req = Request::builder().method(Method::GET).uri(uri);
        if let Some((sid, csrf)) = session {
            req = req.header(header::COOKIE, format!("nd_session={sid}")).header("x-csrf-token", csrf);
        }
        let res = router.clone().oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
        let status = res.status();
        let tag = res.headers().get("x-cache").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        let bytes = axum::body::to_bytes(res.into_body(), 4 * 1024 * 1024).await.unwrap();
        (status, tag, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    #[tokio::test]
    async fn cached_lists_count_once_clear_on_writes_and_never_leak_redacted_nodes() {
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let admin = state.auth.create_session(1).await.unwrap();
        let admin_s = Some((admin.id.as_str(), admin.csrf_token.as_str()));
        let (_, u) = call(&router, Method::POST, "/api/users", admin_s,
            json!({"username": "viewer", "password": "ViewerPass12", "mustChangePassword": false})).await;
        let viewer = state.auth.create_session(u["id"].as_i64().unwrap()).await.unwrap();
        let viewer_s = Some((viewer.id.as_str(), viewer.csrf_token.as_str()));

        // One request, one count: a miss, then a hit.
        state.cache.invalidate_all();
        let before = state.cache.stats();
        let (st, tag, _) = get_cached(&router, "/api/projects", admin_s).await;
        assert_eq!((st, tag.as_str()), (StatusCode::OK, "MISS"));
        let (_, tag, _) = get_cached(&router, "/api/projects", admin_s).await;
        assert_eq!(tag, "HIT");
        let after = state.cache.stats();
        assert_eq!(after.misses - before.misses, 1, "a cold request counts one miss, not two");
        assert_eq!(after.hits - before.hits, 1);

        // Any successful write clears the cache at once.
        call(&router, Method::POST, "/api/users", admin_s, json!({"username": "another", "password": "AnotherPass12", "mustChangePassword": false})).await;
        let (_, tag, _) = get_cached(&router, "/api/projects", admin_s).await;
        assert_eq!(tag, "MISS");

        // Overview: administrators share a copy, other people have their own.
        let (_, tag, _) = get_cached(&router, "/api/overview", admin_s).await;
        assert_eq!(tag, "MISS");
        let (_, tag, _) = get_cached(&router, "/api/overview", admin_s).await;
        assert_eq!(tag, "HIT");
        let (_, tag, _) = get_cached(&router, "/api/overview", viewer_s).await;
        assert_eq!(tag, "MISS", "a viewer never gets the administrator's copy");

        // Nodes: the redacted copy (no public address) and the full one stay apart.
        sqlx::query(
            "INSERT INTO nodes(name, status, is_local, public_ip, created_at, updated_at)
             VALUES('core-test', 'online', TRUE, '203.0.113.7', 1, 1)
             ON CONFLICT (name) DO UPDATE SET public_ip = '203.0.113.7'",
        )
        .execute(&state.db)
        .await
        .unwrap();
        state.cache.invalidate_all();
        let (_, _, full) = get_cached(&router, "/api/cluster/nodes", admin_s).await;
        let (_, _, redacted) = get_cached(&router, "/api/cluster/nodes", viewer_s).await;
        let public_of = |v: &serde_json::Value| v.as_array().and_then(|a| a.iter().find(|n| n["isLocal"] == true)).map(|n| n["publicIp"].as_str().unwrap_or("").to_string());
        assert_eq!(public_of(&full).as_deref(), Some("203.0.113.7"));
        assert_eq!(public_of(&redacted).as_deref(), Some(""), "a viewer must not see the public address");
        let (_, tag, again_full) = get_cached(&router, "/api/cluster/nodes", admin_s).await;
        assert_eq!(tag, "HIT");
        assert_eq!(public_of(&again_full).as_deref(), Some("203.0.113.7"));
        let (_, tag, again_redacted) = get_cached(&router, "/api/cluster/nodes", viewer_s).await;
        assert_eq!(tag, "HIT");
        assert_eq!(public_of(&again_redacted).as_deref(), Some(""));
    }

    #[tokio::test]
    async fn a_revoked_session_loses_its_open_log_stream() {
        use std::time::Duration;
        let state = crate::api::common::tests_state_helper().await;
        let router = crate::api::create_router(state.clone());
        let keeper = state.auth.create_session(1).await.unwrap();
        let phone = state.auth.create_device_session(1, "203.0.113.5", "WebDep app: iPhone").await.unwrap();

        let open = |sid: String| {
            let router = router.clone();
            async move {
                let req = Request::builder()
                    .uri("/api/logs/stream")
                    .header(header::AUTHORIZATION, format!("Bearer {sid}"))
                    .body(Body::empty())
                    .unwrap();
                let res = router.oneshot(req).await.unwrap();
                assert_eq!(res.status(), StatusCode::OK);
                tokio::spawn(axum::body::to_bytes(res.into_body(), 64 * 1024))
            }
        };
        let phone_stream = open(phone.id.clone()).await;
        let keeper_stream = open(keeper.id.clone()).await;

        let phone_ref = crate::auth::manager::session_ref(&crate::auth::manager::session_key(&phone.id));
        let (st, _) = call(&router, Method::DELETE, &format!("/api/auth/sessions/{phone_ref}"),
            Some((keeper.id.as_str(), keeper.csrf_token.as_str())), serde_json::json!({})).await;
        assert_eq!(st, StatusCode::OK);

        let body = tokio::time::timeout(Duration::from_secs(5), phone_stream).await
            .expect("the revoked stream must end").unwrap().unwrap();
        assert!(String::from_utf8_lossy(&body).contains("event: revoked"));
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(!keeper_stream.is_finished(), "another session's stream stays open");
        keeper_stream.abort();
    }

    #[test]
    fn the_old_repository_name_is_never_used() {
        use crate::git::Git;
        assert_eq!(Git::current_webdep_slug("Ded-LMFAO/webdep"), "justnixx/WebDep");
        assert_eq!(Git::current_webdep_slug("someone/fork"), "someone/fork");
    }
}
