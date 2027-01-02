use axum::{
    extract::{Path as AxPath, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::Response,
    Json,
};
use serde::Deserialize;

use super::common::*;
use crate::auth::{
    generate_backup_codes, generate_totp_secret, hash_password_apart,
    verify_password_apart, verify_totp_code,
};

#[derive(Deserialize)]
pub(crate) struct LoginPayload {
    username: String,
    password: String,
}



/// The host the browser used to reach the panel (from the Host header, which Caddy passes on), as
/// passkeys need it: see `passkey::check_origin`.
fn request_host(headers: &HeaderMap) -> String {
    headers
        .get(axum::http::header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(crate::auth::passkey::host_only)
        .unwrap_or_default()
}

/// The answer for a blocked address. The sign-in page reads the seconds ("in N seconds") to show a
/// countdown.
fn blocked_message(seconds: u64) -> String {
    let time = match seconds.div_ceil(60) {
        m if m < 60 => format!("{m} min"),
        m => format!("{} h", m.div_ceil(60)),
    };
    format!("Too many wrong passwords from your address, so it is blocked. Try again in {seconds} seconds ({time}).")
}

fn blocked(seconds: u64) -> (StatusCode, String) {
    (StatusCode::TOO_MANY_REQUESTS, blocked_message(seconds))
}

const MAX_LOGIN_LEN: usize = 1024;

pub(crate) async fn login_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<LoginPayload>,
) -> Result<Response, (StatusCode, String)> {
    // Longer than any account or password can be: nothing to look up, and nothing to remember.
    if payload.username.len() > MAX_LOGIN_LEN || payload.password.len() > MAX_LOGIN_LEN {
        return Err((StatusCode::BAD_REQUEST, "The username or password is too long.".to_string()));
    }
    // Always revoke any pre-existing session cookie when starting a new login attempt
    if let Some(old_sid) = extract_session_id(&headers) {
        state.auth.delete_session(&old_sid).await;
    }

    // Wrong passwords block the address they come from, never the account (see `auth::blocks`).
    let ip = client_ip(&headers);
    let name = payload.username.trim().to_lowercase();
    if let Some(seconds) = state.auth.address_blocked_for(&ip).await {
        return Err(blocked(seconds));
    }
    if !state.auth.take_login_try(&ip, &name) {
        // Its last tries are being checked at this moment.
        return Err(blocked(60));
    }

    // Sync Main Admin login ID & password from .env (supports live editing .env without server
    // restart). After the checks above, because it can mean checking a password.
    state.auth.ensure_admin().await;

    // Same answer whether or not the username exists, so it never tells which accounts are real.
    let wrong_password = || async {
        use crate::auth::blocks::Blocked;
        if let Some(how) = state.auth.block_after_wrong_password(&ip, &name).await {
            let (time, answer) = match how {
                Blocked::Seconds(s) => (format!("for {} minutes", s.div_ceil(60)), blocked(s)),
                Blocked::UntilLifted => ("from the whole panel".to_string(), (StatusCode::FORBIDDEN, SHUT_OUT.to_string())),
            };
            log_audit(&state, "panel", "auth.lockout", Some(&name), Some(&format!("Blocked {ip} {time} after wrong passwords"))).await;
            return answer;
        }
        let left = state.auth.login_tries_left(&ip);
        (
            StatusCode::UNAUTHORIZED,
            format!("Wrong username or password. {left} attempt{} left before your address is blocked.", if left == 1 { "" } else { "s" }),
        )
    };

    let Some((user, hash)) = state.auth.get_user_by_username(payload.username.trim()).await else {
        verify_password_apart(&payload.password, None).await;
        // Explain only to someone who knows the request's password.
        let request = super::accounts::request_status_for_login(&state, &payload.username, &payload.password).await;
        if request.is_some() {
            state.auth.right_password(&ip, &name);
        }
        match request.as_deref() {
            Some("pending") => {
                return Err((StatusCode::FORBIDDEN, "Your account request is waiting for admin approval.".to_string()))
            }
            Some("rejected") => return Err((StatusCode::FORBIDDEN, "Your account request was declined.".to_string())),
            _ => {}
        }
        return Err(wrong_password().await);
    };

    if !verify_password_apart(&payload.password, Some(&hash)).await {
        return Err(wrong_password().await);
    }

    state.auth.right_password(&ip, &name);

    // Only somebody with the right password gets here, or learns about it.
    if let Some(rem) = state.auth.check_lockout(&format!("2fa_user:{}", user.id)) {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            format!("Account temporarily locked due to failed 2FA attempts ({} seconds remaining).", rem),
        ));
    }

    // The main admin has signed in with the password from `.env` (the first-login password or
    // one typed there to reset it): from now on keep only its hash there.
    if user.is_main_admin {
        let (_, env_pass, _) = crate::config::Config::read_dotenv_admin();
        if !env_pass.is_empty() && !crate::config::Config::is_password_hash(&env_pass) && verify_password_apart(&env_pass, Some(&hash)).await {
            crate::config::Config::sync_dotenv_admin(None, Some(&hash));
        }
    }

    // Only someone who knows the password learns the account is disabled.
    if user.disabled {
        return Err((StatusCode::FORBIDDEN, "Account is disabled by administrator".to_string()));
    }

    // If 2FA is enabled on this account, require 2FA challenge verification before creating a session
    if user.totp_enabled {
        let mfa_token = state.auth.create_mfa_challenge(user.id);
        let mut res = Json(serde_json::json!({
            "requires2fa": true,
            "mfaToken": mfa_token,
            "username": user.username,
        }))
        .into_response();
        // Ensure no session cookie exists while awaiting 2FA completion
        let is_https = is_https_request(&headers, state.auth.force_secure_cookies);
        if let Ok(hv) = HeaderValue::from_str(&clear_session_cookie_value(is_https)) {
            res.headers_mut().insert(header::SET_COOKIE, hv);
        }
        return Ok(res);
    }

    log_audit(&state, &user.username, "auth.login", Some(&user.username), Some("User signed in")).await;
    create_authenticated_response(&state, &headers, user).await
}

