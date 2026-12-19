//! What slows the session down, as one plain answer: the GPU, the CPU, the
//! encoder, the connection, the browser, the app itself, or WebDE.
//!
//! Every busy window reports each second what its frames waited for
//! (picture/frame_log.rs); the page reports frames it never showed
//! (`shown`). Once a second the worst of it, if any, is looked into (`tick`):
//! only then is the GPU's load read, so a session that runs well pays
//! nothing. The answer goes to the page with `net`, and to the log with the
//! numbers behind it.
//!
//! Waiting alone isn't slow: frames that all came out, evenly, may have
//! waited a little each. An app that draws little isn't slow: most have nothing to draw. Only one
//! that's full screen (or says it's a game or a video) and had been drawing
//! steadily is, and only once it goes on drawing afterwards: it may just
//! have stopped.

use std::collections::HashMap;
use std::path::Path;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::picture::frame_log::Second;

/// The share of a second frames may wait, all together, before it counts.
const WAITED: f64 = 0.15;
/// Frames that stopped for this long are missed, however many the rest of
/// the second had.
const HITCH: Duration = Duration::from_millis(120);
/// The main loop being this late holds up every window.
const LOOP_LATE: Duration = Duration::from_millis(150);
/// Busy from here up (%): nothing is left for who needs more.
const GPU_FULL: f64 = 93.0;
const CPU_FULL: f64 = 90.0;
/// From this share of the frame rate cap up, nothing is missing. An app
/// below it is slow...
const FULL_RATE: f64 = 0.85;
/// ...if it had been drawing for as many seconds without a pause (scrolling
/// through a page in full screen isn't a slow game)...
const STEADY_SECONDS: u32 = 5;
const STEADY_FPS: f64 = 12.0;
const STEADY_GAP: Duration = Duration::from_millis(300);
/// ...and it didn't pause for longer than this.
const PAUSE: Duration = Duration::from_secs(2);
/// Rates films and capped games run at, evenly: that's not slow.
const USUAL_FPS: [f64; 6] = [24.0, 25.0, 30.0, 40.0, 48.0, 50.0];
/// The page's frames that were never seen: as many, and this share, count.
/// (Pictures and refreshes drift past each other, so a few always are.)
const SKIPPED: u32 = 5;
const SKIPPED_SHARE: f64 = 0.25;
/// The page is told of the last slowdown for this long.
const REMEMBER: Duration = Duration::from_secs(600);
/// A slowdown after a quiet spell this long is a new one, for the log.
const NEW_AFTER: Duration = Duration::from_secs(10);

/// What went wrong, the surest sign first (the first one counts).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Trouble {
    /// Data queues up on the connection.
    Congested,
    /// Frames waited for the encoder (`software`: it runs on the CPU).
    Encoder { software: bool },
    /// Frames waited for the browser, which was busy with those before.
    Browser,
    /// They waited for its answers, though it took little time itself.
    Answers,
    /// WebDE's main loop was stuck.
    Loop,
    /// The app drew too few frames, held up by nothing of ours.
    App,
    /// Frames came together, so some were never seen.
    Bunched,
    /// Frames came evenly, but the browser didn't show each.
    Screen,
}

/// Who's to blame, as the page gets it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Cause {
    Gpu,
    Cpu,
    Encoder,
    Network,
    Browser,
    Screen,
    App,
    Webde,
}

impl Cause {
    fn words(self) -> &'static str {
        match self {
            Cause::Gpu => "the GPU is full",
            Cause::Cpu => "the CPU is full",
            Cause::Encoder => "encoding can't keep up",
            Cause::Network => "the connection is slow",
            Cause::Browser => "the browser can't keep up",
            Cause::Screen => "the browser doesn't show every frame",
            Cause::App => "the app is drawing slowly",
            Cause::Webde => "WebDE was held up",
        }
    }
}

