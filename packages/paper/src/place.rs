//! Where Paperboard keeps things on this computer.
use std::{
    env,
    ffi::OsString,
    fmt::Display,
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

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

/// What the registry calls this kind of computer.
pub fn system() -> &'static str {
    match (env::consts::OS, env::consts::ARCH) {
        ("linux", "x86_64") => "linux-x64",
        ("linux", "aarch64") => "linux-arm64",
        ("macos", "x86_64") => "macos-x64",
        ("macos", "aarch64") => "macos-arm64",
        ("windows", "x86_64") => "windows-x64",
        ("windows", "aarch64") => "windows-arm64",
        ("android", "x86_64") => "android-x64",
        ("android", "aarch64") => "android-arm64",
        _ => "other",
    }
}

/// What people call a system that Rust names `os`, as `env::consts::OS` does.
pub fn system_name(os: &str) -> &str {
    match os {
        "linux" => "Linux",
        "macos" => "macOS",
        "windows" => "Windows",
        "android" => "Android",
        other => other,
    }
}

/// Paperboard's own folder: `PAPERBOARD_DIR`, or this account's.
pub fn home() -> io::Result<PathBuf> {
    match env::var_os("PAPERBOARD_DIR") {
        Some(dir) if !dir.is_empty() => Ok(dir.into()),
        _ => home_of(&account()?, |name| env::var_os(name)),
    }
}

fn account() -> io::Result<PathBuf> {
    env::home_dir().ok_or_else(|| io::Error::other("this account has no home folder"))
}

/// The one of the account whose home folder this is: `.paperboard` in it, or where Settings moved it.
/// `var` is that account's environment.
pub fn home_of(home: &Path, var: impl Fn(&str) -> Option<OsString>) -> io::Result<PathBuf> {
    Ok(read(&file_of(home, var))?.map_or_else(|| home.join(".paperboard"), |own| own.dir))
}

/// v0.5's file that says where it is, once it isn't in the usual place.
pub fn location_file() -> io::Result<PathBuf> {
    Ok(file_of(&account()?, |name| env::var_os(name)))
}

/// What that says, if there is one.
pub fn location() -> io::Result<Option<Location>> {
    read(&location_file()?)
}

/// Whether it's to go somewhere else before anything opens it. One that `PAPERBOARD_DIR` names never is.
pub fn is_to_move() -> io::Result<bool> {
    let is_named = env::var_os("PAPERBOARD_DIR").is_some_and(|dir| !dir.is_empty());
    Ok(!is_named && location()?.is_some_and(|own| own.move_to.is_some() || own.switch_to.is_some()))
}

fn file_of(home: &Path, var: impl Fn(&str) -> Option<OsString>) -> PathBuf {
    let (name, usual) = if cfg!(windows) {
        ("APPDATA", "AppData/Roaming")
    } else if cfg!(target_os = "macos") {
        ("", "Library/Application Support")
    } else {
        ("XDG_CONFIG_HOME", ".config")
    };
    let settings = var(name).filter(|folder| !folder.is_empty()).map_or_else(|| home.join(usual), PathBuf::from);
    settings.join("Paperboard").join("location.json")
}

fn read(moved: &Path) -> io::Result<Option<Location>> {
    let wrong = |why: &dyn Display| io::Error::other(format!("{} doesn't say where Paperboard's files are: {why}", moved.display()));
    match fs::read(moved) {
        Ok(said) => {
            let own: Location = serde_json::from_slice(&said).map_err(|error| wrong(&error))?;
            // Never looked for in a place that depends on where this was started
            let is_full = [Some(&own.dir), own.move_to.as_ref(), own.switch_to.as_ref()].into_iter().flatten().all(|dir| dir.is_absolute());
            if is_full { Ok(Some(own)) } else { Err(wrong(&"it isn't a full path")) }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(wrong(&error)),
    }
}

/// Where Paperboard's folder is, and where it's to go next: with everything in it, or to use what's there.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    pub dir: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub move_to: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub switch_to: Option<PathBuf>,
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

/// macOS takes 103 bytes, and `Listener` first makes a socket under a name of up to 13 more.
const LONGEST: usize = 90;

/// A number for a path, the same in every version (FNV-1a).
fn name_of(path: &Path) -> u64 {
    path.as_os_str().as_encoded_bytes().iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(*byte)).wrapping_mul(0x100_0000_01b3))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_that_was_moved_is_found() {
        let home = tempfile::tempdir().unwrap();
        let settings = home.path().join("settings");
        let find = || home_of(home.path(), |_| (!cfg!(target_os = "macos")).then(|| settings.clone().into()));
        let settings = if cfg!(target_os = "macos") { home.path().join("Library/Application Support") } else { settings.clone() };
        assert_eq!(find().unwrap(), home.path().join(".paperboard"));
        fs::create_dir_all(settings.join("Paperboard")).unwrap();
        let say = |text: String| fs::write(settings.join("Paperboard/location.json"), text).unwrap();
        let moved = home.path().join("other");
        say(serde_json::json!({ "dir": moved, "moveTo": home.path() }).to_string());
        assert_eq!(find().unwrap(), moved);
        // An empty Paperboard in the usual place would look as if everything was lost
        for wrong in ["", "{}", r#"{"dir":"other"}"#] {
            say(wrong.into());
            find().unwrap_err();
        }
    }

    #[test]
    fn a_deep_folder_still_has_a_socket() {
        let short = Path::new("/home/a/.paperboard");
        assert_eq!(socket(short), short.join("sockets/daemon-v1.sock"));
        let deep = Path::new("/home/a").join("b".repeat(120));
        assert!(env::var_os("XDG_RUNTIME_DIR").is_none() || socket(&deep).as_os_str().len() < 104);
        assert_eq!(name_of(Path::new("a")), 0xaf63_dc4c_8601_ec8c);
    }

    #[tokio::test]
    async fn a_program_can_listen_in_a_folder_of_any_depth() {
        let home = tempfile::tempdir().unwrap();
        let used = home.path().as_os_str().len() + "//s".len();
        for length in used + 1..=LONGEST {
            let folder = home.path().join("b".repeat(length - used));
            fs::create_dir(&folder).unwrap();
            let socket = reachable(&folder.join("s"));
            assert_eq!(socket.as_os_str().len(), length);
            crate::local::Listener::bind(&socket).unwrap_or_else(|error| panic!("{length}: {error}")).close().unwrap();
        }
    }
}
