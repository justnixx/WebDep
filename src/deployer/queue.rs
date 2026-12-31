//! How many deployments one server runs at the same time.

use std::sync::{Arc, Mutex};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::db::DbPool;

/// Platform setting: deployments that may run at the same time on each server.
pub const CONCURRENCY_SETTING: &str = "deploy_concurrency";
/// One at a time: a build can use most of the memory of a small VPS.
pub const DEFAULT_CONCURRENCY: usize = 1;
pub const MAX_CONCURRENCY: usize = 3;

/// The saved setting, or the default when it is missing or out of range.
pub async fn configured_concurrency(db: &DbPool) -> usize {
    sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
        .bind(CONCURRENCY_SETTING)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
        .and_then(|v| parse_concurrency(&v))
        .unwrap_or(DEFAULT_CONCURRENCY)
}

pub fn parse_concurrency(value: &str) -> Option<usize> {
    value.trim().parse().ok().filter(|n| (1..=MAX_CONCURRENCY).contains(n))
}

/// First come, first served queue whose size can change while deployments wait in it.
pub struct DeployQueue {
    slots: Arc<Semaphore>,
    limit: Mutex<usize>,
}

impl Default for DeployQueue {
    fn default() -> Self {
        Self { slots: Arc::new(Semaphore::new(DEFAULT_CONCURRENCY)), limit: Mutex::new(DEFAULT_CONCURRENCY) }
    }
}

impl DeployQueue {
    /// A larger limit starts waiting deployments at once. A smaller one never interrupts running
    /// deployments: their slots are taken away as they finish.
    pub fn set_limit(&self, limit: usize) {
        let limit = limit.clamp(1, MAX_CONCURRENCY);
        let Ok(mut current) = self.limit.lock() else { return };
        if limit > *current {
            self.slots.add_permits(limit - *current);
        } else {
            for _ in limit..*current {
                let slots = self.slots.clone();
                tokio::spawn(async move {
                    if let Ok(slot) = slots.acquire_owned().await {
                        slot.forget();
                    }
                });
            }
        }
        *current = limit;
    }

    pub fn limit(&self) -> usize {
        self.limit.lock().map_or(DEFAULT_CONCURRENCY, |l| *l)
    }

    /// A slot if one is free right now.
    pub fn try_acquire(&self) -> Option<OwnedSemaphorePermit> {
        self.slots.clone().try_acquire_owned().ok()
    }

    /// Waits for a slot. `None` only when the queue is closed.
    pub async fn acquire(&self) -> Option<OwnedSemaphorePermit> {
        self.slots.clone().acquire_owned().await.ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn only_one_to_three_is_accepted() {
        assert_eq!(parse_concurrency(" 2 "), Some(2));
        for bad in ["0", "4", "-1", "", "two"] {
            assert_eq!(parse_concurrency(bad), None, "{bad}");
        }
    }

    #[tokio::test]
    async fn the_limit_can_grow_and_shrink_while_deployments_run() {
        let q = Arc::new(DeployQueue::default());
        let first = q.try_acquire().expect("one slot by default");
        assert!(q.try_acquire().is_none(), "one at a time by default");

        let waiting = tokio::spawn({
            let q = q.clone();
            async move { q.acquire().await }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        q.set_limit(2);
        let second = tokio::time::timeout(Duration::from_secs(2), waiting).await.expect("starts at once").unwrap().unwrap();
        assert!(q.try_acquire().is_none());

        q.set_limit(1);
        tokio::time::sleep(Duration::from_millis(20)).await;
        drop(first);
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(q.try_acquire().is_none(), "one is still running and the limit is one");
        drop(second);
        tokio::time::sleep(Duration::from_millis(20)).await;
        let only = q.try_acquire().expect("free again");
        assert!(q.try_acquire().is_none());
        drop(only);
    }
}
