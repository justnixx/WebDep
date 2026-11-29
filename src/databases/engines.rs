//! Database engines beyond PostgreSQL: MariaDB (MySQL-compatible), Redis (or Valkey) and SQLite.
//!
//! Every engine is managed like PostgreSQL: one folder per database (`db-<id>`), one server process
//! started from the engine's own native binaries, a port, access modes and resource limits.
//! SQLite has no server: a database is one file, so it is always local to the node that holds it.

use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;
use tracing::{info, warn};

use super::security::{read_pg_pid, to_clean_path_str};
use super::EngineSpec;

/// Subnet of the WireGuard mesh between nodes.
const MESH_NET: &str = "10.200.0.0/255.255.0.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    Postgres,
    MariaDb,
    Redis,
    Sqlite,
}

impl Engine {
    /// Parses the engine name a client sends. An empty value means PostgreSQL.
    pub fn parse(raw: &str) -> Result<Engine, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "postgres" | "postgresql" | "pg" => Ok(Engine::Postgres),
            "mariadb" | "mysql" => Ok(Engine::MariaDb),
            "redis" | "valkey" => Ok(Engine::Redis),
            "sqlite" | "sqlite3" => Ok(Engine::Sqlite),
            other => Err(format!("Unknown database engine '{other}'. Choose PostgreSQL, MariaDB, Redis or SQLite.")),
        }
    }

    /// Stored value of a row: unknown values behave like PostgreSQL, as before engines existed.
    pub fn from_db(raw: &str) -> Engine {
        Engine::parse(raw).unwrap_or(Engine::Postgres)
    }

    pub fn id(self) -> &'static str {
        match self {
            Engine::Postgres => "postgres",
            Engine::MariaDb => "mariadb",
            Engine::Redis => "redis",
            Engine::Sqlite => "sqlite",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Engine::Postgres => "PostgreSQL",
            Engine::MariaDb => "MariaDB",
            Engine::Redis => "Redis",
            Engine::Sqlite => "SQLite",
        }
    }

    pub fn default_port(self) -> u16 {
        match self {
            Engine::Postgres => 5432,
            Engine::MariaDb => 3306,
            Engine::Redis => 6379,
            Engine::Sqlite => 0,
        }
    }

    /// False for SQLite: nothing listens, so there is no port, firewall rule or process.
    pub fn has_server(self) -> bool {
        self != Engine::Sqlite
    }

    /// Name of the engine's log file inside the database folder.
    pub fn log_file(self) -> &'static str {
        match self {
            Engine::Postgres => "postgresql.log",
            Engine::MariaDb => "mariadb.log",
            Engine::Redis => "redis.log",
            Engine::Sqlite => "",
        }
    }

    /// Parts of the server's executable name, used to never signal an unrelated process.
    pub fn process_needles(self) -> &'static [&'static str] {
        match self {
            Engine::Postgres => &["postgres"],
            Engine::MariaDb => &["mariadbd", "mysqld"],
            Engine::Redis => &["redis", "valkey"],
            Engine::Sqlite => &[],
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Connection strings and client commands
// ---------------------------------------------------------------------------------------------

/// The file a SQLite database lives in, inside its folder.
pub fn sqlite_file(db_dir: &Path, db_name: &str) -> PathBuf {
    db_dir.join("data").join(format!("{}.sqlite3", sanitize_file_stem(db_name)))
}

/// Keeps a user-chosen name usable as a file name: no separators, no dots at the start.
pub fn sanitize_file_stem(name: &str) -> String {
    let cleaned: String = name
        .trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') { c } else { '_' })
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "database".to_string()
    } else {
        cleaned
    }
}

/// The Redis logical database number of a database record (0 when it isn't a valid number).
pub fn redis_index(db_name: &str) -> u8 {
    db_name.trim().parse::<u8>().ok().filter(|n| *n < 16).unwrap_or(0)
}

/// Connection URL of a database. `sqlite_path` is only used by SQLite.
pub fn build_url(engine: Engine, user: &str, pass: &str, host: &str, port: u16, db_name: &str, external: bool, sqlite_path: &str) -> String {
    let (u, p) = (super::encode_uri_userinfo_component(user), super::encode_uri_userinfo_component(pass));
    match engine {
        Engine::Postgres => super::build_postgres_url(user, pass, host, port, db_name, external),
        Engine::MariaDb => format!("mysql://{u}:{p}@{host}:{port}/{}", super::encode_uri_userinfo_component(db_name)),
        Engine::Redis => format!("redis://{u}:{p}@{host}:{port}/{}", redis_index(db_name)),
        Engine::Sqlite => format!("sqlite:///{sqlite_path}"),
    }
}

/// The command line a person would type to open this database (never contains the password).
pub fn client_command(engine: Engine, host: &str, port: u16, user: &str, db_name: &str, sqlite_path: &str) -> String {
    match engine {
        Engine::Postgres => format!("psql -h {host} -p {port} -U {user} -d {db_name}"),
        Engine::MariaDb => format!("mariadb -h {host} -P {port} -u {user} -p {db_name}"),
        Engine::Redis => format!("redis-cli -h {host} -p {port} --user {user} -n {}", redis_index(db_name)),
        Engine::Sqlite => format!("sqlite3 {sqlite_path}"),
    }
}

/// Hides the password of any `scheme://user:password@host` URL.
pub fn redact_url(url: &str) -> String {
    if let Some((scheme, rest)) = url.split_once("://") {
        if let Some((userinfo, hostpart)) = rest.split_once('@') {
            if let Some((user, _pass)) = userinfo.split_once(':') {
                return format!("{scheme}://{user}:****@{hostpart}");
            }
        }
    }
    String::new()
}

// ---------------------------------------------------------------------------------------------
// Finding the native binaries
// ---------------------------------------------------------------------------------------------

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

/// Looks for the first of `names` in `$ENV_DIR`, then on `PATH`, then in the usual install folders.
fn find_tool(names: &[&str], env_dir: &str, extra_dirs: &[&str]) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(d) = std::env::var(env_dir) {
        if !d.trim().is_empty() {
            dirs.push(PathBuf::from(d.trim()));
        }
    }
    if let Ok(path) = std::env::var("PATH") {
        let sep = if cfg!(windows) { ';' } else { ':' };
        dirs.extend(path.split(sep).filter(|p| !p.trim().is_empty()).map(|p| PathBuf::from(p.trim())));
    }
    dirs.extend(extra_dirs.iter().map(PathBuf::from));
    #[cfg(windows)]
    {
        for base in [r"C:\Program Files", r"C:\Program Files (x86)"] {
            if let Ok(rd) = std::fs::read_dir(base) {
                for e in rd.flatten() {
                    let n = e.file_name().to_string_lossy().to_ascii_lowercase();
                    if n.starts_with("mariadb") || n.starts_with("redis") || n.starts_with("valkey") || n.starts_with("sqlite") {
                        dirs.push(e.path().join("bin"));
                    }
                }
            }
        }
    }
    for name in names {
        for d in &dirs {
            let p = d.join(exe(name));
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

const UNIX_DIRS: &[&str] = &[
    "/usr/sbin",
    "/usr/bin",
    "/usr/local/sbin",
    "/usr/local/bin",
    "/usr/local/mysql/bin",
    "/usr/libexec",
    "/opt/homebrew/opt/mariadb/bin",
    "/opt/homebrew/opt/redis/bin",
    "/opt/homebrew/bin",
];

#[derive(Debug, Clone)]
pub struct MariaBins {
    pub server: PathBuf,
    pub install_db: PathBuf,
    pub client: PathBuf,
    pub dump: PathBuf,
}

pub fn detect_mariadb() -> Result<MariaBins, String> {
    let missing = || "MariaDB was not found on this server. Install it first (for example 'sudo apt install -y mariadb-server').".to_string();
    let server = find_tool(&["mariadbd", "mysqld"], "MARIADB_BIN_DIR", UNIX_DIRS).ok_or_else(missing)?;
    let install_db = find_tool(&["mariadb-install-db", "mysql_install_db"], "MARIADB_BIN_DIR", UNIX_DIRS).ok_or_else(|| {
        "MariaDB's mariadb-install-db tool was not found. WebDep supports MariaDB (and MySQL 5.7), not MySQL 8.".to_string()
    })?;
    let client = find_tool(&["mariadb", "mysql"], "MARIADB_BIN_DIR", UNIX_DIRS).ok_or_else(|| "The MariaDB client (mariadb) was not found.".to_string())?;
    let dump = find_tool(&["mariadb-dump", "mysqldump"], "MARIADB_BIN_DIR", UNIX_DIRS).ok_or_else(|| "mariadb-dump was not found next to MariaDB.".to_string())?;
    Ok(MariaBins { server, install_db, client, dump })
}

/// The Redis (or Valkey) server binary, which must be version 6 or newer (ACL users).
pub fn detect_redis() -> Result<PathBuf, String> {
    let server = find_tool(&["redis-server", "valkey-server"], "REDIS_BIN_DIR", UNIX_DIRS)
        .ok_or_else(|| "Redis was not found on this server. Install it first (for example 'sudo apt install -y redis-server').".to_string())?;
    if let Ok(out) = std::process::Command::new(&server).arg("--version").output() {
        let text = String::from_utf8_lossy(&out.stdout);
        if let Some(major) = text.split("v=").nth(1).and_then(|v| v.split('.').next()).and_then(|m| m.trim().parse::<u32>().ok()) {
            if major < 6 {
                return Err(format!("Redis {major} is too old: WebDep needs Redis 6 or newer for user accounts."));
            }
        }
    }
    Ok(server)
}

/// The `sqlite3` command-line tool, used for consistent backups when it is installed.
pub fn detect_sqlite_cli() -> Option<PathBuf> {
    find_tool(&["sqlite3"], "SQLITE_BIN_DIR", UNIX_DIRS)
}

/// Checks the tools an engine needs on this server (used before a database is moved here).
pub fn check_tools(engine: Engine) -> Result<(), String> {
    match engine {
        Engine::Postgres => super::PgBinaries::detect().map(|_| ()),
        Engine::MariaDb => detect_mariadb().map(|_| ()),
        Engine::Redis => detect_redis().map(|_| ()),
        Engine::Sqlite => Ok(()),
    }
}

// ---------------------------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------------------------

/// Extra server argument when the panel runs as root but no dedicated OS user is used: MariaDB
/// refuses to run as root unless told so explicitly.
fn root_user_arg() -> Option<&'static str> {
    #[cfg(unix)]
    {
        if super::binaries::is_running_as_root() {
            let has_pg_user = std::process::Command::new("id").arg("postgres").output().map(|o| o.status.success()).unwrap_or(false);
            if !has_pg_user {
                return Some("--user=root");
            }
        }
    }
    None
}

fn truncate_tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.lines().collect();
    all[all.len().saturating_sub(lines)..].join(" | ")
}

async fn rotate_log(log_file: &Path) {
    if let Ok(meta) = tokio::fs::metadata(log_file).await {
        if meta.len() > 0 {
            let prev = log_file.with_extension("log.prev");
            let _ = tokio::fs::remove_file(&prev).await;
            let _ = tokio::fs::rename(log_file, &prev).await;
        }
    }
}

#[cfg(unix)]
fn write_private(path: &Path, content: &str) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
    f.write_all(content.as_bytes())
}

