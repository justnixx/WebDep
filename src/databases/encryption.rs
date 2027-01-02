//! Encryption of databases that others can reach ("Chosen addresses" and "Everyone").
//!
//! PostgreSQL and MariaDB do it themselves and refuse such a connection without TLS. Redis can't
//! offer TLS outside and plain connections to the apps next to it on one port, so it only listens
//! on this server and the WireGuard network, and a door kept by WebDep takes the TLS connections
//! from outside on the same port.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio_rustls::{rustls, TlsAcceptor};

use super::EngineSpec;

/// A certificate and its private key, as PEM.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Certificate {
    pub cert: String,
    pub key: String,
}

impl Certificate {
    /// A self-signed one: programs that connect from outside can be given it to check the server.
    pub fn new(database_id: i64) -> Result<Certificate, String> {
        let wrong = |e: rcgen::Error| format!("Could not create the database's certificate: {e}");
        let mut params = rcgen::CertificateParams::new(vec![format!("webdep-db-{database_id}")]).map_err(wrong)?;
        params.distinguished_name = rcgen::DistinguishedName::new();
        params.distinguished_name.push(rcgen::DnType::CommonName, format!("webdep-db-{database_id}"));
        params.not_before = rcgen::date_time_ymd(2026, 1, 1);
        params.not_after = rcgen::date_time_ymd(2056, 1, 1);
        let key = rcgen::KeyPair::generate().map_err(wrong)?;
        let cert = params.self_signed(&key).map_err(wrong)?;
        Ok(Certificate { cert: cert.pem(), key: key.serialize_pem() })
    }
}

/// True when more than this server and the WireGuard network may connect.
pub fn is_open(access_mode: &str) -> bool {
    access_mode != "local"
}

fn folder(db_dir: &Path) -> PathBuf {
    db_dir.join("tls")
}

/// Where the server finds its certificate and key.
pub struct Files {
    pub cert: PathBuf,
    pub key: PathBuf,
}

/// Before anything is created: a database others can reach needs a certificate.
pub fn check(spec: &EngineSpec) -> Result<(), String> {
    if is_open(&spec.access_mode) && spec.tls.is_none() {
        return Err("This database can be reached by others, but it has no certificate to encrypt the connections with. Update the panel, then start it again.".into());
    }
    Ok(())
}

/// Before a start: writes the certificate of a database others can reach. Without one it must not
/// start, because its connections could be read on the way.
pub fn prepare(spec: &EngineSpec) -> Result<Option<Files>, String> {
    let dir = folder(&spec.db_dir);
    let _ = std::fs::remove_dir_all(&dir);
    if !is_open(&spec.access_mode) {
        return Ok(None);
    }
    check(spec)?;
    let Some(tls) = &spec.tls else { return Ok(None) };
    let files = Files { cert: dir.join("server.crt"), key: dir.join("server.key") };
    let write = || -> std::io::Result<()> {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(&dir)?;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
        super::engines::write_private(&files.cert, &tls.cert)?;
        super::engines::write_private(&files.key, &tls.key)
    };
    write().map_err(|e| format!("Could not write the database's certificate: {e}"))?;
    Ok(Some(files))
}

/// Notes that the running server encrypts connections from outside.
pub fn mark_running(db_dir: &Path) {
    let _ = std::fs::write(folder(db_dir).join("running"), "");
}

/// Whether the running server was started with encryption. Older WebDep versions did without.
pub fn is_running_encrypted(db_dir: &Path) -> bool {
    folder(db_dir).join("running").is_file()
}

const PG_NOTE: &str = "# WebDep: encryption";

/// `postgresql.conf` with the encryption settings of this start, replacing those of the last one.
pub fn pg_conf(existing: &str, files: Option<&Files>) -> String {
    let mut lines: Vec<String> = existing.lines().filter(|l| !l.ends_with(PG_NOTE)).map(str::to_string).collect();
    let quoted = |p: &Path| p.to_string_lossy().replace('\\', "\\\\").replace('\'', "''");
    match files {
        Some(f) => {
            lines.push(format!("ssl = on {PG_NOTE}"));
            lines.push(format!("ssl_cert_file = '{}' {PG_NOTE}", quoted(&f.cert)));
            lines.push(format!("ssl_key_file = '{}' {PG_NOTE}", quoted(&f.key)));
        }
        None => lines.push(format!("ssl = off {PG_NOTE}")),
    }
    lines.join("\n") + "\n"
}

