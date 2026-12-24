//! Where Paperboard keeps things on this computer.
use std::{
    env, fs,
    path::{Path, PathBuf},
};

/// What a panel is started with: the socket to connect to, its one-time token, and the folder it
/// keeps its data in.
pub const SOCKET_VAR: &str = "PAPERBOARD_SOCKET";
pub const TOKEN_VAR: &str = "PAPERBOARD_TOKEN";
pub const DATA_VAR: &str = "PAPERBOARD_PANEL_DATA";
/// The file its settings are in, and the folder of what several panels run, such as Java.
pub const SETTINGS_VAR: &str = "PAPERBOARD_PANEL_SETTINGS";
pub const PACKAGES_VAR: &str = "PAPERBOARD_PACKAGES";
/// And for programs that outlive it (`keep`): the program that keeps them, the folder theirs are
/// in, and whether they end with the app.
pub const KEEPER_VAR: &str = "PAPERBOARD_KEEPER";
pub const KEEP_VAR: &str = "PAPERBOARD_KEEP";
pub const WITH_APP_VAR: &str = "PAPERBOARD_WITH_APP";

/// What the daemon exits with when one from before v0.6 has its folder open.
pub const OLDER_RUNS: u8 = 3;

/// Paperboard's own folder: `PAPERBOARD_DIR`, or `.paperboard` at home.
pub fn home() -> Option<PathBuf> {
    match env::var_os("PAPERBOARD_DIR") {
        Some(dir) if !dir.is_empty() => Some(dir.into()),
        _ => env::home_dir().map(|home| home.join(".paperboard")),
    }
}

/// The daemon's socket. v0.5 keeps its own in the same folder, under other names.
pub fn socket(home: &Path) -> PathBuf {
    reachable(&home.join("sockets/daemon-v1.sock"))
}

/// Where a socket is that belongs at this path. Systems take about 100 bytes, and a folder can be
/// deeper than that. The other place is private too.
pub fn reachable(socket: &Path) -> PathBuf {
    let private = env::var_os(if cfg!(target_os = "macos") { "TMPDIR" } else { "XDG_RUNTIME_DIR" });
    match private {
        Some(folder) if socket.as_os_str().len() > LONGEST => Path::new(&folder).join(format!("paperboard-{:016x}.sock", name_of(socket))),
        _ => socket.into(),
    }
}

/// The folder of a package, such as `java-21`, that its `bin` is in. `None` when it isn't here.
pub fn package(packages: &Path, name: &str) -> Option<PathBuf> {
    /// Some archives have folders around it: Java's on macOS has `Contents/Home`.
    fn look(folder: PathBuf, deeper: u32) -> Option<PathBuf> {
        if folder.join("bin").is_dir() {
            return Some(folder);
        }
        let inside = fs::read_dir(folder).ok().filter(|_| deeper > 0)?;
        inside.flatten().filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir())).find_map(|entry| look(entry.path(), deeper - 1))
    }
    look(packages.join(name), 4)
}

const LONGEST: usize = 96;

/// A number for a path, the same in every version (FNV-1a).
fn name_of(path: &Path) -> u64 {
    path.as_os_str().as_encoded_bytes().iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(*byte)).wrapping_mul(0x100_0000_01b3))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_deep_folder_still_has_a_socket() {
        let short = Path::new("/home/a/.paperboard");
        assert_eq!(socket(short), short.join("sockets/daemon-v1.sock"));
        let deep = Path::new("/home/a").join("b".repeat(120));
        assert!(env::var_os("XDG_RUNTIME_DIR").is_none() || socket(&deep).as_os_str().len() < 104);
        assert_eq!(name_of(Path::new("a")), 0xaf63_dc4c_8601_ec8c);
    }
}
