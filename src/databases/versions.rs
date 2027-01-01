//! Which installed MariaDB or Redis runs a database.
//!
//! A server can have several versions: the system's own and those installed on the VPS Modules page.
//! The one chosen there is for new databases. Data is only safe with the version that wrote it or a
//! newer one, so a database that exists stays on its version line (11.8, 7.2) while a copy of that
//! line is installed, moves to a newer line when it is not, and never starts on an older one.
//! PostgreSQL has its own, stricter rule in `binaries.rs`.

use std::cmp::Ordering;
use std::path::{Path, PathBuf};

use super::engines::Engine;
use crate::cluster::module_releases::{compare, is_plain_version, version_number};
use crate::cluster::module_versions::{CURRENT, STORE};

/// Written into a database's folder at every start: what runs it, such as `redis 7.2.4`.
const VERSION_FILE: &str = "engine-version";

#[derive(Debug, Clone, PartialEq)]
pub struct EngineCopy {
    pub server: PathBuf,
    pub version: String,
    /// Valkey and Redis went separate ways after 7.2 and can't read each other's newer data.
    pub valkey: bool,
    /// Folder of a version installed by the panel; `None` for the system's own copy.
    pub home: Option<PathBuf>,
}

/// What is known about the version that wrote a database.
#[derive(Debug, Clone, PartialEq)]
struct Written {
    version: String,
    valkey: bool,
    /// False when it comes from the data itself, which can name an earlier version than the last
    /// one that ran it.
    certain: bool,
}

/// `11.8.3` -> `11.8`. Within a line, versions can read each other's data.
fn line(version: &str) -> String {
    version.split('.').take(2).collect::<Vec<_>>().join(".")
}

fn compare_lines(a: &str, b: &str) -> Ordering {
    compare(&line(a), &line(b))
}

fn panel_server(engine: Engine, home: &Path) -> PathBuf {
    home.join(if engine == Engine::MariaDb { "usr/sbin/mariadbd" } else { "bin/redis-server" })
}

/// Every installed copy; the first one is for new databases.
pub fn copies(engine: Engine) -> Vec<EngineCopy> {
    copies_in(engine, Path::new(STORE), super::engines::system_server(engine))
}

fn copies_in(engine: Engine, store: &Path, system: Option<PathBuf>) -> Vec<EngineCopy> {
    let store = store.join(engine.id());
    let mut found: Vec<EngineCopy> = std::fs::read_dir(&store)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let version = e.file_name().into_string().ok().filter(|v| is_plain_version(v))?;
            let server = panel_server(engine, &e.path());
            server.is_file().then(|| EngineCopy { server, version, valkey: false, home: Some(e.path()) })
        })
        .collect();
    found.sort_by(|a, b| compare(&b.version, &a.version));
    if let Some(server) = system {
        let banner = std::process::Command::new(&server).arg("--version").stdin(std::process::Stdio::null()).output();
        let banner = banner.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
        let valkey = banner.to_ascii_lowercase().contains("valkey");
        found.insert(0, EngineCopy { server, version: version_number(&banner).unwrap_or_default(), valkey, home: None });
    }
    let chosen = std::fs::read_link(store.join(CURRENT)).ok().map(|l| store.join(l));
    if let Some(at) = found.iter().position(|c| c.home.is_some() && c.home == chosen) {
        let first = found.remove(at);
        found.insert(0, first);
    }
    found
}

/// The newest copy, whose client and dump tools can talk to every version.
pub fn newest(engine: Engine) -> Option<EngineCopy> {
    copies(engine).into_iter().reduce(|best, c| if compare(&c.version, &best.version).is_gt() { c } else { best })
}

/// The copy that must run the database in `db_dir`.
pub fn for_database(engine: Engine, db_dir: &Path) -> Result<EngineCopy, String> {
    pick(engine, &copies(engine), written_by(engine, db_dir).as_ref()).cloned()
}