// ---------------------------------------------------------------------------------------------
// The door in front of Redis
// ---------------------------------------------------------------------------------------------

const MAX_CONNECTIONS: usize = 1000;
const MAX_PER_ADDRESS: usize = 200;
const HANDSHAKE_TIME: Duration = Duration::from_secs(10);
/// How often new addresses of this server are looked for.
const LOOK_AGAIN: Duration = Duration::from_secs(30);

/// Kept next to the database, so the door opens again when WebDep restarts.
#[derive(Clone, Serialize, Deserialize)]
struct Door {
    port: u16,
    access_mode: String,
    allowed_ips: String,
}

static DOORS: LazyLock<Mutex<HashMap<PathBuf, tokio::task::AbortHandle>>> = LazyLock::new(Mutex::default);

impl Door {
    fn lets_in(&self, ip: IpAddr) -> bool {
        self.access_mode == "public"
            || (self.access_mode == "allowlist"
                && self.allowed_ips.split([',', '\n', ';']).filter_map(super::security::parse_valid_ip_or_cidr).any(|cidr| contains(&cidr, ip)))
    }
}

fn contains(cidr: &str, ip: IpAddr) -> bool {
    let (net, bits) = cidr.split_once('/').unwrap_or((cidr, ""));
    let Ok(net) = net.parse::<IpAddr>() else { return false };
    let (net, ip, width) = match (net, ip.to_canonical()) {
        (IpAddr::V4(n), IpAddr::V4(i)) => (u128::from(u32::from(n)), u128::from(u32::from(i)), 32u32),
        (IpAddr::V6(n), IpAddr::V6(i)) => (u128::from(n), u128::from(i), 128),
        _ => return false,
    };
    let bits = if bits.is_empty() { width } else { bits.parse().unwrap_or(width).min(width) };
    bits == 0 || (net ^ ip) >> (width - bits) == 0
}

fn acceptor(db_dir: &Path) -> Result<TlsAcceptor, String> {
    use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
    let dir = folder(db_dir);
    let wrong = |e: &dyn std::fmt::Display| format!("The database's certificate can't be used: {e}");
    let cert = CertificateDer::from_pem_file(dir.join("server.crt")).map_err(|e| wrong(&e))?;
    let key = PrivateKeyDer::from_pem_file(dir.join("server.key")).map_err(|e| wrong(&e))?;
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .and_then(|b| b.with_no_client_auth().with_single_cert(vec![cert], key))
        .map_err(|e| wrong(&e))?;
    Ok(TlsAcceptor::from(Arc::new(config)))
}

/// Addresses of this server that people outside use: neither loopback nor the WireGuard network,
/// where Redis itself listens.
fn outside_addresses() -> Vec<IpAddr> {
    let mut found = Vec::new();
    let mut list: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `list`, which is only read until freeifaddrs below.
    unsafe {
        if libc::getifaddrs(&mut list) != 0 {
            return found;
        }
        let mut at = list;
        while let Some(entry) = at.as_ref() {
            at = entry.ifa_next;
            if entry.ifa_addr.is_null() || std::ffi::CStr::from_ptr(entry.ifa_name).to_bytes() == b"webdep0" {
                continue;
            }
            let ip = match i32::from((*entry.ifa_addr).sa_family) {
                libc::AF_INET => {
                    let a = std::ptr::read_unaligned(entry.ifa_addr.cast::<libc::sockaddr_in>());
                    IpAddr::from(u32::from_be(a.sin_addr.s_addr).to_be_bytes())
                }
                libc::AF_INET6 => IpAddr::from(std::ptr::read_unaligned(entry.ifa_addr.cast::<libc::sockaddr_in6>()).sin6_addr.s6_addr),
                _ => continue,
            };
            let link_local = matches!(ip, IpAddr::V6(v6) if v6.segments()[0] & 0xffc0 == 0xfe80);
            if !ip.is_loopback() && !link_local && !found.contains(&ip) {
                found.push(ip);
            }
        }
        libc::freeifaddrs(list);
    }
    found
}

