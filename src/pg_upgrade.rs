//! Moves the panel's own data to another PostgreSQL major version, newer or older.
//!
//! An admin asks for it in Admin › Panel Database. The panel then backs its database up, leaves a request
//! next to the data and restarts: nothing uses the database during startup, so that is when it moves.
//! To a newer version `pg_upgrade` copies the data into a new folder. It can't go back, so to an older
//! version the data is written out with the newer version's tools and read into an empty database.
//! Both leave the old folder as it is. The row counts of
//! every table must match before the move is accepted; anything else puts the old folder back.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::time::Duration;
use tracing::{error, info, warn};

use crate::databases::binaries::{data_major_version, ensure_pg_permissions, make_pg_server_command, PgBinaries};
use crate::databases::security::{is_process_alive, read_pg_pid, to_clean_path_str};
use crate::pg_control::{self, ControlPgConfig, ControlPgHandle};

const REQUEST_FILE: &str = "upgrade-request.json";
const RESULT_FILE: &str = "upgrade-result.json";
const NEW_DIR: &str = "pgdata-new";
/// The data on its way to an older version. Holds secrets, so it never outlives the move.
const DUMP_FILE: &str = "pgdata-move.sql";
/// Oldest version the data can be moved to. Earlier ones are not tried with the panel.
const OLDEST_TARGET: u32 = 14;
const OLD_PREFIX: &str = "pgdata-old-";
/// A new copy that was not accepted, on its way to being deleted.
const FAILED_DIR: &str = "pgdata-failed";
/// An old copy an admin deleted. Renamed first, so half a folder is never taken for usable data.
const DELETING_PREFIX: &str = "pgdata-deleting-";
/// Room for the new server's own files, on top of a full copy of the data.
const SPARE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Serialize, Deserialize)]
struct Request {
    to: u32,
}

/// How the last move ended.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub ok: bool,
    pub from: u32,
    pub to: u32,
    pub message: String,
    pub finished_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// False when the panel uses its own `DATABASE_URL`, which it must not touch.
    pub managed: bool,
    /// Version that runs the panel's data now.
    pub version: Option<u32>,
    /// Other installed versions the data can move to, newest first.
    pub targets: Vec<u32>,
    /// Newer installed version that can't be used, because the current one was uninstalled.
    pub blocked_target: Option<u32>,
    pub last_result: Option<Outcome>,
    /// Copies of the data from before earlier moves.
    pub old_copies: Vec<OldCopy>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct OldCopy {
    pub name: String,
    pub bytes: u64,
}

fn control_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("control-pg")
}

fn tool(bins: &PgBinaries, name: &str) -> PathBuf {
    bins.pg_ctl.with_file_name(name)
}

fn old_copies(control: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(control)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.starts_with(OLD_PREFIX))
        .collect();
    names.sort();
    names
}

/// Runs a few programs to ask their version: call it from a thread that may block.
pub fn status(data_dir: &Path) -> Status {
    let control = control_dir(data_dir);
    let managed = !std::env::var("DATABASE_URL").is_ok_and(|v| !v.trim().is_empty());
    let version = managed.then(|| data_major_version(&control.join("pgdata")).ok().flatten()).flatten();
    let (targets, blocked_target) = version.map_or((Vec::new(), None), |v| {
        let installed = PgBinaries::installed().into_iter().filter_map(|b| b.major_version().map(|m| (m, b))).collect();
        targets(v, installed)
    });
    let last_result = std::fs::read_to_string(control.join(RESULT_FILE)).ok().and_then(|t| serde_json::from_str(&t).ok());
    let old_copies = old_copies(&control)
        .into_iter()
        .map(|name| OldCopy { bytes: crate::monitor::get_path_disk_size_fresh(&control.join(&name)), name })
        .collect();
    Status { managed, version, targets, blocked_target, last_result, old_copies }
}

/// The versions data of version `from` can move to, and the newest one that is only out of reach
/// because `from` itself is not installed: the move starts the data with its own version first.
fn targets(from: u32, installed: Vec<(u32, PgBinaries)>) -> (Vec<u32>, Option<u32>) {
    let current = installed.iter().find(|(v, _)| *v == from).map(|(_, b)| b);
    let can_write_out = current.is_some_and(|b| b.psql.is_file() && tool(b, "pg_dump").is_file());
    let mut found: Vec<u32> = installed
        .iter()
        .filter(|(v, b)| if *v > from { tool(b, "pg_upgrade").is_file() } else { *v < from && *v >= OLDEST_TARGET && can_write_out })
        .map(|(v, _)| *v)
        .collect();
    found.sort_unstable_by(|a, b| b.cmp(a));
    found.dedup();
    if current.is_some() {
        (found, None)
    } else {
        (Vec::new(), found.first().copied())
    }
}

/// Deletes one copy kept from an earlier move. Refuses while the panel's own data is not clearly in
/// place, because the copy could then be the only one left. Blocking.
pub fn delete_old_copy(data_dir: &Path, name: &str) -> Result<(), String> {
    let control = control_dir(data_dir);
    // Only names found in the folder count, so a name can never point anywhere else.
    if !old_copies(&control).iter().any(|n| n == name) {
        return Err("This copy no longer exists.".into());
    }
    if control.join(REQUEST_FILE).exists() {
        return Err("The panel's data is about to be moved. Try again after that.".into());
    }
    let pgdata = control.join("pgdata");
    if !matches!(data_major_version(&pgdata), Ok(Some(_))) || !read_pg_pid(&pgdata).is_some_and(is_process_alive) {
        return Err("The panel's own database was not found running, so the old copy was kept.".into());
    }
    let copy = control.join(name);
    if !std::fs::symlink_metadata(&copy).is_ok_and(|m| m.is_dir()) {
        return Err(format!("{} is not a folder, so it was left alone.", copy.display()));
    }
    if read_pg_pid(&copy).is_some_and(is_process_alive) {
        return Err("A database may still be running from this copy, so it was kept.".into());
    }
    let going = unused_name(&control, &format!("{DELETING_PREFIX}{}", &name[OLD_PREFIX.len()..]));
    std::fs::rename(&copy, &going).map_err(|e| format!("Couldn't delete the old copy: {e}"))?;
    std::fs::remove_dir_all(&going).map_err(|e| format!("Only part of the old copy could be deleted. The rest is in {}: {e}", going.display()))
}

