//! Wrong passwords block the address they come from, never the account, so nobody can keep the
//! owner of an account out. An address that goes on is blocked for longer each time, and in the end
//! from the whole panel until an admin lifts it. So is one that never stops sending requests.
//! Blocks are in the database: restarting the panel does not end them.
//!
//! This computer itself is never blocked completely, so an admin always gets in through an SSH
//! tunnel. Neither is Cloudflare, which brings everybody: the visitor behind it is.

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv6Addr};
use std::sync::{Mutex, RwLock};

use serde::Serialize;

use super::manager::Auth;

/// Minutes of the first, second, … block. After the last one the address is blocked completely.
const STEPS: [i64; 6] = [10, 30, 60, 6 * 60, 12 * 60, 24 * 60];
/// Wrong passwords within an hour before an address is blocked.
pub const MAX_TRIES: u32 = 5;
const TRIES_COUNT_FOR_S: u64 = 3600;
/// An address starts at the first step again when it was quiet this long after its last block.
const FORGET_AFTER_MS: i64 = 24 * 3_600_000;
const MAX_ADDRESSES: usize = 20_000;
/// Refused requests without a session within an hour before an address is blocked completely.
const MAX_REFUSED: u32 = 500;
const REFUSED_COUNT_FOR_S: u64 = 3600;

/// An answer to a wrong password that used up the last try.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Blocked {
    Seconds(u64),
    UntilLifted,
}

/// Addresses that are blocked from the whole panel, and how often the others were refused lately.
#[derive(Default)]
pub struct Gate {
    shut: RwLock<HashSet<String>>,
    refused: Mutex<HashMap<String, (u64, u32)>>,
}

impl Gate {
    /// Counts a refused request. True at the moment it is one too many.
    fn too_much(&self, key: &str, now_s: u64) -> bool {
        let mut map = self.refused.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() >= MAX_ADDRESSES {
            map.retain(|_, (first, _)| now_s.saturating_sub(*first) <= REFUSED_COUNT_FOR_S);
            if map.len() >= MAX_ADDRESSES {
                map.clear();
            }
        }
        let entry = map.entry(key.to_string()).or_insert((now_s, 0));
        if now_s.saturating_sub(entry.0) > REFUSED_COUNT_FOR_S {
            *entry = (now_s, 0);
        }
        entry.1 += 1;
        if entry.1 < MAX_REFUSED {
            return false;
        }
        map.remove(key);
        true
    }

    fn set(&self, key: &str, shut: bool) {
        let mut set = self.shut.write().unwrap_or_else(|e| e.into_inner());
        if shut {
            set.insert(key.to_string());
        } else {
            set.remove(key);
        }
    }
}

/// Addresses that everybody can share: this computer (an SSH tunnel), and Cloudflare when it did not
/// say who the visitor is. They are never blocked completely, nor for longer than the first step.
fn is_shared(key: &str) -> bool {
    key.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback() || is_cloudflare(ip))
}

/// Cloudflare's own addresses, from <https://www.cloudflare.com/ips/> (January 2027).
pub fn is_cloudflare(ip: IpAddr) -> bool {
    const V4: [([u8; 4], u32); 15] = [
        ([173, 245, 48, 0], 20), ([103, 21, 244, 0], 22), ([103, 22, 200, 0], 22), ([103, 31, 4, 0], 22),
        ([141, 101, 64, 0], 18), ([108, 162, 192, 0], 18), ([190, 93, 240, 0], 20), ([188, 114, 96, 0], 20),
        ([197, 234, 240, 0], 22), ([198, 41, 128, 0], 17), ([162, 158, 0, 0], 15), ([104, 16, 0, 0], 13),
        ([104, 24, 0, 0], 14), ([172, 64, 0, 0], 13), ([131, 0, 72, 0], 22),
    ];
    const V6: [(u32, u32); 7] = [
        (0x2400_cb00, 32), (0x2606_4700, 32), (0x2803_f800, 32), (0x2405_b500, 32), (0x2405_8100, 32),
        (0x2a06_98c0, 29), (0x2c0f_f248, 32),
    ];
    let within = |ip: u32, net: u32, bits: u32| (ip ^ net) >> (32 - bits) == 0;
    match ip.to_canonical() {
        IpAddr::V4(v4) => V4.iter().any(|(net, bits)| within(u32::from(v4), u32::from_be_bytes(*net), *bits)),
        IpAddr::V6(v6) => V6.iter().any(|(net, bits)| within((u128::from(v6) >> 96) as u32, *net, *bits)),
    }
}

