//! Opening Paperboard when someone signs in to their computer.
use std::{
    env, io,
    path::{Path, PathBuf},
};

/// From now on, or not anymore.
pub fn set(on: bool) -> io::Result<()> {
    // An AppImage's own program is in a folder that's only there while it runs
    let program = env::var_os("APPIMAGE").map_or_else(env::current_exe, |image| Ok(PathBuf::from(image)))?;
    keep(on.then_some(program.as_path()))
}

#[cfg(windows)]
fn keep(program: Option<&Path>) -> io::Result<()> {
    const NAME: &str = "Paperboard";
    let key = windows_registry::CURRENT_USER.create(r"Software\Microsoft\Windows\CurrentVersion\Run").map_err(io::Error::from)?;
    match program {
        Some(program) => key.set_string(NAME, format!("\"{}\"", program.display())).map_err(io::Error::from),
        None if key.get_type(NAME).is_err() => Ok(()),
        None => key.remove_value(NAME).map_err(io::Error::from),
    }
}

#[cfg(unix)]
fn keep(program: Option<&Path>) -> io::Result<()> {
    use std::fs;

    let folder = if cfg!(target_os = "macos") { dirs::home_dir().map(|home| home.join("Library/LaunchAgents")) } else { dirs::config_dir() };
    let folder = folder.ok_or_else(|| io::Error::other("this account has no home folder"))?;
    let file = folder.join(if cfg!(target_os = "macos") { "dev.paperboard.app.plist" } else { "autostart/dev.paperboard.paperboard.desktop" });
    let Some(program) = program else {
        return match fs::remove_file(&file) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
    };
    fs::create_dir_all(file.parent().unwrap_or(&folder))?;
    fs::write(file, entry(program))
}

/// The same file as v0.5's.
#[cfg(all(unix, not(target_os = "macos")))]
fn entry(program: &Path) -> String {
    let mut quoted = String::new();
    for letter in program.to_string_lossy().chars() {
        if matches!(letter, '"' | '`' | '$' | '\\') {
            quoted.push('\\');
        }
        quoted.push(letter);
    }
    format!("[Desktop Entry]\nType=Application\nName=Paperboard\nExec=\"{quoted}\"\nX-GNOME-Autostart-enabled=true\n")
}

#[cfg(target_os = "macos")]
fn entry(program: &Path) -> String {
    let program = program.to_string_lossy().replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>dev.paperboard.app</string>
    <key>ProgramArguments</key>
    <array>
        <string>{program}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>
"#
    )
}

#[cfg(all(test, unix, not(target_os = "macos")))]
mod tests {
    use super::*;

    #[test]
    fn a_program_with_an_odd_name_starts() {
        assert!(entry(Path::new(r#"/opt/a "b"/$x"#)).contains("\nExec=\"/opt/a \\\"b\\\"/\\$x\"\n"));
    }
}
