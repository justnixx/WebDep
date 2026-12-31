//! The platform's deployment limits: free disk, time per step, time for the whole deployment, and
//! how many releases are kept. The panel reads them and sends them along to other servers.

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::cancel::CancelFlag;
use crate::db::DbPool;

pub const KEEP_SETTING: &str = "default_retention";
pub const DEFAULT_KEEP: usize = 10;

/// Setting, what it is called on the page, lowest and highest value.
const RANGES: [(&str, &str, u64, u64); 4] = [
    ("min_free_mb", "Min free disk", 100, 10_000_000),
    (KEEP_SETTING, "Releases to keep", 2, 50),
    ("step_timeout_s", "Step timeout", 30, 86_400),
    ("deploy_timeout_s", "Deploy timeout", 60, 172_800),
];

fn parse(key: &str, value: &str) -> Option<u64> {
    let (.., min, max) = RANGES.iter().find(|(k, ..)| *k == key)?;
    value.trim().parse().ok().filter(|n| (min..=max).contains(&n))
}

/// Refuses a value outside its range. Settings that aren't deployment limits always pass.
pub fn validate(key: &str, value: &str) -> Result<(), String> {
    match RANGES.iter().find(|(k, ..)| *k == key) {
        Some((_, label, min, max)) if parse(key, value).is_none() => Err(format!("{label} must be {min} to {max}.")),
        _ => Ok(()),
    }
}

async fn setting(db: &DbPool, key: &str) -> Option<u64> {
    let raw: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key = $1").bind(key).fetch_optional(db).await.ok().flatten();
    parse(key, &raw?)
}

