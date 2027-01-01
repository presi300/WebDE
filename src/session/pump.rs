//! The frame pump: every tick, windows that changed are composed
//! (picture/frame.rs) and handed to their encoder (picture/stream.rs), and
//! apps are told when to draw on. Also what happens once a frame is encoded.

use std::os::fd::OwnedFd;

use serde_json::json;
use smithay::reexports::calloop::generic::Generic;
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::calloop::{Interest, Mode, PostAction};
use tungstenite::Message;

use crate::config::Prefer;
use crate::picture::encoder::{Codec, Region, hardware_video};
use crate::picture::gpu::{Fetch, Gpu};
use crate::picture::net::Net;
use crate::picture::{frame, pixels, surfaces};
use crate::picture::frame_log::WaitsFor;
use crate::session::state::{State, Win, input_bbox, size_limits, window_geometry};
use crate::session::viewers::viewer;

/// A window nobody can see may draw this often: enough for its app to stay
/// alive without spending the CPU.
const HIDDEN_FRAME_EVERY: std::time::Duration = std::time::Duration::from_secs(1);

/// A window's new picture.
enum Composed {
    /// In its canvas; these parts changed.
    Pixels(Vec<pixels::Rect>),
    /// Drawn on the GPU. None: nothing changed.
    Gpu(Option<frame::Shot>),
}

impl Composed {
    fn is_empty(&self) -> bool {
        match self {
            Composed::Pixels(rects) => rects.is_empty(),
            Composed::Gpu(shot) => shot.is_none(),
        }
    }
}

/// Parts of a window to be sent exactly.
fn exactly(net: &Net, parts: impl IntoIterator<Item = (pixels::R, pixels::Image)>) -> Vec<Region> {
    let codec = if net.budget_kbps() >= 150_000.0 || !net.caps.webp { Codec::Png } else { Codec::Webp };
    parts.into_iter().map(|(r, img)| Region { x: r.x as u32, y: r.y as u32, img, codec, quality: 100 }).collect()
}

fn part_of(img: &pixels::Image, r: pixels::R) -> pixels::Image {
    pixels::Image { w: r.w as u32, h: r.h as u32, px: pixels::extract(img, r) }
}

/// What has held still in a window that moves on elsewhere, as it looks in
/// the frame just submitted.
fn settled_parts(w: &mut Win, net: &Net, gpu: Option<&mut Gpu>, now: std::time::Instant) -> Vec<Region> {
    let parts = if w.canvas.behind() {
        // Read back from a frame before (the GPU may not be done with this one).
        let Some((settled, gpu)) = w.canvas.settled.take_if(|s| s.at < now).zip(gpu) else { return Vec::new() };
        settled.images(gpu).into_iter().filter(|(r, _)| w.stream.lossy.still_since(*r, settled.at)).collect()
    } else {
        let Some(img) = w.canvas.img.as_ref() else { return Vec::new() };
        w.stream.settled_parts(net, now).into_iter().map(|r| (r, part_of(img, r))).collect::<Vec<_>>()
    };
    parts.iter().for_each(|(r, _)| w.stream.lossy.sent_exactly(*r, now));
    if !parts.is_empty() {
        tracing::trace!("window {}: sharpening {:?}", w.id, parts.iter().map(|p| p.0).collect::<Vec<_>>());
    }
    exactly(net, parts)
}

/// How often dirty windows are looked at while there are any.
const TICK: std::time::Duration = std::time::Duration::from_millis(16);

/// Called each time the main loop has handled what it woke up for: a tick
/// follows, in which `pump_frames` sees what came of it. After a tick with
/// nothing left to do there's none, so that an idle session sleeps.
pub fn keep_ticking(state: &mut State) {
    let only_ticked = std::mem::take(&mut state.ticked);
    if state.ticking || only_ticked && !waits_for_tick(state) {
        return;
    }
    let tick = state.loop_handle.insert_source(Timer::from_duration(TICK), |due, _, state| {
        (state.ticking, state.ticked) = (false, true);
        state.slow.pass(std::time::Instant::now(), due);
        pump_frames(state);
        TimeoutAction::Drop
    });
    match tick {
        Ok(_) => state.ticking = true,
        Err(e) => tracing::error!("no timer for the windows' frames: {e}"),
    }
}