/// Who an address counts for. One IPv6 customer has a whole /64 of addresses.
pub fn counted_as(ip: IpAddr) -> IpAddr {
    match ip.to_canonical() {
        IpAddr::V6(v6) => {
            let s = v6.segments();
            IpAddr::V6(Ipv6Addr::new(s[0], s[1], s[2], s[3], 0, 0, 0, 0))
        }
        v4 => v4,
    }
}

fn key_of(address: &str) -> String {
    address.parse::<IpAddr>().map_or_else(|_| address.to_string(), |ip| counted_as(ip).to_string())
}

struct Tries {
    first_s: u64,
    by_name: HashMap<String, u32>,
}

impl Tries {
    fn total(&self) -> u32 {
        self.by_name.values().sum()
    }
}

/// The wrong passwords of addresses that are not blocked (yet).
#[derive(Default)]
pub struct Counter(Mutex<HashMap<String, Tries>>);

impl Counter {
    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, Tries>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Takes one of the tries before the password is checked, so that many requests at the same
    /// moment don't get more of them. False when none is left.
    fn take(&self, key: &str, name: &str, now_s: u64) -> bool {
        let mut map = self.map();
        let fresh = |t: &Tries| now_s.saturating_sub(t.first_s) <= TRIES_COUNT_FOR_S;
        if map.len() >= MAX_ADDRESSES {
            map.retain(|_, t| fresh(t));
            if map.len() >= MAX_ADDRESSES {
                map.clear();
            }
        }
        if map.get(key).is_some_and(|t| !fresh(t)) {
            map.remove(key);
        }
        let tries = map.entry(key.to_string()).or_insert_with(|| Tries { first_s: now_s, by_name: HashMap::new() });
        if tries.total() >= MAX_TRIES {
            return false;
        }
        *tries.by_name.entry(name.to_string()).or_insert(0) += 1;
        true
    }

    /// The right password: only the tries for this name are given back. Otherwise somebody with an
    /// account could sign in now and then to go on guessing another one's password.
    fn right(&self, key: &str, name: &str) {
        let mut map = self.map();
        if let Some(tries) = map.get_mut(key) {
            tries.by_name.remove(name);
            if tries.by_name.is_empty() {
                map.remove(key);
            }
        }
    }

