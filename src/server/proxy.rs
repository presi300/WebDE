//! Connecting a tab to a session: the WebSocket is passed byte for byte
//! to the session's unix socket (and the session's control socket).

use super::*;

/// A session answers its control connection at once; this only stops a
/// hung one from hanging the request.
const CONTROL_TIMEOUT: Duration = Duration::from_secs(3);

/// Send a session a request on its control connection.
pub(super) fn control(server: &Server, id: &str, msg: &str) -> Result<(), Box<dyn std::error::Error>> {
    let unix = std::os::unix::net::UnixStream::connect(sessions::sock_path(&server.dir, id))?;
    unix.set_read_timeout(Some(CONTROL_TIMEOUT))?;
    unix.set_write_timeout(Some(CONTROL_TIMEOUT))?;
    let (mut ws, _) = tungstenite::client(format!("ws://localhost{}", web::CONTROL_PATH), unix).map_err(|e| e.to_string())?;
    ws.send(tungstenite::Message::Text(msg.into()))?;
    let _ = ws.close(None);
    let _ = ws.flush();
    Ok(())
}

/// A session answers an assistant once it's done: an action may wait for the
/// user to let go, and for an app to open (session/assistant.rs has the
/// limits). This only stops a hung one from hanging the request.
const ASK_TIMEOUT: Duration = Duration::from_secs(75);

/// What a session answers, and the picture that goes with it (PNG or JPEG).
pub(super) type Answer = (Value, Option<Vec<u8>>);

/// Ask a session something for an AI assistant.
pub(super) fn ask(server: &Server, id: &str, msg: &Value) -> Result<Answer, Box<dyn std::error::Error>> {
    let unix = std::os::unix::net::UnixStream::connect(sessions::sock_path(&server.dir, id))?;
    unix.set_read_timeout(Some(ASK_TIMEOUT))?;
    unix.set_write_timeout(Some(CONTROL_TIMEOUT))?;
    let (mut ws, _) = tungstenite::client(format!("ws://localhost{}", web::ASK_PATH), unix).map_err(|e| e.to_string())?;
    ws.send(tungstenite::Message::Text(msg.to_string().into()))?;
    let answer: Value = serde_json::from_str(ws.read()?.to_text()?)?;
    let picture = if answer["picture"].is_object() { Some(ws.read()?.into_data().to_vec()) } else { None };
    let _ = ws.close(None);
    Ok((answer, picture))
}

/// A tab connected to a session: whose, from where, since when.
#[derive(Clone)]
pub(super) struct Viewer {
    conn: u64,
    device: String,
    peer: Option<std::net::IpAddr>,
    since: u64,
}

/// Who has session `id` open, for the Sessions list and the monitor: each
/// tab's device (`me` is the asking one's), where it connects from (none
/// from the server itself), and whose device it is on the tailnet.
pub(super) fn viewers(server: &Server, id: &str, me: &str) -> Value {
    let list = server.attached.lock().unwrap().get(id).cloned().unwrap_or_default();
    let out: Vec<Value> = list
        .iter()
        .map(|v| {
            let d = server.access.get(&v.device);
            json!({
                "device": v.device, "name": d.as_ref().map(|d| d.name.as_str()), "kind": d.as_ref().map(|d| d.kind),
                "this_device": v.device == me, "since": v.since,
                "addr": v.peer.map(|p| p.to_canonical()).filter(|p| !p.is_loopback()).map(|p| p.to_string()),
                "tailnet": server.tailscale.owner(&v.device),
            })
        })
        .collect();
    Value::Array(out)
}

