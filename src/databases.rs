pub mod binaries;
pub mod dumps;
pub mod encryption;
pub mod engines;
pub mod resp;
pub mod security;
pub mod versions;

pub use binaries::*;
pub use engines::Engine;
pub use security::*;

use serde::{Deserialize, Serialize};
use sqlx::Row;
use futures_util::StreamExt;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::process::Command;
use tracing::{info, warn};

use crate::db::{now, DbPool};
use crate::logs::Logs;
use crate::vault::Vault;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedDatabase {
    pub id: i64,
    pub name: String,
    pub engine: String,
    pub db_name: String,
    pub db_user: String,
    pub db_password: Option<String>,
    pub port: u16,
    pub is_superuser: bool,
    pub access_mode: String,
    pub allowed_ips: String,
    pub domain: String,
    pub status: String,
    pub container_id: Option<String>,
    pub started_at: Option<i64>,
    pub data_dir: String,
    pub linked_project_id: Option<i64>,
    pub linked_project_name: Option<String>,
    pub node_id: Option<i64>,
    pub internal_url: String,
    pub external_url: String,
    pub psql_command: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct DatabaseOverviewSummary {
    pub id: i64,
    pub name: String,
    pub engine: String,
    pub port: u16,
    pub domain: String,
    pub status: String,
    pub container_id: Option<String>,
    pub data_dir: String,
    pub linked_project_id: Option<i64>,
    pub node_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateDatabaseInput {
    pub name: String,
    #[serde(default)]
    pub engine: Option<String>,
    #[serde(default, alias = "dbName", alias = "db_name")]
    pub db_name: String,
    #[serde(default, alias = "dbUser", alias = "db_user")]
    pub db_user: String,
    #[serde(default, alias = "dbPassword", alias = "db_password")]
    pub db_password: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default, alias = "isSuperuser", alias = "is_superuser")]
    pub is_superuser: Option<bool>,
    #[serde(default, alias = "accessMode", alias = "access_mode")]
    pub access_mode: Option<String>,
    #[serde(default, alias = "allowedIps", alias = "allowed_ips")]
    pub allowed_ips: Option<String>,
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(default, alias = "linkedProjectId", alias = "linked_project_id")]
    pub linked_project_id: Option<i64>,
    /// Limits chosen at creation; 0 or empty = no limit.
    #[serde(default)]
    pub limits: crate::app_limits::AppLimits,
}

pub fn encode_uri_userinfo_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub fn build_postgres_url(
    db_user: &str,
    raw_pass: &str,
    host: &str,
    port: u16,
    db_name: &str,
    encrypted: bool,
) -> String {
    let enc_user = encode_uri_userinfo_component(db_user);
    let enc_pass = encode_uri_userinfo_component(raw_pass);
    let enc_db = encode_uri_userinfo_component(db_name);
    if encrypted {
        format!(
            "postgresql://{}:{}@{}:{}/{}?sslmode=require",
            enc_user, enc_pass, host, port, enc_db
        )
    } else {
        format!(
            "postgresql://{}:{}@{}:{}/{}",
            enc_user, enc_pass, host, port, enc_db
        )
    }
}

pub struct Databases {
    db: DbPool,
    vault: Arc<Vault>,
    logs: Logs,
    base_dir: PathBuf,
    public_ip: String,
    /// Set once the cluster exists: databases on other nodes are run through it.
    cluster: std::sync::OnceLock<Arc<crate::cluster::ClusterManager>>,
    /// Databases that are being started, stopped or moved right now, and how often each was stopped.
    ops: Arc<Mutex<HashMap<i64, DbOps>>>,
}

#[derive(Default)]
struct DbOps {
    held: usize,
    stops: u64,
}

/// While it exists, a database that isn't running is not taken for a crashed one.
pub struct DbHold {
    ops: Arc<Mutex<HashMap<i64, DbOps>>>,
    id: i64,
}

impl Drop for DbHold {
    fn drop(&mut self) {
        if let Some(op) = self.ops.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&self.id) {
            op.held = op.held.saturating_sub(1);
        }
    }
}

/// What the crash watcher remembers about one database.
#[derive(Default)]
struct CrashWatch {
    /// Checks in a row that found it not running.
    missing: u32,
    /// Set while it is being brought back.
    next_try: Option<Instant>,
    tries: Vec<Instant>,
}

/// The crash watcher's memory, and the looks that are still under way.
#[derive(Default)]
struct Watcher {
    idle: HashMap<i64, CrashWatch>,
    busy: HashMap<i64, tokio::task::Id>,
    tasks: tokio::task::JoinSet<(i64, CrashWatch, bool)>,
}

impl Watcher {
    /// Takes back a finished look. Returns whether a status changed.
    fn finished(&mut self, done: Result<(i64, CrashWatch, bool), tokio::task::JoinError>) -> bool {
        let (id, seen, changed) = match done {
            Ok(result) => result,
            // It broke off: look at that database again from the start.
            Err(e) => {
                self.busy.retain(|_, task| *task != e.id());
                return true;
            }
        };
        self.busy.remove(&id);
        self.idle.insert(id, seen);
        changed
    }
}

/// Databases started at the same time after a restart.
const RESUME_AT_ONCE: usize = 4;
const WATCH_EVERY: Duration = Duration::from_secs(5);
/// Databases on other servers are asked every this many checks.
const REMOTE_CHECK_EVERY: u64 = 3;
/// Restarts within `RESTART_WINDOW` before the watcher gives up.
const RESTART_LIMIT: usize = 5;
const RESTART_WINDOW: Duration = Duration::from_secs(600);

struct RawDatabaseRow {
    id: i64,
    name: String,
    engine: String,
    db_name: String,
    db_user: String,
    enc_pass: String,
    port: u16,
    is_superuser: bool,
    access_mode: String,
    allowed_ips: String,
    status: String,
    container_id: Option<String>,
    data_dir: String,
    linked_project_id: Option<i64>,
    linked_project_name: Option<String>,
    domain: String,
    created_at: i64,
    updated_at: i64,
    started_at_db: Option<i64>,
    node_id: Option<i64>,
    /// Public address of the server it runs on, when known.
    node_ip: String,
    on_this_server: bool,
}

impl Databases {
    pub fn new(db: DbPool, vault: Arc<Vault>, logs: Logs, data_dir: &Path) -> Self {
        let raw_dir = data_dir.join("databases");
        let _ = std::fs::create_dir_all(&raw_dir);
        let abs_dir = std::fs::canonicalize(&raw_dir).unwrap_or(raw_dir);
        let clean_base = std::path::PathBuf::from(security::to_clean_path_str(&abs_dir));

        let public_ip = std::env::var("PUBLIC_IP")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "127.0.0.1".to_string());