#[derive(Deserialize)]
pub(crate) struct Verify2faLoginPayload {
    #[serde(rename = "mfaToken")]
    mfa_token: String,
    code: String,
}

pub(crate) async fn verify_2fa_login_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<Verify2faLoginPayload>,
) -> Result<Response, (StatusCode, String)> {
    if payload.mfa_token.len() > MAX_LOGIN_LEN {
        return Err((StatusCode::UNAUTHORIZED, "2FA session expired. Please sign in again.".to_string()));
    }
    if let Some(seconds) = state.auth.address_blocked_for(&client_ip(&headers)).await {
        return Err(blocked(seconds));
    }
    let lock_key = format!("2fa:{}", payload.mfa_token);
    if let Some(rem) = state.auth.check_lockout(&lock_key) {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            format!("Too many invalid 2FA attempts. Locked for {} seconds.", rem),
        ));
    }

    let user_id = state
        .auth
        .peek_mfa_challenge(&payload.mfa_token)
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "2FA session expired. Please sign in again.".to_string()))?;

    let user_2fa_key = format!("2fa_user:{}", user_id);
    if let Some(rem) = state.auth.check_lockout(&user_2fa_key) {
        state.auth.consume_mfa_challenge(&payload.mfa_token);
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            format!("Too many failed 2FA attempts. Locked for {} seconds.", rem),
        ));
    }

    let user = state
        .auth
        .get_user_by_id(user_id)
        .await
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "User not found".to_string()))?;

    if user.disabled {
        state.auth.consume_mfa_challenge(&payload.mfa_token);
        return Err((StatusCode::FORBIDDEN, "Account is disabled".to_string()));
    }

    if !state.auth.verify_user_2fa(user.id, &payload.code).await {
        let token_lock = state.auth.record_failure(&lock_key);
        let user_lock = state.auth.record_failure(&user_2fa_key);
        if let Some(lock_s) = token_lock.or(user_lock) {
            state.auth.consume_mfa_challenge(&payload.mfa_token);
            log_audit(&state, &user.username, "auth.lockout", Some(&user.username), Some("Account locked after repeated failed 2FA attempts")).await;
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                format!("Too many failed 2FA attempts. Locked for {} seconds.", lock_s),
            ));
        }
        return Err((StatusCode::UNAUTHORIZED, "Invalid 6-digit authenticator code or recovery code".to_string()));
    }

    state.auth.clear_failures(&lock_key);
    state.auth.clear_failures(&user_2fa_key);
    state.auth.consume_mfa_challenge(&payload.mfa_token);

    log_audit(
        &state,
        &user.username,
        "auth.login",
        Some(&user.username),
        Some("User signed in with 2FA verification"),
    )
    .await;

    create_authenticated_response(&state, &headers, user).await
}

