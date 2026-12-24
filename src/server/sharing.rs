//! Devices that share their microphone, speakers and camera with a session shown
//! somewhere else (a laptop's, for a meeting on the desktop).
//!
//! Only who offers what, and which session uses it, is kept here. The page
//! of a device that shares holds a WebSocket to `/share`, where it says what
//! it offers and hears when a session uses it. It then connects to that
//! session itself (`/s/<id>?share=<device>`, proxied like any tab's; see
//! session/shared.rs), so sound and pictures go straight there.
//!
//! A device is its login (access.rs), so each shares once, whichever of its
//! tabs does it. Sharing always starts on the device: nothing here can turn
//! on one that doesn't offer anything.

use std::sync::mpsc;

use tungstenite::protocol::{Role, WebSocket, WebSocketConfig};
use tungstenite::Message;

use super::*;

/// How often a sharing page hears from us, so it notices a lost connection.
const PING_EVERY: Duration = Duration::from_secs(5);
/// Nothing from the page for this long (it answers each ping): it's gone.
/// Three pings, so a short hold-up on the network isn't taken for it.
const SILENCE: Duration = Duration::from_secs(16);
/// A device whose connection was lost gets its session back if it returns
/// within this time. Longer, and a microphone nobody thinks of any more
/// would go on. The session waits as long (session/shared.rs).
pub const RETURN_WITHIN: Duration = Duration::from_secs(60);
/// The longest name shown for a device, in characters.
const MAX_NAME: usize = 60;
/// What a sharing page sends is a few short fields.
const MAX_MESSAGE: usize = 16 << 10;

/// What is shared, or used, of a device.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct Parts {
    pub microphone: bool,
    pub speakers: bool,
    pub camera: bool,
}

impl Parts {
    pub(super) fn from(v: &Value) -> Parts {
        let on = |k: &str| v[k].as_bool().unwrap_or(false);
        Parts { microphone: on("microphone"), speakers: on("speakers"), camera: on("camera") }
    }

    /// Those in both.
    fn and(self, o: Parts) -> Parts {
        Parts { microphone: self.microphone && o.microphone, speakers: self.speakers && o.speakers, camera: self.camera && o.camera }
    }

    fn any(self) -> bool {
        self != Parts::default()
    }
}

struct Offer {
    conn: u64,
    name: String,
    parts: Parts,
    to_page: mpsc::Sender<Message>,
}

struct Use {
    session: String,
    parts: Parts,
    /// The device it was chosen on.
    by: String,
    /// When the sharing device's connection was lost.
    left: Option<Instant>,
}

/// Both by the sharing device's id.
#[derive(Default)]
struct State {
    offers: HashMap<String, Offer>,
    uses: HashMap<String, Use>,
}

impl State {
    /// Forget devices that didn't come back in time.
    fn expire(&mut self) {
        self.uses.retain(|_, u| u.left.is_none_or(|t| t.elapsed() < RETURN_WITHIN));
    }

    /// Tell the device's page who uses it, if anyone.
    fn tell(&self, dir: &std::path::Path, start_id: &str, id: &str) {
        let Some(offer) = self.offers.get(id) else { return };
        let msg = match self.uses.get(id) {
            Some(u) => json!({
                "t": "use", "id": id, "session": u.session, "name": session_name(dir, &u.session), "by": u.by,
                "microphone": u.parts.microphone, "speakers": u.parts.speakers, "camera": u.parts.camera, "server": start_id,
            }),
            None => json!({"t": "unused"}),
        };
        let _ = offer.to_page.send(web::text(msg.to_string()));
    }
}

pub struct Sharing {
    state: Mutex<State>,
    /// Which start of the server this is.
    start_id: String,
}

fn session_name(dir: &std::path::Path, id: &str) -> String {
    sessions::get(dir, id).map(|s| s.meta.name).unwrap_or_default()
}

impl Sharing {
    pub fn new(start_id: String) -> Sharing {
        Sharing { state: Mutex::default(), start_id }
    }

