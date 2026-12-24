//! Remote access: Tailscale's state and its setup steps, VPN connections
//! (NetworkManager's), and the networks WebDE can be served on.

use super::*;

pub(super) fn route(stream: &mut Conn, a: &Api) -> Answer {
    let Api { server, req, parts, body, ctx, .. } = *a;
    let failed = |stream: &mut Conn, e: String| json_response(stream, "500 Internal Server Error", &json!({"error": e}));
    match (req.method.as_str(), parts) {
        ("GET", ["tailscale"]) => {
            // With the names it's reached at with Tailscale's certificate.
            let mut v = serde_json::to_value(server.tailscale.status()).unwrap_or_default();
            v["served"] = json!(server.served().names);
            json_response(stream, "200 OK", &v)
        }
        ("POST", ["tailscale", "allow"]) => match server.tailscale.allow() {
            Ok(()) => json_response(stream, "200 OK", &json!({})),
            Err(e) => failed(stream, e),
        },
        ("POST", ["tailscale", "login"]) => match server.tailscale.log_in() {
            Ok(url) => json_response(stream, "200 OK", &json!({"url": url})),
            Err(e) => failed(stream, e),
        },
        ("GET", ["networks"]) => {
            let mut v = networks(server, req);
            let tls = (!proxied(req)).then_some(ctx.secure);
            // (hsts: with a certificate of the user's own.)
            v["certificate"] = json!(crate::server::tls::certificate_kind(req.header("host"), tls, server.hsts, |name| server.tailscale.certified(name)));
            json_response(stream, "200 OK", &v)
        }
        _ if parts.first() == Some(&"vpns") && !ctx.config.network_manager => {
            json_response(stream, "409 Conflict", &json!({"error": "Managing VPNs is turned off. Turn on Manage VPNs under Remote access in Settings."}))
        }
        ("GET", ["vpns"]) => match crate::server::vpn::list() {
            Ok(vpns) => json_response(stream, "200 OK", &json!({"vpns": vpns})),
            // Without NetworkManager: no list, and why.
            Err(e) => json_response(stream, "200 OK", &json!({"vpns": null, "error": e})),
        },
        ("POST", ["vpns", "import"]) => {
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let (name, conf) = (args["name"].as_str().unwrap_or(""), args["conf"].as_str().unwrap_or(""));
            match crate::server::vpn::import(&server.dir.join("vpn-import"), name, conf) {
                Ok(uuid) => {
                    tracing::info!("imported the WireGuard connection {name:?}");
                    json_response(stream, "200 OK", &json!({"uuid": uuid}))
                }
                Err(e) => json_response(stream, "400 Bad Request", &json!({"error": e})),
            }
        }
        ("POST", ["vpns", uuid, how @ ("up" | "down")]) => match crate::server::vpn::set_up(uuid, *how == "up") {
            Ok(()) => {
                tracing::info!("VPN connection {uuid} {}", if *how == "up" { "connected" } else { "disconnected" });
                json_response(stream, "200 OK", &json!({}))
            }
            Err(e) => failed(stream, e),
        },
        ("DELETE", ["vpns", uuid]) => match crate::server::vpn::remove(uuid) {
            Ok(()) => {
                tracing::info!("VPN connection {uuid} removed");
                json_response(stream, "200 OK", &json!({}))
            }
            Err(e) => failed(stream, e),
        },
        _ => Err(Box::new(NoRoute)),
    }
}

/// The machine's networks (but loopback), each with its addresses and
/// what it is, and the one this browser came by (`here`), so that the
/// page can warn before cutting itself off.
fn networks(server: &Server, req: &Req) -> Value {
    let mut by_name: Vec<(String, Vec<std::net::IpAddr>)> = Vec::new();
    for (name, ip) in listen::addresses() {
        if ip.is_loopback() {
            continue;
        }
        match by_name.iter_mut().find(|(n, _)| *n == name) {
            Some((_, ips)) => ips.push(ip),
            None => by_name.push((name, vec![ip])),
        }
    }
    let host = req.header("host").unwrap_or("");
    let host = host.rsplit_once(':').filter(|(_, port)| port.bytes().all(|b| b.is_ascii_digit())).map_or(host, |(h, _)| h);
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let tailscale = server.tailscale.status();
    let here = by_name
        .iter()
        .find(|(_, ips)| {
            host.parse::<std::net::IpAddr>().is_ok_and(|h| ips.contains(&h))
                || (!tailscale.name.is_empty() && host.eq_ignore_ascii_case(&tailscale.name) && ips.iter().any(|ip| tailscale.addrs.contains(ip)))
        })
        .map(|(n, _)| n.clone());
    let list: Vec<Value> = by_name
        .iter()
        .map(|(name, ips)| {
            let kind = if ips.iter().any(|ip| crate::server::tailscale::on_tailnet(*ip)) || name.starts_with("tailscale") {
                "tailscale"
            } else if name.starts_with("wg") {
                "wireguard"
            } else if ["docker", "br-", "veth", "virbr", "podman", "lxc", "vnet"].iter().any(|p| name.starts_with(p)) {
                "virtual"
            } else {
                "network"
            };
            json!({"name": name, "addrs": ips, "kind": kind})
        })
        .collect();
    json!({"networks": list, "here": here, "listen": server.listening.served().any})
}
