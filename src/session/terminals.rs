//! The colour scheme, in the session's terminals.
//!
//! Terminals change their colours when a program in them says so (OSC 4, 10,
//! 11, 12), so WebDE says it, in the programs' place: it writes to the
//! terminal's pty. That works with any terminal, while it's open, and none of
//! its settings files are touched; turned off, each goes back to its own
//! colours (OSC 104, 110, 111, 112).
//!
//! A terminal is an app with a window here that holds the other end of a pty.
//! New ones (a window, a tab) are noticed by the pty appearing in `/dev/pts`.
//! Terminals in a sandbox have ptys of their own, which can't be reached from
//! here: they keep their colours.

use std::collections::HashSet;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::time::Duration;

use smithay::reexports::calloop::generic::Generic;
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::calloop::{Interest, Mode, PostAction, RegistrationToken};

use crate::session::procs::windows_by_pid;
use crate::session::state::State;

const PTS: &str = "/dev/pts";

/// When a new pty is looked at: a terminal opens it a moment before the
/// program in it starts, and may show its window later still.
const LOOKS: [Duration; 6] = [
    Duration::from_millis(30), Duration::from_millis(100), Duration::from_millis(300),
    Duration::from_millis(700), Duration::from_millis(1500), Duration::from_millis(4000),
];

/// Which of the scheme's sixteen each of a terminal's first 22 colours is:
/// the usual order for base16 (as Stylix has it), the last six for programs
/// that know it.
const ANSI: [usize; 22] = [0, 8, 11, 10, 13, 14, 12, 5, 3, 8, 11, 10, 13, 14, 12, 7, 9, 15, 1, 2, 4, 6];
const BACKGROUND: usize = 0;
const TEXT: usize = 5;

#[derive(Default)]
pub struct Terminals {
    /// What's written to each: none while they're left alone.
    colors: Option<String>,
    /// The ptys that have it, by number.
    done: HashSet<u32>,
    watch: Option<RegistrationToken>,
}

/// The sixteen colours (`#rrggbb`) as what a terminal is told.
fn sequence(colors: &[String]) -> Option<String> {
    if colors.len() != 16 {
        return None;
    }
    let mut s = String::from("\x1b]4");
    for (i, base) in ANSI.iter().enumerate() {
        s.push_str(&format!(";{i};{}", colors[*base]));
    }
    s.push_str("\x1b\\");
    for (what, base) in [(10, TEXT), (11, BACKGROUND), (12, TEXT)] {
        s.push_str(&format!("\x1b]{what};{}\x1b\\", colors[base]));
    }
    Some(s)
}

/// Back to the terminal's own.
fn undo() -> String {
    let all: String = (0..ANSI.len()).map(|i| format!(";{i}")).collect();
    format!("\x1b]104{all}\x1b\\\x1b]110\x1b\\\x1b]111\x1b\\\x1b]112\x1b\\")
}

fn write(pty: u32, text: &str) {
    // (Not waiting: one that's stopped, Ctrl+S, takes nothing.)
    let file = std::fs::OpenOptions::new().write(true).custom_flags(libc::O_NOCTTY | libc::O_NONBLOCK).open(format!("{PTS}/{pty}"));
    if let Err(e) = file.and_then(|mut f| f.write_all(text.as_bytes())) {
        tracing::debug!("terminal {pty}: its colours can't be set: {e}");
    }
}

/// The ptys a process holds the terminal's end of. Only the system's: one in
/// a sandbox has the same numbers for others.
fn held_by(pid: i32) -> Vec<u32> {
    let ours: Vec<u64> = ["/dev/ptmx", "/dev/pts/ptmx"].iter().filter_map(|p| std::fs::metadata(p).ok()).map(|m| m.dev()).collect();
    let Ok(dir) = std::fs::read_dir(format!("/proc/{pid}/fd")) else { return Vec::new() };
    dir.flatten()
        .filter(|e| std::fs::read_link(e.path()).is_ok_and(|l| l.ends_with("ptmx")) && std::fs::metadata(e.path()).is_ok_and(|m| ours.contains(&m.dev())))
        .filter_map(|e| {
            let info = std::fs::read_to_string(format!("/proc/{pid}/fdinfo/{}", e.file_name().to_str()?)).ok()?;
            info.lines().find_map(|l| l.strip_prefix("tty-index:")?.trim().parse().ok())
        })
        .collect()
}

/// The ptys programs run in, by number.
fn in_use() -> HashSet<u32> {
    let mut found = HashSet::new();
    for e in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
        if !e.file_name().as_encoded_bytes().iter().all(u8::is_ascii_digit) {
            continue;
        }
        let Ok(stat) = std::fs::read_to_string(e.path().join("stat")) else { continue };
        // After "pid (comm)": state, ppid, pgrp, session, tty_nr.
        let Some(tty) = stat.rsplit(')').next().and_then(|r| r.split_whitespace().nth(4)?.parse::<i32>().ok()) else { continue };
        found.extend(pty_of(tty as u32));
    }
    found
}

/// A pty's number from its device's, as /proc has it; none for other ttys.
fn pty_of(device: u32) -> Option<u32> {
    // The majors ptys have, 256 each.
    const FIRST: u32 = 136;
    const LAST: u32 = 143;
    let (major, minor) = ((device >> 8) & 0xfff, (device & 0xff) | ((device >> 12) & 0xfff00));
    (FIRST..=LAST).contains(&major).then(|| (major - FIRST) * 256 + minor)
}

