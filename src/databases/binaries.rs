use std::path::{Path, PathBuf};
use tokio::process::Command;

#[derive(Debug, Clone)]
pub struct PgBinaries {
    pub initdb: PathBuf,
    pub pg_ctl: PathBuf,
    pub psql: PathBuf,
}

impl PgBinaries {
    /// The installation used to create new databases: `PG_BIN_DIR` when set, else the newest one.
    /// For a data folder that already exists use [`PgBinaries::detect_for`].
    pub fn detect() -> Result<Self, String> {
        Self::installed().into_iter().next().ok_or_else(|| {
            "PostgreSQL binaries (pg_ctl, initdb) were not found on this system. Please install PostgreSQL (e.g. 'sudo apt install -y postgresql postgresql-contrib' on Ubuntu/Debian) or set the PG_BIN_DIR environment variable.".to_string()
        })
    }

    /// The installation that can open `data_dir`. PostgreSQL only starts on data created by the
    /// same major version, so installing a newer one must not change what runs existing data.
    /// A folder without data yet gets [`PgBinaries::detect`].
    pub fn detect_for(data_dir: &Path) -> Result<Self, String> {
        let Some(major) = data_major_version(data_dir)? else {
            return Self::detect();
        };
        Self::pick_for_major(Self::installed(), major)
    }

    /// The installed binaries of one major version.
    pub fn for_major(major: u32) -> Result<Self, String> {
        Self::installed()
            .into_iter()
            .find(|b| b.major_version() == Some(major))
            .ok_or_else(|| format!("PostgreSQL {major} isn't installed."))
    }

    fn pick_for_major(installed: Vec<Self>, major: u32) -> Result<Self, String> {
        let mut found: Vec<u32> = Vec::new();
        for bins in installed {
            match bins.major_version() {
                Some(v) if v == major => return Ok(bins),
                Some(v) if !found.contains(&v) => found.push(v),
                _ => {}
            }
        }
        let have = if found.is_empty() {
            "no PostgreSQL server is installed".to_string()
        } else {
            let list: Vec<String> = found.iter().map(u32::to_string).collect();
            format!("only version {} is installed", list.join(", "))
        };
        Err(format!(
            "This data was created by PostgreSQL {major}, but {have}. The data is safe and was not changed. \
             Install PostgreSQL {major} again next to the other version (on Ubuntu/Debian: sudo apt install postgresql-{major}), \
             or set PG_BIN_DIR to the folder that holds its pg_ctl."
        ))
    }

    /// The newest installed client tools. `pg_dump` can read servers of its own version or older,
    /// and `pg_restore` can read backups made by its own version or older, so the newest always fits.
    pub fn newest_tools() -> Result<Self, String> {
        let first = Self::detect()?;
        let newest = Self::installed()
            .into_iter()
            .filter(|b| b.psql.is_file())
            .filter_map(|b| b.major_version().map(|v| (v, b)))
            // The first of equal versions wins, so PG_BIN_DIR keeps its priority.
            .reduce(|best, next| if next.0 > best.0 { next } else { best });
        Ok(newest.map_or(first, |(_, b)| b))
    }

