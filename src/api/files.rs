use axum::{
    body::Body,
    extract::{Multipart, Path as AxPath, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
    Json,
};
use base64::Engine as _;
use serde::Deserialize;

use super::common::*;

// ---------------------------------------------------------------------------
// Backend Service File Browser (scoped to <deploy_dir>/app)
// ---------------------------------------------------------------------------
#[derive(Deserialize)]
pub(crate) struct FilesQuery {
    #[serde(default)]
    pub(crate) path: String,
}

#[derive(Deserialize)]
pub(crate) struct FileWritePayload {
    pub(crate) path: String,
    pub(crate) content: String,
}

#[derive(Deserialize)]
pub(crate) struct FileMkdirPayload {
    pub(crate) path: String,
}

#[derive(Deserialize)]
pub(crate) struct FileRenamePayload {
    pub(crate) old_path: String,
    pub(crate) new_path: String,
}

pub(crate) fn service_root(p: &crate::projects::Project) -> Result<std::path::PathBuf, (StatusCode, String)> {
    let cwd = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let raw = std::path::Path::new(&p.deploy_dir);
    let base = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        cwd.join(p.deploy_dir.trim_start_matches("./").trim_start_matches(".\\"))
    };
    // Services, and websites without a Git repository, are edited in `app/`: that folder is the
    // source Deploy snapshots, so edits must land there (not in the live release, where they would
    // go live without a deploy and then vanish on the next one).
    if p.project_kind == "service" || crate::git::is_local_source(&p.repo_url) {
        let root = base.join("app");
        let _ = std::fs::create_dir_all(&root);
        Ok(root)
    } else {
        let app_dir = base.join("app");
        let current_dir = base.join("current");
        let repo_dir = base.join("repo");
        if current_dir.exists() {
            Ok(current_dir)
        } else if app_dir.exists() {
            Ok(app_dir)
        } else if repo_dir.exists() {
            Ok(repo_dir)
        } else {
            let _ = std::fs::create_dir_all(&app_dir);
            Ok(app_dir)
        }
    }
}

/// Join a user supplied relative path onto the root, rejecting anything that could escape it.
pub(crate) fn safe_join(root: &std::path::Path, rel: &str) -> Result<std::path::PathBuf, (StatusCode, String)> {
    let mut out = root.to_path_buf();
    for part in rel.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => return Err((StatusCode::BAD_REQUEST, "Invalid path".into())),
            s if s.contains(':') || s.contains('\0') => {
                return Err((StatusCode::BAD_REQUEST, "Invalid path".into()));
            }
            s => out.push(s),
        }
    }
    Ok(out)
}

/// Verify an existing target path resolves canonically within `root` (blocks symlink escape).
pub(crate) async fn ensure_existing_within_root(
    root: &std::path::Path,
    target: &std::path::Path,
) -> Result<std::path::PathBuf, (StatusCode, String)> {
    let canon_root = tokio::fs::canonicalize(root)
        .await
        .map_err(|_| (StatusCode::NOT_FOUND, "Service root not found".to_string()))?;
    let canon_target = tokio::fs::canonicalize(target)
        .await
        .map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;
    if !canon_target.starts_with(&canon_root) {
        return Err((StatusCode::FORBIDDEN, "Path escapes service root".to_string()));
    }
    Ok(canon_root)
}

/// Verify the deepest existing ancestor (and the target if it already exists) stays within `root`.
pub(crate) async fn ensure_ancestor_within_root(
    root: &std::path::Path,
    target: &std::path::Path,
) -> Result<(), (StatusCode, String)> {
    let canon_root = tokio::fs::canonicalize(root)
        .await
        .map_err(|_| (StatusCode::NOT_FOUND, "Service root not found".to_string()))?;
    if tokio::fs::symlink_metadata(target).await.is_ok() {
        let canon_target = tokio::fs::canonicalize(target)
            .await
            .map_err(|_| (StatusCode::FORBIDDEN, "Invalid target path".to_string()))?;
        if !canon_target.starts_with(&canon_root) {
            return Err((StatusCode::FORBIDDEN, "Path escapes service root".to_string()));
        }
        return Ok(());
    }
    for anc in target.ancestors() {
        if tokio::fs::symlink_metadata(anc).await.is_ok() {
            let canon_anc = tokio::fs::canonicalize(anc)
                .await
                .map_err(|_| (StatusCode::FORBIDDEN, "Invalid ancestor path".to_string()))?;
            if !canon_anc.starts_with(&canon_root) {
                return Err((StatusCode::FORBIDDEN, "Path escapes service root".to_string()));
            }
            return Ok(());
        }
    }
    Err((StatusCode::FORBIDDEN, "Invalid target path".to_string()))
}