/// Opens the door of a Redis database that others can reach.
pub async fn open_door(spec: &EngineSpec) -> Result<(), String> {
    let door = Door { port: spec.port, access_mode: spec.access_mode.clone(), allowed_ips: spec.allowed_ips.clone() };
    let text = serde_json::to_string(&door).map_err(|e| e.to_string())?;
    tokio::fs::write(folder(&spec.db_dir).join("door.json"), text).await.map_err(|e| format!("Could not save the access rules: {e}"))?;
    stand_at(&spec.db_dir, door).await
}

pub fn close_door(db_dir: &Path) {
    let _ = std::fs::remove_file(folder(db_dir).join("door.json"));
    if let Some(open) = DOORS.lock().unwrap_or_else(|e| e.into_inner()).remove(db_dir) {
        open.abort();
    }
}

/// After WebDep starts: opens the doors of the databases that kept running.
pub async fn reopen_doors(databases_dir: &Path) {
    let Ok(mut entries) = tokio::fs::read_dir(databases_dir).await else { return };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let db_dir = entry.path();
        let Ok(text) = tokio::fs::read_to_string(folder(&db_dir).join("door.json")).await else { continue };
        let Ok(door) = serde_json::from_str::<Door>(&text) else { continue };
        if let Err(e) = stand_at(&db_dir, door).await {
            tracing::warn!("{}: {e}", db_dir.display());
        }
    }
}

async fn stand_at(db_dir: &Path, door: Door) -> Result<(), String> {
    let tls = acceptor(db_dir)?;
    let before = DOORS.lock().unwrap_or_else(|e| e.into_inner()).remove(db_dir);
    if let Some(before) = before {
        before.abort();
        // Its listeners close when the task ends, just after this.
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let mut first = Vec::new();
    for ip in outside_addresses() {
        match TcpListener::bind((ip, door.port)).await {
            Ok(listener) => first.push((ip, listener)),
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
                return Err(format!("Port {} of {ip} is already used by another program.", door.port));
            }
            Err(e) => tracing::debug!("Not listening on {ip}:{}: {e}", door.port),
        }
    }
    let port = door.port;
    let guard = Arc::new(Guard { door, tls, slots: Arc::new(Semaphore::new(MAX_CONNECTIONS)), per_address: Mutex::default() });
    let task = tokio::spawn(async move {
        // Ends with this task, and with it every listener and connection.
        let mut listeners = tokio::task::JoinSet::new();
        let mut listening: HashMap<tokio::task::Id, IpAddr> = HashMap::new();
        for (ip, listener) in first {
            listening.insert(listeners.spawn(guard.clone().listen(listener)).id(), ip);
        }
        loop {
            tokio::time::sleep(LOOK_AGAIN).await;
            while let Some(ended) = listeners.try_join_next_with_id() {
                listening.remove(&ended.map_or_else(|e| e.id(), |(id, ())| id));
            }
            for ip in outside_addresses() {
                if !listening.values().any(|known| *known == ip) {
                    if let Ok(listener) = TcpListener::bind((ip, port)).await {
                        listening.insert(listeners.spawn(guard.clone().listen(listener)).id(), ip);
                    }
                }
            }
        }
    });
    DOORS.lock().unwrap_or_else(|e| e.into_inner()).insert(db_dir.to_path_buf(), task.abort_handle());
    Ok(())
}

struct Guard {
    door: Door,
    tls: TlsAcceptor,
    slots: Arc<Semaphore>,
    per_address: Mutex<HashMap<IpAddr, usize>>,
}

/// One connection of an address, counted until it ends.
struct Visit(Arc<Guard>, IpAddr);

