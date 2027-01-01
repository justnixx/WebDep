//! Logs of module installs, updates, version changes and removals (VPS Modules page).
//!
//! Every run has two files in `<data>/logs/modules`: `<id>.json` says what it was and how it ended,
//! `<id>.log` has the full output. Lines are written as they come in, from this server or from the
//! server the module is installed on, so the page can follow a run and read it later.
//!
//! Routes (admins only):
//! - `GET /api/cluster/modules/logs`                  the runs, newest first
//! - `GET /api/cluster/modules/logs/:id?from=N`       the output from byte N on
//! - `GET /api/cluster/modules/logs/:id?download=1`   the whole file

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use axum::extract::{Path as AxPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};

use super::common::{verify_admin, AppState};
use crate::cluster::modules::ModuleInstallResult;

/// Older runs are deleted when there are more.
const KEEP_RUNS: usize = 300;
/// Output after this much is left out; how the run ended is always written.
const MAX_BYTES: u64 = 10_000_000;
/// The most the page gets in one answer. It starts near the end of a longer log.
const PAGE_BYTES: u64 = 400_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Run {
    pub id: String,
    pub node_id: i64,
    pub node_name: String,
    /// What was done, such as `Install Python 3.15.3`.
    pub title: String,
    pub module_ids: Vec<String>,
    pub actor: String,
    pub started_at: i64,
    /// 0 while it runs.
    #[serde(default)]
    pub finished_at: i64,
    /// `running`, `done`, `failed`, or `interrupted` when the panel stopped in between.
    pub status: String,
}

struct Active {
    run: Run,
    file: std::fs::File,
    written: u64,
}

static ACTIVE: LazyLock<Mutex<HashMap<String, Active>>> = LazyLock::new(Default::default);

fn active() -> std::sync::MutexGuard<'static, HashMap<String, Active>> {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner())
}

fn folder(data_dir: &Path) -> PathBuf {
    data_dir.join("logs").join("modules")
}

fn save(dir: &Path, run: &Run) -> std::io::Result<()> {
    let tmp = dir.join(format!("{}.tmp", run.id));
    std::fs::write(&tmp, serde_json::to_vec(run)?)?;
    std::fs::rename(tmp, dir.join(format!("{}.json", run.id)))
}

/// Starts a log and returns its id. Without a disk to write to, the work goes on without one.
pub(crate) fn start(data_dir: &Path, node_id: i64, node_name: &str, title: String, module_ids: &[String], actor: &str) -> Option<String> {
    let dir = folder(data_dir);
    let started_at = crate::db::now();
    let run = Run {
        id: format!("{started_at}-{:08x}", rand::random::<u32>()),
        node_id,
        node_name: node_name.into(),
        title,
        module_ids: module_ids.to_vec(),
        actor: actor.into(),
        started_at,
        finished_at: 0,
        status: "running".into(),
    };
    let begin = || -> std::io::Result<std::fs::File> {
        std::fs::create_dir_all(&dir)?;
        prune(&dir);
        save(&dir, &run)?;
        std::fs::File::create(dir.join(format!("{}.log", run.id)))
    };
    match begin() {
        Ok(file) => {
            let id = run.id.clone();
            active().insert(id.clone(), Active { run, file, written: 0 });
            Some(id)
        }
        Err(e) => {
            tracing::warn!("The module log could not be written: {e}");
            None
        }
    }
}

/// Adds a line of output. `node_id` must be the server the run is for.
pub(crate) fn line(id: &str, node_id: i64, text: &str) {
    let mut runs = active();
    let Some(a) = runs.get_mut(id).filter(|a| a.run.node_id == node_id && a.written <= MAX_BYTES) else { return };
    let text = clean(text);
    a.written += text.len() as u64 + 1;
    let text = if a.written > MAX_BYTES { "[The output is longer than 10 MB. The rest is left out.]".to_string() } else { text };
    let _ = writeln!(a.file, "{text}");
}

/// One line without the colour codes and progress bars meant for a terminal.
fn clean(text: &str) -> String {
    let text = text.trim_end().rsplit('\r').next().unwrap_or("");
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.next_if_eq(&'[').is_some() {
                while chars.next().is_some_and(|c| !c.is_ascii_alphabetic()) {}
            }
        } else if c == '\t' || !c.is_control() {
            out.push(c);
        }
    }
    out
}

