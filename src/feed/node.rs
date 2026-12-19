//! A PipeWire node that gives apps video: what a camera or a shared screen is
//! to them. It's
//! always the same size, and sets its own pace: an app gets a picture when
//! one comes from the browser.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use pipewire as pw;
use pw::properties::PropertiesBox;
use pw::spa::param::ParamType;
use pw::spa::param::format::{FormatProperties, MediaSubtype, MediaType};
use pw::spa::param::video::VideoFormat;
use pw::spa::pod::{Object, Pod, Property, Value, serialize::PodSerializer};
use pw::spa::sys::{SPA_META_Header, spa_buffer, spa_buffer_find_meta_data, spa_meta_header};
use pw::spa::utils::{Direction, Fraction, Id, Rectangle, SpaTypes};
use pw::stream::{StreamFlags, StreamRc, StreamState};

use super::{Event, Format};

enum Cmd {
    /// A picture, of the node's format and size.
    Picture(Vec<u8>),
    /// The last one again.
    Again,
    Stop,
}

pub struct Node {
    tx: pw::channel::Sender<Cmd>,
    thread: Option<std::thread::JoinHandle<()>>,
}

fn pod(object: Object) -> Vec<u8> {
    PodSerializer::serialize(std::io::Cursor::new(Vec::new()), &Value::Object(object)).expect("a pod in memory").0.into_inner()
}

/// A black picture.
pub fn black(format: Format, (w, h): (u32, u32)) -> Vec<u8> {
    let luma = (w * h) as usize;
    if format == Format::Bgrx {
        return vec![0; luma * 4];
    }
    [16, 128].repeat(luma)
}