/// Finishes deletions that a restart cut off.
fn finish_deletions(control: &Path) {
    for entry in std::fs::read_dir(control).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with(DELETING_PREFIX) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Asks for the move at the next start of the panel.
pub fn request(data_dir: &Path, to: u32) -> Result<(), String> {
    let text = serde_json::to_string(&Request { to }).map_err(|e| e.to_string())?;
    std::fs::write(control_dir(data_dir).join(REQUEST_FILE), text).map_err(|e| format!("Couldn't save the request: {e}"))
}

/// Called at every start, before the panel's database is opened. Never stops the panel: a move that
/// fails leaves the old data in place and is reported in Admin › Panel Database.
pub async fn run_if_requested(data_dir: &Path) {
    let control = control_dir(data_dir);
    stop_unfinished_copy(&control).await;
    let _ = tokio::fs::remove_file(control.join(DUMP_FILE)).await;
    recover_interrupted_swap(&control);
    finish_deletions(&control);

    let request_file = control.join(REQUEST_FILE);
    let Ok(text) = tokio::fs::read_to_string(&request_file).await else { return };
    // Removed first: a move that breaks the start must not be tried again and again.
    if let Err(e) = tokio::fs::remove_file(&request_file).await {
        warn!("Not moving the panel's database: can't remove {}: {e}", request_file.display());
        return;
    }
    let Ok(Request { to }) = serde_json::from_str(&text) else { return };
    let Ok(Some(from)) = data_major_version(&control.join("pgdata")) else { return };
    if to == from {
        return;
    }

    info!("Moving the panel's database from PostgreSQL {from} to {to}. The panel opens when this is done.");
    let bins = PgBinaries::for_major(from).and_then(|old| Ok((old, PgBinaries::for_major(to)?)));
    let result = match bins {
        Ok((old, new)) => move_data(&control, &old, &new, from).await,
        Err(e) => Err(e),
    };
    let outcome = match result {
        Ok(kept) => Outcome {
            ok: true,
            from,
            to,
            message: format!("Moved to PostgreSQL {to}. The old data is kept in {}.", kept.display()),
            finished_at: crate::db::now(),
        },
        Err(e) => Outcome {
            ok: false,
            from,
            to,
            message: failure_message(&control, from, to, &e),
            finished_at: crate::db::now(),
        },
    };
    if outcome.ok {
        info!("{}", outcome.message);
    } else {
        error!("Couldn't move the panel's database to PostgreSQL {to}. {}", outcome.message);
    }
    if let Ok(text) = serde_json::to_string_pretty(&outcome) {
        let _ = tokio::fs::write(control.join(RESULT_FILE), text).await;
    }
}

/// The panel was killed while it filled a new database: that one still runs, on the panel's port.
async fn stop_unfinished_copy(control: &Path) {
    let fresh = control.join(NEW_DIR);
    let Ok(Some(major)) = data_major_version(&fresh) else { return };
    let Ok(raw) = tokio::fs::read_to_string(control.join("conn.json")).await else { return };
    let Ok(cfg) = serde_json::from_str::<ControlPgConfig>(&raw) else { return };
    // After a reboot the saved process number can belong to another program, so look at the port too.
    let runs = read_pg_pid(&fresh).is_some_and(is_process_alive) && tokio::net::TcpStream::connect(("127.0.0.1", cfg.port)).await.is_ok();
    if !runs {
        return;
    }
    match PgBinaries::for_major(major) {
        Ok(bins) => {
            if let Err(e) = stop(&bins, &cfg, &fresh).await {
                warn!("An unfinished PostgreSQL move is still running: {e}");
            }
        }
        Err(e) => warn!("An unfinished PostgreSQL move is still running: {e}"),
    }
}

/// The server stopped while the folders were being switched: `pgdata` is missing, or holds no
/// database, and the panel would start empty. Put the old data back. Nothing is deleted.
fn recover_interrupted_swap(control: &Path) {
    let pgdata = control.join("pgdata");
    // Only when the version file is surely missing: a folder that can't be read may be fine.
    if !matches!(pgdata.join("PG_VERSION").try_exists(), Ok(false)) {
        return;
    }
    let Some(old) = newest_old_copy(control) else { return };
    let restore = || {
        if pgdata.exists() {
            std::fs::rename(&pgdata, unused_name(control, FAILED_DIR))?;
        }
        std::fs::rename(&old, &pgdata)
    };
    match restore() {
        Ok(()) => warn!("A PostgreSQL move was interrupted: put {} back", old.display()),
        Err(e) => error!("A PostgreSQL move was interrupted and {} can't be put back: {e}", old.display()),
    }
}

/// The data that was in use last, among the copies kept from earlier moves.
pub fn newest_old_copy(control: &Path) -> Option<PathBuf> {
    old_copies(control)
        .into_iter()
        .map(|n| control.join(n))
        .filter(|p| p.join("PG_VERSION").is_file())
        .max_by_key(|p| std::fs::metadata(p.join("PG_VERSION")).and_then(|m| m.modified()).ok())
}

/// `name` in `control`, with a number added when it is taken.
fn unused_name(control: &Path, name: &str) -> PathBuf {
    let plain = control.join(name);
    if !plain.exists() {
        return plain;
    }
    (2..).map(|n| control.join(format!("{name}-{n}"))).find(|p| !p.exists()).unwrap_or(plain)
}

/// What a failed move means for the panel, judged by the data that is really in place now.
fn failure_message(control: &Path, from: u32, to: u32, reason: &str) -> String {
    let pgdata = control.join("pgdata");
    match (data_major_version(&pgdata), newest_old_copy(control)) {
        (Ok(Some(now)), _) if now == from => format!("The panel stays on PostgreSQL {from} and no data was lost. {reason}"),
        (_, Some(old)) => format!(
            "The move to PostgreSQL {to} failed and the old data couldn't be put back in place. It is safe in {}. \
             To use it, stop the panel and its database, then rename that folder to {}. {reason}",
            old.display(),
            pgdata.display()
        ),
        _ => format!("The move to PostgreSQL {to} failed. Check the data in {}. {reason}", control.display()),
    }
}

async fn run(prog: &Path, args: &[&str], cfg: &ControlPgConfig, cwd: &Path, limit: Duration) -> Result<Output, String> {
    run_with(prog, args, cfg, cwd, limit, Stdio::null(), Stdio::piped()).await
}

async fn run_with(prog: &Path, args: &[&str], cfg: &ControlPgConfig, cwd: &Path, limit: Duration, stdin: Stdio, stdout: Stdio) -> Result<Output, String> {
    let name = prog.file_stem().unwrap_or_default().to_string_lossy().to_string();
    let mut cmd = make_pg_server_command(prog, args);
    cmd.current_dir(cwd).env("PGPASSWORD", &cfg.password).stdin(stdin).stdout(stdout).stderr(Stdio::piped()).kill_on_drop(true);
    // Not `output()`: that one always reads the output itself, also when it should go to a file.
    let work = async { cmd.spawn()?.wait_with_output().await };
    match tokio::time::timeout(limit, work).await {
        Ok(Ok(out)) if out.status.success() => Ok(out),
        Ok(Ok(out)) => {
            let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout).trim(), String::from_utf8_lossy(&out.stderr).trim());
            let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
            Err(format!("{name} failed: {}", lines[lines.len().saturating_sub(8)..].join(" | ")))
        }
        Ok(Err(e)) => Err(format!("{name} couldn't run: {e}")),
        Err(_) => Err(format!("{name} took too long and was stopped.")),
    }
}

