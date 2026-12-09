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
use std::sync::{Arc, Mutex};

use rustls::ServerConfig;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};

/// TLS settings from a certificate and key (PEM), or a self-signed
/// certificate kept in `dir`.
pub fn server_config(cert: Option<&Path>, key: Option<&Path>, dir: &Path) -> Result<Arc<ServerConfig>, String> {
    let (cert, key) = match (cert, key) {
        (Some(c), Some(k)) => (c.to_path_buf(), k.to_path_buf()),
        (None, None) => self_signed(dir)?,
        _ => return Err("tls_cert and tls_key go together".into()),
    };
    let certs = CertificateDer::pem_file_iter(&cert)
        .and_then(|it| it.collect::<Result<Vec<_>, _>>())
        .map_err(|e| format!("{}: {e}", cert.display()))?;
    let key = PrivateKeyDer::from_pem_file(&key).map_err(|e| format!("{}: {e}", key.display()))?;
    // ring rather than aws-lc-rs: no C toolchain (cmake) needed to build.
    // Deprecated only for lacking post-quantum key exchange.
    #[allow(deprecated)]
    let provider = rustls::crypto::ring::default_provider();
    let config = ServerConfig::builder_with_provider(Arc::new(provider))
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .map_err(|e| e.to_string())?;
    Ok(Arc::new(config))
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
    // SAFETY: getifaddrs fills a list we walk and then free.
    unsafe {
        let mut list: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut list) == 0 {
            let mut p = list;
            while !p.is_null() {
                let a = (*p).ifa_addr;
                if !a.is_null() {
                    let ip: Option<std::net::IpAddr> = match (*a).sa_family as i32 {
                        libc::AF_INET => {
                            let sin = &*(a as *const libc::sockaddr_in);
                            Some(std::net::Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr)).into())
                        }
                        libc::AF_INET6 => {
                            let sin = &*(a as *const libc::sockaddr_in6);
                            let ip = std::net::Ipv6Addr::from(sin.sin6_addr.s6_addr);
                            // Link-local addresses need a zone; browsers can't use them.
                            (ip.segments()[0] & 0xffc0 != 0xfe80).then_some(ip.into())
                        }
                        _ => None,
                    };
                    if let Some(ip) = ip {
                        names.push(ip.to_string());
                    }
                }
                p = (*p).ifa_next;
            }
            libc::freeifaddrs(list);
        }
    }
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
    let inbound = {
        let (conn, tcp, mut plain) = (conn.clone(), tcp.try_clone()?, plain.try_clone()?);
        std::thread::spawn(move || -> std::io::Result<()> {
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
        plain.write_all(&out)?;
        out.clear();
        if closed {
            return Ok(());
        }
    }
    Ok(())
}

