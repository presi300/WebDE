//! A window's way to the browser as a picture: what its surfaces show
//! (surfaces.rs), drawn together (frame.rs, or gpu.rs on the GPU), how it's
//! sent (stream.rs, going by what the connection can carry: net.rs), and
//! encoded (encoder.rs, and video.rs for H.264 and HEVC, at a bitrate that bitrate.rs
//! says when to change, with the see-through parts apart: shape.rs).

pub mod bitrate;
pub mod encoder;
pub mod frame;
pub mod frame_log;
pub mod gpu;
pub mod lossy;
pub mod net;
pub mod pixels;
pub mod shape;
pub mod still;
pub mod stream;
pub mod surfaces;
pub mod vaapi;
pub mod video;
pub mod vulkan;
pub mod vulkan_frames;
pub mod x264;
pub mod yuv;