        Self {
            db,
            vault,
            logs,
            base_dir: clean_base,
            public_ip,
            cluster: std::sync::OnceLock::new(),
            ops: Arc::default(),
        }
    }

    /// Where a database's data lives when it runs on this server.
    pub fn local_dir(&self, id: i64) -> PathBuf {
        self.base_dir.join(format!("db-{id}"))
    }

    pub fn attach_cluster(&self, cluster: Arc<crate::cluster::ClusterManager>) {
        let _ = self.cluster.set(cluster);
    }

    /// The worker node a database runs on, or `None` when it runs on this server.
    pub async fn remote_node(&self, node_id: Option<i64>) -> Option<(Arc<crate::cluster::ClusterManager>, i64)> {
        let cluster = self.cluster.get()?.clone();
        let nid = cluster.should_proxy_to_node(node_id).await.ok().flatten()?;
        Some((cluster, nid))
    }

    /// Runs one database action on a worker node.
    pub async fn call_remote(
        &self,
        cluster: &crate::cluster::ClusterManager,
        node_id: i64,
        op: &str,
        params: serde_json::Value,
        secs: u64,
    ) -> Result<serde_json::Value, String> {
        let must_encrypt = matches!(op, "db.start" | "db.resume") && params["spec"]["accessMode"].as_str().is_some_and(encryption::is_open);
        let stop = serde_json::json!({ "id": params["spec"]["id"], "port": params["spec"]["port"], "engine": params["spec"]["engine"] });
        let res = cluster
            .call_node(node_id, op, params, std::time::Duration::from_secs(secs))
            .await
            .map_err(|(_, msg)| msg)?;
        if must_encrypt && res["encrypted"].as_bool() != Some(true) {
            let _ = cluster.call_node(node_id, "db.stop", stop, std::time::Duration::from_secs(60)).await;
            return Err("that server runs an older WebDep that can't encrypt connections from outside. Update it, then start the database again".into());
        }
        Ok(res)
    }

    /// The certificate of a database others can reach, made when it is first needed. It stays the
    /// same afterwards, so programs that check it keep working.
    async fn certificate_for(&self, id: i64, access_mode: &str) -> Option<encryption::Certificate> {
        if !encryption::is_open(access_mode) {
            return None;
        }
        if let Some((cert, key)) = self.saved_certificate(id).await {
            if let Ok(key) = self.vault.decrypt(&key) {
                return Some(encryption::Certificate { cert, key });
            }
        }
        let made = encryption::Certificate::new(id)
            .and_then(|c| self.vault.encrypt(&c.key).map(|key| (c, key)).map_err(|e| e.to_string()));
        let (made, key) = match made {
            Ok(found) => found,
            Err(e) => {
                warn!("[DB #{id}] {e}");
                return None;
            }
        };
        sqlx::query("UPDATE databases SET tls_cert = $1, tls_key = $2 WHERE id = $3")
            .bind(&made.cert)
            .bind(key)
            .bind(id)
            .execute(&self.db)
            .await
            .ok()?;
        Some(made)
    }

    async fn saved_certificate(&self, id: i64) -> Option<(String, String)> {
        sqlx::query_as::<_, (String, String)>("SELECT tls_cert, tls_key FROM databases WHERE id = $1 AND tls_cert <> ''")
            .bind(id)
            .fetch_optional(&self.db)
            .await
            .ok()
            .flatten()
    }

    /// What a program outside needs to check that it talks to this database. Not a secret.
    pub async fn public_certificate(&self, id: i64) -> Option<String> {
        self.saved_certificate(id).await.map(|(cert, _)| cert)
    }

    /// What a worker node needs to start this database (it picks the folder itself).
    pub async fn engine_spec(&self, rec: &ManagedDatabase) -> EngineSpec {
        let limits = crate::app_limits::get(&self.db, crate::app_limits::Kind::Database, rec.id)
            .await
            .ok()
            .flatten()
            .unwrap_or_default();
        EngineSpec {
            id: rec.id,
            engine: rec.engine.clone(),
            port: rec.port,
            db_name: rec.db_name.clone(),
            db_user: rec.db_user.clone(),
            db_password: rec.db_password.clone().unwrap_or_default(),
            is_superuser: rec.is_superuser,
            access_mode: rec.access_mode.clone(),
            allowed_ips: rec.allowed_ips.clone(),
            db_dir: PathBuf::new(),
            cpu: limits.cpu,
            memory_mb: limits.memory_mb,
            tls: self.certificate_for(rec.id, &rec.access_mode).await,
        }
    }

    /// Where tools on this server reach a database: loopback, or the node's mesh address.
    pub async fn connect_host(&self, rec: &ManagedDatabase) -> Result<String, String> {
        let Some((cluster, nid)) = self.remote_node(rec.node_id).await else {
            return Ok("127.0.0.1".to_string());
        };
        let node = cluster.get_node(nid).await?.ok_or_else(|| format!("Node #{nid} not found"))?;
        if node.mesh_ip.trim().is_empty() {
            return Err(format!("Node '{}' has no mesh address yet, so its databases can't be reached from here.", node.name));
        }
        let address = node.mesh_ip.trim().to_string();
        crate::cluster::private_link::require_mesh(&address, &node.name)?;
        Ok(address)
    }

    async fn mark_running(&self, id: i64, container_id: &str) -> Result<(), String> {
        sqlx::query("UPDATE databases SET status = 'running', container_id = $1, started_at = $2, updated_at = $3 WHERE id = $4")
            .bind(container_id)
            .bind(now())
            .bind(now())
            .bind(id)
            .execute(&self.db)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    async fn mark_stopped(&self, id: i64) -> Result<(), String> {
        sqlx::query("UPDATE databases SET status = 'stopped', started_at = NULL, updated_at = $1 WHERE id = $2")
            .bind(now())
            .bind(id)
            .execute(&self.db)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn read_raw_row(r: &sqlx::postgres::PgRow) -> Result<RawDatabaseRow, sqlx::Error> {
        Ok(RawDatabaseRow {
            id: r.try_get(0)?,
            name: r.try_get(1)?,
            engine: r.try_get(2)?,
            db_name: r.try_get(3)?,
            db_user: r.try_get(4)?,
            enc_pass: r.try_get(5)?,
            port: r.try_get::<i32, _>(6)? as u16,
            is_superuser: r.try_get(7)?,
            access_mode: r.try_get(8)?,
            allowed_ips: r.try_get(9)?,
            status: r.try_get(10)?,
            container_id: r.try_get(11)?,
            data_dir: r.try_get(12)?,
            linked_project_id: r.try_get(13)?,
            linked_project_name: r.try_get(14)?,
            domain: r.try_get::<Option<String>, _>(15)?.unwrap_or_default(),
            created_at: r.try_get(16)?,
            updated_at: r.try_get(17)?,
            started_at_db: r.try_get(18)?,
            node_id: r.try_get(19)?,
            node_ip: r.try_get::<Option<String>, _>(20)?.unwrap_or_default(),
            on_this_server: r.try_get::<Option<bool>, _>(21)?.unwrap_or(true),
        })
    }

    fn hydrate_row(&self, row: RawDatabaseRow, include_secrets: bool) -> ManagedDatabase {
        let started_at = if row.status == "running" {
            let pg_data = Path::new(&row.data_dir).join("data");
            row.started_at_db
                .or_else(|| read_pg_started_at(&pg_data))
                .or(Some(row.updated_at))
        } else {
            None
        };

        // The address outsiders use: the domain, else the server it runs on. PUBLIC_IP speaks for
        // this server only.
        let node_ip = row.node_ip.trim();
        let host = if !row.domain.trim().is_empty() {
            row.domain.trim()
        } else if node_ip.is_empty() || (row.on_this_server && self.public_ip != "127.0.0.1") {
            &self.public_ip
        } else {
            node_ip
        };
        let engine = Engine::from_db(&row.engine);
        let (db_password, internal_url, external_url) = if include_secrets {
            let raw_pass = self.vault.decrypt(&row.enc_pass).unwrap_or(row.enc_pass);
            let internal_url = engines::build_url(engine, &row.db_user, &raw_pass, "127.0.0.1", row.port, &row.db_name, false);
            let external_url = engines::build_url(engine, &row.db_user, &raw_pass, host, row.port, &row.db_name, encryption::is_open(&row.access_mode));
            (Some(raw_pass), internal_url, external_url)
        } else {
            (None, String::new(), String::new())
        };
        let client_host = if row.access_mode == "local" && row.domain.trim().is_empty() { "127.0.0.1" } else { host };
        let psql_command = engines::client_command(engine, client_host, row.port, &row.db_user, &row.db_name, encryption::is_open(&row.access_mode));

        ManagedDatabase {
            id: row.id,
            name: row.name,
            engine: row.engine,
            db_name: row.db_name,
            db_user: row.db_user,
            db_password,
            port: row.port,
            is_superuser: row.is_superuser,
            access_mode: row.access_mode,
            allowed_ips: row.allowed_ips,
            domain: row.domain,
            status: row.status,
            container_id: row.container_id,
            started_at,
            data_dir: row.data_dir,
            linked_project_id: row.linked_project_id,
            linked_project_name: row.linked_project_name,
            node_id: row.node_id,
            internal_url,
            external_url,
            psql_command,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }

    pub async fn list_with_secrets(&self, include_secrets: bool) -> Result<Vec<ManagedDatabase>, String> {
        self.query_databases(None, include_secrets).await
    }

    pub async fn list_overview_summaries(&self) -> Result<Vec<DatabaseOverviewSummary>, String> {
        let rows = sqlx::query(
            "SELECT d.id, d.name, d.port, d.domain, d.status, d.container_id, d.data_dir, d.linked_project_id, d.node_id, d.engine \
             FROM databases d ORDER BY d.id DESC",
        )
        .fetch_all(&self.db)
        .await
        .map_err(|e| e.to_string())?;

        rows.into_iter()
            .map(|r| {
                Ok(DatabaseOverviewSummary {
                    id: r.try_get(0).map_err(|e| e.to_string())?,
                    name: r.try_get(1).map_err(|e| e.to_string())?,
                    port: r.try_get::<i32, _>(2).map_err(|e| e.to_string())? as u16,
                    domain: r.try_get::<Option<String>, _>(3).map_err(|e| e.to_string())?.unwrap_or_default(),
                    status: r.try_get(4).map_err(|e| e.to_string())?,
                    container_id: r.try_get(5).map_err(|e| e.to_string())?,
                    data_dir: r.try_get(6).map_err(|e| e.to_string())?,
                    linked_project_id: r.try_get(7).map_err(|e| e.to_string())?,
                    node_id: r.try_get(8).map_err(|e| e.to_string())?,
                    engine: r.try_get(9).map_err(|e| e.to_string())?,
                })
            })
            .collect()
    }

    pub async fn get(&self, id: i64) -> Result<Option<ManagedDatabase>, String> {
        Ok(self.query_databases(Some(id), true).await?.into_iter().next())
    }

    async fn query_databases(
        &self,
        filter_id: Option<i64>,
        include_secrets: bool,
    ) -> Result<Vec<ManagedDatabase>, String> {
        let base_sql = "SELECT d.id, d.name, d.engine, d.db_name, d.db_user, d.db_password, d.port, \
                               d.is_superuser, d.access_mode, d.allowed_ips, d.status, d.container_id, \
                               d.data_dir, d.linked_project_id, p.name, d.domain, d.created_at, d.updated_at, \
                               d.started_at, d.node_id, n.public_ip, n.is_local \
                        FROM databases d \
                        LEFT JOIN projects p ON p.id = d.linked_project_id \
                        LEFT JOIN nodes n ON n.id = COALESCE(d.node_id, (SELECT id FROM nodes WHERE is_local ORDER BY id LIMIT 1))";

        let rows = if let Some(id) = filter_id {
            sqlx::query(&format!("{} WHERE d.id = $1 LIMIT 1", base_sql))
                .bind(id)
                .fetch_all(&self.db)
                .await
        } else {
            sqlx::query(&format!("{} ORDER BY d.id DESC", base_sql))
                .fetch_all(&self.db)
                .await
        }
        .map_err(|e| e.to_string())?;

        let raw_rows: Vec<RawDatabaseRow> = rows
            .iter()
            .filter_map(|r| Self::read_raw_row(r).ok())
            .collect();

        Ok(raw_rows
            .into_iter()
            .map(|r| self.hydrate_row(r, include_secrets))
            .collect())
    }

    pub async fn get_logs(&self, id: i64) -> Result<String, String> {
        let db_rec = self.get(id).await?.ok_or_else(|| "Database not found".to_string())?;
        if let Some((cluster, nid)) = self.remote_node(db_rec.node_id).await {
            let res = self.call_remote(&cluster, nid, "db.logs", serde_json::json!({ "id": id, "engine": db_rec.engine }), 20).await?;
            let text = res["logs"].as_str().unwrap_or("").trim().to_string();
            return Ok(if text.is_empty() { format!("{} engine for '{}' is running on port {}. No errors or warnings recorded.", Engine::from_db(&db_rec.engine).label(), db_rec.name, db_rec.port) } else { text });
        }
        let engine = Engine::from_db(&db_rec.engine);
        let db_dir = PathBuf::from(&db_rec.data_dir);
        let log_file = db_dir.join(engine.log_file());
        if log_file.is_file() {
            match tokio::fs::read_to_string(&log_file).await {
                Ok(content) => {
                    let trimmed = content.trim();
                    if trimmed.is_empty() {
                        Ok(format!("{} engine for '{}' is running on port {}. No errors or warnings recorded.", engine.label(), db_rec.name, db_rec.port))
                    } else {
                        let lines: Vec<&str> = trimmed.lines().collect();
                        if lines.len() > 300 {
                            Ok(lines[lines.len() - 300..].join("\n"))
                        } else {
                            Ok(trimmed.to_string())
                        }
                    }
                }
                Err(e) => Ok(format!("Failed to read log file: {}", e)),
            }
        } else {
            Ok(format!("No log file exists yet for database #{} ({})", id, db_rec.name))
        }
    }

    pub async fn create(&self, input: CreateDatabaseInput) -> Result<ManagedDatabase, String> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err("Database display name is required".to_string());
        }
        input.limits.validate()?;
        let engine = Engine::parse(input.engine.as_deref().unwrap_or(""))?;
        let (db_name, db_user, db_password) = validate_credentials(engine, &input.db_name, &input.db_user, &input.db_password)?;
        let (db_name, db_user, db_password) = (db_name.as_str(), db_user.as_str(), db_password.as_str());
        let security::DatabaseAccess { mode: access_mode, allowed_ips, domain } = security::DatabaseAccess::parse(
            input.access_mode.as_deref().unwrap_or(""),
            input.allowed_ips.as_deref().unwrap_or(""),
            input.domain.as_deref().unwrap_or(""),
        )?;
        let is_superuser = input.is_superuser.unwrap_or(false);

        // Nodes with a port range hand out their lowest open free port; others use the
        // cluster-wide unique allocation starting at the engine's usual port.
        // New databases are created on the local Core node.
        let local_node: Option<i64> = sqlx::query_scalar("SELECT id FROM nodes WHERE is_local ORDER BY id LIMIT 1")
            .fetch_optional(&self.db)
            .await
            .ok()
            .flatten();
        let first_port = engine.default_port();
        let port = match local_node {
            Some(nid) if crate::cluster::ports::has_pool(&self.db, nid).await => match input.port.filter(|p| *p > 0) {
                Some(req) => {
                    crate::cluster::ports::check_new(&self.db, nid, req).await?;
                    req
                }
                None => crate::cluster::ports::suggest_port(&self.db, nid, first_port).await?.port,
            },
            Some(nid) if input.port.filter(|p| *p > 0).is_none() => crate::cluster::ports::suggest_port(&self.db, nid, first_port).await?.port,
            _ => crate::db::allocate_global_unique_port(&self.db, input.port, first_port, None, None).await?,
        };
        let engine_id = engine.id().to_string();

        let enc_password = self
            .vault
            .encrypt(db_password)
            .map_err(|e| format!("Vault encryption error: {}", e))?;

        let ts = now();
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO databases(name, engine, db_name, db_user, db_password, port, is_superuser, access_mode, allowed_ips, domain, status, data_dir, linked_project_id, created_at, updated_at) \
             VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'stopped', '', $11, $12, $13) RETURNING id",
        )
        .bind(name)
        .bind(&engine_id)
        .bind(db_name)
        .bind(db_user)
        .bind(&enc_password)
        .bind(port as i32)
        .bind(is_superuser)
        .bind(&access_mode)
        .bind(&allowed_ips)
        .bind(&domain)
        .bind(input.linked_project_id)
        .bind(ts)
        .bind(ts)
        .fetch_one(&self.db)
        .await
        .map_err(|e| e.to_string())?;

        let _ = crate::app_limits::set(&self.db, crate::app_limits::Kind::Database, id, &input.limits).await;

        let db_dir = self.base_dir.join(format!("db-{}", id));
        let data_dir_str = db_dir.to_string_lossy().to_string();
        let _ = tokio::fs::create_dir_all(&db_dir).await;

        let _ = sqlx::query("UPDATE databases SET data_dir = $1 WHERE id = $2")
            .bind(&data_dir_str)
            .bind(id)
            .execute(&self.db)
            .await;

        // Apply network firewall rules (UFW/iptables)
        Self::sync_firewall_rules(port, &access_mode, &allowed_ips).await;

        // Initialize and start process container
        match self
            .init_and_start(
                id,
                &engine_id,
                port,
                db_name,
                db_user,
                db_password,
                is_superuser,
                &access_mode,
                &allowed_ips,
                &db_dir,
            )
            .await
        {
            Ok(cid) => {
                let started_ts = read_pg_started_at(&db_dir.join("data")).unwrap_or_else(now);
                let _ = sqlx::query(
                    "UPDATE databases SET status = 'running', container_id = $1, started_at = $2, updated_at = $3 WHERE id = $4",
                )
                .bind(cid)
                .bind(started_ts)
                .bind(now())
                .bind(id)
                .execute(&self.db)
                .await;
            }
            Err(err) => {
                warn!("Database process container start failed: {}", err);
                let _ = sqlx::query(
                    "UPDATE databases SET status = 'error', updated_at = $1 WHERE id = $2",
                )
                .bind(now())
                .bind(id)
                .execute(&self.db)
                .await;
                return Err(err);
            }
        }

        self.get(id)
            .await?
            .ok_or_else(|| "Failed to retrieve created database".to_string())
    }

    /// Keeps the crash watcher away from a database until the returned value is dropped.
    pub fn hold(&self, id: i64) -> DbHold {
        self.ops.lock().unwrap_or_else(|e| e.into_inner()).entry(id).or_default().held += 1;
        DbHold { ops: self.ops.clone(), id }
    }

    fn hold_if_free(&self, id: i64) -> Option<DbHold> {
        let mut ops = self.ops.lock().unwrap_or_else(|e| e.into_inner());
        let op = ops.entry(id).or_default();
        if op.held > 0 {
            return None;
        }
        op.held = 1;
        Some(DbHold { ops: self.ops.clone(), id })
    }

    fn stops(&self, id: i64) -> u64 {
        self.ops.lock().unwrap_or_else(|e| e.into_inner()).get(&id).map_or(0, |op| op.stops)
    }

    pub async fn start(&self, id: i64) -> Result<(), String> {
        let _hold = self.hold(id);
        let db_rec = self.get(id).await?.ok_or_else(|| "Database not found".to_string())?;
        if let Some((cluster, nid)) = self.remote_node(db_rec.node_id).await {
            let spec = self.engine_spec(&db_rec).await;
            let res = self.call_remote(&cluster, nid, "db.start", serde_json::json!({ "spec": spec }), 180).await?;
            let cid = res["containerId"].as_str().unwrap_or("remote").to_string();
            return self.mark_running(id, &cid).await;
        }
        let password = db_rec.db_password.unwrap_or_default();
        let db_dir = PathBuf::from(&db_rec.data_dir);

        Self::sync_firewall_rules(db_rec.port, &db_rec.access_mode, &db_rec.allowed_ips).await;

        // Quick check: if the server is already running and accepting TCP connections, update status immediately!
        let mut own_pid = read_pg_pid(&db_dir.join("data")).filter(|p| is_process_alive(*p));
        if own_pid.is_some() && encryption::is_open(&db_rec.access_mode) && !encryption::is_running_encrypted(&db_dir) {
            // Started by a version that didn't encrypt connections from outside.
            stop_engine(&db_rec.engine, &db_dir, db_rec.port).await;
            own_pid = None;
        }
        if own_pid.is_some() && tokio::net::TcpStream::connect(format!("127.0.0.1:{}", db_rec.port)).await.is_ok() {
            let pid = own_pid.unwrap_or_else(std::process::id);
            let started_ts = db_rec
                .started_at
                .or_else(|| read_pg_started_at(&db_dir.join("data")))
                .unwrap_or_else(now);
            sqlx::query(
                "UPDATE databases SET status = 'running', container_id = $1, started_at = $2, updated_at = $3 WHERE id = $4",
            )
            .bind(format!("pid-{}", pid))
            .bind(started_ts)
            .bind(now())
            .bind(id)
            .execute(&self.db)
            .await
            .map_err(|e| e.to_string())?;
            return Ok(());
        }

        let cid = self
            .init_and_start(
                id,
                &db_rec.engine,
                db_rec.port,
                &db_rec.db_name,
                &db_rec.db_user,
                &password,
                db_rec.is_superuser,
                &db_rec.access_mode,
                &db_rec.allowed_ips,
                &db_dir,
            )
            .await?;

        let started_ts = read_pg_started_at(&db_dir.join("data")).unwrap_or_else(now);
        sqlx::query(
            "UPDATE databases SET status = 'running', container_id = $1, started_at = $2, updated_at = $3 WHERE id = $4",
        )
        .bind(cid)
        .bind(started_ts)
        .bind(now())
        .bind(id)
        .execute(&self.db)
        .await
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// After the panel starts: starts this server's databases that should be running but aren't,
    /// such as after a reboot. Returns how many statuses may have changed.
    pub async fn resume_after_restart(&self, local_node_ids: &[i64]) -> usize {
        encryption::reopen_doors(&self.base_dir).await;
        let list = self.query_databases(None, false).await.unwrap_or_default();
        let mine = list.into_iter().filter(|d| d.status == "running" && d.node_id.is_none_or(|n| local_node_ids.contains(&n)));
        // Several at once, so a large one that recovers slowly doesn't keep the others offline.
        let results = futures_util::stream::iter(mine).map(|rec| async move {
            let db_dir = PathBuf::from(&rec.data_dir);
            let unencrypted = encryption::is_open(&rec.access_mode) && !encryption::is_running_encrypted(&db_dir);
            if !unencrypted && engine_pid(&rec.engine, &db_dir, rec.port).await.is_some() {
                return false;
            }
            // Starting without data would create an empty database in its place, for example while
            // the disk that holds it isn't mounted.
            let result = if has_data(&rec.engine, &db_dir) {
                self.start(rec.id).await
            } else {
                Err(format!("its data was not found in {}", db_dir.display()))
            };
            let (level, msg) = match result {
                Ok(()) => ("info", format!("Started database '{}' again after the panel started", rec.name)),
                // Someone may have started it from the page meanwhile.
                Err(_) if engine_pid(&rec.engine, &db_dir, rec.port).await.is_some() => return true,
                Err(e) => {
                    let _ = sqlx::query("UPDATE databases SET status = 'error', updated_at = $1 WHERE id = $2 AND status = 'running'")
                        .bind(now())
                        .bind(rec.id)
                        .execute(&self.db)
                        .await;
                    ("error", format!("Could not start database '{}' after the panel started: {e}", rec.name))
                }
            };
            self.logs.add(None, None, "database", level, &msg);
            true
        });
        results.buffer_unordered(RESUME_AT_ONCE).filter(|started| std::future::ready(*started)).count().await
    }

    /// Starts a database that should be running, never creating a new empty one. `None` when someone
    /// is working on it, or stopped it meanwhile.
    async fn bring_back(&self, id: i64) -> Option<Result<(), String>> {
        let _hold = self.hold_if_free(id)?;
        let stops = self.stops(id);
        let rec = self.get(id).await.ok()??;
        if !matches!(rec.status.as_str(), "running" | "error") {
            return None;
        }
        let result = if let Some((cluster, nid)) = self.remote_node(rec.node_id).await {
            let spec = self.engine_spec(&rec).await;
            match self.call_remote(&cluster, nid, "db.resume", serde_json::json!({ "spec": spec }), 180).await {
                Ok(res) if self.stops(id) == stops => self.mark_running(id, res["containerId"].as_str().unwrap_or("remote")).await,
                Ok(_) => Ok(()),
                Err(e) => Err(e),
            }
        } else if has_data(&rec.engine, Path::new(&rec.data_dir)) {
            self.start(id).await
        } else {
            Err(format!("its data was not found in {}", rec.data_dir))
        };
        if self.stops(id) != stops {
            // Stopped by someone while it was starting: their wish counts.
            let _ = self.stop(id).await;
            return None;
        }
        Some(result)
    }

    async fn mark_crashed(&self, id: i64) {
        let _ = sqlx::query("UPDATE databases SET status = 'error', updated_at = $1 WHERE id = $2 AND status = 'running'")
            .bind(now())
            .bind(id)
            .execute(&self.db)
            .await;
    }

    /// After another server connected again: starts its databases that should be running but aren't,
    /// such as after a reboot. The server skips the ones that kept running.
    pub async fn resume_on_node(&self, node_id: i64) {
        let list = self.query_databases(None, false).await.unwrap_or_default();
        let theirs = list.into_iter().filter(|d| d.status == "running" && d.node_id == Some(node_id));
        futures_util::stream::iter(theirs).for_each_concurrent(RESUME_AT_ONCE, |rec| async move {
            let Some((cluster, nid)) = self.remote_node(rec.node_id).await else { return };
            let status = serde_json::json!({ "id": rec.id, "port": rec.port, "engine": rec.engine });
            match self.call_remote(&cluster, nid, "db.status", status, 20).await {
                Ok(res) if res["running"].as_bool() == Some(false) => {}
                // It started before connections from outside were encrypted. A server too old to do
                // that is left alone: it would only lose the database.
                Ok(res) if encryption::is_open(&rec.access_mode) && res["encrypted"].as_bool() == Some(false) => {}
                _ => return,
            }
            match self.bring_back(rec.id).await {
                Some(Ok(())) => self.logs.add(
                    None,
                    None,
                    "database",
                    "info",
                    &format!("Started database '{}' again after its server came back", rec.name),
                ),
                Some(Err(e)) => {
                    self.mark_crashed(rec.id).await;
                    let msg = format!("Could not start database '{}' after its server came back: {e}", rec.name);
                    self.logs.add(None, None, "database", "error", &msg);
                }
                None => {}
            }
        })
        .await;
    }

    /// Whether the server process of a database is gone. `None` when that can't be told right now.
    async fn is_gone(&self, rec: &ManagedDatabase) -> Option<bool> {
        let Some((cluster, nid)) = self.remote_node(rec.node_id).await else {
            let pid = read_pg_pid(&Path::new(&rec.data_dir).join("data"));
            return Some(!pid.is_some_and(is_process_alive));
        };
        let params = serde_json::json!({ "id": rec.id, "port": rec.port, "engine": rec.engine });
        let res = self.call_remote(&cluster, nid, "db.status", params, 10).await.ok()?;
        res["running"].as_bool().map(|running| !running)
    }

    /// Starts one look at every database, each on its own: a slow one never delays the others. Those
    /// still being looked at (or restarted) from before are left out.
    async fn check_for_crashes(self: &Arc<Self>, watch: &mut Watcher, include_remote: bool) {
        let list = self.query_databases(None, false).await.unwrap_or_default();
        watch.idle.retain(|id, _| list.iter().any(|d| d.id == *id));
        for rec in list {
            if !watch.busy.contains_key(&rec.id) {
                let mut seen = watch.idle.remove(&rec.id).unwrap_or_default();
                let databases = self.clone();
                let id = rec.id;
                let task = watch.tasks.spawn(async move {
                    let changed = databases.check_one(&rec, &mut seen, include_remote).await;
                    (id, seen, changed)
                });
                watch.busy.insert(id, task.id());
            }
        }
    }

    /// Looks at one database and restarts it when it crashed. Returns whether its status changed.
    async fn check_one(&self, rec: &ManagedDatabase, watch: &mut CrashWatch, include_remote: bool) -> bool {
        let mut changed = false;
        if rec.status == "running" {
            watch.next_try = None;
            if !include_remote && self.remote_node(rec.node_id).await.is_some() {
                return false;
            }
            let held = self.ops.lock().unwrap_or_else(|e| e.into_inner()).get(&rec.id).is_some_and(|op| op.held > 0);
            if held || self.is_gone(rec).await != Some(true) {
                watch.missing = 0;
                return false;
            }
            // Seen twice, so a restart that is just under way isn't taken for a crash.
            watch.missing += 1;
            if watch.missing < 2 {
                return false;
            }
            watch.missing = 0;
            watch.next_try = Some(Instant::now());
            self.mark_crashed(rec.id).await;
            changed = true;
            self.logs.add(None, None, "database", "warn", &format!("Database '{}' stopped unexpectedly", rec.name));
        } else if rec.status != "error" {
            watch.next_try = None;
        }
        if watch.next_try.is_none_or(|at| at > Instant::now()) {
            return changed;
        }
        watch.tries.retain(|t| t.elapsed() < RESTART_WINDOW);
        if watch.tries.len() >= RESTART_LIMIT {
            watch.next_try = None;
            let msg = format!(
                "Not restarting database '{}': {RESTART_LIMIT} restarts in {} minutes didn't help. Fix the cause, then start it again.",
                rec.name,
                RESTART_WINDOW.as_secs() / 60
            );
            self.logs.add(None, None, "database", "error", &msg);
            return changed;
        }
        watch.tries.push(Instant::now());
        let attempt = watch.tries.len();
        match self.bring_back(rec.id).await {
            Some(Ok(())) => {
                watch.next_try = None;
                let msg = format!("Database '{}' was restarted (attempt {attempt}/{RESTART_LIMIT})", rec.name);
                self.logs.add(None, None, "database", "info", &msg);
            }
            Some(Err(e)) => {
                watch.next_try = Some(Instant::now() + Duration::from_secs(2u64.pow(attempt as u32).min(60)));
                let msg = format!("Could not restart database '{}' (attempt {attempt}/{RESTART_LIMIT}): {e}", rec.name);
                self.logs.add(None, None, "database", "warn", &msg);
            }
            None => watch.next_try = None,
        }
        true
    }

    /// Keeps noticing databases that stopped by themselves and starts them again.
    pub fn watch_for_crashes(self: &Arc<Self>, cache: Arc<crate::cache::AppCache>) {
        let databases = self.clone();
        tokio::spawn(async move {
            let mut watch = Watcher::default();
            let mut tick = tokio::time::interval(WATCH_EVERY);
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            let mut round = 0u64;
            loop {
                tokio::select! {
                    _ = tick.tick() => {
                        round += 1;
                        databases.check_for_crashes(&mut watch, round.is_multiple_of(REMOTE_CHECK_EVERY)).await;
                    }
                    Some(done) = watch.tasks.join_next(), if !watch.tasks.is_empty() => {
                        if watch.finished(done) {
                            cache.invalidate_all();
                        }
                    }
                }
            }
        });
    }

    pub async fn stop(&self, id: i64) -> Result<(), String> {
        let _hold = self.hold(id);
        self.ops.lock().unwrap_or_else(|e| e.into_inner()).entry(id).or_default().stops += 1;
        let db_rec = self.get(id).await?.ok_or_else(|| "Database not found".to_string())?;
        if let Some((cluster, nid)) = self.remote_node(db_rec.node_id).await {
            self.call_remote(&cluster, nid, "db.stop", serde_json::json!({ "id": id, "port": db_rec.port, "engine": db_rec.engine }), 60).await?;
            return self.mark_stopped(id).await;
        }
        stop_engine(&db_rec.engine, &PathBuf::from(&db_rec.data_dir), db_rec.port).await;

        sqlx::query("UPDATE databases SET status = 'stopped', started_at = NULL, updated_at = $1 WHERE id = $2")
            .bind(now())
            .bind(id)
            .execute(&self.db)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub async fn restart(&self, id: i64) -> Result<(), String> {
        self.stop(id).await?;
        tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;
        self.start(id).await
    }

    /// Moves a database to another port: a running one is stopped, its firewall rules follow the
    /// port, and it is started again on the new one.
    pub async fn set_port(&self, id: i64, port: u16) -> Result<(), String> {
        let _hold = self.hold(id);
        let rec = self.get(id).await?.ok_or_else(|| "Database not found".to_string())?;
        if rec.port == port {
            return Ok(());
        }
        let was_running = rec.status == "running";
        if was_running {
            self.stop(id).await?;
        }
        let remote = self.remote_node(rec.node_id).await;
        if let Some((cluster, nid)) = &remote {
            let params = serde_json::json!({ "id": id, "port": rec.port, "allowedIps": rec.allowed_ips, "removeFirewall": true, "engine": rec.engine });
            let _ = self.call_remote(cluster, *nid, "db.stop", params, 60).await;
        } else {
            Self::remove_firewall_rules(rec.port, &rec.allowed_ips).await;
        }
        sqlx::query("UPDATE databases SET port = $1, updated_at = $2 WHERE id = $3")
            .bind(i32::from(port))
            .bind(now())
            .bind(id)
            .execute(&self.db)
            .await
            .map_err(|e| e.to_string())?;
        if remote.is_none() {
            Self::sync_firewall_rules(port, &rec.access_mode, &rec.allowed_ips).await;
        }
        if was_running {
            self.start(id).await?;
        }
        Ok(())
    }

    /// Changes who can reach a database, and its domain. A new domain alone needs no restart; new
    /// access rules are applied with one, which also ends connections that are no longer allowed.
    /// If the database doesn't start with the new rules, it goes back to the old ones.
    /// Returns whether it was restarted.
    pub async fn set_access(&self, id: i64, access: &security::DatabaseAccess) -> Result<bool, String> {
        let _hold = self.hold_if_free(id).ok_or("The database is busy with something else. Try again in a moment.")?;
        let rec = self.get(id).await?.ok_or_else(|| "Database not found".to_string())?;
        if rec.access_mode == access.mode && rec.allowed_ips == access.allowed_ips {
            self.save_access(id, access).await?;
            return Ok(false);
        }
        let was_running = rec.status == "running";
        if was_running {
            self.stop(id).await?;
        }
        let old = security::DatabaseAccess { mode: rec.access_mode.clone(), allowed_ips: rec.allowed_ips.clone(), domain: rec.domain.clone() };
        let changed = match self.replace_access_rules(&rec, &rec.allowed_ips, access).await {
            Ok(()) if was_running => self.start(id).await,
            other => other,
        };
        if let Err(e) = changed {
            let _ = self.save_access(id, &old).await;
            let back = match self.replace_access_rules(&rec, &access.allowed_ips, &old).await {
                Ok(()) if was_running => self.start(id).await,
                other => other,
            };
            return Err(match back {
                Ok(()) => format!("The access was not changed: {e}"),
                Err(again) => format!("The access was not changed: {e}. The database is stopped and did not start again: {again}"),
            });
        }
        Ok(was_running)
    }

    /// Takes away the firewall rules of a stopped database, saves the new access and, on this
    /// server, adds the new rules. Another server adds them when it starts the database.
    async fn replace_access_rules(&self, rec: &ManagedDatabase, old_ips: &str, access: &security::DatabaseAccess) -> Result<(), String> {
        if let Some((cluster, nid)) = self.remote_node(rec.node_id).await {
            let params = serde_json::json!({ "id": rec.id, "port": rec.port, "allowedIps": old_ips, "removeFirewall": true, "engine": rec.engine });
            self.call_remote(&cluster, nid, "db.stop", params, 60).await?;
            return self.save_access(rec.id, access).await;
        }
        Self::remove_firewall_rules(rec.port, old_ips).await;
        self.save_access(rec.id, access).await?;
        Self::sync_firewall_rules(rec.port, &access.mode, &access.allowed_ips).await;
        Ok(())
    }

    async fn save_access(&self, id: i64, access: &security::DatabaseAccess) -> Result<(), String> {
        sqlx::query("UPDATE databases SET access_mode = $1, allowed_ips = $2, domain = $3, updated_at = $4 WHERE id = $5")
            .bind(&access.mode)
            .bind(&access.allowed_ips)
            .bind(&access.domain)
            .bind(now())
            .bind(id)
            .execute(&self.db)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub async fn delete(&self, id: i64) -> Result<(), String> {
        let _hold = self.hold(id);
        let db_rec = self.get(id).await?.ok_or_else(|| "Database not found".to_string())?;
        if let Some((cluster, nid)) = self.remote_node(db_rec.node_id).await {
            let params = serde_json::json!({ "id": id, "port": db_rec.port, "allowedIps": db_rec.allowed_ips, "engine": db_rec.engine });
            self.call_remote(&cluster, nid, "db.delete", params, 120).await?;
            sqlx::query("DELETE FROM databases WHERE id = $1").bind(id).execute(&self.db).await.map_err(|e| e.to_string())?;
            return Ok(());
        }

        // 1. Stop the database server
        let _ = self.stop(id).await;

        // 2. Remove firewall rules
        Self::remove_firewall_rules(db_rec.port, &db_rec.allowed_ips).await;

        // 3. Remove physical data directory
        let db_dir = PathBuf::from(&db_rec.data_dir);
        if db_dir.exists() {
            let _ = tokio::fs::remove_dir_all(&db_dir).await;
        }

        // 4. Delete database row
        sqlx::query("DELETE FROM databases WHERE id = $1")
            .bind(id)
            .execute(&self.db)
            .await
            .map_err(|e| e.to_string())?;

        Ok(())
    }

    pub async fn set_linked_project(&self, id: i64, project_id: Option<i64>) -> Result<(), String> {
        sqlx::query("UPDATE databases SET linked_project_id = $1, updated_at = $2 WHERE id = $3")
            .bind(project_id)
            .bind(now())
            .bind(id)
            .execute(&self.db)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // --- Isolated Process Container Lifecycle ---
    #[allow(clippy::too_many_arguments)]
    async fn init_and_start(
        &self,
        id: i64,
        engine: &str,
        port: u16,
        db_name: &str,
        db_user: &str,
        db_pass: &str,
        is_superuser: bool,
        access_mode: &str,
        allowed_ips: &str,
        db_dir: &Path,
    ) -> Result<String, String> {
        let limits = crate::app_limits::get(&self.db, crate::app_limits::Kind::Database, id)
            .await
            .ok()
            .flatten()
            .unwrap_or_default();
        let spec = EngineSpec {
            id,
            engine: engine.to_string(),
            port,
            db_name: db_name.to_string(),
            db_user: db_user.to_string(),
            db_password: db_pass.to_string(),
            is_superuser,
            access_mode: access_mode.to_string(),
            allowed_ips: allowed_ips.to_string(),
            db_dir: db_dir.to_path_buf(),
            cpu: limits.cpu,
            memory_mb: limits.memory_mb,
            tls: self.certificate_for(id, access_mode).await,
        };
        let logs = self.logs.clone();
        start_engine(&spec, &move |level, msg| {
            logs.add(None, None, "database", level, msg);
        })
        .await
    }

    // --- Firewall Synchronization (UFW / iptables) ---
    pub async fn sync_firewall_rules(port: u16, access_mode: &str, allowed_ips: &str) {
        security::sync_firewall_rules(port, access_mode, allowed_ips).await;
    }

    pub async fn remove_firewall_rules(port: u16, allowed_ips: &str) {
        security::remove_firewall_rules(port, allowed_ips).await;
    }
}

fn default_engine_id() -> String {
    "postgres".to_string()
}

/// Checks the name, user and password a new database asks for, per engine, and fills in the ones
/// an engine doesn't use. Returns `(db_name, db_user, db_password)`.
fn validate_credentials(engine: Engine, db_name: &str, db_user: &str, db_password: &str) -> Result<(String, String, String), String> {
    let (db_name, db_user, db_password) = (db_name.trim(), db_user.trim(), db_password.trim());
    let ident_ok = |s: &str, max: usize, extra: &[char]| !s.is_empty() && s.len() <= max && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || extra.contains(&c));
    let no_control = |s: &str| !s.chars().any(|c| c.is_control());
    match engine {
        Engine::Postgres => {
            if db_name.is_empty() {
                return Err("Database name is required".to_string());
            }
            if db_user.is_empty() {
                return Err("Database username is required".to_string());
            }
            if db_password.is_empty() {
                return Err("Database password is required".to_string());
            }
            Ok((db_name.to_string(), db_user.to_string(), db_password.to_string()))
        }
        Engine::MariaDb => {
            if !ident_ok(db_name, 64, &[]) {
                return Err("The MariaDB database name may only contain letters, numbers and underscores (up to 64 characters).".to_string());
            }
            if !ident_ok(db_user, 32, &['-', '.']) {
                return Err("The MariaDB username may only contain letters, numbers, underscores, dots and dashes (up to 32 characters).".to_string());
            }
            if db_password.is_empty() || !no_control(db_password) {
                return Err("A MariaDB password is required and must not contain control characters.".to_string());
            }
            Ok((db_name.to_string(), db_user.to_string(), db_password.to_string()))
        }
        Engine::Redis => {
            let index = if db_name.is_empty() { "0" } else { db_name };
            if index.parse::<u8>().map(|n| n > 15).unwrap_or(true) {
                return Err("The Redis database must be a number from 0 to 15.".to_string());
            }
            let user = if db_user.is_empty() { "default" } else { db_user };
            if !ident_ok(user, 64, &['-', '.']) {
                return Err("The Redis username may only contain letters, numbers, underscores, dots and dashes.".to_string());
            }
            if db_password.is_empty() || !no_control(db_password) || db_password.contains(' ') {
                return Err("A Redis password is required and must not contain spaces or control characters.".to_string());
            }
            Ok((index.to_string(), user.to_string(), db_password.to_string()))
        }
    }
}

/// Everything needed to start a database engine, on this server or on a worker node.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSpec {
    pub id: i64,
    /// `postgres`, `mariadb` or `redis`. Older panels don't send it: PostgreSQL.
    #[serde(default = "default_engine_id")]
    pub engine: String,
    pub port: u16,
    pub db_name: String,
    pub db_user: String,
    pub db_password: String,
    pub is_superuser: bool,
    pub access_mode: String,
    pub allowed_ips: String,
    pub db_dir: PathBuf,
    pub cpu: i32,
    pub memory_mb: i32,
    /// For a database others can reach. Older panels don't send it, and it then doesn't start.
    #[serde(default)]
    pub tls: Option<encryption::Certificate>,
}

/// Starts the database of any engine: creates its data on first start, applies its access rules and
/// launches the server. `log` receives (level, message). Returns the container id (`pid-N`).
pub async fn start_engine(spec: &EngineSpec, log: &(dyn Fn(&str, &str) + Send + Sync)) -> Result<String, String> {
    encryption::check(spec)?;
    match Engine::from_db(&spec.engine) {
        Engine::Postgres => start_postgres_engine(spec, log).await,
        other => engines::start_other(other, spec, log).await,
    }
}

/// Initializes the data cluster when it is new, applies access rules and starts PostgreSQL.
async fn start_postgres_engine(spec: &EngineSpec, log: &(dyn Fn(&str, &str) + Send + Sync)) -> Result<String, String> {
    let EngineSpec { id, port, db_dir, .. } = spec;
    let (id, port, db_dir) = (*id, *port, db_dir.as_path());
    let (db_name, db_user, db_pass) = (spec.db_name.as_str(), spec.db_user.as_str(), spec.db_password.as_str());
    let (is_superuser, access_mode, allowed_ips) = (spec.is_superuser, spec.access_mode.as_str(), spec.allowed_ips.as_str());

    let data_dir = db_dir.join("data");
    let pg_bins = PgBinaries::detect_for(&data_dir)?;
    let log_file = db_dir.join("postgresql.log");

    log("info", &format!("[DB #{}] Preparing isolated sandbox for '{}' on port {}...", id, db_name, port));

    // 1. Initialize cluster if not already initialized
    let is_new = is_new_cluster(&data_dir);
    if is_new {
        // Ensure data directory is empty before running initdb
        if data_dir.exists() {
            let _ = tokio::fs::remove_dir_all(&data_dir).await;
        }
        let _ = tokio::fs::create_dir_all(&data_dir).await;

        let pw_tmp = db_dir.join("pw.tmp");
        tokio::fs::write(&pw_tmp, db_pass)
            .await
            .map_err(|e| format!("Failed to write temporary initdb credential: {}", e))?;

        let pw_str = to_clean_path_str(&pw_tmp);
        let data_str = to_clean_path_str(&data_dir);

        log("info", &format!("[DB #{}] Initializing PostgreSQL data cluster via initdb (SCRAM-SHA-256)...", id));

        ensure_pg_permissions(db_dir, Some(&data_dir));
        let mut init_cmd = make_isolated_pg_command(
            &pg_bins.initdb,
            &[
                "-D",
                &data_str,
                "-U",
                db_user,
                "-A",
                "scram-sha-256",
                "--pwfile",
                &pw_str,
                "-E",
                "UTF8",
                "--no-locale",
            ],
            db_dir,
        );

        let out = init_cmd.output().await.map_err(|e| {
            format!("Failed to execute initdb: {}", e)
        })?;

        let _ = tokio::fs::remove_file(&pw_tmp).await;

        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let stdout = String::from_utf8_lossy(&out.stdout);
            return Err(format!("initdb failed: {} {}", stdout.trim(), stderr.trim()));
        }

        // Append WebDep configuration to postgresql.conf
        let conf_path = data_dir.join("postgresql.conf");
        let extra_conf = format!(
            "\n# --- WebDep Isolated Process Container Settings ---\nlisten_addresses = '*'\nport = {}\nmax_connections = 100\n",
            port
        );
        if let Ok(mut f) = tokio::fs::OpenOptions::new().append(true).open(&conf_path).await {
            use tokio::io::AsyncWriteExt;
            let _ = f.write_all(extra_conf.as_bytes()).await;
        }
    }

    // 2. Configure pg_hba.conf rules
    log("info", &format!("[DB #{}] Applying network firewall & client authentication rules (mode: '{}')...", id, access_mode));
    let hba_content = generate_pg_hba(access_mode, allowed_ips);
    let hba_path = data_dir.join("pg_hba.conf");
    let _ = tokio::fs::write(&hba_path, hba_content).await;

    // 3. Start PostgreSQL using pg_ctl
    log("info", &format!("[DB #{}] Spawning isolated PostgreSQL engine process on port {}...", id, port));
    let data_str = to_clean_path_str(&data_dir);
    let log_str = to_clean_path_str(&log_file);
    // Pin the port in postgresql.conf
    {
        let conf_path = data_dir.join("postgresql.conf");
        if let Ok(existing) = tokio::fs::read_to_string(&conf_path).await {
            let mut cleaned: Vec<&str> = existing
                .lines()
                .filter(|l| !l.trim_start().starts_with("port =") && !l.trim_start().starts_with("port="))
                .collect();
            let pin = format!("port = {}", port);
            cleaned.push(&pin);
            let _ = tokio::fs::write(&conf_path, cleaned.join("\n") + "\n").await;
        }
    }

    // Check if there is a stale postmaster.pid from an unexpected termination
    let pid_file = data_dir.join("postmaster.pid");
    if pid_file.exists() {
        if let Some(old_pid) = read_pg_pid(&data_dir) {
            if is_process_alive(old_pid) {
                info!("PostgreSQL for db #{} is already running (PID: {})", id, old_pid);
                return Ok(format!("pid-{}", old_pid));
            }
        }
        let _ = tokio::fs::remove_file(&pid_file).await;
    }

    crate::databases::security::ensure_tcp_only_pg_conf(&data_dir).await;
    let certificate = encryption::prepare(spec)?;
    let conf_path = data_dir.join("postgresql.conf");
    let conf = tokio::fs::read_to_string(&conf_path).await.map_err(|e| format!("Could not read postgresql.conf: {e}"))?;
    tokio::fs::write(&conf_path, encryption::pg_conf(&conf, certificate.as_ref()))
        .await
        .map_err(|e| format!("Could not write postgresql.conf: {e}"))?;
    ensure_pg_permissions(db_dir, Some(&data_dir));
    rotate_pg_log(&log_file).await;
    let mut start_cmd = make_isolated_pg_command(
        &pg_bins.pg_ctl,
        &[
            "-D",
            &data_str,
            "-l",
            &log_str,
            "-W",
            "start",
        ],
        db_dir,
    );
    start_cmd.stdin(std::process::Stdio::null());
    start_cmd.stdout(std::process::Stdio::null());
    start_cmd.stderr(std::process::Stdio::null());

    // CPU and memory limits: pg_ctl joins the database's cgroup, and the server it
    // starts stays in it (Linux with cgroups v2; elsewhere the database runs unlimited).
    let limits = crate::app_limits::AppLimits { cpu: spec.cpu, memory_mb: spec.memory_mb, ..Default::default() };
    match crate::runtime::limits::prepare(&format!("db-{id}"), limits.cpu, limits.memory_mb) {
        #[cfg(target_os = "linux")]
        Ok(Some(procs)) => {
            // SAFETY: join_in_child only uses async-signal-safe calls.
            unsafe {
                start_cmd.pre_exec(move || crate::runtime::limits::join_in_child(&procs));
            }
        }
        Err(e) => warn!("[DB #{}] Resource limits not applied: {}. The database runs without limits.", id, e),
        _ => {}
    }

    let _ = tokio::time::timeout(tokio::time::Duration::from_secs(5), async {
        start_cmd.status().await
    })
    .await;

    let pid = match wait_for_pg_ready(port, &data_dir, 20000).await {
        Some(p) => p,
        None => {
            let tail = tokio::fs::read_to_string(&log_file)
                .await
                .map(|s| {
                    let lines: Vec<&str> = s.lines().collect();
                    lines[lines.len().saturating_sub(8)..].join(" | ")
                })
                .unwrap_or_default();
            let foreign = tokio::net::TcpStream::connect(format!("127.0.0.1:{}", port)).await.is_ok();
            let reason = if foreign {
                format!("Port {} is already used by another program (for example a system PostgreSQL service). Stop it or delete and recreate this database so it gets a free port.", port)
            } else {
                format!("PostgreSQL failed to start on port {}.", port)
            };
            return Err(format!("{} Log: {}", reason, tail));
        }
    };
    if certificate.is_some() {
        encryption::mark_running(db_dir);
    }
    log("info", &format!("[DB #{}] PostgreSQL engine running (PID: {}) on port {}. Ready for connections.", id, pid, port));

    // 4. Ensure custom database exists and is owned by db_user (only for newly initialized clusters)
    if is_new && db_name != "postgres" && !pg_database_exists(&pg_bins.psql, port, db_user, db_pass, db_name).await {
        let sql = format!(
            r#"CREATE DATABASE "{}" OWNER "{}";"#,
            escape_pg_ident(db_name),
            escape_pg_ident(db_user)
        );
        let _ = run_psql_command(&pg_bins.psql, port, db_user, db_pass, &sql, 6).await;
    }

    // 5. Restrict superuser privileges if is_superuser is false and cluster is new
    if is_new && !is_superuser {
        let sql = format!(
            r#"ALTER ROLE "{}" NOSUPERUSER NOCREATEDB NOCREATEROLE;"#,
            escape_pg_ident(db_user)
        );
        let _ = run_psql_command(&pg_bins.psql, port, db_user, db_pass, &sql, 4).await;
    }

    info!(
        "Started isolated PostgreSQL process container for db #{} on port {} (PID: {})",
        id, port, pid
    );
    Ok(format!("pid-{}", pid))
}

