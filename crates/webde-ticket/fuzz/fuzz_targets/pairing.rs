#![no_main]
//! Untrusted pairing requests (anyone can send one): never a panic, and
//! no request passes without the code.

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let Ok(t) = std::str::from_utf8(data) else { return };
    let _ = webde_ticket::normalize_code(t);
    if let Ok(req) = serde_json::from_str::<webde_ticket::PairRequest>(t) {
        assert!(!req.check("0000-0000-0000-0000-0000"));
    }
});