    fn used(&self, key: &str) -> u32 {
        self.map().get(key).map_or(0, Tries::total)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginBlock {
    pub address: String,
    pub level: i32,
    pub blocked_at: i64,
    /// `None`: blocked completely, until an admin lifts it.
    pub until: Option<i64>,
    pub reason: String,
    pub name: String,
}

/// One page of the list, and how many there are in all.
#[derive(Serialize)]
pub struct LoginBlocks {
    pub items: Vec<LoginBlock>,
    /// Blocks that match the search and filter.
    pub found: i64,
    pub complete: i64,
    pub timed: i64,
}

pub const PAGE: i64 = 25;

impl Auth {
    /// Reads the complete blocks. Once, when the panel starts.
    pub async fn load_gate(&self) {
        if let Ok(rows) = sqlx::query_scalar::<_, String>("SELECT address FROM login_blocks WHERE until IS NULL").fetch_all(&self.db).await {
            *self.gate.shut.write().unwrap_or_else(|e| e.into_inner()) = rows.into_iter().collect();
        }
    }

    /// Whether this address is blocked from the whole panel.
    pub fn is_shut_out(&self, address: &str) -> bool {
        let shut = self.gate.shut.read().unwrap_or_else(|e| e.into_inner());
        !shut.is_empty() && shut.contains(&key_of(address))
    }

    /// Counts a refused request without a session. True when that blocked the address completely.
    pub async fn note_refused(&self, address: &str) -> bool {
        let key = key_of(address);
        if is_shared(&key) || !self.gate.too_much(&key, Self::now_secs()) {
            return false;
        }
        // Somebody who uses the panel sits behind this address: a broken tab, not an attack.
        let in_use = sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM sessions WHERE ip = $1 AND expires_at > $2)")
            .bind(address)
            .bind(Self::now_secs() as i64)
            .fetch_one(&self.db)
            .await
            .unwrap_or(true);
        !in_use && self.shut_out(&key, "requests", "").await
    }

    async fn shut_out(&self, key: &str, reason: &str, name: &str) -> bool {
        let done = sqlx::query(
            "INSERT INTO login_blocks(address, level, blocked_at, until, reason, name) VALUES($1, $2, $3, NULL, $4, $5)
             ON CONFLICT (address) DO UPDATE SET level = EXCLUDED.level, blocked_at = EXCLUDED.blocked_at, until = NULL,
                 reason = EXCLUDED.reason, name = EXCLUDED.name",
        )
        .bind(key)
        .bind(STEPS.len() as i32 + 1)
        .bind(Self::now_millis() as i64)
        .bind(reason)
        .bind(name)
        .execute(&self.db)
        .await
        .is_ok();
        if done {
            self.gate.set(key, true);
        }
        done
    }

    /// Seconds until this address may sign in again, or `None` when it may now.
    pub async fn address_blocked_for(&self, address: &str) -> Option<u64> {
        let now = Self::now_millis() as i64;
        let until: Option<i64> = sqlx::query_scalar("SELECT until FROM login_blocks WHERE address = $1 AND until > $2")
            .bind(key_of(address))
            .bind(now)
            .fetch_optional(&self.db)
            .await
            .ok()
            .flatten();
        until.map(|until| ((until - now) as u64).div_ceil(1000))
    }

    /// Call before a password is checked. False when the address has no try left.
    pub fn take_login_try(&self, address: &str, name: &str) -> bool {
        self.login_tries.take(&key_of(address), name, Self::now_secs())
    }

    pub fn login_tries_left(&self, address: &str) -> u32 {
        MAX_TRIES.saturating_sub(self.login_tries.used(&key_of(address)))
    }

    pub fn right_password(&self, address: &str, name: &str) {
        self.login_tries.right(&key_of(address), name);
    }

    /// Call after a wrong password. Blocks the address when that was its last try, and returns for
    /// how long.
    pub async fn block_after_wrong_password(&self, address: &str, name: &str) -> Option<Blocked> {
        let key = key_of(address);
        if self.login_tries.used(&key) < MAX_TRIES {
            return None;
        }
        let now = Self::now_millis() as i64;
        let _ = sqlx::query("DELETE FROM login_blocks WHERE until < $1").bind(now - 7 * FORGET_AFTER_MS).execute(&self.db).await;
        let before: Option<i32> = sqlx::query_scalar("SELECT level FROM login_blocks WHERE address = $1 AND until > $2")
            .bind(&key)
            .bind(now - FORGET_AFTER_MS)
            .fetch_optional(&self.db)
            .await
            .ok()
            .flatten();
        let level = before.filter(|_| !is_shared(&key)).map_or(1, |l| l + 1);
        if level > STEPS.len() as i32 {
            self.login_tries.map().remove(&key);
            return Some(if self.shut_out(&key, "password", name).await { Blocked::UntilLifted } else { Blocked::Seconds(60) });
        }
        let ms = STEPS[level as usize - 1] * 60_000;
        // Two requests can get here together: only the first one counts.
        let blocked = sqlx::query(
            "INSERT INTO login_blocks(address, level, blocked_at, until, reason, name) VALUES($1, $2, $3, $4, 'password', $5)
             ON CONFLICT (address) DO UPDATE SET level = EXCLUDED.level, blocked_at = EXCLUDED.blocked_at,
                 until = EXCLUDED.until, reason = EXCLUDED.reason, name = EXCLUDED.name
             WHERE login_blocks.until <= EXCLUDED.blocked_at",
        )
        .bind(&key)
        .bind(level)
        .bind(now)
        .bind(now + ms)
        .bind(name)
        .execute(&self.db)
        .await;
        if blocked.is_err() {
            // Without the database the tries stay used up, which stops the address too.
            return Some(Blocked::Seconds(60));
        }
        self.login_tries.map().remove(&key);
        self.address_blocked_for(address).await.map(Blocked::Seconds)
    }

    /// `kind`: "complete", "timed", or anything else for both.
    pub async fn login_blocks(&self, search: &str, kind: &str, page: i64) -> Result<LoginBlocks, sqlx::Error> {
        let now = Self::now_millis() as i64;
        // What was typed is looked for as it is: % and _ have no meaning here.
        let search = search.trim().to_lowercase();
        let found = "(until IS NULL OR until > $1) AND ($2 = '' OR POSITION($2 IN address) > 0 OR POSITION($2 IN name) > 0)
             AND ($3 = '' OR ($3 = 'complete') = (until IS NULL))";
        let kind = if matches!(kind, "complete" | "timed") { kind } else { "" };
        let rows: Vec<(String, i32, i64, Option<i64>, String, String)> = sqlx::query_as(&format!(
            "SELECT address, level, blocked_at, until, reason, name FROM login_blocks WHERE {found}
             ORDER BY (until IS NULL) DESC, blocked_at DESC, address LIMIT {PAGE} OFFSET $4"
        ))
        .bind(now)
        .bind(&search)
        .bind(kind)
        .bind(page.clamp(0, 100_000) * PAGE)
        .fetch_all(&self.db)
        .await?;
        let found: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM login_blocks WHERE {found}"))
            .bind(now)
            .bind(&search)
            .bind(kind)
            .fetch_one(&self.db)
            .await?;
        let (complete, timed): (i64, i64) =
            sqlx::query_as("SELECT COUNT(*) FILTER (WHERE until IS NULL), COUNT(*) FILTER (WHERE until > $1) FROM login_blocks")
                .bind(now)
                .fetch_one(&self.db)
                .await?;
        let items = rows
            .into_iter()
            .map(|(address, level, blocked_at, until, reason, name)| LoginBlock { address, level, blocked_at, until, reason, name })
            .collect();
        Ok(LoginBlocks { items, found, complete, timed })
    }

    /// Ends blocks and forgets the earlier ones of these addresses, or of every address. Returns
    /// how many there were.
    pub async fn unblock(&self, addresses: Option<&[String]>) -> Result<u64, sqlx::Error> {
        let keys: Option<Vec<String>> = addresses.map(|list| list.iter().map(|a| key_of(a.trim())).collect());
        let done = sqlx::query("DELETE FROM login_blocks WHERE $1::text[] IS NULL OR address = ANY($1)").bind(&keys).execute(&self.db).await?;
        match &keys {
            Some(keys) => keys.iter().for_each(|key| {
                self.login_tries.map().remove(key);
                self.gate.set(key, false);
            }),
            None => {
                self.login_tries.map().clear();
                self.gate.shut.write().unwrap_or_else(|e| e.into_inner()).clear();
            }
        }
        Ok(done.rows_affected())
    }

    /// A new password was set for this person: whoever was blocked while trying it may try the new
    /// one. `names` holds the username and the email, as either can be typed.
    pub async fn lift_blocks_of(&self, names: &[&str]) {
        let names: Vec<String> = names.iter().map(|n| n.trim().to_lowercase()).filter(|n| !n.is_empty()).collect();
        self.login_tries.map().retain(|_, t| {
            names.iter().for_each(|n| {
                t.by_name.remove(n);
            });
            !t.by_name.is_empty()
        });
        let _ = sqlx::query("UPDATE login_blocks SET until = $1 WHERE name = ANY($2) AND until > $1")
            .bind(Self::now_millis() as i64)
            .bind(&names)
            .execute(&self.db)
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn auth() -> Auth {
        Auth::with_timeouts(crate::pg_control::test_db::isolated_pool().await, 3600, 0)
    }

    async fn fail(auth: &Auth, ip: &str, name: &str) -> Option<Blocked> {
        assert!(auth.take_login_try(ip, name));
        auth.block_after_wrong_password(ip, name).await
    }

    async fn use_up(auth: &Auth, ip: &str) -> Blocked {
        for _ in 1..MAX_TRIES {
            assert_eq!(fail(auth, ip, "admin").await, None);
        }
        fail(auth, ip, "admin").await.unwrap()
    }

    async fn end_blocks(auth: &Auth, ago: i64) {
        sqlx::query("UPDATE login_blocks SET until = $1 WHERE until IS NOT NULL").bind(Auth::now_millis() as i64 - ago).execute(&auth.db).await.unwrap();
    }

    fn about(blocked: Blocked, minutes: u64) -> bool {
        matches!(blocked, Blocked::Seconds(s) if (minutes * 60 - 5..=minutes * 60).contains(&s))
    }

    #[tokio::test]
    async fn each_block_is_longer_and_the_last_one_is_complete() {
        let auth = auth().await;
        let bad = "203.0.113.9";
        for minutes in [10, 30, 60, 360, 720, 1440] {
            let blocked = use_up(&auth, bad).await;
            assert!(about(blocked, minutes), "{minutes} min, got {blocked:?}");
            assert!(auth.address_blocked_for(bad).await.is_some() && !auth.is_shut_out(bad));
            assert!(auth.address_blocked_for("198.51.100.4").await.is_none(), "the owner's address is free");
            end_blocks(&auth, 1).await;
            assert!(auth.address_blocked_for(bad).await.is_none());
        }
        assert_eq!(use_up(&auth, bad).await, Blocked::UntilLifted);
        assert!(auth.is_shut_out(bad) && !auth.is_shut_out("198.51.100.4"));
        // It is still there after a restart.
        let again = Auth::with_timeouts(auth.db.clone(), 3600, 0);
        again.load_gate().await;
        assert!(again.is_shut_out(bad));
        assert_eq!(auth.unblock(Some(&[bad.to_string()])).await.unwrap(), 1);
        assert!(!auth.is_shut_out(bad));
        assert!(about(use_up(&auth, bad).await, 10), "an admin's word starts it over");
        end_blocks(&auth, FORGET_AFTER_MS + 1).await;
        assert!(about(use_up(&auth, bad).await, 10), "so does a quiet day");
    }

    #[tokio::test]
    async fn addresses_that_everybody_shares_are_never_blocked_completely() {
        let auth = auth().await;
        for shared in ["127.0.0.1", "172.68.10.20", "2606:4700::1"] {
            for _ in 0..8 {
                assert!(about(use_up(&auth, shared).await, 10), "{shared}");
                end_blocks(&auth, 1).await;
            }
            for _ in 0..=MAX_REFUSED {
                assert!(!auth.note_refused(shared).await);
            }
            assert!(!auth.is_shut_out(shared));
        }
    }

    #[tokio::test]
    async fn an_address_that_never_stops_is_blocked_completely() {
        let auth = auth().await;
        for _ in 1..MAX_REFUSED {
            assert!(!auth.note_refused("203.0.113.9").await);
        }
        assert!(auth.note_refused("203.0.113.9").await);
        assert!(auth.is_shut_out("203.0.113.9"));
        // Not when somebody works from there.
        sqlx::query("INSERT INTO users(id, username, password_hash, disabled, created_at) VALUES(1, 'admin', 'x', FALSE, 1)").execute(&auth.db).await.unwrap();
        auth.create_session_with_meta(1, "198.51.100.4", "").await.unwrap();
        for _ in 0..=MAX_REFUSED {
            assert!(!auth.note_refused("198.51.100.4").await);
        }
        // Slowly is fine.
        let gate = Gate::default();
        for hour in 0..5 {
            for _ in 1..MAX_REFUSED {
                assert!(!gate.too_much("a", 1000 + hour * (REFUSED_COUNT_FOR_S + 1)));
            }
        }
    }

    #[tokio::test]
    async fn the_list_is_searched_and_lifted() {
        let auth = auth().await;
        for i in 0..60 {
            auth.shut_out(&format!("203.0.113.{i}"), "requests", "").await;
        }
        use_up(&auth, "198.51.100.7").await;
        let all = auth.login_blocks("", "", 0).await.unwrap();
        assert_eq!((all.items.len(), all.found, all.complete, all.timed), (25, 61, 60, 1));
        assert_eq!(auth.login_blocks("", "", 2).await.unwrap().items.len(), 11);
        assert_eq!(auth.login_blocks("ADMIN", "", 0).await.unwrap().items[0].address, "198.51.100.7");
        assert_eq!(auth.login_blocks("", "timed", 0).await.unwrap().found, 1);
        assert_eq!(auth.login_blocks("%", "", 0).await.unwrap().found, 0, "no wildcards");
        let two: Vec<String> = ["203.0.113.1", "203.0.113.2"].map(String::from).into();
        assert_eq!(auth.unblock(Some(&two)).await.unwrap(), 2);
        assert!(!auth.is_shut_out("203.0.113.1") && auth.is_shut_out("203.0.113.3"));
        assert_eq!(auth.unblock(None).await.unwrap(), 59);
        assert!(!auth.is_shut_out("203.0.113.3"));
    }

    #[test]
    fn tries_cannot_be_won_back_with_another_account() {
        let c = Counter::default();
        for _ in 0..4 {
            assert!(c.take("a", "admin", 100));
        }
        assert!(c.take("a", "own-account", 100));
        c.right("a", "own-account");
        assert_eq!(c.used("a"), 4);
        assert!(c.take("a", "admin", 100));
        assert!(!c.take("a", "admin", 100), "many at once get no more than the limit");
        assert!(c.take("b", "admin", 100));
        assert!(c.take("a", "admin", 100 + TRIES_COUNT_FOR_S + 1), "old ones are forgotten");
    }

    #[test]
    fn an_ipv6_network_counts_as_one_address() {
        assert_eq!(key_of("2001:db8:1:2::1"), key_of("2001:db8:1:2:ffff::9"));
        assert_ne!(key_of("2001:db8:1:2::1"), key_of("2001:db8:1:3::1"));
        assert_eq!(key_of("::ffff:203.0.113.1"), "203.0.113.1");
    }
}
