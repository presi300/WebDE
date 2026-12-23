//! HTTPS for the web client.
//!
//! Browsers only give secure pages (HTTPS, or `localhost`) what WebDE needs
//! to work well: WebCodecs (video), AudioWorklet (sound), the microphone and
//! the clipboard. Opened over plain HTTP from another device, a session has
//! no sound and no video (games come as still images).
//!
//! The server takes both on the same port, telling them apart by the first
//! byte (a TLS handshake starts with 0x16). Without a certificate of your
//! own, a self-signed one is made for this machine's names and addresses
//! (the browser warns once; after that the page counts as secure).
//! TLS is undone here and the plain bytes go to the usual request handler
//! over a socket pair.

use std::io::{ErrorKind, Read, Write};
use std::net::TcpStream;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};

use crate::server::http::DRAIN_TIMEOUT;

use rustls::ServerConfig;
use rustls::server::{ClientHello, ResolvesServerCert};
use rustls::sign::CertifiedKey;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};

/// TLS settings from a certificate and key (PEM), or a self-signed
/// certificate kept in `dir`; and the certificates by name, to add one for
/// a name of the machine's (Tailscale's: see tailscale.rs) while it runs.
pub fn server_config(cert: Option<&Path>, key: Option<&Path>, dir: &Path) -> Result<(Arc<ServerConfig>, Arc<Certs>), String> {
    let (cert, key) = match (cert, key) {
        (Some(c), Some(k)) => (c.to_path_buf(), k.to_path_buf()),
        (None, None) => self_signed(dir)?,
        _ => return Err("tls_cert and tls_key go together".into()),
    };
    let certs = Arc::new(Certs { default: load(&cert, &key)?, named: RwLock::default() });
    let config = ServerConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_no_client_auth()
        .with_cert_resolver(certs.clone());
    Ok((Arc::new(config), certs))
}

fn provider() -> Arc<rustls::crypto::CryptoProvider> {
    // ring rather than aws-lc-rs: no C toolchain (cmake) needed to build.
    // Deprecated only for lacking post-quantum key exchange.
    #[allow(deprecated)]
    let provider = rustls::crypto::ring::default_provider();
    Arc::new(provider)
}

/// A certificate (chain) and its key, from PEM files.
pub fn load(cert: &Path, key: &Path) -> Result<Arc<CertifiedKey>, String> {
    let chain = CertificateDer::pem_file_iter(cert)
        .and_then(|it| it.collect::<Result<Vec<_>, _>>())
        .map_err(|e| format!("{}: {e}", cert.display()))?;
    if chain.is_empty() {
        return Err(format!("{}: no certificate", cert.display()));
    }
    let key = PrivateKeyDer::from_pem_file(key).map_err(|e| format!("{}: {e}", key.display()))?;
    CertifiedKey::from_der(chain, key, &provider()).map(Arc::new).map_err(|e| e.to_string())
}

/// Which certificate a browser gets: the one for the name it asked for
/// (SNI) when there is one, else the default (the user's own, or the
/// self-signed one).
#[derive(Debug)]
pub struct Certs {
    default: Arc<CertifiedKey>,
    named: RwLock<HashMap<String, Arc<CertifiedKey>>>,
}

impl Certs {
    /// Serve `cert` for `name` from now on (`None`: no longer).
    pub fn set(&self, name: &str, cert: Option<Arc<CertifiedKey>>) {
        let mut named = self.named.write().unwrap();
        match cert {
            Some(c) => named.insert(name.to_ascii_lowercase(), c),
            None => named.remove(&name.to_ascii_lowercase()),
        };
    }

    pub fn has(&self, name: &str) -> bool {
        self.named.read().unwrap().contains_key(&name.to_ascii_lowercase())
    }
}

impl ResolvesServerCert for Certs {
    fn resolve(&self, hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        let named = hello.server_name().and_then(|n| self.named.read().unwrap().get(&n.trim_end_matches('.').to_ascii_lowercase()).cloned());
        Some(named.unwrap_or_else(|| self.default.clone()))
    }
}