/// How many deployments (and their releases) each app keeps.
pub async fn configured_keep(db: &DbPool) -> usize {
    setting(db, KEEP_SETTING).await.map_or(DEFAULT_KEEP, |n| n as usize)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DeployLimits {
    pub min_free_mb: u64,
    pub step_timeout_s: u64,
    pub deploy_timeout_s: u64,
}

impl Default for DeployLimits {
    fn default() -> Self {
        Self { min_free_mb: 500, step_timeout_s: 7200, deploy_timeout_s: 14_400 }
    }
}

impl DeployLimits {
    pub async fn load(db: &DbPool) -> Self {
        let d = Self::default();
        Self {
            min_free_mb: setting(db, "min_free_mb").await.unwrap_or(d.min_free_mb),
            step_timeout_s: setting(db, "step_timeout_s").await.unwrap_or(d.step_timeout_s),
            deploy_timeout_s: setting(db, "deploy_timeout_s").await.unwrap_or(d.deploy_timeout_s),
        }
    }

    fn check_free(&self, free_bytes: Option<u64>) -> Result<(), String> {
        let Some(free_mb) = free_bytes.map(|b| b / (1024 * 1024)) else { return Ok(()) };
        if free_mb >= self.min_free_mb {
            return Ok(());
        }
        Err(format!(
            "Only {free_mb} MB of disk space is free, and deployments need at least {} MB (Min free disk in Settings). Free up space, then deploy again.",
            self.min_free_mb
        ))
    }

    /// Refuses to start when the disk that holds `dir` has too little free space.
    pub async fn check_disk(&self, dir: &Path) -> Result<(), String> {
        let dir = dir.to_path_buf();
        let free = tokio::task::spawn_blocking(move || crate::backups::free_space_bytes(&dir)).await.ok().flatten();
        self.check_free(free)
    }
}

/// Part of every "took too long" message, so callers can tell it from a failed command.
const STOPPED: &str = "and was stopped. The limit is";

/// Whether an error says that a time limit ended the command.
pub fn is_time_limit(error: &str) -> bool {
    error.contains(STOPPED)
}

/// How long one command may run, and which setting says so.
#[derive(Debug, Clone)]
pub struct TimeLimit {
    pub max: Duration,
    pub message: String,
    /// Ends the command early when its deployment is cancelled.
    pub cancel: Arc<CancelFlag>,
}

/// Counts from the moment a deployment starts working. Waiting in the queue doesn't count.
#[derive(Debug, Clone)]
pub struct DeployClock {
    limits: DeployLimits,
    started: Instant,
    cancel: Arc<CancelFlag>,
}

impl DeployClock {
    pub fn start(limits: DeployLimits, cancel: Arc<CancelFlag>) -> Self {
        Self { limits, started: Instant::now(), cancel }
    }

    fn deadline(&self) -> Instant {
        self.started + Duration::from_secs(self.limits.deploy_timeout_s)
    }

    fn whole_message(&self) -> String {
        format!("The deployment took longer than {} seconds {STOPPED} Deploy timeout in Settings.", self.limits.deploy_timeout_s)
    }

    /// Fails once the whole deployment took too long or was cancelled.
    pub fn check(&self) -> Result<(), String> {
        if let Some(message) = self.cancel.message() {
            return Err(message);
        }
        if Instant::now() < self.deadline() { Ok(()) } else { Err(self.whole_message()) }
    }

    /// The last moment to give up: from here on the new version goes live and can't be cancelled.
    pub fn go_live(&self) -> Result<(), String> {
        self.check()?;
        self.cancel.close()
    }

    /// Whether another try of a failed command makes sense.
    pub fn may_retry(&self, error: &str) -> bool {
        !is_time_limit(error) && self.cancel.message().is_none()
    }

    /// The time the next install or build command gets: the step limit, or what is left of the
    /// whole deployment when that is less.
    pub fn step(&self) -> TimeLimit {
        let step = Duration::from_secs(self.limits.step_timeout_s);
        let left = self.deadline().saturating_duration_since(Instant::now());
        if left < step {
            return TimeLimit { max: left, message: self.whole_message(), cancel: self.cancel.clone() };
        }
        TimeLimit {
            max: step,
            message: format!("This step took longer than {} seconds {STOPPED} Step timeout in Settings.", self.limits.step_timeout_s),
            cancel: self.cancel.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_outside_their_range_are_refused() {
        assert!(validate("step_timeout_s", "900").is_ok());
        for bad in ["0", "29", "-5", "", "abc", "999999999"] {
            assert!(validate("step_timeout_s", bad).is_err(), "{bad}");
        }
        assert!(validate(KEEP_SETTING, "1").is_err());
        assert!(validate("panel_theme", "anything").is_ok());
    }

    #[test]
    fn a_nearly_full_disk_stops_a_deployment() {
        let limits = DeployLimits { min_free_mb: 500, ..Default::default() };
        assert!(limits.check_free(Some(499 * 1024 * 1024)).unwrap_err().contains("499 MB"));
        assert!(limits.check_free(Some(500 * 1024 * 1024)).is_ok());
        assert!(limits.check_free(None).is_ok(), "an unknown disk never blocks a deployment");
    }

    #[test]
    fn a_step_never_gets_more_time_than_the_deployment_has_left() {
        let clock = DeployClock::start(DeployLimits { step_timeout_s: 30, deploy_timeout_s: 60, ..Default::default() }, Arc::default());
        assert_eq!(clock.step().max, Duration::from_secs(30));
        let late = DeployClock { started: Instant::now() - Duration::from_secs(50), ..clock.clone() };
        assert!(late.step().max <= Duration::from_secs(10));
        assert!(late.step().message.contains("Deploy timeout") && late.check().is_ok());
        let over = DeployClock { started: Instant::now() - Duration::from_secs(61), ..clock.clone() };
        assert_eq!(over.step().max, Duration::ZERO);
        assert!(is_time_limit(&over.check().unwrap_err()));
    }

    #[tokio::test]
    async fn saved_settings_are_used() {
        let db = crate::pg_control::test_db::isolated_pool().await;
        assert_eq!(configured_keep(&db).await, 10);
        for (key, value) in [("min_free_mb", "1000"), ("step_timeout_s", "45"), (KEEP_SETTING, "3")] {
            sqlx::query("INSERT INTO settings(key, value) VALUES($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
                .bind(key).bind(value).execute(&db).await.unwrap();
        }
        assert_eq!(DeployLimits::load(&db).await, DeployLimits { min_free_mb: 1000, step_timeout_s: 45, deploy_timeout_s: 14_400 });
        assert_eq!(configured_keep(&db).await, 3);
        db.close().await;
    }

    #[tokio::test]
    async fn the_update_keeps_real_backups_and_changed_limits() {
        let db = crate::pg_control::test_db::isolated_pool().await;
        let limits = DeployLimits::load(&db).await;
        assert_eq!((limits.step_timeout_s, limits.deploy_timeout_s), (7200, 14_400), "new installs");
        let id: i64 = sqlx::query_scalar("INSERT INTO projects(name, slug, repo_url, deploy_dir, created_at, updated_at) VALUES('a', 'a', '', '/tmp/a', 1, 1) RETURNING id")
            .fetch_one(&db).await.unwrap();
        for (note, size, archive, by, locked) in [
            ("Auto-snapshot for Release #1 (abc)", 5_242_880_i64, "", "", false),
            ("Auto-snapshot (abc)", 5_242_880, "", "", false),
            ("Auto-snapshot (locked)", 5_242_880, "", "", true),
            ("Auto-snapshot named by a person", 5_242_880, "/b/1.tar.gz", "sam", false),
            ("Before the holidays", 1000, "", "", false),
        ] {
            sqlx::query("INSERT INTO backups(project_id, note, size_bytes, archive_path, created_by, locked) VALUES($1, $2, $3, $4, $5, $6)")
                .bind(id).bind(note).bind(size).bind(archive).bind(by).bind(locked).execute(&db).await.unwrap();
        }
        sqlx::query("UPDATE settings SET value = '600' WHERE key = 'step_timeout_s'").execute(&db).await.unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0005_parallel_deploys.sql")).execute(&db).await.unwrap();
        let kept: Vec<String> = sqlx::query_scalar("SELECT note FROM backups ORDER BY id").fetch_all(&db).await.unwrap();
        assert_eq!(kept, ["Auto-snapshot (locked)", "Auto-snapshot named by a person", "Before the holidays"]);
        assert_eq!(DeployLimits::load(&db).await.step_timeout_s, 600);
        db.close().await;
    }
}