    /// What is offered, for the pages to choose from. `live`: the sessions
    /// there are (a device used by one that ended is free again).
    pub(super) fn list(&self, dir: &std::path::Path, live: &[String], me: &str) -> Value {
        let mut st = self.state.lock().unwrap();
        st.expire();
        let ended: Vec<String> = st.uses.iter().filter(|(_, u)| !live.contains(&u.session)).map(|(id, _)| id.clone()).collect();
        for id in ended {
            st.uses.remove(&id);
            st.tell(dir, &self.start_id, &id);
        }
        let mut list: Vec<(&String, &Offer)> = st.offers.iter().filter(|(_, o)| o.parts.any()).collect();
        list.sort_by(|a, b| (&a.1.name, a.0).cmp(&(&b.1.name, b.0)));
        list.into_iter()
            .map(|(id, o)| {
                let used = st.uses.get(id).map(|u| json!({"id": u.session, "name": session_name(dir, &u.session)}));
                json!({"id": id, "name": o.name, "this_device": id == me, "microphone": o.parts.microphone, "speakers": o.parts.speakers, "camera": o.parts.camera, "used_by": used})
            })
            .collect()
    }

    /// Use these parts of a device in a session (none: stop using it). One
    /// session uses a device at a time, and one device per session.
    pub(super) fn choose(&self, dir: &std::path::Path, id: &str, session: &str, parts: Parts, by: &str) -> Result<(), String> {
        let mut st = self.state.lock().unwrap();
        st.expire();
        if let Some(u) = st.uses.get(id).filter(|u| u.session != session) {
            return Err(format!("It’s being used by {}.", session_name(dir, &u.session)));
        }
        let offered = match st.offers.get(id) {
            Some(o) => o.parts,
            // Its connection was lost: what it goes on with if it returns.
            None => match st.uses.get(id) {
                Some(u) => u.parts,
                None if !parts.any() => return Ok(()),
                None => return Err("This device is no longer shared.".into()),
            },
        };
        let parts = parts.and(offered);
        if parts.any() {
            let others: Vec<String> = st.uses.iter().filter(|(d, u)| u.session == session && *d != id).map(|(d, _)| d.clone()).collect();
            for other in others {
                st.uses.remove(&other);
                st.tell(dir, &self.start_id, &other);
            }
            let left = st.uses.get(id).and_then(|u| u.left);
            st.uses.insert(id.into(), Use { session: session.into(), parts, by: by.into(), left });
        } else {
            st.uses.remove(id);
        }
        st.tell(dir, &self.start_id, id);
        Ok(())
    }

    /// Whether the session was given this device.
    pub(super) fn allows(&self, id: &str, session: &str) -> bool {
        self.state.lock().unwrap().uses.get(id).is_some_and(|u| u.session == session)
    }

    /// The session it was used by is gone.
    pub(super) fn release(&self, dir: &std::path::Path, id: &str) {
        let mut st = self.state.lock().unwrap();
        st.uses.remove(id);
        st.tell(dir, &self.start_id, id);
    }

    /// What a sharing page says. False: it's done.
    fn heard(&self, dir: &std::path::Path, id: &str, conn: u64, v: &Value, to_page: &mpsc::Sender<Message>) -> bool {
        let mut st = self.state.lock().unwrap();
        match v["t"].as_str() {
            Some("offer") => {
                let parts = Parts::from(v);
                let name: String = v["name"].as_str().unwrap_or_default().trim().chars().filter(|c| !c.is_control()).take(MAX_NAME).collect();
                let name = if name.is_empty() { "Another device".into() } else { name };
                let offer = Offer { conn, name, parts, to_page: to_page.clone() };
                if let Some(old) = st.offers.insert(id.into(), offer).filter(|o| o.conn != conn) {
                    let _ = old.to_page.send(web::text(json!({"t": "replaced"}).to_string()));
                }
                st.expire();
                // The server started again meanwhile and knows nothing of
                // the session that used it, but its page does. (From this
                // start, what the server knows counts.)
                let before = &v["using"];
                if before["server"].as_str().is_some_and(|s| s != self.start_id)
                    && let Some(session) = before["session"].as_str().filter(|s| sessions::get(dir, s).is_some()) {
                    let by = before["by"].as_str().unwrap_or_default().to_string();
                    st.uses.entry(id.into()).or_insert_with(|| Use { session: session.into(), parts: Parts::from(before), by, left: None });
                }
                if let Some(u) = st.uses.get_mut(id) {
                    u.left = None;
                    u.parts = u.parts.and(parts);
                    if !u.parts.any() {
                        st.uses.remove(id);
                    }
                }
                st.tell(dir, &self.start_id, id);
                true
            }
            Some("bye") => {
                if st.offers.get(id).is_some_and(|o| o.conn == conn) {
                    st.uses.remove(id);
                }
                false
            }
            _ => true,
        }
    }

