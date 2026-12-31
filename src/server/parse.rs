//! Reading what browsers send, before anything trusts it: the request head,
//! query strings and form bodies, cookies, host names and origins.
//!
//! Plain functions over strings and bytes using only the standard library,
//! so the fuzz targets (fuzz/) include this file as it is. Anything here
//! must cope with any input: no panics, no unbounded work.

use std::collections::HashMap;

/// The longest request head read (all of it is peeked at once).
pub const MAX_HEAD: usize = 16384;

pub struct Req {
    pub method: String,
    pub path: String,
    /// After the `?`, undecoded.
    pub query: String,
    /// Names in lower case; a repeated header keeps its last value.
    pub headers: HashMap<String, String>,
    /// Length of the head in bytes, including the blank line.
    pub head_len: usize,
    /// It's beyond doubt where the request ends (`clear_end`), so another
    /// may follow on the same connection.
    pub clear_end: bool,
}

impl Req {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).map(String::as_str)
    }
}

/// The request head at the start of `buf`, once all of it has arrived
/// (None: not yet).
pub fn parse_head(buf: &[u8]) -> Option<Req> {
    let end = buf.windows(4).position(|w| w == b"\r\n\r\n")?;
    let text = String::from_utf8_lossy(&buf[..end]);
    let mut lines = text.split("\r\n");
    let mut first = lines.next().unwrap_or("").split_whitespace();
    let method = first.next().unwrap_or("").to_string();
    let target = first.next().unwrap_or("/");
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let headers = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
        .collect();
    Some(Req { method, path: path.into(), query: query.into(), headers, head_len: end + 4, clear_end: clear_end(&buf[..end]) })
}

/// Whether everyone who reads this head agrees where the request ends. If a
/// proxy in front read it otherwise, it would take part of one request for the
/// start of the next, which may be someone else's (request smuggling). So:
/// HTTP/1.1 written by the book, a body only by one plain length, and nothing
/// that says the connection ends here or becomes something else.
fn clear_end(head: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(head) else { return false };
    let mut lines = text.split("\r\n");
    let first: Vec<&str> = lines.next().unwrap_or("").split(' ').collect();
    // (HEAD's answers have no body, which ours don't keep to.)
    if !matches!(first[..], ["GET" | "POST" | "PUT" | "PATCH" | "DELETE", _, "HTTP/1.1"]) || text.replace("\r\n", "").contains(['\r', '\n', '\0']) {
        return false;
    }
    let mut lengths = 0;
    lines.all(|line| {
        let Some((name, value)) = line.split_once(':') else { return false };
        // (A space before the colon, or a line that goes on with the last.)
        if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b)) {
            return false;
        }
        match name.to_ascii_lowercase().as_str() {
            "content-length" => {
                lengths += 1;
                let v = value.trim();
                lengths == 1 && (1..=18).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_digit())
            }
            "transfer-encoding" | "upgrade" | "expect" => false,
            "connection" => value.trim().eq_ignore_ascii_case("keep-alive"),
            _ => true,
        }
    })
}

/// Whether a request's path is one: `/…`. (Not a whole address, as proxies
/// are asked, nor `*`: who reads it next could take it for another path.)
pub fn path_ok(path: &str) -> bool {
    path.starts_with('/')
}

/// The WebSocket paths there are: a session's, the oldest session's (`/`)
/// a shared device's and the chat's.
pub fn socket_path_ok(path: &str) -> bool {
    let session = |id: &str| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    path == "/" || path == "/share" || path == "/chat" || path.strip_prefix("/s/").is_some_and(|id| session(id.strip_suffix('/').unwrap_or(id)))
}

/// `%XX` escapes decoded (invalid ones kept as they are); the result is
/// made valid UTF-8.
pub fn percent_decode(s: &str) -> String {
    String::from_utf8_lossy(&percent_bytes(s)).into_owned()
}

/// The same for what may not be text (a file's name).
pub fn percent_bytes(s: &str) -> Vec<u8> {
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len()
            && let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
            out.push(h << 4 | l);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    out
}

/// A query or form parameter as sent (still encoded).
pub fn raw_param<'a>(query: &'a str, name: &str) -> Option<&'a str> {
    query.split('&').filter_map(|kv| kv.split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| v)
}

/// A query or form parameter, decoded (`+` is a space).
pub fn param(query: &str, name: &str) -> Option<String> {
    raw_param(query, name).map(|v| percent_decode(&v.replace('+', " ")))
}

/// A cookie's value from a Cookie header.
pub fn cookie<'a>(header: &'a str, name: &str) -> Option<&'a str> {
    header.split(';').filter_map(|c| c.trim().split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| v)
}

/// A Host header (or a host with its port) naming this machine's loopback.
pub fn is_loopback_host(host: Option<&str>) -> bool {
    let Some(host) = host else { return false };
    let name = match host.rsplit_once(':') {
        Some((h, port)) if port.bytes().all(|b| b.is_ascii_digit()) => h,
        _ => host,
    };
    name == "localhost" || name == "[::1]" || name.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| ip.is_loopback())
}

