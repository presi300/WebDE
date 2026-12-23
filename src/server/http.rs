//! HTTP plumbing: the connection type (TCP or the plain side of a TLS
//! relay), reading a request's head and body, writing responses, serving
//! the shell's files (shell.rs has them), and what counts as a local
//! request.

use super::*;

/// While a request's head is incomplete, look again after this long.
const HEAD_POLL: Duration = Duration::from_millis(5);
/// After the response, unread request data is drained for at most this
/// long before closing.
pub(super) const DRAIN_TIMEOUT: Duration = Duration::from_secs(2);

pub(super) const MAX_BODY: usize = 4 << 20;
/// What anyone may send, without a login: this much, within this long.
const MAX_OPEN_BODY: usize = 8192;
const OPEN_BODY_TIMEOUT: Duration = Duration::from_secs(10);

/// A browser connection: TCP, or (for HTTPS) the plain side of a TLS relay,
/// with the TCP connection behind it (only to ask about: the relay uses it).
pub(super) enum Conn {
    Tcp(TcpStream),
    Tls(std::os::unix::net::UnixStream, Arc<TcpStream>),
}

impl Conn {
    pub(super) fn peek(&self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Conn::Tcp(s) => s.peek(buf),
            Conn::Tls(s, _) => {
                use std::os::fd::AsRawFd;
                // SAFETY: recv into a buffer we own; MSG_PEEK leaves the data queued.
                let n = unsafe { libc::recv(s.as_raw_fd(), buf.as_mut_ptr().cast(), buf.len(), libc::MSG_PEEK) };
                if n < 0 { Err(std::io::Error::last_os_error()) } else { Ok(n as usize) }
            }
        }
    }
    pub(super) fn try_clone(&self) -> std::io::Result<Conn> {
        Ok(match self {
            Conn::Tcp(s) => Conn::Tcp(s.try_clone()?),
            Conn::Tls(s, tcp) => Conn::Tls(s.try_clone()?, tcp.clone()),
        })
    }
    pub(super) fn shutdown(&self, how: std::net::Shutdown) -> std::io::Result<()> {
        match self {
            Conn::Tcp(s) => s.shutdown(how),
            Conn::Tls(s, _) => s.shutdown(how),
        }
    }
    pub(super) fn set_read_timeout(&self, t: Option<Duration>) -> std::io::Result<()> {
        match self {
            Conn::Tcp(s) => s.set_read_timeout(t),
            Conn::Tls(s, _) => s.set_read_timeout(t),
        }
    }
    pub(super) fn set_write_timeout(&self, t: Option<Duration>) -> std::io::Result<()> {
        match self {
            Conn::Tcp(s) => s.set_write_timeout(t),
            Conn::Tls(s, _) => s.set_write_timeout(t),
        }
    }
    /// The TCP connection to the browser.
    pub(super) fn tcp(&self) -> &TcpStream {
        match self {
            Conn::Tcp(s) => s,
            Conn::Tls(_, tcp) => tcp,
        }
    }
    pub(super) fn set_nodelay(&self) {
        if let Conn::Tcp(s) = self {
            let _ = s.set_nodelay(true);
        }
    }
}

impl Read for Conn {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Conn::Tcp(s) => s.read(buf),
            Conn::Tls(s, _) => s.read(buf),
        }
    }
}

impl Write for Conn {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self {
            Conn::Tcp(s) => s.write(buf),
            Conn::Tls(s, _) => s.write(buf),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Conn::Tcp(s) => s.flush(),
            Conn::Tls(s, _) => s.flush(),
        }
    }
}

/// How long a request may take to arrive, and each write of its answer.
pub(super) const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// The most not yet sent that the system holds for a connection (bytes).
/// Past it, what's to send waits with the session, which already sends no
/// more pictures than the browser keeps up with; in the system's queue it
/// would only wait longer behind a lost packet, holding up sound and input
/// replies. On a lossy link (1%, 40 ms round trip) fewer frames came late
/// with it. Enough for 40 Mbit/s with 25 ms between writes.
const UNSENT: i32 = 128 << 10;

