use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use std::collections::HashMap;

use crate::api::common::*;

pub(crate) async fn restart_panel_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = verify_power(&state, &headers, "system_manage", None).await?;
    log_audit(
        &state,
        &actor.username,
        "system.restart",
        Some("platform"),
        Some("Restarted the WebDep panel"),
    )
    .await;
    state.logs.add(None, None, "system", "warn", &format!("Panel restart requested by {}", actor.username));

    crate::updater::restart_service_delayed(600);

    Ok(Json(serde_json::json!({ "ok": true, "message": "Panel is restarting" })))
}

pub(crate) async fn system_version_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<crate::updater::GitVersionInfo>, (StatusCode, String)> {
    let _actor = verify_power(&state, &headers, "system_manage", None).await?;
    let force_refresh = q
        .get("refresh")
        .map(|v| v == "1" || v == "true")
        .unwrap_or(false);
    let info = state.updater.get_version_info(force_refresh).await;
    Ok(Json(info))
}

pub(crate) async fn system_update_status_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<crate::updater::UpdateStatus>, (StatusCode, String)> {
    let _actor = verify_power(&state, &headers, "system_manage", None).await?;
    Ok(Json(state.updater.get_status()))
}

pub(crate) async fn trigger_fleet_and_core_update(
    state: &AppState,
    actor_username: &str,
    tag: Option<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    if let Some(branch) = crate::updater::feature_branch_build() {
        return Err((StatusCode::CONFLICT, crate::updater::feature_branch_update_message(&branch)));
    }
    log_audit(
        state,
        actor_username,
        "system.update",
        Some("platform"),
        Some("Triggered coordinated fleet & Core GitHub Release update"),
    )
    .await;

    let nodes = state.cluster.list_nodes().await.unwrap_or_default();
    let mut connected_remotes = Vec::new();
    for n in nodes {
        if !n.is_local && state.cluster.is_node_connected(n.id).await {
            connected_remotes.push(n);
        }
    }

    if connected_remotes.is_empty() {
        state.logs.add(
            None,
            None,
            "system",
            "warn",
            &format!("1-Click platform update from GitHub Release triggered by {}", actor_username),
        );
        state
            .updater
            .start_update(tag)
            .await
            .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
        return Ok(Json(serde_json::json!({
            "ok": true,
            "remoteNodesTargeted": 0,
            "message": "Release update sequence started",
        })));
    }

    let remote_count = connected_remotes.len();
    state
        .updater
        .begin_fleet_update_status(remote_count)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;

    state.logs.add(
        None,
        None,
        "system",
        "warn",
        &format!(
            "Coordinated fleet update ({remote_count} remote Web-Node(s) first, then Web-Core) triggered by {}",
            actor_username
        ),
    );

    let (repo_slug, token) = state.updater.get_repo_and_token().await;
    let channel = state.updater.get_channel().await;
    let state_clone = state.clone();
    tokio::spawn(async move {
        let total = connected_remotes.len();
        for (idx, n) in connected_remotes.into_iter().enumerate() {
            let pct = 10u8 + (((idx + 1) * 20 / total.max(1)) as u8);
            state_clone.updater.log_fleet_step(
                &format!("Upgrading Web-Node '{}' (#{} / {})...", n.name, idx + 1, total),
                pct,
                &format!("[Fleet] Upgrading remote Web-Node '{}' (#{}) first...", n.name, n.id),
            );
            match state_clone
                .cluster
                .call_node(
                    n.id,
                    "node.self_update",
                    serde_json::json!({
                        "repoSlug": &repo_slug,
                        "tag": &tag,
                        "channel": channel,
                        "githubToken": &token,
                        "restart": true,
                    }),
                    std::time::Duration::from_secs(240),
                )
                .await
            {
                Ok(res) => {
                    let upgraded_tag = res["tag"].as_str().unwrap_or("latest");
                    state_clone.updater.log_fleet_step(
                        &format!("Web-Node '{}' upgraded to {}", n.name, upgraded_tag),
                        pct,
                        &format!("[Fleet] Web-Node '{}' upgraded to {} (restarting)", n.name, upgraded_tag),
                    );
                }
                Err((_, err)) => {
                    let msg = format!("Remote Web-Node '{}' update failed: {}", n.name, err);
                    state_clone.logs.add(None, None, "system", "error", &msg);
                    state_clone.updater.fail_fleet_step(msg);
                    return;
                }
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        if let Err(e) = state_clone.updater.start_update_after_fleet(tag).await {
            state_clone.updater.fail_fleet_step(e);
        }
    });

    Ok(Json(serde_json::json!({
        "ok": true,
        "remoteNodesTargeted": remote_count,
        "message": format!("Coordinated update started: upgrading {remote_count} Web-Node(s) before Web-Core"),
    })))
}

pub(crate) async fn system_update_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    payload: Option<Json<crate::updater::TriggerUpdatePayload>>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = verify_power(&state, &headers, "system_manage", None).await?;
    let tag = payload.and_then(|p| p.tag.clone());
    trigger_fleet_and_core_update(&state, &actor.username, tag).await
}

pub(crate) async fn system_update_repo_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<crate::updater::SetUpdateRepoPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = verify_power(&state, &headers, "system_manage", None).await?;
    let remote_url = state.updater.set_remote_repo(&payload.repo)
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;

    log_audit(
        &state,
        &actor.username,
        "system.update_repo",
        Some("platform"),
        Some(&format!("Changed platform update origin repository to {}", remote_url)),
    )
    .await;
    state.logs.add(
        None,
        None,
        "system",
        "info",
        &format!("Platform update repository updated to '{}' by {}", remote_url, actor.username),
    );

    Ok(Json(serde_json::json!({ "ok": true, "remote_url": remote_url })))
}

