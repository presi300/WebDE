//! Login tickets and pairing, shared by WebDE and WebDE-auth so the two
//! can't drift apart.
//!
//! **Pairing** (once per WebDE): WebDE shows a code (`webde --pair`), the
//! code is entered in WebDE-auth, and WebDE-auth sends WebDE its public key
//! with an HMAC keyed by the code. WebDE answers with its instance id and an
//! HMAC of its own, so each side knows the other held the code. The code
//! has about 100 bits: someone who records the exchange can't recover it
//! offline, so no PAKE is needed. WebDE then trusts that key.
//!
//! **Tickets**: WebDE-auth logs a person in and hands the browser a ticket
//! for one WebDE ("this user, logged in this way, on this device", valid a
//! few minutes, usable once). WebDE checks the signature and gives the
//! browser its own login cookie. **Drop** messages (same format) tell WebDE
//! to log a device out at once.
//!
//! Format: `v1.<payload>.<signature>`, both base64url without padding. The
//! payload is JSON ([`Message`]); the signature is Ed25519 over
//! `"webde-ticket-v1\0"` followed by the payload bytes.

use ring::signature::{ED25519, Ed25519KeyPair, KeyPair, UnparsedPublicKey};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Longer tokens are refused before any work.
pub const MAX_TOKEN_LEN: usize = 4096;
/// A ticket or drop message is valid for at most this long (seconds).
pub const MAX_LIFETIME: u64 = 600;
/// Clocks may disagree by this much (seconds).
pub const CLOCK_SKEW: u64 = 60;

const DOMAIN: &[u8] = b"webde-ticket-v1\0";
const PAIR_DOMAIN: &[u8] = b"webde-pair-v1\0";
const REPLY_DOMAIN: &[u8] = b"webde-pair-reply-v1\0";

// ------------------------------------------------------------ base64url

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// base64url without padding.
pub fn b64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        let chars = chunk.len() + 1;
        for i in 0..chars {
            out.push(B64[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

/// base64url without padding; `None` for anything else (padding, other
/// alphabets, impossible lengths, non-zero trailing bits).
pub fn b64_decode(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| B64.iter().position(|&x| x == c).map(|p| p as u32);
    let bytes = s.as_bytes();
    if bytes.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() * 3 / 4);
    for chunk in bytes.chunks(4) {
        let mut n = 0u32;
        for (i, &c) in chunk.iter().enumerate() {
            n |= val(c)? << (18 - 6 * i);
        }
        let full = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        let keep = chunk.len() - 1;
        // The bits past the last whole byte must be zero (one encoding per
        // value: a token can't be altered without changing its meaning).
        if full[keep..].iter().any(|&b| b != 0) {
            return None;
        }
        out.extend_from_slice(&full[..keep]);
    }
    Some(out)
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn random(n: usize) -> Vec<u8> {
    use ring::rand::SecureRandom;
    let mut b = vec![0u8; n];
    ring::rand::SystemRandom::new().fill(&mut b).expect("no system randomness");
    b
}

/// A random id: 128 bits, hex.
pub fn random_id() -> String {
    hex(&random(16))
}

/// Short id of a public key: the first 8 bytes of its SHA-256, hex.
pub fn key_id(public: &[u8]) -> String {
    hex(&ring::digest::digest(&ring::digest::SHA256, public).as_ref()[..8])
}

// ------------------------------------------------------------ messages

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// Log this browser in.
    Ticket,
    /// Log this device out (and close what it has open).
    Drop,
}

/// What a token says. `sub`, `method` and `name` are empty in a drop.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Message {
    pub typ: Kind,
    /// The signing key's id ([`key_id`]).
    pub iss: String,
    /// The WebDE it's for (its instance id).
    pub aud: String,
    /// The person (WebDE-auth's user name).
    #[serde(default)]
    pub sub: String,
    /// How they logged in: passkey, totp, oidc, proxy…
    #[serde(default)]
    pub method: String,
    /// WebDE-auth's id for the device (browser).
    pub dev: String,
    /// A name for the device, to show in WebDE.
    #[serde(default)]
    pub name: String,
    pub iat: u64,
    pub exp: u64,
    /// Random, so each token is used once.
    pub nonce: String,
}

impl Message {
    /// A ticket valid from `now` for `lifetime` seconds.
    pub fn ticket(aud: &str, sub: &str, method: &str, dev: &str, name: &str, now: u64, lifetime: u64) -> Message {
        Message {
            typ: Kind::Ticket,
            iss: String::new(),
            aud: aud.into(),
            sub: sub.into(),
            method: method.into(),
            dev: dev.into(),
            name: name.into(),
            iat: now,
            exp: now + lifetime.min(MAX_LIFETIME),
            nonce: random_id(),
        }
    }

    pub fn drop_device(aud: &str, dev: &str, now: u64) -> Message {
        Message { typ: Kind::Drop, iss: String::new(), aud: aud.into(), sub: String::new(), method: String::new(), dev: dev.into(), name: String::new(), iat: now, exp: now + 120, nonce: random_id() }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    Malformed,
    UnknownKey,
    BadSignature,
    WrongAudience,
    NotYetValid,
    Expired,
    TooLong,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Error::Malformed => "not a valid token",
            Error::UnknownKey => "signed by a login service this WebDE isn't paired with",
            Error::BadSignature => "the signature doesn't match",
            Error::WrongAudience => "meant for another WebDE",
            Error::NotYetValid => "not valid yet (are the clocks set right?)",
            Error::Expired => "expired",
            Error::TooLong => "valid for too long",
        })
    }
}