/// How busy the server was (%), as far as it can be read.
#[derive(Clone, Copy, Default)]
struct Load {
    cpu: Option<f64>,
    gpu: Option<f64>,
}

/// The cause of `trouble`, and whether that's sure.
fn blame(trouble: Trouble, load: Load) -> (Cause, bool) {
    let cpu_full = load.cpu.is_some_and(|b| b >= CPU_FULL);
    let gpu_full = load.gpu.is_some_and(|b| b >= GPU_FULL);
    match trouble {
        Trouble::Congested => (Cause::Network, true),
        Trouble::Encoder { software: true } if cpu_full => (Cause::Cpu, true),
        Trouble::Encoder { software: false } if gpu_full => (Cause::Gpu, true),
        // Not every GPU says how busy it is.
        Trouble::Encoder { software } => (Cause::Encoder, software || load.gpu.is_some()),
        Trouble::Browser => (Cause::Browser, true),
        Trouble::Answers | Trouble::Bunched => (Cause::Network, false),
        Trouble::Loop if cpu_full => (Cause::Cpu, true),
        Trouble::Loop => (Cause::Webde, true),
        Trouble::App if gpu_full => (Cause::Gpu, true),
        Trouble::App if cpu_full => (Cause::Cpu, true),
        Trouble::App => (Cause::App, load.gpu.is_some()),
        Trouble::Screen => (Cause::Screen, true),
    }
}

/// Whether `frames` of that second are all there should be: the cap's worth,
/// or a film's, evenly.
fn full_rate(s: &Second, frames: u32, max_fps: u32) -> bool {
    let fps = frames as f64 / s.secs;
    let even = s.gap.as_secs_f64() < 1.6 / fps.max(1.0);
    fps >= max_fps as f64 * FULL_RATE || even && USUAL_FPS.iter().any(|u| (fps - u).abs() <= 1.5)
}

/// What a window's frames waited for, if it was too much.
fn waited(s: &Second, software: bool, max_fps: u32) -> Option<Trouble> {
    if full_rate(s, s.sent, max_fps) && s.gap < HITCH {
        return None;
    }
    let much = Duration::from_secs_f64(s.secs * WAITED);
    if s.encoder >= much {
        Some(Trouble::Encoder { software })
    } else if s.browser >= much {
        // (`held`: the browser's part of its slowest answer.)
        let (answer, held) = s.ack;
        Some(if held * 2 >= answer { Trouble::Browser } else { Trouble::Answers })
    } else {
        None
    }
}

/// Whether an app that should keep drawing drew too little.
fn app_slow(s: &Second, max_fps: u32) -> bool {
    !full_rate(s, s.drawn, max_fps) && s.gap < PAUSE
}

/// What the page's screen made of the last second's video (its `shown`).
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Shown {
    /// Pictures drawn, and refreshes of the screen meanwhile.
    pub drawn: u32,
    pub refreshes: u32,
    /// Pictures replaced by the next before any refresh; `bunched`: of
    /// those, the ones that had come right before the next.
    pub skipped: u32,
    pub bunched: u32,
}

/// How the page showed a window that moved again after a rest, in each of its
/// first seconds (the page's `starts.ts`). Only for the log: video is
/// acknowledged when it arrives, so nothing else says how it looked.
#[derive(Debug, Deserialize)]
pub struct Start {
    id: u32,
    /// Seconds; None: it's new on this page.
    rested: Option<u32>,
    came: [u32; 6],
    drawn: [u32; 6],
    refreshes: [u32; 6],
    /// The longest from a picture's coming to its drawing, in ms.
    slowest: [u32; 6],
}

impl std::fmt::Display for Start {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        let Start { id, rested, came, drawn, refreshes, slowest } = self;
        let rested = rested.map_or("new".into(), |s| format!("after {s} s at rest"));
        write!(f, "window {id} moves, {rested}; in its first seconds {came:?} pictures came, {drawn:?} were drawn, {refreshes:?} refreshes of the screen; slowest to draw {slowest:?} ms")
    }
}