/// Rows in every table of the panel's database. Nothing else writes to it during a move.
async fn row_counts(cfg: &ControlPgConfig) -> Result<BTreeMap<String, i64>, String> {
    let pool = pg_control::connect(cfg).await.map_err(|e| format!("Couldn't open the database: {e}"))?;
    let read = async {
        let tables: Vec<String> = sqlx::query_scalar(
            "SELECT format('%I.%I', schemaname, tablename) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')",
        )
        .fetch_all(&pool)
        .await?;
        let mut counts = BTreeMap::new();
        for table in tables {
            let rows: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}")).fetch_one(&pool).await?;
            counts.insert(table, rows);
        }
        Ok::<_, sqlx::Error>(counts)
    }
    .await;
    pool.close().await;
    read.map_err(|e| format!("Couldn't count the rows: {e}"))
}

async fn start(bins: &PgBinaries, cfg: &ControlPgConfig, control: &Path) -> Result<(), String> {
    start_in(bins, cfg, control, &control.join("pgdata")).await
}

async fn start_in(bins: &PgBinaries, cfg: &ControlPgConfig, control: &Path, pgdata: &Path) -> Result<(), String> {
    pg_control::start_control_pg_if_needed(bins, cfg.port, control, pgdata, &control.join("postgresql.log"))
        .await
        .map_err(|e| e.to_string())
}