impl std::error::Error for Error {}

/// The signing side (WebDE-auth).
pub struct Signer {
    pair: Ed25519KeyPair,
    pkcs8: Vec<u8>,
}

impl Signer {
    pub fn generate() -> Signer {
        let rng = ring::rand::SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).expect("no system randomness").as_ref().to_vec();
        Signer::from_pkcs8(&pkcs8).expect("a key we just made")
    }

    pub fn from_pkcs8(pkcs8: &[u8]) -> Option<Signer> {
        let pair = Ed25519KeyPair::from_pkcs8(pkcs8).ok()?;
        Some(Signer { pair, pkcs8: pkcs8.to_vec() })
    }

    /// The private key, to store (keep it secret).
    pub fn pkcs8(&self) -> &[u8] {
        &self.pkcs8
    }

    pub fn public_key(&self) -> &[u8] {
        self.pair.public_key().as_ref()
    }

    pub fn key_id(&self) -> String {
        key_id(self.public_key())
    }

    /// Sign a message (its `iss` is set to this key).
    pub fn sign(&self, msg: &Message) -> String {
        let mut msg = msg.clone();
        msg.iss = self.key_id();
        let payload = serde_json::to_vec(&msg).expect("a message serializes");
        let mut signed = DOMAIN.to_vec();
        signed.extend_from_slice(&payload);
        let sig = self.pair.sign(&signed);
        format!("v1.{}.{}", b64_encode(&payload), b64_encode(sig.as_ref()))
    }
}

/// A login service's key that WebDE trusts.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct TrustedKey {
    pub id: String,
    /// Ed25519 public key, base64url.
    pub public: String,
}

impl TrustedKey {
    pub fn new(public: &[u8]) -> TrustedKey {
        TrustedKey { id: key_id(public), public: b64_encode(public) }
    }
}

/// Check a token: format, signature (by one of `keys`), audience and
/// times. Doesn't check reuse (see [`ReplayCache`]).
pub fn verify(token: &str, keys: &[TrustedKey], aud: &str, now: u64) -> Result<Message, Error> {
    if token.len() > MAX_TOKEN_LEN {
        return Err(Error::Malformed);
    }
    let mut parts = token.split('.');
    let (Some("v1"), Some(p), Some(s), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return Err(Error::Malformed);
    };
    let payload = b64_decode(p).ok_or(Error::Malformed)?;
    let sig = b64_decode(s).ok_or(Error::Malformed)?;
    if sig.len() != 64 {
        return Err(Error::Malformed);
    }
    // Which key: the payload says, but nothing in it is believed until the
    // signature checks out with that key.
    #[derive(Deserialize)]
    struct Iss {
        iss: String,
    }
    let iss: Iss = serde_json::from_slice(&payload).map_err(|_| Error::Malformed)?;
    let key = keys.iter().find(|k| k.id == iss.iss).ok_or(Error::UnknownKey)?;
    let public = b64_decode(&key.public).ok_or(Error::UnknownKey)?;
    // The id must really be that key's (a stored entry could be edited).
    if key_id(&public) != key.id {
        return Err(Error::UnknownKey);
    }
    let mut signed = DOMAIN.to_vec();
    signed.extend_from_slice(&payload);
    UnparsedPublicKey::new(&ED25519, &public).verify(&signed, &sig).map_err(|_| Error::BadSignature)?;
    let msg: Message = serde_json::from_slice(&payload).map_err(|_| Error::Malformed)?;
    if msg.aud != aud {
        return Err(Error::WrongAudience);
    }
    if msg.iat > now + CLOCK_SKEW {
        return Err(Error::NotYetValid);
    }
    if msg.exp + CLOCK_SKEW < now {
        return Err(Error::Expired);
    }
    if msg.exp < msg.iat || msg.exp - msg.iat > MAX_LIFETIME {
        return Err(Error::TooLong);
    }
    if msg.nonce.len() < 16 || msg.nonce.len() > 64 || msg.dev.is_empty() || msg.dev.len() > 128 || msg.name.len() > 200 || msg.sub.len() > 200 {
        return Err(Error::Malformed);
    }
    Ok(msg)
}

