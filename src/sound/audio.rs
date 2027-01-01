//! Audio: apps play into a virtual sink whose output is streamed to the
//! browser; the browser's microphone feeds a virtual source.
//!
//! Uses the PulseAudio protocol (`pactl`, `parec`, `pacat`), which both
//! PulseAudio and PipeWire (pipewire-pulse) speak. Per WebDE instance:
//! - a null sink "WebDE (<socket>)"; apps launched from WebDE are pointed at
//!   it (`PULSE_SINK`), and its monitor is recorded in
//!   10 ms chunks of 48 kHz stereo s16le and sent to the browser as Opus
//!   (`opus.rs`), or as that PCM where the browser can't decode Opus or
//!   chose uncompressed sound;
//! - a null sink for the microphone plus a remap source on its monitor, so
//!   apps see a normal input device (`PULSE_SOURCE`); what comes from the
//!   browser, Opus or PCM, is played into that sink.
//!
//! The modules are unloaded when WebDE exits. A crashed session can't do
//! that, so at startup a session removes leftovers: those with its own
//! socket name, and those of any WebDE session whose socket is gone.

use std::io::{Read, Write};
use std::os::fd::AsFd;
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{SyncSender, TrySendError, sync_channel};

use smithay::reexports::calloop::channel::{self, Channel, Sender};

pub const RATE: u32 = 48_000;
/// 10 ms of stereo s16le.
const CHUNK: usize = (RATE as usize / 100) * 2 * 2;
/// Silent chunks still encoded after sound stops (Opus), so the browser's
/// decoder plays out what it holds back, and both sides go quiet together.
const QUIET_TAIL: u32 = 10;
/// Opus couldn't be used here (no libopus): PCM from then on.
static OPUS_BROKEN: AtomicBool = AtomicBool::new(false);

pub struct Audio {
    pub sink: String,
    mic_sink: String,
    pub mic_source: String,
    modules: Vec<u32>,
    capture: Option<Child>,
    /// pacat playing into the mic sink, fed by a writer thread (so a stalled
    /// sound server can't block the compositor).
    mic: Option<(Child, SyncSender<Vec<u8>>)>,
    /// For a microphone that comes as Opus.
    mic_opus: Option<crate::sound::opus::Decoder>,
    /// Messages for the browser (`u8 4 | PCM` or `u8 8 | flags | Opus`).
    tx: Sender<Vec<u8>>,
    /// Opus's bitrate in kbit/s for the browser, 0 for PCM: set by the
    /// session, read by the capture thread at each chunk.
    opus_kbps: Arc<AtomicU32>,
}

/// Our own streams (the capture, the microphone feed) stay on the device
/// they name. Otherwise PipeWire may link them elsewhere, or move them when
/// the device goes: the capture would then record the host's speakers (and
/// send what plays on this computer to the browser), and the microphone
/// would play into them.
const PINNED: [&str; 3] = ["--property=node.dont-fallback=true", "--property=node.dont-reconnect=true", "--property=node.dont-move=true"];

/// PipeWire: recording a device doesn't keep it running. While no app plays,
/// nothing wakes up for it, and sound after that still comes from its first
/// sample on. (Started only when an app plays, the recording would miss the
/// beginning.) What's left of a sound at its end, less than 10 ms, can stay in
/// PipeWire until the next one. PulseAudio doesn't know it, and records the
/// silence.
const PASSIVE: &str = "--property=node.passive=true";

/// With nothing recorded for this long, no app plays. (Chunks come every 10 ms,
/// or a little late.)
const STOPPED_AFTER_MS: i64 = 100;