/// Stops the server in `pgdata` and makes sure it is gone: its files must not be copied or renamed
/// while it still writes to them.
async fn stop(bins: &PgBinaries, cfg: &ControlPgConfig, pgdata: &Path) -> Result<(), String> {
    ControlPgHandle { pg_ctl: bins.pg_ctl.clone(), pgdata_dir: pgdata.to_path_buf(), port: cfg.port }.stop().await;
    for _ in 0..300 {
        if !read_pg_pid(pgdata).is_some_and(is_process_alive) {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    Err("The running database didn't stop.".to_string())
}

/// Since version 18 new data has checksums by default, and `pg_upgrade` needs both sides to agree.
async fn checksum_option(old: &PgBinaries, new_major: u32, cfg: &ControlPgConfig, control: &Path, pgdata: &str) -> Result<Option<&'static str>, String> {
    let out = run(&tool(old, "pg_controldata"), &["-D", pgdata], cfg, control, Duration::from_secs(30)).await?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    // The label is translated on some systems, so an unknown answer counts as "no checksums".
    let on = text.lines().any(|l| l.starts_with("Data page checksum version:") && !l.trim_end().ends_with(" 0"));
    Ok(match (on, new_major >= 18) {
        (true, _) => Some("--data-checksums"),
        (false, true) => Some("--no-data-checksums"),
        (false, false) => None,
    })
}

/// Copies the data to `new`'s version, swaps the folders and checks the result. Returns where the
/// old data is kept. On an error the old data is back in `pgdata`.
async fn move_data(control: &Path, old: &PgBinaries, new: &PgBinaries, from: u32) -> Result<PathBuf, String> {
    let way = if new.major_version().is_some_and(|to| to < from) { Way::WriteOut } else { Way::Upgrade };
    move_data_by(way, control, old, new, from).await
}

#[derive(Clone, Copy, PartialEq)]
enum Way {
    /// `pg_upgrade`, to a newer version.
    Upgrade,
    /// Written out and read in again, to an older one.
    WriteOut,
}

async fn move_data_by(way: Way, control: &Path, old: &PgBinaries, new: &PgBinaries, from: u32) -> Result<PathBuf, String> {
    let control = &tokio::fs::canonicalize(control).await.map_err(|e| e.to_string())?;
    let (pgdata, fresh) = (control.join("pgdata"), control.join(NEW_DIR));
    let raw = tokio::fs::read_to_string(control.join("conn.json")).await.map_err(|e| format!("Can't read conn.json: {e}"))?;
    let cfg: ControlPgConfig = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    if way == Way::Upgrade && !tool(new, "pg_upgrade").is_file() {
        return Err("pg_upgrade isn't installed with the new version.".to_string());
    }
    if fresh.exists() {
        tokio::fs::remove_dir_all(&fresh).await.map_err(|e| format!("Can't remove an unfinished copy: {e}"))?;
    }
    // Written out, the data is on the disk once more until it is read in.
    let copies = if way == Way::WriteOut { 2 } else { 1 };
    let needed = crate::monitor::get_path_disk_size_fresh(&pgdata) * copies + SPARE_BYTES;
    if let Some(free) = crate::backups::free_space_bytes(control).filter(|free| *free < needed) {
        return Err(format!("Not enough free disk space: {} MB needed, {} MB free.", needed >> 20, free >> 20));
    }

    start(old, &cfg, control).await?;
    let before = row_counts(&cfg).await?;
    let written = if way == Way::WriteOut { write_out(control, old, &cfg).await } else { Ok(()) };
    stop(old, &cfg, &pgdata).await?;

    let copied = match (written, way) {
        (Err(e), _) => Err(e),
        (Ok(()), Way::Upgrade) => copy_data(control, old, new, &cfg).await,
        (Ok(()), Way::WriteOut) => read_in(control, old, new, &cfg).await,
    };
    let _ = tokio::fs::remove_file(control.join(DUMP_FILE)).await;
    if let Err(e) = copied {
        let _ = tokio::fs::remove_dir_all(&fresh).await;
        return Err(e);
    }

    let mut kept = control.join(format!("{OLD_PREFIX}{from}"));
    if kept.exists() {
        kept = control.join(format!("{OLD_PREFIX}{from}-{}", crate::db::now() / 1000));
    }
    tokio::fs::rename(&pgdata, &kept).await.map_err(|e| format!("Can't rename the data folder: {e}"))?;
    if let Err(e) = tokio::fs::rename(&fresh, &pgdata).await {
        return Err(put_back(&pgdata, &kept, format!("Can't rename the new data folder: {e}")));
    }

    let checked = async {
        start(new, &cfg, control).await?;
        let after = row_counts(&cfg).await?;
        if after == before {
            Ok(())
        } else {
            Err(format!("The copy didn't have the same rows as the original ({}).", differences(&before, &after)))
        }
    }
    .await;
    if let Err(e) = checked {
        if let Err(still_running) = stop(new, &cfg, &pgdata).await {
            return Err(format!("{e} {still_running}"));
        }
        return Err(put_back(&pgdata, &kept, e));
    }
    Ok(kept)
}

/// The first few tables whose row counts differ, for the message.
fn differences(before: &BTreeMap<String, i64>, after: &BTreeMap<String, i64>) -> String {
    let tables: std::collections::BTreeSet<&String> = before.keys().chain(after.keys()).collect();
    let count = |map: &BTreeMap<String, i64>, table: &String| map.get(table).map_or("missing".to_string(), i64::to_string);
    let differing = tables.into_iter().filter(|t| before.get(*t) != after.get(*t));
    differing.take(5).map(|t| format!("{t}: {} before, {} after", count(before, t), count(after, t))).collect::<Vec<_>>().join("; ")
}

/// Undoes the swap after `reason`, which is returned with what went wrong on the way, if anything.
/// The new copy is only deleted once the old data is back, so stopping halfway loses nothing.
fn put_back(pgdata: &Path, kept: &Path, reason: String) -> String {
    let failed = unused_name(pgdata.parent().unwrap_or(Path::new(".")), FAILED_DIR);
    let undo = || {
        if pgdata.exists() {
            std::fs::rename(pgdata, &failed)?;
        }
        std::fs::rename(kept, pgdata)
    };
    match undo() {
        Ok(()) => {
            let _ = std::fs::remove_dir_all(&failed);
            reason
        }
        Err(e) => format!("{reason} Putting the old data back failed: {e}."),
    }
}

async fn copy_data(control: &Path, old: &PgBinaries, new: &PgBinaries, cfg: &ControlPgConfig) -> Result<(), String> {
    let new_major = new.major_version().ok_or("Can't read the new PostgreSQL version.")?;
    let (pgdata, fresh) = (control.join("pgdata"), control.join(NEW_DIR));
    let (from_dir, to_dir) = (to_clean_path_str(&pgdata), to_clean_path_str(&fresh));
    let checksums = checksum_option(old, new_major, cfg, control, &from_dir).await?;

    tokio::fs::create_dir_all(&fresh).await.map_err(|e| e.to_string())?;
    let options: Vec<&str> = checksums.into_iter().collect();
    pg_control::init_cluster(new, cfg, control, &fresh, &options).await?;

    let (old_bin, new_bin) = (old.pg_ctl.parent(), new.pg_ctl.parent());
    let (Some(old_bin), Some(new_bin)) = (old_bin.map(to_clean_path_str), new_bin.map(to_clean_path_str)) else {
        return Err("Can't find the PostgreSQL folders.".to_string());
    };
    let ports = [free_port()?, free_port()?].map(|p| p.to_string());
    let mut args = vec![
        "-b", &old_bin, "-B", &new_bin, "-d", &from_dir, "-D", &to_dir, "-U", &cfg.user, "-p", &ports[0], "-P", &ports[1],
    ];
    // Socket paths have a short limit, and the data folder can be deep. Only this user may connect.
    args.extend(["--socketdir", "/tmp"]);
    run(&tool(new, "pg_upgrade"), &args, cfg, control, Duration::from_secs(4 * 3600)).await?;
    // pg_upgrade leaves a script that deletes the old data. Nobody should run it by accident.
    let _ = tokio::fs::remove_file(control.join("delete_old_cluster.sh")).await;
    ensure_pg_permissions(control, Some(&fresh));
    Ok(())
}

/// Writes the panel's database to `DUMP_FILE` with the tools of the version that runs it.
async fn write_out(control: &Path, old: &PgBinaries, cfg: &ControlPgConfig) -> Result<(), String> {
    let pool = pg_control::connect(cfg).await.map_err(|e| format!("Couldn't open the database: {e}"))?;
    let others = sqlx::query_scalar::<_, String>("SELECT datname::text FROM pg_database WHERE NOT datistemplate AND datname NOT IN ('postgres', $1)")
        .bind(&cfg.database)
        .fetch_all(&pool)
        .await;
    pool.close().await;
    // Only the panel's database is written out. Anything else would silently stay behind.
    let others = others.map_err(|e| format!("Couldn't list the databases: {e}"))?;
    if !others.is_empty() {
        return Err(format!("The panel's PostgreSQL also holds other databases ({}), which can't be moved to an older version.", others.join(", ")));
    }

    let mut options = tokio::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true).mode(0o600);
    // Opened here and handed over: the tools run as another user when the panel runs as root.
    let file = options.open(control.join(DUMP_FILE)).await.map_err(|e| format!("Can't write the data out: {e}"))?.into_std().await;
    let port = cfg.port.to_string();
    let args = ["-h", "127.0.0.1", "-p", &port, "-U", &cfg.user, "-d", &cfg.database, "--no-owner", "--no-privileges"];
    run_with(&tool(old, "pg_dump"), &args, cfg, control, Duration::from_secs(4 * 3600), Stdio::null(), file.into()).await?;
    match tokio::fs::metadata(control.join(DUMP_FILE)).await {
        Ok(m) if m.len() > 0 => Ok(()),
        _ => Err("The data couldn't be written out.".to_string()),
    }
}