/// Notice a browser that vanished without closing (sleep, lost network,
/// a VPN that dropped): keepalive probes on a quiet connection, and a
/// limit on unacknowledged data on a busy one. About two minutes either way.
/// And keep the system's send queue short (`UNSENT`).
pub(super) fn keepalive(stream: &TcpStream) {
    use std::os::fd::AsRawFd;
    let fd = stream.as_raw_fd();
    let set = |level: i32, name: i32, value: i32| {
        // SAFETY: an int option on a socket we own.
        let r = unsafe { libc::setsockopt(fd, level, name, (&raw const value).cast(), size_of::<i32>() as libc::socklen_t) };
        if r != 0 {
            tracing::debug!("setsockopt {level}/{name}: {}", std::io::Error::last_os_error());
        }
    };
    set(libc::SOL_SOCKET, libc::SO_KEEPALIVE, 1);
    set(libc::IPPROTO_TCP, libc::TCP_KEEPIDLE, 60);
    set(libc::IPPROTO_TCP, libc::TCP_KEEPINTVL, 15);
    set(libc::IPPROTO_TCP, libc::TCP_KEEPCNT, 4);
    set(libc::IPPROTO_TCP, libc::TCP_USER_TIMEOUT, 120_000);
    set(libc::IPPROTO_TCP, libc::TCP_NOTSENT_LOWAT, UNSENT);
}

/// Peek at the request head without consuming it, so a WebSocket upgrade
/// can be passed on untouched.
pub(super) fn peek_head(stream: &Conn) -> std::io::Result<Req> {
    let mut buf = [0u8; MAX_HEAD];
    for _ in 0..400 {
        let n = stream.peek(&mut buf)?;
        if n == 0 {
            return Err(ErrorKind::UnexpectedEof.into());
        }
        if let Some(req) = parse_head(&buf[..n]) {
            return Ok(req);
        }
        if n == buf.len() {
            return Err(std::io::Error::new(ErrorKind::InvalidData, "request head too large"));
        }
        thread::sleep(HEAD_POLL);
    }
    Err(ErrorKind::TimedOut.into())
}

/// A request that came to a loopback address must be for a loopback name:
/// a web page elsewhere could otherwise point a name of its own at
/// 127.0.0.1 (DNS rebinding) and talk to WebDE as if from this machine.
pub(super) fn host_ok(to_loopback: bool, req: &Req) -> bool {
    !to_loopback || req.header("host").is_none() || is_loopback_host(req.header("host"))
}

/// A request from a browser on this machine: from loopback, to a loopback
/// name, and not passed on by a proxy or tunnel (which would make anyone's
/// request look local).
pub(super) fn is_local(peer: Option<std::net::IpAddr>, req: &Req) -> bool {
    peer.is_some_and(|p| p.to_canonical().is_loopback()) && is_loopback_host(req.header("host")) && !proxied(req)
}

/// Passed on by a proxy or tunnel, as they say in a header.
pub(super) fn proxied(req: &Req) -> bool {
    const PROXY_HEADERS: [&str; 9] =
        ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "cf-connecting-ip", "true-client-ip", "x-client-ip", "via"];
    PROXY_HEADERS.iter().any(|h| req.headers.contains_key(*h))
}

pub(super) fn consume(stream: &mut Conn, n: usize) -> std::io::Result<()> {
    let mut buf = vec![0u8; n];
    stream.read_exact(&mut buf)
}

/// What the web client may load and run: its own files; images from
/// anywhere (a wallpaper's URL, a player's cover art); the sound worklet
/// and window icons as blob: URLs; the weather widget's forecasts from
/// Open-Meteo, asked for once a place is picked. No framing by other sites (clickjacking).
const APP_CSP: &str = "default-src 'self'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src * data: blob:; \
                       media-src 'self' blob:; connect-src 'self' https://api.open-meteo.com https://geocoding-api.open-meteo.com; worker-src 'self' blob:; font-src 'self' data:; \
                       object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
/// HSTS lifetime: long enough to matter, short enough that taking HTTPS
/// away again (or another service on the same host name) recovers.
const HSTS: &str = "max-age=15552000";

/// Send a whole response and close. `extra` headers come first; a missing
/// Cache-Control is no-store, a missing Content-Security-Policy the web
/// client's.
pub(super) fn respond(stream: &mut Conn, status: &str, ctype: &str, body: &[u8], extra: &[(&str, &str)]) -> Result<(), Box<dyn std::error::Error>> {
    send_head(stream, status, ctype, body.len() as u64, extra)?;
    stream.write_all(body)?;
    finish(stream)
}

