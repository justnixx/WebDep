//! Uptime history for every website, service, database, node and the panel itself.
//!
//! Once a minute the checker writes one `uptime_checks` row per target. Targets are read from the
//! tables on every tick, so new apps and nodes are picked up without any setup, and deleted ones
//! stop being checked (their old rows age out after 30 days).
//!
//! How a target's state is decided:
//! * website: `running` and, on this server, a TCP connect to its port answers -> up; `running`
//!   but the port does not answer -> down. Apps on other nodes go by the status their node reports.
//! * service: its tracked status (a worker may not listen on any port, so no probe).
//! * database: `running` and, on this server, its port answers -> up.
//! * node: its tracked status (`online` -> up, `draining` -> maintenance, else down). The cluster
//!   manager already marks a node offline 45 s after its last heartbeat.
//! * panel: one `up` row per tick; minutes with no row (the panel was down) count as down.
//!
//! `stopped` (someone stopped it, or the supervisor gave up restarting it) and `maintenance` are
//! recorded but left out of uptime percentages.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::{extract::State, http::HeaderMap};
use serde::Serialize;
use sqlx::Row;

use super::common::*;

const TICK: Duration = Duration::from_secs(60);
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const KEEP_MS: i64 = 30 * 24 * 3600 * 1000;
const PRUNE_EVERY: Duration = Duration::from_secs(3600);
const HOUR_MS: i64 = 3600 * 1000;
const DAY_MS: i64 = 24 * HOUR_MS;
/// The 24-hour bar is split into this many slots (30 minutes each).
const BAR_SLOTS: i64 = 48;
/// Uptime aggregates are shared by every viewer and recomputed at most this often.
const SUMMARY_TTL: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq)]
struct Check {
    kind: &'static str,
    target_id: i64,
    state: &'static str,
    latency_ms: Option<i32>,
    detail: String,
}

impl Check {
    fn new(kind: &'static str, target_id: i64, state: &'static str, detail: impl Into<String>) -> Self {
        Check { kind, target_id, state, latency_ms: None, detail: detail.into() }
    }
}

/// State of an app or database from its tracked status alone (before any port probe).
fn status_state(status: &str) -> &'static str {
    match status {
        "running" => "up",
        "stopped" => "stopped",
        "maintenance" => "maintenance",
        _ => "down",
    }
}

fn node_state(status: &str) -> &'static str {
    match status {
        "online" => "up",
        "draining" => "maintenance",
        _ => "down",
    }
}

/// TCP connect to a local port. Returns the time it took, or why it failed.
async fn probe(port: i64) -> Result<i32, String> {
    let port = u16::try_from(port).map_err(|_| "invalid port".to_string())?;
    let started = Instant::now();
    match tokio::time::timeout(PROBE_TIMEOUT, tokio::net::TcpStream::connect(("127.0.0.1", port))).await {
        Ok(Ok(_)) => Ok(i32::try_from(started.elapsed().as_millis()).unwrap_or(i32::MAX)),
        Ok(Err(e)) => Err(format!("port {port} refused the connection: {e}")),
        Err(_) => Err(format!("port {port} did not answer within {} s", PROBE_TIMEOUT.as_secs())),
    }
}

/// Probes a running target that lives on this server; other targets keep their status state.
async fn finish_check(mut check: Check, local: bool, port: Option<i64>) -> Check {
    if check.state != "up" || !local {
        return check;
    }
    let Some(port) = port.filter(|p| *p > 0) else { return check };
    match probe(port).await {
        Ok(ms) => check.latency_ms = Some(ms),
        Err(e) => {
            check.state = "down";
            check.detail = e;
        }
    }
    check
}

