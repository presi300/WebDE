//! The session's sound mixer: volume and mute of its sound output (the
//! WebDE sink) and microphone (the WebDE source), and of each app stream
//! playing into the one or recording from the other.
//!
//! A thread follows `pactl subscribe` and sends the page a `mixer`
//! message whenever something changes; the page's changes are applied with
//! `pactl` on the same thread, so the compositor never waits for the sound
//! server.

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value as Json, json};
use smithay::reexports::calloop::channel::Sender as LoopSender;

/// After the sound server goes away, wait this long before reconnecting.
const RECONNECT_AFTER: Duration = Duration::from_secs(2);
/// Changes come in bursts (a slider being dragged, a stream starting):
/// gather them until none comes for this long, then report once.
const BURST: Duration = Duration::from_millis(30);
/// A new stream that had to be moved is looked at again after this long, at
/// most this many times.
const LOOK_AGAIN: Duration = Duration::from_millis(300);
const LOOKS: u32 = 8;

/// What the page asks for.
#[derive(Debug, serde::Deserialize)]
pub struct Set {
    /// `sink`, `source` (the session's devices), `sink_input` (an app
    /// playing) or `source_output` (an app recording).
    pub target: String,
    #[serde(default)]
    pub id: Option<u32>,
    /// Percent (0–150).
    #[serde(default)]
    pub volume: Option<f64>,
    #[serde(default)]
    pub mute: Option<bool>,
}