/// A number for a new connection.
pub(super) fn next_conn() -> u64 {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// A device's connection ended.
pub(super) fn forget_conn(server: &Server, device: &str, conn: u64) {
    if let Some(list) = server.conns.lock().unwrap().get_mut(device) {
        list.retain(|(c, _)| *c != conn);
    }
}

/// Proxy a tab's WebSocket to its session.
pub(super) fn connect_session(server: &Server, stream: Conn, req: &Req, device: &crate::login::access::Device, peer: Option<std::net::IpAddr>) -> Result<(), Box<dyn std::error::Error>> {
    let mut stream = stream;
    if !web::origin_ok(req.header("origin"), req.header("host")) {
        tracing::warn!("rejected websocket from origin {:?}", req.header("origin"));
        consume(&mut stream, req.head_len)?;
        return respond(&mut stream, "403 Forbidden", "text/plain", b"bad origin", &[]);
    }
    let id = match req.path.strip_prefix("/s/") {
        Some(id) => Some(id.trim_end_matches('/').to_string()).filter(|id| sessions::get(&server.dir, id).is_some()),
        None => default_session(server).ok(),
    };
    let Some(id) = id else {
        consume(&mut stream, req.head_len)?;
        // A shared device's session ended: it's free again.
        if param(&req.query, "share").is_some() {
            server.sharing.release(&server.dir, &device.id);
        }
        return respond(&mut stream, "404 Not Found", "text/plain", b"no such session", &[]);
    };
    // A device's microphone and speakers for the session, only where it was
    // chosen. (The session trusts the id in the address.)
    let share = param(&req.query, "share");
    if share.as_ref().is_some_and(|d| *d != device.id || !server.sharing.allows(d, &id)) {
        consume(&mut stream, req.head_len)?;
        return respond(&mut stream, "403 Forbidden", "text/plain", b"not shared with this session", &[]);
    }
    let unix = std::os::unix::net::UnixStream::connect(sessions::sock_path(&server.dir, &id))?;
    // A hidden tab can be quiet for hours: from here on, keepalive (TCP)
    // and the relay (TLS) notice a tab that's gone.
    stream.set_read_timeout(None)?;
    stream.set_write_timeout(None)?;
    stream.set_nodelay();
    let conn_id = next_conn();
    // (A shared device doesn't show the session.)
    let mut watch = None;
    if share.is_none() {
        watch = link::watch(stream.tcp(), &id, conn_id);
        let viewer = Viewer { conn: conn_id, device: device.id.clone(), peer, since: crate::login::access::now() };
        server.attached.lock().unwrap().entry(id.clone()).or_default().push(viewer);
    }
    server.conns.lock().unwrap().entry(device.id.clone()).or_default().push((conn_id, stream.try_clone()?));
    let (mut from_tab, mut to_tab) = (stream.try_clone()?, stream);
    let (mut from_session, mut to_session) = (unix.try_clone()?, unix);
    let traffic = server.traffic.for_session(&id);
    let t = traffic.clone();
    let (up_ended_tx, up_ended) = std::sync::mpsc::channel::<()>();
    let up = thread::spawn(move || {
        let _ended = up_ended_tx; // (dropped at the end: that's the news)
        let _ = pipe(&mut from_tab, &mut to_session, &t.up);
        // Both ways: the other direction may be waiting on a session
        // that has nothing to send (a hidden tab's).
        let _ = to_session.shutdown(std::net::Shutdown::Both);
        // The session ended it: what the tab still says is dropped, until it
        // has read the session's last words and closes.
        let _ = std::io::copy(&mut from_tab, &mut std::io::sink());
    });
    let _ = pipe(&mut from_session, &mut to_tab, &traffic.down);
    // (Before it's shut down: the counters are still there.)
    drop(watch);
    let _ = to_tab.shutdown(std::net::Shutdown::Write);
    let _ = up_ended.recv_timeout(DRAIN_TIMEOUT);
    let _ = to_tab.shutdown(std::net::Shutdown::Both);
    let _ = up.join();
    forget_conn(server, &device.id, conn_id);
    let mut attached = server.attached.lock().unwrap();
    if let Some(list) = attached.get_mut(&id) {
        list.retain(|v| v.conn != conn_id);
        if list.is_empty() {
            attached.remove(&id);
        }
    }
    Ok(())
}

pub(super) fn pipe(from: &mut impl Read, to: &mut impl Write, count: &std::sync::atomic::AtomicU64) -> std::io::Result<()> {
    let mut buf = vec![0u8; 256 << 10];
    loop {
        let n = match from.read(&mut buf) {
            Ok(0) => return Ok(()),
            Ok(n) => n,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        to.write_all(&buf[..n])?;
        count.fetch_add(n as u64, std::sync::atomic::Ordering::Relaxed);
    }
}

/// The oldest session, or a new one if none is running.
pub(super) fn default_session(server: &Server) -> Result<String, String> {
    let _guard = server.creating.lock().unwrap();
    if let Some(s) = sessions::list(&server.dir).into_iter().find(|s| s.meta.assistant.is_none()) {
        return Ok(s.meta.id);
    }
    let config = session_config(server)?;
    let started = sessions::start_first(&server.dir, &config).map_err(|e| e.to_string())?;
    // The oldest of those restored.
    Ok(sessions::list(&server.dir).into_iter().find(|s| s.meta.assistant.is_none()).map_or_else(|| started[0].meta.id.clone(), |s| s.meta.id))
}
