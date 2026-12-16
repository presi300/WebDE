//! A window's way to the browser as a picture: its buffers composed
//! (frame.rs, or gpu.rs on the GPU), how it's sent (stream.rs), and H.264
//! (video.rs).

pub mod frame;
pub mod gpu;
pub mod stream;
pub mod video;
