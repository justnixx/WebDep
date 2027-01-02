//! Which connections are private. WebDep never sends anything over plain HTTP that somebody on the
//! way could read: a connection is encrypted with TLS, stays on this server, or runs through the
//! WireGuard network between the servers. Everything else is refused, without a way around it.

use std::net::{IpAddr, Ipv4Addr, UdpSocket};

use super::models::NodeStateManifest;
use super::ws::{parse_endpoint_url, ParsedEndpoint};

/// The WireGuard interface `mesh.rs` sets up.
const INTERFACE: &str = "/sys/class/net/webdep0";

fn is_mesh_address(ip: Ipv4Addr) -> bool {
    matches!(ip.octets(), [10, 200, _, _])
}

/// True when traffic to (and from) `ip` runs through the WireGuard network right now. The address
/// alone proves nothing: any network can use 10.200.x.x, and without the tunnel a connection to it
/// would leave through the normal one. So the system is asked which of its addresses it would use.
pub fn over_mesh(ip: IpAddr) -> bool {
    let IpAddr::V4(ip) = ip.to_canonical() else { return false };
    if !is_mesh_address(ip) || !std::path::Path::new(INTERFACE).exists() {
        return false;
    }
    // "Connecting" a UDP socket only picks the route. Nothing is sent.
    let Ok(socket) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)) else { return false };
    socket.connect((ip, 9)).is_ok()
        && matches!(socket.local_addr().map(|a| a.ip()), Ok(IpAddr::V4(from)) if is_mesh_address(from))
}

/// An address on this server or in the WireGuard network.
pub fn is_private_address(ip: IpAddr) -> bool {
    ip.to_canonical().is_loopback() || over_mesh(ip)
}

/// Refuses to send a database's data to another server while the WireGuard network is down.
pub fn require_mesh(address: &str, server: &str) -> Result<(), String> {
    if address.trim().parse().is_ok_and(is_private_address) {
        return Ok(());
    }
    Err(format!(
        "The private network to '{server}' is down, so its databases could only be reached unencrypted. \
         Check that WireGuard runs on both servers (sudo wg show webdep0) and that UDP port 51820 is open."
    ))
}

fn stays_private(endpoint: &ParsedEndpoint) -> bool {
    endpoint.tls
        || endpoint.host.eq_ignore_ascii_case("localhost")
        || endpoint.host.parse::<IpAddr>().is_ok_and(is_private_address)
}

/// Refuses an address that would send data unencrypted over a network.
pub fn require_private(endpoint: &ParsedEndpoint) -> Result<(), String> {
    if stays_private(endpoint) {
        return Ok(());
    }
    Err(format!(
        "Refused to connect to {} over plain http, because anyone on the way could read it. Use the panel's https:// address.",
        endpoint.host_header
    ))
}

/// `https://…`, or an address on this server itself.
pub fn is_private_panel_url(url: &str) -> bool {
    parse_endpoint_url(url).is_ok_and(|e| {
        e.tls || e.host.eq_ignore_ascii_case("localhost") || e.host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
    })
}

/// Where this server may reach the panel, best first. Servers that joined over `http://` before
/// that was refused stay connected: through the WireGuard network, or HTTPS on the panel's domain.
pub fn panel_addresses(manifest: &NodeStateManifest) -> Result<Vec<String>, String> {
    let joined_with = parse_endpoint_url(&manifest.core_ws_url)?;
    if stays_private(&joined_with) {
        return Ok(vec![manifest.core_ws_url.clone()]);
    }
    let mut found = Vec::new();
    let panel = manifest.peers.iter().find(|p| p.node_id == 1).map(|p| p.mesh_ip.trim()).unwrap_or("");
    if panel.parse::<IpAddr>().is_ok() {
        found.push(format!("ws://{panel}:{}{}", joined_with.port, joined_with.path));
    }
    if joined_with.host.parse::<IpAddr>().is_err() {
        found.push(format!("wss://{}{}", joined_with.host, joined_with.path));
    }
    if found.is_empty() {
        require_private(&joined_with)?;
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cluster::models::PeerConfig;

    fn manifest(url: &str, panel_mesh_ip: &str) -> NodeStateManifest {
        NodeStateManifest {
            node_id: 2,
            name: "n".into(),
            region: "default".into(),
            core_url: String::new(),
            core_ws_url: url.into(),
            mesh_ip: "10.200.0.2".into(),
            public_ip: String::new(),
            wg_private_key: String::new(),
            wg_pubkey: String::new(),
            wg_listen_port: 51820,
            node_token: "t".into(),
            peers: vec![PeerConfig {
                node_id: 1,
                name: "core".into(),
                mesh_ip: panel_mesh_ip.into(),
                public_ip: String::new(),
                wg_pubkey: String::new(),
                wg_endpoint: String::new(),
                status: "online".into(),
            }],
            workloads: Vec::new(),
            updated_at: 0,
        }
    }

    #[test]
    fn plain_http_only_works_on_this_server() {
        let ok = |u: &str| require_private(&parse_endpoint_url(u).unwrap()).is_ok();
        assert!(ok("https://panel.example.com/x") && ok("wss://203.0.113.5:4600/x"));
        assert!(ok("http://127.0.0.1:4600/x") && ok("ws://localhost:4600/x") && ok("ws://[::1]:4600/x"));
        // No WireGuard interface here, so the address of one is not enough.
        for bad in [
            "http://panel.example.com/x",
            "ws://203.0.113.5:4600/x",
            "http://192.168.1.4:4600/x",
            "http://10.200.0.1:4600/x",
            "http://127.0.0.1.example.com/x",
            "http://localhost.example.com/x",
        ] {
            assert!(!ok(bad), "{bad}");
        }
        assert!(is_private_panel_url("https://a.example") && is_private_panel_url("http://127.0.0.1:4600"));
        assert!(!is_private_panel_url("http://a.example") && !is_private_panel_url("http://10.200.0.1:4600") && !is_private_panel_url("a.example"));
    }

    #[test]
    fn servers_that_joined_over_http_move_to_a_private_way() {
        let ways = |url: &str, mesh: &str| panel_addresses(&manifest(url, mesh));
        let secure = "wss://panel.example.com/api/cluster/node-ws";
        assert_eq!(ways(secure, "10.200.0.1").unwrap(), [secure]);
        assert_eq!(ways("ws://203.0.113.5:4600/api/cluster/node-ws", "10.200.0.1").unwrap(), ["ws://10.200.0.1:4600/api/cluster/node-ws"]);
        assert_eq!(
            ways("ws://panel.example.com:4600/api/cluster/node-ws", "10.200.0.1").unwrap(),
            ["ws://10.200.0.1:4600/api/cluster/node-ws", secure]
        );
        assert!(ways("ws://203.0.113.5:4600/api/cluster/node-ws", "").is_err());
    }
}
