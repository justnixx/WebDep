use std::path::Path;
use tokio::process::Command;

/// Parse and validate an IPv4/IPv6 address or CIDR notation so malformed/injected rules cannot enter pg_hba.conf or ufw.
pub fn parse_valid_ip_or_cidr(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Some((ip_str, mask_str)) = s.split_once('/') {
        let addr: std::net::IpAddr = ip_str.parse().ok()?;
        let mask: u8 = mask_str.parse().ok()?;
        let max_mask = if addr.is_ipv4() { 32 } else { 128 };
        if mask > max_mask {
            return None;
        }
        Some(format!("{}/{}", addr, mask))
    } else {
        let addr: std::net::IpAddr = s.parse().ok()?;
        let mask = if addr.is_ipv4() { 32 } else { 128 };
        Some(format!("{}/{}", addr, mask))
    }
}

/// Who may reach a database, checked: the mode, its address list and its domain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DatabaseAccess {
    pub mode: String,
    pub allowed_ips: String,
    pub domain: String,
}

impl DatabaseAccess {
    /// Checks what a person sent. An empty mode means `local`, the safest one. The address list is
    /// kept only for the mode that uses it.
    pub fn parse(mode: &str, allowed_ips: &str, domain: &str) -> Result<Self, String> {
        let mode = match mode.trim() {
            "" | "local" => "local",
            "allowlist" => "allowlist",
            "public" => "public",
            _ => return Err("Choose who can reach the database: only this server, chosen addresses, or everyone.".into()),
        };
        let mut list: Vec<String> = Vec::new();
        if mode == "allowlist" {
            for raw in allowed_ips.split([',', '\n', ';']).map(str::trim).filter(|s| !s.is_empty()) {
                let cidr = parse_valid_ip_or_cidr(raw).ok_or_else(|| format!("\"{raw}\" is not an IP address or a range like 203.0.113.0/24."))?;
                if cidr.ends_with("/0") {
                    return Err(format!("\"{raw}\" lets everyone in. Choose \"Everyone\" if that is what you want."));
                }
                if !list.iter().any(|l| l == raw) {
                    list.push(raw.to_string());
                }
            }
            if list.is_empty() {
                return Err("Enter at least one IP address that may reach the database.".into());
            }
        }
        Ok(Self { mode: mode.into(), allowed_ips: list.join(", "), domain: parse_database_domain(domain)? })
    }
}

/// A host name without scheme, path or port: a database is reached by name and its own port.
fn parse_database_domain(raw: &str) -> Result<String, String> {
    let name = raw.trim().trim_end_matches(['/', '.']).to_lowercase();
    if name.is_empty() {
        return Ok(name);
    }
    let ok = name.len() <= 253
        && name.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        });
    if ok {
        Ok(name)
    } else {
        Err("Enter only the domain name, like db.example.com, without https:// or a port.".into())
    }
}

/// Subnet of the WireGuard mesh between nodes.
pub const MESH_SUBNET: &str = "10.200.0.0/16";

pub fn generate_pg_hba(access_mode: &str, allowed_ips: &str) -> String {
    let mut hba = String::new();
    hba.push_str("# PostgreSQL Client Authentication Configuration File (WebDep Managed)\n");
    hba.push_str("# TYPE  DATABASE        USER            ADDRESS                 METHOD\n");
    hba.push_str("local   all             all                                     trust\n");
    hba.push_str("host    all             all             127.0.0.1/32            scram-sha-256\n");
    hba.push_str("host    all             all             ::1/128                 scram-sha-256\n");
    // Allow encrypted Web-Node WireGuard P2P mesh subnet for cross-node DB connections
    hba.push_str("host    all             all             10.200.0.0/16           scram-sha-256\n");

    if access_mode == "public" {
        // `hostssl`: a connection without encryption matches no line and is refused.
        hba.push_str("hostssl all             all             0.0.0.0/0               scram-sha-256\n");
        hba.push_str("hostssl all             all             ::/0                    scram-sha-256\n");
    } else if access_mode == "allowlist" {
        for raw in allowed_ips.split([',', '\n', ';']) {
            if let Some(cidr) = parse_valid_ip_or_cidr(raw) {
                hba.push_str(&format!("hostssl all             all             {:<23} scram-sha-256\n", cidr));
            }
        }
    }

    hba
}