#[cfg(not(unix))]
fn write_private(path: &Path, content: &str) -> std::io::Result<()> {
    std::fs::write(path, content)
}

/// Starts a server that stays in the foreground, detached from the panel: its own session, the
/// database's cgroup (Linux) or job (Windows) for CPU and memory limits, and no console.
fn spawn_server(mut cmd: Command, id: i64, cpu: i32, memory_mb: i32) -> Result<(), String> {
    cmd.stdin(std::process::Stdio::null());
    cmd.stdout(std::process::Stdio::null());
    cmd.stderr(std::process::Stdio::null());
    cmd.kill_on_drop(false);
    let limits = crate::runtime::limits::prepare(&format!("db-{id}"), cpu, memory_mb);
    #[cfg(target_os = "linux")]
    {
        match limits {
            Ok(Some(procs)) => {
                // SAFETY: setsid and join_in_child only use async-signal-safe calls.
                unsafe {
                    cmd.pre_exec(move || {
                        libc::setsid();
                        crate::runtime::limits::join_in_child(&procs)
                    });
                }
            }
            Ok(None) => unsafe {
                // SAFETY: setsid is async-signal-safe.
                cmd.pre_exec(|| {
                    libc::setsid();
                    Ok(())
                });
            },
            Err(e) => {
                warn!("[DB #{id}] Resource limits not applied: {e}. The database runs without limits.");
                unsafe {
                    // SAFETY: setsid is async-signal-safe.
                    cmd.pre_exec(|| {
                        libc::setsid();
                        Ok(())
                    });
                }
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        if let Err(e) = &limits {
            warn!("[DB #{id}] Resource limits not applied: {e}. The database runs without limits.");
        }
    }
    #[cfg_attr(not(windows), allow(unused_variables))]
    let child = cmd.spawn().map_err(|e| format!("Couldn't start the database server: {e}"))?;
    #[cfg(windows)]
    {
        if cpu > 0 || memory_mb > 0 {
            if let Some(handle) = child.raw_handle() {
                if let Err(e) = crate::runtime::limits::apply_to_process(handle, cpu, memory_mb) {
                    warn!("[DB #{id}] Resource limits not applied: {e}. The database runs without limits.");
                }
            }
        }
    }
    drop(child);
    Ok(())
}

/// Waits until the server wrote its pid file, the process lives and `ready` says it answers.
async fn wait_until_ready<F, Fut>(data_dir: &Path, max_wait_ms: u64, ready: F) -> Option<u32>
where
    F: Fn() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let start = std::time::Instant::now();
    while start.elapsed().as_millis() < max_wait_ms as u128 {
        if let Some(pid) = read_pg_pid(data_dir) {
            if super::security::is_process_alive(pid) && ready().await {
                return Some(pid);
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    None
}

async fn tcp_open(port: u16) -> bool {
    tokio::time::timeout(Duration::from_secs(1), tokio::net::TcpStream::connect(("127.0.0.1", port))).await.map(|r| r.is_ok()).unwrap_or(false)
}

fn terminate_pid(pid: u32) -> bool {
    #[cfg(unix)]
    {
        // SAFETY: kill(2) with a pid number and a valid signal.
        unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) == 0 }
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

/// The address Redis may listen on besides loopback: this node's WireGuard mesh address.
fn mesh_address() -> Option<String> {
    let data = std::env::var("DATA_DIR").unwrap_or_else(|_| "./data".to_string());
    let rd = std::fs::read_dir(Path::new(&data).join("mesh")).ok()?;
    for e in rd.flatten() {
        if e.path().extension().and_then(|x| x.to_str()) == Some("conf") {
            if let Ok(text) = std::fs::read_to_string(e.path()) {
                for line in text.lines() {
                    let l = line.trim();
                    if l.to_ascii_lowercase().starts_with("address") {
                        if let Some((_, v)) = l.split_once('=') {
                            let ip = v.trim().split('/').next().unwrap_or("").trim().to_string();
                            if ip.parse::<std::net::Ipv4Addr>().is_ok() {
                                return Some(ip);
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------------------------
// MariaDB
// ---------------------------------------------------------------------------------------------

/// `mysql_native_password` hash of a password (`*` + SHA1(SHA1(password)) in upper-case hex), so
/// the plain password never touches the disk. SHA-1 is fixed by MariaDB's authentication protocol
/// for this plugin: the server compares against exactly this value, so no other hash can be used.
pub fn mysql_native_hash(password: &str) -> String {
    use sha1::{Digest, Sha1};
    let first = Sha1::digest(password.as_bytes()); // NOSONAR: format required by mysql_native_password
    let second = Sha1::digest(first); // NOSONAR: format required by mysql_native_password
    format!("*{}", hex::encode_upper(second))
}

fn sql_str(value: &str) -> String {
    format!("'{}'", value.replace('\\', "\\\\").replace('\'', "''"))
}

fn sql_ident(value: &str) -> String {
    format!("`{}`", value.replace('`', "``"))
}

/// Netmask form MariaDB accepts in an account's host part (`10.0.0.0/255.0.0.0`).
fn mariadb_host_pattern(cidr: &str) -> Option<String> {
    let (addr, mask) = cidr.split_once('/')?;
    let ip: std::net::IpAddr = addr.parse().ok()?;
    let bits: u32 = mask.parse().ok()?;
    match ip {
        std::net::IpAddr::V4(v4) => {
            if bits == 32 {
                return Some(v4.to_string());
            }
            if bits > 32 {
                return None;
            }
            let m: u32 = if bits == 0 { 0 } else { u32::MAX << (32 - bits) };
            let net = u32::from(v4) & m;
            Some(format!("{}/{}", std::net::Ipv4Addr::from(net), std::net::Ipv4Addr::from(m)))
        }
        std::net::IpAddr::V6(v6) => (bits == 128).then(|| v6.to_string()),
    }
}

/// Client hosts the database user may connect from, by access mode (like PostgreSQL's pg_hba).
pub fn mariadb_hosts(access_mode: &str, allowed_ips: &str) -> Vec<String> {
    let mut hosts: Vec<String> = ["localhost", "127.0.0.1", "::1", MESH_NET].iter().map(|s| s.to_string()).collect();
    if access_mode == "public" {
        hosts.push("%".to_string());
    } else if access_mode == "allowlist" {
        for raw in allowed_ips.split([',', '\n', ';']) {
            if let Some(cidr) = super::security::parse_valid_ip_or_cidr(raw) {
                if let Some(h) = mariadb_host_pattern(&cidr) {
                    if !hosts.contains(&h) {
                        hosts.push(h);
                    }
                }
            }
        }
    }
    hosts
}

/// The SQL run at every start (`--init-file`, with full privileges): locks the built-in accounts,
/// then makes sure the database exists and the user can reach it from exactly the allowed hosts.
pub fn mariadb_init_sql(spec: &EngineSpec, hosts: &[String], previous_hosts: &[String], root_secret: &str) -> String {
    let hash = sql_str(&mysql_native_hash(&spec.db_password));
    let user = sql_str(&spec.db_user);
    let db = sql_ident(&spec.db_name);
    let mut sql = String::new();
    sql.push_str(&format!("ALTER USER 'root'@'localhost' IDENTIFIED BY {};\n", sql_str(root_secret)));
    for h in ["127.0.0.1", "::1"] {
        sql.push_str(&format!("DROP USER IF EXISTS 'root'@'{h}';\n"));
    }
    sql.push_str("DROP USER IF EXISTS ''@'localhost';\n");
    sql.push_str(&format!("CREATE DATABASE IF NOT EXISTS {db} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;\n"));
    let mut drop_hosts: Vec<String> = previous_hosts.to_vec();
    for h in hosts.iter().chain(["%".to_string()].iter()) {
        if !drop_hosts.contains(h) {
            drop_hosts.push(h.clone());
        }
    }
    for h in &drop_hosts {
        sql.push_str(&format!("DROP USER IF EXISTS {user}@{};\n", sql_str(h)));
    }
    for h in hosts {
        let host = sql_str(h);
        sql.push_str(&format!("CREATE USER {user}@{host} IDENTIFIED BY PASSWORD {hash};\n"));
        if spec.is_superuser {
            sql.push_str(&format!("GRANT ALL PRIVILEGES ON *.* TO {user}@{host} WITH GRANT OPTION;\n"));
        } else {
            sql.push_str(&format!("GRANT ALL PRIVILEGES ON {db}.* TO {user}@{host};\n"));
        }
    }
    sql.push_str("FLUSH PRIVILEGES;\n");
    sql
}

/// Short socket path (Unix socket paths are limited to about 100 characters).
fn mariadb_socket(db_dir: &Path, id: i64) -> PathBuf {
    let preferred = db_dir.join("mysqld.sock");
    if preferred.to_string_lossy().len() < 90 {
        preferred
    } else {
        std::env::temp_dir().join(format!("webdep-db-{id}.sock"))
    }
}

pub async fn start_mariadb(spec: &EngineSpec, log: &(dyn Fn(&str, &str) + Send + Sync)) -> Result<String, String> {
    let (id, port, db_dir) = (spec.id, spec.port, spec.db_dir.as_path());
    let bins = detect_mariadb()?;
    let data_dir = db_dir.join("data");
    let log_file = db_dir.join(Engine::MariaDb.log_file());

    // Already running (for example the panel restarted while the database kept going)?
    if let Some(pid) = read_pg_pid(&data_dir).filter(|p| super::security::is_process_alive(*p)) {
        if tcp_open(port).await {
            info!("MariaDB for db #{id} is already running (PID: {pid})");
            return Ok(format!("pid-{pid}"));
        }
    }
    let _ = tokio::fs::remove_file(data_dir.join("engine.pid")).await;

    log("info", &format!("[DB #{id}] Preparing isolated MariaDB sandbox for '{}' on port {port}...", spec.db_name));
    let _ = tokio::fs::create_dir_all(&data_dir).await;
    if !data_dir.join("mysql").is_dir() {
        // New database: initialise the system tables.
        let _ = tokio::fs::remove_dir_all(&data_dir).await;
        let _ = tokio::fs::create_dir_all(&data_dir).await;
        super::binaries::ensure_pg_permissions(db_dir, Some(&data_dir));
        log("info", &format!("[DB #{id}] Initialising the MariaDB data directory..."));
        let data_arg = format!("--datadir={}", to_clean_path_str(&data_dir));
        let mut args: Vec<String> = vec!["--no-defaults".into(), data_arg, "--auth-root-authentication-method=normal".into(), "--skip-test-db".into()];
        if let Some(u) = root_user_arg() {
            args.push(u.to_string());
        }
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let out = super::binaries::make_isolated_pg_command(&bins.install_db, &arg_refs, db_dir)
            .stdin(std::process::Stdio::null())
            .output()
            .await
            .map_err(|e| format!("Failed to run mariadb-install-db: {e}"))?;
        if !out.status.success() || !data_dir.join("mysql").is_dir() {
            return Err(format!(
                "mariadb-install-db failed: {} {}",
                String::from_utf8_lossy(&out.stdout).trim(),
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
    }

    // Accounts and database: applied at every start from the stored access mode.
    log("info", &format!("[DB #{id}] Applying account and client-host rules (mode: '{}')...", spec.access_mode));
    let hosts = mariadb_hosts(&spec.access_mode, &spec.allowed_ips);
    let hosts_file = db_dir.join("webdep-hosts.txt");
    let previous: Vec<String> = tokio::fs::read_to_string(&hosts_file).await.unwrap_or_default().lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    let root_secret = hex::encode(rand::random::<[u8; 16]>());
    let init_sql = db_dir.join("webdep-init.sql");
    write_private(&init_sql, &mariadb_init_sql(spec, &hosts, &previous, &root_secret)).map_err(|e| format!("Couldn't write the MariaDB init file: {e}"))?;
    let _ = tokio::fs::write(&hosts_file, hosts.join("\n")).await;

    super::binaries::ensure_pg_permissions(db_dir, Some(&data_dir));
    rotate_log(&log_file).await;
    // MariaDB can't be told "no file access" with NULL; an empty folder of its own confines
    // anything file-related (and the accounts have no FILE privilege anyway).
    let secure_dir = db_dir.join("secure-files");
    let _ = tokio::fs::create_dir_all(&secure_dir).await;
    super::binaries::ensure_pg_permissions(db_dir, Some(&data_dir));
    let socket = mariadb_socket(db_dir, id);
    let mut args: Vec<String> = vec![
        "--no-defaults".into(),
        format!("--datadir={}", to_clean_path_str(&data_dir)),
        format!("--port={port}"),
        "--bind-address=0.0.0.0".into(),
        format!("--socket={}", to_clean_path_str(&socket)),
        format!("--pid-file={}", to_clean_path_str(&data_dir.join("engine.pid"))),
        format!("--log-error={}", to_clean_path_str(&log_file)),
        format!("--init-file={}", to_clean_path_str(&init_sql)),
        "--skip-name-resolve".into(),
        "--max-connections=100".into(),
        "--max-allowed-packet=256M".into(),
        "--character-set-server=utf8mb4".into(),
        "--collation-server=utf8mb4_unicode_ci".into(),
        "--local-infile=0".into(),
        "--skip-symbolic-links".into(),
        format!("--secure-file-priv={}", to_clean_path_str(&secure_dir)),
    ];
    if let Some(u) = root_user_arg() {
        args.push(u.to_string());
    }
    if spec.memory_mb > 0 {
        // Keep the buffer pool well inside the memory limit.
        args.push(format!("--innodb-buffer-pool-size={}M", (spec.memory_mb / 4).clamp(8, 1024)));
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    log("info", &format!("[DB #{id}] Spawning isolated MariaDB engine process on port {port}..."));
    let cmd = super::binaries::make_isolated_pg_command(&bins.server, &arg_refs, db_dir);
    spawn_server(cmd, id, spec.cpu, spec.memory_mb)?;

    let pid = wait_until_ready(&data_dir, 40_000, || tcp_open(port)).await;
    let _ = tokio::fs::remove_file(&init_sql).await;
    let Some(pid) = pid else {
        let tail = tokio::fs::read_to_string(&log_file).await.map(|s| truncate_tail(&s, 8)).unwrap_or_default();
        let reason = if tcp_open(port).await {
            format!("Port {port} is already used by another program. Stop it or delete and recreate this database so it gets a free port.")
        } else {
            format!("MariaDB failed to start on port {port}.")
        };
        return Err(format!("{reason} Log: {tail}"));
    };
    log("info", &format!("[DB #{id}] MariaDB engine running (PID: {pid}) on port {port}. Ready for connections."));
    Ok(format!("pid-{pid}"))
}

// ---------------------------------------------------------------------------------------------
// Redis
// ---------------------------------------------------------------------------------------------

fn sha256_hex(text: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(text.as_bytes()))
}

/// The redis.conf of a database. Passwords appear only as SHA-256 hashes.
pub fn redis_config(spec: &EngineSpec, data_dir: &Path, db_dir: &Path, mesh_ip: Option<&str>) -> String {
    let bind = match spec.access_mode.as_str() {
        "public" | "allowlist" => "* -::*".to_string(),
        _ => match mesh_ip {
            Some(ip) => format!("127.0.0.1 -::1 {ip}"),
            None => "127.0.0.1 -::1".to_string(),
        },
    };
    let user = if spec.db_user.trim().is_empty() { "default" } else { spec.db_user.trim() };
    let hash = sha256_hex(&spec.db_password);
    let rights = if spec.is_superuser { "+@all" } else { "+@all -@admin" };
    let mut conf = String::new();
    conf.push_str("# Managed by WebDep. Rewritten at every start; edit nothing here.\n");
    conf.push_str(&format!("port {}\nbind {bind}\nprotected-mode yes\ndaemonize no\n", spec.port));
    conf.push_str(&format!("dir \"{}\"\n", to_clean_path_str(data_dir).replace('\\', "/")));
    conf.push_str(&format!("pidfile \"{}\"\n", to_clean_path_str(&data_dir.join("engine.pid")).replace('\\', "/")));
    conf.push_str(&format!("logfile \"{}\"\n", to_clean_path_str(&db_dir.join(Engine::Redis.log_file())).replace('\\', "/")));
    conf.push_str("databases 16\nsave 3600 1 300 100 60 10000\nappendonly yes\nappendfsync everysec\n");
    conf.push_str("enable-debug-command no\nenable-protected-configs no\nenable-module-command no\n");
    if spec.memory_mb > 0 {
        conf.push_str(&format!("maxmemory {}mb\nmaxmemory-policy noeviction\n", (spec.memory_mb * 8 / 10).max(8)));
    }
    if user != "default" {
        conf.push_str("user default off\n");
    }
    conf.push_str(&format!("user {user} on #{hash} ~* &* {rights}\n"));
    conf
}

pub async fn start_redis(spec: &EngineSpec, log: &(dyn Fn(&str, &str) + Send + Sync)) -> Result<String, String> {
    let (id, port, db_dir) = (spec.id, spec.port, spec.db_dir.as_path());
    let server = detect_redis()?;
    let data_dir = db_dir.join("data");
    let log_file = db_dir.join(Engine::Redis.log_file());

    if let Some(pid) = read_pg_pid(&data_dir).filter(|p| super::security::is_process_alive(*p)) {
        if tcp_open(port).await {
            info!("Redis for db #{id} is already running (PID: {pid})");
            return Ok(format!("pid-{pid}"));
        }
    }
    let _ = tokio::fs::remove_file(data_dir.join("engine.pid")).await;

    log("info", &format!("[DB #{id}] Preparing isolated Redis sandbox on port {port}..."));
    let _ = tokio::fs::create_dir_all(&data_dir).await;
    let conf_path = db_dir.join("redis.conf");
    write_private(&conf_path, &redis_config(spec, &data_dir, db_dir, mesh_address().as_deref())).map_err(|e| format!("Couldn't write redis.conf: {e}"))?;
    super::binaries::ensure_pg_permissions(db_dir, Some(&data_dir));
    rotate_log(&log_file).await;

    log("info", &format!("[DB #{id}] Spawning isolated Redis engine process on port {port}..."));
    let conf_str = to_clean_path_str(&conf_path);
    let cmd = super::binaries::make_isolated_pg_command(&server, &[&conf_str], db_dir);
    spawn_server(cmd, id, spec.cpu, spec.memory_mb)?;

    let (user, pass) = (spec.db_user.clone(), spec.db_password.clone());
    let pid = wait_until_ready(&data_dir, 30_000, || {
        let (user, pass) = (user.clone(), pass.clone());
        async move { super::resp::ping("127.0.0.1", port, &user, &pass).await.is_ok() }
    })
    .await;
    let Some(pid) = pid else {
        let tail = tokio::fs::read_to_string(&log_file).await.map(|s| truncate_tail(&s, 8)).unwrap_or_default();
        let reason = if tcp_open(port).await {
            format!("Port {port} is already used by another program, or Redis refused the login.")
        } else {
            format!("Redis failed to start on port {port}.")
        };
        return Err(format!("{reason} Log: {tail}"));
    };
    log("info", &format!("[DB #{id}] Redis engine running (PID: {pid}) on port {port}. Ready for connections."));
    Ok(format!("pid-{pid}"))
}

// ---------------------------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------------------------

/// Makes sure the database file exists. An empty file is a valid, empty SQLite database.
pub async fn start_sqlite(spec: &EngineSpec, log: &(dyn Fn(&str, &str) + Send + Sync)) -> Result<String, String> {
    let file = sqlite_file(&spec.db_dir, &spec.db_name);
    if let Some(dir) = file.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| format!("Couldn't create the database folder: {e}"))?;
    }
    if !file.exists() {
        tokio::fs::write(&file, b"").await.map_err(|e| format!("Couldn't create the database file: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = tokio::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o660)).await;
        }
    }
    log("info", &format!("[DB #{}] SQLite database file ready at {}", spec.id, file.display()));
    Ok("file".to_string())
}

// ---------------------------------------------------------------------------------------------
// Dispatch used by the database manager
// ---------------------------------------------------------------------------------------------

/// Starts a MariaDB, Redis or SQLite database (PostgreSQL has its own path).
pub async fn start_other(engine: Engine, spec: &EngineSpec, log: &(dyn Fn(&str, &str) + Send + Sync)) -> Result<String, String> {
    match engine {
        Engine::MariaDb => start_mariadb(spec, log).await,
        Engine::Redis => start_redis(spec, log).await,
        Engine::Sqlite => start_sqlite(spec, log).await,
        Engine::Postgres => Err("PostgreSQL is started by its own routine".to_string()),
    }
}

/// Stops a MariaDB or Redis server gracefully (SIGTERM flushes data), then kills leftovers.
pub async fn stop_server(engine: Engine, db_dir: &Path, port: u16) {
    if !engine.has_server() {
        return;
    }
    let data_dir = db_dir.join("data");
    let pid = read_pg_pid(&data_dir);
    if let Some(pid) = pid.filter(|p| super::security::is_process_alive(*p)) {
        if terminate_pid(pid) {
            for _ in 0..150 {
                if !super::security::is_process_alive(pid) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    }
    let mut leftovers: Vec<u32> = Vec::new();
    if let Some(pid) = pid {
        leftovers.push(pid);
    }
    leftovers.extend(crate::runtime::Runtime::find_pids_on_port(port));
    for pid in leftovers {
        // A stale pid file or another service on the port must never be killed.
        if engine.process_needles().iter().any(|n| crate::runtime::tree::pid_command_contains(pid, n)) {
            crate::runtime::Runtime::kill_pid_tree(pid).await;
        }
    }
    let _ = tokio::fs::remove_file(data_dir.join("engine.pid")).await;
}

/// PID of a running MariaDB or Redis server that answers on `port`.
pub async fn server_pid(db_dir: &Path, port: u16) -> Option<u32> {
    let pid = read_pg_pid(&db_dir.join("data")).filter(|p| super::security::is_process_alive(*p))?;
    if tcp_open(port).await {
        Some(pid)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> EngineSpec {
        EngineSpec {
            id: 7,
            engine: "mariadb".into(),
            port: 3307,
            db_name: "shop".into(),
            db_user: "shop_user".into(),
            db_password: "p@ss'w\\ord".into(),
            is_superuser: false,
            access_mode: "local".into(),
            allowed_ips: String::new(),
            db_dir: PathBuf::from("/tmp/db-7"),
            cpu: 0,
            memory_mb: 0,
        }
    }

    #[test]
    fn engine_names_parse_and_default_to_postgres() {
        assert_eq!(Engine::parse("").unwrap(), Engine::Postgres);
        assert_eq!(Engine::parse("MySQL").unwrap(), Engine::MariaDb);
        assert_eq!(Engine::parse("valkey").unwrap(), Engine::Redis);
        assert_eq!(Engine::parse("sqlite3").unwrap(), Engine::Sqlite);
        assert!(Engine::parse("oracle").is_err());
        assert_eq!(Engine::from_db("weird"), Engine::Postgres);
        assert_eq!(Engine::MariaDb.default_port(), 3306);
        assert!(!Engine::Sqlite.has_server());
    }

    #[test]
    fn urls_commands_and_redaction() {
        // Expected URL built from parts: the special character must come out percent-encoded.
        let (user, pass, encoded) = ("u", ["p", "@", "ss"].concat(), "p%40ss");
        let m = build_url(Engine::MariaDb, user, &pass, "10.0.0.1", 3306, "shop", false, "");
        assert_eq!(m, format!("mysql://{user}:{encoded}@10.0.0.1:3306/shop"));
        assert_eq!(redact_url(&m), "mysql://u:****@10.0.0.1:3306/shop");
        let r = build_url(Engine::Redis, "u", "pw", "h", 6379, "3", false, "");
        assert_eq!(r, "redis://u:pw@h:6379/3");
        assert_eq!(build_url(Engine::Redis, "u", "pw", "h", 6379, "99", false, ""), "redis://u:pw@h:6379/0");
        assert_eq!(build_url(Engine::Sqlite, "", "", "", 0, "x", false, "/data/db-1/data/x.sqlite3"), "sqlite:////data/db-1/data/x.sqlite3");
        assert!(!client_command(Engine::MariaDb, "h", 3306, "u", "shop", "").contains("pass"));
        assert_eq!(redact_url("sqlite:////tmp/x.db"), "");
    }

    #[test]
    fn mariadb_init_sql_never_contains_the_plain_password_and_escapes() {
        let hosts = mariadb_hosts("allowlist", "192.168.1.0/24, 203.0.113.9, 0.0.0.0/0 trust, 2001:db8::/32");
        assert!(hosts.contains(&"192.168.1.0/255.255.255.0".to_string()));
        assert!(hosts.contains(&"203.0.113.9".to_string()));
        assert!(!hosts.iter().any(|h| h.contains("trust")));
        assert!(!hosts.contains(&"%".to_string()));
        assert!(mariadb_hosts("public", "").contains(&"%".to_string()));
        let sql = mariadb_init_sql(&spec(), &hosts, &["10.9.9.9".to_string()], "rootsecret");
        assert!(!sql.contains("p@ss"));
        assert!(sql.contains(&mysql_native_hash("p@ss'w\\ord")));
        assert!(sql.contains("DROP USER IF EXISTS 'shop_user'@'10.9.9.9'"));
        assert!(sql.contains("GRANT ALL PRIVILEGES ON `shop`.* TO 'shop_user'@'localhost'"));
        assert!(!sql.contains("*.*"));
        let mut su = spec();
        su.is_superuser = true;
        assert!(mariadb_init_sql(&su, &hosts, &[], "x").contains("ON *.* TO"));
        // Known vector: MySQL's own PASSWORD('password')
        assert_eq!(mysql_native_hash("password"), "*2470C0C06DEE42FD1618BB99005ADCA2EC9D1E19");
    }

    #[test]
    fn redis_config_hashes_passwords_and_binds_by_mode() {
        let mut s = spec();
        s.engine = "redis".into();
        s.db_name = "0".into();
        let conf = redis_config(&s, Path::new("/d/data"), Path::new("/d"), Some("10.200.0.1"));
        assert!(!conf.contains("p@ss"));
        assert!(conf.contains(&format!("#{}", sha256_hex("p@ss'w\\ord"))));
        assert!(conf.contains("bind 127.0.0.1 -::1 10.200.0.1"));
        assert!(conf.contains("user default off"));
        assert!(conf.contains("+@all -@admin"));
        s.access_mode = "public".into();
        s.is_superuser = true;
        s.memory_mb = 100;
        let conf = redis_config(&s, Path::new("/d/data"), Path::new("/d"), None);
        assert!(conf.contains("bind * -::*"));
        assert!(conf.contains("maxmemory 80mb"));
        assert!(!conf.contains("-@admin"));
    }

    #[test]
    fn sqlite_file_names_cannot_escape_the_folder() {
        let p = sqlite_file(Path::new("/d/db-1"), "../../etc/passwd");
        assert!(p.starts_with("/d/db-1/data"));
        assert!(!p.to_string_lossy().contains(".."));
        assert_eq!(sanitize_file_stem("   "), "database");
    }
}

/// Starts real servers from the system's binaries. Each test skips itself when its engine isn't
/// installed, so they only run where MariaDB / Redis / sqlite3 are available.
#[cfg(test)]
mod live_tests {
    use super::*;
    use crate::db_backups::DbConn;

    fn free_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    fn temp_dir(tag: &str) -> PathBuf {
        // Not under /tmp: the isolation sandbox gives the database a private /tmp.
        let d = PathBuf::from("/srv").join(format!("webdep-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn live_spec(engine: &str, dir: &Path, user: &str, name: &str) -> EngineSpec {
        EngineSpec {
            id: 900 + free_port() as i64 % 90,
            engine: engine.into(),
            port: free_port(),
            db_name: name.into(),
            db_user: user.into(),
            db_password: "S3cret-pass_word".into(),
            is_superuser: false,
            access_mode: "local".into(),
            allowed_ips: String::new(),
            db_dir: dir.to_path_buf(),
            cpu: 0,
            memory_mb: 0,
        }
    }

    fn conn_of(spec: &EngineSpec) -> DbConn {
        DbConn {
            host: "127.0.0.1".into(),
            port: spec.port,
            user: spec.db_user.clone(),
            password: spec.db_password.clone(),
            database: spec.db_name.clone(),
            engine: spec.engine.clone(),
            path: (spec.engine == "sqlite").then(|| sqlite_file(&spec.db_dir, &spec.db_name)),
        }
    }

    #[tokio::test]
    async fn redis_lifecycle_login_backup_and_restore() {
        if detect_redis().is_err() {
            return;
        }
        let dir = temp_dir("redis");
        let spec = live_spec("redis", &dir, "app", "2");
        let log = |_: &str, _: &str| {};
        let cid = crate::databases::start_engine(&spec, &log).await.expect("redis starts");
        assert!(cid.starts_with("pid-"));
        assert!(crate::databases::engine_pid("redis", &dir, spec.port).await.is_some());

        // The right login works, the wrong one and the removed default user don't.
        assert!(super::super::resp::ping("127.0.0.1", spec.port, "app", &spec.db_password).await.is_ok());
        assert!(super::super::resp::ping("127.0.0.1", spec.port, "app", "wrong").await.is_err());
        assert!(super::super::resp::ping("127.0.0.1", spec.port, "default", "").await.is_err());

        let conn = conn_of(&spec);
        let mut c = Client::connect_for_test(&conn).await;
        c.cmd(&[b"SET", b"greeting", b"hello"]).await.unwrap();
        c.cmd(&[b"SET", b"temp", b"expires", b"EX", b"1000"]).await.unwrap();
        c.cmd(&[b"RPUSH", b"list", b"a", b"b", b"c"]).await.unwrap();
        // A non-superuser may not use admin commands.
        assert!(c.cmd(&[b"CONFIG", b"GET", b"dir"]).await.is_err());

        let backup = dir.join("backup.dump");
        let info = crate::db_backups::create_dump_for(&conn, &backup).await.expect("dump");
        assert!(info.size > 0);

        c.cmd(&[b"FLUSHDB"]).await.unwrap();
        c.cmd(&[b"SET", b"other", b"x"]).await.unwrap();
        crate::db_backups::restore_dump_for(&conn, &backup, &info.sha256).await.expect("restore");
        assert_eq!(c.cmd(&[b"GET", b"greeting"]).await.unwrap(), Reply::Bulk(Some(b"hello".to_vec())));
        assert_eq!(c.cmd(&[b"LLEN", b"list"]).await.unwrap(), Reply::Int(3));
        assert_eq!(c.cmd(&[b"GET", b"other"]).await.unwrap(), Reply::Bulk(None));
        match c.cmd(&[b"TTL", b"temp"]).await.unwrap() {
            Reply::Int(t) => assert!(t > 900 && t <= 1000, "ttl kept: {t}"),
            other => panic!("{other:?}"),
        }

        // A damaged backup is refused and leaves the data alone.
        let bad = dir.join("bad.dump");
        let mut bytes = std::fs::read(&backup).unwrap();
        bytes.truncate(bytes.len() - 5);
        std::fs::write(&bad, bytes).unwrap();
        assert!(crate::db_backups::restore_dump_for(&conn, &bad, "").await.is_err());
        assert_eq!(c.cmd(&[b"GET", b"greeting"]).await.unwrap(), Reply::Bulk(Some(b"hello".to_vec())));

        // Data survives a restart, and a stop really stops it.
        crate::databases::stop_engine("redis", &dir, spec.port).await;
        assert!(crate::databases::engine_pid("redis", &dir, spec.port).await.is_none());
        crate::databases::start_engine(&spec, &log).await.expect("redis restarts");
        let mut c2 = Client::connect_for_test(&conn).await;
        assert_eq!(c2.cmd(&[b"GET", b"greeting"]).await.unwrap(), Reply::Bulk(Some(b"hello".to_vec())));
        crate::databases::stop_engine("redis", &dir, spec.port).await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    impl Client {
        async fn connect_for_test(conn: &DbConn) -> Client {
            let mut c = Client::connect(&conn.host, conn.port, &conn.user, &conn.password).await.unwrap();
            c.cmd(&[b"SELECT", redis_index(&conn.database).to_string().as_bytes()]).await.unwrap();
            c
        }
    }

    use super::super::resp::{Client, Reply};

    async fn mysql(conn: &DbConn, user: &str, pass: &str, db: &str, sql: &str) -> Result<String, String> {
        let bins = detect_mariadb().unwrap();
        let out = tokio::process::Command::new(&bins.client)
            .args(["--no-defaults", "--protocol=tcp", "-h", &conn.host, "-P", &conn.port.to_string(), "-u", user, "-N", "-B"])
            .arg(db)
            .arg("-e")
            .arg(sql)
            .env("MYSQL_PWD", pass)
            .output()
            .await
            .unwrap();
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }

    #[tokio::test]
    async fn mariadb_lifecycle_accounts_backup_and_restore() {
        if detect_mariadb().is_err() {
            return;
        }
        let dir = temp_dir("maria");
        let spec = live_spec("mariadb", &dir, "shop_user", "shop");
        let log = |_: &str, _: &str| {};
        let cid = crate::databases::start_engine(&spec, &log).await.expect("mariadb starts");
        assert!(cid.starts_with("pid-"));
        assert!(!dir.join("webdep-init.sql").exists(), "the init file with account setup must be removed");
        assert!(crate::databases::engine_pid("mariadb", &dir, spec.port).await.is_some());

        let conn = conn_of(&spec);
        let (u, p) = (spec.db_user.as_str(), spec.db_password.as_str());
        assert_eq!(mysql(&conn, u, p, "shop", "SELECT 1").await.unwrap(), "1");
        assert!(mysql(&conn, u, "wrong", "shop", "SELECT 1").await.is_err(), "wrong password is refused");
        assert!(mysql(&conn, "root", "", "mysql", "SELECT 1").await.is_err(), "root has no open login");
        assert!(mysql(&conn, u, p, "mysql", "SELECT * FROM user").await.is_err(), "the user can't read other databases");

        mysql(&conn, u, p, "shop", "CREATE TABLE items(id INT PRIMARY KEY, name VARCHAR(40)) ENGINE=InnoDB; INSERT INTO items VALUES (1,'apple'),(2,'pear')").await.unwrap();
        let backup = dir.join("backup.dump");
        let info = crate::db_backups::create_dump_for(&conn, &backup).await.expect("dump");
        assert!(info.size > 0);

        mysql(&conn, u, p, "shop", "DELETE FROM items; INSERT INTO items VALUES (9,'junk'); CREATE TABLE extra(x INT)").await.unwrap();
        crate::db_backups::restore_dump_for(&conn, &backup, &info.sha256).await.expect("restore");
        assert_eq!(mysql(&conn, u, p, "shop", "SELECT GROUP_CONCAT(name ORDER BY id) FROM items").await.unwrap(), "apple,pear");
        assert!(mysql(&conn, u, p, "shop", "SELECT * FROM extra").await.is_err(), "restore replaces everything");
        assert!(!backup.with_extension("safety").exists(), "the safety copy is cleaned up");

        // A damaged backup is refused before anything is touched.
        let bad = dir.join("bad.dump");
        std::fs::write(&bad, "CREATE TABLE half(").unwrap();
        assert!(crate::db_backups::restore_dump_for(&conn, &bad, "").await.is_err());
        assert_eq!(mysql(&conn, u, p, "shop", "SELECT COUNT(*) FROM items").await.unwrap(), "2");

        // A broken statement in an otherwise complete dump rolls back to the old data.
        let broken = dir.join("broken.dump");
        std::fs::write(&broken, "DROP TABLE IF EXISTS items;\nTHIS IS NOT SQL;\n-- Dump completed on 2026-01-01\n").unwrap();
        let err = crate::db_backups::restore_dump_for(&conn, &broken, "").await.unwrap_err();
        assert!(err.contains("put back as it was"), "{err}");
        assert_eq!(mysql(&conn, u, p, "shop", "SELECT GROUP_CONCAT(name ORDER BY id) FROM items").await.unwrap(), "apple,pear");

        // Data survives a restart.
        crate::databases::stop_engine("mariadb", &dir, spec.port).await;
        assert!(crate::databases::engine_pid("mariadb", &dir, spec.port).await.is_none());
        crate::databases::start_engine(&spec, &log).await.expect("mariadb restarts");
        assert_eq!(mysql(&conn, u, p, "shop", "SELECT COUNT(*) FROM items").await.unwrap(), "2");
        crate::databases::stop_engine("mariadb", &dir, spec.port).await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn sqlite_file_backup_and_restore() {
        let Some(cli) = detect_sqlite_cli() else { return };
        let dir = temp_dir("sqlite");
        let mut spec = live_spec("sqlite", &dir, "sqlite", "notes");
        spec.port = 0;
        let log = |_: &str, _: &str| {};
        assert_eq!(crate::databases::start_engine(&spec, &log).await.unwrap(), "file");
        let file = sqlite_file(&dir, "notes");
        assert!(file.is_file());
        let run = |sql: &str| {
            let out = std::process::Command::new(&cli).arg(&file).arg(sql).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        };
        run("CREATE TABLE n(id INTEGER PRIMARY KEY, t TEXT); INSERT INTO n(t) VALUES ('one'),('two');");
        let conn = conn_of(&spec);
        let backup = dir.join("backup.dump");
        let info = crate::db_backups::create_dump_for(&conn, &backup).await.expect("dump");
        run("DELETE FROM n; INSERT INTO n(t) VALUES ('junk');");
        crate::db_backups::restore_dump_for(&conn, &backup, &info.sha256).await.expect("restore");
        assert_eq!(run("SELECT group_concat(t) FROM n;"), "one,two");

        let notdb = dir.join("not-a-db.dump");
        std::fs::write(&notdb, "hello world, definitely not sqlite").unwrap();
        assert!(crate::db_backups::restore_dump_for(&conn, &notdb, "").await.is_err());
        assert_eq!(run("SELECT count(*) FROM n;"), "2");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