/// Nonces seen, until their tokens expire: a token works once.
#[derive(Default)]
pub struct ReplayCache {
    seen: HashMap<String, u64>,
}

impl ReplayCache {
    /// True the first time a token's nonce is seen.
    pub fn first_use(&mut self, msg: &Message, now: u64) -> bool {
        self.seen.retain(|_, exp| *exp + CLOCK_SKEW >= now);
        let key = format!("{}:{}", msg.iss, msg.nonce);
        if self.seen.contains_key(&key) {
            return false;
        }
        self.seen.insert(key, msg.exp);
        true
    }
}

// ------------------------------------------------------------ pairing

/// Crockford's base32: no I, L, O or U (they're read as 1, 1, 0, V).
const CODE_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LEN: usize = 20;

/// A new pairing code: 20 characters (100 bits) in groups of four.
pub fn new_code() -> String {
    let bytes = random(CODE_LEN);
    let chars: Vec<char> = bytes.iter().map(|b| CODE_ALPHABET[(b & 31) as usize] as char).collect();
    chars.chunks(4).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join("-")
}

/// A code as typed (any case, with or without dashes and spaces, I/L for
/// 1 and O for 0) in its canonical form; `None` if it can't be one.
pub fn normalize_code(input: &str) -> Option<String> {
    let mut out = String::with_capacity(CODE_LEN);
    for c in input.chars() {
        let c = match c.to_ascii_uppercase() {
            '-' | ' ' => continue,
            'I' | 'L' => '1',
            'O' => '0',
            c => c,
        };
        if !CODE_ALPHABET.contains(&(c as u8)) || !c.is_ascii() {
            return None;
        }
        out.push(c);
    }
    (out.len() == CODE_LEN).then_some(out)
}

fn mac(domain: &[u8], code: &str, fields: &[&[u8]]) -> ring::hmac::Tag {
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, code.as_bytes());
    let mut ctx = ring::hmac::Context::with_key(&key);
    ctx.update(domain);
    for f in fields {
        // Length-prefixed: fields can't run into each other.
        ctx.update(&(f.len() as u64).to_be_bytes());
        ctx.update(f);
    }
    ctx.sign()
}

fn check(domain: &[u8], code: &str, fields: &[&[u8]], tag: &str) -> bool {
    let Some(tag) = b64_decode(tag) else { return false };
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, code.as_bytes());
    let mut msg = domain.to_vec();
    for f in fields {
        msg.extend_from_slice(&(f.len() as u64).to_be_bytes());
        msg.extend_from_slice(f);
    }
    ring::hmac::verify(&key, &msg, &tag).is_ok()
}

/// What WebDE-auth sends to pair (`POST /api/pair` on WebDE).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PairRequest {
    /// Its public key, base64url.
    pub key: String,
    /// What to call it ("Home login").
    pub name: String,
    /// Where browsers log in (WebDE sends them there).
    pub url: String,
    /// HMAC by the code over the fields above.
    pub mac: String,
}

/// WebDE's answer.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PairReply {
    /// WebDE's instance id: the `aud` of its tickets.
    pub instance: String,
    /// HMAC by the code over the instance id and the key.
    pub mac: String,
}

impl PairRequest {
    pub fn new(code: &str, public: &[u8], name: &str, url: &str) -> Option<PairRequest> {
        let code = normalize_code(code)?;
        let key = b64_encode(public);
        let tag = mac(PAIR_DOMAIN, &code, &[key.as_bytes(), name.as_bytes(), url.as_bytes()]);
        Some(PairRequest { key, name: name.into(), url: url.into(), mac: b64_encode(tag.as_ref()) })
    }

    /// Was it made with this code? (Constant time.)
    pub fn check(&self, code: &str) -> bool {
        let Some(code) = normalize_code(code) else { return false };
        let ok = check(PAIR_DOMAIN, &code, &[self.key.as_bytes(), self.name.as_bytes(), self.url.as_bytes()], &self.mac);
        ok && b64_decode(&self.key).is_some_and(|k| k.len() == 32) && self.name.len() <= 100 && self.url.len() <= 500
    }
}

impl PairReply {
    pub fn new(code: &str, instance: &str, req: &PairRequest) -> Option<PairReply> {
        let code = normalize_code(code)?;
        let tag = mac(REPLY_DOMAIN, &code, &[instance.as_bytes(), req.key.as_bytes()]);
        Some(PairReply { instance: instance.into(), mac: b64_encode(tag.as_ref()) })
    }

    /// Did the WebDE we sent `req` to hold the code?
    pub fn check(&self, code: &str, req: &PairRequest) -> bool {
        let Some(code) = normalize_code(code) else { return false };
        check(REPLY_DOMAIN, &code, &[self.instance.as_bytes(), req.key.as_bytes()], &self.mac)
    }
}

#[cfg(test)]
mod tests;
