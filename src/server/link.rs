//! How TCP fares on a tab's connection, for the log: what the system had to
//! send again, its round trip, and what waits to go out.
//!
//! A session sees its answers come late, but not why. Lost packets and data
//! queuing on a slow link look the same from there, and what helps differs:
//! only the first gets better with another way of streaming than TCP. The
//! system knows (`TCP_INFO`): lost packets are sent again, while a queue
//! makes the round trip longer with nothing sent again.
//!
//! At `debug` every second with data in it is logged; at `info` only the sum
//! once the tab is gone, which costs nothing before.

use std::net::TcpStream;
use std::os::fd::AsRawFd;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::Duration;

/// Looks a second. The round trip and the queues are what they are at that
/// moment, and a stall may last only a few hundred milliseconds.
const LOOKS: u32 = 4;
/// A second with less in it isn't logged (unless something was sent again):
/// a session at rest sends its statistics, some hundred bytes.
const BUSY: u64 = 16_000;

/// The system's counters for a connection, since it opened.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Counts {
    /// Bytes that arrived.
    arrived: u64,
    /// Packets with data sent, and those of them sent again.
    packets: u32,
    again: u32,
}

/// What a connection is like right now.
#[derive(Clone, Copy, Debug, Default)]
struct Look {
    counts: Counts,
    /// Round trips in µs: the usual lately, and the best.
    rtt: u32,
    best: u32,
    /// Packets on their way, and how many the system allows at once.
    on_the_way: u32,
    window: u32,
    /// Bytes the system hasn't sent yet.
    unsent: u32,
}

fn look(tcp: &TcpStream) -> std::io::Result<Look> {
    // SAFETY: a struct of plain numbers.
    let mut i: libc::tcp_info = unsafe { std::mem::zeroed() };
    let mut len = size_of::<libc::tcp_info>() as libc::socklen_t;
    // SAFETY: the system writes at most `len` bytes to a struct we own (an
    // older kernel fewer: the rest stays 0).
    let r = unsafe { libc::getsockopt(tcp.as_raw_fd(), libc::IPPROTO_TCP, libc::TCP_INFO, (&raw mut i).cast(), &raw mut len) };
    if r != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(Look {
        counts: Counts { arrived: i.tcpi_bytes_acked, packets: i.tcpi_data_segs_out, again: i.tcpi_total_retrans },
        rtt: i.tcpi_rtt,
        best: i.tcpi_min_rtt,
        on_the_way: i.tcpi_unacked,
        window: i.tcpi_snd_cwnd,
        unsent: i.tcpi_notsent_bytes,
    })
}

/// Linux's setting that takes a connection back to a slow start whenever it
/// paused for a moment (1, unless the system says otherwise).
pub const SLOW_START_AFTER_IDLE: &str = "/proc/sys/net/ipv4/tcp_slow_start_after_idle";

/// Say so once if the system slows down connections that paused. Nothing
/// WebDE could do for its own alone: there's no such option for a socket, and
/// little messages in between don't help (a connection that uses little is
/// slowed down just the same).
pub(super) fn check_system() {
    if std::fs::read_to_string(SLOW_START_AFTER_IDLE).is_ok_and(|s| s.trim() == "1") {
        tracing::info!(
            "this system slows connections down after every pause (net.ipv4.tcp_slow_start_after_idle = 1): \
             from afar, scrolling starts choppy (docs/guide/install.md, \"Smooth scrolling from afar\")"
        );
    }
}

impl Counts {
    fn since(self, before: Counts) -> Counts {
        Counts {
            arrived: self.arrived.saturating_sub(before.arrived),
            packets: self.packets.wrapping_sub(before.packets),
            again: self.again.wrapping_sub(before.again),
        }
    }
}

impl std::fmt::Display for Counts {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        let share = self.again as f64 * 100.0 / self.packets.max(1) as f64;
        write!(f, "{} kB arrived, {} of {} packets sent again ({share:.2}%)", self.arrived / 1000, self.again, self.packets)
    }
}

