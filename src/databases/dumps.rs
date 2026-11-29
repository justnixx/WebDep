//! Backups and restores for MariaDB, Redis and SQLite (PostgreSQL's live in `crate::db_backups`).
//!
//! * MariaDB: a consistent SQL dump (`mariadb-dump --single-transaction`). A restore first takes a
//!   safety copy of the current data, replaces the database and, if loading fails, puts the safety
//!   copy back.
//! * Redis: a logical dump over the network (`SCAN` + `DUMP`), restored with `RESTORE`. Works for
//!   databases on other nodes too, and needs no `redis-cli`. The same safety-copy rule applies.
//! * SQLite: a copy of the file (through `sqlite3 .backup` when the tool is installed).

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::engines::{detect_mariadb, detect_sqlite_cli, redis_index, Engine};
use super::resp::{Client, Reply};
use crate::db_backups::{DbConn, DumpInfo};

const DUMP_TIMEOUT: Duration = Duration::from_secs(6 * 60 * 60);
const REDIS_MAGIC: &[u8] = b"WDREDIS1\n";
const SQLITE_MAGIC: &[u8] = b"SQLite format 3\0";
const MARIADB_DONE_MARK: &str = "-- Dump completed";

fn tail(text: &[u8]) -> String {
    let s = String::from_utf8_lossy(text);
    let t = s.trim();
    let start = t.len().saturating_sub(500);
    let start = (start..=t.len()).find(|i| t.is_char_boundary(*i)).unwrap_or(0);
    t[start..].to_string()
}

fn no_window(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

async fn prepare_part(dest: &Path) -> Result<PathBuf, String> {
    if let Some(dir) = dest.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| format!("Couldn't create the backup folder: {e}"))?;
    }
    let part = crate::backups::part_path(dest);
    let _ = tokio::fs::remove_file(&part).await;
    Ok(part)
}

async fn finalize(part: &Path, dest: &Path) -> Result<DumpInfo, String> {
    tokio::fs::rename(part, dest).await.map_err(|e| format!("Couldn't finish the backup file: {e}"))?;
    let path = dest.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let size = std::fs::metadata(&path).map(|m| m.len()).map_err(|e| e.to_string())?;
        let sha256 = crate::db_backups::sha256_of_file(&path)?;
        Ok(DumpInfo { size, sha256 })
    })
    .await
    .map_err(|e| format!("Checksum task failed: {e}"))?
}

async fn verify_checksum(file: &Path, expected: &str) -> Result<(), String> {
    let path = file.to_path_buf();
    let actual = tokio::task::spawn_blocking(move || crate::db_backups::sha256_of_file(&path))
        .await
        .map_err(|e| format!("Checksum task failed: {e}"))??;
    if !expected.is_empty() && actual != expected {
        return Err("The backup file doesn't match its checksum, so it was not restored. It may be damaged.".to_string());
    }
    Ok(())
}

pub async fn create(conn: &DbConn, dest: &Path) -> Result<DumpInfo, String> {
    match Engine::from_db(&conn.engine) {
        Engine::MariaDb => mariadb_dump(conn, dest).await,
        Engine::Redis => redis_dump(conn, dest).await,
        Engine::Sqlite => sqlite_dump(conn, dest).await,
        Engine::Postgres => Err("PostgreSQL backups use pg_dump".to_string()),
    }
}

pub async fn restore(conn: &DbConn, file: &Path, expected_sha256: &str) -> Result<(), String> {
    verify_checksum(file, expected_sha256).await?;
    match Engine::from_db(&conn.engine) {
        Engine::MariaDb => mariadb_restore(conn, file).await,
        Engine::Redis => redis_restore(conn, file).await,
        Engine::Sqlite => sqlite_restore(conn, file).await,
        Engine::Postgres => Err("PostgreSQL restores use pg_restore".to_string()),
    }
}

// ---------------------------------------------------------------------------------------------
// MariaDB
// ---------------------------------------------------------------------------------------------

fn maria_base(program: &Path, conn: &DbConn) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    cmd.arg("--no-defaults")
        .args(["--protocol=tcp", "-h", &conn.host, "-P", &conn.port.to_string(), "-u", &conn.user])
        .env("MYSQL_PWD", &conn.password)
        .stdin(Stdio::null())
        .kill_on_drop(true);
    no_window(&mut cmd);
    cmd
}