fn pactl(args: &[&str]) -> Option<String> {
    let out = Command::new("pactl").args(args).stderr(Stdio::null()).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// End the helper if the session dies, even by a crash (Drop can't run
/// then). Spawn it from a thread that lives as long as the helper should:
/// the signal comes when the spawning thread ends.
pub fn dies_with_session(cmd: &mut Command) -> &mut Command {
    use std::os::unix::process::CommandExt;
    // SAFETY: prctl is async-signal-safe.
    unsafe {
        cmd.pre_exec(|| {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
            Ok(())
        })
    }
}

/// The socket name in a WebDE module argument ("sink_name=webde_wayland_4_mic"
/// → "wayland-4"), if it is one.
fn module_socket(args: &str) -> Option<String> {
    let rest = &args[args.find("=webde_wayland_")? + "=webde_wayland_".len()..];
    let n: String = rest.chars().take_while(char::is_ascii_digit).collect();
    (!n.is_empty()).then(|| format!("wayland-{n}"))
}

/// Whether a compositor still listens on this Wayland socket.
fn socket_alive(name: &str) -> bool {
    let Some(dir) = std::env::var_os("XDG_RUNTIME_DIR") else { return true };
    std::os::unix::net::UnixStream::connect(std::path::Path::new(&dir).join(name)).is_ok()
}

/// Waits until no other session is setting up its devices; held until the
/// file is dropped. Without it (no runtime folder) they're set up anyway.
fn devices_lock() -> Option<std::fs::File> {
    let dir = std::env::var_os("XDG_RUNTIME_DIR")?;
    let file = std::fs::File::create(std::path::Path::new(&dir).join("webde-audio.lock")).ok()?;
    file.lock().ok()?;
    Some(file)
}

fn load_module(args: &[&str]) -> Option<u32> {
    let mut a = vec!["load-module"];
    a.extend_from_slice(args);
    let id = pactl(&a)?.parse().ok();
    if id.is_none() {
        tracing::warn!("audio: pactl load-module {} failed", args[0]);
    }
    id
}

impl Audio {
    /// Create the virtual devices. Returns `None` (audio disabled) if no
    /// PulseAudio-compatible server or tools are available. Sound
    /// captured from the sink arrives on the returned channel as messages
    /// for the browser.
    pub fn new(tag: &str) -> Option<(Audio, Channel<Vec<u8>>)> {
        let Some(default_sink) = pactl(&["get-default-sink"]) else {
            tracing::warn!("audio disabled: `pactl` not found or no PulseAudio/PipeWire server");
            return None;
        };
        let default_source = pactl(&["get-default-source"]);
        let tag: String = tag.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
        let sink = format!("webde_{tag}");
        let mic_sink = format!("webde_{tag}_mic_in");
        let mic_source = format!("webde_{tag}_mic");

        // One session at a time: the sound server gives a removed module's
        // number to the next one, so what's a leftover here could be another
        // starting session's new device by the time it's removed. (Let go
        // when this returns.)
        let _one_at_a_time = devices_lock();

        // Sessions that crashed: an earlier one with the same socket name,
        // and any whose socket nobody listens on any more.
        if let Some(list) = pactl(&["list", "short", "modules"]) {
            let mut alive = std::collections::HashMap::new();
            for line in list.lines() {
                let mut cols = line.split('\t');
                let (Some(id), _, Some(args)) = (cols.next(), cols.next(), cols.next()) else { continue };
                let ours = args.contains(&format!("={sink} ")) || args.ends_with(&format!("={sink}"))
                    || args.contains(&format!("={mic_sink}")) || args.contains(&format!("={mic_source}"));
                let orphan = module_socket(args).is_some_and(|sock| !*alive.entry(sock.clone()).or_insert_with(|| socket_alive(&sock)));
                if ours || orphan {
                    tracing::info!("audio: removing leftover module {id} ({args})");
                    let _ = pactl(&["unload-module", id]);
                }
            }
        }

        let mut modules = Vec::new();
        let null_sink = |name: &str, desc: &str, channels: u32| {
            load_module(&[
                "module-null-sink",
                &format!("sink_name={name}"),
                &format!("rate={RATE}"),
                &format!("channels={channels}"),
                &format!("sink_properties=device.description=\"{desc}\""),
            ])
        };
        let label = tag.replace('_', "-");
        modules.extend(null_sink(&sink, &format!("WebDE ({label})"), 2));
        modules.extend(null_sink(&mic_sink, &format!("WebDE microphone feed ({label})"), 1));
        modules.extend(load_module(&[
            "module-remap-source",
            &format!("master={mic_sink}.monitor"),
            &format!("source_name={mic_source}"),
            &format!("source_properties=device.description=\"WebDE microphone ({label})\""),
        ]));
        let (tx, rx) = channel::channel();
        let audio = Audio { sink, mic_sink, mic_source, modules, capture: None, mic: None, mic_opus: None, tx, opus_kbps: Arc::new(AtomicU32::new(0)) };
        if audio.modules.len() < 3 {
            tracing::warn!("audio disabled: couldn't create the virtual devices");
            return None; // Drop unloads what was created
        }
        // New devices must not take over the host's own audio: its
        // speakers, and its microphone (host apps would record ours).
        if pactl(&["get-default-sink"]).as_deref() != Some(default_sink.as_str()) {
            let _ = pactl(&["set-default-sink", &default_sink]);
        }
        if let Some(src) = default_source.filter(|s| !s.starts_with("webde_"))
            && pactl(&["get-default-source"]).as_deref() != Some(src.as_str()) {
            let _ = pactl(&["set-default-source", &src]);
        }
        // They start unmuted. The sound server may remember a mute from
        // another session (WirePlumber keys it by the device's name or
        // description, which sessions share), and apply it now or a moment
        // later: a microphone muted once would stay silent in every new
        // session.
        let (sink, mic_sink, mic_source) = (audio.sink.clone(), audio.mic_sink.clone(), audio.mic_source.clone());
        std::thread::spawn(move || {
            for _ in 0..2 {
                let _ = pactl(&["set-sink-mute", &sink, "0"]);
                let _ = pactl(&["set-sink-mute", &mic_sink, "0"]);
                let _ = pactl(&["set-source-mute", &mic_source, "0"]);
                std::thread::sleep(std::time::Duration::from_secs(1));
            }
        });
        tracing::info!("audio: apps play to sink {}, record from {}", audio.sink, audio.mic_source);
        Some((audio, rx))
    }

    /// Environment for launched apps.
    pub fn env(&self) -> [(&'static str, &str); 2] {
        [
            ("PULSE_SINK", &self.sink),
            ("PULSE_SOURCE", &self.mic_source),
            // (Apps using PipeWire directly, such as mpv and SDL3, are moved
            // to them by mixer.rs. PipeWire's own variable, PIPEWIRE_NODE,
            // would do it for sound, but misdirects video as well: apps found
            // neither a shared screen nor the camera that was chosen.)
        ]
    }

    /// Start streaming the sink to the browser (idempotent).
    pub fn start_capture(&mut self) {
        if self.capture.as_mut().is_some_and(|c| c.try_wait().ok().flatten().is_none()) {
            return;
        }
        let child = dies_with_session(&mut Command::new("parec"))
            .args([
                &format!("--device={}.monitor", self.sink),
                "--raw",
                "--format=s16le",
                &format!("--rate={RATE}"),
                "--channels=2",
                "--latency-msec=10",
                "--client-name=WebDE",
                PINNED[0], PINNED[1], PINNED[2], PASSIVE,
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn();
        let mut child = match child {
            Ok(c) => c,
            Err(e) => return tracing::warn!("audio: can't run parec: {e}"),
        };
        let out = child.stdout.take().unwrap();
        let tx = self.tx.clone();
        let opus_kbps = self.opus_kbps.clone();
        std::thread::spawn(move || {
            let mut chunks = Chunks::default();
            in_chunks(out, |pcm| {
                let msgs = chunks.next(pcm, opus_kbps.load(Ordering::Relaxed));
                if msgs.into_iter().any(|m| tx.send(m).is_err()) { After::Stop } else if chunks.quiet > QUIET_TAIL { After::Quiet } else { After::Sound }
            });
        });
        tracing::debug!("audio: capture started");
        self.capture = Some(child);
    }

    /// Send Opus at this bitrate (kbit/s), or PCM (None). Applies from the
    /// next chunk.
    pub fn set_opus(&self, kbps: Option<u32>) {
        self.opus_kbps.store(kbps.unwrap_or(0), Ordering::Relaxed);
    }

    pub fn stop_capture(&mut self) {
        if let Some(mut c) = self.capture.take() {
            let _ = c.kill();
            let _ = c.wait();
            tracing::debug!("audio: capture stopped");
        }
    }

    /// Sound of the microphone, a message from the browser: `u8 2 | s16le mono
    /// 48 kHz` or `u8 7 | u8 flags | Opus packet` (flags: 1 = a new stream).
    pub fn mic_message(&mut self, msg: &[u8]) {
        match msg {
            [2, pcm @ ..] => self.mic_data(pcm),
            [7, flags, packet @ ..] => {
                if flags & 1 != 0 {
                    self.mic_opus = None;
                }
                if self.mic_opus.is_none() {
                    match crate::sound::opus::Decoder::new() {
                        Ok(d) => self.mic_opus = Some(d),
                        Err(e) => return tracing::warn!("audio: can't decode the microphone: {e}"),
                    }
                }
                match self.mic_opus.as_mut().unwrap().decode(packet) {
                    Ok(pcm) if !pcm.is_empty() => self.mic_data(&pcm),
                    Ok(_) => {}
                    Err(e) => tracing::debug!("audio: the microphone's Opus: {e}"),
                }
            }
            _ => {}
        }
    }

    fn mic_data(&mut self, pcm: &[u8]) {
        if self.mic.as_mut().is_none_or(|(c, _)| c.try_wait().ok().flatten().is_some()) {
            let child = dies_with_session(&mut Command::new("pacat"))
                .args([
                    "--playback",
                    &format!("--device={}", self.mic_sink),
                    "--raw",
                    "--format=s16le",
                    &format!("--rate={RATE}"),
                    "--channels=1",
                    "--latency-msec=20",
                    "--client-name=WebDE microphone",
                    PINNED[0], PINNED[1], PINNED[2],
                ])
                .stdin(Stdio::piped())
                .stderr(Stdio::null())
                .spawn();
            match child {
                Ok(mut c) => {
                    let mut stdin = c.stdin.take().unwrap();
                    // ~200 ms of backlog at most; beyond that, drop audio.
                    let (tx, rx) = sync_channel::<Vec<u8>>(10);
                    std::thread::spawn(move || {
                        while let Ok(pcm) = rx.recv() {
                            if stdin.write_all(&pcm).is_err() {
                                break;
                            }
                        }
                    });
                    self.mic = Some((c, tx));
                }
                Err(e) => return tracing::warn!("audio: can't run pacat: {e}"),
            }
        }
        if let Some((_, tx)) = self.mic.as_ref()
            && let Err(TrySendError::Disconnected(_)) = tx.try_send(pcm.to_vec()) {
            self.mic_stop();
        }
    }

    pub fn mic_stop(&mut self) {
        self.mic_opus = None;
        if let Some((mut c, tx)) = self.mic.take() {
            drop(tx);
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

/// What became of a chunk.
enum After {
    Sound,
    /// It and those before were silent for long enough.
    Quiet,
    Stop,
}

/// Recorded sound in chunks, until it ends. It may pause after any sample (see
/// `PASSIVE`): silence follows then, until `take` says it's quiet, so nothing of
/// the sound is left waiting for the next one.
fn in_chunks(mut from: impl Read + AsFd, mut take: impl FnMut(&[u8]) -> After) {
    use smithay::reexports::rustix::event::{PollFd, PollFlags, poll};
    let mut buf = vec![0u8; CHUNK];
    let (mut filled, mut quiet) = (0, true);
    loop {
        // (Whole samples only: the rest of one is about to come.)
        if (!quiet || filled > 0) && filled % 4 == 0 {
            let wait = smithay::reexports::rustix::time::Timespec { tv_sec: 0, tv_nsec: STOPPED_AFTER_MS * 1_000_000 };
            if let Ok(0) = poll(&mut [PollFd::new(&from, PollFlags::IN)], Some(&wait)) {
                while !quiet || filled > 0 {
                    buf[filled..].fill(0);
                    filled = 0;
                    match take(&buf) {
                        After::Stop => return,
                        after => quiet = matches!(after, After::Quiet),
                    }
                }
            }
        }
        match from.read(&mut buf[filled..]) {
            Ok(0) => return,
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return,
        }
        if filled == CHUNK {
            filled = 0;
            match take(&buf) {
                After::Stop => return,
                after => quiet = matches!(after, After::Quiet),
            }
        }
    }
}

/// Captured chunks into messages for the browser, as PCM or Opus.
struct Chunks {
    opus: Option<crate::sound::opus::Encoder>,
    /// The next Opus packet starts a new stream (a new encoder): the
    /// browser starts a new decoder for it.
    fresh: bool,
    /// Silent chunks in a row.
    quiet: u32,
}

impl Default for Chunks {
    fn default() -> Self {
        // As after a silence: nothing is sent until there's sound.
        Chunks { opus: None, fresh: true, quiet: QUIET_TAIL }
    }
}

impl Chunks {
    /// The messages for one chunk (none for silence). `kbps`: Opus's
    /// bitrate, 0 for PCM.
    fn next(&mut self, pcm: &[u8], kbps: u32) -> Vec<Vec<u8>> {
        let silent = pcm.iter().all(|&b| b == 0);
        self.quiet = if silent { self.quiet.saturating_add(1) } else { 0 };
        if kbps == 0 || OPUS_BROKEN.load(Ordering::Relaxed) {
            self.opus = None;
            // A null sink's monitor produces silence nonstop; don't send it.
            if silent {
                return Vec::new();
            }
            let mut msg = Vec::with_capacity(pcm.len() + 1);
            msg.push(4u8);
            msg.extend_from_slice(pcm);
            return vec![msg];
        }
        // Encoded through a short tail of silence, then nothing: encoder
        // and decoder both last saw silence, so sound later carries on
        // from there cleanly.
        if self.quiet > QUIET_TAIL {
            return Vec::new();
        }
        if self.opus.as_ref().is_none_or(|e| e.kbps != kbps) {
            match crate::sound::opus::Encoder::new(kbps) {
                Ok(e) => {
                    self.opus = Some(e);
                    self.fresh = true;
                }
                Err(e) => {
                    tracing::warn!("audio: can't encode Opus ({e}); sending uncompressed sound");
                    OPUS_BROKEN.store(true, Ordering::Relaxed);
                    return self.next(pcm, 0);
                }
            }
        }
        let packets = match self.opus.as_mut().unwrap().encode(pcm) {
            Ok(p) => p,
            Err(e) => {
                tracing::warn!("audio: Opus: {e}");
                self.opus = None;
                return Vec::new();
            }
        };
        packets.into_iter().map(|p| {
            let mut msg = Vec::with_capacity(p.len() + 2);
            msg.push(8u8);
            msg.push(u8::from(std::mem::take(&mut self.fresh)));
            msg.extend_from_slice(&p);
            msg
        }).collect()
    }
}

impl Audio {
    /// The devices are gone (the sound server restarted): don't unload
    /// their modules on drop, as their numbers may now be someone else's.
    pub fn forget_devices(&mut self) {
        self.modules.clear();
    }
}

impl Drop for Audio {
    fn drop(&mut self) {
        self.stop_capture();
        self.mic_stop();
        for id in self.modules.iter().rev() {
            let _ = pactl(&["unload-module", &id.to_string()]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(n: usize) -> Vec<u8> {
        (0..CHUNK / 4).flat_map(|i| {
            let v = (((n * CHUNK / 4 + i) as f64 / RATE as f64 * 440.0 * std::f64::consts::TAU).sin() * 8000.0) as i16;
            [v.to_le_bytes(), v.to_le_bytes()].concat()
        }).collect()
    }

    #[test]
    fn sound_that_stops_midway_is_played_to_its_end() {
        let (reader, mut writer) = std::os::unix::net::UnixStream::pair().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let thread = std::thread::spawn(move || {
            let mut silent = 0;
            in_chunks(reader, |pcm| {
                silent = if pcm.iter().all(|b| *b == 0) { silent + 1 } else { 0 };
                tx.send(pcm.to_vec()).unwrap();
                if silent > QUIET_TAIL { After::Quiet } else { After::Sound }
            });
        });
        // A chunk and a half, twice: each comes whole, then its silence, then nothing.
        let sound = vec![7; CHUNK + CHUNK / 2];
        for _ in 0..2 {
            writer.write_all(&sound).unwrap();
            let got: Vec<u8> = (0..2 + QUIET_TAIL + 1).flat_map(|_| rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap()).collect();
            assert!(got[..sound.len()] == sound && got[sound.len()..].iter().all(|b| *b == 0));
            assert!(rx.recv_timeout(std::time::Duration::from_millis(300)).is_err(), "quiet");
        }
        drop(writer);
        thread.join().unwrap();
    }

    #[test]
    fn pcm_skips_silence() {
        let mut c = Chunks::default();
        assert!(c.next(&[0; CHUNK], 0).is_empty());
        let m = c.next(&tone(0), 0);
        assert_eq!((m.len(), m[0][0], m[0].len()), (1, 4, CHUNK + 1));
    }

    #[test]
    fn opus_starts_fresh_and_goes_quiet_after_a_tail() {
        let mut c = Chunks::default();
        // Silence before any sound: nothing.
        assert!(c.next(&[0; CHUNK], 96).is_empty());
        let first = c.next(&tone(0), 96);
        assert_eq!((first[0][0], first[0][1]), (8, 1), "the first packet starts a stream");
        let second = c.next(&tone(1), 96);
        assert_eq!((second[0][0], second[0][1]), (8, 0));
        assert!(second[0].len() < CHUNK / 4, "compressed: {} bytes", second[0].len());
        // Then silence: QUIET_TAIL chunks still sent, then none.
        let sent = (0..QUIET_TAIL + 5).filter(|_| !c.next(&[0; CHUNK], 96).is_empty()).count();
        assert_eq!(sent, QUIET_TAIL as usize);
        // Sound again: the same stream carries on.
        assert_eq!(c.next(&tone(2), 96)[0][1], 0);
        // Another bitrate: a new stream; PCM in between, and after it a new one too.
        assert_eq!(c.next(&tone(3), 48)[0][1], 1);
        assert_eq!(c.next(&tone(4), 0)[0][0], 4);
        assert_eq!(c.next(&tone(5), 48)[0][1], 1);
    }
}