pub(crate) async fn cache_stats_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<crate::cache::CacheStats>, (StatusCode, String)> {
    let _user = verify_power(&state, &headers, "settings_manage", None).await?;
    Ok(Json(state.cache.stats()))
}

pub(crate) async fn cache_clear_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = verify_power(&state, &headers, "settings_manage", None).await?;
    crate::db::purge_orphaned_project_data(&state.db).await;
    state.cache.invalidate_all();
    log_audit(
        &state,
        &actor.username,
        "cache.clear",
        Some("platform"),
        Some("Flushed server in-memory response cache and purged orphaned website data"),
    )
    .await;
    Ok(Json(serde_json::json!({
        "ok": true,
        "stats": state.cache.stats()
    })))
}

pub(crate) async fn get_settings_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<HashMap<String, String>>, (StatusCode, String)> {
    let _actor = verify_power(&state, &headers, "settings_manage", None).await?;
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT key, value FROM settings")
        .fetch_all(&state.db)
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Database error".to_string()))?;

    // GitHub tokens are per user now (Profile > Git connections); old rows are never shown.
    let mut map: HashMap<String, String> = rows
        .into_iter()
        .filter(|(k, _)| k != "github_token" && k != "github_tokens")
        .collect();
    redact_sensitive_settings(&mut map);
    Ok(Json(map))
}

