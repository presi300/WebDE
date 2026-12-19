//! Video a browser sends for the session's apps, such as its camera's:
//! decoded (decode.rs) and offered to them through PipeWire (node.rs).
//!
//! The browser compresses it (WebCodecs), so a camera costs the network as
//! much as a video call does. Apps see a PipeWire camera like any other, the
//! way Firefox and Chromium find them on Wayland; there's no kernel module,
//! so apps that only know V4L2 devices see none.

mod decode;
mod node;

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;

use crate::logging::OrLog;
use decode::Decoder;
use node::Node;

/// Pictures waiting to be decoded: with more (a busy server), the rest are
/// dropped up to the next key picture, or they'd come ever later.
const MAX_WAITING: usize = 15;

/// What a feed says, from its own threads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Event {
    /// Apps can find it now.
    Ready,
    /// An app started or stopped using it.
    Used(bool),
    /// Pictures can't be followed any more without a new key picture.
    Lost,
    /// PipeWire ended, and the feed with it.
    Gone,
}

enum Cmd {
    Picture(Vec<u8>),
    Clear,
}

pub struct Feed {
    tx: mpsc::Sender<Cmd>,
    waiting: Arc<AtomicUsize>,
}

impl Feed {
    /// A camera apps can choose, named `description`. `name` is the node's
    /// own (unique). Fails without PipeWire.
    pub fn camera(name: &str, description: &str, size: (u32, u32), fps: u32, events: impl Fn(Event) + Send + Sync + 'static) -> Result<Feed, String> {
        let events = Arc::new(events);
        let props = [
            ("media.class", "Video/Source"),
            // What the portal and browsers look for.
            ("media.role", "Camera"),
            ("node.name", name),
            ("node.description", description),
            // Below a real camera, which is the default where there is one.
            ("priority.session", "100"),
        ];
        let node = Node::start(&props, size, fps, {
            let events = events.clone();
            move |e| events(e)
        })?;
        let waiting = Arc::new(AtomicUsize::new(0));
        let (tx, rx) = mpsc::channel();
        let left = waiting.clone();
        std::thread::Builder::new()
            .name("video-feed".into())
            .spawn(move || show(node, size, &rx, &left, &*events))
            .map_err(|e| e.to_string())?;
        Ok(Feed { tx, waiting })
    }

    /// A picture from the browser: `u8 flags | u8 codec | data`.
    pub fn picture(&self, data: &[u8]) {
        self.waiting.fetch_add(1, Ordering::Relaxed);
        let _ = self.tx.send(Cmd::Picture(data.to_vec()));
    }

    /// Black from now on: what it showed has ended.
    pub fn clear(&self) {
        let _ = self.tx.send(Cmd::Clear);
    }
}

/// The feed's thread: ends, and takes the node along, when the feed is
/// dropped.
fn show(node: Node, size: (u32, u32), rx: &mpsc::Receiver<Cmd>, waiting: &AtomicUsize, events: &impl Fn(Event)) {
    let mut decoder: Option<Decoder> = None;
    for cmd in rx {
        let data = match cmd {
            Cmd::Clear => {
                decoder = None;
                node.show(node::black(size));
                continue;
            }
            Cmd::Picture(d) => d,
        };
        let behind = waiting.fetch_sub(1, Ordering::Relaxed) > MAX_WAITING;
        let [flags, codec, data @ ..] = &data[..] else { continue };
        let key = flags & 1 != 0;
        if key && !decoder.as_ref().is_some_and(|d| d.codec == *codec) {
            decoder = Decoder::new(*codec, size).or_warn("a browser's video");
        }
        // (Without one, a key picture was asked for already.)
        let Some(d) = &mut decoder else { continue };
        let followed = if behind && !key { Err("too slow".to_string()) } else { d.decode(data) };
        match followed {
            Ok(Some(picture)) => node.show(picture),
            Ok(None) => {}
            Err(e) => {
                tracing::debug!("a browser's video: {e}; starting again from a key picture");
                decoder = None;
                events(Event::Lost);
            }
        }
    }
}