pub(crate) fn touches_dotenv_file(rel: &str) -> bool {
    rel.split(['/', '\\']).any(|part| {
        let lower = part.trim().to_ascii_lowercase();
        lower == ".env" || lower.starts_with(".env.")
    })
}

pub(crate) fn ensure_file_env_access(actor: &User, paths: &[&str]) -> Result<(), (StatusCode, String)> {
    if actor.has_power("env") {
        return Ok(());
    }
    if paths.iter().any(|p| touches_dotenv_file(p)) {
        return Err((
            StatusCode::FORBIDDEN,
            "Permission denied: Missing 'env' privilege to access .env files.".to_string(),
        ));
    }
    Ok(())
}

/// List directory entries within `root`, enforcing canonical confinement and filtering escaping symlinks.
pub(crate) async fn list_entries_in_root(
    root: &std::path::Path,
    rel_path: &str,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let dir = safe_join(root, rel_path)?;
    let canon_root = ensure_existing_within_root(root, &dir).await?;
    let mut entries = Vec::new();
    let mut rd = tokio::fs::read_dir(&dir)
        .await
        .map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;
    while let Ok(Some(e)) = rd.next_entry().await {
        if e.file_type().await.map(|ft| ft.is_symlink()).unwrap_or(false) {
            match tokio::fs::canonicalize(e.path()).await {
                Ok(c) if c.starts_with(&canon_root) => {}
                _ => continue,
            }
        }
        let meta = match e.metadata().await {
            Ok(m) => m,
            Err(_) => continue,
        };
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        entries.push(serde_json::json!({
            "name": e.file_name().to_string_lossy(),
            "is_dir": meta.is_dir(),
            "size": if meta.is_dir() { 0 } else { meta.len() },
            "modified": modified,
        }));
    }
    entries.sort_by(|a, b| {
        let ad = a["is_dir"].as_bool().unwrap_or(false);
        let bd = b["is_dir"].as_bool().unwrap_or(false);
        bd.cmp(&ad).then_with(|| {
            a["name"].as_str().unwrap_or("").to_lowercase().cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
        })
    });
    Ok(Json(serde_json::json!({ "path": rel_path, "entries": entries })))
}

/// Read UTF-8 file contents (up to 2 MB) confined within `root`.
pub(crate) async fn read_file_in_root(
    actor: &User,
    root: &std::path::Path,
    rel_path: &str,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    use std::io::Read;
    let file = open_file_for_read(actor, root, rel_path).await?;
    let content = tokio::task::spawn_blocking(move || -> Result<String, (StatusCode, String)> {
        if file.metadata().map(|m| m.len()).unwrap_or(0) > 2 * 1024 * 1024 {
            return Err((StatusCode::BAD_REQUEST, "File is larger than 2 MB and cannot be edited here".into()));
        }
        let mut bytes = Vec::new();
        file.take(2 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| crate::api::common::internal_err(&e))?;
        String::from_utf8(bytes).map_err(|_| (StatusCode::BAD_REQUEST, "Binary file cannot be displayed".to_string()))
    })
    .await
    .map_err(|e| crate::api::common::internal_err(&e))??;
    Ok(Json(serde_json::json!({ "path": rel_path, "content": content })))
}

/// Open an existing file confined within `root` for reading. The `.env` guard is applied to the
/// file the path really resolves to as well, so a link such as `config -> .env` (which can come
/// from a cloned repository) does not hand `.env` to someone without the `env` power. The resolved
/// path is opened without following a symlink, so the app cannot swap one in after the check.
async fn open_file_for_read(
    actor: &User,
    root: &std::path::Path,
    rel_path: &str,
) -> Result<std::fs::File, (StatusCode, String)> {
    ensure_file_env_access(actor, &[rel_path])?;
    let file = safe_join(root, rel_path)?;
    let canon_root = ensure_existing_within_root(root, &file).await?;
    let canon = tokio::fs::canonicalize(&file)
        .await
        .map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;
    let real_rel = canon.strip_prefix(&canon_root).unwrap_or(&canon).to_string_lossy().into_owned();
    ensure_file_env_access(actor, &[&real_rel])?;
    tokio::task::spawn_blocking(move || crate::fs_safe::open_regular_file(&canon))
        .await
        .map_err(|e| crate::api::common::internal_err(&e))?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, e.to_string()),
            _ => (StatusCode::BAD_REQUEST, "Not a file".to_string()),
        })
}