pub(crate) fn finish(data_dir: &Path, id: &str, outcome: Result<&[ModuleInstallResult], &str>) {
    let Some(mut a) = active().remove(id) else { return };
    let ok = match outcome {
        Ok(results) => {
            for r in results {
                let _ = writeln!(a.file, "\n{} [{}] {}", if r.success { "✓" } else { "✗" }, r.module_id, r.message);
                // Servers with an older WebDep send no lines while they work, only this.
                if a.written == 0 && !r.output.trim().is_empty() {
                    let _ = writeln!(a.file, "{}", r.output.lines().map(clean).collect::<Vec<_>>().join("\n"));
                }
            }
            results.iter().all(|r| r.success)
        }
        Err(e) => {
            let _ = writeln!(a.file, "\n✗ {e}");
            false
        }
    };
    a.run.finished_at = crate::db::now();
    a.run.status = if ok { "done" } else { "failed" }.into();
    if let Err(e) = save(&folder(data_dir), &a.run) {
        tracing::warn!("The module log could not be finished: {e}");
    }
}

/// Every run, newest first.
fn list(data_dir: &Path) -> Vec<Run> {
    let mut runs = read_all(&folder(data_dir));
    for run in runs.iter_mut().filter(|r| r.status == "running") {
        // Looked up last: a run that ended since the files were read says so in its file.
        if !active().contains_key(&run.id) {
            *run = read(data_dir, &run.id).filter(|r| r.status != "running").unwrap_or(Run { status: "interrupted".into(), ..run.clone() });
        }
    }
    runs
}

fn read(data_dir: &Path, id: &str) -> Option<Run> {
    serde_json::from_slice(&std::fs::read(folder(data_dir).join(format!("{id}.json"))).ok()?).ok()
}

fn read_all(dir: &Path) -> Vec<Run> {
    let files = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path());
    let mut runs: Vec<Run> = files
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .filter_map(|p| serde_json::from_slice(&std::fs::read(p).ok()?).ok())
        .collect();
    runs.sort_by(|a, b| b.started_at.cmp(&a.started_at).then_with(|| b.id.cmp(&a.id)));
    runs
}

fn prune(dir: &Path) {
    let running: Vec<String> = active().keys().cloned().collect();
    for run in read_all(dir).into_iter().skip(KEEP_RUNS - 1).filter(|r| !running.contains(&r.id)) {
        for kind in ["log", "json"] {
            let _ = std::fs::remove_file(dir.join(format!("{}.{kind}", run.id)));
        }
    }
}

fn is_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// Whole lines from byte `from` on, where the next part starts, and how much was left out.
fn read_part(file: &Path, from: u64) -> std::io::Result<(String, u64, u64)> {
    let mut f = std::fs::File::open(file)?;
    let len = f.metadata()?.len();
    let from = from.min(len);
    let start = from.max(len.saturating_sub(PAGE_BYTES));
    f.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    f.take(len - start).read_to_end(&mut bytes)?;
    // A line that is being written comes with the next part, one that was cut in half not at all.
    let first = if start > from { bytes.iter().position(|b| *b == b'\n').map_or(bytes.len(), |i| i + 1) } else { 0 };
    let end = bytes.iter().rposition(|b| *b == b'\n').map_or(first, |i| i + 1).max(first);
    Ok((String::from_utf8_lossy(&bytes[first..end]).into_owned(), start + end as u64, start + first as u64 - from))
}