impl Shown {
    fn trouble(&self) -> Option<Trouble> {
        if self.refreshes == 0 || self.skipped < SKIPPED || (self.skipped as f64) < self.drawn as f64 * SKIPPED_SHARE {
            return None;
        }
        Some(if self.bunched * 2 > self.skipped { Trouble::Bunched } else { Trouble::Screen })
    }
}

/// How steadily a window's app has been drawing.
struct Recent {
    at: Instant,
    /// Seconds in a row it kept drawing.
    steady: u32,
    /// Its last second was too slow, if it goes on drawing: the numbers.
    doubt: Option<String>,
}

struct Found {
    trouble: Trouble,
    window: Option<u32>,
    numbers: String,
}

/// The last slowdown.
struct Last {
    at: Instant,
    cause: Cause,
    sure: bool,
    window: Option<u32>,
}

#[derive(Default)]
pub struct Slow {
    recent: HashMap<u32, Recent>,
    /// The worst since the last `tick`.
    found: Option<Found>,
    last: Option<Last>,
    /// When the main loop last came by, and the latest it was since `tick`.
    passed: Option<Instant>,
    late: Duration,
    /// When a window was last busy.
    busy: Option<Instant>,
    /// The CPU's time spent so far: busy, all.
    cpu: Option<(u64, u64)>,
}

impl Slow {
    fn find(&mut self, trouble: Trouble, window: Option<u32>, numbers: String) {
        if self.found.as_ref().is_none_or(|f| trouble < f.trouble) {
            self.found = Some(Found { trouble, window, numbers });
        }
    }

    /// What a window's frames did in the second until `now`. `keeps_drawing`:
    /// it's a game or a video, or may be one.
    pub fn second(&mut self, now: Instant, id: u32, s: &Second, keeps_drawing: bool, software: bool, max_fps: u32) {
        if s.busy() {
            self.busy = Some(now);
        }
        let before = self.recent.remove(&id).filter(|r| (now - r.at).as_secs_f64() < s.secs + 0.5);
        let (mut steady, doubt) = before.map_or((0, None), |r| (r.steady, r.doubt));
        let drawing = s.drawn as f64 / s.secs >= STEADY_FPS && s.gap < STEADY_GAP;
        if let Some(numbers) = doubt {
            if drawing {
                self.find(Trouble::App, Some(id), numbers);
            } else {
                steady = 0;
            }
        }
        let waited = waited(s, software, max_fps);
        if let Some(trouble) = waited {
            self.find(trouble, Some(id), s.to_string());
        }
        // (`app`: told to wait by us.)
        let ours = waited.is_some() || s.app >= Duration::from_secs_f64(s.secs * WAITED);
        let doubt = (keeps_drawing && !ours && steady >= STEADY_SECONDS && app_slow(s, max_fps)).then(|| s.to_string());
        steady = if drawing { steady + 1 } else if doubt.is_some() { steady } else { 0 };
        self.recent.insert(id, Recent { at: now, steady, doubt });
    }

    pub fn shown(&mut self, s: Shown) {
        if let Some(trouble) = s.trouble() {
            self.find(trouble, None, format!("{s:?}"));
        }
    }

    /// The main loop came by; it meant to `every` so often.
    pub fn pass(&mut self, now: Instant, every: Duration) {
        if let Some(last) = self.passed.replace(now) {
            self.late = self.late.max((now - last).saturating_sub(every));
        }
    }