pub(crate) async fn logout_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, StatusCode> {
    if let Some(session_id) = extract_session_id(&headers) {
        state.auth.delete_session(&session_id).await;
    }
    let is_https = is_https_request(&headers, state.auth.force_secure_cookies);
    let mut res = (StatusCode::OK, "Logged out").into_response();
    if let Ok(hv) = HeaderValue::from_str(&clear_session_cookie_value(is_https)) {
        res.headers_mut().insert(header::SET_COOKIE, hv);
    }
    res.headers_mut().insert(
        header::HeaderName::from_static("clear-site-data"),
        HeaderValue::from_static("\"cache\", \"storage\""),
    );
    Ok(res)
}

pub(crate) async fn me_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<LoginResponse>, StatusCode> {
    let session_id = extract_session_id(&headers).ok_or(StatusCode::UNAUTHORIZED)?;
    let (session, mut user) = state
        .auth
        .get_session(&session_id)
        .await
        .ok_or(StatusCode::UNAUTHORIZED)?;

    user.presence = if user.disabled {
        "offline".to_string()
    } else {
        state.auth.presence_for_user(user.id)
    };
    let active_sessions = state.auth.count_active_sessions(user.id).await;
    let passkey_count = state.auth.count_user_passkeys(user.id).await;
    Ok(Json(LoginResponse {
        two_factor_required: crate::auth::policy::needs_two_factor_setup(&user),
        user,
        csrf: session.csrf_token,
        active_sessions,
        passkey_count,
    }))
}

#[derive(Deserialize)]
pub(crate) struct DeviceTokenPayload {
    name: String,
}

/// Pairs a device: a long-lived bearer token for the mobile app. The app signs in normally (with
/// 2FA when enabled), asks for the token, then signs that browser-style session out. A device
/// token cannot mint another one, so a stolen phone cannot keep access alive after revocation.
pub(crate) async fn device_token_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<DeviceTokenPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let session_id = extract_session_id(&headers).ok_or((StatusCode::UNAUTHORIZED, "Sign in first.".to_string()))?;
    let (session, user) = state
        .auth
        .get_session(&session_id)
        .await
        .ok_or((StatusCode::UNAUTHORIZED, "Sign in first.".to_string()))?;
    if session.device {
        return Err((StatusCode::FORBIDDEN, "A paired device cannot pair another device. Sign in with your password.".to_string()));
    }
    let name: String = payload.name.trim().chars().filter(|c| !c.is_control()).take(60).collect();
    if name.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "Give the device a name.".to_string()));
    }
    let device = state
        .auth
        .create_device_session(user.id, &client_ip(&headers), &format!("WebDep app: {name}"))
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to create device token".to_string()))?;
    log_audit(&state, &user.username, "auth.device_pair", Some(&user.username), Some(&format!("Paired device \"{name}\""))).await;
    Ok(Json(serde_json::json!({
        "token": device.id,
        "expiresAt": device.expires_at,
        "ref": crate::auth::manager::session_ref(&crate::auth::manager::session_key(&device.id)),
    })))
}

#[derive(Deserialize)]
pub(crate) struct PairCodePayload {
    name: String,
    /// URL-safe base64 of the SHA-256 of a secret the app keeps (PKCE).
    challenge: String,
}

fn is_pkce_value(s: &str) -> bool {
    s.len() == 43 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Step one of signing the app in with a passkey: the signed-in web page asks for a one-time code.
/// The code is worth nothing without the app's secret, lasts a minute and works once.
pub(crate) async fn device_pair_code_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<PairCodePayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let session_id = extract_session_id(&headers).ok_or((StatusCode::UNAUTHORIZED, "Sign in first.".to_string()))?;
    let (session, user) = state
        .auth
        .get_session(&session_id)
        .await
        .ok_or((StatusCode::UNAUTHORIZED, "Sign in first.".to_string()))?;
    if session.device {
        return Err((StatusCode::FORBIDDEN, "A paired device cannot pair another device. Sign in with your password.".to_string()));
    }
    if !is_pkce_value(&payload.challenge) {
        return Err((StatusCode::BAD_REQUEST, "Invalid request from the app.".to_string()));
    }
    let name: String = payload.name.trim().chars().filter(|c| !c.is_control()).take(60).collect();
    if name.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "Give the device a name.".to_string()));
    }
    let code = crate::auth::password::random_token(32);
    let stored = state.auth.put_pair_code(
        code.clone(),
        crate::auth::manager::PairEntry {
            user_id: user.id,
            name,
            challenge: payload.challenge,
            ip: client_ip(&headers),
            expires_s: crate::auth::manager::Auth::now_secs() + crate::auth::manager::PAIR_CODE_TTL_S,
        },
    );
    if !stored {
        return Err((StatusCode::SERVICE_UNAVAILABLE, "Too many sign-ins in progress. Try again in a minute.".to_string()));
    }
    Ok(Json(serde_json::json!({ "code": code, "expiresIn": crate::auth::manager::PAIR_CODE_TTL_S })))
}