/// Last-line defence for `GET /api/settings`: nothing secret-looking is ever returned verbatim.
fn redact_sensitive_settings(map: &mut HashMap<String, String>) {
    let keys: Vec<String> = map.keys().cloned().collect();
    for k in keys {
        let lk = k.to_ascii_lowercase();
        if lk.ends_with("_configured") || lk.ends_with("_masked") || lk.ends_with("_count") {
            continue;
        }
        if lk == crate::maintenance::WEBHOOK_SETTING {
            // A webhook URL embeds its secret in the path: show scheme and host only.
            let v = map.get(&k).cloned().unwrap_or_default();
            let shown = v
                .split('/')
                .take(3)
                .collect::<Vec<_>>()
                .join("/");
            if !v.is_empty() {
                map.insert(k.clone(), format!("{shown}/••••••••"));
                map.insert(format!("{k}_configured"), "true".to_string());
            }
            continue;
        }
        let secretish = ["secret", "password", "passwd", "token", "api_key", "apikey", "private", "credential", "master_key"]
            .iter()
            .any(|w| lk.contains(w));
        if secretish {
            let configured = map.get(&k).map(|v| !v.is_empty()).unwrap_or(false);
            map.insert(k.clone(), String::new());
            map.insert(format!("{k}_configured"), configured.to_string());
        }
    }
}

const DEFAULT_THEME_ID: &str = "charcoal";
const ALLOWED_THEME_IDS: &[&str] = &[
    "charcoal",
    "midnight-ink",
    "obsidian-carbon",
    "nordic-frost",
    "emerald-terminal",
    "catppuccin-mocha",
    "tokyo-dusk",
    "gruvbox-warm",
    "crimson-ember",
    "daylight-crisp",
    "paper-espresso",
    "sage-mist",
    "lavender-dusk",
    "harbor-slate",
    "cocoa-ember",
    "soft-linen",
];

pub(crate) fn normalize_theme_id(raw: &str) -> &'static str {
    let trimmed = raw.trim();
    ALLOWED_THEME_IDS
        .iter()
        .copied()
        .find(|&id| id.eq_ignore_ascii_case(trimmed))
        .unwrap_or(DEFAULT_THEME_ID)
}

pub(crate) async fn get_public_theme_handler(
    State(state): State<AppState>,
) -> Json<serde_json::Value> {
    let theme = sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = 'panel_theme'")
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
        .map(|s| normalize_theme_id(&s))
        .unwrap_or(DEFAULT_THEME_ID);
    Json(serde_json::json!({ "theme": theme }))
}