    /// Once a second: look into what was found. `gpu`: the render node
    /// windows are drawn and encoded with.
    pub fn tick(&mut self, now: Instant, congested: bool, gpu: Option<&Path>) {
        let cpu = self.cpu_busy();
        let late = std::mem::take(&mut self.late);
        if late >= LOOP_LATE && self.busy.is_some_and(|t| now - t < late + Duration::from_secs(2)) {
            self.find(Trouble::Loop, None, format!("the main loop was {:.0} ms late", late.as_secs_f64() * 1000.0));
        }
        if congested {
            let (window, numbers) = self.found.take().map_or((None, String::new()), |f| (f.window, f.numbers));
            self.find(Trouble::Congested, window, numbers);
        }
        self.recent.retain(|_, r| now - r.at < Duration::from_secs(60));
        let Some(f) = self.found.take() else { return };
        let load = Load { cpu, gpu: gpu.and_then(gpu_busy) };
        let (cause, sure) = blame(f.trouble, load);
        let percent = |b: Option<f64>| b.map_or("unknown".into(), |b| format!("{b:.0}%"));
        let line = format!(
            "slow{}: {}{} ({:?}; CPU {}, GPU {}) {}",
            f.window.map_or(String::new(), |id| format!(", window {id}")),
            if sure { "" } else { "probably " },
            cause.words(),
            f.trouble,
            percent(load.cpu),
            percent(load.gpu),
            f.numbers
        );
        if self.last.as_ref().is_none_or(|l| l.cause != cause || now - l.at >= NEW_AFTER) {
            tracing::info!("{line}");
        } else {
            tracing::debug!("{line}");
        }
        self.last = Some(Last { at: now, cause, sure, window: f.window });
    }

    /// Nobody is watching: what was measured says nothing.
    pub fn unwatched(&mut self) {
        self.found = None;
        self.recent.clear();
        self.late = Duration::ZERO;
        self.cpu = None;
    }

    /// The last slowdown, for the page: `ago` in seconds (0: right now), or
    /// null.
    pub fn report(&self, now: Instant) -> serde_json::Value {
        match &self.last {
            Some(l) if now - l.at < REMEMBER => {
                serde_json::json!({"cause": l.cause, "sure": l.sure, "window": l.window, "ago": (now - l.at).as_secs()})
            }
            _ => serde_json::Value::Null,
        }
    }

    /// How busy the CPU was since the last call, all cores together.
    fn cpu_busy(&mut self) -> Option<f64> {
        let now = crate::server::monitor::cpu_times().first().copied()?;
        let (busy, all) = self.cpu.replace(now)?;
        let all = now.1.checked_sub(all).filter(|d| *d > 0)?;
        Some(now.0.saturating_sub(busy) as f64 * 100.0 / all as f64)
    }
}

