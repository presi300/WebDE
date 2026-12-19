//! What a session offers its apps over D-Bus: a bus of their own, the tray
//! and notifications, media controls, and desktop portals.

pub mod dbus;
pub mod media;
pub mod portal;
pub mod portal_access;
pub mod portal_files;
pub mod portal_screen;
pub mod portal_shortcuts;
pub mod tray;
