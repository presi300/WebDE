//! The session's end of the browser link.
//!
//! A session accepts WebSocket connections on its unix socket; the server
//! (`server/proxy.rs`) proxies tabs' connections there. Each connection runs on
//! its own threads and talks to the compositor's event loop through
//! channels.

use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::thread;

use smithay::reexports::calloop::channel::Sender as LoopSender;
use tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tungstenite::{Message, Utf8Bytes};

/// The version of what pages and the server say to each other: the HTTP
/// API (docs/reference/http-api.md) and the session's wire protocol, together.
/// Raised only for a change that breaks something existing (a message,
/// field or endpoint removed, renamed or given another meaning); adding
/// one doesn't. The client library has the same number
/// (web/packages/client/src/protocol.ts) and checks it against
/// `/api/ping` and each session's `hello`.
pub const PROTOCOL: u32 = 1;

/// Events sent from the WebSocket threads to the compositor.
pub enum WebEvent {
    /// A page, and the window it's for if it's that window's own tab
    /// (`?window=<id>`) and not the desktop's.
    Connected(u64, mpsc::Sender<Message>, Option<u32>),
    Text(u64, String),
    Binary(u64, Vec<u8>),
    Closed(u64),
    /// From the server, not a page (see `CONTROL_PATH`).
    Control(String),
}

/// The server's own connections to a session ask for this path. They send
/// requests (JSON) and don't replace the page connected to the session.
/// The server never proxies a page's request for it.
pub const CONTROL_PATH: &str = "/.webde-control";

pub fn spawn(listener: UnixListener, to_compositor: LoopSender<WebEvent>) {
    thread::spawn(move || {
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);
        for stream in listener.incoming().flatten() {
            let tx = to_compositor.clone();
            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            thread::spawn(move || {
                if let Err(e) = handle_connection(stream, id, tx) {
                    tracing::debug!("connection {id} ended: {e}");
                }
            });
        }
    });
}

/// Only our own page may connect (its origin is the server's address, the
/// Host the request was sent to). Without this, any website open in the
/// browser could drive the desktop, including spawning programs.
pub fn origin_ok(origin: Option<&str>, host: Option<&str>) -> bool {
    match (origin, host) {
        (None, _) => true,
        (Some(o), Some(h)) => o == format!("http://{h}") || o == format!("https://{h}"),
        (Some(_), None) => false,
    }
}

fn handle_connection(stream: UnixStream, id: u64, tx: LoopSender<WebEvent>) -> Result<(), Box<dyn std::error::Error>> {
    let control = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let is_control = control.clone();
    let window = std::sync::Arc::new(AtomicU64::new(0));
    let asked = window.clone();
    let check_origin = move |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
        is_control.store(req.uri().path() == CONTROL_PATH, Ordering::Relaxed);
        let id = crate::server::parse::raw_param(req.uri().query().unwrap_or_default(), "window").and_then(|w| w.parse().ok());
        // (Windows are numbered from 1.)
        asked.store(id.unwrap_or(0), Ordering::Relaxed);
        let origin = req.headers().get("origin").and_then(|o| o.to_str().ok());
        let host = req.headers().get("host").and_then(|h| h.to_str().ok());
        if origin_ok(origin, host) {
            Ok(resp)
        } else {
            tracing::warn!("rejected websocket from origin {origin:?}");
            let mut r = ErrorResponse::new(Some("bad origin".into()));
            *r.status_mut() = tungstenite::http::StatusCode::FORBIDDEN;
            Err(r)
        }
    };
    let mut ws = tungstenite::accept_hdr(stream, check_origin)?;
    if control.load(Ordering::Relaxed) {
        loop {
            match ws.read() {
                Ok(Message::Text(t)) => tx.send(WebEvent::Control(t.as_str().to_owned()))?,
                Ok(Message::Close(_)) | Err(_) => return Ok(()),
                Ok(_) => {}
            }
        }
    }
    let window = u32::try_from(window.load(Ordering::Relaxed)).ok().filter(|w| *w != 0);
    run_socket(ws.into_inner(), id, window, tx)
}

/// Pump an accepted WebSocket: a writer thread sends what the compositor
/// (and the encoder threads) queue, this thread reads input. Both block,
/// so nothing waits on the other (a big frame being written doesn't delay
/// input, and there's no polling).
fn run_socket(stream: UnixStream, id: u64, window: Option<u32>, tx: LoopSender<WebEvent>) -> Result<(), Box<dyn std::error::Error>> {
    use tungstenite::protocol::{Role, WebSocket};
    let write_half = stream.try_clone()?;
    let mut reader = WebSocket::from_raw_socket(stream, Role::Server, None);
    let mut writer = WebSocket::from_raw_socket(write_half, Role::Server, None);

    let (out_tx, out_rx) = mpsc::channel::<Message>();
    tx.send(WebEvent::Connected(id, out_tx, window))?;
    let writer_thread = thread::spawn(move || {
        // Ends when the compositor drops the sender (replaced by a newer
        // connection, or this one closed) or the socket fails.
        while let Ok(msg) = out_rx.recv() {
            if writer.write(msg).is_err() {
                return;
            }
            // Batch whatever else is queued into one flush.
            while let Ok(msg) = out_rx.try_recv() {
                if writer.write(msg).is_err() {
                    return;
                }
            }
            if writer.flush().is_err() {
                return;
            }
        }
        let _ = writer.close(None);
        let _ = writer.flush();
        // Unblock the reader.
        let _ = writer.get_ref().shutdown(std::net::Shutdown::Both);
    });

    let result = (|| -> Result<(), Box<dyn std::error::Error>> {
        loop {
            match reader.read() {
                Ok(Message::Text(t)) => tx.send(WebEvent::Text(id, t.as_str().to_owned()))?,
                Ok(Message::Binary(b)) => tx.send(WebEvent::Binary(id, b.to_vec()))?,
                Ok(Message::Close(_)) => return Ok(()),
                Ok(_) => {}
                Err(e) => return Err(e.into()),
            }
        }
    })();
    let _ = tx.send(WebEvent::Closed(id));
    // The compositor drops our sender on Closed, which ends the writer.
    let _ = writer_thread.join();
    result
}

pub fn text(s: String) -> Message {
    Message::Text(Utf8Bytes::from(s))
}