#[derive(Deserialize)]
pub(crate) struct PairRedeemPayload {
    code: String,
    verifier: String,
}

/// Step two: the app swaps the code, plus the secret behind its challenge, for the device token.
/// Public (the app has no session yet), so it is rate limited per address and burns a code on
/// the first try.
pub(crate) async fn device_pair_redeem_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<PairRedeemPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    use base64::Engine;
    use sha2::{Digest, Sha256};
    let ip = client_ip(&headers);
    let limit_key = format!("pair:{ip}");
    if state.auth.check_lockout(&limit_key).is_some() {
        return Err((StatusCode::TOO_MANY_REQUESTS, "Too many attempts. Try again later.".to_string()));
    }
    let fail = || {
        state.auth.record_failure_limit(&limit_key, 10, 600);
        (StatusCode::BAD_REQUEST, "This sign-in link expired. Start again from the app.".to_string())
    };
    let Some(entry) = state.auth.take_pair_code(payload.code.trim()) else {
        return Err(fail());
    };
    let digest = Sha256::digest(payload.verifier.as_bytes());
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest);
    if !constant_time_eq(&challenge, &entry.challenge) {
        return Err(fail());
    }
    let user = state
        .auth
        .get_user_by_id(entry.user_id)
        .await
        .filter(|u| !u.disabled)
        .ok_or((StatusCode::FORBIDDEN, "This account cannot pair a device.".to_string()))?;
    let device = state
        .auth
        .create_device_session(user.id, &ip, &format!("WebDep app: {}", entry.name))
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to create device token".to_string()))?;
    state.auth.clear_failures(&limit_key);
    log_audit(&state, &user.username, "auth.device_pair", Some(&user.username), Some(&format!("Paired device \"{}\" with a web sign-in started from {}", entry.name, entry.ip))).await;
    Ok(Json(serde_json::json!({
        "token": device.id,
        "expiresAt": device.expires_at,
        "ref": crate::auth::manager::session_ref(&crate::auth::manager::session_key(&device.id)),
    })))
}

#[derive(Deserialize)]
pub(crate) struct PresencePayload {
    state: String,
}

pub(crate) async fn presence_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<PresencePayload>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let session_id = extract_session_id(&headers).ok_or(StatusCode::UNAUTHORIZED)?;
    let normalized = match payload.state.trim().to_ascii_lowercase().as_str() {
        "online" => "online",
        "idle" => "idle",
        "offline" => "offline",
        _ => "online",
    };
    let (_, user) = state
        .auth
        .get_session_with_touch(&session_id, normalized == "online")
        .await
        .ok_or(StatusCode::UNAUTHORIZED)?;

    state.auth.set_session_presence(&session_id, user.id, normalized);

    Ok(Json(serde_json::json!({
        "ok": true,
        "presence": if user.disabled { "offline".to_string() } else { state.auth.presence_for_user(user.id) }
    })))
}

#[derive(Deserialize)]
pub(crate) struct PasswordChangePayload {
    current: String,
    next: String,
    #[serde(rename = "totpCode")]
    totp_code: Option<String>,
    #[serde(rename = "revokeOtherSessions")]
    revoke_other_sessions: Option<bool>,
}