async fn mariadb_dump(conn: &DbConn, dest: &Path) -> Result<DumpInfo, String> {
    let bins = detect_mariadb()?;
    let part = prepare_part(dest).await?;
    let mut cmd = maria_base(&bins.dump, conn);
    cmd.args([
        "--single-transaction",
        "--quick",
        "--routines",
        "--triggers",
        "--events",
        "--skip-lock-tables",
        "--dump-date",
        "--default-character-set=utf8mb4",
    ])
    .arg(format!("--result-file={}", part.display()))
    .arg(&conn.database)
    .stdout(Stdio::null())
    .stderr(Stdio::piped());
    let out = match tokio::time::timeout(DUMP_TIMEOUT, cmd.output()).await {
        Ok(Ok(o)) => o,
        Ok(Err(e)) => {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(format!("Couldn't run mariadb-dump: {e}"));
        }
        Err(_) => {
            let _ = tokio::fs::remove_file(&part).await;
            return Err("The backup took too long and was stopped.".to_string());
        }
    };
    if !out.status.success() {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(format!("mariadb-dump failed: {}", tail(&out.stderr)));
    }
    if !file_ends_with_mark(&part, MARIADB_DONE_MARK).await {
        let _ = tokio::fs::remove_file(&part).await;
        return Err("The dump looks incomplete (no completion marker), so it was discarded.".to_string());
    }
    finalize(&part, dest).await
}

async fn file_ends_with_mark(path: &Path, mark: &str) -> bool {
    let Ok(mut f) = tokio::fs::File::open(path).await else { return false };
    let Ok(len) = f.metadata().await.map(|m| m.len()) else { return false };
    let take = len.min(1024);
    if tokio::io::AsyncSeekExt::seek(&mut f, std::io::SeekFrom::Start(len - take)).await.is_err() {
        return false;
    }
    let mut buf = Vec::new();
    if f.take(take).read_to_end(&mut buf).await.is_err() {
        return false;
    }
    String::from_utf8_lossy(&buf).contains(mark)
}

async fn mariadb_run_sql(conn: &DbConn, sql: &str) -> Result<(), String> {
    let bins = detect_mariadb()?;
    let mut cmd = maria_base(&bins.client, conn);
    cmd.arg("-e").arg(sql).stdout(Stdio::null()).stderr(Stdio::piped());
    let out = tokio::time::timeout(Duration::from_secs(120), cmd.output())
        .await
        .map_err(|_| "MariaDB did not answer in time".to_string())?
        .map_err(|e| format!("Couldn't run the MariaDB client: {e}"))?;
    if !out.status.success() {
        return Err(tail(&out.stderr));
    }
    Ok(())
}

async fn mariadb_wipe(conn: &DbConn) -> Result<(), String> {
    let db = format!("`{}`", conn.database.replace('`', "``"));
    mariadb_run_sql(conn, &format!("DROP DATABASE IF EXISTS {db}; CREATE DATABASE {db} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;")).await
}

async fn mariadb_load(conn: &DbConn, file: &Path) -> Result<(), String> {
    let bins = detect_mariadb()?;
    let input = tokio::fs::File::open(file).await.map_err(|e| format!("Couldn't read the backup file: {e}"))?.into_std().await;
    let mut cmd = maria_base(&bins.client, conn);
    cmd.args(["--max-allowed-packet=256M", "--default-character-set=utf8mb4"])
        .arg(&conn.database)
        .stdin(Stdio::from(input))
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let out = tokio::time::timeout(DUMP_TIMEOUT, cmd.output())
        .await
        .map_err(|_| "The restore took too long and was stopped.".to_string())?
        .map_err(|e| format!("Couldn't run the MariaDB client: {e}"))?;
    if !out.status.success() {
        return Err(tail(&out.stderr));
    }
    Ok(())
}