pub enum Cmd {
    /// Send the current state again (a new page).
    Refresh,
    Set(Set),
    /// The sound server reported a change.
    Changed,
    /// A new app stream: `sink-input` (playing) or `source-output`
    /// (recording), by index.
    New(&'static str, u32),
}

pub struct Mixer {
    tx: Sender<Cmd>,
    subscribe: Arc<Mutex<Option<Child>>>,
}

fn pactl(args: &[&str]) -> Option<String> {
    let out = Command::new("pactl").args(args).stderr(Stdio::null()).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

fn list(kind: &str) -> Vec<Json> {
    pactl(&["-f", "json", "list", kind])
        .and_then(|s| serde_json::from_str::<Json>(&s).ok())
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
}

/// Average of the channels, in percent.
fn volume(v: &Json) -> f64 {
    let Some(chans) = v["volume"].as_object() else { return 100.0 };
    let vals: Vec<f64> = chans.values().filter_map(|c| c["value"].as_f64()).collect();
    if vals.is_empty() {
        return 100.0;
    }
    (vals.iter().sum::<f64>() / vals.len() as f64 / 65536.0 * 100.0).round()
}

fn device(list: &[Json], name: &str) -> Option<(u64, Json)> {
    let d = list.iter().find(|d| d["name"] == name)?;
    Some((d["index"].as_u64()?, json!({"volume": volume(d), "mute": d["mute"].as_bool().unwrap_or(false)})))
}

fn stream(s: &Json) -> Json {
    let p = &s["properties"];
    let text = |k: &str| p[k].as_str().filter(|v| !v.is_empty());
    let app = text("application.name").or(text("application.process.binary")).unwrap_or("App");
    json!({
        "id": s["index"],
        "name": app,
        "title": text("media.name").filter(|m| *m != app),
        "icon": text("application.icon_name").or(text("application.id")).or(text("application.process.binary")),
        "pid": text("application.process.id").and_then(|v| v.parse::<u32>().ok()),
        "volume": volume(s),
        "mute": s["mute"].as_bool().unwrap_or(false),
        "corked": s["corked"].as_bool().unwrap_or(false),
    })
}

fn snapshot(sink: &str, source: &str) -> Json {
    let sinks = list("sinks");
    let sources = list("sources");
    let out = device(&sinks, sink);
    let mic = device(&sources, source);
    let mut apps = Vec::new();
    if let Some((idx, _)) = &out {
        for s in list("sink-inputs") {
            if s["sink"].as_u64() == Some(*idx) {
                apps.push(stream(&s));
            }
        }
    }
    let mut recording = Vec::new();
    if let Some((idx, _)) = &mic {
        for s in list("source-outputs") {
            if s["source"].as_u64() == Some(*idx) {
                recording.push(stream(&s));
            }
        }
    }
    json!({
        "t": "mixer",
        "output": out.map(|o| o.1),
        "input": mic.map(|m| m.1),
        "apps": apps,
        "recording": recording,
    })
}

/// Apps of this session that name a device themselves (the server's
/// default: cpal, some games and players do) skip `PULSE_SINK`, so their
/// sound would come out of this machine's speakers instead of the
/// browser. Such a stream is moved to the session's device when it appears
/// (a later move by hand stays). Says whether to look again: the sound
/// server may still be connecting it, and refuse the move or undo it.
fn adopt(kind: &str, id: u32, sink: &str, source: &str) -> bool {
    let (list_kind, dev_key, ours, env_key) = match kind {
        "sink-input" => ("sink-inputs", "sink", sink, "PULSE_SINK"),
        _ => ("source-outputs", "source", source, "PULSE_SOURCE"),
    };
    let devices = list(if kind == "sink-input" { "sinks" } else { "sources" });
    let Some(our_index) = devices.iter().find(|d| d["name"] == ours).and_then(|d| d["index"].as_u64()) else { return true };
    let streams = list(list_kind);
    let Some(st) = streams.iter().find(|x| x["index"].as_u64() == Some(id as u64)) else { return false };
    if st[dev_key].as_u64() == Some(our_index) {
        return false;
    }
    let Some(pid) = pid_of(st) else { return true };
    // Ours if the app was started in this session (it inherited the
    // variable WebDE sets for it).
    let Ok(env) = std::fs::read(format!("/proc/{pid}/environ")) else { return false };
    let wanted = format!("{env_key}={ours}");
    if !env.split(|&b| b == 0).any(|v| v == wanted.as_bytes()) {
        return false;
    }
    let name = st["properties"]["application.name"].as_str().unwrap_or("an app");
    match pactl(&[&format!("move-{kind}"), &id.to_string(), ours]) {
        Some(_) => tracing::info!("mixer: {name} chose another device; moved its stream to {ours}"),
        None => tracing::warn!("mixer: moving {name}'s stream {id} to {ours} failed"),
    }
    true
}

/// The process a stream is of. One of an app that uses PipeWire directly
/// doesn't say; its client does.
fn pid_of(stream: &Json) -> Option<u32> {
    let pid = |of: &Json| of["properties"]["application.process.id"].as_str().and_then(|p| p.parse::<u32>().ok());
    let number = |v: &Json| v.as_u64().or_else(|| v.as_str()?.parse().ok());
    pid(stream).or_else(|| {
        let client = number(&stream["client"])?;
        list("clients").iter().find(|c| number(&c["index"]) == Some(client)).and_then(pid)
    })
}

fn apply(set: &Set, sink: &str, source: &str) {
    let (what, id) = match (set.target.as_str(), set.id) {
        ("sink", _) => ("sink", sink.to_string()),
        ("source", _) => ("source", source.to_string()),
        ("sink_input", Some(id)) => ("sink-input", id.to_string()),
        ("source_output", Some(id)) => ("source-output", id.to_string()),
        _ => return,
    };
    if let Some(v) = set.volume {
        let v = format!("{}%", v.clamp(0.0, 150.0).round());
        if pactl(&[&format!("set-{what}-volume"), &id, &v]).is_none() {
            tracing::warn!("mixer: setting the volume of {what} {id} to {v} failed");
        }
    }
    if let Some(m) = set.mute
        && pactl(&[&format!("set-{what}-mute"), &id, if m { "1" } else { "0" }]).is_none() {
        tracing::warn!("mixer: muting {what} {id} failed");
    }
}

impl Mixer {
    /// Follow the session's devices and their streams. `lost` hears when
    /// the session's sink is gone (the sound server restarted, or it was
    /// removed): see restart.rs.
    pub fn start(sink: String, source: String, out: LoopSender<Json>, lost: LoopSender<()>) -> Mixer {
        let (tx, rx) = mpsc::channel::<Cmd>();
        let subscribe = Arc::new(Mutex::new(None::<Child>));

        // Change notifications. Restarted if the sound server restarts.
        {
            let tx = tx.clone();
            let slot = subscribe.clone();
            std::thread::spawn(move || loop {
                let child = crate::sound::audio::dies_with_session(&mut Command::new("pactl")).arg("subscribe").stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
                let Ok(mut child) = child else { return };
                let stdout = child.stdout.take().unwrap();
                *slot.lock().unwrap() = Some(child);
                for line in BufReader::new(stdout).lines() {
                    let Ok(line) = line else { break };
                    // "Event 'change' on sink-input #116", and so on.
                    if line.starts_with("Event 'new' on ") {
                        let kind = if line.contains(" on sink-input #") { Some("sink-input") } else if line.contains(" on source-output #") { Some("source-output") } else { None };
                        let id = line.rsplit('#').next().and_then(|n| n.trim().parse::<u32>().ok());
                        if let (Some(kind), Some(id)) = (kind, id)
                            && tx.send(Cmd::New(kind, id)).is_err() {
                            return;
                        }
                    }
                    if ["sink", "source", "server"].iter().any(|k| line.contains(&format!(" on {k}"))) && tx.send(Cmd::Changed).is_err() {
                        return;
                    }
                }
                match slot.lock().unwrap().take() {
                    Some(mut c) => {
                        let _ = c.kill();
                        let _ = c.wait();
                    }
                    None => return, // dropped
                }
                std::thread::sleep(RECONNECT_AFTER);
                if tx.send(Cmd::Changed).is_err() {
                    return;
                }
            });
        }

        std::thread::spawn(move || {
            let mut last = String::new();
            // New streams to look at again: when, which, and how often still.
            let mut later: Vec<(Instant, &'static str, u32, u32)> = Vec::new();
            let mut gone = false;
            let mut send = |force: bool, last: &mut String| {
                let snap = snapshot(&sink, &source);
                // Reported once, until it's back.
                if snap["output"].is_null() != gone {
                    gone = !gone;
                    if gone {
                        let _ = lost.send(());
                    }
                }
                let text = snap.to_string();
                if force || text != *last {
                    *last = text;
                    let _ = out.send(snap);
                }
            };
            send(true, &mut last);
            loop {
                let next = later.iter().map(|l| l.0).min();
                let cmd = match next.map(|at| rx.recv_timeout(at.saturating_duration_since(Instant::now()))) {
                    None => rx.recv().ok(),
                    Some(Err(RecvTimeoutError::Timeout)) => Some(Cmd::Changed),
                    Some(got) => got.ok(),
                };
                let Some(cmd) = cmd else { return };
                let mut force = false;
                let now = Instant::now();
                for (_, kind, id, left) in later.extract_if(.., |l| l.0 <= now).collect::<Vec<_>>() {
                    if adopt(kind, id, &sink, &source) && left > 0 {
                        later.push((Instant::now() + LOOK_AGAIN, kind, id, left - 1));
                    }
                }
                let mut apply_cmd = |cmd: Cmd, force: &mut bool| match cmd {
                    Cmd::Refresh => *force = true,
                    Cmd::Set(s) => apply(&s, &sink, &source),
                    Cmd::Changed => {}
                    Cmd::New(kind, id) => {
                        if adopt(kind, id, &sink, &source) {
                            later.push((Instant::now() + LOOK_AGAIN, kind, id, LOOKS));
                        }
                    }
                };
                apply_cmd(cmd, &mut force);
                // Bursts (a slider being dragged, a stream starting): handle
                // all that is queued, then report once.
                loop {
                    match rx.recv_timeout(BURST) {
                        Ok(cmd) => apply_cmd(cmd, &mut force),
                        Err(RecvTimeoutError::Timeout) => break,
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
                send(force, &mut last);
            }
        });
        Mixer { tx, subscribe }
    }

    pub fn send(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
    }
}

impl Drop for Mixer {
    fn drop(&mut self) {
        if let Some(mut c) = self.subscribe.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}
