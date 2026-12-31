use sqlx::PgPool;
use std::collections::HashSet;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::pg_control::{self, ControlPgHandle, DEFAULT_CONTROL_PG_PORT};

pub type DbPool = PgPool;

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

/// Opens (or auto-bootstraps) the control-plane PostgreSQL database, runs SQL migrations
/// and startup hygiene.
pub async fn open_db(
    data_dir: &Path,
) -> Result<(DbPool, Option<ControlPgHandle>), Box<dyn std::error::Error + Send + Sync>> {
    tokio::fs::create_dir_all(data_dir).await?;

    let (pool, handle) = pg_control::ensure_control_pg_pool(data_dir).await?;

    ensure_project_deploy_dirs(&pool).await;
    purge_orphaned_project_data(&pool).await;

    Ok((pool, handle))
}

async fn ensure_project_deploy_dirs(pool: &DbPool) {
    if let Ok(dirs) = sqlx::query_scalar::<_, String>("SELECT deploy_dir FROM projects")
        .fetch_all(pool)
        .await
    {
        for dir in dirs {
            if !dir.trim().is_empty() {
                let _ = tokio::fs::create_dir_all(&dir).await;
            }
        }
    }
}

/// Most log lines kept for the panel itself, for one app, and for one deployment. Each has its own
/// share, so a busy app or a long build never pushes out the lines of the others.
pub struct LogLimits {
    pub panel: i64,
    pub app: i64,
    pub deployment: i64,
}

pub const LOG_LIMITS: LogLimits = LogLimits { panel: 20_000, app: 10_000, deployment: 10_000 };

/// Removes the oldest log lines past each limit.
pub async fn prune_old_logs(pool: &DbPool, limits: &LogLimits) {
    let _ = sqlx::query(
        "DELETE FROM logs WHERE project_id IS NULL AND deployment_id IS NULL AND id <=
             (SELECT id FROM logs WHERE project_id IS NULL AND deployment_id IS NULL ORDER BY id DESC OFFSET $1 LIMIT 1)",
    )
    .bind(limits.panel)
    .execute(pool)
    .await;
    let _ = sqlx::query(
        "DELETE FROM logs l USING (
             SELECT p.id AS project_id, (
                 SELECT id FROM logs WHERE project_id = p.id AND deployment_id IS NULL ORDER BY id DESC OFFSET $1 LIMIT 1
             ) AS last_id FROM projects p
         ) too_old
         WHERE l.project_id = too_old.project_id AND l.deployment_id IS NULL AND l.id <= too_old.last_id",
    )
    .bind(limits.app)
    .execute(pool)
    .await;
    // Deployments that ended a while ago get no more lines, so they were trimmed already.
    let _ = sqlx::query(
        "DELETE FROM logs l USING (
             SELECT d.id AS deployment_id, (
                 SELECT id FROM logs WHERE deployment_id = d.id ORDER BY id DESC OFFSET $1 LIMIT 1
             ) AS last_id FROM deployments d WHERE d.finished_at IS NULL OR d.finished_at > $2
         ) too_old
         WHERE l.deployment_id = too_old.deployment_id AND l.id <= too_old.last_id",
    )
    .bind(limits.deployment)
    .bind(now() - 3_600_000)
    .execute(pool)
    .await;
}

/// Clean expired sessions and any orphan references cleanly.
pub async fn purge_orphaned_project_data(pool: &DbPool) {
    let now_s = now() / 1000;
    let _ = sqlx::query("DELETE FROM sessions WHERE expires_at <= $1")
        .bind(now_s)
        .execute(pool)
        .await;
    let _ = sqlx::query(
        "DELETE FROM logs WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT id FROM projects)",
    )
    .execute(pool)
    .await;
    let _ = sqlx::query(
        "DELETE FROM logs WHERE deployment_id IS NOT NULL AND deployment_id NOT IN (SELECT id FROM deployments)",
    )
    .execute(pool)
    .await;
}

