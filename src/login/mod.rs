//! Who may use WebDE: one-time links and paired devices, the password that
//! unlocks one that locked, and the login services it trusts. The HTTP side
//! is in server/login.rs.

pub mod access;
pub mod assistants;
pub mod password;
pub mod trust;
