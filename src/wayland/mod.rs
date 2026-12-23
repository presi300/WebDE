//! The Wayland protocols apps speak, one file each (the core ones are in
//! session/state.rs), and X11 apps through Xwayland.

pub mod app_sessions;
pub mod clipboard;
pub mod dnd;
pub mod extras;
pub mod focus;
pub mod foreign;
pub mod layer;
pub mod protocols;
pub mod sandbox;
pub mod timing;
pub mod toplevel_drag;
pub mod toplevel_icon;
pub mod upload;
pub mod xdnd;
pub mod xwayland;
pub mod yuv;