/// Global unified TCP port allocator across all platform workloads:
/// - Guarantees non-conflicting ports across websites, backend services/bots, and databases
/// - Protects reserved system, daemon & control-pg ports (22 SSH, 80 HTTP, 443 HTTPS, 4600 WebDep daemon, 5431 control-pg)
/// - Probes physical OS socket availability via TcpListener on 127.0.0.1
/// - Preserves running workload assignments across configuration updates
pub async fn allocate_global_unique_port(
    pool: &DbPool,
    requested: Option<u16>,
    default_start: u16,
    exclude_project_id: Option<i64>,
    exclude_database_id: Option<i64>,
) -> Result<u16, String> {
    if let (Some(id), Some(req)) = (exclude_project_id, requested) {
        if req > 0 {
            let current_port: Option<i32> = sqlx::query_scalar("SELECT port FROM projects WHERE id = $1")
                .bind(id)
                .fetch_optional(pool)
                .await
                .ok()
                .flatten()
                .flatten();
            if current_port == Some(req as i32) {
                return Ok(req);
            }
        }
    }

    if let (Some(id), Some(req)) = (exclude_database_id, requested) {
        if req > 0 {
            let current_port: Option<i32> = sqlx::query_scalar("SELECT port FROM databases WHERE id = $1")
                .bind(id)
                .fetch_optional(pool)
                .await
                .ok()
                .flatten();
            if current_port == Some(req as i32) {
                return Ok(req);
            }
        }
    }

    let mut used = HashSet::new();
    used.insert(22);
    used.insert(80);
    used.insert(443);
    used.insert(4600);
    used.insert(DEFAULT_CONTROL_PG_PORT);

    let proj_ports: Vec<i32> = match exclude_project_id {
        Some(id) => sqlx::query_scalar("SELECT port FROM projects WHERE port IS NOT NULL AND id != $1")
            .bind(id)
            .fetch_all(pool)
            .await
            .unwrap_or_default(),
        None => sqlx::query_scalar("SELECT port FROM projects WHERE port IS NOT NULL")
            .fetch_all(pool)
            .await
            .unwrap_or_default(),
    };
    for p in proj_ports {
        if let Ok(port) = u16::try_from(p) {
            used.insert(port);
        }
    }

    let db_ports: Vec<i32> = match exclude_database_id {
        Some(id) => sqlx::query_scalar("SELECT port FROM databases WHERE port IS NOT NULL AND id != $1")
            .bind(id)
            .fetch_all(pool)
            .await
            .unwrap_or_default(),
        None => sqlx::query_scalar("SELECT port FROM databases WHERE port IS NOT NULL")
            .fetch_all(pool)
            .await
            .unwrap_or_default(),
    };
    for p in db_ports {
        if let Ok(port) = u16::try_from(p) {
            used.insert(port);
        }
    }

    if let Some(req) = requested {
        if req > 0 && req < 65535 && !used.contains(&req) && crate::runtime::Runtime::is_port_free(req) {
            return Ok(req);
        }
    }

    let start = requested.filter(|&r| r > 0).unwrap_or(default_start).max(1024);
    for port in start..65535 {
        if used.contains(&port) {
            continue;
        }
        if crate::runtime::Runtime::is_port_free(port) {
            return Ok(port);
        }
    }

    for port in 1024..start {
        if used.contains(&port) {
            continue;
        }
        if crate::runtime::Runtime::is_port_free(port) {
            return Ok(port);
        }
    }

    Err("No free TCP ports available in range 1024-65535".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_pg_schema_and_settings_seeded() {
        let pool = crate::pg_control::test_db::isolated_pool().await;

        let min_free: String = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'min_free_mb'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(min_free, "500");

        let idx_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pg_indexes WHERE tablename = 'sessions' AND indexname = 'idx_sessions_last_active'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(idx_count, 1);

        pool.close().await;
    }

    #[tokio::test]
    async fn a_busy_app_never_pushes_out_the_logs_of_others() {
        let pool = crate::pg_control::test_db::isolated_pool().await;
        let mut apps = Vec::new();
        for slug in ["busy", "quiet"] {
            let id: i64 = sqlx::query_scalar(
                "INSERT INTO projects(name, slug, repo_url, deploy_dir, created_at, updated_at) VALUES($1, $1, 'local', $1, 1, 1) RETURNING id",
            )
            .bind(slug)
            .fetch_one(&pool)
            .await
            .unwrap();
            apps.push(id);
        }
        let deployment: i64 =
            sqlx::query_scalar("INSERT INTO deployments(project_id, kind, started_at) VALUES($1, 'deploy', 1) RETURNING id")
                .bind(apps[0])
                .fetch_one(&pool)
                .await
                .unwrap();
        for (project, dep, lines) in [(Some(apps[1]), None, 3), (None, None, 15), (Some(apps[0]), Some(deployment), 9), (Some(apps[0]), None, 50)] {
            sqlx::query("INSERT INTO logs(project_id, deployment_id, message, ts) SELECT $1, $2, 'line ' || n, n FROM generate_series(1, $3) n ORDER BY n")
                .bind(project)
                .bind(dep)
                .bind(lines)
                .execute(&pool)
                .await
                .unwrap();
        }
        prune_old_logs(&pool, &LogLimits { panel: 5, app: 10, deployment: 7 }).await;
        let kept: Vec<(Option<i64>, Option<i64>, i64, i64)> = sqlx::query_as(
            "SELECT project_id, deployment_id, COUNT(*), MIN(ts) FROM logs GROUP BY 1, 2 ORDER BY 1 NULLS FIRST, 2 NULLS FIRST",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            kept,
            [(None, None, 5, 11), (Some(apps[0]), None, 10, 41), (Some(apps[0]), Some(deployment), 7, 3), (Some(apps[1]), None, 3, 1)],
            "each keeps its own newest lines"
        );
        pool.close().await;
    }

    #[tokio::test]
    async fn test_zero_config_control_pg_lifecycle() {
        let temp_dir = std::env::temp_dir().join(format!("webdep-ctrlpg-{}", now()));
        std::fs::create_dir_all(&temp_dir).unwrap();

        let free_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let test_port = free_listener.local_addr().unwrap().port();
        drop(free_listener);

        let (pool, handle) = crate::pg_control::ensure_local_pg_with_port(&temp_dir, Some(test_port))
            .await
            .expect("zero-config local control-pg should initialize and boot");
        let handle = handle.expect("expected ControlPgHandle");
        pool.close().await;

        let (pool2, handle2) = crate::pg_control::ensure_local_pg_with_port(&temp_dir, Some(test_port))
            .await
            .expect("reconnecting to control-pg should succeed");
        pool2.close().await;
        if let Some(h) = handle2 {
            h.stop().await;
        } else {
            handle.stop().await;
        }

        std::fs::remove_dir_all(&temp_dir).ok();
    }
}
