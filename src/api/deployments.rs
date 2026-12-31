use axum::{
    extract::{Path as AxPath, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};

use super::common::*;
use super::projects::copy_backup_files;
use crate::deployer::StartError;
use crate::projects::Project;

#[derive(Deserialize, Default)]
pub(crate) struct DeployPayload {
    sha: Option<String>,
}

/// Creates the app's next deployment. Refused while the app is being deployed, rolled back or
/// restored, whoever or whatever asks.
async fn claim_deployment(
    state: &AppState,
    p: &Project,
    kind: &str,
    actor: &str,
    trigger: &str,
) -> Result<i64, (StatusCode, String)> {
    if crate::backups::is_restoring(state.cluster.data_dir(), p.id) {
        return Err((
            StatusCode::CONFLICT,
            format!("'{}' is being restored from a backup. Wait for the restore to finish.", p.name),
        ));
    }
    state.deployer.try_create_deployment(p, kind, actor, trigger).await.map_err(|e| match e {
        StartError::Busy => (StatusCode::CONFLICT, format!("Deployment already in progress for '{}'", p.name)),
        StartError::NotSaved => (StatusCode::INTERNAL_SERVER_ERROR, "Couldn't save the deployment. Try again.".to_string()),
    })
}

/// Sends a deployment to the server the app runs on. A failed send ends the deployment, so the app
/// is free for the next one.
async fn send_to_node(
    state: &AppState,
    node_id: i64,
    dep_id: i64,
    op: &str,
    mut params: serde_json::Value,
) -> Result<(), (StatusCode, String)> {
    params["deploymentId"] = dep_id.into();
    params["limits"] = serde_json::json!(crate::deployer::limits::DeployLimits::load(&state.db).await);
    params["concurrency"] = crate::deployer::queue::configured_concurrency(&state.db).await.into();
    let sent = state.cluster.call_node(node_id, op, params, std::time::Duration::from_secs(20)).await;
    if let Err(err) = sent {
        state.deployer.finish_deployment(dep_id, "failed", Some(&err.1)).await;
        return Err(err);
    }
    Ok(())
}

/// Starts a deployment on whichever server the app runs on. Every way to deploy goes through here.
pub(crate) async fn start_deploy(
    state: &AppState,
    p: &Project,
    actor: &str,
    trigger: &str,
    sha: Option<&str>,
) -> Result<i64, (StatusCode, String)> {
    let node = state
        .cluster
        .should_proxy_to_node(p.node_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    // create_deployment() records the audit entry.
    let dep_id = claim_deployment(state, p, "deploy", actor, trigger).await?;
    if let Some(sha) = sha {
        let _ = sqlx::query("UPDATE deployments SET sha = $1 WHERE id = $2")
            .bind(sha)
            .bind(dep_id)
            .execute(&state.db)
            .await;
    }
    if let Some(node_id) = node {
        let context = state.cluster.build_remote_context(&state.projects, p.id).await;
        let params = serde_json::json!({ "project": p, "sha": sha, "context": context });
        send_to_node(state, node_id, dep_id, "project.deploy", params).await?;
    } else {
        trigger_background_deploy(state.deployer.clone(), p.id, dep_id);
    }
    Ok(dep_id)
}

/// Starts a rollback to `release_id` on whichever server the app runs on.
pub(crate) async fn start_rollback(
    state: &AppState,
    p: &Project,
    actor: &str,
    trigger: &str,
    release_id: i64,
) -> Result<i64, (StatusCode, String)> {
    let node = state
        .cluster
        .should_proxy_to_node(p.node_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let dep_id = claim_deployment(state, p, "rollback", actor, trigger).await?;
    if let Some(node_id) = node {
        let release: Option<(String, String)> =
            sqlx::query_as("SELECT dir, sha FROM releases WHERE id = $1 AND project_id = $2")
                .bind(release_id)
                .bind(p.id)
                .fetch_optional(&state.db)
                .await
                .ok()
                .flatten();
        let (dir, sha) = release.unwrap_or_default();
        let context = state.cluster.build_remote_context(&state.projects, p.id).await;
        let params = serde_json::json!({
            "project": p,
            "releaseId": release_id,
            "releaseDir": dir,
            "sha": sha,
            "context": context,
        });
        send_to_node(state, node_id, dep_id, "project.rollback", params).await?;
    } else {
        let (deployer, project_id) = (state.deployer.clone(), p.id);
        tokio::spawn(async move {
            deployer.run_rollback(project_id, dep_id, release_id).await;
        });
    }
    Ok(dep_id)
}

/// Deploys a GitHub push. While the app is busy the push waits instead (`Ok(None)`): one follow-up
/// deployment fetches the newest commit, however many pushes arrived in the meantime.
pub(crate) async fn deploy_push(state: &AppState, p: &Project) -> Result<Option<i64>, (StatusCode, String)> {
    match start_deploy(state, p, "github-webhook", "webhook", None).await {
        Ok(id) => Ok(Some(id)),
        Err((StatusCode::CONFLICT, _)) => {
            if state.deployer.begin_waiting_push(p.id) {
                tokio::spawn(deploy_push_when_free(state.clone(), p.id));
            }
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

async fn deploy_push_when_free(state: AppState, project_id: i64) {
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if state.deployer.has_active_deployment(project_id).await {
            continue;
        }
        // From here on a new push must not count on this one any more.
        state.deployer.end_waiting_push(project_id);
        // The app may have been deleted, moved, or set to manual deploys while waiting.
        let Ok(Some(p)) = state.projects.get(project_id).await else { return };
        if !p.auto_deploy {
            return;
        }
        match start_deploy(&state, &p, "github-webhook", "webhook", None).await {
            Ok(_) => return,
            Err((StatusCode::CONFLICT, _)) if state.deployer.begin_waiting_push(project_id) => {}
            Err((StatusCode::CONFLICT, _)) => return,
            Err((_, e)) => {
                state.logs.add(Some(project_id), None, "github", "error", &format!("Couldn't deploy the waiting GitHub push: {e}"));
                return;
            }
        }
    }
}

pub(crate) async fn deploy_project_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    body_bytes: axum::body::Bytes,
) -> Result<Json<ActionResponse>, (StatusCode, String)> {
    let (actor, p) = get_authorized_project(&state, &headers, "deploy", id).await?;

    let target_sha = serde_json::from_slice::<DeployPayload>(&body_bytes)
        .ok()
        .and_then(|b| b.sha)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let dep_id = start_deploy(&state, &p, &actor.username, "manual", target_sha.as_deref()).await?;
    Ok(Json(ActionResponse { deployment_id: dep_id }))
}

/// Stops a deployment that is waiting or being built. The app keeps the version it runs.
pub(crate) async fn cancel_deployment_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let dep = state.deployer.get_deployment(id).await.ok_or((StatusCode::NOT_FOUND, "Deployment not found".to_string()))?;
    let (actor, p) = get_authorized_project(&state, &headers, "deploy", dep.project_id).await?;
    if !matches!(dep.status.as_str(), "running" | "pending" | "in_progress" | "queued") {
        return Err((StatusCode::CONFLICT, format!("Deployment #{id} has already ended.")));
    }
    let node = state.cluster.should_proxy_to_node(p.node_id).await.map_err(|e| (StatusCode::BAD_GATEWAY, e))?;
    let cancelled = match node {
        None => state.deployer.cancel_deployment(id, &actor.username),
        Some(node_id) => {
            let params = serde_json::json!({ "deploymentId": id, "by": actor.username });
            let answer = state.cluster.call_node(node_id, "project.deploy_cancel", params, std::time::Duration::from_secs(20)).await?;
            match answer["result"].as_str() {
                Some("cancelled") => true,
                Some("too_late") => false,
                // The request to deploy may still be on its way to that server.
                _ if crate::db::now() - dep.started_at < 10_000 => {
                    return Err((StatusCode::CONFLICT, "The deployment is only just starting. Try again in a few seconds.".to_string()));
                }
                _ => {
                    // That server doesn't know it (any more), so nobody else will end it.
                    state.deployer.cancel_deployment(id, &actor.username);
                    state.deployer.finish_deployment(id, "failed", None).await;
                    true
                }
            }
        }
    };
    if !cancelled {
        return Err((StatusCode::CONFLICT, "The new version is already going live, so it can't be cancelled any more.".to_string()));
    }
    if node.is_some() {
        log_audit_project(&state, Some(p.id), &actor.username, "deploy.cancel", Some(&p.name), Some(&format!("Cancelled deployment #{id}"))).await;
    }
    state.cache.invalidate_project(p.id);
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
pub(crate) struct RollbackPayload {
    #[serde(rename = "releaseId")]
    release_id: i64,
}

pub(crate) async fn rollback_project_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Json(payload): Json<RollbackPayload>,
) -> Result<Json<ActionResponse>, (StatusCode, String)> {
    let (actor, p) = get_authorized_project(&state, &headers, "deploy", id).await?;

    let dep_id = start_rollback(&state, &p, &actor.username, "manual", payload.release_id).await?;
    Ok(Json(ActionResponse { deployment_id: dep_id }))
}


pub(crate) async fn list_releases_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<Vec<crate::deployer::Release>>, (StatusCode, String)> {
    let _actor = verify_project_access(&state, &headers, id).await?;
    let list = state.deployer.list_releases(id).await;
    Ok(Json(list))
}

#[derive(Deserialize)]
pub(crate) struct CreateReleasePayload {
    source: Option<String>,
    note: Option<String>,
}

pub(crate) async fn create_release_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Json(payload): Json<CreateReleasePayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let (actor, p) = get_authorized_project(&state, &headers, "deploy", id).await?;

    let source = payload.source.unwrap_or_else(|| "deploy".to_string());
    let note = payload.note.unwrap_or_else(|| "Manual Release".to_string());

    if source == "snapshot" {
        let ts = now();
        let rel_dir_str = if let Some(node_id) = state
            .cluster
            .should_proxy_to_node(p.node_id)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
        {
            let raw_env = state.projects.export_raw_env(id).await.unwrap_or_default();
            let snap = state
                .cluster
                .call_node(
                    node_id,
                    "project.create_snapshot",
                    serde_json::json!({
                        "project": &p,
                        "kind": "full-snapshot",
                        "rawEnv": raw_env,
                    }),
                    std::time::Duration::from_secs(60),
                )
                .await?;
            snap["releaseFilesDir"]
                .as_str()
                .unwrap_or("")
                .to_string()
        } else {
            let base_dir = std::path::PathBuf::from(&p.deploy_dir);
            let rel_dir = base_dir.join("releases").join(format!("rel-snap-{}", ts));
            tokio::fs::create_dir_all(&rel_dir).await.ok();

            let src_dir = if base_dir.join("current").exists() {
                base_dir.join("current")
            } else {
                base_dir.clone()
            };

            if src_dir.exists() {
                copy_backup_files(&src_dir, &rel_dir);
            }
            rel_dir.to_string_lossy().to_string()
        };

        let sha = p.deployed_sha.clone().unwrap_or_else(|| format!("{:x}", ts));
        let short_sha = sha[..7.min(sha.len())].to_string();

        let rel_id = insert_success_release(
            &state.db,
            id,
            &sha,
            &short_sha,
            &format!("Release: {}", note),
            &actor.username,
            &rel_dir_str,
            ts,
        )
        .await
        .map_err(|e| crate::api::common::internal_err(&e))?;

        state.cache.invalidate_project(id);
        log_audit_project(&state, Some(id), &actor.username, "release.create", Some(&p.name), Some(&note)).await;

        Ok(Json(serde_json::json!({
            "ok": true,
            "releaseId": rel_id,
            "message": format!("Release #{} created successfully from current files", rel_id)
        })))
    } else {
        // Trigger a new deployment which builds and creates a live release
        let dep_id = start_deploy(&state, &p, &actor.username, "manual", None).await?;

        Ok(Json(serde_json::json!({
            "ok": true,
            "deploymentId": dep_id,
            "message": format!("Release deployment #{} initiated", dep_id)
        })))
    }
}


#[derive(Deserialize)]
pub(crate) struct DeploymentQuery {
    project: Option<i64>,
    limit: Option<usize>,
}

pub(crate) async fn list_deployments_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<DeploymentQuery>,
) -> Result<Json<Vec<crate::deployer::Deployment>>, (StatusCode, String)> {
    let user = require_current_user(&state, &headers).await?;
    if let Some(pid) = q.project {
        if !user.can_access_project(pid) {
            return Err((
                StatusCode::FORBIDDEN,
                "Access denied: You are not assigned to this website.".to_string(),
            ));
        }
    }
    let mut list = state.deployer.list_deployments(q.project, q.limit.unwrap_or(200)).await;
    if q.project.is_none() {
        list.retain(|d| user.can_access_project(d.project_id));
    }
    Ok(Json(list))
}

#[derive(Serialize)]
pub(crate) struct DeploymentDetailResponse {
    deployment: crate::deployer::Deployment,
    logs: Vec<crate::logs::LogEntry>,
}

pub(crate) async fn get_deployment_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<DeploymentDetailResponse>, (StatusCode, String)> {
    let user = require_current_user(&state, &headers).await?;
    let dep = state
        .deployer
        .get_deployment(id)
        .await
        .ok_or_else(|| (StatusCode::NOT_FOUND, "Deployment not found".to_string()))?;
    if !user.can_access_project(dep.project_id) {
        return Err((
            StatusCode::FORBIDDEN,
            "Access denied: You are not assigned to this website.".to_string(),
        ));
    }
    let logs = if user.has_project_power(dep.project_id, &["logs"]) {
        state.logs.list(None, Some(id), None, None, 1000).await
    } else {
        Vec::new()
    };
    Ok(Json(DeploymentDetailResponse {
        deployment: dep,
        logs,
    }))
}

pub(crate) async fn get_deployment_logs_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> Result<Json<Vec<crate::logs::LogEntry>>, (StatusCode, String)> {
    let dep = state
        .deployer
        .get_deployment(id)
        .await
        .ok_or_else(|| (StatusCode::NOT_FOUND, "Deployment not found".to_string()))?;
    let _user = verify_power(&state, &headers, "logs", Some(dep.project_id)).await?;
    let logs = state.logs.list(None, Some(id), None, None, 1000).await;
    Ok(Json(logs))
}


pub(crate) async fn delete_release_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath((id, release_id)): AxPath<(i64, i64)>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let (actor, p) = get_authorized_project(&state, &headers, "deploy", id).await?;

    if p.current_release_id == Some(release_id) {
        return Err((
            StatusCode::BAD_REQUEST,
            "Cannot delete the active live release. Roll back to or deploy another release first.".to_string(),
        ));
    }

    let rel_dir: Option<String> = sqlx::query_scalar(
        "SELECT dir FROM releases WHERE id = $1 AND project_id = $2",
    )
    .bind(release_id)
    .bind(id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    let remote_node_id = state
        .cluster
        .should_proxy_to_node(p.node_id)
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;

    if let Some(d_str) = rel_dir {
        if let Some(nid) = remote_node_id {
            if p.project_kind != "service" && (d_str.contains("releases") || d_str.contains("rel-")) {
                let _ = state
                    .cluster
                    .call_node(
                        nid,
                        "project.delete_path",
                        serde_json::json!({ "path": d_str }),
                        std::time::Duration::from_secs(15),
                    )
                    .await;
            }
        } else {
            let path = std::path::Path::new(&d_str);
            if p.project_kind != "service" && path.exists() && (d_str.contains("releases") || d_str.contains("rel-")) {
                let _ = tokio::fs::remove_dir_all(path).await;
            }
        }
    }

    let mut tx = state
        .db
        .begin()
        .await
        .map_err(|e| crate::api::common::internal_err(&e))?;

    let _ = sqlx::query("UPDATE deployments SET release_id = NULL WHERE release_id = $1")
        .bind(release_id)
        .execute(&mut *tx)
        .await;
    let _ = sqlx::query("UPDATE deployments SET from_release_id = NULL WHERE from_release_id = $1")
        .bind(release_id)
        .execute(&mut *tx)
        .await;
    // Backups stay when a release goes.
    let _ = sqlx::query("UPDATE backups SET release_id = NULL WHERE release_id = $1")
        .bind(release_id)
        .execute(&mut *tx)
        .await;
    let _ = sqlx::query("UPDATE projects SET current_release_id = NULL WHERE current_release_id = $1")
        .bind(release_id)
        .execute(&mut *tx)
        .await;
    sqlx::query("DELETE FROM releases WHERE id = $1 AND project_id = $2")
        .bind(release_id)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| crate::api::common::internal_err(&e))?;

    tx.commit()
        .await
        .map_err(|e| crate::api::common::internal_err(&e))?;

    state.cache.invalidate_project(id);
    log_audit_project(
        &state,
        Some(id),
        &actor.username,
        "release.delete",
        Some(&p.name),
        Some(&format!("Deleted release #{}", release_id)),
    )
    .await;

    Ok(Json(serde_json::json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cluster::models::ClusterWsMessage;
    use std::path::Path;
    use std::time::Duration;

    async fn app(state: &AppState, name: &str, dir: &Path, build_cmd: &str, node_id: Option<i64>) -> Project {
        std::fs::create_dir_all(dir.join("app")).unwrap();
        std::fs::write(dir.join("app").join("index.html"), "hi").unwrap();
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO projects(name, slug, project_kind, repo_url, branch, deploy_dir, build_cmd, node_id, auto_deploy, created_at, updated_at)
             VALUES($1, $1, 'website', 'local', 'main', $2, $3, $4, TRUE, 1, 1) RETURNING id",
        )
        .bind(name)
        .bind(dir.to_string_lossy().to_string())
        .bind(build_cmd)
        .bind(node_id)
        .fetch_one(&state.db)
        .await
        .unwrap();
        state.projects.get(id).await.unwrap().unwrap()
    }

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("webdep-deploys-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn count(state: &AppState, project_id: i64) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM deployments WHERE project_id = $1")
            .bind(project_id)
            .fetch_one(&state.db)
            .await
            .unwrap()
    }

    async fn remote_node(state: &AppState) -> i64 {
        sqlx::query_scalar("INSERT INTO nodes(name, status, is_local, created_at, updated_at) VALUES('worker', 'online', FALSE, 1, 1) RETURNING id")
            .fetch_one(&state.db)
            .await
            .unwrap()
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn simultaneous_requests_start_one_deployment() {
        let state = tests_state_helper().await;
        let root = temp("same");
        let p = app(&state, "same", &root, "", None).await;
        let tries = (0..12).map(|i| {
            let (state, p) = (state.clone(), p.clone());
            tokio::spawn(async move {
                let kind = if i % 2 == 0 { "deploy" } else { "rollback" };
                state.deployer.try_create_deployment(&p, kind, "tester", "manual").await
            })
        });
        let mut started = Vec::new();
        for t in tries.collect::<Vec<_>>() {
            match t.await.unwrap() {
                Ok(id) => started.push(id),
                Err(e) => assert_eq!(e, StartError::Busy),
            }
        }
        assert_eq!(started.len(), 1);
        assert_eq!(count(&state, p.id).await, 1);
        for result in [
            start_deploy(&state, &p, "tester", "manual", None).await,
            start_rollback(&state, &p, "tester", "manual", 1).await,
        ] {
            assert_eq!(result.unwrap_err().0, StatusCode::CONFLICT);
        }

        state.deployer.finish_deployment(started[0], "failed", Some("done")).await;
        assert!(state.deployer.try_create_deployment(&p, "deploy", "tester", "manual").await.is_ok(), "free again");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn pushes_during_a_deployment_become_one_follow_up() {
        let state = tests_state_helper().await;
        let root = temp("push");
        let p = app(&state, "push", &root, "", None).await;
        let running = state.deployer.try_create_deployment(&p, "deploy", "tester", "manual").await.unwrap();
        for _ in 0..3 {
            assert_eq!(deploy_push(&state, &p).await.unwrap(), None);
        }
        tokio::time::sleep(Duration::from_millis(1300)).await;
        assert_eq!(count(&state, p.id).await, 1, "nothing starts while the first one runs");

        state.deployer.finish_deployment(running, "success", None).await;
        tokio::time::sleep(Duration::from_millis(3500)).await;
        let triggers: Vec<String> = sqlx::query_scalar("SELECT trigger FROM deployments WHERE project_id = $1 ORDER BY id")
            .bind(p.id)
            .fetch_all(&state.db)
            .await
            .unwrap();
        assert_eq!(triggers, ["manual", "webhook"], "three pushes, one follow-up");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn a_push_deploys_on_the_server_the_app_runs_on() {
        let state = tests_state_helper().await;
        let root = temp("remote");
        let node = remote_node(&state).await;
        let p = app(&state, "remote", &root, "", Some(node)).await;

        // Server unreachable: the push fails and the app is not left locked.
        assert!(deploy_push(&state, &p).await.is_err());
        assert!(!state.deployer.has_active_deployment(p.id).await);

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        state.cluster.register_peer_sender(node, tx).await;
        let push = tokio::spawn({
            let (state, p) = (state.clone(), p.clone());
            async move { deploy_push(&state, &p).await }
        });
        let sent = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.unwrap().unwrap();
        let ClusterWsMessage::RpcRequest { req_id, op, params } = sent else { panic!("not a request") };
        assert_eq!((op.as_str(), params["project"]["id"].as_i64()), ("project.deploy", Some(p.id)));
        assert_eq!(params["concurrency"], 0, "no limit by default");
        state.cluster.resolve_rpc(&req_id, true, 200, serde_json::json!({}), None).await;
        let dep_id = push.await.unwrap().unwrap().expect("started");
        assert!(state.deployer.has_active_deployment(p.id).await);

        // The node drops off and comes back: the lost deployment must not lock the app forever.
        state.cluster.fail_lost_deployments(node).await;
        assert_eq!(state.deployer.get_deployment(dep_id).await.unwrap().status, "failed");
        assert!(!state.deployer.has_active_deployment(p.id).await);
        let _ = std::fs::remove_dir_all(&root);
    }

    async fn finished(state: &AppState, id: i64) -> crate::deployer::Deployment {
        for _ in 0..400 {
            let dep = state.deployer.get_deployment(id).await.unwrap();
            if dep.finished_at.is_some() {
                return dep;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("deployment {id} never finished");
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_cancelled_build_ends_at_once_and_frees_the_app() {
        let state = tests_state_helper().await;
        let root = temp("cancel");
        let p = app(&state, "cancel", &root, "touch ../../started; sleep 60", None).await;
        let id = start_deploy(&state, &p, "tester", "manual", None).await.unwrap();
        for _ in 0..200 {
            if root.join("started").exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let begin = std::time::Instant::now();
        assert!(state.deployer.cancel_deployment(id, "sam"));
        let dep = finished(&state, id).await;
        assert!(begin.elapsed() < Duration::from_secs(15));
        assert_eq!((dep.status.as_str(), dep.error.as_deref()), ("cancelled", Some("Cancelled by sam.")));
        assert!(!state.deployer.has_active_deployment(p.id).await, "free again");
        let release: String =
            sqlx::query_scalar("SELECT status FROM releases WHERE deployment_id = $1").bind(id).fetch_one(&state.db).await.unwrap();
        assert_eq!(release, "failed", "never offered for a rollback");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn a_waiting_deployment_can_be_cancelled() {
        let state = tests_state_helper().await;
        sqlx::query("INSERT INTO settings(key, value) VALUES('deploy_concurrency', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value")
            .execute(&state.db)
            .await
            .unwrap();
        state.deployer.reload_concurrency().await;
        let root = temp("cancel-queue");
        let a = app(&state, "first", &root.join("a"), "sleep 60", None).await;
        let b = app(&state, "second", &root.join("b"), "", None).await;
        let first = start_deploy(&state, &a, "tester", "manual", None).await.unwrap();
        tokio::time::sleep(Duration::from_millis(500)).await;
        let second = start_deploy(&state, &b, "tester", "manual", None).await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        for id in [second, first] {
            assert!(state.deployer.cancel_deployment(id, "sam"));
            assert_eq!(finished(&state, id).await.status, "cancelled");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A repository served over plain HTTP, the way git reads one without a git server.
    #[cfg(unix)]
    struct Repo {
        work: std::path::PathBuf,
        url: String,
    }

    #[cfg(unix)]
    impl Repo {
        async fn new(root: &Path) -> Self {
            let work = root.join("work");
            std::fs::create_dir_all(&work).unwrap();
            let served = root.to_path_buf();
            let files = axum::Router::new().fallback(move |uri: axum::http::Uri| {
                let file = served.join(uri.path().trim_start_matches('/'));
                async move { std::fs::read(file).map_err(|_| StatusCode::NOT_FOUND) }
            });
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}/work/.git", listener.local_addr().unwrap());
            tokio::spawn(async move { axum::serve(listener, files).await.unwrap() });
            let repo = Self { work, url };
            repo.git(&["init", "-q", "-b", "main"]);
            repo
        }

        fn git(&self, args: &[&str]) {
            let who = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"];
            let done = std::process::Command::new("git").current_dir(&self.work).args(who).args(args).output().unwrap();
            assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stderr));
        }

        fn commit(&self, files: &[(&str, &str)]) {
            for (path, text) in files {
                std::fs::write(self.work.join(path), text).unwrap();
            }
            self.git(&["add", "-A"]);
            self.git(&["commit", "-qm", "next"]);
            self.git(&["update-server-info"]);
        }
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_service_keeps_its_working_version_when_the_next_one_fails() {
        let state = tests_state_helper().await;
        let root = temp("service");
        let repo = Repo::new(&root).await;
        repo.commit(&[("run.sh", "echo one > ran; exec sleep 300"), ("build.sh", "echo built > out.txt")]);
        let deploy_dir = root.join("svc");
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO projects(name, slug, project_kind, repo_url, branch, deploy_dir, build_cmd, start_cmd, created_at, updated_at)
             VALUES('svc', 'svc', 'service', $1, 'main', $2, 'sh build.sh', 'sh run.sh', 1, 1) RETURNING id",
        )
        .bind(&repo.url)
        .bind(deploy_dir.to_string_lossy().to_string())
        .fetch_one(&state.db)
        .await
        .unwrap();
        let app = deploy_dir.join("app");
        let read = |path: &str| std::fs::read_to_string(app.join(path)).unwrap_or_default().trim().to_string();
        let project = || async { state.projects.get(id).await.unwrap().unwrap() };
        let deploy = || async {
            let dep = start_deploy(&state, &project().await, "tester", "manual", None).await.unwrap();
            finished(&state, dep).await
        };

        let first = deploy().await;
        assert_eq!(first.status, "success", "{:?}", first.error);
        let running = project().await;
        assert_eq!((running.app_status.as_str(), read("out.txt").as_str()), ("running", "built"));
        std::fs::write(app.join("notes.txt"), "the app's own").unwrap();

        // The build fails: the running version is not touched, nor restarted.
        repo.commit(&[("run.sh", "echo two > ran; exec sleep 300"), ("build.sh", "echo half > out.txt; exit 1")]);
        assert_eq!(deploy().await.status, "failed");
        assert_eq!((read("out.txt").as_str(), read("run.sh").contains("one")), ("built", true));
        assert_eq!(project().await.app_pid, running.app_pid, "it kept running");

        // It builds but does not start: the previous version is put back and started again.
        repo.commit(&[("run.sh", "echo two > ran; exit 3"), ("build.sh", "echo three > out.txt")]);
        let broken = deploy().await;
        assert_eq!(broken.status, "failed", "{:?}", broken.error);
        assert_eq!((read("out.txt").as_str(), read("run.sh").contains("one")), ("built", true));
        let back = project().await;
        assert_eq!(back.app_status, "running");
        assert_ne!(back.app_pid, running.app_pid);

        // A good version replaces it, and the app's own files are still there.
        repo.commit(&[("run.sh", "echo four > ran; exec sleep 300")]);
        let good = deploy().await;
        assert_eq!(good.status, "success", "{:?}", good.error);
        assert_eq!((read("out.txt").as_str(), read("notes.txt").as_str()), ("three", "the app's own"));
        assert!(!deploy_dir.join(".deploy-undo").exists());
        let _ = state.runtime.stop_project(&project().await).await;
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Each build waits for the other one to begin, so both succeed only when they overlap.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn two_apps_build_together_when_the_setting_allows_it() {
        for (limit, together) in [("2", true), ("1", false)] {
            let state = tests_state_helper().await;
            sqlx::query("INSERT INTO settings(key, value) VALUES('deploy_concurrency', $1) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
                .bind(limit)
                .execute(&state.db)
                .await
                .unwrap();
            state.deployer.reload_concurrency().await;
            let root = temp(&format!("parallel-{limit}"));
            let script = |me: &str, other: &str| {
                let r = root.display();
                format!("touch {r}/{me}; i=0; while [ $i -lt 30 ]; do [ -f {r}/{other} ] && sleep 1 && rm -f {r}/{me} && exit 0; i=$((i+1)); sleep 0.1; done; rm -f {r}/{me}; exit 1")
            };
            let a = app(&state, "a", &root.join("app-a"), &script("a", "b"), None).await;
            let b = app(&state, "b", &root.join("app-b"), &script("b", "a"), None).await;
            let ids = [
                start_deploy(&state, &a, "tester", "manual", None).await.unwrap(),
                start_deploy(&state, &b, "tester", "manual", None).await.unwrap(),
            ];
            for id in ids {
                let mut dep = state.deployer.get_deployment(id).await.unwrap();
                for _ in 0..300 {
                    if dep.finished_at.is_some() {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    dep = state.deployer.get_deployment(id).await.unwrap();
                }
                assert!(dep.finished_at.is_some(), "deployment {id} never finished");
                let build_failed = dep.error.unwrap_or_default().starts_with("Build failed");
                assert_eq!(build_failed, !together, "limit {limit}");
            }
            let _ = std::fs::remove_dir_all(&root);
        }
    }
}