/// Whether something is to happen with time alone, without an event. (What
/// `pump_at` was asked for does too, by itself.)
fn waits_for_tick(state: &State) -> bool {
    state.pump_queued
        || state.pointer.locked.is_some()
        || state.windows.iter().any(|w| {
            if !w.mapped || state.viewer(state.who_sees(w.id)).out().is_none() {
                w.dirty
            } else {
                !w.hidden && (w.dirty || w.stream.callback_due || w.stream.lossy.any())
            }
        })
}

/// Called every tick: encode and send dirty windows, and keep clients
/// ticking when there's nothing (or nobody) to send to.
pub fn pump_frames(state: &mut State) {
    pump_once(state);
    // Frames apps had queued behind the ones just taken (timing.rs).
    while state.resume_queued() {
        pump_once(state);
    }
}

fn pump_once(state: &mut State) {
    use crate::picture::encoder::{Job, Picture, Work};
    use crate::picture::stream::WinStream;
    // Notice a pointer lock the client gave up.
    if state.pointer.locked.is_some() {
        state.update_pointer_constraint();
    }
    let now = std::time::Instant::now();
    let render_node = state.gpu.as_ref().map(|g| g.path.to_string_lossy().into_owned()).unwrap_or_else(|| "/dev/dri/renderD128".into());
    let ids: Vec<u32> = state.windows.iter().map(|w| w.id).collect();
    // Windows the GPU is copying to memory for their encoders.
    let mut fetches = Vec::new();
    // Earliest frame slot a waiting window needs.
    let mut wake: Option<std::time::Instant> = None;
    for id in ids {
        let who = state.who_sees(id);
        let view = state.viewer(who);
        // Hidden or no viewer: windows run (their frame callbacks are
        // released) but aren't composed or sent.
        let out = view.out();
        let screen_scale = view.scale;
        let game = state.win(id).is_some_and(Win::is_game);
        let max_fps = view.net.max_fps(game);
        let max_in_flight = view.net.in_flight(game);
        let share = view.net.full_screen_share();
        let refine_after = WinStream::refine_delay(&view.net.prefs, &view.net);
        let Some(w) = state.win_mut(id) else { continue };
        let root = w.wl.clone();
        if let Some(t) = surfaces::free_spent_paced(&root, &mut w.stream.last_freed, crate::picture::stream::refresh(max_fps), now) {
            wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t)));
        }
        let Some(w) = state.win(id) else { continue };
        let Some(out) = out.filter(|_| w.mapped) else {
            if w.dirty {
                // At the frame rate cap, though nobody looks: apps that draw
                // whenever they may would otherwise never rest.
                if let Some(t) = w.stream.callback_slot(max_fps, now).filter(|_| w.mapped) {
                    wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t)));
                    continue;
                }
                let root = w.wl.clone();
                state.win_mut(id).unwrap().dirty = false;
                state.release_callbacks(id, now);
                state.content_taken(&root, None);
            }
            continue;
        };
        // Nobody can see it: nothing is composed or sent (its changes add
        // up and go out when it shows again), and its app may draw once a
        // second, enough to stay alive without spending the CPU (a music
        // player in the background redrew at 60 fps).
        if w.hidden {
            match w.stream.last_callback.map(|t| t + HIDDEN_FRAME_EVERY).filter(|t| *t > now) {
                // (Without changes too, if its app was held up when it was hidden.)
                _ if !(w.dirty || w.stream.callbacks_pending || w.stream.callback_due) => {}
                Some(t) => wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t))),
                None => {
                    let root = w.wl.clone();
                    state.release_callbacks(id, now);
                    state.content_taken(&root, None);
                }
            }
            continue;
        }
        let idle_lossy = !w.dirty
            && w.stream.lossy.any()
            && w.stream.has_settled(refine_after, now);
        // Callbacks owed at the next refresh (below).
        if w.stream.callback_due {
            match w.stream.callback_slot(max_fps, now) {
                Some(t) => wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t))),
                None => state.release_callbacks(id, now),
            }
        }
        let Some(w) = state.win(id) else { continue };
        if !(w.dirty || idle_lossy) {
            continue;
        }
        let scale = if w.is_fullscreen() { frame::own_scale(&w.wl, screen_scale * share) } else { screen_scale };
        // A commit that changes nothing on screen: it isn't a frame and
        // takes no slot (Mesa's Vulkan sends one after each frame, to wait
        // for it with fifo; waiting a refresh for each halved the rate).
        let empty = w.dirty && !w.drew && frame::up_to_date(&w.wl, scale, &w.canvas);
        // Sharpening isn't held to the frame rate: an app that redraws all
        // the time, changing nothing, would keep taking its turn.
        // Two at a time on their way: what changes next waits behind them.
        let (cap, in_flight) = if idle_lossy { (u32::MAX, max_in_flight.min(2)) } else { (max_fps, max_in_flight) };
        if !empty && !w.stream.can_send(cap, in_flight, now) {
            if idle_lossy {
                continue; // until an answer comes
            }
            tracing::trace!("window {id}: waiting (encoding {}, unacked {}/{max_in_flight})", w.stream.encoding, w.stream.unacked());
            if let Some(t) = w.stream.waiting_for_slot(max_fps, max_in_flight, now) {
                wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t)));
            }
            let Some(w) = state.win_mut(id) else { continue };
            let what = w.stream.waits_for(max_in_flight);
            w.stream.log.waiting(now, what);
            // A game isn't held up by the connection: its frames meanwhile
            // aren't sent (the newest is, once it can be), but it runs on at
            // its speed. Held, it stuttered by itself on Wi-Fi.
            if what == WaitsFor::Browser && game {
                if let Some(t) = w.stream.callback_slot(max_fps, now) {
                    wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t)));
                } else {
                    state.release_callbacks(id, now);
                    state.content_taken(&root, None);
                }
            }
            continue;
        }
        let mut pre: Vec<Message> = Vec::new();
        let on_the_way = state.on_the_way(who);
        if let Some(n) = state.viewer_mut(who).net.probe(now, on_the_way) {
            pre.push(crate::web::text(json!({"t": "ping", "n": n}).to_string()));
        }
        let (net, enc_done, start) = (&viewer(&state.desk, &state.own_tabs, who).net, state.enc_done.clone(), state.start);
        let w = state.windows.iter_mut().find(|w| w.id == id).unwrap();
        let fullscreen = w.is_fullscreen();
        let mut taken = None;
        // What changed, if that's less than what's composed again.
        let mut less = None;
        let shown = if empty { w.stream.last_shown(now) } else { w.stream.take_slot(now, max_fps) };
        let (img_w, img_h, work) = if w.dirty {
            w.dirty = false;
            w.drew = false;
            let root = w.wl.clone();
            // Only now are frames on the GPU read: those in between weren't.
            // Those sent as video aren't at all, if the GPU can draw them.
            let t0 = std::time::Instant::now();
            if let Some(gpu) = state.gpu.as_mut() {
                w.canvas.update_shape(gpu, &mut w.stream.shape, now);
            }
            let drawn = match state.gpu.as_mut() {
                Some(gpu) if w.stream.on_gpu(net) => {
                    w.canvas.compare = !game;
                    frame::draw_window(&root, scale, &mut w.canvas, &mut w.stream, net, gpu, now)
                }
                _ => None,
            };
            let composed = if let Some((logical, shot)) = drawn {
                tracing::trace!("window {id}: drawn in {:?}", t0.elapsed());
                w.stream.log.drawn(t0.elapsed());
                Some((logical, Composed::Gpu(shot)))
            } else {
                less = frame::changed_since_drawn(&root, scale, &w.canvas);
                let t0 = std::time::Instant::now();
                if surfaces::read_tree(&root, state.gpu.as_mut()) {
                    w.stream.log.read(t0.elapsed());
                }
                let t0 = std::time::Instant::now();
                let exact = !w.stream.video;
                let behind = w.canvas.behind();
                let composed = frame::compose_window(&root, scale, &mut w.canvas, exact);
                if !behind && composed.as_ref().is_some_and(|c| !c.1.is_empty()) {
                    w.stream.changed();
                }
                tracing::trace!("window {id}: composed in {:?}, changed {:?}", t0.elapsed(), composed.as_ref().map(|c| &c.1));
                w.stream.log.composed(t0.elapsed());
                composed.map(|(logical, changed)| (logical, Composed::Pixels(changed)))
            };
            if let Some(second) = w.stream.log.second(now, w.stream.video) {
                if second.busy() {
                    tracing::debug!("window {id}: {second}");
                }
                state.slow.second(now, id, &second, game, !hardware_video(net.prefs.video), max_fps);
            }
            let Some((logical, changed)) = composed else {
                state.send_frame_callbacks(id);
                state.content_taken(&root, None);
                continue;
            };
            let geo = window_geometry(w.surface(), logical);
            let input = input_bbox(w.surface(), logical);
            let limits = match w.x11() {
                Some(x) => (x.min_size().unwrap_or_default(), x.max_size().unwrap_or_default()),
                None => size_limits(w.surface()),
            };
            // Everything here is in logical (CSS) px; the frame itself is
            // in device px, `scale` times larger (or less: `own_scale`).
            let geo_msg = json!({
                "t": "geometry", "id": id,
                "x": geo.loc.x, "y": geo.loc.y, "w": geo.size.w, "h": geo.size.h,
                "sw": logical.w, "sh": logical.h,
                "ix": input.loc.x, "iy": input.loc.y, "iw": input.size.w, "ih": input.size.h,
                "min_w": limits.0.w, "min_h": limits.0.h, "max_w": limits.1.w, "max_h": limits.1.h,
            });
            if w.sent_geo.as_ref() != Some(&geo_msg) {
                w.sent_geo = Some(geo_msg.clone());
                pre.push(crate::web::text(geo_msg.to_string()));
            }
            if changed.is_empty() {
                for m in pre {
                    let _ = out.send(m);
                }
                // The app may draw on at the next refresh.
                w.stream.callback_due = true;
                let t = w.stream.callback_slot(max_fps, now).unwrap_or(now);
                wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t)));
                state.content_taken(&root, Some(shown));
                continue;
            }
            taken = Some(root.clone());
            // What every video frame is sent with.
            // (`stream.lossy` knows what changed.)
            let mut video = |stream: &mut WinStream, img: Picture, (iw, ih): (u32, u32)| {
                if let Some(parts) = stream.news_of_parts(net, now) {
                    let parts = parts.map(|p| p.iter().map(|r| [r.x, r.y, r.w, r.h]).collect::<Vec<_>>());
                    pre.push(crate::web::text(json!({"t": "video_parts", "id": id, "parts": parts}).to_string()));
                }
                let key = std::mem::take(&mut stream.need_key);
                if key {
                    stream.shape.again();
                }
                let codec = if net.caps.webp { Codec::Webp } else { Codec::Png };
                Work::Video {
                    img,
                    shape: stream.shape.take().map(|areas| {
                        tracing::debug!("window {id}: its shape as video: {:?}", areas.iter().map(|a| a.0).collect::<Vec<_>>());
                        areas.into_iter().map(|(r, img)| Region { x: r.x as u32, y: r.y as u32, img, codec, quality: 100 }).collect()
                    }),
                    key,
                    kbps: WinStream::video_kbps(net, iw, ih, max_fps, game),
                    fps: max_fps,
                    encoder: net.prefs.video,
                    hevc: WinStream::hevc(net, game),
                    render_node: render_node.clone(),
                    time_ms: start.elapsed().as_millis() as i64,
                    half: !fullscreen && WinStream::half_video(&net.prefs, iw, ih, scale),
                    soften: game && net.prefs.prefer != Prefer::Sharpness,
                    congested: net.congested,
                }
            };
            match changed {
                Composed::Gpu(shot) => {
                    let Some(mut shot) = shot else { continue };
                    if !w.stream.takes_gpu_frames(net)
                        && let Some((fetch, done, pixels)) = state.gpu.as_mut().and_then(|g| g.fetch(&shot.buf)) {
                        shot.pixels = Some(pixels);
                        w.stream.log.fetched();
                        fetches.push((id, fetch, done));
                    }
                    w.stream.drawn(shot.share, net, now);
                    let size = (shot.w, shot.h);
                    if !shot.see_through {
                        w.stream.shape.drawn(size.0, size.1, now);
                    }
                    (size.0, size.1, video(&mut w.stream, Picture::Gpu(shot), size))
                }
                Composed::Pixels(changed) => {
                    let Some(img) = w.canvas.img.as_ref() else { continue };
                    let rects: Vec<pixels::R> = changed.iter().map(|&(x, y, cw, ch)| pixels::R::new(x as i32, y as i32, cw as i32, ch as i32)).collect();
                    w.stream.lossy.resize(img.w, img.h);
                    let work = match w.stream.plan(net, img, &rects, crate::wayland::timing::content_of(&root), now) {
                        None => {
                            less.as_ref().unwrap_or(&rects).iter().for_each(|&r| w.stream.lossy.mark(r, now));
                            // Little of it, usually; most of it isn't worth the detour.
                            let (area, all) = (rects.iter().map(|r| r.w * r.h).sum::<i32>(), (img.w * img.h) as i32);
                            let picture = if w.stream.encoder_has_it && area < all / 4 * 3 {
                                Picture::Changed(img.w, img.h, w.stream.shape.colours_of(img, &rects))
                            } else {
                                Picture::Pixels(w.stream.shape.colours(img))
                            };
                            video(&mut w.stream, picture, (img.w, img.h))
                        }
                        Some(plans) => Work::Still(
                            rects
                                .iter()
                                .zip(plans)
                                .map(|(&r, plan)| {
                                    if plan.codec == Codec::Jpeg {
                                        w.stream.lossy.mark(r, now);
                                    } else {
                                        w.stream.lossy.sent_exactly(r, now);
                                    }
                                    Region {
                                        x: r.x as u32,
                                        y: r.y as u32,
                                        img: pixels::Image { w: r.w as u32, h: r.h as u32, px: pixels::extract(img, r) },
                                        codec: plan.codec,
                                        quality: plan.quality,
                                    }
                                })
                                .collect(),
                        ),
                    };
                    (img.w, img.h, work)
                }
            }
        } else {
            // Re-send what was sent lossily, now that it's settled.
            if w.canvas.behind() {
                // It was drawn on the GPU: read it, once.
                let root = w.wl.clone();
                let t0 = std::time::Instant::now();
                if surfaces::read_tree(&root, state.gpu.as_mut()) {
                    w.stream.log.read(t0.elapsed());
                }
                if frame::compose_window(&root, scale, &mut w.canvas, false).is_none() {
                    continue;
                }
            }
            if w.canvas.leave_gpu() {
                w.stream.lossy.mark_all(now);
            }
            let Some(img) = w.canvas.img.as_ref() else { continue };
            w.stream.lossy.resize(img.w, img.h);
            if w.stream.video {
                w.stream.leave_video(now);
            }
            // (The rest once this is on its way.)
            let parts = w.stream.settled(net, now);
            if parts.is_empty() {
                continue;
            }
            tracing::trace!("window {id}: refining {parts:?}");
            parts.iter().for_each(|&r| w.stream.lossy.sent_exactly(r, now));
            let parts = parts.into_iter().map(|r| (r, part_of(img, r)));
            (img.w, img.h, Work::Still(exactly(net, parts)))
        };
        let seq = w.stream.sent_seq.wrapping_add(1);
        let job = Job { out: out.clone(), pre, id, seq, buf_w: img_w, buf_h: img_h, video: w.stream.video, work };
        w.stream.submit(job, &enc_done);
        // While the window moves on, what has settled in it goes behind its
        // frames, if the encoder keeps up with them.
        if taken.is_some() && w.stream.encoding == 1 {
            let parts = settled_parts(w, net, state.gpu.as_mut(), now);
            if !parts.is_empty() {
                let job = Job { out, pre: Vec::new(), id, seq: seq.wrapping_add(1), buf_w: img_w, buf_h: img_h, video: w.stream.video, work: Work::Still(parts) };
                w.stream.submit_sharpened(job, &enc_done);
            }
        }
        // Let the client draw the next frame now if another may be in
        // flight; otherwise when the browser catches up.
        // (A game at the next refresh, whatever the browser does.)
        if w.stream.unacked() < max_in_flight {
            w.stream.callbacks_pending = false;
            state.release_callbacks(id, now);
        } else if game {
            w.stream.callback_due = true;
            let t = w.stream.callback_slot(max_fps, now).unwrap_or(now);
            wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t)));
        } else {
            w.stream.hold_app(now);
        }
        if let Some(root) = taken {
            state.content_taken(&root, Some(shown));
        }
    }
    for (id, fetch, done) in fetches {
        deliver_when_done(state, id, fetch, done);
    }
    if let Some(t) = wake {
        state.pump_at(t);
    }
}