/// Fills a new, empty cluster of `new`'s version from `DUMP_FILE` and stops it again.
async fn read_in(control: &Path, old: &PgBinaries, new: &PgBinaries, cfg: &ControlPgConfig) -> Result<(), String> {
    let new_major = new.major_version().ok_or("Can't read the other PostgreSQL version.")?;
    let fresh = control.join(NEW_DIR);
    let checksums = checksum_option(old, new_major, cfg, control, &to_clean_path_str(&control.join("pgdata"))).await?;
    tokio::fs::create_dir_all(&fresh).await.map_err(|e| e.to_string())?;
    let options: Vec<&str> = checksums.into_iter().collect();
    pg_control::init_cluster(new, cfg, control, &fresh, &options).await?;

    let filled = async {
        start_in(new, cfg, control, &fresh).await?;
        pg_control::ensure_app_database(cfg).await.map_err(|e| e.to_string())?;
        skip_unknown_settings(&control.join(DUMP_FILE), cfg).await?;
        let file = tokio::fs::File::open(control.join(DUMP_FILE)).await.map_err(|e| format!("Can't read the data: {e}"))?.into_std().await;
        let port = cfg.port.to_string();
        let login = ["-X", "-q", "-h", "127.0.0.1", "-p", &port, "-U", &cfg.user, "-d", &cfg.database, "-v", "ON_ERROR_STOP=1"];
        // The psql of the version that wrote the file knows every command in it. All or nothing.
        let args = [&login[..], &["--single-transaction", "-f", "-"]].concat();
        run_with(&old.psql, &args, cfg, control, Duration::from_secs(4 * 3600), file.into(), Stdio::null()).await?;
        // Without statistics the first queries are slow. Not worth failing for.
        let _ = run(&old.psql, &[&login[..], &["-c", "ANALYZE"]].concat(), cfg, control, Duration::from_secs(600)).await;
        Ok(())
    }
    .await;
    // Also after an error: its folder is deleted next.
    let stopped = stop(new, cfg, &fresh).await;
    filled.and(stopped)
}

/// A newer pg_dump starts its file with settings an older server may not know, such as
/// `SET transaction_timeout = 0;`. They only matter while reading it in, so unknown ones are turned
/// into comments of the same length. Nothing after the first lines is touched.
async fn skip_unknown_settings(dump: &Path, cfg: &ControlPgConfig) -> Result<(), String> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};
    let fail = |e: std::io::Error| format!("Can't prepare the data: {e}");
    let mut file = tokio::fs::OpenOptions::new().read(true).write(true).open(dump).await.map_err(fail)?;
    let mut head = Vec::new();
    (&mut file).take(4096).read_to_end(&mut head).await.map_err(fail)?;
    let pool = pg_control::connect(cfg).await.map_err(|e| format!("Couldn't open the new database: {e}"))?;
    let mut result = Ok(());
    for (at, name, len) in leading_settings(&head) {
        let known = sqlx::query_scalar::<_, Option<String>>("SELECT current_setting($1, true)").bind(&name).fetch_one(&pool).await;
        match known {
            Ok(Some(_)) => {}
            Ok(None) => {
                let blank = format!("--{}", " ".repeat(len - 2));
                // Flushed each time: psql reads the file next, and a late write error would be lost.
                result = async {
                    file.seek(SeekFrom::Start(at as u64)).await?;
                    file.write_all(blank.as_bytes()).await?;
                    file.flush().await
                }
                .await
                .map_err(fail);
            }
            Err(e) => result = Err(format!("Couldn't read the new database's settings: {e}")),
        }
        if result.is_err() {
            break;
        }
    }
    pool.close().await;
    result
}

/// Position, name and length of each `SET name = ...;` line before the first line that makes or
/// fills something.
fn leading_settings(head: &[u8]) -> Vec<(usize, String, usize)> {
    let mut found = Vec::new();
    let mut at = 0;
    for line in head.split_inclusive(|b| *b == b'\n') {
        let text = String::from_utf8_lossy(line);
        if ["CREATE ", "COPY ", "ALTER ", "INSERT "].iter().any(|s| text.starts_with(s)) {
            break;
        }
        let body = line.trim_ascii_end();
        if let Some((name, _)) = text.strip_prefix("SET ").filter(|_| body.ends_with(b";")).and_then(|t| t.split_once(" = ")) {
            found.push((at, name.to_string(), body.len()));
        }
        at += line.len();
    }
    found
}