/// Colour the terminals that aren't yet. True: some may still come.
fn look(state: &mut State) -> bool {
    let Some(colors) = state.terminals.colors.clone() else { return false };
    let mut new: Vec<u32> = windows_by_pid(state).into_keys().flat_map(held_by).collect();
    new.retain(|p| !state.terminals.done.contains(p));
    if new.is_empty() {
        return true;
    }
    // Only once something runs in it: were WebDE the first to open it and
    // close it again, the terminal would think its program had ended.
    let used = in_use();
    for pty in new.into_iter().filter(|p| used.contains(p)) {
        write(pty, &colors);
        state.terminals.done.insert(pty);
    }
    true
}

/// Look for new terminals, a few times over the next seconds.
pub fn look_soon(state: &mut State) {
    if state.terminals.colors.is_none() {
        return;
    }
    let mut at = 0;
    let _ = state.loop_handle.insert_source(Timer::from_duration(LOOKS[0]), move |_, _, state| {
        at += 1;
        match LOOKS.get(at) {
            Some(next) if look(state) => TimeoutAction::ToDuration(*next - LOOKS[at - 1]),
            _ => TimeoutAction::Drop,
        }
    });
}

/// Tell of new ptys.
fn watch(state: &mut State) -> std::io::Result<RegistrationToken> {
    // SAFETY: plain system calls; the descriptor is checked, then owned.
    let mut file = unsafe {
        let fd = libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC);
        if fd < 0 {
            return Err(std::io::Error::last_os_error());
        }
        std::fs::File::from_raw_fd(fd)
    };
    let path = std::ffi::CString::new(PTS).expect("no zero in it");
    // SAFETY: a valid descriptor and string.
    if unsafe { libc::inotify_add_watch(file.as_raw_fd(), path.as_ptr(), libc::IN_CREATE) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let events = Generic::new(file.try_clone()?, Interest::READ, Mode::Level);
    state.loop_handle.insert_source(events, move |_, _, state| {
        let mut buf = [0u8; 4096];
        while let Ok(n) = file.read(&mut buf) {
            if n == 0 {
                break;
            }
            // (A number used before is another terminal's now.)
            for pty in created(&buf[..n]) {
                state.terminals.done.remove(&pty);
            }
        }
        look_soon(state);
        Ok(PostAction::Continue)
    }).map_err(|e| std::io::Error::other(e.to_string()))
}

/// The numbers in inotify's events: each a header of 16 bytes that ends with
/// the length of the name after it.
fn created(mut buf: &[u8]) -> Vec<u32> {
    const HEADER: usize = size_of::<libc::inotify_event>();
    let mut found = Vec::new();
    while buf.len() >= HEADER {
        let len = u32::from_ne_bytes(buf[HEADER - 4..HEADER].try_into().expect("four bytes")) as usize;
        let Some(name) = buf.get(HEADER..HEADER + len) else { break };
        let name = name.split(|&b| b == 0).next().unwrap_or_default();
        found.extend(std::str::from_utf8(name).ok().and_then(|n| n.parse::<u32>().ok()));
        buf = &buf[HEADER + len..];
    }
    found
}

/// Terminals get these sixteen colours from now on; none: their own.
pub fn set(state: &mut State, colors: Option<&[String]>) {
    let next = colors.and_then(sequence);
    if next == state.terminals.colors {
        return;
    }
    let before = std::mem::take(&mut state.terminals.done);
    state.terminals.colors = next;
    if state.terminals.colors.is_none() {
        if let Some(token) = state.terminals.watch.take() {
            state.loop_handle.remove(token);
        }
        let held: HashSet<u32> = windows_by_pid(state).into_keys().flat_map(held_by).collect();
        for pty in before.intersection(&held) {
            write(*pty, &undo());
        }
        return;
    }
    if state.terminals.watch.is_none() {
        match watch(state) {
            Ok(token) => state.terminals.watch = Some(token),
            Err(e) => tracing::warn!("new terminals won't get the colour scheme: {e}"),
        }
    }
    look(state);
    look_soon(state);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_terminal_is_told() {
        let colors: Vec<String> = (0..16).map(|i| format!("#{i:06x}")).collect();
        let s = sequence(&colors).unwrap();
        assert!(s.starts_with("\x1b]4;0;#000000;1;#000008;2;#00000b;"), "{s:?}");
        assert!(s.ends_with("\x1b]10;#000005\x1b\\\x1b]11;#000000\x1b\\\x1b]12;#000005\x1b\\"), "{s:?}");
        assert_eq!(sequence(&colors[1..]), None);
    }

    #[test]
    fn a_ptys_number_from_its_device() {
        // (makedev: 136, 3; 137, 1; the console's tty 4, 1; none.)
        for (device, pty) in [(136 << 8 | 3, Some(3)), (137 << 8 | 1, Some(257)), (4 << 8 | 1, None), (0, None)] {
            assert_eq!(pty_of(device), pty, "{device}");
        }
    }

    #[test]
    fn new_ptys_in_inotifys_events() {
        let event = |name: &str| {
            let mut e = vec![0u8; 12];
            e.extend(16u32.to_ne_bytes());
            e.extend(name.bytes().chain(std::iter::repeat(0)).take(16));
            e
        };
        assert_eq!(created(&[event("3"), event("ptmx"), event("12")].concat()), [3, 12]);
        assert_eq!(created(&event("3")[..20]), Vec::<u32>::new(), "cut off");
    }
}
