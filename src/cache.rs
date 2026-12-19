use axum::body::Bytes;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::watch;

/// How long each kind of answer is kept. Anything a person changes clears the cache at once (every
/// successful write does), so these only bound how late a change made outside the panel can show up.
pub mod ttl {
    use std::time::Duration;

    /// Overview: apps and databases with their live numbers. Screens refresh every few seconds.
    pub const OVERVIEW: Duration = Duration::from_secs(6);
    /// Plain lists: apps, databases, nodes.
    pub const LIST: Duration = Duration::from_secs(8);
    /// Things that change slowly or are recorded once a minute: uptime, limits.
    pub const SLOW: Duration = Duration::from_secs(20);
}

/// The part of a cache key that says whose view of the data this is. Administrators see the same
/// data, so they share one copy; everyone else has their own, because what they may see differs.
pub fn scope_of(user: &crate::auth::User) -> String {
    scope_for(user.id, user.is_admin, user.disabled)
}

pub fn scope_for(user_id: i64, is_admin: bool, disabled: bool) -> String {
    if is_admin && !disabled {
        "admin".to_string()
    } else {
        format!("u{user_id}")
    }
}

struct CacheEntry {
    bytes: Bytes,
    gzip: OnceLock<Option<Bytes>>,
    expires_at: Instant,
}

#[derive(Serialize, Clone, Debug)]
pub struct CacheStats {
    pub hits: u64,
    pub misses: u64,
    pub invalidations: u64,
    pub entries: usize,
    #[serde(rename = "hitRatePct")]
    pub hit_rate_pct: f64,
}

pub struct AppCache {
    store: RwLock<HashMap<String, CacheEntry>>,
    inflight: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
    generation: AtomicU64,
    hits: AtomicU64,
    misses: AtomicU64,
    invalidations: AtomicU64,
}

pub enum InflightRole {
    Leader(InflightGuard),
    Follower(watch::Receiver<bool>),
}

pub struct InflightGuard {
    key: String,
    tx: watch::Sender<bool>,
    inflight: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = self.inflight.lock() {
            if let Some(current) = map.get(&self.key) {
                if current.same_channel(&self.tx) {
                    map.remove(&self.key);
                }
            }
        }
        let _ = self.tx.send(true);
    }
}

impl AppCache {
    pub fn new() -> Self {
        Self {
            store: RwLock::new(HashMap::with_capacity(32)),
            inflight: Arc::new(Mutex::new(HashMap::with_capacity(16))),
            generation: AtomicU64::new(0),
            hits: AtomicU64::new(0),
            misses: AtomicU64::new(0),
            invalidations: AtomicU64::new(0),
        }
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    pub fn acquire_inflight(&self, key: &str) -> InflightRole {
        let mut map = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = map.get(key) {
            return InflightRole::Follower(existing.subscribe());
        }
        let (tx, _rx) = watch::channel(false);
        map.insert(key.to_string(), tx.clone());
        InflightRole::Leader(InflightGuard {
            key: key.to_string(),
            tx,
            inflight: Arc::clone(&self.inflight),
        })
    }

    /// Returns cached payload along with an encoded gzip copy when requested by the caller.
    /// Lazily compresses payloads >= 1 KiB once per cache entry using shared read locking.
    /// Counts one hit or one miss for the lookup.
    pub fn get_bytes_negotiated(&self, key: &str, want_gzip: bool) -> Option<(Bytes, bool)> {
        self.lookup(key, want_gzip, true)
    }

    /// The same lookup without touching the hit and miss counters. A request that already counted
    /// its miss uses this to look again (after waiting for another request to fill the entry).
    pub fn peek_bytes_negotiated(&self, key: &str, want_gzip: bool) -> Option<(Bytes, bool)> {
        self.lookup(key, want_gzip, false)
    }

    /// A request that counted a miss and was then answered from another request's work did not
    /// touch the database, so it counts as a hit instead.
    pub fn convert_miss_to_hit(&self) {
        let mut current = self.misses.load(Ordering::Relaxed);
        while current > 0 {
            match self.misses.compare_exchange_weak(current, current - 1, Ordering::Relaxed, Ordering::Relaxed) {
                Ok(_) => break,
                Err(seen) => current = seen,
            }
        }
        self.hits.fetch_add(1, Ordering::Relaxed);
    }

    fn lookup(&self, key: &str, want_gzip: bool, count: bool) -> Option<(Bytes, bool)> {
        let now = Instant::now();
        if let Ok(map) = self.store.read() {
            if let Some(entry) = map.get(key) {
                if entry.expires_at > now {
                    if count {
                        self.hits.fetch_add(1, Ordering::Relaxed);
                    }
                    if want_gzip {
                        let gz = entry
                            .gzip
                            .get_or_init(|| crate::static_assets::gzip_compress_bytes(&entry.bytes));
                        if let Some(gz_bytes) = gz {
                            return Some((gz_bytes.clone(), true));
                        }
                    }
                    return Some((entry.bytes.clone(), false));
                }
            }
        }
        if count {
            self.misses.fetch_add(1, Ordering::Relaxed);
        }
        None
    }

    pub fn set_bytes_with_gzip(&self, key: String, bytes: Bytes, pre_gzip: Option<Bytes>, ttl: Duration) {
        let now = Instant::now();
        let gzip = OnceLock::new();
        if let Some(gz) = pre_gzip {
            let _ = gzip.set(Some(gz));
        }
        if let Ok(mut map) = self.store.write() {
            if map.len() >= 64 {
                map.retain(|_, v| v.expires_at > now);
            }
            map.insert(
                key,
                CacheEntry {
                    bytes,
                    gzip,
                    expires_at: now + ttl,
                },
            );
        }
    }

    pub fn set_bytes_with_gzip_if_gen(
        &self,
        key: String,
        bytes: Bytes,
        pre_gzip: Option<Bytes>,
        ttl: Duration,
        expected_gen: u64,
    ) {
        if self.generation.load(Ordering::Acquire) == expected_gen {
            self.set_bytes_with_gzip(key, bytes, pre_gzip, ttl);
        }
    }

    pub fn prune_expired(&self) {
        let now = Instant::now();
        if let Ok(mut map) = self.store.write() {
            map.retain(|_, v| v.expires_at > now);
        }
    }

    pub fn invalidate_prefix(&self, prefix: &str) {
        self.generation.fetch_add(1, Ordering::Release);
        self.invalidations.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut map) = self.store.write() {
            map.retain(|k, _| !k.starts_with(prefix));
        }
    }