/// How busy a GPU is, where its driver says (amdgpu and some others).
fn gpu_busy(render_node: &Path) -> Option<f64> {
    let path = Path::new("/sys/class/drm").join(render_node.file_name()?).join("device/gpu_busy_percent");
    std::fs::read_to_string(path).ok()?.trim().parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);

    /// A second with `drawn` frames, at most `gap` ms between two.
    fn second(drawn: u32, gap: u32) -> Second {
        Second { secs: 1.0, drawn, sent: drawn, gap: MS * gap, ..Default::default() }
    }

    /// The trouble found in a full-screen window's seconds.
    fn found(seconds: &[Second]) -> Option<Trouble> {
        let (mut slow, start) = (Slow::default(), Instant::now());
        for (i, s) in seconds.iter().enumerate() {
            slow.second(start + Duration::from_secs(i as u64), 1, s, true, false, 60);
        }
        slow.found.map(|f| f.trouble)
    }

    fn after_steady(then: &[(u32, u32)]) -> Option<Trouble> {
        found(&[(60, 17); 6].iter().chain(then).map(|&(n, gap)| second(n, gap)).collect::<Vec<_>>())
    }

    #[test]
    fn a_game_that_stutters_is_slow() {
        assert_eq!(after_steady(&[(45, 200), (60, 17)]), Some(Trouble::App));
        assert_eq!(after_steady(&[(5, 900), (60, 17)]), Some(Trouble::App), "it hung for most of a second");
        assert_eq!(after_steady(&[(42, 40), (41, 45)]), Some(Trouble::App), "slower all the time");
    }

    #[test]
    fn an_app_with_less_to_draw_is_not() {
        assert_eq!(after_steady(&[(60, 17), (60, 17)]), None);
        assert_eq!(after_steady(&[(30, 34), (30, 34)]), None, "a film, or a game capped at 30");
        assert_eq!(after_steady(&[(40, 50)]), None, "it stopped");
        assert_eq!(after_steady(&[(40, 50), (3, 800)]), None, "it stopped, but for a blinking cursor");
        let bursts: Vec<_> = [(60, 17), (25, 600), (50, 17), (14, 700), (45, 300), (50, 20)].iter().map(|&(n, g)| second(n, g)).collect();
        assert_eq!(found(&bursts), None, "scrolling through a page");
    }

    #[test]
    fn waiting_frames_say_for_what() {
        let s = |encoder: u32, browser: u32, ack: (u32, u32)| Second { encoder: MS * encoder, browser: MS * browser, ack: (MS * ack.0, MS * ack.1), ..second(40, 60) };
        assert_eq!(found(&[s(300, 100, (5, 0))]), Some(Trouble::Encoder { software: false }));
        assert_eq!(found(&[s(0, 300, (80, 70))]), Some(Trouble::Browser));
        assert_eq!(found(&[s(0, 300, (80, 5))]), Some(Trouble::Answers));
        assert_eq!(found(&[s(60, 60, (80, 5))]), None);
        assert_eq!(found(&[Second { encoder: MS * 170, ..second(59, 25) }]), None, "nothing was lost");
        assert_eq!(found(&[Second { encoder: MS * 170, ..second(30, 35) }]), None, "nor of a film");
        assert_eq!(found(&[Second { encoder: MS * 170, ..second(53, 180) }]), Some(Trouble::Encoder { software: false }), "a hitch");
    }

    #[test]
    fn the_load_says_who_is_to_blame() {
        let load = |cpu, gpu| Load { cpu: Some(cpu), gpu };
        let (soft, hard) = (Trouble::Encoder { software: true }, Trouble::Encoder { software: false });
        assert_eq!(blame(Trouble::App, load(30.0, Some(99.0))), (Cause::Gpu, true));
        assert_eq!(blame(Trouble::App, load(97.0, Some(50.0))), (Cause::Cpu, true));
        assert_eq!(blame(Trouble::App, load(30.0, Some(50.0))), (Cause::App, true));
        assert_eq!(blame(Trouble::App, load(30.0, None)), (Cause::App, false));
        assert_eq!(blame(hard, load(97.0, Some(99.0))), (Cause::Gpu, true));
        assert_eq!(blame(soft, load(97.0, Some(99.0))), (Cause::Cpu, true));
        assert_eq!(blame(hard, load(30.0, Some(40.0))), (Cause::Encoder, true));
    }

    #[test]
    fn frames_never_seen() {
        let shown = |skipped, bunched| Shown { drawn: 60, refreshes: 60, skipped, bunched }.trouble();
        assert_eq!(shown(1, 0), None);
        assert_eq!(shown(11, 7), None, "pictures drifting past the refreshes");
        assert_eq!(shown(18, 1), Some(Trouble::Screen));
        assert_eq!(shown(18, 16), Some(Trouble::Bunched));
    }

    #[test]
    fn a_full_connection_comes_first_and_is_remembered() {
        let (mut slow, now) = (Slow::default(), Instant::now());
        assert!(slow.report(now).is_null());
        slow.shown(Shown { drawn: 60, refreshes: 60, skipped: 20, bunched: 0 });
        slow.tick(now, true, None);
        assert_eq!(slow.report(now + Duration::from_secs(40)), serde_json::json!({"cause": "network", "sure": true, "window": null, "ago": 40}));
        assert!(slow.report(now + REMEMBER).is_null());
    }
}
