//! Java on Android. Paperboard's registry has Java as it's built for Linux, which Android runs with Linux's C
//! library and its loader, both of which the app brings. Nothing that's unpacked can be run by itself there, so
//! the app's launcher stands where Java has its programs, and has that loader run them (`apps/android/launcher`).
#[cfg(unix)]
use std::fs;
use std::{env, path::Path};

#[cfg(unix)]
use anyhow::Context;
use anyhow::Result;
use paper::place;

/// In the folder of packages: a link to the libraries that came with the app, which each of its updates moves.
#[cfg(unix)]
const NATIVE: &str = ".native";

fn is_java(name: &str) -> bool {
    name.strip_prefix("java-").is_some_and(|version| version.parse::<u32>().is_ok())
}

/// What the registry calls the kind of computer that a package is got for.
pub fn system(name: &str) -> &'static str {
    match (cfg!(target_os = "android") && is_java(name), env::consts::ARCH) {
        (true, "aarch64") => "linux-arm64",
        (true, "x86_64") => "linux-x64",
        _ => place::system(),
    }
}

/// Points at the app's libraries, which are where this program is.
pub fn point(packages: &Path) -> Result<()> {
    #[cfg(unix)]
    if cfg!(target_os = "android") {
        let own = env::current_exe().context("can't tell where this program is")?;
        fs::create_dir_all(packages)?;
        replace(&packages.join(NATIVE), own.parent().context("this program has no folder")?)?;
    }
    #[cfg(not(unix))]
    let _ = packages;
    Ok(())
}

/// Makes a package that was just unpacked one that runs here. `packages` is where it's going.
pub fn prepare(name: &str, folder: &Path, packages: &Path) -> Result<()> {
    #[cfg(unix)]
    if cfg!(target_os = "android") && is_java(name) {
        stand_in(folder, &packages.join(NATIVE).join("libjavashim.so"))?;
    }
    #[cfg(not(unix))]
    let _ = (name, folder, packages);
    Ok(())
}

#[cfg(unix)]
fn replace(link: &Path, to: &Path) -> Result<()> {
    match fs::remove_file(link) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error).with_context(|| format!("can't replace {}", link.display())),
        _ => {}
    }
    std::os::unix::fs::symlink(to, link).with_context(|| format!("can't link {}", link.display()))
}

/// Puts the launcher where Java's programs are, each of which it finds beside itself as `<name>.real`.
#[cfg(unix)]
fn stand_in(java: &Path, launcher: &Path) -> Result<()> {
    // Java 8 has what runs in `jre`, beside what only someone who writes Java needs
    let jre = java.join("jre");
    let home = if jre.is_dir() { &jre } else { java };
    for program in ["bin/java", "lib/jspawnhelper"] {
        let at = home.join(program);
        if !at.is_file() {
            continue;
        }
        let mut real = at.clone().into_os_string();
        real.push(".real");
        fs::rename(&at, real).with_context(|| format!("can't move {}", at.display()))?;
        replace(&at, launcher)?;
    }
    if home != java {
        replace(&java.join("bin/java"), launcher)?;
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn the_launcher_stands_at_every_program_that_java_starts() {
        let folder = tempfile::tempdir().unwrap();
        // Java 8's, and one after it
        for (name, programs) in [("8", &["bin/java", "jre/bin/java"][..]), ("21", &["bin/java", "lib/jspawnhelper"][..])] {
            let java = folder.path().join(name);
            for program in programs {
                fs::create_dir_all(java.join(program).parent().unwrap()).unwrap();
                fs::write(java.join(program), program).unwrap();
            }
            stand_in(&java, Path::new("/the/launcher")).unwrap();
            for program in programs {
                assert_eq!(fs::read_link(java.join(program)).unwrap(), Path::new("/the/launcher"), "{name}: {program}");
            }
        }
        let moved = |at: &str| fs::read_to_string(folder.path().join(at)).unwrap();
        assert_eq!(moved("8/jre/bin/java.real"), "jre/bin/java");
        assert_eq!(moved("21/bin/java.real"), "bin/java");
        assert_eq!(moved("21/lib/jspawnhelper.real"), "lib/jspawnhelper");
    }
}