impl Visit {
    fn begin(guard: &Arc<Guard>, ip: IpAddr) -> Option<Visit> {
        let mut counts = guard.per_address.lock().unwrap_or_else(|e| e.into_inner());
        let count = counts.entry(ip).or_default();
        if *count >= MAX_PER_ADDRESS {
            return None;
        }
        *count += 1;
        Some(Visit(guard.clone(), ip))
    }
}

impl Drop for Visit {
    fn drop(&mut self) {
        let mut counts = self.0.per_address.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(count) = counts.get_mut(&self.1) {
            *count -= 1;
            if *count == 0 {
                counts.remove(&self.1);
            }
        }
    }
}

impl Guard {
    async fn listen(self: Arc<Self>, listener: TcpListener) {
        let mut inside = tokio::task::JoinSet::new();
        loop {
            while inside.try_join_next().is_some() {}
            let (stream, from) = match listener.accept().await {
                Ok(found) => found,
                Err(_) => {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                }
            };
            let ip = from.ip().to_canonical();
            if !self.door.lets_in(ip) {
                continue;
            }
            let Ok(slot) = self.slots.clone().try_acquire_owned() else { continue };
            let Some(visit) = Visit::begin(&self, ip) else { continue };
            let guard = self.clone();
            inside.spawn(async move {
                let _held = (slot, visit);
                let _ = stream.set_nodelay(true);
                // Anything that isn't TLS ends here and never reaches the database.
                let Ok(Ok(mut outside)) = tokio::time::timeout(HANDSHAKE_TIME, guard.tls.accept(stream)).await else { return };
                let Ok(mut redis) = TcpStream::connect(SocketAddr::from(([127, 0, 0, 1], guard.door.port))).await else { return };
                let _ = redis.set_nodelay(true);
                let _ = tokio::io::copy_bidirectional(&mut outside, &mut redis).await;
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn addresses_are_matched_against_the_list() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert!(contains("203.0.113.0/24", ip("203.0.113.9")) && !contains("203.0.113.0/24", ip("203.0.114.9")));
        assert!(contains("203.0.113.9/32", ip("203.0.113.9")) && !contains("203.0.113.9", ip("203.0.113.8")));
        assert!(contains("0.0.0.0/0", ip("8.8.8.8")) && !contains("0.0.0.0/0", ip("2001:db8::1")));
        assert!(contains("2001:db8::/32", ip("2001:db8:1::1")) && contains("203.0.113.9", ip("::ffff:203.0.113.9")));
    }

    #[test]
    fn postgres_settings_are_replaced_not_piled_up() {
        let files = Files { cert: "/d/it's/server.crt".into(), key: "/d/server.key".into() };
        let once = pg_conf("port = 1\n", Some(&files));
        assert!(once.contains("ssl = on ") && once.contains("ssl_cert_file = '/d/it''s/server.crt'"));
        assert_eq!(pg_conf(&once, Some(&files)), once);
        let off = pg_conf(&once, None);
        assert!(off.contains("ssl = off") && !off.contains("ssl = on") && !off.contains("server.key") && off.starts_with("port = 1\n"));
    }

    #[tokio::test]
    async fn the_door_only_lets_encrypted_connections_from_the_list_through() {
        let dir = std::env::temp_dir().join(format!("webdep-door-{}", std::process::id()));
        std::fs::create_dir_all(folder(&dir)).unwrap();
        let pair = Certificate::new(7).unwrap();
        std::fs::write(folder(&dir).join("server.crt"), &pair.cert).unwrap();
        std::fs::write(folder(&dir).join("server.key"), &pair.key).unwrap();
        // Stands in for Redis: repeats what it hears.
        let echo = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = echo.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = echo.accept().await {
                tokio::spawn(async move {
                    let (mut r, mut w) = s.split();
                    let _ = tokio::io::copy(&mut r, &mut w).await;
                });
            }
        });
        let open = |mode: &str, ips: &str| {
            let door = Door { port, access_mode: mode.into(), allowed_ips: ips.into() };
            let guard = Arc::new(Guard { door, tls: acceptor(&dir).unwrap(), slots: Arc::new(Semaphore::new(9)), per_address: Mutex::default() });
            async move {
                let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                let at = listener.local_addr().unwrap();
                tokio::spawn(guard.listen(listener));
                at
            }
        };
        let mut roots = rustls::RootCertStore::empty();
        use rustls::pki_types::{pem::PemObject, CertificateDer, ServerName};
        roots.add(CertificateDer::from_pem_slice(pair.cert.as_bytes()).unwrap()).unwrap();
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let client = tokio_rustls::TlsConnector::from(Arc::new(config));
        let name = || ServerName::try_from("webdep-db-7").unwrap();

        let at = open("allowlist", "127.0.0.1").await;
        let mut tls = client.connect(name(), TcpStream::connect(at).await.unwrap()).await.expect("TLS with the database's certificate");
        tls.write_all(b"PING").await.unwrap();
        let mut heard = [0u8; 4];
        tls.read_exact(&mut heard).await.unwrap();
        assert_eq!(&heard, b"PING");

        let mut plain = TcpStream::connect(at).await.unwrap();
        plain.write_all(b"PING\r\nPING\r\n").await.unwrap();
        let mut got = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), plain.read_to_end(&mut got)).await.expect("closed");
        assert!(!got.windows(4).any(|w| w == b"PING"), "plain text must not reach the database");

