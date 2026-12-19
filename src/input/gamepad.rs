//! Game controllers: each controller the browser sees (Gamepad API) becomes
//! a virtual one here (uinput), so games read it like a plugged-in pad.
//!
//! The virtual pad looks exactly like what Linux's xpad driver makes of an
//! Xbox 360 controller (same ids, buttons and axes), the layout SDL, Steam,
//! Wine/Proton and most games map without help. Rumble the game plays
//! (force feedback) goes back to the browser's controller.
//!
//! uinput devices are system-wide: apps outside the session (and in other
//! sessions) see the pad too, named after the session. Creating one needs
//! write access to /dev/uinput (see docs/guide/controllers.md).

use std::collections::{HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::sync::{Arc, Mutex};

use serde_json::{Value as Json, json};
use smithay::reexports::calloop::channel::Sender as LoopSender;

/// The same rumble again within this is a repeat (games resend it every
/// frame): not sent.
const RUMBLE_REPEAT: std::time::Duration = std::time::Duration::from_millis(100);

// linux/input-event-codes.h
const EV_SYN: u16 = 0x00;
const EV_KEY: u16 = 0x01;
const EV_ABS: u16 = 0x03;
const EV_FF: u16 = 0x15;
const EV_UINPUT: u16 = 0x0101;
const SYN_REPORT: u16 = 0;
const UI_FF_UPLOAD: u16 = 1;
const UI_FF_ERASE: u16 = 2;
const FF_RUMBLE: u16 = 0x50;

const BTN_A: u16 = 0x130;
const BTN_B: u16 = 0x131;
const BTN_X: u16 = 0x133;
const BTN_Y: u16 = 0x134;
const BTN_TL: u16 = 0x136;
const BTN_TR: u16 = 0x137;
const BTN_SELECT: u16 = 0x13a;
const BTN_START: u16 = 0x13b;
const BTN_MODE: u16 = 0x13c;
const BTN_THUMBL: u16 = 0x13d;
const BTN_THUMBR: u16 = 0x13e;

const ABS_X: u16 = 0x00;
const ABS_Y: u16 = 0x01;
const ABS_Z: u16 = 0x02;
const ABS_RX: u16 = 0x03;
const ABS_RY: u16 = 0x04;
const ABS_RZ: u16 = 0x05;
const ABS_HAT0X: u16 = 0x10;
const ABS_HAT0Y: u16 = 0x11;

// linux/uinput.h ioctls ('U').
const UI_DEV_CREATE: libc::c_ulong = 0x5501;
const UI_DEV_DESTROY: libc::c_ulong = 0x5502;
const UI_DEV_SETUP: libc::c_ulong = 0x405c5503;
const UI_ABS_SETUP: libc::c_ulong = 0x401c5504;
const UI_SET_EVBIT: libc::c_ulong = 0x40045564;
const UI_SET_KEYBIT: libc::c_ulong = 0x40045565;
const UI_SET_ABSBIT: libc::c_ulong = 0x40045567;
const UI_SET_FFBIT: libc::c_ulong = 0x4004556b;
const UI_BEGIN_FF_UPLOAD: libc::c_ulong = 0xc06855c8;
const UI_END_FF_UPLOAD: libc::c_ulong = 0x406855c9;
const UI_BEGIN_FF_ERASE: libc::c_ulong = 0xc00c55ca;
const UI_END_FF_ERASE: libc::c_ulong = 0x400c55cb;

#[repr(C)]
struct InputId {
    bustype: u16,
    vendor: u16,
    product: u16,
    version: u16,
}

#[repr(C)]
struct UinputSetup {
    id: InputId,
    name: [u8; 80],
    ff_effects_max: u32,
}

#[repr(C)]
struct AbsSetup {
    code: u16,
    _pad: u16,
    value: i32,
    minimum: i32,
    maximum: i32,
    fuzz: i32,
    flat: i32,
    resolution: i32,
}

/// struct ff_effect (x86_64 / aarch64 layout: 48 bytes, the union at 16).
#[repr(C)]
#[derive(Clone, Copy)]
struct FfEffect {
    kind: u16,
    id: i16,
    direction: u16,
    trigger: [u16; 2],
    /// length, delay (ms)
    replay: [u16; 2],
    _pad: u16,
    /// ff_rumble_effect: strong_magnitude, weak_magnitude (the rest of the
    /// union is other effect kinds).
    u: [u16; 16],
}

#[repr(C)]
struct FfUpload {
    request_id: u32,
    retval: i32,
    effect: FfEffect,
    old: FfEffect,
}

// The kernel's sizes (the ioctl numbers encode them).
const _: () = assert!(std::mem::size_of::<FfEffect>() == 48);
const _: () = assert!(std::mem::size_of::<FfUpload>() == 104);
const _: () = assert!(std::mem::size_of::<UinputSetup>() == 92);
const _: () = assert!(std::mem::size_of::<AbsSetup>() == 28);

#[repr(C)]
struct FfErase {
    request_id: u32,
    retval: i32,
    effect_id: u32,
}

/// Browser "standard" button index → evdev key (Xbox 360 / xpad layout).
/// 6, 7 (triggers) are axes; 12–15 (d-pad) the hat.
const BUTTONS: [(usize, u16); 11] = [
    (0, BTN_A),
    (1, BTN_B),
    (2, BTN_X),
    (3, BTN_Y),
    (4, BTN_TL),
    (5, BTN_TR),
    (8, BTN_SELECT),
    (9, BTN_START),
    (10, BTN_THUMBL),
    (11, BTN_THUMBR),
    (16, BTN_MODE),
];

/// A rumble effect: strong, weak magnitude (0..=65535), length ms.
type Effects = Arc<Mutex<HashMap<i16, (u16, u16, u16)>>>;

struct Pad {
    file: File,
    /// Last values written, by (type, code).
    last: HashMap<(u16, u16), i32>,
}

impl Drop for Pad {
    fn drop(&mut self) {
        // SAFETY: plain ioctl on our uinput fd.
        unsafe { libc::ioctl(self.file.as_raw_fd(), UI_DEV_DESTROY) };
    }
}

/// The session's virtual pads, by the browser's gamepad index.
#[derive(Default)]
pub struct Pads {
    pads: HashMap<u32, Pad>,
    /// Those that couldn't be created: not tried again at every move.
    failed: HashSet<u32>,
}

fn ioctl_int(fd: i32, req: libc::c_ulong, v: u16) -> std::io::Result<()> {
    // SAFETY: an int-argument uinput ioctl.
    if unsafe { libc::ioctl(fd, req, v as libc::c_int) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

fn create(name: &str, index: u32, to_page: Option<LoopSender<Json>>) -> std::io::Result<Pad> {
    let file = OpenOptions::new().read(true).write(true).open("/dev/uinput")?;
    let fd = file.as_raw_fd();
    for ev in [EV_SYN, EV_KEY, EV_ABS, EV_FF] {
        ioctl_int(fd, UI_SET_EVBIT, ev)?;
    }
    for (_, key) in BUTTONS {
        ioctl_int(fd, UI_SET_KEYBIT, key)?;
    }
    ioctl_int(fd, UI_SET_FFBIT, FF_RUMBLE)?;
    let axes: [(u16, i32, i32, i32, i32); 8] = [
        (ABS_X, -32768, 32767, 16, 128),
        (ABS_Y, -32768, 32767, 16, 128),
        (ABS_RX, -32768, 32767, 16, 128),
        (ABS_RY, -32768, 32767, 16, 128),
        (ABS_Z, 0, 255, 0, 0),
        (ABS_RZ, 0, 255, 0, 0),
        (ABS_HAT0X, -1, 1, 0, 0),
        (ABS_HAT0Y, -1, 1, 0, 0),
    ];
    for (code, min, max, fuzz, flat) in axes {
        ioctl_int(fd, UI_SET_ABSBIT, code)?;
        let a = AbsSetup { code, _pad: 0, value: 0, minimum: min, maximum: max, fuzz, flat, resolution: 0 };
        // SAFETY: UI_ABS_SETUP takes a struct uinput_abs_setup.
        if unsafe { libc::ioctl(fd, UI_ABS_SETUP, &a) } < 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    let mut setup = UinputSetup {
        // What xpad reports for a wired Xbox 360 controller.
        id: InputId { bustype: 0x03, vendor: 0x045e, product: 0x028e, version: 0x0110 },
        name: [0; 80],
        ff_effects_max: 16,
    };
    let label = format!("Microsoft X-Box 360 pad ({name})");
    let n = label.len().min(79);
    setup.name[..n].copy_from_slice(&label.as_bytes()[..n]);
    // SAFETY: UI_DEV_SETUP takes a struct uinput_setup.
    if unsafe { libc::ioctl(fd, UI_DEV_SETUP, &setup) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: plain ioctl.
    if unsafe { libc::ioctl(fd, UI_DEV_CREATE) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // Force feedback: the kernel asks us (through the fd) to store and play
    // effects; rumble goes to the browser's controller.
    let effects: Effects = Default::default();
    let mut reader = file.try_clone()?;
    std::thread::Builder::new().name("gamepad-ff".into()).spawn(move || {
        let mut buf = [0u8; 24];
        // The last rumble sent, and when: the same again within 100 ms is
        // dropped (other software that has the pad open, Steam for one,
        // can play effects back in a loop).
        let mut last: Option<(Json, std::time::Instant)> = None;
        while reader.read_exact(&mut buf).is_ok() {
            let kind = u16::from_ne_bytes([buf[16], buf[17]]);
            let code = u16::from_ne_bytes([buf[18], buf[19]]);
            let value = i32::from_ne_bytes([buf[20], buf[21], buf[22], buf[23]]);
            let fd = reader.as_raw_fd();
            tracing::trace!("controller {index}: ff event {kind:#x} {code:#x} {value}");
            match (kind, code) {
                (EV_UINPUT, UI_FF_UPLOAD) => {
                    // SAFETY: zeroed POD; the ioctls fill/read it.
                    let mut up: FfUpload = unsafe { std::mem::zeroed() };
                    up.request_id = value as u32;
                    if unsafe { libc::ioctl(fd, UI_BEGIN_FF_UPLOAD, &mut up) } < 0 {
                        continue;
                    }
                    let e = up.effect;
                    if e.kind == FF_RUMBLE {
                        effects.lock().unwrap().insert(e.id, (e.u[0], e.u[1], e.replay[0]));
                        up.retval = 0;
                    } else {
                        up.retval = -libc::EINVAL;
                    }
                    unsafe { libc::ioctl(fd, UI_END_FF_UPLOAD, &up) };
                }
                (EV_UINPUT, UI_FF_ERASE) => {
                    // SAFETY: as above.
                    let mut er: FfErase = unsafe { std::mem::zeroed() };
                    er.request_id = value as u32;
                    if unsafe { libc::ioctl(fd, UI_BEGIN_FF_ERASE, &mut er) } < 0 {
                        continue;
                    }
                    effects.lock().unwrap().remove(&(er.effect_id as i16));
                    er.retval = 0;
                    unsafe { libc::ioctl(fd, UI_END_FF_ERASE, &er) };
                }
                (EV_FF, id) => {
                    let Some(tx) = &to_page else { continue };
                    let eff = effects.lock().unwrap().get(&(id as i16)).copied();
                    let msg = match eff {
                        // Played (value = repeat count): its length (0: until stopped).
                        Some((strong, weak, len)) if value > 0 => json!({
                            "t": "rumble", "pad": index,
                            "strong": strong as f64 / 65535.0, "weak": weak as f64 / 65535.0,
                            "ms": if len == 0 { 5000 } else { len as u32 * value.max(1) as u32 },
                        }),
                        _ => json!({"t": "rumble", "pad": index, "strong": 0, "weak": 0, "ms": 0}),
                    };
                    let now = std::time::Instant::now();
                    if last.as_ref().is_some_and(|(m, t)| *m == msg && now - *t < RUMBLE_REPEAT) {
                        continue;
                    }
                    last = Some((msg.clone(), now));
                    let _ = tx.send(msg);
                }
                _ => {}
            }
        }
    })?;
    Ok(Pad { file, last: HashMap::new() })
}

impl Pads {
    /// A controller appeared in the browser. `Err`: why it can't be used.
    pub fn add(&mut self, index: u32, session: &str, to_page: Option<LoopSender<Json>>) -> Result<(), String> {
        if self.pads.contains_key(&index) {
            return Ok(());
        }
        match create(session, index, to_page) {
            Ok(p) => {
                tracing::info!("controller {index}: virtual Xbox 360 pad created");
                self.pads.insert(index, p);
                Ok(())
            }
            Err(e) => {
                self.failed.insert(index);
                tracing::warn!("controller {index}: can't create a virtual pad: {e}");
                Err(if e.kind() == std::io::ErrorKind::PermissionDenied || e.raw_os_error() == Some(libc::EACCES) {
                    "no access to /dev/uinput (see docs/guide/controllers.md)".into()
                } else {
                    format!("/dev/uinput: {e}")
                })
            }
        }
    }

    /// Whether a controller in use still needs `add`.
    pub fn missing(&self, index: u32) -> bool {
        !self.pads.contains_key(&index) && !self.failed.contains(&index)
    }

    pub fn remove(&mut self, index: u32) {
        self.failed.remove(&index);
        if self.pads.remove(&index).is_some() {
            tracing::info!("controller {index}: removed");
        }
    }

    pub fn clear(&mut self) {
        self.pads.clear();
        self.failed.clear();
    }

    /// The browser's state of a controller (standard mapping: buttons 0..1,
    /// axes -1..1).
    pub fn update(&mut self, index: u32, buttons: &[f64], axes: &[f64]) {
        let Some(p) = self.pads.get_mut(&index) else { return };
        let b = |i: usize| buttons.get(i).copied().unwrap_or(0.0);
        let a = |i: usize| axes.get(i).copied().unwrap_or(0.0);
        let stick = |v: f64| (v.clamp(-1.0, 1.0) * 32767.0).round() as i32;
        let mut events: Vec<(u16, u16, i32)> = Vec::new();
        for (i, key) in BUTTONS {
            events.push((EV_KEY, key, (b(i) > 0.5) as i32));
        }
        events.push((EV_ABS, ABS_X, stick(a(0))));
        events.push((EV_ABS, ABS_Y, stick(a(1))));
        events.push((EV_ABS, ABS_RX, stick(a(2))));
        events.push((EV_ABS, ABS_RY, stick(a(3))));
        events.push((EV_ABS, ABS_Z, (b(6).clamp(0.0, 1.0) * 255.0).round() as i32));
        events.push((EV_ABS, ABS_RZ, (b(7).clamp(0.0, 1.0) * 255.0).round() as i32));
        let dir = |neg: usize, pos: usize| (b(pos) > 0.5) as i32 - (b(neg) > 0.5) as i32;
        events.push((EV_ABS, ABS_HAT0X, dir(14, 15)));
        events.push((EV_ABS, ABS_HAT0Y, dir(12, 13)));
        let mut out: Vec<u8> = Vec::new();
        for (kind, code, value) in events {
            if p.last.get(&(kind, code)) == Some(&value) {
                continue;
            }
            p.last.insert((kind, code), value);
            push_event(&mut out, kind, code, value);
        }
        if out.is_empty() {
            return;
        }
        push_event(&mut out, EV_SYN, SYN_REPORT, 0);
        if let Err(e) = p.file.write_all(&out) {
            tracing::warn!("controller {index}: {e}");
        }
    }
}

/// struct input_event: timeval (left zero: the kernel stamps it), type,
/// code, value.
fn push_event(out: &mut Vec<u8>, kind: u16, code: u16, value: i32) {
    out.extend_from_slice(&[0u8; 16]);
    out.extend_from_slice(&kind.to_ne_bytes());
    out.extend_from_slice(&code.to_ne_bytes());
    out.extend_from_slice(&value.to_ne_bytes());
}
