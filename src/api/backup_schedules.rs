//! Backups the panel makes by itself, daily or weekly, for an app or a database.
//!
//! A schedule only ever removes backups it made: those someone made by hand, and locked ones, stay.
//! An old backup goes only after its replacement is complete.

use std::sync::Arc;
use std::time::Duration;

use axum::{
    extract::{Path as AxPath, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tokio::sync::Semaphore;

use super::common::*;
use super::databases::get_authorized_database;
use crate::app_limits::Kind;

/// Who scheduled backups are made by.
pub(crate) const ACTOR: &str = "schedule";
const DAY_MS: i64 = 24 * 3600 * 1000;
const TICK: Duration = Duration::from_secs(60);
/// Backups made at the same time: many schedules may be due at the same hour.
const AT_ONCE: usize = 2;
/// Failed scheduled backups kept in the list, to see what went wrong.
const KEEP_FAILED: usize = 5;

type ApiResult<T> = Result<T, (StatusCode, String)>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Schedule {
    #[serde(skip)]
    id: i64,
    #[serde(skip)]
    project_id: Option<i64>,
    #[serde(skip)]
    database_id: Option<i64>,
    every_days: i32,
    keep: i32,
    next_run_at: i64,
    last_run_at: Option<i64>,
    last_error: String,
}

const FIELDS: &str = "id, project_id, database_id, every_days, keep, next_run_at, last_run_at, last_error";

fn from_row(r: sqlx::postgres::PgRow) -> Schedule {
    Schedule {
        id: r.get(0),
        project_id: r.get(1),
        database_id: r.get(2),
        every_days: r.get(3),
        keep: r.get(4),
        next_run_at: r.get(5),
        last_run_at: r.get(6),
        last_error: r.get(7),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SchedulePayload {
    every_days: i32,
    keep: i32,
    /// When it runs first (Unix milliseconds). Later runs are at the same time of day.
    first_run_at: i64,
}

/// What a schedule backs up, with the names that differ between apps and databases.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Target {
    kind: Kind,
    id: i64,
}

impl Target {
    fn column(self) -> &'static str {
        if self.kind == Kind::Database { "database_id" } else { "project_id" }
    }

    fn table(self) -> &'static str {
        if self.kind == Kind::Database { "database_backups" } else { "backups" }
    }

    async fn held(self, db: &crate::db::DbPool) -> i64 {
        if self.kind == Kind::Database {
            crate::db_backups::count_held(db, self.id).await
        } else {
            crate::backups::count_held(db, self.id).await
        }
    }

    /// The most backups an admin lets it hold. 0 means no limit.
    async fn limit(self, db: &crate::db::DbPool) -> i64 {
        crate::app_limits::get(db, self.kind, self.id).await.ok().flatten().map_or(0, |l| i64::from(l.backups))
    }

    /// Finished backups the schedule may remove, newest first.
    async fn replaceable(self, db: &crate::db::DbPool) -> Vec<i64> {
        self.made_by_schedule(db, "complete").await
    }

    async fn made_by_schedule(self, db: &crate::db::DbPool, status: &str) -> Vec<i64> {
        let sql = format!(
            "SELECT id FROM {} WHERE {} = $1 AND scheduled AND NOT locked AND status = $2 ORDER BY id DESC",
            self.table(),
            self.column()
        );
        sqlx::query_scalar(&sql).bind(self.id).bind(status).fetch_all(db).await.unwrap_or_default()
    }

    async fn remove(self, state: &AppState, backup_id: i64) {
        let removed = if self.kind == Kind::Database {
            super::db_backups::remove_backup(state, ACTOR, self.id, backup_id).await
        } else {
            super::projects::remove_backup(state, ACTOR, self.id, backup_id).await
        };
        if let Err((_, e)) = removed {
            tracing::warn!("Couldn't remove the old scheduled backup #{backup_id}: {e}");
        }
    }
}

/// The first time after `now` that lies whole periods after `next`.
fn advance(next: i64, every_days: i32, now: i64) -> i64 {
    if next > now {
        return next;
    }
    let step = i64::from(every_days.max(1)) * DAY_MS;
    next + ((now - next) / step + 1) * step
}

async fn load(state: &AppState, target: Target) -> ApiResult<Json<Option<Schedule>>> {
    let sql = format!("SELECT {FIELDS} FROM backup_schedules WHERE {} = $1", target.column());
    let row = sqlx::query(&sql).bind(target.id).fetch_optional(&state.db).await.map_err(|e| internal_err(&e))?;
    Ok(Json(row.map(from_row)))
}

async fn save(state: &AppState, actor: &str, target: Target, payload: SchedulePayload) -> ApiResult<Json<Option<Schedule>>> {
    let bad = |message: String| Err((StatusCode::BAD_REQUEST, message));
    if !matches!(payload.every_days, 1 | 7) {
        return bad("A schedule runs daily or weekly.".into());
    }
    if !(1..=60).contains(&payload.keep) {
        return bad("Keep 1 to 60 backups.".into());
    }
    let limit = target.limit(&state.db).await;
    if limit > 0 && i64::from(payload.keep) > limit {
        return bad(format!("This app may hold {limit} backup(s), so a schedule can't keep {}.", payload.keep));
    }
    let now = crate::db::now();
    if (payload.first_run_at - now).abs() > 8 * DAY_MS {
        return bad("Choose a first run within the next week.".into());
    }
    let sql = format!(
        "INSERT INTO backup_schedules({0}, every_days, keep, next_run_at, created_by) VALUES($1, $2, $3, $4, $5)
         ON CONFLICT({0}) DO UPDATE SET every_days = excluded.every_days, keep = excluded.keep,
             next_run_at = excluded.next_run_at, last_error = ''",
        target.column()
    );
    sqlx::query(&sql)
        .bind(target.id)
        .bind(payload.every_days)
        .bind(payload.keep)
        .bind(advance(payload.first_run_at, payload.every_days, now))
        .bind(actor)
        .execute(&state.db)
        .await
        .map_err(|e| internal_err(&e))?;
    let detail = format!("Backs up {}, keeps {}", if payload.every_days == 1 { "daily" } else { "weekly" }, payload.keep);
    audit(state, actor, target, &detail).await;
    load(state, target).await
}

async fn remove(state: &AppState, actor: &str, target: Target) -> ApiResult<Json<serde_json::Value>> {
    let sql = format!("DELETE FROM backup_schedules WHERE {} = $1", target.column());
    sqlx::query(&sql).bind(target.id).execute(&state.db).await.map_err(|e| internal_err(&e))?;
    audit(state, actor, target, "Turned off").await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn audit(state: &AppState, actor: &str, target: Target, detail: &str) {
    if target.kind == Kind::Database {
        log_audit(state, actor, "db.backup.schedule", Some(&database_tag(target.id)), Some(detail)).await;
    } else {
        let name = state.projects.get(target.id).await.ok().flatten().map(|p| p.name);
        log_audit_project(state, Some(target.id), actor, "backup.schedule", name.as_deref(), Some(detail)).await;
    }
}

async fn project_target(state: &AppState, headers: &HeaderMap, id: i64) -> ApiResult<(String, Target)> {
    let actor = verify_power(state, headers, "backups", Some(id)).await?;
    Ok((actor.username, Target { kind: Kind::Project, id }))
}

async fn database_target(state: &AppState, headers: &HeaderMap, id: i64) -> ApiResult<(String, Target)> {
    let (actor, _) = get_authorized_database(state, headers, super::db_backups::POWERS, id).await?;
    Ok((actor.username, Target { kind: Kind::Database, id }))
}

pub(crate) async fn get_project_schedule(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> ApiResult<Json<Option<Schedule>>> {
    let (_, target) = project_target(&state, &headers, id).await?;
    load(&state, target).await
}

pub(crate) async fn save_project_schedule(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Json(payload): Json<SchedulePayload>,
) -> ApiResult<Json<Option<Schedule>>> {
    let (actor, target) = project_target(&state, &headers, id).await?;
    save(&state, &actor, target, payload).await
}

pub(crate) async fn delete_project_schedule(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> ApiResult<Json<serde_json::Value>> {
    let (actor, target) = project_target(&state, &headers, id).await?;
    remove(&state, &actor, target).await
}

pub(crate) async fn get_database_schedule(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> ApiResult<Json<Option<Schedule>>> {
    let (_, target) = database_target(&state, &headers, id).await?;
    load(&state, target).await
}

pub(crate) async fn save_database_schedule(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
    Json(payload): Json<SchedulePayload>,
) -> ApiResult<Json<Option<Schedule>>> {
    let (actor, target) = database_target(&state, &headers, id).await?;
    save(&state, &actor, target, payload).await
}

pub(crate) async fn delete_database_schedule(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxPath(id): AxPath<i64>,
) -> ApiResult<Json<serde_json::Value>> {
    let (actor, target) = database_target(&state, &headers, id).await?;
    remove(&state, &actor, target).await
}

/// Takes every schedule that is due and sets its next run. Runs missed while the panel was off are
/// made up for once.
async fn take_due(db: &crate::db::DbPool, now: i64) -> Vec<Schedule> {
    let sql = format!("SELECT {FIELDS} FROM backup_schedules WHERE next_run_at <= $1 ORDER BY next_run_at");
    let due: Vec<Schedule> =
        sqlx::query(&sql).bind(now).fetch_all(db).await.unwrap_or_default().into_iter().map(from_row).collect();
    let mut taken = Vec::new();
    for schedule in due {
        let claimed = sqlx::query("UPDATE backup_schedules SET next_run_at = $2, last_run_at = $3 WHERE id = $1 AND next_run_at = $4")
            .bind(schedule.id)
            .bind(advance(schedule.next_run_at, schedule.every_days, now))
            .bind(now)
            .bind(schedule.next_run_at)
            .execute(db)
            .await;
        if claimed.is_ok_and(|done| done.rows_affected() == 1) {
            taken.push(schedule);
        }
    }
    taken
}

/// Makes one backup, waits for it, and removes the ones it replaces.
async fn back_up(state: &AppState, target: Target, keep: usize) -> Result<(), String> {
    let limit = target.limit(&state.db).await;
    // One more than allowed for a moment is fine when the new backup replaces an older one.
    if limit > 0 && target.held(&state.db).await >= limit && target.replaceable(&state.db).await.is_empty() {
        return Err(format!("It already holds its limit of {limit} backup(s), all made by hand or locked. Delete one or ask an admin to raise the limit."));
    }
    let (backup_id, task) = if target.kind == Kind::Database {
        super::db_backups::start_scheduled_backup(state, target.id).await
    } else {
        super::projects::start_scheduled_backup(state, target.id).await
    }
    .map_err(|(_, e)| e)?;
    task.await.map_err(|e| format!("The backup task stopped unexpectedly: {e}"))?;

    for old in target.made_by_schedule(&state.db, "failed").await.into_iter().skip(KEEP_FAILED) {
        target.remove(state, old).await;
    }
    let sql = format!("SELECT status, error FROM {} WHERE id = $1", target.table());
    let (status, error): (String, String) = sqlx::query_as(&sql).bind(backup_id).fetch_one(&state.db).await.map_err(|e| e.to_string())?;
    if status != "complete" {
        return Err(error);
    }

    let made = target.replaceable(&state.db).await;
    // An app whose files are gone backs up "successfully" too. That must never replace real backups.
    if target.kind == Kind::Project && made.len() > 1 && backed_up_nothing(&state.db, backup_id).await {
        target.remove(state, backup_id).await;
        return Err("The app's folder has no files, so nothing was backed up. The backups made before are kept.".into());
    }
    let over_limit = if limit > 0 { (target.held(&state.db).await - limit).max(0) as usize } else { 0 };
    // The one just made always stays.
    let keep = keep.min(made.len().saturating_sub(over_limit)).max(1);
    for old in made.into_iter().skip(keep) {
        target.remove(state, old).await;
    }
    Ok(())
}

async fn backed_up_nothing(db: &crate::db::DbPool, backup_id: i64) -> bool {
    let files: Option<i64> =
        sqlx::query_scalar("SELECT file_count FROM backups WHERE id = $1").bind(backup_id).fetch_optional(db).await.ok().flatten();
    files == Some(0)
}

async fn run_one(state: &AppState, schedule: &Schedule) {
    let target = match (schedule.project_id, schedule.database_id) {
        (Some(id), _) => Target { kind: Kind::Project, id },
        (None, Some(id)) => Target { kind: Kind::Database, id },
        (None, None) => return,
    };
    let error = back_up(state, target, schedule.keep.max(1) as usize).await.err().unwrap_or_default();
    if !error.is_empty() {
        tracing::warn!("Scheduled backup of {} #{} failed: {error}", target.column().trim_end_matches("_id"), target.id);
    }
    let _ = sqlx::query("UPDATE backup_schedules SET last_error = $2 WHERE id = $1")
        .bind(schedule.id)
        .bind(&error)
        .execute(&state.db)
        .await;
}

/// Looks for due schedules every minute.
pub(crate) async fn run(state: AppState) {
    let slots = Arc::new(Semaphore::new(AT_ONCE));
    loop {
        // Waits first: right after a restart the apps and databases are still coming back.
        tokio::time::sleep(TICK).await;
        for schedule in take_due(&state.db, crate::db::now()).await {
            let (state, slots) = (state.clone(), slots.clone());
            tokio::spawn(async move {
                let Ok(_slot) = slots.acquire_owned().await else { return };
                run_one(&state, &schedule).await;
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_next_run_keeps_its_time_of_day() {
        let start = 1_000_000;
        assert_eq!(advance(start, 1, start - 5), start, "not due yet");
        assert_eq!(advance(start, 1, start), start + DAY_MS);
        assert_eq!(advance(start, 1, start + 10 * DAY_MS + 7), start + 11 * DAY_MS, "missed runs are not repeated");
        assert_eq!(advance(start, 7, start + DAY_MS), start + 7 * DAY_MS);
    }

    async fn notes(state: &AppState, id: i64) -> Vec<String> {
        sqlx::query_scalar("SELECT note FROM backups WHERE project_id = $1 ORDER BY id").bind(id).fetch_all(&state.db).await.unwrap()
    }

    #[tokio::test]
    async fn scheduled_backups_replace_only_their_own() {
        let state = crate::api::common::tests_state_helper().await;
        let root = std::env::temp_dir().join(format!("webdep-schedule-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("app")).unwrap();
        std::fs::write(root.join("app/index.html"), "hi").unwrap();
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO projects(name, slug, repo_url, deploy_dir, created_at, updated_at) VALUES('s', 's', 'local', $1, 1, 1) RETURNING id",
        )
        .bind(root.to_string_lossy().to_string())
        .fetch_one(&state.db)
        .await
        .unwrap();
        let target = Target { kind: Kind::Project, id };
        for (note, scheduled, locked) in [("by hand", false, false), ("locked", true, true)] {
            sqlx::query("INSERT INTO backups(project_id, note, scheduled, locked) VALUES($1, $2, $3, $4)")
                .bind(id).bind(note).bind(scheduled).bind(locked).execute(&state.db).await.unwrap();
        }

        let now = crate::db::now();
        let wrong = [(2, 3, now), (1, 0, now), (1, 61, now), (1, 3, now + 30 * DAY_MS)];
        for (every_days, keep, first_run_at) in wrong {
            assert!(save(&state, "sam", target, SchedulePayload { every_days, keep, first_run_at }).await.is_err());
        }
        // Already past today: the first run is tomorrow, not right away.
        let saved = save(&state, "sam", target, SchedulePayload { every_days: 1, keep: 2, first_run_at: now - 1000 }).await.unwrap();
        assert_eq!(saved.0.unwrap().next_run_at, now - 1000 + DAY_MS);
        assert!(take_due(&state.db, now).await.is_empty());

        for day in 1..=3 {
            let due = take_due(&state.db, now + day * DAY_MS).await;
            assert_eq!(due.len(), 1);
            assert!(take_due(&state.db, now + day * DAY_MS).await.is_empty(), "taken once");
            run_one(&state, &due[0]).await;
        }
        assert_eq!(notes(&state, id).await, ["by hand", "locked", "Scheduled backup", "Scheduled backup"]);
        assert_eq!(load(&state, target).await.unwrap().0.unwrap().last_error, "");
        let files = target.replaceable(&state.db).await;
        assert!(files.iter().all(|b| crate::backups::archive_path(state.cluster.data_dir(), id, *b).is_file()));

        // At the limit an older scheduled backup makes room, one made by hand never does.
        sqlx::query("UPDATE projects SET backup_limit = 3 WHERE id = $1").bind(id).execute(&state.db).await.unwrap();
        back_up(&state, target, 2).await.unwrap();
        assert_eq!(notes(&state, id).await, ["by hand", "locked", "Scheduled backup"]);
        sqlx::query("UPDATE backups SET locked = TRUE WHERE project_id = $1").bind(id).execute(&state.db).await.unwrap();
        assert!(back_up(&state, target, 2).await.unwrap_err().contains("limit of 3"));

        // A backup that fails keeps the ones before it and says why.
        sqlx::query("UPDATE projects SET backup_limit = 0 WHERE id = $1").bind(id).execute(&state.db).await.unwrap();
        sqlx::query("UPDATE backups SET locked = FALSE WHERE project_id = $1").bind(id).execute(&state.db).await.unwrap();
        let before = target.replaceable(&state.db).await;
        std::fs::remove_dir_all(&root).unwrap();
        let due = take_due(&state.db, now + 5 * DAY_MS).await;
        run_one(&state, &due[0]).await;
        assert!(!load(&state, target).await.unwrap().0.unwrap().last_error.is_empty(), "an empty app is not a good backup");
        assert_eq!(target.replaceable(&state.db).await, before);

        let _ = remove(&state, "sam", target).await.unwrap();
        assert!(load(&state, target).await.unwrap().0.is_none());
        let _ = std::fs::remove_dir_all(&root);
    }
}