    /// Major version of these binaries (`pg_ctl --version`).
    pub fn major_version(&self) -> Option<u32> {
        let mut cmd = std::process::Command::new(&self.pg_ctl);
        cmd.arg("--version").stdin(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let out = cmd.output().ok()?;
        parse_major_version(&String::from_utf8_lossy(&out.stdout))
    }

    /// Every installation on this server, in order of preference: `PG_BIN_DIR`, the standard
    /// folders (newest first), then `PATH`.
    pub(crate) fn installed() -> Vec<Self> {
        let mut dirs: Vec<PathBuf> = Vec::new();
        if let Ok(dir) = std::env::var("PG_BIN_DIR") {
            if !dir.trim().is_empty() {
                dirs.push(PathBuf::from(dir.trim()));
            }
        }

        #[cfg(windows)]
        for base in [r"C:\Program Files\PostgreSQL", r"C:\Program Files (x86)\PostgreSQL"] {
            if let Ok(entries) = std::fs::read_dir(base) {
                let mut versions: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
                versions.sort_by(|a, b| b.cmp(a));
                dirs.extend(versions.into_iter().map(|v| v.join("bin")));
            }
        }

        #[cfg(unix)]
        {
            const VERSIONS: std::ops::RangeInclusive<u32> = 12..=30;
            dirs.extend(VERSIONS.rev().map(|v| PathBuf::from(format!("/usr/lib/postgresql/{v}/bin"))));
            dirs.extend(VERSIONS.rev().map(|v| PathBuf::from(format!("/usr/pgsql-{v}/bin"))));
            for brew in ["/opt/homebrew", "/usr/local"] {
                dirs.extend(VERSIONS.rev().map(|v| PathBuf::from(format!("{brew}/opt/postgresql@{v}/bin"))));
            }
            dirs.extend(["/opt/homebrew/bin", "/usr/local/pgsql/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
        }

        if let Some(path_var) = std::env::var_os("PATH") {
            dirs.extend(std::env::split_paths(&path_var));
        }

        let mut seen = std::collections::HashSet::new();
        dirs.into_iter()
            .filter(|d| seen.insert(d.clone()))
            .filter_map(|d| Self::from_dir(&d))
            .collect()
    }

    pub fn from_dir(dir: &Path) -> Option<Self> {
        let ext = if cfg!(windows) { ".exe" } else { "" };
        let pg_ctl = dir.join(format!("pg_ctl{}", ext));
        let initdb = dir.join(format!("initdb{}", ext));
        let psql = dir.join(format!("psql{}", ext));

        if pg_ctl.is_file() && initdb.is_file() {
            Some(Self {
                initdb,
                pg_ctl,
                psql,
            })
        } else {
            None
        }
    }
}

/// First number of a version text such as `pg_ctl (PostgreSQL) 16.4 (Ubuntu ...)`.
fn parse_major_version(text: &str) -> Option<u32> {
    let version = text.split_whitespace().find(|w| w.starts_with(|c: char| c.is_ascii_digit()))?;
    let digits: String = version.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// Major version that created a data folder, or `None` when it holds no data yet. A version file
/// that is there but can't be read is an error: guessing could start the wrong server.
pub fn data_major_version(data_dir: &Path) -> Result<Option<u32>, String> {
    let file = data_dir.join("PG_VERSION");
    match std::fs::read_to_string(&file) {
        Ok(text) => parse_major_version(&text)
            .map(Some)
            .ok_or_else(|| format!("{} doesn't hold a PostgreSQL version", file.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        // The panel can run as a user that can't read the folder; `None` keeps the old behaviour.
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            tracing::warn!("Can't read {}: {e}. Using the default PostgreSQL version.", file.display());
            Ok(None)
        }
        Err(e) => Err(format!("Can't read {}: {e}", file.display())),
    }
}

#[cfg(unix)]
pub fn is_running_as_root() -> bool {
    #[cfg(unix)]
    {
        std::process::Command::new("id")
            .arg("-u")
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim() == "0")
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        false
    }
}

pub fn make_pg_server_command(prog: &Path, args: &[&str]) -> Command {
    #[cfg(unix)]
    {
        if is_running_as_root() {
            let has_pg_user = std::process::Command::new("id")
                .arg("postgres")
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false);

            if has_pg_user {
                let runuser_bin = if Path::new("/sbin/runuser").exists() {
                    "/sbin/runuser"
                } else if Path::new("/usr/sbin/runuser").exists() {
                    "/usr/sbin/runuser"
                } else {
                    "runuser"
                };

                let mut cmd = Command::new(runuser_bin);
                cmd.arg("-u").arg("postgres").arg("--").arg(prog);
                for a in args {
                    cmd.arg(a);
                }
                return cmd;
            }
        }
    }
    let mut cmd = Command::new(prog);
    for a in args {
        cmd.arg(a);
    }
    // Give PostgreSQL its own hidden console. Sharing WebDep's console ties the server to it: once
    // WebDep is stopped, the still-running postmaster cannot start new backend processes (they die
    // with 0xC0000142) and shuts itself down on the next connection.
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    cmd
}

/// Like `make_pg_server_command`, but for a managed database in `db_dir`: on Linux, when isolation
/// is on and the panel runs as root, the command runs in its own mount/IPC/UTS namespaces where
/// only `db_dir` is visible (the panel's data folder and every other database are hidden), as the
/// `postgres` user. Everywhere else it is the same as `make_pg_server_command`.
pub fn make_isolated_pg_command(prog: &Path, args: &[&str], db_dir: &Path) -> Command {
    #[cfg(target_os = "linux")]
    {
        use crate::runtime::isolation as iso;
        if iso::configured().is_some() && iso::unavailable_reason().is_none() {
            if let Some(identity) = iso::postgres_identity() {
                let canon = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
                let own = canon(db_dir);
                let cwd = std::env::current_dir().map(|d| canon(&d)).unwrap_or_default();
                let data = std::env::var("DATA_DIR").unwrap_or_else(|_| "./data".to_string());
                let data = canon(&cwd.join(data.trim_start_matches("./")));
                let key = format!("db-{}", own.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
                let plan = iso::Plan::new(&own, &own, &data, &cwd, &key, identity);
                let mut line = iso::shell_quote(&prog.to_string_lossy());
                for a in args {
                    line.push(' ');
                    line.push_str(&iso::shell_quote(a));
                }
                let mut cmd = Command::new("sh");
                cmd.arg("-c").arg(iso::wrap_database(&plan, &line));
                return cmd;
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = db_dir;
    make_pg_server_command(prog, args)
}

pub fn ensure_pg_permissions(_db_dir: &Path, _data_dir: Option<&Path>) {
    #[cfg(unix)]
    {
        if is_running_as_root() {
            ensure_parent_traverse_permissions(_db_dir);
            let _ = std::process::Command::new("chown")
                .args(["-R", "postgres:postgres", &_db_dir.to_string_lossy()])
                .status();
            if let Some(d) = _data_dir {
                let _ = std::process::Command::new("chmod")
                    .args(["0700", &d.to_string_lossy()])
                    .status();
            }
        }
    }
}

#[cfg(unix)]
fn absolutize_existing_or_cwd(path: &Path) -> PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return canon;
    }
    if path.is_absolute() {
        return normalize_lexical_path(path);
    }
    match std::env::current_dir() {
        Ok(cwd) => normalize_lexical_path(&cwd.join(path)),
        Err(_) => normalize_lexical_path(path),
    }
}

#[cfg(any(unix, test))]
fn normalize_lexical_path(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(comp.as_os_str());
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

#[cfg(unix)]
pub fn ensure_parent_traverse_permissions(_path: &Path) {
    #[cfg(unix)]
    {
        if is_running_as_root() {
            let abs = absolutize_existing_or_cwd(_path);
            let mut curr = abs.parent();
            while let Some(dir) = curr {
                if dir == Path::new("/") || dir.as_os_str().is_empty() {
                    break;
                }
                if let Ok(meta) = std::fs::metadata(dir) {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = meta.permissions().mode();
                    if mode & 0o001 == 0 {
                        let new_mode = mode | 0o001;
                        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(new_mode));
                    }
                }
                curr = dir.parent();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_major_versions() {
        assert_eq!(parse_major_version("pg_ctl (PostgreSQL) 16.4 (Ubuntu 16.4-1.pgdg24.04+1)"), Some(16));
        assert_eq!(parse_major_version("pg_ctl (PostgreSQL) 18beta1"), Some(18));
        assert_eq!(parse_major_version("18\n"), Some(18));
        assert_eq!(parse_major_version("not a version"), None);
    }

    #[cfg(unix)]
    fn fake_install(root: &Path, major: u32) -> PgBinaries {
        use std::os::unix::fs::PermissionsExt;
        let dir = root.join(major.to_string());
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["pg_ctl", "initdb", "psql"] {
            let file = dir.join(name);
            std::fs::write(&file, format!("#!/bin/sh\necho '{name} (PostgreSQL) {major}.1'\n")).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        PgBinaries::from_dir(&dir).unwrap()
    }

    #[cfg(unix)]
    #[test]
    fn existing_data_keeps_its_own_postgres_version() {
        let root = std::env::temp_dir().join(format!("webdep-pg-versions-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (v18, v16) = (fake_install(&root, 18), fake_install(&root, 16));
        let both = || vec![v18.clone(), v16.clone()];

        assert_eq!(PgBinaries::pick_for_major(both(), 16).unwrap().pg_ctl, v16.pg_ctl);
        assert_eq!(PgBinaries::pick_for_major(both(), 18).unwrap().pg_ctl, v18.pg_ctl);
        let err = PgBinaries::pick_for_major(vec![v18.clone()], 16).unwrap_err();
        assert!(err.contains("created by PostgreSQL 16") && err.contains("only version 18") && err.contains("postgresql-16"), "{err}");

        let data = root.join("data");
        std::fs::create_dir_all(&data).unwrap();
        assert_eq!(data_major_version(&data).unwrap(), None, "no data yet");
        std::fs::write(data.join("PG_VERSION"), "16\n").unwrap();
        assert_eq!(data_major_version(&data).unwrap(), Some(16));
        std::fs::write(data.join("PG_VERSION"), "").unwrap();
        assert!(data_major_version(&data).is_err(), "an unreadable version is not treated as new data");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn normalize_lexical_path_strips_curdir_and_resolves_parentdir() {
        let p = Path::new("/root/webdep/./data/../data/control-pg");
        let expected = if cfg!(windows) {
            PathBuf::from(r"\root\webdep\data\control-pg")
        } else {
            PathBuf::from("/root/webdep/data/control-pg")
        };
        assert_eq!(normalize_lexical_path(p), expected);
    }
}