/// Hand a window's pixels to its encoder once the GPU has copied them.
fn deliver_when_done(state: &mut State, id: u32, fetch: Fetch, done: Option<OwnedFd>) {
    let deliver = move |state: &mut State| {
        let t0 = std::time::Instant::now();
        let Some(gpu) = state.gpu.as_mut() else { return };
        fetch.deliver(gpu);
        if let Some(w) = state.win_mut(id) {
            w.stream.log.read(t0.elapsed());
        }
    };
    // (Without a file descriptor to wait for, it waits for the GPU itself.)
    let Some(done) = done else { return deliver(state) };
    let mut deliver = Some(deliver);
    let listening = state.loop_handle.insert_source(Generic::new(done, Interest::READ, Mode::OneShot), move |_, _, state| {
        if let Some(deliver) = deliver.take() {
            deliver(state);
        }
        Ok(PostAction::Remove)
    });
    if let Err(e) = listening {
        // The encoder gets nothing, and the window is drawn by us again.
        tracing::warn!("can't wait for the GPU: {e}");
    }
}

/// An encoder thread finished a frame.
pub fn frame_encoded(state: &mut State, d: crate::picture::encoder::Done) {
    if let Some(kind) = d.encoder {
        let who = state.who_sees(d.id);
        state.viewer_mut(who).net.encoded_by(kind);
    }
    if let Some(w) = state.win_mut(d.id) {
        w.stream.encoded(&d);
        if d.again {
            // Compose all of it again, our way.
            w.canvas = Default::default();
            w.stream.need_key = true;
            w.dirty = true;
        }
    }
    release_window(state, d.id);
    state.queue_pump();
}

/// Owed frame callbacks go out once the window may send again.
pub(super) fn release_window(state: &mut State, id: u32) {
    let game = state.win(id).is_some_and(Win::is_game);
    let max_in_flight = state.viewer(state.who_sees(id)).net.in_flight(game);
    let Some(w) = state.win_mut(id) else { return };
    if w.hidden {
        return; // paced in pump_frames
    }
    if w.stream.callbacks_pending && w.stream.unacked() < max_in_flight {
        state.release_callbacks(id, std::time::Instant::now());
    }
}