pub fn to_clean_path_str(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        s
    }
}

/// PID of the database server in `data_dir`: PostgreSQL's `postmaster.pid`, or the `engine.pid`
/// that WebDep tells MariaDB and Redis to write.
pub fn read_pg_pid(data_dir: &Path) -> Option<u32> {
    for name in ["postmaster.pid", "engine.pid"] {
        if let Ok(content) = std::fs::read_to_string(data_dir.join(name)) {
            if let Some(first_line) = content.lines().next() {
                if let Ok(pid) = first_line.trim().parse::<u32>() {
                    return Some(pid);
                }
            }
        }
    }
    None
}

/// When the server started, in milliseconds: line 3 of PostgreSQL's `postmaster.pid`, or the
/// modification time of the `engine.pid` MariaDB and Redis write when they start.
pub fn read_pg_started_at(data_dir: &Path) -> Option<i64> {
    let pid_file = data_dir.join("postmaster.pid");
    if let Ok(content) = std::fs::read_to_string(pid_file) {
        if let Some(third_line) = content.lines().nth(2) {
            if let Ok(secs) = third_line.trim().parse::<i64>() {
                if secs > 0 {
                    return Some(secs * 1000);
                }
            }
        }
    }
    let modified = std::fs::metadata(data_dir.join("engine.pid")).ok()?.modified().ok()?;
    let ms = modified.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
    i64::try_from(ms).ok().filter(|v| *v > 0)
}

const TCP_ONLY_SETTING: &str = "unix_socket_directories = ''";

/// WebDep connects to every PostgreSQL it runs over TCP (127.0.0.1), so turn off the Unix socket.
/// Its default folder (e.g. /var/run/postgresql) belongs to the `postgres` user, and a server
/// started as any other user dies with "could not create lock file ... Permission denied".
/// Idempotent; run before each start.
pub async fn ensure_tcp_only_pg_conf(pgdata_dir: &Path) {
    let conf_path = pgdata_dir.join("postgresql.conf");
    let Ok(existing) = tokio::fs::read_to_string(&conf_path).await else {
        return;
    };
    if existing.lines().any(|l| l.trim() == TCP_ONLY_SETTING) {
        return;
    }
    let mut updated = existing;
    if !updated.ends_with('\n') {
        updated.push('\n');
    }
    updated.push_str("# WebDep: TCP only, no Unix socket (its default folder may not be writable)\n");
    updated.push_str(TCP_ONLY_SETTING);
    updated.push('\n');
    let _ = tokio::fs::write(&conf_path, updated).await;
}

pub async fn wait_for_pg_ready(port: u16, data_dir: &Path, max_wait_ms: u64) -> Option<u32> {
    let start = std::time::Instant::now();
    let addr = format!("127.0.0.1:{}", port);
    while start.elapsed().as_millis() < max_wait_ms as u128 {
        if let Some(pid) = read_pg_pid(data_dir) {
            if is_process_alive(pid) && tokio::net::TcpStream::connect(&addr).await.is_ok() {
                return Some(pid);
            }
        }
        tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
    }
    None
}

pub fn is_process_alive(pid: u32) -> bool {
    crate::runtime::tree::is_pid_alive(pid)
}

pub async fn sync_firewall_rules(port: u16, access_mode: &str, allowed_ips: &str) {
    if port == 0 || !crate::runtime::port::firewall_management_enabled() {
        return;
    }
    {
        // The WireGuard mesh is private and encrypted: other nodes (and the core) may always reach
        // the database over it, whatever the public access mode is.
        let _ = Command::new("sudo")
            .args(["ufw", "allow", "in", "on", "webdep0", "proto", "tcp", "from", MESH_SUBNET, "to", "any", "port", &port.to_string()])
            .output()
            .await;
        // Older releases allowed the range on every interface.
        let _ = Command::new("sudo")
            .args(["ufw", "delete", "allow", "proto", "tcp", "from", MESH_SUBNET, "to", "any", "port", &port.to_string()])
            .output()
            .await;
        if access_mode == "local" {
            let _ = Command::new("sudo").args(["ufw", "delete", "allow", &format!("{}/tcp", port)]).output().await;
        } else if access_mode == "public" {
            let _ = Command::new("sudo").args(["ufw", "allow", &format!("{}/tcp", port)]).output().await;
        } else if access_mode == "allowlist" {
            let _ = Command::new("sudo").args(["ufw", "delete", "allow", &format!("{}/tcp", port)]).output().await;
            for raw in allowed_ips.split(|c| c == ',' || c == '\n' || c == ';') {
                if let Some(cidr) = parse_valid_ip_or_cidr(raw) {
                    let _ = Command::new("sudo")
                        .args(["ufw", "allow", "proto", "tcp", "from", &cidr, "to", "any", "port", &port.to_string()])
                        .output()
                        .await;
                }
            }
        }
    }
}