async fn collect_checks(state: &AppState) -> Result<Vec<Check>, sqlx::Error> {
    let nodes = sqlx::query("SELECT id, status, is_local FROM nodes").fetch_all(&state.db).await?;
    let local_nodes: HashSet<i64> = nodes.iter().filter(|r| r.get::<bool, _>(2)).map(|r| r.get(0)).collect();
    let is_local = |node_id: Option<i64>| node_id.is_none_or(|id| local_nodes.contains(&id));

    let mut pending = Vec::new();
    for r in sqlx::query("SELECT id, project_kind, app_status, port, node_id FROM projects").fetch_all(&state.db).await? {
        let (id, kind, status): (i64, String, String) = (r.get(0), r.get(1), r.get(2));
        let (port, node_id): (Option<i32>, Option<i64>) = (r.get(3), r.get(4));
        if kind == "service" {
            pending.push((Check::new("service", id, status_state(&status), status), false, None));
        } else {
            pending.push((Check::new("website", id, status_state(&status), status), is_local(node_id), port.map(i64::from)));
        }
    }
    for r in sqlx::query("SELECT id, status, port, node_id FROM databases").fetch_all(&state.db).await? {
        let (id, status): (i64, String) = (r.get(0), r.get(1));
        let (port, node_id): (i32, Option<i64>) = (r.get(2), r.get(3));
        let check = Check::new("database", id, status_state(&status), status);
        pending.push((check, is_local(node_id), Some(i64::from(port))));
    }

    let mut checks: Vec<Check> = futures_util::future::join_all(
        pending.into_iter().map(|(check, local, port)| finish_check(check, local, port)),
    )
    .await;
    for r in &nodes {
        let (id, status): (i64, String) = (r.get(0), r.get(1));
        checks.push(Check::new("node", id, node_state(&status), status));
    }
    checks.push(Check::new("panel", 0, "up", env!("CARGO_PKG_VERSION")));
    Ok(checks)
}

async fn record(state: &AppState, checks: &[Check]) -> Result<(), sqlx::Error> {
    let now = crate::db::now();
    let mut qb = sqlx::QueryBuilder::new("INSERT INTO uptime_checks(kind, target_id, checked_at, state, latency_ms, detail) ");
    qb.push_values(checks, |mut b, c| {
        b.push_bind(c.kind).push_bind(c.target_id).push_bind(now).push_bind(c.state).push_bind(c.latency_ms).push_bind(&c.detail);
    });
    qb.build().execute(&state.db).await?;
    Ok(())
}

/// Deletes checks older than 30 days (relative to `now`, in ms). Returns how many were removed.
async fn prune_expired(db: &DbPool, now: i64) -> Result<u64, sqlx::Error> {
    let done = sqlx::query("DELETE FROM uptime_checks WHERE checked_at < $1").bind(now - KEEP_MS).execute(db).await?;
    Ok(done.rows_affected())
}

/// Checks every target once a minute. Checks older than 30 days are deleted on the first tick
/// and then once an hour, so the table never holds more than 30 days (plus up to an hour).
pub async fn run(state: AppState) {
    let mut interval = tokio::time::interval(TICK);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut last_prune: Option<Instant> = None;
    loop {
        interval.tick().await;
        match collect_checks(&state).await {
            Ok(checks) => {
                if let Err(e) = record(&state, &checks).await {
                    tracing::warn!("Uptime: could not save checks: {e}");
                }
            }
            Err(e) => tracing::warn!("Uptime: could not read apps and nodes: {e}"),
        }
        if last_prune.is_none_or(|t| t.elapsed() >= PRUNE_EVERY) {
            match prune_expired(&state.db, crate::db::now()).await {
                Ok(removed) => {
                    last_prune = Some(Instant::now());
                    if removed > 0 {
                        tracing::info!("Uptime: removed {removed} checks older than 30 days");
                    }
                }
                // Not marked done: the next tick (a minute later) tries again.
                Err(e) => tracing::warn!("Uptime: could not remove checks older than 30 days: {e}"),
            }
        }
    }
}

// ============================================================================
// API
// ============================================================================

#[derive(Default, Clone)]
struct Counts {
    up: i64,
    down: i64,
}

impl Counts {
    /// Uptime % over the checks that count (up + down), or None with nothing to count.
    fn percent(&self) -> Option<f64> {
        let total = self.up + self.down;
        (total > 0).then(|| self.up as f64 * 100.0 / total as f64)
    }
}

