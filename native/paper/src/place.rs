//! Where Paperboard keeps things on this computer.
use std::{
    env,
    path::{Path, PathBuf},
};

/// What a panel is started with: the socket to connect to, its one-time token, and the folder it
/// keeps its data in.
pub const SOCKET_VAR: &str = "PAPERBOARD_SOCKET";
pub const TOKEN_VAR: &str = "PAPERBOARD_TOKEN";
pub const DATA_VAR: &str = "PAPERBOARD_PANEL_DATA";

/// Paperboard's own folder: `PAPERBOARD_DIR`, or `.paperboard` at home.
pub fn home() -> Option<PathBuf> {
    match env::var_os("PAPERBOARD_DIR") {
        Some(dir) if !dir.is_empty() => Some(dir.into()),
        _ => env::home_dir().map(|home| home.join(".paperboard")),
    }
}

/// The daemon's socket. v0.5 keeps its own in the same folder, under other names.
pub fn socket(home: &Path) -> PathBuf {
    home.join("sockets/daemon-v1.sock")
}
