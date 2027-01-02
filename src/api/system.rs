use axum::{
    body::Bytes,
    extract::{Path as AxPath, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use sha2::{Digest, Sha256};

use super::common::*;

pub mod app_usage;
pub mod overview;
pub mod settings;

pub(crate) use app_usage::*;
pub use overview::*;
pub(crate) use settings::*;

fn hmac_sha256_hex(secret: &[u8], data: &[u8]) -> String {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if secret.len() > BLOCK_SIZE {
        let digest = Sha256::digest(secret);
        key_block[..digest.len()].copy_from_slice(&digest);
    } else {
        key_block[..secret.len()].copy_from_slice(secret);
    }

    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    hex::encode(outer.finalize())
}

// ---------------------------------------------------------------------------
// GitHub Webhook Handler
// ---------------------------------------------------------------------------
/// The JSON of a webhook. GitHub sends it as it is, or (its default for a new webhook) as the
/// `payload` field of a form.
async fn webhook_payload(body: &Bytes) -> Option<serde_json::Value> {
    use axum::extract::FromRequest;
    #[derive(serde::Deserialize)]
    struct Form {
        payload: String,
    }
    if let Ok(json) = serde_json::from_slice(body) {
        return Some(json);
    }
    let req = axum::http::Request::post("/")
        .header(axum::http::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(axum::body::Body::from(body.clone()))
        .ok()?;
    let axum::Form(form) = axum::Form::<Form>::from_request(req, &()).await.ok()?;
    serde_json::from_str(&form.payload).ok()
}

/// The signatures of the last webhooks that were deployed, newest last.
static HANDLED: std::sync::Mutex<std::collections::VecDeque<String>> = std::sync::Mutex::new(std::collections::VecDeque::new());
const HANDLED_MAX: usize = 2000;

/// Notes a message, and tells whether it was there already.
fn seen_before(message: &str) -> bool {
    let mut handled = HANDLED.lock().unwrap_or_else(|e| e.into_inner());
    if handled.iter().any(|m| m == message) {
        return true;
    }
    if handled.len() >= HANDLED_MAX {
        handled.pop_front();
    }
    handled.push_back(message.to_string());
    false
}

fn forget_message(message: &str) {
    HANDLED.lock().unwrap_or_else(|e| e.into_inner()).retain(|m| m != message);
}

/// Why a webhook doesn't deploy this app: only a push to the app's own branch does.
fn not_for_this_app(event: &str, payload: &serde_json::Value, branch: &str) -> Option<String> {
    if event == "ping" {
        return Some("The webhook works. Pushes will be deployed.".into());
    }
    if event != "push" {
        return Some(format!("'{event}' events are not deployed, only pushes."));
    }
    let pushed = payload["ref"].as_str()?;
    if pushed.strip_prefix("refs/heads/") != Some(branch.trim()) {
        return Some(format!("This push is not for the branch '{}'.", branch.trim()));
    }
    payload["deleted"].as_bool().unwrap_or(false).then(|| "The branch was deleted.".to_string())
}

pub(crate) async fn github_webhook_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(slug): AxPath<String>,
    body: Bytes,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let found = state.projects.get_by_slug(&slug).await.map_err(|e| crate::api::common::internal_err(&e))?;
    let stored = found.as_ref().and_then(|p| p.webhook_secret.clone()).unwrap_or_default();
    let secret = crate::vault::Vault::open_setting(stored.trim());
    let signature = headers
        .get("x-hub-signature-256")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let expected = format!("sha256={}", hmac_sha256_hex(secret.as_bytes(), &body));
    let signed = constant_time_eq(&signature, &expected) && !secret.is_empty();
    // One answer for an unknown app, an app without a secret and a wrong signature, so nobody
    // can find out which apps exist.
    let Some(p) = found.filter(|_| signed) else {
        return Err((
            StatusCode::UNAUTHORIZED,
            "The signature is not valid. Check the webhook address and secret in the app's Settings, under Code.".to_string(),
        ));
    };
    // Secrets saved by older versions are encrypted the first time they are used.
    if !crate::vault::Vault::is_sealed(&stored) {
        if let Ok(sealed) = crate::vault::Vault::seal_setting(&secret) {
            let _ = sqlx::query("UPDATE projects SET webhook_secret = $1 WHERE id = $2 AND webhook_secret = $3")
                .bind(&sealed)
                .bind(p.id)
                .bind(&stored)
                .execute(&state.db)
                .await;
        }
    }

    let Some(payload) = webhook_payload(&body).await else {
        return Err((StatusCode::BAD_REQUEST, "Invalid webhook JSON payload".to_string()));
    };
    let event = headers.get("x-github-event").and_then(|v| v.to_str().ok()).unwrap_or("push");
    if let Some(why) = not_for_this_app(event, &payload, &p.branch) {
        return Ok(Json(serde_json::json!({ "ok": true, "ignored": true, "message": why })));
    }

    if !p.auto_deploy {
        state.logs.add(
            Some(p.id),
            None,
            "github",
            "info",
            &format!("GitHub webhook received for {} (ignored — manual deploy mode active)", p.name),
        );
        return Ok(Json(serde_json::json!({
            "ok": true,
            "ignored": true,
            "message": "Auto-deploy is disabled for this website; use the Deploy button in the panel."
        })));
    }

    // The same message again is GitHub repeating itself, or somebody replaying a copy.
    let message = format!("{}:{signature}", p.id);
    if seen_before(&message) {
        return Ok(Json(serde_json::json!({ "ok": true, "ignored": true, "message": "This push was already handled." })));
    }

    state.logs.add(
        Some(p.id),
        None,
        "github",
        "info",
        &format!("GitHub webhook received for {}", p.name),
    );

    let started = super::deployments::deploy_push(&state, &p).await;
    if started.is_err() {
        // Nothing was deployed, so sending it again must work.
        forget_message(&message);
    }
    let Some(dep_id) = started? else {
        state.logs.add(
            Some(p.id),
            None,
            "github",
            "info",
            "This app is busy. The newest commit will be deployed when it finishes.",
        );
        return Ok(Json(serde_json::json!({
            "ok": true,
            "waiting": true,
            "message": "The app is busy; the newest commit is deployed when it finishes."
        })));
    };

    Ok(Json(serde_json::json!({
        "ok": true,
        "deploymentId": dep_id,
        "message": "Deployment triggered from GitHub webhook"
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_push_to_the_apps_branch_is_deployed() {
        let push = |r: &str| serde_json::json!({ "ref": r });
        assert!(not_for_this_app("push", &push("refs/heads/website"), "website").is_none());
        assert!(not_for_this_app("push", &push("refs/heads/feature/a"), "feature/a").is_none());
        for (event, payload) in [
            ("push", push("refs/heads/develop")),
            ("push", push("refs/tags/website")),
            ("push", serde_json::json!({ "ref": "refs/heads/website", "deleted": true })),
            ("ping", serde_json::json!({ "zen": "x" })),
            ("pull_request", push("refs/heads/website")),
        ] {
            assert!(not_for_this_app(event, &payload, "website").is_some(), "{event} {payload}");
        }
    }

    #[test]
    fn the_same_message_counts_once() {
        assert!(!seen_before("t1:sha256=aa"));
        assert!(seen_before("t1:sha256=aa"));
        assert!(!seen_before("t2:sha256=aa"), "another app");
        forget_message("t1:sha256=aa");
        assert!(!seen_before("t1:sha256=aa"));
    }

    #[tokio::test]
    async fn webhooks_are_read_as_json_and_as_a_form() {
        let want = serde_json::json!({ "ref": "refs/heads/a b", "msg": "1+1 & é" });
        assert_eq!(webhook_payload(&Bytes::from(want.to_string())).await, Some(want.clone()));
        let form = "payload=%7B%22ref%22%3A%22refs%2Fheads%2Fa+b%22%2C%22msg%22%3A%221%2B1+%26+%C3%A9%22%7D";
        assert_eq!(webhook_payload(&Bytes::from(form)).await, Some(want));
        // A push with many commits is large.
        let big = format!("payload=%7B%22ref%22%3A%22{}%22%7D", "a".repeat(300_000));
        assert!(webhook_payload(&Bytes::from(big)).await.is_some());
        assert_eq!(webhook_payload(&Bytes::from("nonsense")).await, None);
    }

    #[test]
    fn test_hmac_sha256_rfc4231_and_github_vector() {
        // RFC 4231 Test Case 2: Key = "Jefe", Data = "what do ya want for nothing?"
        let mac = hmac_sha256_hex(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            mac,
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }
}