pub async fn remove_firewall_rules(port: u16, allowed_ips: &str) {
    if port == 0 || !crate::runtime::port::firewall_management_enabled() {
        return;
    }
    {
        let _ = Command::new("sudo").args(["ufw", "delete", "allow", &format!("{}/tcp", port)]).output().await;
        let _ = Command::new("sudo")
            .args(["ufw", "delete", "allow", "proto", "tcp", "from", MESH_SUBNET, "to", "any", "port", &port.to_string()])
            .output()
            .await;
        let _ = Command::new("sudo")
            .args(["ufw", "delete", "allow", "in", "on", "webdep0", "proto", "tcp", "from", MESH_SUBNET, "to", "any", "port", &port.to_string()])
            .output()
            .await;
        for raw in allowed_ips.split(|c| c == ',' || c == '\n' || c == ';') {
            if let Some(cidr) = parse_valid_ip_or_cidr(raw) {
                let _ = Command::new("sudo")
                    .args(["ufw", "delete", "allow", "proto", "tcp", "from", &cidr, "to", "any", "port", &port.to_string()])
                    .output()
                    .await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn tcp_only_conf_is_appended_once() {
        let dir = std::env::temp_dir().join(format!("webdep-tcp-only-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let conf = dir.join("postgresql.conf");
        std::fs::write(&conf, "port = 5432").unwrap();

        ensure_tcp_only_pg_conf(&dir).await;
        ensure_tcp_only_pg_conf(&dir).await;

        let text = std::fs::read_to_string(&conf).unwrap();
        assert!(text.starts_with("port = 5432\n"));
        assert_eq!(text.lines().filter(|l| l.trim() == TCP_ONLY_SETTING).count(), 1);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn database_access_is_checked_and_local_by_default() {
        let parse = DatabaseAccess::parse;
        assert_eq!(parse("", "", "").unwrap().mode, "local");
        let chosen = parse("allowlist", "203.0.113.9\n10.0.0.0/8, 203.0.113.9", " DB.Example.com. ").unwrap();
        assert_eq!((chosen.allowed_ips.as_str(), chosen.domain.as_str()), ("203.0.113.9, 10.0.0.0/8", "db.example.com"));
        assert_eq!(parse("local", "nonsense", "").unwrap().allowed_ips, "");
        for (mode, ips, domain) in [
            ("open", "", ""),
            ("allowlist", " ", ""),
            ("allowlist", "1.2.3.4, all", ""),
            ("allowlist", "0.0.0.0/0", ""),
            ("local", "", "https://db.example.com"),
            ("local", "", "db.example.com:5432"),
            ("local", "", "*.example.com"),
            ("local", "", "db example; rm"),
        ] {
            assert!(parse(mode, ips, domain).is_err(), "{mode} {ips} {domain}");
        }
    }

    #[test]
    fn test_ip_allowlist_validation() {
        assert_eq!(parse_valid_ip_or_cidr("192.168.1.10"), Some("192.168.1.10/32".into()));
        assert_eq!(parse_valid_ip_or_cidr("10.0.0.0/8"), Some("10.0.0.0/8".into()));
        assert_eq!(parse_valid_ip_or_cidr("2001:db8::/32"), Some("2001:db8::/32".into()));
        // Reject pg_hba / ufw directive injection
        assert_eq!(parse_valid_ip_or_cidr("0.0.0.0/0 trust"), None);
        assert_eq!(parse_valid_ip_or_cidr("127.0.0.1/99"), None);
        assert_eq!(parse_valid_ip_or_cidr("all"), None);
    }
}