/// The worst of a second's looks.
fn worst(a: Look, b: Look) -> Look {
    Look {
        counts: b.counts,
        rtt: a.rtt.max(b.rtt),
        best: b.best,
        on_the_way: a.on_the_way.max(b.on_the_way),
        // (The least: a lost packet makes it smaller.)
        window: a.window.min(b.window),
        unsent: a.unsent.max(b.unsent),
    }
}

/// A second's line, if there's something to say.
fn line(counts: Counts, worst: Look) -> Option<String> {
    (counts.arrived >= BUSY || counts.again > 0).then(|| {
        format!(
            "{counts}; round trip up to {} ms (best {}), up to {} packets on the way (at least {} allowed), up to {} kB not sent yet",
            worst.rtt / 1000,
            worst.best / 1000,
            worst.on_the_way,
            worst.window,
            worst.unsent / 1000
        )
    })
}

/// Logs a tab's connection until it's dropped.
pub(super) struct Watch {
    tcp: TcpStream,
    name: String,
    /// Dropped with this: ends the thread that looks every second.
    _ends: Option<mpsc::Sender<()>>,
}

/// `tcp`: a tab's connection `conn` to a session. None if it can't be
/// watched, which only the log misses.
pub(super) fn watch(tcp: &TcpStream, session: &str, conn: u64) -> Option<Watch> {
    let name = format!("session {session}, connection {conn}");
    let mut watch = Watch { tcp: tcp.try_clone().ok()?, name: name.clone(), _ends: None };
    if tracing::enabled!(tracing::Level::DEBUG) {
        let tcp = tcp.try_clone().ok()?;
        let (tx, rx) = mpsc::channel();
        watch._ends = Some(tx);
        thread::spawn(move || {
            let Ok(mut before) = look(&tcp).map(|l| l.counts) else { return };
            loop {
                let mut second: Option<Look> = None;
                for _ in 0..LOOKS {
                    if rx.recv_timeout(Duration::from_secs(1) / LOOKS) != Err(RecvTimeoutError::Timeout) {
                        return;
                    }
                    let Ok(now) = look(&tcp) else { return };
                    second = Some(second.map_or(now, |s| worst(s, now)));
                }
                let Some(second) = second else { return };
                if let Some(line) = line(second.counts.since(before), second) {
                    tracing::debug!("{name}: {line}");
                }
                before = second.counts;
            }
        });
    }
    Some(watch)
}

impl Drop for Watch {
    fn drop(&mut self) {
        if let Ok(l) = look(&self.tcp) {
            tracing::info!("{} ended: {}; best round trip {} ms", self.name, l.counts, l.best / 1000);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn the_system_counts_what_arrived() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let mut from = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut to, _) = listener.accept().unwrap();
        let before = look(&from).unwrap().counts;
        from.write_all(&[7; 50_000]).unwrap();
        to.read_exact(&mut [0; 50_000]).unwrap();
        // (The answer to the last packet may take a moment.)
        let arrived = (0..200).any(|_| {
            thread::sleep(Duration::from_millis(10));
            look(&from).unwrap().counts.since(before).arrived == 50_000
        });
        assert!(arrived, "{:?}", look(&from));
        let l = look(&from).unwrap();
        assert!(l.counts.packets > 0 && l.window > 0 && l.rtt > 0, "{l:?}");
    }

    #[test]
    fn a_quiet_second_is_logged_only_if_something_was_sent_again() {
        let look = Look { rtt: 140_900, best: 40_000, on_the_way: 52, window: 60, unsent: 48_000, ..Look::default() };
        let counts = |arrived, again| Counts { arrived, packets: 400, again };
        assert_eq!(line(counts(300, 0), look), None);
        assert!(line(counts(300, 1), look).is_some());
        assert_eq!(
            line(counts(512_000, 3), look).unwrap(),
            "512 kB arrived, 3 of 400 packets sent again (0.75%); round trip up to 140 ms (best 40), \
             up to 52 packets on the way (at least 60 allowed), up to 48 kB not sent yet"
        );
    }
}