pub(crate) async fn change_password_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<PasswordChangePayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let session_id = extract_session_id(&headers)
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Unauthorized session".to_string()))?;
    let (_, user) = state
        .auth
        .get_session(&session_id)
        .await
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Unauthorized session".to_string()))?;

    let (_, current_hash) = state
        .auth
        .get_user_by_username(&user.username)
        .await
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "User not found".to_string()))?;

    check_own_password(&state, user.id, &payload.current, &current_hash, "Current password is incorrect").await?;

    if user.totp_enabled {
        let code = payload.totp_code.as_deref().unwrap_or("").trim();
        if code.is_empty() {
            return Err((
                StatusCode::BAD_REQUEST,
                "Two-Factor Authentication is enabled: please enter your 6-digit authenticator code".to_string(),
            ));
        }
        if !state.auth.verify_user_2fa(user.id, code).await {
            return Err((StatusCode::BAD_REQUEST, "Invalid 2FA authenticator code".to_string()));
        }
    }

    if payload.next.len() < 8 {
        return Err((
            StatusCode::BAD_REQUEST,
            "New password must be at least 8 characters long".to_string(),
        ));
    }

    if payload.next == payload.current {
        return Err((
            StatusCode::BAD_REQUEST,
            "New password must be different from your current password".to_string(),
        ));
    }

    let next_hash = hash_password_apart(&payload.next)
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to hash password".to_string()))?;

    sqlx::query("UPDATE users SET password_hash = $1, must_change_password = FALSE WHERE id = $2")
        .bind(&next_hash)
        .bind(user.id)
        .execute(&state.db)
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Database error".to_string()))?;

    if user.is_main_admin {
        // The hash, not the password: `.env` keeps no plain-text password.
        crate::config::Config::sync_dotenv_admin(Some(&user.username), Some(&next_hash));
    }

    let revoked = if payload.revoke_other_sessions.unwrap_or(true) {
        state.auth.revoke_other_sessions(user.id, &session_id).await
    } else {
        0
    };

    log_audit(
        &state,
        &user.username,
        "user.update",
        Some(&user.username),
        Some(&format!("Changed account password (revoked {} other sessions)", revoked)),
    )
    .await;

    Ok(Json(serde_json::json!({
        "ok": true,
        "revokedSessions": revoked
    })))
}

#[derive(Deserialize)]
pub(crate) struct Setup2faPayload {
    password: String,
}

pub(crate) async fn setup_2fa_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<Setup2faPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let user = current_user(&state, &headers)
        .await
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Unauthorized".to_string()))?;
    verify_current_user_password(&state, &user, &payload.password).await?;

    let secret = generate_totp_secret();
    // Stored encrypted (as are enabled secrets): a database copy must not be enough to pass 2FA.
    let sealed = crate::vault::Vault::seal_setting(&secret)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    sqlx::query("UPDATE users SET totp_pending_secret = $1 WHERE id = $2")
        .bind(&sealed)
        .bind(user.id)
        .execute(&state.db)
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to save pending 2FA secret".to_string()))?;

    // Refresh real-world UTC offset in background so verification works even if local system clock is shifted
    std::thread::spawn(|| {
        crate::auth::sync_real_utc_offset();
    });

    let safe_label: String = user
        .username
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
        .collect();
    let label = if safe_label.is_empty() { "admin" } else { &safe_label };
    let otpauth_url = format!(
        "otpauth://totp/WebDep:{}?secret={}&issuer=WebDep",
        label, secret
    );

    Ok(Json(serde_json::json!({
        "secret": secret,
        "otpauthUrl": otpauth_url,
        "account": user.username,
        "issuer": "WebDep"
    })))
}

#[derive(Deserialize)]
pub(crate) struct Enable2faPayload {
    code: String,
}

pub(crate) async fn enable_2fa_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<Enable2faPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let user = current_user(&state, &headers)
        .await
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Unauthorized".to_string()))?;

    let pending_secret: Option<String> = sqlx::query_scalar::<_, Option<String>>(
        "SELECT totp_pending_secret FROM users WHERE id = $1",
    )
    .bind(user.id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()
    .flatten()
    .map(|raw| crate::vault::Vault::open_setting(&raw))
    .filter(|s| !s.is_empty());

    let Some(secret) = pending_secret else {
        return Err((
            StatusCode::BAD_REQUEST,
            "No pending 2FA setup found. Click 'Setup 2FA' first.".to_string(),
        ));
    };

    if !verify_totp_code(&secret, &payload.code) {
        return Err((
            StatusCode::BAD_REQUEST,
            "Invalid 6-digit code. Make sure you scanned the QR code or entered the secret key in your authenticator app.".to_string(),
        ));
    }

    let backup_codes = generate_backup_codes();
    // Only fingerprints of the recovery codes are kept: the codes themselves are shown once, below.
    let backup_json = crate::auth::manager::hash_backup_codes(&backup_codes);
    let sealed_secret = crate::vault::Vault::seal_setting(&secret)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    sqlx::query(
        "UPDATE users SET totp_secret = $1, totp_pending_secret = NULL, totp_enabled = TRUE, totp_backup_codes = $2 WHERE id = $3",
    )
    .bind(&sealed_secret)
    .bind(&backup_json)
    .bind(user.id)
    .execute(&state.db)
    .await
    .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to enable 2FA".to_string()))?;

    apply_2fa_state_change(&state, &user.username, "Enabled Two-Factor Authentication (2FA)").await;

    Ok(Json(serde_json::json!({
        "ok": true,
        "backupCodes": backup_codes
    })))
}