pub(crate) async fn update_settings_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<HashMap<String, serde_json::Value>>,
) -> Result<StatusCode, (StatusCode, String)> {
    let actor = verify_power(&state, &headers, "settings_manage", None).await?;
    let only_theme = payload.len() == 1 && payload.contains_key("panel_theme");
    let mut saved_theme: Option<&'static str> = None;

    if let Some(v) = payload.get(crate::auth::policy::REQUIRE_2FA_SETTING) {
        let raw = v.as_str().unwrap_or("");
        if !crate::auth::policy::is_valid_require_2fa(raw) {
            return Err((StatusCode::BAD_REQUEST, "Two-factor requirement must be off, admins, or everyone.".into()));
        }
        // Don't let an admin lock themselves out: a rule that covers them needs their own 2FA.
        let covers_actor = match raw.trim().to_ascii_lowercase().as_str() {
            "everyone" => true,
            "admins" => actor.is_admin,
            _ => false,
        };
        if covers_actor && !actor.totp_enabled {
            return Err((
                StatusCode::BAD_REQUEST,
                "Set up two-factor authentication for your own account (My Account) before requiring it.".into(),
            ));
        }
    }
    let touches_policy = payload.contains_key(crate::auth::policy::REQUIRE_2FA_SETTING);
    for key in [
        crate::maintenance::AUDIT_RETENTION_SETTING,
        crate::maintenance::BACKUP_KEEP_SETTING,
        crate::maintenance::MANUAL_BACKUP_KEEP_SETTING,
        crate::maintenance::WEBHOOK_SETTING,
    ] {
        if let Some(v) = payload.get(key) {
            let text = match v {
                serde_json::Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            crate::maintenance::validate_setting(key, &text).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
        }
    }

    for (key, v) in &payload {
        let text = v.as_str().map_or_else(|| v.to_string(), str::to_string);
        crate::deployer::limits::validate(key, &text).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    }

    let concurrency_key = crate::deployer::queue::CONCURRENCY_SETTING;
    let touches_concurrency = payload.contains_key(concurrency_key);
    if let Some(v) = payload.get(concurrency_key) {
        let text = v.as_str().map_or_else(|| v.to_string(), str::to_string);
        if crate::deployer::queue::parse_concurrency(&text).is_none() {
            return Err((
                StatusCode::BAD_REQUEST,
                format!("Deploys at the same time must be 0 (no limit) to {}.", crate::deployer::queue::MAX_CONCURRENCY),
            ));
        }
    }

    for (k, v) in payload {
        if k == "github_tokens" || k == "github_token" {
            // Global tokens were replaced by per-user Git connections.
            continue;
        }

        let val_str = match v {
            serde_json::Value::String(s) => s.trim().to_string(),
            serde_json::Value::Number(n) => n.to_string(),
            serde_json::Value::Bool(b) => b.to_string(),
            _ => v.to_string(),
        };
        let final_val = if k == "panel_theme" {
            let normalized = normalize_theme_id(&val_str);
            saved_theme = Some(normalized);
            normalized.to_string()
        } else {
            val_str
        };
        let _ = sqlx::query(
            "INSERT INTO settings(key, value) VALUES($1, $2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        )
        .bind(&k)
        .bind(&final_val)
        .execute(&state.db)
        .await;
    }
    if touches_concurrency {
        state.deployer.reload_concurrency().await;
    }
    if touches_policy {
        crate::auth::policy::reload(&state.db).await;
        state.auth.invalidate_sessions();
    }
    if only_theme {
        let theme_id = saved_theme.unwrap_or(DEFAULT_THEME_ID);
        log_audit(
            &state,
            &actor.username,
            "settings.update",
            Some("platform"),
            Some(&format!("Changed platform theme preset to '{}'", theme_id)),
        )
        .await;
    } else {
        log_audit(&state, &actor.username, "settings.update", Some("platform"), Some("Updated global deployment & GitHub settings")).await;
    }
    Ok(StatusCode::OK)
}

// ---------------------------------------------------------------------------
// Control database backups (Admin › Panel Backups)
// ---------------------------------------------------------------------------

pub(crate) async fn list_db_backups_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    verify_admin(&state, &headers).await?;
    let (keep_daily, keep_manual) = crate::maintenance::backups_to_keep(&state.db).await;
    Ok(Json(serde_json::json!({
        "backups": crate::maintenance::list_backups(state.cluster.data_dir()),
        "keepDaily": keep_daily,
        "keepManual": keep_manual,
    })))
}

pub(crate) async fn create_db_backup_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<crate::maintenance::BackupFile>, (StatusCode, String)> {
    let actor = verify_admin(&state, &headers).await?;
    let file = crate::maintenance::backup_now(state.cluster.data_dir(), "manual")
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let (_, keep) = crate::maintenance::backups_to_keep(&state.db).await;
    crate::maintenance::prune_backups(state.cluster.data_dir(), "manual-", keep);
    log_audit(&state, &actor.username, "backup.create", Some(&file.name), Some("Backed up the control database")).await;
    Ok(Json(file))
}

async fn postgres_status(state: &AppState) -> Result<crate::pg_upgrade::Status, (StatusCode, String)> {
    let data_dir = state.cluster.data_dir().to_path_buf();
    tokio::task::spawn_blocking(move || crate::pg_upgrade::status(&data_dir))
        .await
        .map_err(|e| crate::api::common::internal_err(&e))
}

pub(crate) async fn postgres_status_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<crate::pg_upgrade::Status>, (StatusCode, String)> {
    verify_admin(&state, &headers).await?;
    Ok(Json(postgres_status(&state).await?))
}

/// Work that a restart of the panel would cut off, if any is running.
async fn running_work(state: &AppState) -> Result<Option<&'static str>, sqlx::Error> {
    let data_dir = state.cluster.data_dir();
    if crate::backups::any_restore_running(data_dir) || crate::db_backups::any_restore_running(data_dir) || state.deployer.any_held() {
        return Ok(Some("A backup is being restored"));
    }
    if crate::api::db_move::any_moving() {
        return Ok(Some("A database is being moved to another server"));
    }
    if state.updater.get_status().status == "in_progress" {
        return Ok(Some("A WebDep update is running"));
    }
    for (what, sql) in [
        ("A deployment is running", "SELECT EXISTS(SELECT 1 FROM deployments WHERE status IN ('pending', 'running', 'in_progress', 'queued'))"),
        ("An app is being moved to another server", "SELECT EXISTS(SELECT 1 FROM migrations WHERE status IN ('pending', 'running'))"),
        ("An app backup is being created", "SELECT EXISTS(SELECT 1 FROM backups WHERE status = 'running')"),
        ("A database backup is being created", "SELECT EXISTS(SELECT 1 FROM database_backups WHERE status = 'running')"),
    ] {
        if sqlx::query_scalar::<_, bool>(sql).fetch_one(&state.db).await? {
            return Ok(Some(what));
        }
    }
    Ok(None)
}

