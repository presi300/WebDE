#![no_main]
//! Whatever a browser sends: the request head, its query, cookies, host
//! and origins. Never a panic; nothing unsafe comes out.

use libfuzzer_sys::fuzz_target;

#[path = "../../src/server/parse.rs"]
#[allow(dead_code)]
mod parse;
use parse::*;

fuzz_target!(|data: &[u8]| {
    if let Some(r) = parse_head(data) {
        assert!(r.head_len <= data.len());
        let _ = percent_decode(&r.path);
        // A WebSocket path that passes is what the session reads too, and
        // never its control path.
        if socket_path_ok(&r.path) {
            assert!(path_ok(&r.path) && !r.path.contains('.') && !r.path.contains("//s"));
        }
        for name in ["t", "to", "ticket", "r"] {
            if let Some(v) = param(&r.query, name) {
                // An origin that passes is safe to put in a Location header.
                if let Some(h) = origin_host(&v) {
                    assert!(header_safe(&v) && !h.contains(['/', '@', '\r', '\n']));
                }
            }
        }
        if let Some(c) = r.header("cookie") {
            let _ = cookie(c, "__Host-webde_8080");
        }
        let _ = is_loopback_host(r.header("host"));
    }
    let s = String::from_utf8_lossy(data);
    let _ = (percent_decode(&s), origin_host(&s), header_safe(&s));
});
