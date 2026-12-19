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
use pw::spa::utils::{Direction, Fraction, Rectangle, SpaTypes};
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
    let mut p = vec![16u8; luma * 3 / 2];
    p[luma..].fill(128);
    p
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
        Format::I420 => (w as i32, VideoFormat::I420),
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
    let shown = latest.clone();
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
            if let Some(p) = Pod::from_bytes(&buffers) {
                let _ = stream.update_params(&mut [p]);
            }
        })
        .process(move |stream, ()| {
            let Some(mut buffer) = stream.dequeue_buffer() else { return };
            let Some(data) = buffer.datas_mut().first_mut() else { return };
            let picture = shown.borrow();
            let size = match data.data() {
                Some(to) if to.len() >= picture.len() => {
                    to[..picture.len()].copy_from_slice(&picture);
                    picture.len()
                }
                _ => 0,
            };
            let chunk = data.chunk_mut();
            *chunk.offset_mut() = 0;
            *chunk.stride_mut() = stride;
            *chunk.size_mut() = size as u32;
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