#[derive(Deserialize)]
pub(crate) struct Disable2faPayload {
    password: String,
    code: String,
}

pub(crate) async fn disable_2fa_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<Disable2faPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let user = current_user(&state, &headers)
        .await
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Unauthorized".to_string()))?;
    verify_current_user_password(&state, &user, &payload.password).await?;

    if !state.auth.verify_user_2fa(user.id, &payload.code).await {
        return Err((
            StatusCode::BAD_REQUEST,
            "Invalid 6-digit authenticator code or recovery code".to_string(),
        ));
    }

    sqlx::query(
        "UPDATE users SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled = FALSE, totp_backup_codes = '[]' WHERE id = $1",
    )
    .bind(user.id)
    .execute(&state.db)
    .await
    .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to disable 2FA".to_string()))?;

    apply_2fa_state_change(&state, &user.username, "Disabled Two-Factor Authentication (2FA)").await;

    Ok(Json(serde_json::json!({ "ok": true })))
}

pub(crate) async fn revoke_other_sessions_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let session_id = extract_session_id(&headers)
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Unauthorized".to_string()))?;
    let (_, user) = state
        .auth
        .get_session(&session_id)
        .await
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Unauthorized".to_string()))?;

    let revoked = state.auth.revoke_other_sessions(user.id, &session_id).await;
    log_audit(
        &state,
        &user.username,
        "user.update",
        Some(&user.username),
        Some(&format!("Revoked {} other active session(s)", revoked)),
    )
    .await;

    Ok(Json(serde_json::json!({ "ok": true, "revoked": revoked })))
}

// ---------------------------------------------------------------------------
// Passkey & Biometric (WebAuthn) Handlers
// ---------------------------------------------------------------------------
pub(crate) async fn list_passkeys_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let user = current_user(&state, &headers)
        .await
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Unauthorized".to_string()))?;
    let passkeys = state.auth.list_passkeys(user.id).await;
    Ok(Json(serde_json::json!({ "passkeys": passkeys })))
}

pub(crate) async fn passkey_register_start_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let user = current_user(&state, &headers)
        .await
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Unauthorized".to_string()))?;
    let (challenge_id, challenge_b64) = state.auth.create_passkey_challenge(Some(user.id));
    let existing: Vec<String> = state
        .auth
        .list_passkeys(user.id)
        .await
        .into_iter()
        .map(|p| p.credential_id)
        .collect();
    let user_id_b64 = crate::auth::b64url_encode(format!("webdep-user-{}", user.id).as_bytes());
    Ok(Json(serde_json::json!({
        "challengeId": challenge_id,
        "challenge": challenge_b64,
        "user": {
            "id": user_id_b64,
            "name": user.username,
            "displayName": user.username,
        },
        "excludeCredentials": existing,
    })))
}

#[derive(Deserialize)]
pub(crate) struct PasskeyRegisterFinishPayload {
    #[serde(rename = "challengeId")]
    challenge_id: String,
    name: Option<String>,
    #[serde(rename = "credentialId")]
    credential_id: String,
    #[serde(rename = "publicKeySpki")]
    public_key_spki: Option<String>,
    #[serde(rename = "attestationObject")]
    attestation_object: Option<String>,
    #[serde(rename = "authenticatorData")]
    authenticator_data: Option<String>,
    #[serde(rename = "clientDataJSON")]
    client_data_json: String,
}

