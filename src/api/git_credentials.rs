//! Git connections API: each user manages their own GitHub tokens. Tokens are private: no other
//! user, admins included, can list, use or delete them. Rules live in src/git_credentials.rs.

use axum::{
    extract::{Path as AxPath, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;

use super::common::*;
use crate::git_credentials as creds;

#[derive(Deserialize)]
pub(crate) struct NewCredential {
    #[serde(default)]
    label: String,
    token: String,
}

pub(crate) async fn list_my_credentials_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<creds::CredentialInfo>>, (StatusCode, String)> {
    let actor = require_current_user(&state, &headers).await?;
    creds::list_for_user(&state.db, actor.id).await.map(Json).map_err(|e| internal_err(&e))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BranchQuery {
    repo_url: String,
    /// One of the caller's own tokens, for a private repository.
    credential_id: Option<i64>,
}

/// `POST /api/git/branches`: a repository's default branch and all its branches, for the create and
/// edit dialogs.
pub(crate) async fn repo_branches_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(q): Json<BranchQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = require_current_user(&state, &headers).await?;
    let may_use_repos = ["create_websites", "create_services", "projects_manage", "services_manage"];
    if actor.disabled || !may_use_repos.iter().any(|p| actor.has_power(p)) {
        return Err((StatusCode::FORBIDDEN, "You don't have permission to set up apps.".into()));
    }
    if crate::git::Git::url_has_credentials(&q.repo_url) {
        return Err((StatusCode::BAD_REQUEST, creds::TOKEN_IN_URL_MSG.into()));
    }
    let token = match q.credential_id {
        Some(id) => creds::tokens_of_user(&state.db, actor.id).await.into_iter().find(|(i, ..)| *i == id).map(|(.., t)| t),
        None => None,
    };
    let (default, branches) = crate::git::Git::remote_branches(&q.repo_url, token.as_deref())
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    Ok(Json(serde_json::json!({ "default": default, "branches": branches })))
}

pub(crate) async fn create_credential_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<NewCredential>,
) -> Result<Json<creds::CredentialInfo>, (StatusCode, String)> {
    let actor = require_current_user(&state, &headers).await?;
    if actor.disabled {
        return Err((StatusCode::FORBIDDEN, "Your account is disabled".into()));
    }
    let info = creds::create(&state.db, actor.id, &body.label, &body.token)
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    let detail = format!("Added GitHub token '{}' ({}, GitHub user '{}')", info.label, info.token_hint, info.github_login);
    log_audit(&state, &actor.username, "git.credential.add", Some(&info.label), Some(&detail)).await;
    Ok(Json(info))
}

/// The owner deletes their token. Linked apps lose the link.
pub(crate) async fn delete_credential_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let actor = require_current_user(&state, &headers).await?;
    if creds::owner_of(&state.db, id).await != Some(actor.id) {
        return Err((StatusCode::NOT_FOUND, "Token not found".to_string()));
    }
    let unlinked = creds::delete(&state.db, id).await.map_err(|e| internal_err(&e))?;
    let mut detail = format!("Deleted GitHub token #{id}");
    if !unlinked.is_empty() {
        detail.push_str(&format!("; apps that lost repository access: {}", unlinked.join(", ")));
        state.logs.add(
            None,
            None,
            "github",
            "warn",
            &format!(
                "GitHub token removed: {} can no longer pull from their repository until a token is linked again",
                unlinked.join(", ")
            ),
        );
    }
    log_audit(&state, &actor.username, "git.credential.delete", None, Some(&detail)).await;
    state.cache.invalidate_all();
    Ok(Json(serde_json::json!({ "ok": true, "unlinkedApps": unlinked })))
}

pub(crate) async fn project_git_access_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<creds::ProjectAccess>, (StatusCode, String)> {
    let actor = verify_project_access(&state, &headers, id).await?;
    let p = state
        .projects
        .get(id)
        .await
        .map_err(|e| internal_err(&e))?
        .ok_or((StatusCode::NOT_FOUND, "Project not found".to_string()))?;
    Ok(Json(creds::project_access(&state.db, p.git_credential_id, actor.id).await))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LinkBody {
    credential_id: Option<i64>,
}

/// Link one of the caller's own tokens to the app (or unlink with `credentialId: null`).
pub(crate) async fn set_project_git_access_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Json(body): Json<LinkBody>,
) -> Result<Json<creds::ProjectAccess>, (StatusCode, String)> {
    let p = state
        .projects
        .get(id)
        .await
        .map_err(|e| internal_err(&e))?
        .ok_or((StatusCode::NOT_FOUND, "Project not found".to_string()))?;
    let power = if p.project_kind == "service" { "services_manage" } else { "projects_manage" };
    let actor = verify_power(&state, &headers, power, Some(id)).await?;
    let link = creds::resolve_link(&state.db, actor.id, Some(body.credential_id), p.git_credential_id, false).await?;
    creds::set_project_link(&state.db, id, link).await.map_err(|e| internal_err(&e))?;
    let detail = match link {
        Some(cid) => format!("Linked GitHub token #{cid} for repository access"),
        None => "Removed the linked GitHub token".to_string(),
    };
    log_audit_project(&state, Some(id), &actor.username, "git.link", Some(&p.name), Some(&detail)).await;
    state.cache.invalidate_project(id);
    state.cache.invalidate_all();
    Ok(Json(creds::project_access(&state.db, link, actor.id).await))
}