/// Write a file confined within `root` and append an audit record.
pub(crate) async fn write_file_in_root(
    state: &AppState,
    actor: &User,
    audit_project_id: Option<i64>,
    audit_target: &str,
    audit_action: &str,
    root: &std::path::Path,
    payload: FileWritePayload,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    ensure_file_env_access(actor, &[&payload.path])?;
    let file = safe_join(root, &payload.path)?;
    if file == root {
        return Err((StatusCode::BAD_REQUEST, "Invalid file path".into()));
    }
    ensure_ancestor_within_root(root, &file).await?;
    if let Some(parent) = file.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    // The check above can race with the app's own code swapping in a symlink: never follow one.
    crate::fs_safe::write_file(&file, payload.content.as_bytes(), None)
        .map_err(|e| crate::api::common::internal_err(&e))?;
    log_audit_project(
        state,
        audit_project_id,
        &actor.username,
        audit_action,
        Some(audit_target),
        Some(&format!("Saved file '{}'", payload.path)),
    )
    .await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// Create a directory (and missing parents) confined within `root`.
pub(crate) async fn mkdir_in_root(
    actor: &User,
    root: &std::path::Path,
    payload: FileMkdirPayload,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    ensure_file_env_access(actor, &[&payload.path])?;
    let dir = safe_join(root, &payload.path)?;
    ensure_ancestor_within_root(root, &dir).await?;
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| crate::api::common::internal_err(&e))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// Delete a file, symlink, or directory confined within `root` and append an audit record.
pub(crate) async fn delete_in_root(
    state: &AppState,
    actor: &User,
    audit_project_id: Option<i64>,
    audit_target: &str,
    audit_action: &str,
    root: &std::path::Path,
    rel_path: &str,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    ensure_file_env_access(actor, &[rel_path])?;
    let target = safe_join(root, rel_path)?;
    if target == root {
        return Err((StatusCode::BAD_REQUEST, "Cannot delete the workspace root".into()));
    }
    if let Some(parent) = target.parent() {
        ensure_existing_within_root(root, parent).await?;
    }
    let meta = tokio::fs::symlink_metadata(&target)
        .await
        .map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;
    let res = if meta.file_type().is_symlink() {
        tokio::fs::remove_file(&target).await
    } else if meta.is_dir() {
        ensure_existing_within_root(root, &target).await?;
        tokio::fs::remove_dir_all(&target).await
    } else {
        ensure_existing_within_root(root, &target).await?;
        tokio::fs::remove_file(&target).await
    };
    res.map_err(|e| crate::api::common::internal_err(&e))?;
    log_audit_project(
        state,
        audit_project_id,
        &actor.username,
        audit_action,
        Some(audit_target),
        Some(&format!("Deleted '{}'", rel_path)),
    )
    .await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// Upload multipart files confined within `root` and append an audit record.
pub(crate) async fn upload_in_root(
    state: &AppState,
    actor: &User,
    audit_project_id: Option<i64>,
    audit_target: &str,
    audit_action: &str,
    root: &std::path::Path,
    rel_path: &str,
    mut multipart: Multipart,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    ensure_file_env_access(actor, &[rel_path])?;
    let target_dir = safe_join(root, rel_path)?;
    ensure_ancestor_within_root(root, &target_dir).await?;
    tokio::fs::create_dir_all(&target_dir)
        .await
        .map_err(|e| crate::api::common::internal_err(&e))?;
    ensure_existing_within_root(root, &target_dir).await?;

    let mut uploaded = Vec::new();
    while let Ok(Some(field)) = multipart.next_field().await {
        let file_name = match field.file_name() {
            Some(name) if !name.trim().is_empty() => name.to_string(),
            _ => continue,
        };
        let normalized = file_name.replace('\\', "/");
        ensure_file_env_access(actor, &[&normalized])?;
        let target_file = safe_join(&target_dir, &normalized)?;
        ensure_ancestor_within_root(root, &target_file).await?;

        if let Some(parent) = target_file.parent() {
            let _ = tokio::fs::create_dir_all(parent).await;
        }

        let bytes = field
            .bytes()
            .await
            .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
        crate::fs_safe::write_file(&target_file, &bytes, None)
            .map_err(|e| crate::api::common::internal_err(&e))?;
        uploaded.push(normalized);
    }
    log_audit_project(
        state,
        audit_project_id,
        &actor.username,
        audit_action,
        Some(audit_target),
        Some(&format!("Uploaded {} file(s) into '{}'", uploaded.len(), rel_path)),
    )
    .await;
    Ok(Json(serde_json::json!({ "ok": true, "uploaded": uploaded })))
}

/// Download a file confined within `root` as an attachment response.
pub(crate) async fn download_in_root(
    actor: &User,
    root: &std::path::Path,
    rel_path: &str,
) -> Result<Response, (StatusCode, String)> {
    let file = tokio::fs::File::from_std(open_file_for_read(actor, root, rel_path).await?);
    let len = file.metadata().await.map_err(|e| crate::api::common::internal_err(&e))?.len();
    let file_name = std::path::Path::new(rel_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("download");
    // Stream it: a large file (a game world, a dump) must not be loaded into memory whole.
    // No more than the announced length, even when the file grows meanwhile (a live log).
    let body = tokio::io::AsyncReadExt::take(file, len);
    let stream = futures_util::stream::unfold(body, |mut f| async move {
        use tokio::io::AsyncReadExt;
        let mut buf = vec![0u8; 64 * 1024];
        match f.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                Some((Ok::<_, std::io::Error>(axum::body::Bytes::from(buf)), f))
            }
            Err(e) => Some((Err(e), f)),
        }
    });
    Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, len.to_string())
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{}\"", file_name.replace('"', "\\\"").replace(['\r', '\n'], "")),
        )
        .body(Body::from_stream(stream))
        .map_err(|e| crate::api::common::internal_err(&e))
}