    fn closed(&self, id: &str, conn: u64) {
        let mut st = self.state.lock().unwrap();
        // (Another tab of the device may have taken over.)
        if st.offers.get(id).is_some_and(|o| o.conn == conn) {
            st.offers.remove(id);
            if let Some(u) = st.uses.get_mut(id) {
                u.left = Some(Instant::now());
            }
        }
    }
}

/// A page that shares its device: hold its WebSocket until it ends.
pub(super) fn serve(server: &Server, mut stream: Conn, req: &Req, device: &crate::login::access::Device) -> Result<(), Box<dyn std::error::Error>> {
    if !web::origin_ok(req.header("origin"), req.header("host")) {
        tracing::warn!("rejected websocket from origin {:?}", req.header("origin"));
        consume(&mut stream, req.head_len)?;
        return respond(&mut stream, "403 Forbidden", "text/plain", b"bad origin", &[]);
    }
    stream.set_read_timeout(Some(SILENCE))?;
    stream.set_nodelay();
    let conn = proxy::next_conn();
    // Cut off with the device's others when it's logged out.
    server.conns.lock().unwrap().entry(device.id.clone()).or_default().push((conn, stream.try_clone()?));
    let done = hold(server, stream, conn, &device.id);
    server.sharing.closed(&device.id, conn);
    proxy::forget_conn(server, &device.id, conn);
    done
}

