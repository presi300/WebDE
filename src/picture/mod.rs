//! A window's way to the browser as a picture: what its surfaces show
//! (surfaces.rs), drawn together (frame.rs, or gpu.rs on the GPU), how it's
//! sent (stream.rs, going by what the connection can carry: net.rs), and
//! encoded (encoder.rs, and video.rs for H.264).

pub mod encoder;
pub mod frame;
pub mod frame_log;
pub mod gpu;
pub mod net;
pub mod pixels;
pub mod stream;
pub mod surfaces;
pub mod video;