/// The `host[:port]` of an `http(s)://host[:port]` origin: nothing else
/// (no path, user, query or odd characters).
pub fn origin_host(origin: &str) -> Option<&str> {
    let rest = origin.strip_prefix("https://").or_else(|| origin.strip_prefix("http://"))?;
    let odd = |c: char| c.is_control() || c.is_whitespace() || "/?#@\"<>\\".contains(c);
    (!rest.is_empty() && !rest.contains(odd)).then_some(rest)
}

/// Safe to send as a response header's value: no line breaks or other
/// control characters (which would let it add headers of its own).
pub fn header_safe(v: &str) -> bool {
    !v.chars().any(|c| c.is_control() && c != '\t')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cases() {
        // Escapes next to multi-byte text: once a panic (slicing inside a
        // character).
        assert_eq!(percent_decode("%aé"), "%aé");
        assert_eq!(percent_decode("a%41%c3%a9%"), "aAé%");
        assert_eq!(param("to=https%3A%2F%2Fx&t=1", "to").as_deref(), Some("https://x"));
        assert_eq!(cookie("a=1; __Host-webde_8=x; webde_8=y", "__Host-webde_8"), Some("x"));
        assert_eq!(origin_host("https://host:1"), Some("host:1"));
        for bad in ["https://h\r\nSet-Cookie: a", "https://h/x", "https://u@h", "https://h\t", "ftp://h", "https://"] {
            assert_eq!(origin_host(bad), None, "{bad:?}");
        }
        assert!(header_safe("https://h/login?t=1") && !header_safe("a\nb") && !header_safe("a\rb"));
        assert!(is_loopback_host(Some("127.0.0.1:8080")) && is_loopback_host(Some("[::1]")) && !is_loopback_host(Some("evil:80")));
        let r = parse_head(b"GET /a?b=c HTTP/1.1\r\nHost: x\r\nX-A:  1 \r\n\r\nbody").unwrap();
        assert_eq!((r.method.as_str(), r.path.as_str(), r.query.as_str(), r.header("x-a"), r.head_len), ("GET", "/a", "b=c", Some("1"), 42));
        assert!(parse_head(b"GET / HTTP/1.1\r\n").is_none());
        let clear = |head: &str| parse_head(format!("{head}\r\n\r\n").as_bytes()).unwrap().clear_end;
        for good in ["GET / HTTP/1.1\r\nHost: x", "GET / HTTP/1.1\r\nConnection: Keep-Alive", "POST /a HTTP/1.1\r\nHost: x\r\nContent-Length: 12"] {
            assert!(clear(good), "{good:?}");
        }
        for bad in [
            "GET / HTTP/1.0", "HEAD / HTTP/1.1", "GET  / HTTP/1.1", "GET /", "GET / HTTP/1.1\r\nConnection: close", "GET / HTTP/1.1\r\nUpgrade: websocket",
            "POST / HTTP/1.1\r\nTransfer-Encoding: chunked", "POST / HTTP/1.1\r\nTransfer-Encoding : chunked", "POST / HTTP/1.1\r\nContent-Length: 3\r\nContent-Length: 4",
            "POST / HTTP/1.1\r\nContent-Length: +3", "POST / HTTP/1.1\r\nContent-Length: 3, 3", "POST / HTTP/1.1\r\nContent-Length:", "POST / HTTP/1.1\r\nContent-Length : 3",
            "GET / HTTP/1.1\r\nA: b\r\n Content-Length: 3", "GET / HTTP/1.1\r\nA: b\nContent-Length: 3", "GET / HTTP/1.1\r\nA: b\rc", "GET / HTTP/1.1\r\nnonsense",
        ] {
            assert!(!clear(bad), "{bad:?}");
        }
        assert!(path_ok("/a") && !path_ok("http://x/a") && !path_ok("*") && !path_ok(""));
        for good in ["/", "/share", "/chat", "/s/1a2b", "/s/1a2b/"] {
            assert!(socket_path_ok(good), "{good:?}");
        }
        for bad in ["", "/s/", "/s//", "/s/a/b", "/s/../x", "/.webde-control", "//.webde-control", "/x"] {
            assert!(!socket_path_ok(bad), "{bad:?}");
        }
    }

    /// Random and mangled input (the fuzz target's work, a little of it
    /// on every test run): never a panic.
    #[test]
    fn random_input() {
        let mut seed = 0x9e37_79b9_7f4a_7c15u64;
        let mut next = move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let alphabet: &[&[u8]] = &[b"%", b"%4", b"%41", b"\xc3\xa9", b"\xff", b"\r\n", b"\r\n\r\n", b"\n", b":", b";", b"=", b"&", b"?", b" ", b"\0", b"a", b"https://", b"@", b"[::1]", b"\xf0\x9d\x84\x9e"];
        for _ in 0..20_000 {
            let mut buf = Vec::new();
            for _ in 0..next() % 40 {
                buf.extend_from_slice(alphabet[(next() % alphabet.len() as u64) as usize]);
            }
            let s = String::from_utf8_lossy(&buf);
            if let Some(r) = parse_head(&buf) {
                assert!(r.head_len <= buf.len());
                let _ = (percent_decode(&r.path), param(&r.query, "to"), raw_param(&r.query, "t"));
                let _ = r.header("cookie").map(|c| cookie(c, "webde_1"));
                let _ = is_loopback_host(r.header("host"));
            }
            let _ = (percent_decode(&s), origin_host(&s), header_safe(&s), cookie(&s, "a"));
        }
    }
}
