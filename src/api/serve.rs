//! Accepts the panel's connections, with limits, so that a few computers cannot use them all up:
//! - a request must be sent within a few seconds, and an idle connection is closed,
//! - one address can hold only so many connections (not Caddy, which brings everybody's),
//! - the total stays below what the process may open, so files and databases keep working.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::{body::Body, extract::ConnectInfo, Router};
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tower::ServiceExt;

use crate::auth::blocks::counted_as;

/// Time to send the head of a request, which is also how long a connection may sit idle.
const HEAD_TIMEOUT: Duration = Duration::from_secs(15);
/// The same for a proxy on this machine. Longer than the two minutes Caddy keeps its connections.
const LOCAL_HEAD_TIMEOUT: Duration = Duration::from_secs(180);
const PER_ADDRESS: usize = 128;
const MAX_CONNECTIONS: usize = 8192;
/// Open files kept free for everything that is not a visitor.
const SPARE_FILES: u64 = 512;

/// Asks the system for as many open files as it allows, and returns how many that is.
fn raise_open_files() -> u64 {
    let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: both calls only read or write the struct passed to them.
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) != 0 {
            return 1024;
        }
        let wanted = libc::rlimit { rlim_cur: limit.rlim_max.min(65_536).max(limit.rlim_cur), rlim_max: limit.rlim_max };
        if libc::setrlimit(libc::RLIMIT_NOFILE, &wanted) == 0 {
            limit.rlim_cur = wanted.rlim_cur;
        }
    }
    limit.rlim_cur as u64
}

fn max_connections(open_files: u64) -> usize {
    (open_files.saturating_sub(SPARE_FILES) as usize).clamp(128, MAX_CONNECTIONS)
}

#[derive(Clone, Default)]
struct PerAddress(Arc<Mutex<HashMap<IpAddr, usize>>>);

/// One counted connection; it is given back when dropped.
struct Counted(PerAddress, IpAddr);

impl PerAddress {
    fn take(&self, ip: IpAddr, max: usize) -> Option<Counted> {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let open = map.entry(ip).or_insert(0);
        if *open >= max {
            return None;
        }
        *open += 1;
        Some(Counted(self.clone(), ip))
    }
}

impl Drop for Counted {
    fn drop(&mut self) {
        let mut map = self.0 .0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(open) = map.get_mut(&self.1) {
            *open -= 1;
            if *open == 0 {
                map.remove(&self.1);
            }
        }
    }
}

pub async fn serve(listener: TcpListener, app: Router) {
    let max = max_connections(raise_open_files());
    // A quarter is for the proxy on this machine: a flood on the panel's own port leaves the
    // people who come through the domain alone.
    let outside = Arc::new(Semaphore::new(max - max / 4));
    let local_only = Arc::new(Semaphore::new(max / 4));
    let per_address = PerAddress::default();
    loop {
        let (stream, peer) = match listener.accept().await {
            Ok(found) => found,
            Err(e) => {
                // Mostly "too many open files": wait for some to close instead of spinning.
                tracing::debug!("Could not accept a connection: {e}");
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        // Over a limit the connection is simply closed.
        let local = peer.ip().to_canonical().is_loopback();
        let slots = if local { &local_only } else { &outside };
        let Ok(slot) = slots.clone().try_acquire_owned() else { continue };
        let counted = if local {
            None
        } else {
            match per_address.take(counted_as(peer.ip()), PER_ADDRESS) {
                Some(counted) => Some(counted),
                None => continue,
            }
        };
        let _ = stream.set_nodelay(true);
        let app = app.clone();
        tokio::spawn(async move {
            let _held = (slot, counted);
            let service = hyper::service::service_fn(move |req: hyper::Request<hyper::body::Incoming>| {
                let mut req = req.map(Body::new);
                req.extensions_mut().insert(ConnectInfo::<SocketAddr>(peer));
                app.clone().oneshot(req)
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(if local { LOCAL_HEAD_TIMEOUT } else { HEAD_TIMEOUT })
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades()
                .await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_address_holds_a_limited_number_of_connections() {
        let per = PerAddress::default();
        let (a, b): (IpAddr, IpAddr) = ("203.0.113.1".parse().unwrap(), "203.0.113.2".parse().unwrap());
        let held: Vec<_> = (0..3).map(|_| per.take(a, 3).unwrap()).collect();
        assert!(per.take(a, 3).is_none());
        assert!(per.take(b, 3).is_some(), "others are not affected");
        drop(held);
        assert!(per.take(a, 3).is_some());
        assert!(per.0.lock().unwrap().is_empty(), "nothing is kept for closed connections");
    }

    #[test]
    fn only_the_address_added_by_the_local_proxy_counts() {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("x-forwarded-for", "1.2.3.4, 203.0.113.7".parse().unwrap());
        let from = |peer: &str| crate::api::common::resolve_client_ip(Some(peer.parse().unwrap()), &headers);
        assert_eq!(from("127.0.0.1"), "203.0.113.7", "1.2.3.4 is only what the visitor claims");
        assert_eq!(from("198.51.100.9"), "198.51.100.9", "nobody else may set it");

        // Through Cloudflare: its own header has the visitor, and only Cloudflare is believed.
        headers.insert("cf-connecting-ip", "192.0.2.44".parse().unwrap());
        assert_eq!(crate::api::common::resolve_client_ip(Some("127.0.0.1".parse().unwrap()), &headers), "203.0.113.7");
        headers.insert("x-forwarded-for", "172.68.10.20".parse().unwrap());
        let from = |peer: &str| crate::api::common::resolve_client_ip(Some(peer.parse().unwrap()), &headers);
        assert_eq!(from("127.0.0.1"), "192.0.2.44");
        assert_eq!(from("2606:4700::1"), "192.0.2.44");
        assert_eq!(from("198.51.100.9"), "198.51.100.9");
    }

    #[test]
    fn files_are_kept_free_for_the_panel() {
        assert_eq!(max_connections(1024), 512);
        assert_eq!(max_connections(256), 128);
        assert_eq!(max_connections(1_000_000), MAX_CONNECTIONS);
    }
}