        let elsewhere = open("allowlist", "203.0.113.9").await;
        assert!(client.connect(name(), TcpStream::connect(elsewhere).await.unwrap()).await.is_err(), "not on the list");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Real servers, reached the way others reach them: through an outside address of this computer.
    fn live(engine: &str, outside: IpAddr) -> EngineSpec {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        // Not under /tmp on a server: the isolation gives the database a private one.
        let base = if std::fs::create_dir_all("/srv/webdep-tls").is_ok() { PathBuf::from("/srv/webdep-tls") } else { std::env::temp_dir() };
        let db_dir = base.join(format!("{engine}-{port}"));
        std::fs::create_dir_all(&db_dir).unwrap();
        EngineSpec {
            id: 700,
            engine: engine.into(),
            port,
            db_name: if engine == "redis" { "0" } else { "shop" }.into(),
            db_user: "app".into(),
            db_password: "S3cret-pass_word".into(),
            is_superuser: false,
            access_mode: "allowlist".into(),
            allowed_ips: outside.to_string(),
            db_dir: std::fs::canonicalize(&db_dir).unwrap(),
            cpu: 0,
            memory_mb: 0,
            tls: Some(Certificate::new(700).unwrap()),
        }
    }

    async fn can_be_reached(ip: IpAddr) -> bool {
        let listener = TcpListener::bind((ip, 0)).await.unwrap();
        let _client = TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), listener.accept()).await.is_ok()
    }

    fn outside_v4() -> Option<IpAddr> {
        outside_addresses().into_iter().find(|ip| ip.is_ipv4())
    }

    #[tokio::test]
    async fn postgres_refuses_plain_connections_from_outside() {
        let (Some(outside), Ok(bins)) = (outside_v4(), super::super::PgBinaries::detect()) else { return };
        let mut spec = live("postgres", outside);
        let without = EngineSpec { tls: None, ..spec.clone() };
        let log = |_: &str, _: &str| {};
        assert!(super::super::start_engine(&without, &log).await.is_err(), "never open without a certificate");
        super::super::start_engine(&spec, &log).await.expect("starts");
        assert!(is_running_encrypted(&spec.db_dir));
        let connect = |host: String, mode: &'static str, port: u16, root: Option<PathBuf>| {
            let mut cmd = tokio::process::Command::new(&bins.psql);
            cmd.args(["-h", &host, "-p", &port.to_string(), "-U", "app", "-d", "shop", "-Atc", "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()"])
                .env("PGPASSWORD", "S3cret-pass_word")
                .env("PGSSLMODE", mode);
            if let Some(root) = root {
                cmd.env("PGSSLROOTCERT", root);
            }
            async move {
                let out = cmd.output().await.unwrap();
                out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
            }
        };
        let crt = folder(&spec.db_dir).join("server.crt");
        assert_eq!(connect(outside.to_string(), "disable", spec.port, None).await, None, "plain from outside");
        assert_eq!(connect(outside.to_string(), "require", spec.port, None).await.as_deref(), Some("t"));
        assert_eq!(connect(outside.to_string(), "verify-ca", spec.port, Some(crt)).await.as_deref(), Some("t"), "checked with the downloaded certificate");
        assert_eq!(connect("127.0.0.1".into(), "disable", spec.port, None).await.as_deref(), Some("f"), "apps next to it stay as they are");

        super::super::stop_engine("postgres", &spec.db_dir, spec.port).await;
        (spec.access_mode, spec.tls) = ("local".into(), None);
        super::super::start_engine(&spec, &log).await.expect("starts again, only for this server");
        assert!(!is_running_encrypted(&spec.db_dir));
        assert_eq!(connect(outside.to_string(), "require", spec.port, None).await, None);
        super::super::stop_engine("postgres", &spec.db_dir, spec.port).await;
        std::fs::remove_dir_all(&spec.db_dir).ok();
    }

    #[tokio::test]
    async fn redis_only_answers_encrypted_from_outside() {
        let Some(outside) = outside_v4() else { return };
        if super::super::engines::detect_redis().is_err() {
            return;
        }
        let spec = live("redis", outside);
        let log = |_: &str, _: &str| {};
        super::super::start_engine(&spec, &log).await.expect("starts");
        assert!(super::super::resp::ping("127.0.0.1", spec.port, "app", &spec.db_password).await.is_ok(), "apps next to it stay as they are");
        assert!(super::super::resp::ping(&outside.to_string(), spec.port, "app", &spec.db_password).await.is_err(), "plain from outside");

        let ping = |at: SocketAddr| {
            let spec = spec.clone();
            async move {
            use rustls::pki_types::{pem::PemObject, CertificateDer, ServerName};
            let mut roots = rustls::RootCertStore::empty();
            roots.add(CertificateDer::from_pem_slice(spec.tls.as_ref().unwrap().cert.as_bytes()).unwrap()).unwrap();
            let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_root_certificates(roots)
                .with_no_client_auth();
            let stream = TcpStream::connect(at).await.ok()?;
            let mut tls = tokio_rustls::TlsConnector::from(Arc::new(config)).connect(ServerName::try_from("webdep-db-700").unwrap(), stream).await.ok()?;
            tls.write_all(format!("AUTH app {}\r\nPING\r\n", spec.db_password).as_bytes()).await.ok()?;
            let mut heard = [0u8; 12];
            tls.read_exact(&mut heard).await.ok()?;
            Some(String::from_utf8_lossy(&heard).to_string())
            }
        };
        let answer = Some("+OK\r\n+PONG\r\n");
        let door = Door { port: spec.port, access_mode: "public".into(), allowed_ips: String::new() };
        let guard = Arc::new(Guard { door, tls: acceptor(&spec.db_dir).unwrap(), slots: Arc::new(Semaphore::new(9)), per_address: Mutex::default() });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let near = listener.local_addr().unwrap();
        tokio::spawn(guard.listen(listener));
        assert_eq!(ping(near).await.as_deref(), answer, "through a door to the real Redis");

        // A Mac's firewall holds back connections to programs it doesn't know, such as this test.
        let at = SocketAddr::from((outside, spec.port));
        if can_be_reached(outside).await {
            assert_eq!(ping(at).await.as_deref(), answer);
            // WebDep restarts while Redis keeps running: the door opens again.
            let open = DOORS.lock().unwrap().remove(&spec.db_dir).unwrap();
            open.abort();
            tokio::time::sleep(Duration::from_millis(200)).await;
            assert_eq!(ping(at).await, None);
            reopen_doors(spec.db_dir.parent().unwrap()).await;
            assert_eq!(ping(at).await.as_deref(), answer);
        }
        super::super::stop_engine("redis", &spec.db_dir, spec.port).await;
        assert!(TcpStream::connect(at).await.is_err(), "the door closes with the database");
        std::fs::remove_dir_all(&spec.db_dir).ok();
    }
}