fn hold(server: &Server, stream: Conn, conn: u64, id: &str) -> Result<(), Box<dyn std::error::Error>> {
    let write_half = stream.try_clone()?;
    let config = WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE)).max_frame_size(Some(MAX_MESSAGE));
    let mut reader = tungstenite::accept_with_config(stream, Some(config)).map_err(|e| e.to_string())?;
    let mut writer = WebSocket::from_raw_socket(write_half, Role::Server, None);
    let (tx, rx) = mpsc::channel::<Message>();
    let writing = thread::spawn(move || {
        loop {
            let msg = match rx.recv_timeout(PING_EVERY) {
                Ok(m) => m,
                Err(mpsc::RecvTimeoutError::Timeout) => web::text(json!({"t": "ping"}).to_string()),
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            };
            if writer.send(msg).is_err() {
                break;
            }
        }
        let _ = writer.close(None);
        let _ = writer.flush();
        let _ = writer.get_ref().shutdown(std::net::Shutdown::Both);
    });
    while let Ok(msg) = reader.read() {
        let Message::Text(t) = msg else { continue };
        let v: Value = serde_json::from_str(&t).unwrap_or_default();
        if !server.sharing.heard(&server.dir, id, conn, &v, &tx) {
            break;
        }
    }
    server.sharing.closed(id, conn);
    // (The offer had the other sender.)
    drop(tx);
    let _ = writing.join();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOTH: Parts = Parts { microphone: true, speakers: true, camera: false };
    const MIC: Parts = Parts { microphone: true, speakers: false, camera: false };

    /// A device offering both, and what its page hears.
    fn offering(s: &Sharing, id: &str, conn: u64) -> mpsc::Receiver<Message> {
        let (tx, rx) = mpsc::channel();
        offer(s, id, conn, &tx, BOTH);
        rx
    }

    fn offer(s: &Sharing, id: &str, conn: u64, tx: &mpsc::Sender<Message>, p: Parts) {
        s.heard(std::path::Path::new("/nowhere"), id, conn, &json!({"t": "offer", "name": " Laptop ", "microphone": p.microphone, "speakers": p.speakers}), tx);
    }

    fn last(rx: &mpsc::Receiver<Message>) -> Value {
        rx.try_iter().last().map(|m| serde_json::from_str(m.to_text().unwrap()).unwrap()).unwrap_or_default()
    }

    fn choose(s: &Sharing, id: &str, session: &str, p: Parts) -> Result<(), String> {
        s.choose(std::path::Path::new("/nowhere"), id, session, p, "Desktop")
    }

    #[test]
    fn one_session_at_a_time() {
        let s = Sharing::new("1".into());
        assert!(choose(&s, "a", "1", BOTH).is_err(), "nothing is offered yet");
        let rx = offering(&s, "a", 1);
        assert_eq!(last(&rx)["t"], "unused");
        choose(&s, "a", "1", MIC).unwrap();
        let told = last(&rx);
        assert_eq!((&told["session"], &told["microphone"], &told["speakers"]), (&json!("1"), &json!(true), &json!(false)));
        assert!(s.allows("a", "1") && !s.allows("a", "2"));
        assert!(choose(&s, "a", "2", BOTH).is_err(), "another session has it");
        choose(&s, "a", "1", Parts::default()).unwrap();
        assert_eq!(last(&rx)["t"], "unused");
        choose(&s, "a", "2", BOTH).unwrap();
    }

    #[test]
    fn a_session_uses_one_device() {
        let s = Sharing::new("1".into());
        let (a, _b) = (offering(&s, "a", 1), offering(&s, "b", 2));
        choose(&s, "a", "1", BOTH).unwrap();
        choose(&s, "b", "1", BOTH).unwrap();
        assert_eq!(last(&a)["t"], "unused");
    }

    #[test]
    fn a_lost_device_gets_its_session_back_but_one_that_stopped_does_not() {
        let s = Sharing::new("1".into());
        let _rx = offering(&s, "a", 1);
        choose(&s, "a", "1", BOTH).unwrap();
        s.closed("a", 1);
        let (tx, rx) = mpsc::channel();
        offer(&s, "a", 2, &tx, BOTH);
        assert_eq!(last(&rx)["t"], "use");
        // Long gone.
        s.closed("a", 2);
        s.state.lock().unwrap().uses.get_mut("a").unwrap().left = Instant::now().checked_sub(RETURN_WITHIN);
        offer(&s, "a", 3, &tx, BOTH);
        assert_eq!(last(&rx)["t"], "unused");
        // Stopped on purpose.
        choose(&s, "a", "1", BOTH).unwrap();
        s.heard(std::path::Path::new("/nowhere"), "a", 3, &json!({"t": "bye"}), &tx);
        s.closed("a", 3);
        offer(&s, "a", 4, &tx, BOTH);
        assert_eq!(last(&rx)["t"], "unused");
    }

    #[test]
    fn only_what_is_offered_is_used() {
        let s = Sharing::new("1".into());
        let (tx, rx) = mpsc::channel();
        offer(&s, "a", 1, &tx, MIC);
        choose(&s, "a", "1", BOTH).unwrap();
        assert_eq!(last(&rx)["speakers"], false);
        offer(&s, "a", 1, &tx, Parts { speakers: true, ..Default::default() });
        assert_eq!(last(&rx)["t"], "unused", "what was used isn't offered any more");
        assert!(!s.allows("a", "1"));
    }

    #[test]
    fn an_old_connection_closing_leaves_the_new_one() {
        let s = Sharing::new("1".into());
        let old = offering(&s, "a", 1);
        let _new = offering(&s, "a", 2);
        assert_eq!(last(&old)["t"], "replaced");
        s.closed("a", 1);
        choose(&s, "a", "1", BOTH).unwrap();
    }
}