/// Remembers which version runs a database now.
pub fn remember(engine: Engine, db_dir: &Path, copy: &EngineCopy) {
    if copy.version.is_empty() {
        return;
    }
    let name = if copy.valkey { "valkey" } else { engine.id() };
    if let Err(e) = std::fs::write(db_dir.join(VERSION_FILE), format!("{name} {}\n", copy.version)) {
        tracing::warn!("Couldn't save the version of the database in {}: {e}", db_dir.display());
    }
}

fn written_by(engine: Engine, db_dir: &Path) -> Option<Written> {
    if let Ok(text) = std::fs::read_to_string(db_dir.join(VERSION_FILE)) {
        if let Some((name, version)) = text.trim().split_once(' ').filter(|(_, v)| is_plain_version(v)) {
            return Some(Written { version: version.into(), valkey: name == "valkey", certain: true });
        }
    }
    let data = db_dir.join("data");
    let from_data = |version: Option<String>, valkey: bool| Some(Written { version: version.unwrap_or_default(), valkey, certain: false });
    match engine {
        Engine::MariaDb if data.join("mysql").is_dir() => {
            let info = ["mariadb_upgrade_info", "mysql_upgrade_info"].iter().find_map(|f| std::fs::read_to_string(data.join(f)).ok());
            from_data(info.and_then(|t| version_number(&t)), false)
        }
        Engine::Redis => {
            let mut dumps = vec![data.join("dump.rdb")];
            let files = std::fs::read_dir(data.join("appendonlydir")).into_iter().flatten().flatten().map(|e| e.path());
            dumps.extend(files.filter(|p| p.to_string_lossy().ends_with(".base.rdb")));
            let found: Vec<(String, bool)> = dumps.iter().filter_map(|p| redis_dump_version(p)).collect();
            let has_data = data.join("appendonlydir").exists() || data.join("dump.rdb").exists() || data.join("appendonly.aof").exists();
            let newest = found.into_iter().max_by(|a, b| compare(&a.0, &b.0));
            if !has_data {
                return None;
            }
            let (version, valkey) = newest.map_or((None, false), |(v, k)| (Some(v), k));
            from_data(version, valkey)
        }
        _ => None,
    }
}

/// The version at the start of a Redis data file: a length, `redis-ver`, a length, `7.2.4`.
fn redis_dump_version(file: &Path) -> Option<(String, bool)> {
    use std::io::Read;
    let mut head = Vec::new();
    std::fs::File::open(file).ok()?.take(256).read_to_end(&mut head).ok()?;
    [("redis-ver", false), ("valkey-ver", true)].iter().find_map(|(name, valkey)| {
        let at = head.windows(name.len()).position(|w| w == name.as_bytes())? + name.len();
        let length = usize::from(*head.get(at)?);
        let version = String::from_utf8(head.get(at + 1..at + 1 + length)?.to_vec()).ok()?;
        is_plain_version(&version).then_some((version, *valkey))
    })
}

fn can_read(engine: Engine, copy: &EngineCopy, data: &Written) -> bool {
    let same_kind = engine != Engine::Redis || copy.valkey == data.valkey || (copy.valkey && compare_lines(&data.version, "7.2").is_le());
    same_kind && compare_lines(&copy.version, &data.version).is_ge()
}

fn pick<'a>(engine: Engine, copies: &'a [EngineCopy], data: Option<&Written>) -> Result<&'a EngineCopy, String> {
    let first = copies.first().ok_or_else(|| super::engines::not_installed(engine))?;
    let Some(data) = data else { return Ok(first) };
    if !data.certain {
        // Databases from before versions were remembered always ran on the system's copy.
        let system = copies.iter().find(|c| c.home.is_none());
        if let Some(system) = system.filter(|c| data.version.is_empty() || can_read(engine, c, data)) {
            return Ok(system);
        }
        if data.version.is_empty() {
            return Ok(first);
        }
    }
    let usable = || copies.iter().filter(|c| can_read(engine, c, data));
    usable().find(|c| compare_lines(&c.version, &data.version).is_eq() && c.valkey == data.valkey)
        .or_else(|| usable().min_by(|a, b| compare(&a.version, &b.version)))
        .ok_or_else(|| {
            let name = if data.valkey { "Valkey" } else { engine.label() };
            let have: Vec<&str> = copies.iter().map(|c| c.version.as_str()).collect();
            format!(
                "This database was last used with {name} {}, but only {} is installed, which can't read its data. The data is safe and was not changed. \
                 Install {name} {} again in Admin Panel > VPS Modules > Versions.",
                data.version,
                have.join(", "),
                line(&data.version)
            )
        })
}