/// Stops the server of a database folder (any engine), killing leftovers on its port.
pub async fn stop_engine(engine: &str, db_dir: &Path, port: u16) {
    match Engine::from_db(engine) {
        Engine::Postgres => stop_postgres_engine(db_dir, port).await,
        other => engines::stop_server(other, db_dir, port).await,
    }
}

async fn stop_postgres_engine(db_dir: &Path, port: u16) {
    let data_dir = db_dir.join("data");
    // Any version can stop a server (it only signals the process), so fall back to the default one.
    if let Ok(pg_bins) = PgBinaries::detect_for(&data_dir).or_else(|_| PgBinaries::detect()) {
        let data_str = to_clean_path_str(&data_dir);
        let mut stop_cmd = make_isolated_pg_command(&pg_bins.pg_ctl, &["-D", &data_str, "-m", "fast", "stop"], db_dir);
        stop_cmd.stdin(std::process::Stdio::null());
        stop_cmd.stdout(std::process::Stdio::null());
        stop_cmd.stderr(std::process::Stdio::null());
        let _ = tokio::time::timeout(tokio::time::Duration::from_secs(3), stop_cmd.status()).await;
    }

    let mut pids_to_kill = Vec::new();
    if let Some(pid) = read_pg_pid(&data_dir) {
        pids_to_kill.push(pid);
    }
    for port_pid in crate::runtime::Runtime::find_pids_on_port(port) {
        pids_to_kill.push(port_pid);
    }
    for pid in pids_to_kill {
        // A stale postmaster.pid or another service on the port must never be killed.
        if crate::runtime::tree::pid_command_contains(pid, "postgres") {
            crate::runtime::Runtime::kill_pid_tree(pid).await;
        }
    }
    let pid_file = data_dir.join("postmaster.pid");
    if pid_file.exists() {
        let _ = tokio::fs::remove_file(&pid_file).await;
    }
}

