
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use crate::db::DbPool;
use crate::logs::Logs;

pub mod container;
pub mod isolation;
pub mod limits;
pub mod port;
pub mod process;
pub mod relay;
pub mod console;
pub mod tree;
pub mod maintenance;
pub mod app_page;
pub mod supervisor;

pub use relay::AppProcess;
pub use tree::{detect_java_exe, is_pid_alive};

pub struct Runtime {
    pub(crate) db: DbPool,
    pub(crate) logs: Logs,
    pub(crate) processes: Arc<Mutex<HashMap<i64, AppProcess>>>,
    pub(crate) project_locks: Arc<Mutex<HashMap<i64, Arc<tokio::sync::Mutex<()>>>>>,
    pub(crate) stop_seq: Arc<Mutex<HashMap<i64, u64>>>,
    pub(crate) maintenance_shutdowns: Arc<Mutex<HashMap<i64, tokio::sync::oneshot::Sender<()>>>>,
    pub(crate) allowed_ports: Arc<Mutex<HashSet<u16>>>,
    /// Cleared whenever an app starts or stops, so pages never show its old status.
    cache: OnceLock<Arc<crate::cache::AppCache>>,
    /// Set while the panel brings apps back after its own start.
    resuming: AtomicBool,
}

/// Marks the time the panel spends bringing apps back; ends when dropped.
pub struct ResumeGuard(Arc<Runtime>);

impl Drop for ResumeGuard {
    fn drop(&mut self) {
        self.0.resuming.store(false, Ordering::Release);
        self.0.status_changed();
    }
}

impl Runtime {
    pub fn new(db: DbPool, logs: Logs) -> Self {
        Self {
            db,
            logs,
            processes: Arc::new(Mutex::new(HashMap::new())),
            project_locks: Arc::new(Mutex::new(HashMap::new())),
            stop_seq: Arc::new(Mutex::new(HashMap::new())),
            maintenance_shutdowns: Arc::new(Mutex::new(HashMap::new())),
            allowed_ports: Arc::new(Mutex::new(HashSet::new())),
            cache: OnceLock::new(),
            resuming: AtomicBool::new(false),
        }
    }

    pub fn attach_cache(&self, cache: Arc<crate::cache::AppCache>) {
        let _ = self.cache.set(cache);
    }

    /// Call after an app's saved status changed.
    pub(crate) fn status_changed(&self) {
        if let Some(cache) = self.cache.get() {
            cache.invalidate_all();
        }
    }

    /// Until the guard is dropped, an app that isn't running yet is waiting for its turn to start,
    /// not stopped.
    pub fn begin_resume(self: &Arc<Self>) -> ResumeGuard {
        self.resuming.store(true, Ordering::Release);
        ResumeGuard(self.clone())
    }

    pub(crate) fn is_resuming(&self) -> bool {
        self.resuming.load(Ordering::Acquire)
    }


    pub(crate) fn get_project_lock(&self, project_id: i64) -> Arc<tokio::sync::Mutex<()>> {
        let mut map = self.project_locks.lock().unwrap();
        map.entry(project_id).or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))).clone()
    }

    pub fn get_stop_seq(&self, project_id: i64) -> u64 {
        let map = self.stop_seq.lock().unwrap();
        *map.get(&project_id).unwrap_or(&0)
    }

    pub fn bump_stop_seq(&self, project_id: i64) -> u64 {
        let mut map = self.stop_seq.lock().unwrap();
        let entry = map.entry(project_id).or_insert(0);
        *entry += 1;
        *entry
    }


}
