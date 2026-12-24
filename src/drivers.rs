//! GPU drivers brought along by whoever starts WebDE (`WEBDE_DRIVERS`, a folder
//! with Mesa in it), for `nix run` on systems other than NixOS: libraries from
//! Nix look for drivers only in `/run/opengl-driver`, which other systems don't
//! have, and those of the system itself don't go with Nix's libc.
//!
//! The libraries take the drivers' place from the environment. That's for
//! WebDE's own processes and Xwayland, not for apps: the system's apps go with
//! the system's drivers.

use std::path::{Path, PathBuf};

/// The folder, laid out like Mesa's in Nix.
const FOLDER: &str = "WEBDE_DRIVERS";

/// The variables, and what each names inside the folder: for EGL
/// (libglvnd's), GBM and VAAPI.
const PLACES: [(&str, &str); 3] = [
    ("__EGL_VENDOR_LIBRARY_FILENAMES", "share/glvnd/egl_vendor.d/50_mesa.json"),
    ("GBM_BACKENDS_PATH", "lib/gbm"),
    ("LIBVA_DRIVERS_PATH", "lib/dri"),
];

/// Point the libraries at the folder's drivers, except where the user chose
/// others. Call while still single-threaded, before anything is started.
pub fn take_from_env() {
    let Some(folder) = folder() else { return };
    for (var, place) in PLACES {
        if std::env::var_os(var).is_none() {
            // SAFETY: called at the start of main, single-threaded.
            unsafe { std::env::set_var(var, folder.join(place)) };
        }
    }
}

/// The variables set here, with their values (none without the folder).
/// Read back from the environment: the server's sessions inherit them.
pub fn vars() -> Vec<(&'static str, PathBuf)> {
    folder().map(|f| ours(&f, |var| std::env::var_os(var).map(PathBuf::from))).unwrap_or_default()
}

/// What apps mustn't inherit of it.
pub fn not_for_apps() -> impl Iterator<Item = &'static str> {
    vars().into_iter().map(|(var, _)| var).chain([FOLDER])
}

fn folder() -> Option<PathBuf> {
    std::env::var_os(FOLDER).filter(|f| !f.is_empty()).map(PathBuf::from)
}

/// Those of `PLACES` that have the folder's value: others are the user's.
fn ours(folder: &Path, value: impl Fn(&str) -> Option<PathBuf>) -> Vec<(&'static str, PathBuf)> {
    PLACES.iter().map(|(var, place)| (*var, folder.join(place))).filter(|(var, path)| value(var).as_ref() == Some(path)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_users_own_drivers_stay_with_their_apps() {
        let value = |var: &str| match var {
            "GBM_BACKENDS_PATH" => Some(PathBuf::from("/d/lib/gbm")),
            "LIBVA_DRIVERS_PATH" => Some(PathBuf::from("/usr/lib/dri")),
            _ => None,
        };
        assert_eq!(ours(Path::new("/d"), value), [("GBM_BACKENDS_PATH", PathBuf::from("/d/lib/gbm"))]);
    }
}