async fn refuse_while_busy(state: &AppState) -> Result<(), (StatusCode, String)> {
    match running_work(state).await.map_err(|e| crate::api::common::internal_err(&e))? {
        Some(what) => Err((StatusCode::CONFLICT, format!("{what}. The panel restarts for this move, so wait for it to finish."))),
        None => Ok(()),
    }
}

#[derive(serde::Deserialize)]
pub(crate) struct PostgresMove {
    to: u32,
}

/// Backs the panel's database up, then restarts the panel, which moves the data while it starts.
pub(crate) async fn postgres_upgrade_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(PostgresMove { to }): Json<PostgresMove>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = verify_admin(&state, &headers).await?;
    let status = postgres_status(&state).await?;
    let Some(from) = status.version.filter(|_| status.targets.contains(&to)) else {
        return Err((StatusCode::CONFLICT, format!("The panel's data can't be moved to PostgreSQL {to}. Reload the page to see the versions it can move to.")));
    };
    refuse_while_busy(&state).await?;
    let data_dir = state.cluster.data_dir();
    let backup = crate::maintenance::backup_now(data_dir, "manual")
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Nothing was changed, because the backup failed: {e}")))?;
    // The backup can take a while: something may have started since.
    refuse_while_busy(&state).await?;
    log_audit(
        &state,
        &actor.username,
        "system.postgres_upgrade",
        Some("platform"),
        Some(&format!("Started moving the panel's database from PostgreSQL {from} to {to} (backup: {})", backup.name)),
    )
    .await;
    crate::pg_upgrade::request(data_dir, to).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    crate::updater::restart_service_delayed(600);
    Ok(Json(serde_json::json!({ "ok": true, "from": from, "to": to, "backup": backup.name })))
}