#[derive(Default, Clone)]
struct TargetSummary {
    last_state: String,
    last_detail: String,
    last_latency_ms: Option<i32>,
    last_checked_at: i64,
    first_checked_at: i64,
    windows: [Counts; 3],
    slots: Vec<Counts>,
}

struct Summary {
    computed_at: i64,
    targets: HashMap<(String, i64), TargetSummary>,
}

static SUMMARY: LazyLock<Mutex<Option<(Instant, Arc<Summary>)>>> = LazyLock::new(|| Mutex::new(None));

const WINDOWS_MS: [i64; 3] = [DAY_MS, 7 * DAY_MS, 30 * DAY_MS];

fn entry(targets: &mut HashMap<(String, i64), TargetSummary>, kind: String, id: i64) -> &mut TargetSummary {
    targets
        .entry((kind, id))
        .or_insert_with(|| TargetSummary { slots: vec![Counts::default(); BAR_SLOTS as usize], ..Default::default() })
}

async fn compute_summary(state: &AppState) -> Result<Summary, sqlx::Error> {
    let now = crate::db::now();
    let mut targets: HashMap<(String, i64), TargetSummary> = HashMap::new();

    let rows = sqlx::query(
        "SELECT kind, target_id,
                COUNT(*) FILTER (WHERE state = 'up' AND checked_at >= $1),
                COUNT(*) FILTER (WHERE state = 'down' AND checked_at >= $1),
                COUNT(*) FILTER (WHERE state = 'up' AND checked_at >= $2),
                COUNT(*) FILTER (WHERE state = 'down' AND checked_at >= $2),
                COUNT(*) FILTER (WHERE state = 'up'),
                COUNT(*) FILTER (WHERE state = 'down'),
                MIN(checked_at)
         FROM uptime_checks WHERE checked_at >= $3 GROUP BY kind, target_id",
    )
    .bind(now - WINDOWS_MS[0])
    .bind(now - WINDOWS_MS[1])
    .bind(now - WINDOWS_MS[2])
    .fetch_all(&state.db)
    .await?;
    for r in rows {
        let t = entry(&mut targets, r.get(0), r.get(1));
        t.windows = [
            Counts { up: r.get(2), down: r.get(3) },
            Counts { up: r.get(4), down: r.get(5) },
            Counts { up: r.get(6), down: r.get(7) },
        ];
        t.first_checked_at = r.get(8);
    }

    let slot_ms = DAY_MS / BAR_SLOTS;
    let start = now - DAY_MS;
    let rows = sqlx::query(
        "SELECT kind, target_id, (checked_at - $1) / $2 AS slot,
                COUNT(*) FILTER (WHERE state = 'up'), COUNT(*) FILTER (WHERE state = 'down')
         FROM uptime_checks WHERE checked_at >= $1 GROUP BY 1, 2, 3",
    )
    .bind(start)
    .bind(slot_ms)
    .fetch_all(&state.db)
    .await?;
    for r in rows {
        let slot: i64 = r.get(2);
        let t = entry(&mut targets, r.get(0), r.get(1));
        if let Some(s) = usize::try_from(slot).ok().and_then(|i| t.slots.get_mut(i)) {
            *s = Counts { up: r.get(3), down: r.get(4) };
        }
    }

    let rows = sqlx::query(
        "SELECT DISTINCT ON (kind, target_id) kind, target_id, state, detail, latency_ms, checked_at
         FROM uptime_checks WHERE checked_at >= $1 ORDER BY kind, target_id, checked_at DESC",
    )
    .bind(now - 10 * 60 * 1000)
    .fetch_all(&state.db)
    .await?;
    for r in rows {
        let t = entry(&mut targets, r.get(0), r.get(1));
        t.last_state = r.get(2);
        t.last_detail = r.get(3);
        t.last_latency_ms = r.get(4);
        t.last_checked_at = r.get(5);
    }

    // The panel writes a row every minute while it runs, so its missing minutes are downtime.
    if let Some(p) = targets.get_mut(&("panel".to_string(), 0)) {
        let expected = |window: i64| ((now - (now - window).max(p.first_checked_at)) / TICK.as_millis() as i64).max(1);
        for (i, w) in WINDOWS_MS.iter().enumerate() {
            let exp = expected(*w);
            p.windows[i].down = (exp - p.windows[i].up).max(0);
        }
        let per_slot = slot_ms / TICK.as_millis() as i64;
        for (i, s) in p.slots.iter_mut().enumerate() {
            let slot_start = start + i as i64 * slot_ms;
            if slot_start + slot_ms <= p.first_checked_at {
                continue;
            }
            let slot_end = (slot_start + slot_ms).min(now);
            let exp = ((slot_end - slot_start.max(p.first_checked_at)) / TICK.as_millis() as i64).clamp(0, per_slot);
            s.down = (exp - s.up).max(0);
        }
    }
    Ok(Summary { computed_at: now, targets })
}