/// The same with a body written as it's made. `length` is promised: when
/// `write` fails the connection ends short of it, so the browser knows.
pub(super) fn respond_with(stream: &mut Conn, ctype: &str, length: u64, extra: &[(&str, &str)], write: impl FnOnce(&mut Conn) -> std::io::Result<()>) -> Result<(), Box<dyn std::error::Error>> {
    send_head(stream, "200 OK", ctype, length, extra)?;
    write(stream)?;
    finish(stream)
}

fn send_head(stream: &mut Conn, status: &str, ctype: &str, length: u64, extra: &[(&str, &str)]) -> Result<(), Box<dyn std::error::Error>> {
    let mut head = format!("HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {length}\r\nConnection: close\r\n");
    for (k, v) in extra {
        if !header_safe(v) {
            return Err(format!("refused to send a {k} header with a line break").into());
        }
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    let has = |name: &str| extra.iter().any(|(k, _)| k.eq_ignore_ascii_case(name));
    if !has("cache-control") {
        head.push_str("Cache-Control: no-store\r\n");
    }
    if !has("content-security-policy") {
        head.push_str(&format!("Content-Security-Policy: {APP_CSP}\r\n"));
    }
    // Login links carry their token in the address: never sent elsewhere.
    // (Not no-referrer: browsers then send `Origin: null` on the page's
    // own POSTs, which the API refuses.)
    head.push_str("X-Content-Type-Options: nosniff\r\nReferrer-Policy: same-origin\r\nX-Frame-Options: DENY\r\nCross-Origin-Resource-Policy: same-origin\r\n");
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    Ok(())
}

fn finish(stream: &mut Conn) -> Result<(), Box<dyn std::error::Error>> {
    stream.flush()?;
    // Graceful close: send FIN, then wait for the browser to close its side
    // (closing with unread data would send a RST that can destroy the
    // response before the browser reads it).
    stream.shutdown(std::net::Shutdown::Write)?;
    stream.set_read_timeout(Some(DRAIN_TIMEOUT))?;
    let mut sink = [0u8; 1024];
    while matches!(stream.read(&mut sink), Ok(n) if n > 0) {}
    Ok(())
}

/// The web client's files. `hsts`: also tell the browser to use only HTTPS
/// here from now on.
pub(super) fn serve_static(stream: &mut Conn, req: &Req, shell: &ShellFiles, hsts: bool) -> Result<(), Box<dyn std::error::Error>> {
    match shell.get(&req.path) {
        Some((ctype, body)) => {
            // Vite's hashed file names never change content.
            let cache = if req.path.starts_with("/assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
            let mut extra = vec![("Cache-Control", cache)];
            if hsts {
                extra.push(("Strict-Transport-Security", HSTS));
            }
            respond(stream, "200 OK", ctype, &body, &extra)
        }
        None => respond(stream, "404 Not Found", "text/plain", b"not found", &[]),
    }
}

pub(super) fn json_response(stream: &mut Conn, status: &str, v: &Value) -> Result<(), Box<dyn std::error::Error>> {
    respond(stream, status, "application/json", v.to_string().as_bytes(), &[])
}

pub(super) fn read_body(stream: &mut Conn, req: &Req) -> Result<Vec<u8>, String> {
    let len: usize = req.header("content-length").and_then(|l| l.parse().ok()).unwrap_or(0);
    if len > MAX_BODY {
        return Err("request too large".into());
    }
    let mut body = vec![0u8; len];
    stream.read_exact(&mut body).map_err(|e| e.to_string())?;
    Ok(body)
}

/// The body of a request that needs no login (`None`: too large, or it
/// didn't come in time).
pub(super) fn read_open_body(stream: &mut Conn, req: &Req) -> Option<Vec<u8>> {
    let len: usize = req.header("content-length").and_then(|l| l.parse().ok()).unwrap_or(0);
    if len > MAX_OPEN_BODY {
        return None;
    }
    let until = Instant::now() + OPEN_BODY_TIMEOUT;
    let mut body = vec![0u8; len];
    let mut got = 0;
    while got < len {
        let left = until.checked_duration_since(Instant::now()).filter(|d| !d.is_zero())?;
        stream.set_read_timeout(Some(left)).ok()?;
        match stream.read(&mut body[got..]) {
            Ok(0) => return None,
            Ok(n) => got += n,
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
    Some(body)
}