/// Deletes the data kept from before a move to another PostgreSQL version, for good.
pub(crate) async fn delete_old_postgres_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(name): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = verify_admin(&state, &headers).await?;
    if !postgres_status(&state).await?.managed {
        return Err((StatusCode::CONFLICT, "The panel uses its own DATABASE_URL.".into()));
    }
    let (data_dir, copy) = (state.cluster.data_dir().to_path_buf(), name.clone());
    tokio::task::spawn_blocking(move || crate::pg_upgrade::delete_old_copy(&data_dir, &copy))
        .await
        .map_err(|e| crate::api::common::internal_err(&e))?
        .map_err(|e| (StatusCode::CONFLICT, e))?;
    log_audit(&state, &actor.username, "system.postgres_delete_old", Some("platform"), Some(&format!("Deleted the old panel data {name}"))).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub(crate) async fn download_db_backup_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(name): axum::extract::Path<String>,
) -> Result<axum::response::Response, (StatusCode, String)> {
    use axum::response::IntoResponse;
    let actor = verify_admin(&state, &headers).await?;
    if !crate::maintenance::is_backup_name(&name) {
        return Err((StatusCode::BAD_REQUEST, "Unknown backup".into()));
    }
    let path = crate::maintenance::backup_dir(state.cluster.data_dir()).join(&name);
    let bytes = tokio::fs::read(&path).await.map_err(|_| (StatusCode::NOT_FOUND, "Backup not found".to_string()))?;
    log_audit(&state, &actor.username, "backup.download", Some(&name), Some("Downloaded a control database backup")).await;
    let mut res = bytes.into_response();
    let headers = res.headers_mut();
    headers.insert(axum::http::header::CONTENT_TYPE, axum::http::HeaderValue::from_static("application/octet-stream"));
    if let Ok(v) = axum::http::HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")) {
        headers.insert(axum::http::header::CONTENT_DISPOSITION, v);
    }
    Ok(res)
}

/// Deletes one backup of the panel's data, for good.
pub(crate) async fn delete_db_backup_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(name): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = verify_admin(&state, &headers).await?;
    if !crate::maintenance::is_backup_name(&name) {
        return Err((StatusCode::BAD_REQUEST, "Unknown backup".into()));
    }
    let path = crate::maintenance::backup_dir(state.cluster.data_dir()).join(&name);
    tokio::fs::remove_file(&path).await.map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "Backup not found".to_string()),
        _ => crate::api::common::internal_err(&e),
    })?;
    log_audit(&state, &actor.username, "backup.delete", Some(&name), Some("Deleted a control database backup")).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub(crate) async fn test_webhook_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(p): Json<HashMap<String, String>>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = verify_admin(&state, &headers).await?;
    let url = p.get("url").map(|s| s.trim().to_string()).unwrap_or_default();
    if !crate::maintenance::is_valid_webhook(&url) {
        return Err((StatusCode::BAD_REQUEST, "Enter an http(s) webhook URL.".into()));
    }
    crate::maintenance::send_webhook(url, "test".into(), format!("WebDep: test notification sent by {}.", actor.username));
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_theme_id_and_asset_parity() {
        assert_eq!(ALLOWED_THEME_IDS.len(), 16);
        assert_eq!(normalize_theme_id("nordic-frost"), "nordic-frost");
        assert_eq!(normalize_theme_id(" DAYLIGHT-CRISP "), "daylight-crisp");
        assert_eq!(normalize_theme_id("unknown-theme"), "charcoal");
        assert_eq!(normalize_theme_id(""), "charcoal");

        let css = std::fs::read_to_string("public/css/themes.css").expect("public/css/themes.css");
        let js = std::fs::read_to_string("public/js/themes.js").expect("public/js/themes.js");
        let html = std::fs::read_to_string("public/index.html").expect("public/index.html");
        assert!(html.contains("id=\"settings-theme-card\""));
        assert!(html.contains("id=\"settings-theme-grid\""));

        for id in ALLOWED_THEME_IDS {
            // The default theme is what variables.css sets without any selector.
            assert!(
                *id == DEFAULT_THEME_ID || css.contains(&format!("data-theme=\"{}\"", id)),
                "Missing CSS selector for theme '{}'",
                id
            );
            assert!(
                js.contains(&format!("['{}', ", id)),
                "Missing JS preset definition for theme '{}'",
                id
            );
        }
    }
}

#[cfg(test)]
mod redaction_tests {
    use super::*;