/// The engine whose files are in a database's folder.
fn engine_of(db_dir: &Path) -> Option<Engine> {
    if db_dir.join("data/PG_VERSION").is_file() {
        Some(Engine::Postgres)
    } else if db_dir.join("data/mysql").is_dir() {
        Some(Engine::MariaDb)
    } else if db_dir.join("redis.conf").is_file() {
        Some(Engine::Redis)
    } else {
        None
    }
}

/// Folders of this server's databases with their ids.
fn databases(data_dir: &Path) -> Vec<(i64, PathBuf)> {
    let mut found: Vec<(i64, PathBuf)> = std::fs::read_dir(data_dir.join("databases"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| Some((e.file_name().to_str()?.strip_prefix("db-")?.parse().ok()?, e.path())))
        .collect();
    found.sort();
    found
}

/// Who needs the copy at `server`, or any copy when `None`: nothing of it may be removed then.
pub fn used_by(data_dir: &Path, engine: Engine, server: Option<&Path>) -> Vec<String> {
    used_by_with(data_dir, engine, server, &copies(engine))
}

fn same_file(a: &Path, b: &Path) -> bool {
    a == b || std::fs::canonicalize(a).is_ok_and(|a| std::fs::canonicalize(b).is_ok_and(|b| a == b))
}

fn used_by_with(data_dir: &Path, engine: Engine, server: Option<&Path>, copies: &[EngineCopy]) -> Vec<String> {
    databases(data_dir)
        .into_iter()
        .filter(|(_, dir)| engine_of(dir) == Some(engine))
        .filter(|(_, dir)| match server {
            None => true,
            Some(server) => pick(engine, copies, written_by(engine, dir).as_ref()).is_ok_and(|c| same_file(&c.server, server)),
        })
        .map(|(id, _)| format!("database #{id}"))
        .collect()
}

/// Who needs PostgreSQL `major`, or any PostgreSQL when `None`.
pub fn postgres_used_by(data_dir: &Path, major: Option<u32>) -> Vec<String> {
    // Data that can't be read counts as in use.
    let needs = |dir: &Path| match super::binaries::data_major_version(dir) {
        Ok(None) => false,
        Ok(found) => major.is_none() || found == major,
        Err(_) => true,
    };
    let mut users: Vec<String> = Vec::new();
    if needs(&data_dir.join("control-pg/pgdata")) {
        users.push("the panel's own data".into());
    }
    users.extend(databases(data_dir).into_iter().filter(|(_, dir)| needs(&dir.join("data"))).map(|(id, _)| format!("database #{id}")));
    users
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn copy(version: &str, home: bool) -> EngineCopy {
        EngineCopy { server: PathBuf::from(format!("/s/{version}/{home}")), version: version.into(), valkey: false, home: home.then(|| version.into()) }
    }

    fn wrote(version: &str, certain: bool) -> Written {
        Written { version: version.into(), valkey: false, certain }
    }

    #[test]
    fn a_database_never_starts_on_an_older_version() {
        let choose = |copies: &[EngineCopy], data: Option<Written>| pick(Engine::MariaDb, copies, data.as_ref()).map(|c| c.version.clone());
        // 10.11 was chosen for new databases; the system has 11.8 and 12.3 is there too.
        let all = [copy("10.11.9", true), copy("11.8.5", false), copy("12.3.4", true)];
        assert_eq!(choose(&all, None).unwrap(), "10.11.9", "a new database");
        assert_eq!(choose(&all, Some(wrote("11.8.3", true))).unwrap(), "11.8.5", "stays on its line");
        assert_eq!(choose(&all, Some(wrote("10.11.2", true))).unwrap(), "10.11.9");
        assert_eq!(choose(&all, Some(wrote("11.4.4", true))).unwrap(), "11.8.5", "the nearest newer one");
        let err = choose(&all, Some(wrote("13.1.2", true))).unwrap_err();
        assert!(err.contains("13.1.2") && err.contains("was not changed"), "{err}");

        // From before versions were remembered: the system's copy ran it, whatever the data says.
        assert_eq!(choose(&all, Some(wrote("10.11.2", false))).unwrap(), "11.8.5");
        assert_eq!(choose(&all, Some(wrote("", false))).unwrap(), "11.8.5");
        assert_eq!(choose(&all, Some(wrote("12.3.1", false))).unwrap(), "12.3.4", "the system's can't read it");
        assert!(choose(&[], None).is_err());
    }

    #[test]
    fn valkey_and_redis_data_are_kept_apart() {
        let valkey = EngineCopy { valkey: true, ..copy("9.1.0", false) };
        let all = [copy("8.12.2", true), valkey, copy("7.2.4", true)];
        let choose = |version: &str, by_valkey: bool| {
            pick(Engine::Redis, &all, Some(&Written { version: version.into(), valkey: by_valkey, certain: true })).map(|c| c.version.as_str())
        };
        assert_eq!(choose("8.1.0", true).unwrap(), "9.1.0");
        assert_eq!(choose("7.4.1", false).unwrap(), "8.12.2");
        assert_eq!(choose("7.2.1", false).unwrap(), "7.2.4");
        assert!(choose("9.9.0", true).is_err());
    }

    #[test]
    fn installed_copies_and_their_users_are_found() {
        let root = std::env::temp_dir().join(format!("webdep-engver-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let script = |path: &Path, says: &str| {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, format!("#!/bin/sh\necho '{says}'\n")).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        let system = root.join("usr/redis-server");
        script(&system, "Redis server v=7.4.2 sha=00000000:0 malloc=jemalloc bits=64");
        for v in ["7.2.4", "8.12.2"] {
            script(&root.join(format!("store/redis/{v}/bin/redis-server")), v);
        }
        let list = || copies_in(Engine::Redis, &root.join("store"), Some(system.clone()));
        let versions = |l: Vec<EngineCopy>| l.into_iter().map(|c| c.version).collect::<Vec<_>>();
        assert_eq!(versions(list()), ["7.4.2", "8.12.2", "7.2.4"]);
        std::os::unix::fs::symlink("7.2.4", root.join("store/redis").join(CURRENT)).unwrap();
        assert_eq!(versions(list()), ["7.2.4", "7.4.2", "8.12.2"]);

        // One database remembered on 8.12, one from before, one that holds PostgreSQL 16.
        let db = |id: i64| root.join(format!("data/databases/db-{id}"));
        for id in [1, 2] {
            std::fs::create_dir_all(db(id).join("data")).unwrap();
            std::fs::write(db(id).join("redis.conf"), "").unwrap();
        }
        let eight = list().remove(2);
        remember(Engine::Redis, &db(1), &eight);
        std::fs::write(db(2).join("data/dump.rdb"), b"REDIS0011\xfa\x09redis-ver\x057.2.4\xfa\x0aredis-bits\xc0\x40").unwrap();
        assert_eq!(redis_dump_version(&db(2).join("data/dump.rdb")), Some(("7.2.4".into(), false)));
        std::fs::create_dir_all(db(3).join("data")).unwrap();
        std::fs::write(db(3).join("data/PG_VERSION"), "16\n").unwrap();

        let data = root.join("data");
        let users = |server: &Path| used_by_with(&data, Engine::Redis, Some(server), &list());
        assert_eq!(users(&eight.server), ["database #1"]);
        assert_eq!(users(&system), ["database #2"]);
        assert!(users(&root.join("store/redis/7.2.4/bin/redis-server")).is_empty());
        assert_eq!(used_by_with(&data, Engine::Redis, None, &list()).len(), 2);
        assert_eq!(postgres_used_by(&data, Some(16)), ["database #3"]);
        assert!(postgres_used_by(&data, Some(18)).is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }
}