/// Rename/move a file or folder confined within `root` and append an audit record.
pub(crate) async fn rename_in_root(
    state: &AppState,
    actor: &User,
    audit_project_id: Option<i64>,
    audit_target: &str,
    audit_action: &str,
    root: &std::path::Path,
    payload: FileRenamePayload,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    ensure_file_env_access(actor, &[&payload.old_path, &payload.new_path])?;
    let old_target = safe_join(root, &payload.old_path)?;
    let new_target = safe_join(root, &payload.new_path)?;
    if old_target == root || new_target == root {
        return Err((StatusCode::BAD_REQUEST, "Invalid path".into()));
    }
    if let Some(parent) = old_target.parent() {
        ensure_existing_within_root(root, parent).await?;
    }
    ensure_ancestor_within_root(root, &new_target).await?;
    if let Some(parent) = new_target.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    tokio::fs::rename(&old_target, &new_target)
        .await
        .map_err(|e| crate::api::common::internal_err(&e))?;
    log_audit_project(
        state,
        audit_project_id,
        &actor.username,
        audit_action,
        Some(audit_target),
        Some(&format!("Renamed '{}' to '{}'", payload.old_path, payload.new_path)),
    )
    .await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub(crate) async fn files_list_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Query(q): Query<FilesQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let (_actor, p) = get_authorized_project_any(&state, &headers, &["files", "files_write"], id).await?;
    if let Some(nid) = state
        .cluster
        .should_proxy_to_node(p.node_id)
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e))?
    {
        let res = state
            .cluster
            .call_node(
                nid,
                "files.list",
                serde_json::json!({ "project": &p, "path": &q.path }),
                std::time::Duration::from_secs(20),
            )
            .await?;
        return Ok(Json(res));
    }
    let root = service_root(&p)?;
    list_entries_in_root(&root, &q.path).await
}

/// Runs a file operation on the project's remote node, after the same path check as local access.
/// Returns `None` when the project lives on this node.
async fn proxy_file_op(
    state: &AppState,
    actor: &User,
    p: &Project,
    paths: &[&str],
    op: &str,
    params: serde_json::Value,
    timeout_secs: u64,
) -> Result<Option<serde_json::Value>, (StatusCode, String)> {
    let Some(nid) = state
        .cluster
        .should_proxy_to_node(p.node_id)
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e))?
    else {
        return Ok(None);
    };
    ensure_file_env_access(actor, paths)?;
    state
        .cluster
        .call_node(nid, op, params, std::time::Duration::from_secs(timeout_secs))
        .await
        .map(Some)
}

