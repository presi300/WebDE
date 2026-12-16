//! Sandboxed apps (security-context): Flatpak asks for a socket of its own
//! for each app it starts, and whoever connects there is in the sandbox.
//! What an app there doesn't get is what would let it past it: reading the
//! clipboard without having the keyboard (data-control), and making
//! sockets like these itself.
//!
//! Layer-shell stays: Flatpaks use it for overlays (Discord), and all it
//! gives an app is a place on the screen.

use std::sync::Arc;

use smithay::delegate_security_context;
use smithay::reexports::wayland_server::{Client, DisplayHandle};
use smithay::wayland::security_context::{
    SecurityContext, SecurityContextHandler, SecurityContextListenerSource, SecurityContextState,
};

use crate::session::state::{ClientState, State};

pub fn init(dh: &DisplayHandle) {
    // (The global stays without its handle.)
    SecurityContextState::new::<State, _>(dh, outside);
}

/// The app isn't in a sandbox. (X11 apps count as outside, all of them:
/// they share one connection, and X11 keeps nothing from any of them.)
pub fn outside(client: &Client) -> bool {
    client.get_data::<ClientState>().is_none_or(|c| !c.sandboxed)
}

impl SecurityContextHandler for State {
    fn context_created(&mut self, source: SecurityContextListenerSource, context: SecurityContext) {
        let app = context.app_id.unwrap_or_default();
        tracing::debug!("a sandbox for {app:?} ({})", context.sandbox_engine.as_deref().unwrap_or("unnamed"));
        // The source goes when the sandbox does.
        let inserted = self.loop_handle.insert_source(source, move |stream, _, state| {
            let data = ClientState { sandboxed: true, ..Default::default() };
            if let Err(e) = state.dh.insert_client(stream, Arc::new(data)) {
                tracing::warn!("failed to add sandboxed client {app:?}: {e}");
            }
        });
        if let Err(e) = inserted {
            tracing::warn!("couldn't listen for a sandboxed app: {e}");
        }
    }
}

delegate_security_context!(State);