pub(crate) async fn passkey_register_finish_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<PasskeyRegisterFinishPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let user = current_user(&state, &headers)
        .await
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Unauthorized".to_string()))?;
    let (uid_opt, expected_challenge) = state
        .auth
        .consume_passkey_challenge(&payload.challenge_id)
        .ok_or_else(|| (StatusCode::BAD_REQUEST, "Passkey registration challenge expired. Please try again.".to_string()))?;
    if uid_opt != Some(user.id) {
        return Err((StatusCode::BAD_REQUEST, "Passkey challenge user mismatch".to_string()));
    }

    let label = payload
        .name
        .as_deref()
        .unwrap_or("Passkey / Biometric Device");
    let info = state
        .auth
        .register_passkey(
            user.id,
            label,
            &payload.credential_id,
            payload.public_key_spki.as_deref(),
            payload.attestation_object.as_deref(),
            payload.authenticator_data.as_deref(),
            &payload.client_data_json,
            &expected_challenge,
            &request_host(&headers),
        )
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;

    log_audit(
        &state,
        &user.username,
        "user.update",
        Some(&user.username),
        Some(&format!("Registered passkey / biometric device '{}'", info.name)),
    )
    .await;

    let passkeys = state.auth.list_passkeys(user.id).await;
    Ok(Json(serde_json::json!({
        "ok": true,
        "passkey": info,
        "passkeys": passkeys,
    })))
}

pub(crate) async fn delete_passkey_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let user = current_user(&state, &headers)
        .await
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Unauthorized".to_string()))?;
    if !state.auth.delete_passkey(user.id, id).await {
        return Err((StatusCode::NOT_FOUND, "Passkey not found".to_string()));
    }
    log_audit(
        &state,
        &user.username,
        "user.update",
        Some(&user.username),
        Some(&format!("Removed passkey #{}", id)),
    )
    .await;
    let passkeys = state.auth.list_passkeys(user.id).await;
    Ok(Json(serde_json::json!({
        "ok": true,
        "passkeys": passkeys,
    })))
}

#[derive(Deserialize, Default)]
pub(crate) struct PasskeyLoginStartPayload {
    username: Option<String>,
}

pub(crate) async fn passkey_login_start_handler(
    State(state): State<AppState>,
    Json(payload): Json<PasskeyLoginStartPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let total = state.auth.total_passkeys_count().await;
    if total == 0 {
        return Err((
            StatusCode::BAD_REQUEST,
            "No passkeys or biometric devices are registered yet. Sign in with your password and add one in Settings -> Security.".to_string(),
        ));
    }
    let cred_ids = state
        .auth
        .list_login_credential_ids(payload.username.as_deref())
        .await;
    if cred_ids.is_empty() && payload.username.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false) {
        return Err((
            StatusCode::BAD_REQUEST,
            "No passkeys registered for this username.".to_string(),
        ));
    }
    let (challenge_id, challenge_b64) = state.auth.create_passkey_challenge(None);
    Ok(Json(serde_json::json!({
        "challengeId": challenge_id,
        "challenge": challenge_b64,
        "allowCredentials": cred_ids,
    })))
}

#[derive(Deserialize)]
pub(crate) struct PasskeyLoginFinishPayload {
    #[serde(rename = "challengeId")]
    challenge_id: String,
    #[serde(rename = "credentialId")]
    credential_id: String,
    #[serde(rename = "authenticatorData")]
    authenticator_data: String,
    #[serde(rename = "clientDataJSON")]
    client_data_json: String,
    signature: String,
}

pub(crate) async fn passkey_login_finish_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<PasskeyLoginFinishPayload>,
) -> Result<Response, (StatusCode, String)> {
    if let Some(old_sid) = extract_session_id(&headers) {
        state.auth.delete_session(&old_sid).await;
    }

    let (_uid_opt, expected_challenge) = state
        .auth
        .consume_passkey_challenge(&payload.challenge_id)
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Passkey login challenge expired. Please try again.".to_string()))?;

    let (user, passkey_name) = state
        .auth
        .verify_passkey_login(
            &payload.credential_id,
            &payload.authenticator_data,
            &payload.client_data_json,
            &payload.signature,
            &expected_challenge,
            &request_host(&headers),
        )
        .await
        .map_err(|e| (StatusCode::UNAUTHORIZED, e))?;

    log_audit(
        &state,
        &user.username,
        "auth.login",
        Some(&user.username),
        Some(&format!("User signed in via Passkey / Biometrics ({})", passkey_name)),
    )
    .await;

    create_authenticated_response(&state, &headers, user).await
}

// ---------------------------------------------------------------------------
// Projects Handlers
// ---------------------------------------------------------------------------
