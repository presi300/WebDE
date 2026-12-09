// Unit tests of tickets, pairing and key trust.

use super::*;

const NOW: u64 = 1_800_000_000;

fn setup() -> (Signer, Vec<TrustedKey>) {
    let s = Signer::generate();
    let keys = vec![TrustedKey::new(s.public_key())];
    (s, keys)
}

#[test]
fn base64_roundtrip() {
    for n in 0..70 {
        let data: Vec<u8> = (0..n).map(|i| (i * 37 + n) as u8).collect();
        let e = b64_encode(&data);
        assert!(!e.contains('='));
        assert_eq!(b64_decode(&e).unwrap(), data, "{n}");
    }
    assert_eq!(b64_encode(b"hi?"), "aGk_");
    // Padding, other alphabets, impossible lengths, stray bits.
    for bad in ["aGk=", "aGk/", "a", "aGl", "aGj"] {
        assert!(b64_decode(bad).is_none(), "{bad}");
    }
}

#[test]
fn tickets_verify() {
    let (s, keys) = setup();
    let t = s.sign(&Message::ticket("webde1", "anna", "passkey", "dev1", "Anna's laptop", NOW, 300));
    let m = verify(&t, &keys, "webde1", NOW + 10).unwrap();
    assert_eq!((m.typ, m.sub.as_str(), m.dev.as_str()), (Kind::Ticket, "anna", "dev1"));
    assert_eq!(verify(&t, &keys, "webde2", NOW), Err(Error::WrongAudience));
    assert_eq!(verify(&t, &keys, "webde1", NOW + 300 + CLOCK_SKEW + 1), Err(Error::Expired));
    assert_eq!(verify(&t, &keys, "webde1", NOW - CLOCK_SKEW - 1), Err(Error::NotYetValid));
    // Another key.
    let (_, other) = setup();
    assert_eq!(verify(&t, &other, "webde1", NOW), Err(Error::UnknownKey));
}

#[test]
fn tampering_is_caught() {
    let (s, keys) = setup();
    let t = s.sign(&Message::ticket("webde1", "anna", "passkey", "dev1", "", NOW, 300));
    let (head, sig) = t.rsplit_once('.').unwrap();
    let payload = b64_decode(head.strip_prefix("v1.").unwrap()).unwrap();
    let changed = String::from_utf8(payload).unwrap().replace("anna", "root");
    let forged = format!("v1.{}.{sig}", b64_encode(changed.as_bytes()));
    assert_eq!(verify(&forged, &keys, "webde1", NOW), Err(Error::BadSignature));
    // A stored key whose id was edited to point at another key.
    let (s2, _) = setup();
    let lying = vec![TrustedKey { id: s.key_id(), public: b64_encode(s2.public_key()) }];
    assert_eq!(verify(&t, &lying, "webde1", NOW), Err(Error::UnknownKey));
}

#[test]
fn lifetime_is_capped() {
    let (s, keys) = setup();
    let mut m = Message::ticket("webde1", "anna", "passkey", "dev1", "", NOW, 300);
    m.exp = NOW + MAX_LIFETIME + 1;
    let t = s.sign(&m);
    assert_eq!(verify(&t, &keys, "webde1", NOW), Err(Error::TooLong));
    m.exp = NOW - 1;
    assert!(verify(&s.sign(&m), &keys, "webde1", NOW).is_err());
}

#[test]
fn unknown_fields_are_refused() {
    let (s, keys) = setup();
    let m = Message::ticket("webde1", "anna", "passkey", "dev1", "", NOW, 300);
    let mut v = serde_json::to_value(&m).unwrap();
    v["iss"] = s.key_id().into();
    v["admin"] = true.into();
    let payload = serde_json::to_vec(&v).unwrap();
    let mut signed = DOMAIN.to_vec();
    signed.extend_from_slice(&payload);
    let sig = s.pair.sign(&signed);
    let t = format!("v1.{}.{}", b64_encode(&payload), b64_encode(sig.as_ref()));
    assert_eq!(verify(&t, &keys, "webde1", NOW), Err(Error::Malformed));
}