    #[test]
    fn settings_response_never_carries_secret_values() {
        let mut m: HashMap<String, String> = HashMap::new();
        m.insert("min_free_mb".into(), "500".into());
        m.insert("notify_webhook_url".into(), "https://hooks.example.com/services/T000/B000/SECRETPART".into());
        m.insert("smtp_password".into(), "hunter2".into());
        m.insert("some_api_key".into(), "abc123".into());
        m.insert("github_token_masked".into(), "••••••••abcd".into());
        redact_sensitive_settings(&mut m);
        let dump = format!("{m:?}");
        assert!(!dump.contains("SECRETPART"), "{dump}");
        assert!(!dump.contains("hunter2"), "{dump}");
        assert!(!dump.contains("abc123"), "{dump}");
        assert_eq!(m["min_free_mb"], "500");
        assert_eq!(m["github_token_masked"], "••••••••abcd");
        assert_eq!(m["smtp_password_configured"], "true");
    }

}

#[derive(serde::Deserialize)]
pub(crate) struct SetUpdateChannelPayload {
    channel: String,
}

pub(crate) async fn get_update_channel_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    verify_admin(&state, &headers).await?;
    Ok(Json(serde_json::json!({ "channel": state.updater.get_channel().await })))
}

pub(crate) async fn set_update_channel_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<SetUpdateChannelPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = verify_admin(&state, &headers).await?;
    let channel = state
        .updater
        .set_channel(&payload.channel)
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;

    log_audit(
        &state,
        &actor.username,
        "system.update_channel",
        Some("platform"),
        Some(&format!("Switched platform update channel to {}", channel)),
    )
    .await;
    state.logs.add(
        None,
        None,
        "system",
        "info",
        &format!("Platform update channel set to '{}' by {}", channel, actor.username),
    );

    Ok(Json(serde_json::json!({ "ok": true, "channel": channel })))
}

#[cfg(test)]
mod postgres_move_tests {
    use super::*;

    #[tokio::test]
    async fn a_move_waits_for_restores_moves_backups_and_deployments() {
        let state = tests_state_helper().await;
        let dir = state.cluster.data_dir().to_path_buf();
        assert_eq!(running_work(&state).await.unwrap(), None);

        assert!(crate::backups::begin_restore(&dir, 1, 1));
        assert_eq!(refuse_while_busy(&state).await.unwrap_err().0, StatusCode::CONFLICT);
        crate::backups::finish_restore(&dir, 1, true, String::new());
        assert_eq!(running_work(&state).await.unwrap(), None);

        assert!(crate::db_backups::begin_restore(&dir, 1, 1));
        assert_eq!(running_work(&state).await.unwrap(), Some("A backup is being restored"));
        crate::db_backups::finish_restore(&dir, 1, true, String::new());

        crate::api::db_move::set_status(1, "running", "Copying", "", 1);
        assert_eq!(running_work(&state).await.unwrap(), Some("A database is being moved to another server"));
        crate::api::db_move::set_status(1, "done", "Moved", "", 1);

        let hold = state.deployer.hold_project(1).await.unwrap();
        assert_eq!(running_work(&state).await.unwrap(), Some("A backup is being restored"));
        drop(hold);

        let app: i64 = sqlx::query_scalar(
            "INSERT INTO projects(name, slug, project_kind, repo_url, branch, deploy_dir, created_at, updated_at)
             VALUES('a', 'a', 'website', 'local', 'main', '/tmp/a', 1, 1) RETURNING id",
        )
        .fetch_one(&state.db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO backups(project_id, status, created_at) VALUES($1, 'running', 1)").bind(app).execute(&state.db).await.unwrap();
        assert_eq!(running_work(&state).await.unwrap(), Some("An app backup is being created"));
        sqlx::query("UPDATE backups SET status = 'complete'").execute(&state.db).await.unwrap();

        let p = state.projects.get(app).await.unwrap().unwrap();
        let dep = state.deployer.try_create_deployment(&p, "deploy", "tester", "manual").await.unwrap();
        assert_eq!(running_work(&state).await.unwrap(), Some("A deployment is running"));
        state.deployer.finish_deployment(dep, "success", None).await;
        assert_eq!(running_work(&state).await.unwrap(), None);
    }
}