/// The PID of a running engine in `db_dir`, when it answers on `port`.
pub async fn engine_pid(engine: &str, db_dir: &Path, port: u16) -> Option<u32> {
    match Engine::from_db(engine) {
        Engine::Postgres => postgres_engine_pid(db_dir, port).await,
        _ => engines::server_pid(db_dir, port).await,
    }
}

async fn postgres_engine_pid(db_dir: &Path, port: u16) -> Option<u32> {
    let pid = read_pg_pid(&db_dir.join("data")).filter(|p| is_process_alive(*p))?;
    tokio::net::TcpStream::connect(format!("127.0.0.1:{port}")).await.ok()?;
    Some(pid)
}

fn escape_pg_ident(ident: &str) -> String {
    ident.replace('"', "\"\"")
}

fn escape_pg_literal(lit: &str) -> String {
    lit.replace('\'', "''")
}

/// Returns `true` only when `PG_VERSION` is genuinely absent (NotFound), so permission errors
/// on an already-initialized cluster never trigger a destructive re-initialization.
fn is_new_cluster(data_dir: &Path) -> bool {
    matches!(
        std::fs::metadata(data_dir.join("PG_VERSION")),
        Err(ref e) if e.kind() == std::io::ErrorKind::NotFound
    )
}

/// Whether a database folder already holds data (as opposed to one that still has to be created).
pub fn has_data(engine: &str, db_dir: &Path) -> bool {
    let data_dir = db_dir.join("data");
    match Engine::from_db(engine) {
        Engine::Postgres => data_dir.join("PG_VERSION").is_file(),
        _ => std::fs::read_dir(&data_dir).is_ok_and(|mut entries| entries.next().is_some()),
    }
}