/// What the browser at `host` (a Host header) knows this server by, for the
/// page to warn about: `tailscale` (a real certificate, by Tailscale),
/// `own` (the user's: tls_cert), `self-signed`, `none` (plain HTTP) or
/// `local` (this machine's own address: nothing goes over a network).
/// `tls`: whether it came over HTTPS; `None`: through a proxy, whose
/// certificate it is (`proxy`).
pub fn certificate_kind(host: Option<&str>, tls: Option<bool>, own: bool, certified: impl Fn(&str) -> bool) -> &'static str {
    let host = host.unwrap_or("");
    let name = host.rsplit_once(':').filter(|(_, port)| port.bytes().all(|b| b.is_ascii_digit())).map_or(host, |(h, _)| h);
    match tls {
        None => "proxy",
        _ if crate::server::parse::is_loopback_host(Some(host)) => "local",
        Some(false) => "none",
        Some(true) if certified(name.trim_end_matches('.')) => "tailscale",
        Some(true) if own => "own",
        Some(true) => "self-signed",
    }
}

/// This machine's names and addresses, for the certificate.
pub fn local_names() -> Vec<String> {
    let mut names = vec!["localhost".to_string(), "127.0.0.1".into(), "::1".into()];
    if let Ok(h) = std::fs::read_to_string("/proc/sys/kernel/hostname") {
        let h = h.trim();
        if !h.is_empty() {
            names.push(h.into());
            names.push(format!("{h}.local"));
        }
    }
    names.extend(crate::server::listen::addresses().into_iter().map(|(_, ip)| ip.to_string()));
    names.sort();
    names.dedup();
    names
}

/// The self-signed certificate, made again when this machine has gained a
/// name or address it doesn't cover.
fn self_signed(dir: &Path) -> Result<(PathBuf, PathBuf), String> {
    let (cert, key, list) = (dir.join("cert.pem"), dir.join("key.pem"), dir.join("names.txt"));
    let names = local_names();
    let covered: Vec<String> = std::fs::read_to_string(&list).unwrap_or_default().lines().map(String::from).collect();
    if cert.is_file() && key.is_file() && names.iter().all(|n| covered.contains(n)) {
        return Ok((cert, key));
    }
    let mut all = covered;
    all.extend(names);
    all.sort();
    all.dedup();
    let made = rcgen::generate_simple_self_signed(all.clone()).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let write_private = |path: &Path, data: &str| -> std::io::Result<()> {
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
        f.write_all(data.as_bytes())
    };
    write_private(&key, &made.signing_key.serialize_pem()).map_err(|e| e.to_string())?;
    std::fs::write(&cert, made.cert.pem()).map_err(|e| e.to_string())?;
    std::fs::write(&list, all.join("\n")).map_err(|e| e.to_string())?;
    tracing::info!("made a self-signed certificate for {} ({})", all.join(", "), cert.display());
    Ok((cert, key))
}

