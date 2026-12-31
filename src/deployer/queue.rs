//! How many deployments one server runs at the same time.

use std::sync::{Arc, Mutex};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::db::DbPool;

/// Platform setting: deployments that may run at the same time on each server.
pub const CONCURRENCY_SETTING: &str = "deploy_concurrency";
/// Different apps never wait for each other unless an admin sets a limit: running builds share the
/// server's CPU and memory (see `build_share`).
pub const NO_LIMIT: usize = 0;
pub const MAX_CONCURRENCY: usize = 1000;
/// Slots that stand for "no limit".
const UNLIMITED_SLOTS: usize = 1_000_000;

/// The saved setting, or the default when it is missing or out of range.
pub async fn configured_concurrency(db: &DbPool) -> usize {
    sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
        .bind(CONCURRENCY_SETTING)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
        .and_then(|v| parse_concurrency(&v))
        .unwrap_or(NO_LIMIT)
}

pub fn parse_concurrency(value: &str) -> Option<usize> {
    value.trim().parse().ok().filter(|n| (0..=MAX_CONCURRENCY).contains(n))
}

/// First come, first served queue whose size can change while deployments wait in it.
pub struct DeployQueue {
    slots: Arc<Semaphore>,
    limit: Mutex<usize>,
}

impl Default for DeployQueue {
    fn default() -> Self {
        Self { slots: Arc::new(Semaphore::new(UNLIMITED_SLOTS)), limit: Mutex::new(UNLIMITED_SLOTS) }
    }
}

impl DeployQueue {
    /// 0 means no limit. A larger limit starts waiting deployments at once. A smaller one never interrupts running
    /// deployments: their slots are taken away as they finish.
    pub fn set_limit(&self, limit: usize) {
        let limit = if limit == NO_LIMIT { UNLIMITED_SLOTS } else { limit.min(MAX_CONCURRENCY) };
        let Ok(mut current) = self.limit.lock() else { return };
        if limit > *current {
            self.slots.add_permits(limit - *current);
        } else {
            // Free slots go at once, those in use when their deployment ends.
            let free = self.slots.forget_permits(*current - limit);
            for _ in limit + free..*current {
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
        self.limit.lock().map_or(UNLIMITED_SLOTS, |l| *l)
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
    fn only_whole_numbers_in_range_are_accepted() {
        assert_eq!(parse_concurrency(" 2 "), Some(2));
        assert_eq!(parse_concurrency("0"), Some(NO_LIMIT));
        for bad in ["1001", "-1", "", "two"] {
            assert_eq!(parse_concurrency(bad), None, "{bad}");
        }
    }

    #[tokio::test]
    async fn the_limit_can_grow_and_shrink_while_deployments_run() {
        let q = Arc::new(DeployQueue::default());
        let all: Vec<_> = (0..150).filter_map(|_| q.try_acquire()).collect();
        assert_eq!(all.len(), 150, "nobody waits by default");
        q.set_limit(1);
        assert!(q.try_acquire().is_none(), "150 still run");
        tokio::time::sleep(Duration::from_millis(20)).await;
        drop(all);
        tokio::time::sleep(Duration::from_millis(20)).await;
        let first = q.try_acquire().expect("one slot");
        assert!(q.try_acquire().is_none(), "one at a time now");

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
