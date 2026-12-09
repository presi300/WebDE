#![no_main]
//! Untrusted tokens (from any browser, or a drop request): never a panic,
//! and nothing verifies without the key's signature.

use libfuzzer_sys::fuzz_target;
use std::sync::OnceLock;
use webde_ticket::*;

static KEY: OnceLock<(Signer, Vec<TrustedKey>, String)> = OnceLock::new();

fuzz_target!(|data: &[u8]| {
    let (signer, keys, good) = KEY.get_or_init(|| {
        let s = Signer::generate();
        let keys = vec![TrustedKey::new(s.public_key())];
        let good = s.sign(&Message::ticket("webde1", "anna", "passkey", "dev1", "", 1_800_000_000, 300));
        (s, keys, good)
    });
    let _ = signer;
    let Ok(t) = std::str::from_utf8(data) else { return };
    let r = verify(t, keys, "webde1", 1_800_000_000);
    if t != good {
        assert!(r.is_err());
    }
    let _ = b64_decode(t);
});