async fn mariadb_restore(conn: &DbConn, file: &Path) -> Result<(), String> {
    if !file_ends_with_mark(file, MARIADB_DONE_MARK).await {
        return Err("This backup file is incomplete, so it was not restored.".to_string());
    }
    let safety = file.with_extension("safety");
    let _ = tokio::fs::remove_file(&safety).await;
    mariadb_dump(conn, &safety).await.map_err(|e| format!("Couldn't take a safety copy before restoring, so nothing was changed: {e}"))?;
    let result = async {
        mariadb_wipe(conn).await?;
        mariadb_load(conn, file).await
    }
    .await;
    match result {
        Ok(()) => {
            let _ = tokio::fs::remove_file(&safety).await;
            Ok(())
        }
        Err(e) => {
            let back = async {
                mariadb_wipe(conn).await?;
                mariadb_load(conn, &safety).await
            }
            .await;
            let _ = tokio::fs::remove_file(&safety).await;
            match back {
                Ok(()) => Err(format!("The restore failed and the database was put back as it was: {e}")),
                Err(e2) => Err(format!("The restore failed ({e}) and putting the old data back failed too ({e2}).")),
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Redis
// ---------------------------------------------------------------------------------------------

struct Record {
    key: Vec<u8>,
    ttl_ms: i64,
    payload: Vec<u8>,
}

async fn redis_client(conn: &DbConn) -> Result<Client, String> {
    let mut c = Client::connect(&conn.host, conn.port, &conn.user, &conn.password).await?;
    c.cmd(&[b"SELECT", redis_index(&conn.database).to_string().as_bytes()]).await?;
    Ok(c)
}

async fn redis_dump(conn: &DbConn, dest: &Path) -> Result<DumpInfo, String> {
    let part = prepare_part(dest).await?;
    let result = async {
        let mut c = redis_client(conn).await?;
        let file = tokio::fs::File::create(&part).await.map_err(|e| format!("Couldn't create the backup file: {e}"))?;
        let mut out = tokio::io::BufWriter::new(file);
        out.write_all(REDIS_MAGIC).await.map_err(|e| e.to_string())?;
        let (mut cursor, mut count) = (b"0".to_vec(), 0u64);
        loop {
            let reply = c.cmd(&[b"SCAN", &cursor, b"COUNT", b"500"]).await?;
            let Reply::Array(Some(mut parts)) = reply else { return Err("Unexpected SCAN reply".to_string()) };
            if parts.len() != 2 {
                return Err("Unexpected SCAN reply".to_string());
            }
            let keys = match parts.pop() {
                Some(Reply::Array(Some(k))) => k,
                _ => return Err("Unexpected SCAN reply".to_string()),
            };
            cursor = match parts.pop() {
                Some(Reply::Bulk(Some(cur))) => cur,
                _ => return Err("Unexpected SCAN reply".to_string()),
            };
            let keys: Vec<Vec<u8>> = keys.into_iter().filter_map(|k| if let Reply::Bulk(Some(b)) = k { Some(b) } else { None }).collect();
            if !keys.is_empty() {
                let cmds: Vec<Vec<Vec<u8>>> = keys
                    .iter()
                    .flat_map(|k| [vec![b"DUMP".to_vec(), k.clone()], vec![b"PTTL".to_vec(), k.clone()]])
                    .collect();
                c.send_batch(&cmds).await?;
                for key in &keys {
                    let (dump, ttl) = (c.read().await?, c.read().await?);
                    let payload = match dump {
                        Reply::Bulk(Some(p)) => p,
                        Reply::Error(e) => return Err(format!("DUMP failed: {e}")),
                        _ => continue, // the key expired or was deleted meanwhile
                    };
                    let ttl_ms = match ttl {
                        Reply::Int(ms) if ms > 0 => ms,
                        Reply::Int(-2) => continue,
                        _ => -1,
                    };
                    out.write_all(b"K").await.map_err(|e| e.to_string())?;
                    out.write_all(&(key.len() as u32).to_be_bytes()).await.map_err(|e| e.to_string())?;
                    out.write_all(key).await.map_err(|e| e.to_string())?;
                    out.write_all(&ttl_ms.to_be_bytes()).await.map_err(|e| e.to_string())?;
                    out.write_all(&(payload.len() as u32).to_be_bytes()).await.map_err(|e| e.to_string())?;
                    out.write_all(&payload).await.map_err(|e| e.to_string())?;
                    count += 1;
                }
            }
            if cursor == b"0" {
                break;
            }
        }
        out.write_all(b"E").await.map_err(|e| e.to_string())?;
        out.write_all(&count.to_be_bytes()).await.map_err(|e| e.to_string())?;
        out.flush().await.map_err(|e| e.to_string())?;
        Ok::<(), String>(())
    };
    match tokio::time::timeout(DUMP_TIMEOUT, result).await {
        Ok(Ok(())) => finalize(&part, dest).await,
        Ok(Err(e)) => {
            let _ = tokio::fs::remove_file(&part).await;
            Err(format!("Redis backup failed: {e}"))
        }
        Err(_) => {
            let _ = tokio::fs::remove_file(&part).await;
            Err("The backup took too long and was stopped.".to_string())
        }
    }
}

async fn read_record(r: &mut tokio::io::BufReader<tokio::fs::File>, seen: u64) -> Result<Option<Record>, String> {
    let bad = |what: &str| format!("The backup file is damaged ({what}).");
    let mut tag = [0u8; 1];
    r.read_exact(&mut tag).await.map_err(|_| bad("unexpected end"))?;
    match tag[0] {
        b'E' => {
            let mut n = [0u8; 8];
            r.read_exact(&mut n).await.map_err(|_| bad("missing end marker"))?;
            if u64::from_be_bytes(n) != seen {
                return Err(bad("record count mismatch"));
            }
            Ok(None)
        }
        b'K' => {
            let mut len = [0u8; 4];
            r.read_exact(&mut len).await.map_err(|_| bad("key length"))?;
            let klen = u32::from_be_bytes(len) as usize;
            if klen > 512 * 1024 * 1024 {
                return Err(bad("key too large"));
            }
            let mut key = vec![0u8; klen];
            r.read_exact(&mut key).await.map_err(|_| bad("key"))?;
            let mut ttl = [0u8; 8];
            r.read_exact(&mut ttl).await.map_err(|_| bad("expiry"))?;
            r.read_exact(&mut len).await.map_err(|_| bad("value length"))?;
            let plen = u32::from_be_bytes(len) as usize;
            if plen > 512 * 1024 * 1024 {
                return Err(bad("value too large"));
            }
            let mut payload = vec![0u8; plen];
            r.read_exact(&mut payload).await.map_err(|_| bad("value"))?;
            Ok(Some(Record { key, ttl_ms: i64::from_be_bytes(ttl), payload }))
        }
        _ => Err(bad("unknown record")),
    }
}

async fn open_redis_dump(file: &Path) -> Result<tokio::io::BufReader<tokio::fs::File>, String> {
    let f = tokio::fs::File::open(file).await.map_err(|e| format!("Couldn't read the backup file: {e}"))?;
    let mut r = tokio::io::BufReader::new(f);
    let mut magic = vec![0u8; REDIS_MAGIC.len()];
    r.read_exact(&mut magic).await.map_err(|_| "This isn't a WebDep Redis backup.".to_string())?;
    if magic != REDIS_MAGIC {
        return Err("This isn't a WebDep Redis backup.".to_string());
    }
    Ok(r)
}

/// Reads the whole file once to be sure it is complete before anything is touched.
async fn redis_validate(file: &Path) -> Result<u64, String> {
    let mut r = open_redis_dump(file).await?;
    let mut n = 0u64;
    while read_record(&mut r, n).await?.is_some() {
        n += 1;
    }
    Ok(n)
}

async fn redis_load(conn: &DbConn, file: &Path) -> Result<(), String> {
    let mut r = open_redis_dump(file).await?;
    let mut c = redis_client(conn).await?;
    c.cmd(&[b"FLUSHDB"]).await?;
    let (mut seen, mut batch): (u64, Vec<Record>) = (0, Vec::new());
    loop {
        let rec = read_record(&mut r, seen).await?;
        let last = rec.is_none();
        if let Some(rec) = rec {
            seen += 1;
            batch.push(rec);
        }
        if batch.len() >= 200 || (last && !batch.is_empty()) {
            let cmds: Vec<Vec<Vec<u8>>> = batch
                .iter()
                .map(|rec| vec![b"RESTORE".to_vec(), rec.key.clone(), rec.ttl_ms.max(0).to_string().into_bytes(), rec.payload.clone(), b"REPLACE".to_vec()])
                .collect();
            c.send_batch(&cmds).await?;
            for _ in 0..cmds.len() {
                if let Reply::Error(e) = c.read().await? {
                    return Err(format!("RESTORE failed: {e}"));
                }
            }
            batch.clear();
        }
        if last {
            return Ok(());
        }
    }
}

async fn redis_restore(conn: &DbConn, file: &Path) -> Result<(), String> {
    redis_validate(file).await?;
    let safety = file.with_extension("safety");
    let _ = tokio::fs::remove_file(&safety).await;
    redis_dump(conn, &safety).await.map_err(|e| format!("Couldn't take a safety copy before restoring, so nothing was changed: {e}"))?;
    let result = tokio::time::timeout(DUMP_TIMEOUT, redis_load(conn, file)).await.unwrap_or_else(|_| Err("The restore took too long and was stopped.".to_string()));
    match result {
        Ok(()) => {
            let _ = tokio::fs::remove_file(&safety).await;
            Ok(())
        }
        Err(e) => {
            let back = redis_load(conn, &safety).await;
            let _ = tokio::fs::remove_file(&safety).await;
            match back {
                Ok(()) => Err(format!("The restore failed and the database was put back as it was: {e}")),
                Err(e2) => Err(format!("The restore failed ({e}) and putting the old data back failed too ({e2}).")),
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------------------------

fn sqlite_path(conn: &DbConn) -> Result<PathBuf, String> {
    conn.path.clone().ok_or_else(|| "The SQLite file location is unknown.".to_string())
}

async fn sqlite_dump(conn: &DbConn, dest: &Path) -> Result<DumpInfo, String> {
    let src = sqlite_path(conn)?;
    if !src.is_file() {
        return Err("The SQLite database file doesn't exist yet.".to_string());
    }
    let part = prepare_part(dest).await?;
    if let Some(cli) = detect_sqlite_cli() {
        let quoted = part.to_string_lossy().replace('\'', "''");
        let mut cmd = tokio::process::Command::new(cli);
        cmd.arg(&src).arg(format!(".backup '{quoted}'")).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
        no_window(&mut cmd);
        let out = tokio::time::timeout(DUMP_TIMEOUT, cmd.output())
            .await
            .map_err(|_| "The backup took too long and was stopped.".to_string())?
            .map_err(|e| format!("Couldn't run sqlite3: {e}"))?;
        if !out.status.success() {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(format!("sqlite3 backup failed: {}", tail(&out.stderr)));
        }
    } else {
        tokio::fs::copy(&src, &part).await.map_err(|e| format!("Couldn't copy the database file: {e}"))?;
    }
    finalize(&part, dest).await
}

async fn sqlite_header_ok(path: &Path) -> bool {
    let Ok(mut f) = tokio::fs::File::open(path).await else { return false };
    let len = f.metadata().await.map(|m| m.len()).unwrap_or(0);
    if len == 0 {
        return true; // an empty file is an empty database
    }
    let mut head = vec![0u8; SQLITE_MAGIC.len()];
    f.read_exact(&mut head).await.is_ok() && head == SQLITE_MAGIC
}

async fn sqlite_restore(conn: &DbConn, file: &Path) -> Result<(), String> {
    let target = sqlite_path(conn)?;
    if !sqlite_header_ok(file).await {
        return Err("This backup isn't a SQLite database file.".to_string());
    }
    if let Some(cli) = detect_sqlite_cli() {
        let mut cmd = tokio::process::Command::new(cli);
        cmd.arg(file).arg("PRAGMA integrity_check;").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        no_window(&mut cmd);
        if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(600), cmd.output()).await {
            let text = String::from_utf8_lossy(&out.stdout);
            if !out.status.success() || (!text.trim().is_empty() && text.trim() != "ok") {
                return Err(format!("The backup failed SQLite's integrity check: {}", tail(text.as_bytes())));
            }
        }
    }
    if let Some(dir) = target.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| format!("Couldn't prepare the database folder: {e}"))?;
    }
    let staged = target.with_extension("sqlite3.restore");
    tokio::fs::copy(file, &staged).await.map_err(|e| format!("Couldn't copy the backup: {e}"))?;
    if let Err(e) = tokio::fs::rename(&staged, &target).await {
        let _ = tokio::fs::remove_file(&staged).await;
        return Err(format!("Couldn't put the restored file in place: {e}"));
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut name = target.as_os_str().to_os_string();
        name.push(suffix);
        let _ = tokio::fs::remove_file(PathBuf::from(name)).await;
    }
    Ok(())
}