pub(crate) async fn files_read_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Query(q): Query<FilesQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let (actor, p) = get_authorized_project_any(&state, &headers, &["files", "files_write"], id).await?;
    if let Some(res) = proxy_file_op(
        &state,
        &actor,
        &p,
        &[&q.path],
        "files.read",
        serde_json::json!({ "project": &p, "path": &q.path }),
        20,
    )
    .await?
    {
        return Ok(Json(res));
    }
    let root = service_root(&p)?;
    read_file_in_root(&actor, &root, &q.path).await
}

pub(crate) async fn files_write_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Json(payload): Json<FileWritePayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let (actor, p) = get_authorized_project(&state, &headers, "files_write", id).await?;
    if let Some(res) = proxy_file_op(
        &state,
        &actor,
        &p,
        &[&payload.path],
        "files.write",
        serde_json::json!({ "project": &p, "path": &payload.path, "content": &payload.content }),
        20,
    )
    .await?
    {
        log_audit_project(
            &state,
            Some(id),
            &actor.username,
            "file.write",
            Some(&p.name),
            Some(&format!("Edited file '{}'", payload.path)),
        )
        .await;
        return Ok(Json(res));
    }
    let root = service_root(&p)?;
    write_file_in_root(&state, &actor, Some(id), &p.name, "file.write", &root, payload).await
}

pub(crate) async fn files_mkdir_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Json(payload): Json<FileMkdirPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let (actor, p) = get_authorized_project(&state, &headers, "files_write", id).await?;
    if let Some(res) = proxy_file_op(
        &state,
        &actor,
        &p,
        &[&payload.path],
        "files.mkdir",
        serde_json::json!({ "project": &p, "path": &payload.path }),
        20,
    )
    .await?
    {
        return Ok(Json(res));
    }
    let root = service_root(&p)?;
    mkdir_in_root(&actor, &root, payload).await
}

pub(crate) async fn files_delete_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Query(q): Query<FilesQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let (actor, p) = get_authorized_project(&state, &headers, "files_write", id).await?;
    if let Some(res) = proxy_file_op(
        &state,
        &actor,
        &p,
        &[&q.path],
        "files.delete",
        serde_json::json!({ "project": &p, "path": &q.path }),
        20,
    )
    .await?
    {
        log_audit_project(
            &state,
            Some(id),
            &actor.username,
            "file.delete",
            Some(&p.name),
            Some(&format!("Deleted '{}'", q.path)),
        )
        .await;
        return Ok(Json(res));
    }
    let root = service_root(&p)?;
    delete_in_root(&state, &actor, Some(id), &p.name, "file.delete", &root, &q.path).await
}

pub(crate) async fn files_upload_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Query(q): Query<FilesQuery>,
    mut multipart: Multipart,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let (actor, p) = get_authorized_project(&state, &headers, "files_write", id).await?;
    if let Some(nid) = state
        .cluster
        .should_proxy_to_node(p.node_id)
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e))?
    {
        ensure_file_env_access(&actor, &[&q.path])?;
        let mut files_payload = Vec::new();
        while let Ok(Some(field)) = multipart.next_field().await {
            let file_name = match field.file_name() {
                Some(name) if !name.trim().is_empty() => name.to_string(),
                _ => continue,
            };
            let normalized = file_name.replace('\\', "/");
            ensure_file_env_access(&actor, &[&normalized])?;
            let bytes = field
                .bytes()
                .await
                .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
            files_payload.push(serde_json::json!({
                "name": normalized,
                "contentBase64": base64::engine::general_purpose::STANDARD.encode(&bytes),
            }));
        }
        let count = files_payload.len();
        let res = state
            .cluster
            .call_node(
                nid,
                "files.upload",
                serde_json::json!({ "project": &p, "path": &q.path, "files": files_payload }),
                std::time::Duration::from_secs(60),
            )
            .await?;
        log_audit_project(
            &state,
            Some(id),
            &actor.username,
            "file.upload",
            Some(&p.name),
            Some(&format!("Uploaded {} file(s) into '{}'", count, q.path)),
        )
        .await;
        return Ok(Json(res));
    }
    let root = service_root(&p)?;
    upload_in_root(&state, &actor, Some(id), &p.name, "file.upload", &root, &q.path, multipart).await
}

