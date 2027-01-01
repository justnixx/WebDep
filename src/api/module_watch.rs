//! Looks for new versions of the VPS modules once a day.
//!
//! Two things are read: the makers' release lists (`cluster/module_releases.rs`) and, on every
//! online server, what its package manager offers. The check only reports; an admin decides what to
//! install and what to remove on the VPS Modules page.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::common::AppState;
use crate::cluster::module_releases::{self, ReleaseMap};
use crate::cluster::ClusterNode;

const SETTING: &str = "module_releases";
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// Wait after a failed check, and how often the clock is looked at.
const RETRY_MS: i64 = 60 * 60 * 1000;
const TICK: Duration = Duration::from_secs(10 * 60);
/// Rescan reads the release lists again only when they are older than this.
const RESCAN_MIN_AGE_MS: i64 = 5 * 60 * 1000;

/// What the last checks found, kept in the settings table.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct ModuleWatch {
    /// When the release lists were last read (ms); 0 means never.
    pub checked_at: i64,
    pub releases: ReleaseMap,
    /// When each server's package manager was last asked (ms).
    pub nodes: BTreeMap<i64, i64>,
    /// Updates already written to the activity log, so each one is reported once.
    announced: BTreeSet<String>,
}

pub(crate) async fn load(state: &AppState) -> ModuleWatch {
    sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
        .bind(SETTING)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

/// Changes the stored result. Rescans and the daily check can overlap, so each change starts
/// from the newest stored state.
async fn change(state: &AppState, edit: impl FnOnce(&mut ModuleWatch)) -> Result<(), String> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = LOCK.lock().await;
    let mut watch = load(state).await;
    edit(&mut watch);
    sqlx::query("INSERT INTO settings(key, value) VALUES($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(SETTING)
        .bind(serde_json::to_string(&watch).map_err(|e| e.to_string())?)
        .execute(&state.db)
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

async fn refresh_releases(state: &AppState) -> Result<(), String> {
    let mut releases = load(state).await.releases;
    let now = crate::db::now();
    let releases = tokio::task::spawn_blocking(move || module_releases::fetch_all(&mut releases, now).map(|()| releases))
        .await
        .map_err(|e| e.to_string())??;
    change(state, |w| {
        w.releases = releases;
        w.checked_at = now;
    })
    .await
}

/// After a Rescan: the server was just asked, and old release lists are read again.
pub(crate) async fn after_rescan(state: &AppState, node_id: i64) {
    let now = crate::db::now();
    if now - load(state).await.checked_at > RESCAN_MIN_AGE_MS {
        if let Err(e) = refresh_releases(state).await {
            tracing::warn!("Could not read the module release lists: {e}");
        }
    }
    if let Err(e) = change(state, |w| { w.nodes.insert(node_id, now); }).await {
        tracing::warn!("Could not store the module check: {e}");
    }
}

fn is_due(last: Option<i64>, now: i64) -> bool {
    // A clock that was set back must not stop the checks.
    last.is_none_or(|t| now - t >= DAY_MS || t > now)
}

fn reachable(node: &ClusterNode) -> bool {
    node.is_local || matches!(node.status.as_str(), "online" | "draining")
}

/// Updates available on `node`, as (module name, new version).
fn updates_on(node: &ClusterNode, releases: &ReleaseMap) -> Vec<(String, String)> {
    let catalog = crate::cluster::modules::module_catalog();
    node.capabilities
        .modules
        .iter()
        .filter(|m| m.installed)
        .filter_map(|m| {
            let name = catalog.iter().find(|c| c.id == m.id)?.name.clone();
            let newer = module_releases::newer_release(&module_releases::installed_version(&m.id, &m.version), module_releases::releases_for(releases, &m.id, &m.version));
            let version = newer.map(|r| r.version.clone()).or_else(|| (!m.update_available.is_empty()).then(|| m.update_available.clone()))?;
            Some((name, version))
        })
        .collect()
}

/// Writes updates that were not reported before to the activity log.
async fn announce(state: &AppState) {
    let (Ok(nodes), watch) = (state.cluster.list_nodes().await, load(state).await) else { return };
    let mut current = BTreeSet::new();
    for node in &nodes {
        let mut fresh = Vec::new();
        for (name, version) in updates_on(node, &watch.releases) {
            let key = format!("{}/{name}/{version}", node.id);
            if !watch.announced.contains(&key) {
                fresh.push(format!("{name} {version}"));
            }
            current.insert(key);
        }
        if !fresh.is_empty() {
            state.logs.add(None, None, "system", "info", &format!("New module versions for '{}': {}. See Admin > Modules.", node.name, fresh.join(", ")));
        }
    }
    if current != watch.announced {
        let _ = change(state, |w| w.announced = current).await;
    }
}

/// Runs for the life of the panel. Servers that were offline are checked when they are back.
pub(crate) async fn run(state: AppState) {
    // Lets the start-up work and the servers' connections settle first.
    tokio::time::sleep(Duration::from_secs(60)).await;
    // Retry times after a failure: key 0 is the release lists, others are server ids.
    let mut wait_until: HashMap<i64, i64> = HashMap::new();
    let mut interval = tokio::time::interval(TICK);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        interval.tick().await;
        let now = crate::db::now();
        let watch = load(&state).await;
        let allowed = |wait: &HashMap<i64, i64>, key: i64| wait.get(&key).is_none_or(|t| now >= *t);
        let mut changed = false;

        if is_due(Some(watch.checked_at), now) && allowed(&wait_until, 0) {
            match refresh_releases(&state).await {
                Ok(()) => changed = true,
                Err(e) => {
                    tracing::warn!("Could not read the module release lists, trying again in an hour: {e}");
                    wait_until.insert(0, now + RETRY_MS);
                }
            }
        }
        for node in state.cluster.list_nodes().await.unwrap_or_default() {
            if !reachable(&node) || !is_due(watch.nodes.get(&node.id).copied(), now) || !allowed(&wait_until, node.id) {
                continue;
            }
            let checked = super::cluster::refresh_single_node_caps(&state, &node, true).await.map_err(|(_, e)| e);
            let stored = match checked {
                Ok(_) => change(&state, |w| { w.nodes.insert(node.id, now); }).await,
                Err(e) => Err(e),
            };
            match stored {
                Ok(()) => changed = true,
                Err(e) => {
                    tracing::warn!("Module check on '{}' failed, trying again in an hour: {e}", node.name);
                    wait_until.insert(node.id, now + RETRY_MS);
                }
            }
        }
        if changed {
            announce(&state).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cluster::module_releases::ModuleRelease;

    #[test]
    fn checks_are_due_once_a_day() {
        let now = 100 * DAY_MS;
        assert!(is_due(None, now));
        assert!(is_due(Some(0), now));
        assert!(!is_due(Some(now - DAY_MS + 1), now));
        assert!(is_due(Some(now - DAY_MS), now));
        assert!(is_due(Some(now + DAY_MS), now), "clock set back");
    }

    #[tokio::test]
    async fn result_is_stored_and_each_update_is_reported_once() {
        let state = crate::api::common::tests_state_helper().await;
        assert_eq!(load(&state).await.checked_at, 0);
        state.cluster.pair_local_node("http://127.0.0.1:8080", "ws://127.0.0.1:8080/api/cluster/node-ws", "test-node").await.unwrap();
        let nodes = state.cluster.list_nodes().await.unwrap();
        let node = nodes.iter().find(|n| n.is_local).expect("local node");
        let mut caps = node.capabilities.clone();
        caps.modules = vec![crate::cluster::modules::NodeModuleStatus {
            id: "go".into(),
            installed: true,
            version: "go version go1.26.0 linux/amd64".into(),
            ..Default::default()
        }];
        state.cluster.update_node_capabilities(node.id, &caps).await.unwrap();
        change(&state, |w| {
            let go = ModuleRelease { line: "1.27".into(), version: "1.27.5".into(), lts: false, released: String::new() };
            w.releases.insert("go".into(), vec![go]);
            w.checked_at = 5;
        })
        .await
        .unwrap();

        announce(&state).await;
        let first = load(&state).await;
        assert_eq!((first.checked_at, first.announced.len()), (5, 1));
        announce(&state).await;
        assert_eq!(load(&state).await.announced, first.announced);
        tokio::time::sleep(Duration::from_millis(300)).await;
        let lines: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM logs WHERE message LIKE 'New module versions%1.27.5%'").fetch_one(&state.db).await.unwrap();
        assert_eq!(lines, 1);
    }
}