    pub fn invalidate_project(&self, project_id: i64) {
        self.generation.fetch_add(1, Ordering::Release);
        self.invalidations.fetch_add(1, Ordering::Relaxed);
        let p_tag = format!(":p{}:", project_id);
        if let Ok(mut map) = self.store.write() {
            map.retain(|k, _| {
                !k.contains(&p_tag)
                    && !k.starts_with("overview:")
                    && !k.starts_with("monitor:")
                    && !k.starts_with("projects:")
                    && !k.starts_with("deployments:")
                    && !k.starts_with("audit:")
                    && !k.starts_with("databases:")
                    && !k.starts_with("nodes:")
                    && !k.starts_with("uptime:")
                    && !k.starts_with("limits:")
            });
        }
    }

    pub fn invalidate_all(&self) {
        self.generation.fetch_add(1, Ordering::Release);
        self.invalidations.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut map) = self.store.write() {
            map.clear();
        }
    }

    pub fn stats(&self) -> CacheStats {
        let hits = self.hits.load(Ordering::Relaxed);
        let misses = self.misses.load(Ordering::Relaxed);
        let invalidations = self.invalidations.load(Ordering::Relaxed);
        let total = hits + misses;
        let hit_rate_pct = if total > 0 {
            ((hits as f64 / total as f64) * 1000.0).round() / 10.0
        } else {
            100.0
        };
        let now = Instant::now();
        let entries = self
            .store
            .read()
            .map(|m| m.values().filter(|e| e.expires_at > now).count())
            .unwrap_or(0);

        CacheStats {
            hits,
            misses,
            invalidations,
            entries,
            hit_rate_pct,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn administrators_share_a_copy_and_nobody_else_does() {
        assert_eq!(scope_for(1, true, false), "admin");
        assert_eq!(scope_for(7, false, false), "u7");
        assert_eq!(scope_for(1, true, true), "u1", "a disabled administrator is not treated as one");
    }

    #[test]
    fn each_lookup_counts_once_and_a_peek_counts_nothing() {
        let c = AppCache::new();
        assert!(c.get_bytes_negotiated("k", false).is_none());
        assert_eq!((c.stats().hits, c.stats().misses), (0, 1));
        c.set_bytes_with_gzip("k".into(), Bytes::from_static(b"v"), None, Duration::from_secs(60));
        assert!(c.peek_bytes_negotiated("k", false).is_some());
        assert_eq!((c.stats().hits, c.stats().misses), (0, 1), "peeking does not count");
        assert!(c.get_bytes_negotiated("k", false).is_some());
        assert_eq!((c.stats().hits, c.stats().misses), (1, 1));
        c.convert_miss_to_hit();
        assert_eq!((c.stats().hits, c.stats().misses), (2, 0));
        c.convert_miss_to_hit();
        assert_eq!((c.stats().hits, c.stats().misses), (3, 0), "the miss count never goes below zero");
    }

    #[test]
    fn write_after_invalidation_is_dropped() {
        let c = AppCache::new();
        let gen = c.generation();
        c.invalidate_all(); // a change lands while the old data is being loaded
        c.set_bytes_with_gzip_if_gen("k".into(), Bytes::from_static(b"old"), None, Duration::from_secs(60), gen);
        assert!(c.get_bytes_negotiated("k", false).is_none(), "stale data must not be cached");

        let gen = c.generation();
        c.set_bytes_with_gzip_if_gen("k".into(), Bytes::from_static(b"new"), None, Duration::from_secs(60), gen);
        assert_eq!(c.get_bytes_negotiated("k", false).unwrap().0, Bytes::from_static(b"new"));

        c.set_bytes_with_gzip_if_gen("backups:p7:list".into(), Bytes::from_static(b"x"), None, Duration::from_secs(60), c.generation());
        c.invalidate_project(7);
        assert!(c.get_bytes_negotiated("backups:p7:list", false).is_none());
    }
}