fn free_port() -> Result<u16, String> {
    std::net::TcpListener::bind(("127.0.0.1", 0))
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .map_err(|e| format!("No free port: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Panel {
        root: PathBuf,
        cfg: ControlPgConfig,
        old: PgBinaries,
        new: PgBinaries,
        from: u32,
    }

    /// The oldest and newest installed versions. With only one installed the same steps run from
    /// that version to itself, which `pg_upgrade` allows.
    fn versions() -> (PgBinaries, PgBinaries) {
        let mut all: Vec<(u32, PgBinaries)> = PgBinaries::installed()
            .into_iter()
            .filter(|b| tool(b, "pg_upgrade").is_file())
            .filter_map(|b| b.major_version().map(|v| (v, b)))
            .collect();
        all.sort_by_key(|(v, _)| *v);
        (all.first().unwrap().1.clone(), all.last().unwrap().1.clone())
    }

    async fn panel(name: &str) -> Panel {
        let (old, new) = versions();
        panel_on(name, old, new).await
    }

    async fn panel_on(name: &str, old: PgBinaries, new: PgBinaries) -> Panel {
        let root = std::env::temp_dir().join(format!("webdep-pgmove-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let control = root.join("control-pg");
        std::fs::create_dir_all(control.join("pgdata")).unwrap();
        let from = old.major_version().unwrap();
        println!("moving PostgreSQL {from} to {}", new.major_version().unwrap());
        let cfg = ControlPgConfig { port: free_port().unwrap(), user: "webdep_core".into(), password: "s3cret".into(), database: "webdep_core".into() };
        std::fs::write(control.join("conn.json"), serde_json::to_string(&cfg).unwrap()).unwrap();
        pg_control::init_cluster(&old, &cfg, &control, &control.join("pgdata"), &[]).await.unwrap();
        start(&old, &cfg, &control).await.unwrap();
        pg_control::ensure_app_database(&cfg).await.unwrap();
        let pool = pg_control::connect(&cfg).await.unwrap();
        pg_control::run_migrations(&pool).await.unwrap();
        sqlx::query("INSERT INTO settings(key, value) SELECT 'k' || i, 'válue ' || i FROM generate_series(1, 500) i").execute(&pool).await.unwrap();
        pool.close().await;
        Panel { root, cfg, old, new, from }
    }

    impl Panel {
        fn control(&self) -> PathBuf {
            self.root.join("control-pg")
        }

        async fn setting(&self) -> String {
            let pool = pg_control::connect(&self.cfg).await.unwrap();
            let v = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'k500'").fetch_one(&pool).await.unwrap();
            pool.close().await;
            v
        }

        async fn end(self, bins: &PgBinaries) {
            stop(bins, &self.cfg, &self.control().join("pgdata")).await.unwrap();
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[tokio::test]
    async fn moves_the_data_and_keeps_the_old_copy() {
        let p = panel("ok").await;
        let kept = move_data(&p.control(), &p.old, &p.new, p.from).await.expect("the move");
        assert_eq!(p.setting().await, "válue 500");
        assert_eq!(data_major_version(&p.control().join("pgdata")).unwrap(), p.new.major_version());
        assert_eq!(data_major_version(&kept).unwrap(), Some(p.from));
        assert!(!p.control().join(NEW_DIR).exists() && !p.control().join("delete_old_cluster.sh").exists());

        // The kept copy is complete: it opens with the old version again.
        stop(&p.new, &p.cfg, &p.control().join("pgdata")).await.unwrap();
        assert_eq!(put_back(&p.control().join("pgdata"), &kept, String::new()), "");
        start(&p.old, &p.cfg, &p.control()).await.unwrap();
        assert_eq!(p.setting().await, "válue 500");
        let old = p.old.clone();
        p.end(&old).await;
    }

    /// From the newest installed version to the oldest. With one installed the same steps run from
    /// that version to itself.
    #[tokio::test]
    async fn moves_the_data_to_an_older_version() {
        let (oldest, newest) = versions();
        let p = panel_on("down", newest, oldest).await;
        let pool = pg_control::connect(&p.cfg).await.unwrap();
        // Text that looks like the lines and commands of a dump must arrive unchanged.
        let odd = "SET transaction_timeout = 0;\n\\.\n\\restrict x\n\t'ü' $1";
        sqlx::query("INSERT INTO settings(key, value) VALUES('odd', $1)").bind(odd).execute(&pool).await.unwrap();
        let add_user = "INSERT INTO users(username, password_hash, created_at) VALUES($1, 'x', 1) RETURNING id";
        let first: i64 = sqlx::query_scalar(add_user).bind("one").fetch_one(&pool).await.unwrap();
        pool.close().await;

        let kept = move_data_by(Way::WriteOut, &p.control(), &p.old, &p.new, p.from).await.expect("the move");
        assert_eq!(data_major_version(&p.control().join("pgdata")).unwrap(), p.new.major_version());
        assert_eq!(data_major_version(&kept).unwrap(), Some(p.from));
        assert!(!p.control().join(NEW_DIR).exists() && !p.control().join(DUMP_FILE).exists());
        assert_eq!(p.setting().await, "válue 500");

        // The panel opens it: migrations are known, and new rows get new numbers.
        let pool = pg_control::connect(&p.cfg).await.unwrap();
        pg_control::run_migrations(&pool).await.unwrap();
        let value: String = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'odd'").fetch_one(&pool).await.unwrap();
        assert_eq!(value, odd);
        let second: i64 = sqlx::query_scalar(add_user).bind("two").fetch_one(&pool).await.unwrap();
        assert!(second > first);
        pool.close().await;
        let new = p.new.clone();
        p.end(&new).await;
    }

    #[tokio::test]
    async fn a_failed_move_to_an_older_version_leaves_the_data_running() {
        let (oldest, newest) = versions();
        let p = panel_on("downfail", newest, oldest).await;
        let pool = pg_control::connect(&p.cfg).await.unwrap();
        sqlx::query("CREATE DATABASE someone_elses").execute(&pool).await.unwrap();
        pool.close().await;
        let err = move_data_by(Way::WriteOut, &p.control(), &p.old, &p.new, p.from).await.unwrap_err();
        assert!(err.contains("someone_elses"), "{err}");

        start(&p.old, &p.cfg, &p.control()).await.unwrap();
        let pool = pg_control::connect(&p.cfg).await.unwrap();
        sqlx::query("DROP DATABASE someone_elses").execute(&pool).await.unwrap();
        // Something the other side refuses while the data is read in.
        sqlx::query("CREATE FUNCTION bad(int) RETURNS int IMMUTABLE LANGUAGE plpgsql AS 'BEGIN IF current_setting(''application_name'') = ''psql'' THEN RAISE ''refused here''; END IF; RETURN 1; END'").execute(&pool).await.unwrap();
        sqlx::query("CREATE INDEX bad_index ON settings(bad(length(key)))").execute(&pool).await.unwrap();
        pool.close().await;
        let err = move_data_by(Way::WriteOut, &p.control(), &p.old, &p.new, p.from).await.unwrap_err();
        assert!(err.contains("refused here"), "{err}");
        assert!(old_copies(&p.control()).is_empty() && !p.control().join(NEW_DIR).exists() && !p.control().join(DUMP_FILE).exists());
        start(&p.old, &p.cfg, &p.control()).await.unwrap();
        assert_eq!(p.setting().await, "válue 500");
        let old = p.old.clone();
        p.end(&old).await;
    }

    #[test]
    fn only_the_first_settings_of_a_dump_are_looked_at() {
        let dump = "--\n-- PostgreSQL database dump\n--\n\n\\restrict abc\n\nSET statement_timeout = 0;\nSET transaction_timeout = 0;\nSELECT pg_catalog.set_config('search_path', '', false);\nCREATE TABLE a (b int);\nSET later = 1;\n";
        let found = leading_settings(dump.as_bytes());
        assert_eq!(found.iter().map(|f| f.1.as_str()).collect::<Vec<_>>(), ["statement_timeout", "transaction_timeout"]);
        let (at, _, len) = &found[1];
        assert_eq!(&dump[*at..at + len], "SET transaction_timeout = 0;");
    }

    #[tokio::test]
    async fn settings_the_server_does_not_know_become_comments() {
        let p = panel("unknown").await;
        let dump = p.root.join("unknown.sql");
        let rest = format!("CREATE TABLE a (b int);\nSET made_up_a = 1;\n{}", "x".repeat(9000));
        std::fs::write(&dump, format!("SET made_up_a = 0;\nSET statement_timeout = 0;\nSET made_up_b = 0;\n{rest}")).unwrap();
        skip_unknown_settings(&dump, &p.cfg).await.unwrap();
        let blank = format!("--{}", " ".repeat("SET made_up_a = 0;".len() - 2));
        assert_eq!(std::fs::read_to_string(&dump).unwrap(), format!("{blank}\nSET statement_timeout = 0;\n{blank}\n{rest}"));
        let old = p.old.clone();
        p.end(&old).await;
    }

    #[test]
    fn offers_every_installed_version_the_data_can_move_to() {
        let dir = std::env::temp_dir().join(format!("webdep-pgmove-targets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let installed = |versions: &[u32]| {
            versions
                .iter()
                .map(|v| {
                    let bin = dir.join(v.to_string());
                    std::fs::create_dir_all(&bin).unwrap();
                    let [initdb, pg_ctl, psql] = ["initdb", "pg_ctl", "psql"].map(|n| bin.join(n));
                    let bins = PgBinaries { initdb, pg_ctl, psql };
                    for file in [bins.psql.clone(), tool(&bins, "pg_dump"), tool(&bins, "pg_upgrade")] {
                        std::fs::write(file, "").unwrap();
                    }
                    (*v, bins)
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(targets(18, installed(&[16, 19, 18, 13, 17, 16])), (vec![19, 17, 16], None));
        assert_eq!(targets(18, installed(&[18])), (vec![], None));
        assert_eq!(targets(16, installed(&[18])), (vec![], Some(18)));
        assert_eq!(targets(18, installed(&[16])), (vec![], None), "the running version is gone");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The whole way the panel does it. With one version installed there is nothing to move to, and
    /// the request must be dropped without touching the data.
    #[tokio::test]
    async fn a_request_is_carried_out_once_at_the_next_start() {
        let p = panel("request").await;
        let to = p.new.major_version().unwrap();
        request(&p.root, to).unwrap();
        run_if_requested(&p.root).await;
        assert!(!p.control().join(REQUEST_FILE).exists());

        let after = status(&p.root);
        assert_eq!(after.version, Some(to));
        if to > p.from {
            let result = after.last_result.expect("a result");
            assert!(result.ok && result.from == p.from && result.to == to, "{result:?}");
            assert_eq!(after.old_copies.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), [format!("{OLD_PREFIX}{}", p.from)]);
        } else {
            assert!(after.last_result.is_none() && after.old_copies.is_empty());
        }
        start(&p.new, &p.cfg, &p.control()).await.unwrap();
        assert_eq!(p.setting().await, "válue 500");
        let new = p.new.clone();
        p.end(&new).await;
    }

    #[tokio::test]
    async fn a_failed_move_leaves_the_old_data_running() {
        let p = panel("fail").await;
        // A new version whose pg_upgrade stops with an error.
        let broken = p.root.join("bin");
        std::fs::create_dir_all(&broken).unwrap();
        let real = p.new.pg_ctl.parent().unwrap();
        for entry in std::fs::read_dir(real).unwrap().flatten() {
            if entry.file_name() != "pg_upgrade" {
                std::os::unix::fs::symlink(entry.path(), broken.join(entry.file_name())).unwrap();
            }
        }
        std::fs::write(broken.join("pg_upgrade"), "#!/bin/sh\necho 'Your installation contains a problem'\nexit 1\n").unwrap();
        std::fs::set_permissions(broken.join("pg_upgrade"), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let bad = PgBinaries::from_dir(&broken).unwrap();

        let err = move_data(&p.control(), &p.old, &bad, p.from).await.unwrap_err();
        assert!(err.contains("contains a problem"), "{err}");
        assert!(old_copies(&p.control()).is_empty() && !p.control().join(NEW_DIR).exists());
        start(&p.old, &p.cfg, &p.control()).await.unwrap();
        assert_eq!(p.setting().await, "válue 500");
        let old = p.old.clone();
        p.end(&old).await;
    }

    #[test]
    fn an_interrupted_swap_is_undone() {
        let control = std::env::temp_dir().join(format!("webdep-pgmove-swap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&control);
        std::fs::create_dir_all(control.join("pgdata-old-16")).unwrap();
        std::fs::write(control.join("pgdata-old-16/PG_VERSION"), "16\n").unwrap();
        recover_interrupted_swap(&control);
        assert_eq!(data_major_version(&control.join("pgdata")).unwrap(), Some(16));

        // The new folder was only partly there: still the old data, and nothing is deleted.
        for (leftover, aside) in [(false, "pgdata-failed"), (true, "pgdata-failed-2")] {
            std::fs::rename(control.join("pgdata"), control.join("pgdata-old-16")).unwrap();
            std::fs::create_dir_all(control.join("pgdata")).unwrap();
            if leftover {
                std::fs::write(control.join("pgdata/postgresql.conf"), "x").unwrap();
            }
            recover_interrupted_swap(&control);
            assert_eq!(data_major_version(&control.join("pgdata")).unwrap(), Some(16));
            assert_eq!(control.join(aside).join("postgresql.conf").exists(), leftover);
        }

        // A finished move is left alone.
        std::fs::create_dir_all(control.join("pgdata-old-15")).unwrap();
        recover_interrupted_swap(&control);
        assert_eq!(old_copies(&control), ["pgdata-old-15"]);
        let _ = std::fs::remove_dir_all(&control);
    }

    /// Power was lost while a failed move was being undone. The panel used to open empty here.
    #[tokio::test]
    async fn the_panel_opens_with_its_data_after_a_cut_off_undo() {
        let p = panel("cut").await;
        let c = p.control();
        stop(&p.old, &p.cfg, &c.join("pgdata")).await.unwrap();
        std::fs::rename(c.join("pgdata"), c.join("pgdata-old-1")).unwrap();
        std::fs::create_dir_all(c.join("pgdata")).unwrap();

        run_if_requested(&p.root).await;
        let (pool, _) = pg_control::ensure_local_pg_with_port(&p.root, None).await.expect("the panel's database");
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM settings WHERE key LIKE 'k%'").fetch_one(&pool).await.unwrap();
        pool.close().await;
        assert_eq!(rows, 500);
        let old = p.old.clone();
        p.end(&old).await;
    }

    /// The panel was killed while it filled an older version: that server still holds the panel's port.
    #[tokio::test]
    async fn the_panel_opens_with_its_data_after_a_kill_during_a_move_down() {
        let (oldest, newest) = versions();
        let p = panel_on("kill", newest, oldest).await;
        let c = p.control();
        stop(&p.old, &p.cfg, &c.join("pgdata")).await.unwrap();
        let fresh = c.join(NEW_DIR);
        std::fs::create_dir_all(&fresh).unwrap();
        pg_control::init_cluster(&p.new, &p.cfg, &c, &fresh, &[]).await.unwrap();
        start_in(&p.new, &p.cfg, &c, &fresh).await.unwrap();
        std::fs::write(c.join(DUMP_FILE), "half").unwrap();

        run_if_requested(&p.root).await;
        assert!(!c.join(DUMP_FILE).exists());
        let (pool, _) = pg_control::ensure_local_pg_with_port(&p.root, None).await.expect("the panel's database");
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM settings WHERE key LIKE 'k%'").fetch_one(&pool).await.unwrap();
        pool.close().await;
        assert_eq!(rows, 500);
        let old = p.old.clone();
        p.end(&old).await;
    }

    /// The old data can't be put back by itself: the panel must refuse to start, not start empty.
    #[tokio::test]
    async fn never_starts_empty_while_an_old_copy_exists() {
        let root = std::env::temp_dir().join(format!("webdep-pgmove-empty-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let control = root.join("control-pg");
        std::fs::create_dir_all(control.join("pgdata-old-16")).unwrap();
        std::fs::write(control.join("pgdata-old-16/PG_VERSION"), "16\n").unwrap();
        let err = pg_control::ensure_local_pg_with_port(&root, None).await.err().expect("refused").to_string();
        assert!(err.contains("pgdata-old-16"), "{err}");
        assert!(!control.join("pgdata/PG_VERSION").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_failure_says_where_the_data_really_is() {
        let control = std::env::temp_dir().join(format!("webdep-pgmove-msg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&control);
        let data = |name: &str, version: &str| {
            std::fs::create_dir_all(control.join(name)).unwrap();
            std::fs::write(control.join(name).join("PG_VERSION"), version).unwrap();
        };
        data("pgdata", "16");
        let msg = failure_message(&control, 16, 18, "Why.");
        assert!(msg.contains("stays on PostgreSQL 16") && msg.ends_with("Why."), "{msg}");

        // The new version is still in place, and the old data still aside.
        data("pgdata", "18");
        data("pgdata-old-16", "16");
        let msg = failure_message(&control, 16, 18, "Why.");
        assert!(!msg.contains("stays on") && msg.contains("pgdata-old-16") && msg.ends_with("Why."), "{msg}");
        let _ = std::fs::remove_dir_all(&control);
    }

    #[test]
    fn an_old_copy_is_deleted_only_while_the_panels_data_is_in_use() {
        let root = std::env::temp_dir().join(format!("webdep-pgmove-delete-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let control = root.join("control-pg");
        for (name, version) in [("pgdata", "18"), ("pgdata-old-16", "16"), ("pgdata-old-17", "17")] {
            std::fs::create_dir_all(control.join(name).join("base")).unwrap();
            std::fs::write(control.join(name).join("PG_VERSION"), version).unwrap();
        }
        // The panel's database is not running.
        assert!(delete_old_copy(&root, "pgdata-old-16").is_err());
        assert!(control.join("pgdata-old-16/PG_VERSION").exists());

        // This test stands in for the running server.
        std::fs::write(control.join("pgdata/postmaster.pid"), format!("{}\n", std::process::id())).unwrap();
        for bad in ["pgdata", "../control-pg/pgdata", "pgdata-old-16/../pgdata", "pgdata-old-15", ""] {
            assert!(delete_old_copy(&root, bad).is_err(), "{bad}");
        }
        delete_old_copy(&root, "pgdata-old-16").unwrap();
        assert_eq!(old_copies(&control), ["pgdata-old-17"]);
        assert!(control.join("pgdata/PG_VERSION").exists());

        // A copy that a server still uses stays.
        std::fs::write(control.join("pgdata-old-17/postmaster.pid"), format!("{}\n", std::process::id())).unwrap();
        assert!(delete_old_copy(&root, "pgdata-old-17").is_err());

        std::fs::create_dir_all(control.join("pgdata-deleting-16/base")).unwrap();
        finish_deletions(&control);
        assert!(!control.join("pgdata-deleting-16").exists() && control.join("pgdata-old-17").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_move_is_not_offered_without_the_old_version() {
        let root = std::env::temp_dir().join(format!("webdep-pgmove-offer-{}", std::process::id()));
        std::fs::create_dir_all(root.join("control-pg/pgdata")).unwrap();
        // No server has version 9 in the folders WebDep looks in.
        std::fs::write(root.join("control-pg/pgdata/PG_VERSION"), "9.6\n").unwrap();
        let s = status(&root);
        assert_eq!((s.version, s.targets), (Some(9), vec![]));
        assert_eq!(s.blocked_target, versions().1.major_version());
        let _ = std::fs::remove_dir_all(&root);
    }
}