async fn rotate_pg_log(log_file: &Path) {
    if let Ok(meta) = tokio::fs::metadata(log_file).await {
        if meta.len() > 0 {
            let prev = log_file.with_extension("log.prev");
            let _ = tokio::fs::remove_file(&prev).await;
            let _ = tokio::fs::rename(log_file, &prev).await;
        }
    }
}

async fn run_psql_command(
    psql: &Path,
    port: u16,
    db_user: &str,
    db_pass: &str,
    sql: &str,
    timeout_secs: u64,
) -> Option<std::process::Output> {
    let mut psql_cmd = Command::new(psql);
    psql_cmd.args([
        "-h",
        "127.0.0.1",
        "-p",
        &port.to_string(),
        "-U",
        db_user,
        "-d",
        "postgres",
        "-tAc",
        sql,
    ]);
    psql_cmd.stdin(std::process::Stdio::null());
    psql_cmd.env("PGPASSWORD", db_pass);
    tokio::time::timeout(tokio::time::Duration::from_secs(timeout_secs), psql_cmd.output())
        .await
        .ok()
        .and_then(|r| r.ok())
}

async fn pg_database_exists(
    psql: &Path,
    port: u16,
    db_user: &str,
    db_pass: &str,
    db_name: &str,
) -> bool {
    let sql = format!(
        "SELECT 1 FROM pg_database WHERE datname = '{}';",
        escape_pg_literal(db_name)
    );
    match run_psql_command(psql, port, db_user, db_pass, &sql, 4).await {
        Some(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).trim() == "1",
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_pg_escaping_and_cluster_detection() {
        assert_eq!(escape_pg_ident(r#"mew"zik"#), r#"mew""zik"#);
        assert_eq!(escape_pg_literal("mew'zik"), "mew''zik");

        let tmp = std::env::temp_dir().join(format!("webdep_pg_new_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(is_new_cluster(&tmp));
        std::fs::write(tmp.join("PG_VERSION"), "18\n").unwrap();
        assert!(!is_new_cluster(&tmp));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn after_a_restart_a_database_without_its_data_is_never_recreated_empty() {
        let tmp = std::env::temp_dir().join(format!("webdep-db-resume-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let db = crate::pg_control::test_db::isolated_pool().await;
        let vault = Arc::new(crate::vault::Vault::new(&tmp).unwrap());
        let databases = Databases::new(db.clone(), vault, crate::logs::Logs::new(db.clone()), &tmp);
        let mut ids = Vec::new();
        for (name, status) in [("gone", "running"), ("off", "stopped")] {
            let dir = tmp.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            let id: i64 = sqlx::query_scalar(
                "INSERT INTO databases (name, engine, db_name, db_user, db_password, port, status, data_dir, created_at, updated_at) \
                 VALUES ($1, 'postgres', 'app', 'app', '', $2, $3, $4, 1, 1) RETURNING id",
            )
            .bind(name)
            .bind(if name == "gone" { 1 } else { 2 })
            .bind(status)
            .bind(dir.to_string_lossy().to_string())
            .fetch_one(&db)
            .await
            .unwrap();
            ids.push(id);
        }

        assert_eq!(databases.resume_after_restart(&[]).await, 1);
        assert_eq!(databases.get(ids[0]).await.unwrap().unwrap().status, "error");
        assert!(!tmp.join("gone").join("data").exists(), "no new empty database may be created");
        assert_eq!(databases.get(ids[1]).await.unwrap().unwrap().status, "stopped", "a stopped database stays stopped");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn a_crashed_database_is_noticed_but_one_being_worked_on_is_left_alone() {
        let tmp = std::env::temp_dir().join(format!("webdep-db-crash-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let db = crate::pg_control::test_db::isolated_pool().await;
        let vault = Arc::new(crate::vault::Vault::new(&tmp).unwrap());
        let databases = Arc::new(Databases::new(db.clone(), vault, crate::logs::Logs::new(db.clone()), &tmp));
        let mut ids = Vec::new();
        for (i, (name, status)) in [("crashed", "running"), ("off", "stopped"), ("busy", "running"), ("alive", "running")].iter().enumerate() {
            let data = tmp.join(name).join("data");
            std::fs::create_dir_all(&data).unwrap();
            if *name == "alive" {
                std::fs::write(data.join("postmaster.pid"), format!("{}\n", std::process::id())).unwrap();
            }
            let id: i64 = sqlx::query_scalar(
                "INSERT INTO databases (name, engine, db_name, db_user, db_password, port, status, data_dir, created_at, updated_at) \
                 VALUES ($1, 'postgres', 'app', 'app', '', $2, $3, $4, 1, 1) RETURNING id",
            )
            .bind(name)
            .bind(i as i32 + 1)
            .bind(status)
            .bind(tmp.join(name).to_string_lossy().to_string())
            .fetch_one(&db)
            .await
            .unwrap();
            ids.push(id);
        }
        let hold = databases.hold(ids[2]);
        let mut watch = Watcher::default();
        async fn look(databases: &Arc<Databases>, watch: &mut Watcher) -> bool {
            databases.check_for_crashes(watch, true).await;
            let mut changed = false;
            while let Some(done) = watch.tasks.join_next().await {
                changed |= watch.finished(done);
            }
            changed
        }
        let status = async |i: usize| databases.get(ids[i]).await.unwrap().unwrap().status;

        assert!(!look(&databases, &mut watch).await, "one look is not enough");
        assert!(look(&databases, &mut watch).await);
        assert_eq!(status(0).await, "error");
        assert!(!tmp.join("crashed/data/PG_VERSION").exists(), "no new empty database may be created");
        assert_eq!((status(1).await, status(2).await, status(3).await), ("stopped".into(), "running".into(), "running".into()));

        // It gives up after a few tries, and a stop by the user ends them at once.
        assert_eq!(watch.idle[&ids[0]].tries.len(), 1);
        assert!(watch.idle[&ids[0]].next_try.is_some());
        databases.mark_stopped(ids[0]).await.unwrap();
        look(&databases, &mut watch).await;
        assert!(watch.idle[&ids[0]].next_try.is_none());
        assert_eq!(status(0).await, "stopped");

        drop(hold);
        look(&databases, &mut watch).await;
        look(&databases, &mut watch).await;
        assert_eq!(status(2).await, "error", "watched again once the work is done");
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