async fn summary(state: &AppState) -> Result<Arc<Summary>, sqlx::Error> {
    if let Some((at, s)) = SUMMARY.lock().unwrap().as_ref() {
        if at.elapsed() < SUMMARY_TTL {
            return Ok(s.clone());
        }
    }
    let s = Arc::new(compute_summary(state).await?);
    *SUMMARY.lock().unwrap() = Some((Instant::now(), s.clone()));
    Ok(s)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UptimeTarget {
    kind: &'static str,
    id: i64,
    name: String,
    /// Engine for databases, app type for websites/services, version for the panel.
    sub: String,
    node_id: Option<i64>,
    /// Latest checked state, or "pending" before the first check.
    state: String,
    detail: String,
    latency_ms: Option<i32>,
    last_checked_at: Option<i64>,
    uptime_24h: Option<f64>,
    uptime_7d: Option<f64>,
    uptime_30d: Option<f64>,
    /// 48 slots of 30 minutes over the last 24 hours, oldest first: uptime % or null (no data).
    bar: Vec<Option<f64>>,
}

fn target(summary: &Summary, kind: &'static str, id: i64, name: String, sub: String, node_id: Option<i64>) -> UptimeTarget {
    let s = summary.targets.get(&(kind.to_string(), id)).cloned().unwrap_or_default();
    let has_latest = s.last_checked_at > 0;
    UptimeTarget {
        kind,
        id,
        name,
        sub,
        node_id,
        state: if has_latest { s.last_state } else { "pending".to_string() },
        detail: s.last_detail,
        latency_ms: s.last_latency_ms,
        last_checked_at: has_latest.then_some(s.last_checked_at),
        uptime_24h: s.windows[0].percent(),
        uptime_7d: s.windows[1].percent(),
        uptime_30d: s.windows[2].percent(),
        bar: if s.slots.is_empty() { vec![None; BAR_SLOTS as usize] } else { s.slots.iter().map(Counts::percent).collect() },
    }
}

/// GET /api/uptime — every target the caller can see. Users get the websites, services and
/// databases they have access to; admins also get every node and the panel.
pub(crate) async fn uptime_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<axum::response::Response, (axum::http::StatusCode, String)> {
    let user = require_current_user(&state, &headers).await?;
    let key = format!("uptime:{}", crate::cache::scope_of(&user));
    cached_json(&state.cache, key, crate::cache::ttl::SLOW, &headers, |s| (s, "Could not build the response".to_string()), || uptime_value(&state, &user)).await
}

async fn uptime_value(state: &AppState, user: &crate::auth::User) -> Result<serde_json::Value, (axum::http::StatusCode, String)> {
    let internal = |e: sqlx::Error| (axum::http::StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let summary = summary(state).await.map_err(internal)?;
    let mut out = Vec::new();

    if user.is_admin && !user.disabled {
        out.push(target(&summary, "panel", 0, "WebDep panel".to_string(), env!("CARGO_PKG_VERSION").to_string(), None));
        for r in sqlx::query("SELECT id, name, display_name, is_local FROM nodes ORDER BY is_local DESC, id")
            .fetch_all(&state.db)
            .await
            .map_err(internal)?
        {
            let (id, name, display): (i64, String, String) = (r.get(0), r.get(1), r.get(2));
            let label = if display.trim().is_empty() { name } else { display };
            let sub = if r.get::<bool, _>(3) { "Main server" } else { "Node" };
            out.push(target(&summary, "node", id, label, sub.to_string(), Some(id)));
        }
    }

    for r in sqlx::query("SELECT id, name, project_kind, project_type, node_id FROM projects ORDER BY name")
        .fetch_all(&state.db)
        .await
        .map_err(internal)?
    {
        let id: i64 = r.get(0);
        if user.disabled || !user.can_access_project(id) {
            continue;
        }
        let kind = if r.get::<String, _>(2) == "service" { "service" } else { "website" };
        out.push(target(&summary, kind, id, r.get(1), r.get(3), r.get(4)));
    }

    for r in sqlx::query("SELECT id, name, engine, node_id, linked_project_id FROM databases ORDER BY name")
        .fetch_all(&state.db)
        .await
        .map_err(internal)?
    {
        let id: i64 = r.get(0);
        if !crate::auth::Auth::user_has_database_power(&user, &["databases", "databases_manage"], id, r.get(4)) {
            continue;
        }
        let engine = crate::databases::Engine::from_db(&r.get::<String, _>(2)).label().to_string();
        out.push(target(&summary, "database", id, r.get(1), engine, r.get(3)));
    }

    Ok(serde_json::json!({
        "computedAt": summary.computed_at,
        "intervalS": TICK.as_secs(),
        "targets": out,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses_map_to_states() {
        assert_eq!(status_state("running"), "up");
        assert_eq!(status_state("stopped"), "stopped");
        assert_eq!(status_state("maintenance"), "maintenance");
        assert_eq!(status_state("error"), "down");
        assert_eq!(status_state("starting"), "down");
    }

    #[test]
    fn nodes_follow_their_tracked_status() {
        assert_eq!(node_state("online"), "up");
        assert_eq!(node_state("offline"), "down");
        assert_eq!(node_state("draining"), "maintenance");
    }

    #[test]
    fn percent_ignores_stopped_time() {
        assert_eq!(Counts { up: 0, down: 0 }.percent(), None);
        assert_eq!(Counts { up: 3, down: 1 }.percent(), Some(75.0));
    }

    #[tokio::test]
    async fn checks_older_than_30_days_are_removed() {
        let db = crate::pg_control::test_db::isolated_pool().await;
        let now: i64 = 100 * DAY_MS;
        for (id, at) in [(1_i64, now - KEEP_MS - 1), (2, now - KEEP_MS + 1), (3, now)] {
            sqlx::query("INSERT INTO uptime_checks(kind, target_id, checked_at, state) VALUES('website', $1, $2, 'up')")
                .bind(id)
                .bind(at)
                .execute(&db)
                .await
                .unwrap();
        }
        assert_eq!(prune_expired(&db, now).await.unwrap(), 1);
        let left: Vec<i64> = sqlx::query_scalar("SELECT target_id FROM uptime_checks ORDER BY target_id").fetch_all(&db).await.unwrap();
        assert_eq!(left, vec![2, 3]);
    }

    #[tokio::test]
    async fn closed_port_is_down_and_open_port_is_up() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let open = i64::from(listener.local_addr().unwrap().port());
        let up = finish_check(Check::new("website", 1, "up", "running"), true, Some(open)).await;
        assert_eq!(up.state, "up");
        assert!(up.latency_ms.is_some());

        drop(listener);
        let down = finish_check(Check::new("website", 1, "up", "running"), true, Some(open)).await;
        assert_eq!(down.state, "down");

        // Remote targets and stopped ones are never probed.
        let remote = finish_check(Check::new("website", 1, "up", "running"), false, Some(open)).await;
        assert_eq!(remote.state, "up");
        let stopped = finish_check(Check::new("website", 1, "stopped", "stopped"), true, Some(open)).await;
        assert_eq!(stopped.state, "stopped");
    }
}