pub(crate) async fn list_handler(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    verify_admin(&state, &headers).await?;
    let data_dir = state.cluster.data_dir().to_path_buf();
    let runs = tokio::task::spawn_blocking(move || list(&data_dir)).await.map_err(|e| super::common::internal_err(&e))?;
    Ok(Json(serde_json::json!({ "runs": runs })))
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct Part {
    #[serde(default)]
    from: u64,
    #[serde(default)]
    download: u8,
}

pub(crate) async fn read_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<String>,
    Query(part): Query<Part>,
) -> Result<Response, (StatusCode, String)> {
    verify_admin(&state, &headers).await?;
    let missing = || (StatusCode::NOT_FOUND, "This log is no longer there.".to_string());
    if !is_id(&id) {
        return Err(missing());
    }
    let data_dir = state.cluster.data_dir().to_path_buf();
    let file = folder(&data_dir).join(format!("{id}.log"));
    if part.download == 1 {
        let bytes = tokio::fs::read(&file).await.map_err(|_| missing())?;
        let name = format!("attachment; filename=\"webdep-module-{id}.log\"");
        return Ok(([(header::CONTENT_TYPE, "text/plain; charset=utf-8".to_string()), (header::CONTENT_DISPOSITION, name)], bytes).into_response());
    }
    tokio::task::spawn_blocking(move || {
        // The state first: a run that ends in between is then asked for once more.
        let running = active().contains_key(&id);
        let (text, next, skipped) = read_part(&file, part.from).map_err(|_| missing())?;
        let run = read(&data_dir, &id).ok_or_else(missing)?;
        Ok(Json(serde_json::json!({ "text": text, "next": next, "skipped": skipped, "running": running, "status": if running { "running" } else { &run.status } })).into_response())
    })
    .await
    .map_err(|e| super::common::internal_err(&e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("webdep-modlog-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    fn result(success: bool, output: &str) -> ModuleInstallResult {
        ModuleInstallResult { module_id: "git@2.98.0".into(), success, already_installed: false, message: "the end".into(), output: output.into() }
    }

    #[test]
    fn a_run_can_be_followed_and_read_later() {
        let d = dir("run");
        let id = start(&d, 1, "VPS 1", "Install Git 2.98.0".into(), &["git@2.98.0".into()], "admin").unwrap();
        assert!(is_id(&id));
        let file = folder(&d).join(format!("{id}.log"));
        line(&id, 1, "Downloading");
        line(&id, 2, "another server's line");
        let (text, next, _) = read_part(&file, 0).unwrap();
        assert_eq!(text, "Downloading\n");
        assert_eq!(list(&d)[0].status, "running");

        line(&id, 1, "\u{1b}[1;32m 10%\r 100% done\u{1b}[0m\n");
        finish(&d, &id, Ok(&[result(true, "only for old servers")]));
        let (text, next, _) = read_part(&file, next).unwrap();
        assert_eq!(text, " 100% done\n\n✓ [git@2.98.0] the end\n");
        assert_eq!(read_part(&file, next).unwrap().0, "");
        let run = list(&d).remove(0);
        assert!(run.status == "done" && run.finished_at >= run.started_at);
        line(&id, 1, "too late");
        assert_eq!(read_part(&file, next).unwrap().0, "");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn failures_interruptions_and_old_servers_are_shown() {
        let d = dir("end");
        let new = || start(&d, 1, "VPS 1", "Install".into(), &[], "admin").unwrap();
        let text = |id: &str| read_part(&folder(&d).join(format!("{id}.log")), 0).unwrap().0;
        let failed = new();
        finish(&d, &failed, Err("The server went offline"));
        assert_eq!((read(&d, &failed).unwrap().status.as_str(), text(&failed).as_str()), ("failed", "\n✗ The server went offline\n"));
        let old = new();
        finish(&d, &old, Ok(&[result(false, "apt says no")]));
        assert!(text(&old).contains("apt says no"));
        // The panel stopped while it ran.
        let cut = new();
        active().remove(&cut);
        assert_eq!(list(&d).iter().find(|r| r.id == cut).unwrap().status, "interrupted");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn a_long_log_starts_near_its_end_with_a_whole_line() {
        let d = dir("long");
        std::fs::create_dir_all(&d).unwrap();
        let file = d.join("x.log");
        let all: String = (0..60_000).map(|i| format!("line é {i}\n")).collect();
        std::fs::write(&file, &all).unwrap();
        let (text, next, skipped) = read_part(&file, 0).unwrap();
        assert!(text.starts_with("line é ") && text.ends_with("line é 59999\n") && !text.contains('\u{fffd}'));
        assert_eq!((next, skipped), (all.len() as u64, (all.len() - text.len()) as u64));
        std::fs::write(&file, "whole\nhalf").unwrap();
        assert_eq!(read_part(&file, 0).unwrap(), ("whole\n".into(), 6, 0));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn only_ids_are_accepted_as_file_names() {
        assert!(is_id("1798798401031-00ab12cd"));
        for bad in ["", "..", "../x", "a/b", "1.log"] {
            assert!(!is_id(bad), "{bad}");
        }
    }
}