/// Carry a TLS connection's plaintext to and from `plain` until either side
/// closes.
pub fn relay(tcp: TcpStream, plain: UnixStream, config: Arc<ServerConfig>) -> std::io::Result<()> {
    let io = |e: rustls::Error| std::io::Error::new(ErrorKind::InvalidData, e);
    let mut conn = rustls::ServerConnection::new(config).map_err(io)?;
    conn.set_buffer_limit(None);
    let conn = Arc::new(Mutex::new(conn));
    let _ = tcp.set_nodelay(true);

    // Browser → handler.
    let (ended_tx, ended) = std::sync::mpsc::channel::<()>();
    let inbound = {
        let (conn, tcp, mut plain) = (conn.clone(), tcp.try_clone()?, plain.try_clone()?);
        let ended = ended_tx;
        std::thread::spawn(move || -> std::io::Result<()> {
            let _ended = ended; // (dropped at the end: that's the news)
            let r = inbound(&conn, &tcp, &mut plain);
            // However the browser's side ended (a reset or a TLS error
            // too), the handler must hear of it, or it waits for a
            // request forever, holding two threads and three sockets.
            // A clean end lets an answer still go out; a failed one ends
            // everything.
            let how = if r.is_ok() { std::net::Shutdown::Write } else { std::net::Shutdown::Both };
            let _ = plain.shutdown(how);
            if r.is_err() {
                let _ = tcp.shutdown(std::net::Shutdown::Both);
            }
            r
        })
    };

    // Handler → browser.
    let mut buf = vec![0u8; 256 << 10];
    let result = loop {
        let n = match (&plain).read(&mut buf) {
            Ok(n) => n,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => break Err(e),
        };
        let mut c = conn.lock().unwrap();
        if n == 0 {
            c.send_close_notify();
        } else if let Err(e) = c.writer().write_all(&buf[..n]) {
            break Err(e);
        }
        let mut sent = Ok(());
        while c.wants_write() {
            if let Err(e) = c.write_tls(&mut &tcp) {
                sent = Err(e);
                break;
            }
        }
        drop(c);
        if sent.is_err() || n == 0 {
            break sent;
        }
    };
    if result.is_ok() {
        // The browser closes its side once it has read all of it. (Closed
        // here with something of its own unread, it could lose the end.)
        let _ = tcp.shutdown(std::net::Shutdown::Write);
        let _ = ended.recv_timeout(DRAIN_TIMEOUT);
    }
    let _ = tcp.shutdown(std::net::Shutdown::Both);
    let _ = plain.shutdown(std::net::Shutdown::Both);
    let _ = inbound.join();
    result
}

/// Browser → handler, until the browser closes (Ok) or fails (Err).
fn inbound(conn: &Mutex<rustls::ServerConnection>, mut tcp: &TcpStream, plain: &mut UnixStream) -> std::io::Result<()> {
    let io = |e: rustls::Error| std::io::Error::new(ErrorKind::InvalidData, e);
    let mut buf = vec![0u8; 64 << 10];
    let mut clear = vec![0u8; 64 << 10];
    let mut out = Vec::new();
    // The handler is done, but what it said last may still be on its way out:
    // what comes in is dropped until the browser closes.
    let mut done = false;
    loop {
        let n = match tcp.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        let mut closed = false;
        {
            let mut c = conn.lock().unwrap();
            let mut rest = &buf[..n];
            while !rest.is_empty() {
                c.read_tls(&mut rest)?;
                if let Err(e) = c.process_new_packets() {
                    // Tell the browser why (an alert), then give up.
                    let _ = c.write_tls(&mut tcp);
                    return Err(io(e));
                }
                loop {
                    match c.reader().read(&mut clear) {
                        Ok(0) => {
                            closed = true;
                            break;
                        }
                        Ok(m) => out.extend_from_slice(&clear[..m]),
                        Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                        Err(e) => return Err(e),
                    }
                }
            }
            // Handshake replies.
            while c.wants_write() {
                c.write_tls(&mut tcp)?;
            }
        }
        done = done || plain.write_all(&out).is_err();
        out.clear();
        if closed {
            return Ok(());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn which_certificate_a_browser_gets() {
        let kind = |host: &str, tls, own| certificate_kind(Some(host), tls, own, |n| n == "box.tail1.ts.net");
        assert_eq!(kind("box.tail1.ts.net:8080", Some(true), false), "tailscale");
        assert_eq!(kind("192.168.1.5:8080", Some(true), false), "self-signed");
        assert_eq!(kind("box.example:8080", Some(true), true), "own");
        assert_eq!(kind("192.168.1.5:8080", Some(false), false), "none");
        assert_eq!(kind("[::1]:8080", Some(true), false), "local");
        assert_eq!(kind("webde.example", None, false), "proxy");
    }
}
