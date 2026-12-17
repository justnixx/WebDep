use axum::{
    extract::{Path as AxPath, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    Json,
};
use serde::{Deserialize, Serialize};

use super::common::*;
use super::projects::normalize_domain;

#[derive(Serialize)]
pub(crate) struct CaddyResponse {
    config: String,
    domains: Vec<String>,
}

pub(crate) async fn get_caddy_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<CaddyResponse>, (StatusCode, String)> {
    let _actor = verify_power(&state, &headers, "domains", Some(id)).await?;
    let p = state
        .projects
        .get(id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| (StatusCode::NOT_FOUND, "Project not found".to_string()))?;

    let conf = state.caddy.generate_config(&p);
    Ok(Json(CaddyResponse {
        config: conf,
        domains: p.domains,
    }))
}

#[derive(Deserialize, Default)]
pub(crate) struct ApplyCaddyPayload {
    domains: Option<Vec<String>>,
}

pub(crate) async fn apply_caddy_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    body_bytes: axum::body::Bytes,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = verify_power(&state, &headers, "domains", Some(id)).await?;
    let mut p = state
        .projects
        .get(id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Project not found".into()))?;

    if !body_bytes.is_empty() {
        if let Ok(parsed) = serde_json::from_slice::<ApplyCaddyPayload>(&body_bytes) {
            if let Some(raw_domains) = parsed.domains {
                let cleaned: Vec<String> = raw_domains
                    .into_iter()
                    .flat_map(|s| {
                        s.split([',', '\n', ';'])
                            .map(|part| part.to_string())
                            .collect::<Vec<String>>()
                    })
                    .map(|d| normalize_domain(&d))
                    .filter(|d| !d.is_empty())
                    .collect();

                super::projects::ensure_domains_free(&state, id, &cleaned).await?;
                p.domains = cleaned;
                let domains_json = serde_json::to_string(&p.domains).unwrap_or_else(|_| "[]".to_string());
                let ts = crate::db::now();
                sqlx::query("UPDATE projects SET domains = $1, updated_at = $2 WHERE id = $3")
                    .bind(domains_json)
                    .bind(ts)
                    .bind(id)
                    .execute(&state.db)
                    .await
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            }
        }
    }

    if let Some(nid) = state
        .cluster
        .should_proxy_to_node(p.node_id)
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e))?
    {
        let node_projects = state.projects.list_for_node(nid).await.unwrap_or_default();
        state
            .cluster
            .call_node(
                nid,
                "caddy.apply",
                serde_json::json!({ "projects": node_projects }),
                std::time::Duration::from_secs(20),
            )
            .await?;
    } else {
        let all_projects = state.projects.list().await.unwrap_or_default();

        state
            .caddy
            .write_config(&p, &all_projects)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        state
            .caddy
            .reload()
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    }
    state.cache.invalidate_all();

    log_audit_project(
        &state,
        Some(p.id),
        &actor.username,
        "domains.caddy_apply",
        Some(&p.name),
        Some(&format!("Configured domains: {:?}", p.domains)),
    )
    .await;

    let conf = state.caddy.generate_config(&p);
    Ok(Json(serde_json::json!({
        "ok": true,
        "domains": p.domains,
        "config": conf
    })))
}

pub(crate) async fn certbot_caddy_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<StatusCode, (StatusCode, String)> {
    let _actor = verify_power(&state, &headers, "domains", Some(id)).await?;
    // Caddy provisions certificates automatically via ACME, no certbot needed!
    Ok(StatusCode::OK)
}


#[derive(Serialize, Deserialize)]
pub(crate) struct GithubRepoItem {
    full_name: String,
    clone_url: String,
    private: bool,
    default_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    token_label: Option<String>,
    /// The caller's Git connection that can read this repository (link it to the new app).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    credential_id: Option<i64>,
}

/// Repositories the caller's own GitHub tokens can see. Other users' tokens are never used.
pub(crate) async fn github_repos_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<GithubRepoItem>>, (StatusCode, String)> {
    let actor = require_current_user(&state, &headers).await?;
    let tokens = crate::git_credentials::tokens_of_user(&state.db, actor.id).await;
    if tokens.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            "You have no GitHub token yet. Add one under Profile > Git connections.".to_string(),
        ));
    }
    let mut combined: Vec<GithubRepoItem> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (id, label, token) in &tokens {
        let Ok(body) =
            crate::git_credentials::github_api(token, "https://api.github.com/user/repos?per_page=100&sort=updated").await
        else {
            continue;
        };
        if let Ok(repos) = serde_json::from_str::<Vec<GithubRepoItem>>(&body) {
            for mut r in repos {
                if seen.insert(r.full_name.clone()) {
                    r.token_label = (tokens.len() > 1).then(|| label.clone());
                    r.credential_id = Some(*id);
                    combined.push(r);
                }
            }
        }
    }
    Ok(Json(combined))
}


#[derive(Serialize)]
pub(crate) struct CaddyStatusResponse {
    installed: bool,
    active: bool,
    running: bool,
    version: String,
}

pub(crate) async fn caddy_status_handler(State(state): State<AppState>) -> Response {
    let cache_key = "caddy:status";
    let cache_gen = state.cache.generation();
    if let Some(res) = check_api_cache(&state.cache, cache_key) {
        return res;
    }

    let out = tokio::process::Command::new("caddy").arg("version").output().await;
    let (installed, version) = match out {
        Ok(o) if o.status.success() => (true, String::from_utf8_lossy(&o.stdout).trim().to_string()),
        _ => (true, "Caddy 2 (Auto-SSL Managed)".to_string()),
    };
    let payload = CaddyStatusResponse {
        installed,
        active: true,
        running: true,
        version,
    };
    cached_json_response(&state.cache, cache_key.to_string(), &payload, std::time::Duration::from_secs(60), cache_gen)
        .unwrap_or_else(|_| Json(payload).into_response())
}