impl Node {
    /// `events` is called from the node's thread.
    pub fn start(props: &[(&str, &str)], format: Format, size: (u32, u32), fps: u32, events: impl Fn(Event) + Send + 'static) -> Result<Node, String> {
        let props: Vec<(String, String)> = props.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let (tx, rx) = pw::channel::channel();
        let (ready, started) = std::sync::mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("video-node".into())
            .spawn(move || {
                let events = Rc::new(events);
                match run(props, format, size, fps, events.clone(), rx, &ready) {
                    Ok(true) => events(Event::Gone),
                    Ok(false) => {}
                    Err(e) => {
                        let _ = ready.send(Err(e.to_string()));
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        started.recv().map_err(|_| "its thread ended".to_string())??;
        Ok(Node { tx, thread: Some(thread) })
    }

    pub fn show(&self, picture: Vec<u8>) {
        let _ = self.tx.send(Cmd::Picture(picture));
    }

    pub fn again(&self) {
        let _ = self.tx.send(Cmd::Again);
    }
}

impl Drop for Node {
    fn drop(&mut self) {
        let _ = self.tx.send(Cmd::Stop);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// Put a picture into a buffer of PipeWire's, with its header: when it was
/// taken, and its number.
///
/// # Safety
/// `buffer` is null, or one just taken from the stream and not given back.
unsafe fn fill(buffer: *mut spa_buffer, picture: &[u8], stride: i32, sequence: u64) {
    unsafe {
        let Some(b) = buffer.as_ref() else { return };
        let header = spa_buffer_find_meta_data(buffer, SPA_META_Header, size_of::<spa_meta_header>()).cast::<spa_meta_header>();
        if let Some(header) = header.as_mut() {
            let mut t = libc::timespec { tv_sec: 0, tv_nsec: 0 };
            libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut t);
            *header = spa_meta_header { flags: 0, offset: 0, pts: t.tv_sec * 1_000_000_000 + t.tv_nsec, dts_offset: 0, seq: sequence };
        }
        if b.n_datas == 0 {
            return;
        }
        let Some(data) = b.datas.as_ref() else { return };
        let fits = !data.data.is_null() && data.maxsize as usize >= picture.len();
        if fits {
            std::ptr::copy_nonoverlapping(picture.as_ptr(), data.data.cast::<u8>(), picture.len());
        }
        if let Some(chunk) = data.chunk.as_mut() {
            chunk.offset = 0;
            chunk.stride = stride;
            chunk.size = if fits { picture.len() as u32 } else { 0 };
        }
    }
}

/// Runs until the node is dropped, or PipeWire ends (true).
fn run(
    props: Vec<(String, String)>,
    format: Format,
    size: (u32, u32),
    fps: u32,
    events: Rc<impl Fn(Event) + 'static>,
    rx: pw::channel::Receiver<Cmd>,
    ready: &std::sync::mpsc::Sender<Result<(), String>>,
) -> Result<bool, pw::Error> {
    pw::init();
    let mainloop = pw::main_loop::MainLoopRc::new(None)?;
    let context = pw::context::ContextRc::new(&mainloop, None)?;
    let core = context.connect_rc(None)?;
    let mut p = PropertiesBox::new();
    for (k, v) in props {
        p.insert(k, v);
    }
    let stream = StreamRc::new(core.clone(), "webde-video", p)?;
    let (w, h) = size;
    // Black until there is a picture.
    let latest = Rc::new(RefCell::new(black(format, size)));
    let bytes = latest.borrow().len();
    let (stride, video) = match format {
        Format::Yuy2 => (w as i32 * 2, VideoFormat::YUY2),
        Format::Bgrx => (w as i32 * 4, VideoFormat::BGRx),
    };
    let gone = Rc::new(Cell::new(false));
    let _core = core
        .add_listener_local()
        .error({
            let (mainloop, gone) = (mainloop.clone(), gone.clone());
            move |id, _, res, message| {
                tracing::debug!("PipeWire: {message} ({res})");
                // Its end. (Other errors are about one request.)
                if id == pw::core::PW_ID_CORE && res == -libc::EPIPE {
                    gone.set(true);
                    mainloop.quit();
                }
            }
        })
        .register();
    let (streaming, ready_said) = (Cell::new(false), Cell::new(false));
    let (shown, sequence) = (latest.clone(), Cell::new(0));
    let _listener = stream
        .add_local_listener_with_user_data(())
        .state_changed(move |stream, (), _, new| {
            // Connected: PipeWire has the node.
            if matches!(new, StreamState::Paused) && !ready_said.replace(true) {
                events(Event::Ready(stream.node_id()));
            }
            let on = matches!(new, StreamState::Streaming);
            if streaming.replace(on) != on {
                events(Event::Used(on));
            }
        })
        .param_changed(move |stream, (), id, param| {
            if id != ParamType::Format.as_raw() || param.is_none() {
                return;
            }
            let int = |key: u32, v: i32| Property::new(key, Value::Int(v));
            let buffers = pod(Object {
                type_: SpaTypes::ObjectParamBuffers.as_raw(),
                id: ParamType::Buffers.as_raw(),
                properties: vec![
                    int(pw::spa::sys::SPA_PARAM_BUFFERS_buffers, 4),
                    int(pw::spa::sys::SPA_PARAM_BUFFERS_blocks, 1),
                    int(pw::spa::sys::SPA_PARAM_BUFFERS_size, bytes as i32),
                    int(pw::spa::sys::SPA_PARAM_BUFFERS_stride, stride),
                ],
            });
            // Each picture comes with a header, as a real camera's do: Chromium
            // 152 (in Electron 44) reads it without looking if there is one,
            // and crashes.
            let header = pod(Object {
                type_: SpaTypes::ObjectParamMeta.as_raw(),
                id: ParamType::Meta.as_raw(),
                properties: vec![
                    Property::new(pw::spa::sys::SPA_PARAM_META_type, Value::Id(Id(pw::spa::sys::SPA_META_Header))),
                    int(pw::spa::sys::SPA_PARAM_META_size, size_of::<spa_meta_header>() as i32),
                ],
            });
            if let (Some(b), Some(h)) = (Pod::from_bytes(&buffers), Pod::from_bytes(&header)) {
                let _ = stream.update_params(&mut [b, h]);
            }
        })
        .process(move |stream, ()| {
            // SAFETY: the buffer is ours from here until it's queued again
            // (None: no free one), on this thread.
            unsafe {
                let buffer = stream.dequeue_raw_buffer();
                if buffer.is_null() {
                    return;
                }
                fill((*buffer).buffer, &shown.borrow(), stride, sequence.replace(sequence.get() + 1));
                stream.queue_raw_buffer(buffer);
            }
        })
        .register()?;
    let format = pod(pw::spa::pod::object!(
        SpaTypes::ObjectParamFormat,
        ParamType::EnumFormat,
        pw::spa::pod::property!(FormatProperties::MediaType, Id, MediaType::Video),
        pw::spa::pod::property!(FormatProperties::MediaSubtype, Id, MediaSubtype::Raw),
        pw::spa::pod::property!(FormatProperties::VideoFormat, Id, video),
        pw::spa::pod::property!(FormatProperties::VideoSize, Rectangle, Rectangle { width: w, height: h }),
        pw::spa::pod::property!(FormatProperties::VideoFramerate, Fraction, Fraction { num: fps, denom: 1 }),
    ));
    stream.connect(Direction::Output, None, StreamFlags::MAP_BUFFERS | StreamFlags::DRIVER, &mut [Pod::from_bytes(&format).expect("a pod we made")])?;
    let _rx = rx.attach(mainloop.loop_(), {
        let mainloop = mainloop.clone();
        let stream = stream.clone();
        move |cmd| {
            match cmd {
                Cmd::Picture(p) if p.len() == bytes => *latest.borrow_mut() = p,
                Cmd::Picture(_) | Cmd::Again => {}
                Cmd::Stop => return mainloop.quit(),
            }
            // The node sets the pace: a picture comes, the app gets it.
            if stream.is_driving() && matches!(stream.state(), StreamState::Streaming) {
                let _ = stream.trigger_process();
            }
        }
    });
    let _ = ready.send(Ok(()));
    mainloop.run();
    Ok(gone.get())
}