#[test]
fn replays_are_caught() {
    let (s, keys) = setup();
    let t = s.sign(&Message::ticket("webde1", "anna", "passkey", "dev1", "", NOW, 300));
    let m = verify(&t, &keys, "webde1", NOW).unwrap();
    let mut cache = ReplayCache::default();
    assert!(cache.first_use(&m, NOW));
    assert!(!cache.first_use(&m, NOW + 5));
    // Forgotten once expired (by then the token is refused anyway).
    assert!(cache.first_use(&m, NOW + 300 + CLOCK_SKEW + 1));
}

#[test]
fn drop_messages() {
    let (s, keys) = setup();
    let t = s.sign(&Message::drop_device("webde1", "dev1", NOW));
    let m = verify(&t, &keys, "webde1", NOW).unwrap();
    assert_eq!((m.typ, m.dev.as_str()), (Kind::Drop, "dev1"));
}

#[test]
fn codes() {
    let c = new_code();
    assert_eq!(c.len(), 24);
    assert_eq!(normalize_code(&c).unwrap().len(), 20);
    assert_eq!(normalize_code(&c.to_lowercase().replace('-', " ")), normalize_code(&c));
    assert_eq!(normalize_code("OIL0-1111-1111-1111-1111").unwrap(), "01101111111111111111");
    assert!(normalize_code("ABCD").is_none());
    assert!(normalize_code("ABCD-EFGH-JKMN-PQRS-TVWU").is_none()); // U isn't used
    assert!(normalize_code("ÀBCD-EFGH-JKMN-PQRS-TVWX").is_none());
}

#[test]
fn pairing() {
    let code = new_code();
    let s = Signer::generate();
    let req = PairRequest::new(&code, s.public_key(), "Home login", "https://auth.example").unwrap();
    assert!(req.check(&code));
    assert!(req.check(&code.to_lowercase()));
    assert!(!req.check(&new_code()));
    // Changed on the way.
    let mut evil = req.clone();
    evil.url = "https://evil.example".into();
    assert!(!evil.check(&code));
    let mut evil = req.clone();
    evil.key = b64_encode(Signer::generate().public_key());
    assert!(!evil.check(&code));
    let reply = PairReply::new(&code, "webde1", &req).unwrap();
    assert!(reply.check(&code, &req));
    let mut fake = reply.clone();
    fake.instance = "webde2".into();
    assert!(!fake.check(&code, &req));
    assert!(!PairReply::new(&new_code(), "webde1", &req).unwrap().check(&code, &req));
}

/// A cheap fuzzer on stable Rust: random bytes and random changes to a
/// valid token must never panic, and must never verify (unless unchanged).
#[test]
fn fuzz_verify() {
    let (s, keys) = setup();
    let good = s.sign(&Message::ticket("webde1", "anna", "passkey", "dev1", "", NOW, 300));
    let mut seed = 0x9e3779b97f4a7c15u64;
    let mut rnd = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    for i in 0..60_000 {
        let mut t = good.clone().into_bytes();
        match i % 4 {
            0 => {
                let n = (rnd() % 8 + 1) as usize;
                for _ in 0..n {
                    let at = (rnd() as usize) % t.len();
                    t[at] = rnd() as u8;
                }
            }
            1 => {
                let at = (rnd() as usize) % t.len();
                t.truncate(at);
            }
            2 => {
                let at = (rnd() as usize) % t.len();
                t.insert(at, b"v1.-_=+/{}\"\\\0"[(rnd() % 13) as usize]);
            }
            _ => t = (0..(rnd() % 300)).map(|_| rnd() as u8).collect(),
        }
        let Ok(t) = String::from_utf8(t) else { continue };
        let r = verify(&t, &keys, "webde1", NOW);
        if t != good {
            assert!(r.is_err(), "a changed token verified: {t}");
        }
        let _ = b64_decode(&t);
        let _ = normalize_code(&t);
        let _ = serde_json::from_str::<PairRequest>(&t);
    }
}