pub(crate) async fn files_download_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Query(q): Query<FilesQuery>,
) -> Result<Response, (StatusCode, String)> {
    let (actor, p) = get_authorized_project_any(&state, &headers, &["files", "files_write"], id).await?;
    if let Some(res) = proxy_file_op(
        &state,
        &actor,
        &p,
        &[&q.path],
        "files.download",
        serde_json::json!({ "project": &p, "path": &q.path }),
        60,
    )
    .await?
    {
        let file_name = res["fileName"].as_str().unwrap_or("download");
        let b64 = res["contentBase64"].as_str().unwrap_or("");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| (StatusCode::BAD_GATEWAY, format!("Invalid file payload: {e}")))?;
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .header(
                header::CONTENT_DISPOSITION,
                format!(
                    "attachment; filename=\"{}\"",
                    file_name.replace('"', "\\\"").replace(['\r', '\n'], "")
                ),
            )
            .body(Body::from(bytes))
            .map_err(|e| crate::api::common::internal_err(&e));
    }
    let root = service_root(&p)?;
    download_in_root(&actor, &root, &q.path).await
}

pub(crate) async fn files_rename_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Json(payload): Json<FileRenamePayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let (actor, p) = get_authorized_project(&state, &headers, "files_write", id).await?;
    if let Some(res) = proxy_file_op(
        &state,
        &actor,
        &p,
        &[&payload.old_path, &payload.new_path],
        "files.rename",
        serde_json::json!({ "project": &p, "oldPath": &payload.old_path, "newPath": &payload.new_path }),
        20,
    )
    .await?
    {
        log_audit_project(
            &state,
            Some(id),
            &actor.username,
            "file.rename",
            Some(&p.name),
            Some(&format!("Renamed '{}' -> '{}'", payload.old_path, payload.new_path)),
        )
        .await;
        return Ok(Json(res));
    }
    let root = service_root(&p)?;
    rename_in_root(&state, &actor, Some(id), &p.name, "file.rename", &root, payload).await
}

#[cfg(test)]
mod tests {
    use super::{ensure_file_env_access, touches_dotenv_file};
    use crate::auth::User;

    fn make_user(powers: &[&str]) -> User {
        User::from_db(2, "dev".into(), false, false, 1_700_000_000)
            .with_grants(crate::auth::grants::Grants::fixture(powers, None))
    }

    #[test]
    fn test_dotenv_path_detection_and_env_power_guard() {
        assert!(touches_dotenv_file(".env"));
        assert!(touches_dotenv_file("sub/.env.production"));
        assert!(touches_dotenv_file("sub\\.ENV"));
        assert!(!touches_dotenv_file("src/config.env.example"));

        let file_only = make_user(&["files","files_write"]);
        assert!(ensure_file_env_access(&file_only, &["src/main.rs"]).is_ok());
        assert!(ensure_file_env_access(&file_only, &[".env"]).is_err());
        assert!(ensure_file_env_access(&file_only, &["config/.env.local"]).is_err());

        let with_env = make_user(&["files_write","env"]);
        assert!(ensure_file_env_access(&with_env, &[".env"]).is_ok());
    }

    /// A named pipe in an app's folder must be refused, not waited on.
    #[cfg(unix)]
    #[tokio::test]
    async fn named_pipe_is_refused_without_blocking() {
        let root = std::env::temp_dir().join(format!("webdep-fifo-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let pipe = std::ffi::CString::new(root.join("pipe").to_str().unwrap()).unwrap();
        // SAFETY: `pipe` is a valid NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(pipe.as_ptr(), 0o600) }, 0);
        let user = make_user(&["files"]);
        let read = tokio::time::timeout(std::time::Duration::from_secs(5), super::read_file_in_root(&user, &root, "pipe"));
        assert!(read.await.expect("must not block").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn read_through_symlink_to_dotenv_needs_env_power() {
        let root = std::env::temp_dir().join(format!("webdep-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join(".env"), "SECRET=1").unwrap();
        std::fs::write(root.join("readme.txt"), "hi").unwrap();
        std::os::unix::fs::symlink(".env", root.join("config")).unwrap();

        let file_only = make_user(&["files"]);
        let err = super::read_file_in_root(&file_only, &root, "config").await.unwrap_err();
        assert_eq!(err.0, axum::http::StatusCode::FORBIDDEN);
        assert!(super::download_in_root(&file_only, &root, "config").await.is_err());
        assert!(super::read_file_in_root(&file_only, &root, "readme.txt").await.is_ok());

        let with_env = make_user(&["files", "env"]);
        let ok = super::read_file_in_root(&with_env, &root, "config").await.unwrap();
        assert_eq!(ok.0["content"], "SECRET=1");
        let _ = std::fs::remove_dir_all(&root);
    }
}
