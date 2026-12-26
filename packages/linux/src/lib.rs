//! Programs that are only made for Linux on Intel, on a Mac. Each runs in a small Linux of its own, which is there
//! for as long as the program is and looks like it from outside: it has the same input, output, signals and end. What
//! it's given of the Mac's files is where it is on the Mac, and its ports are the Mac's.
//!
//! macOS only lets a program make one that's signed with `com.apple.security.virtualization`, as a panel is that has it
//! in its `entitlements.plist`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code, reason = "only a Mac has use for them, and they're tested everywhere"))]
mod boot;
#[cfg_attr(not(target_os = "macos"), allow(dead_code, reason = "only a Mac has use for it, and it's tested everywhere"))]
mod forward;
#[cfg(target_os = "macos")]
mod machine;
#[cfg(target_os = "macos")]
mod run;

use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, ExitCode},
};

use anyhow::{Context, Result, ensure};
use fetch::{Check, Progress};

/// What a program is told first, to be `main` here.
pub const COMMAND: &str = "linux";

struct Source {
    name: &'static str,
    address: &'static str,
    sha512: &'static str,
    bytes: u64,
}

/// The kernel and what it starts with are Alpine's, for the Mac's own processor.
const ALPINE: [Source; 3] = if cfg!(target_arch = "aarch64") {
    [
        Source {
            name: "kernel",
            address: "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/aarch64/netboot-3.25.1/vmlinuz-virt",
            sha512: "807e4b98af34335f9422368be1aa7962f5e8400edf2c55c3f2c428df09ebf0c9f4f69ad567fb5db0ae849fc31a24fe643bc703252a368bf34b0d4c1e8f738faa",
            bytes: 11_076_096,
        },
        Source {
            name: "files",
            address: "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/aarch64/netboot-3.25.1/initramfs-virt",
            sha512: "11484bb601d57e34df40159beeec455fe4bdf2abe5fda9e92781152347d03746fb5cc610a5030de068f18eda29332125d194ebc69927020e45f8b79d9059f9b2",
            bytes: 9_352_030,
        },
        Source {
            name: "modules",
            address: "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/aarch64/netboot-3.25.1/modloop-virt",
            sha512: "d13b3ab87b1c864e8c53665e0203e36da2321a2b7b613629575f6f25d8b75a4c533dce4a66088b450cd7f6fe626bff3c37d64975df366ceabc19253c8a494fd1",
            bytes: 17_428_480,
        },
    ]
} else {
    [
        Source {
            name: "kernel",
            address: "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/netboot-3.25.1/vmlinuz-virt",
            sha512: "7dcdb1bbddc9266d435fa6306caa41904d548482bec3456dcf2dbe0881b46379ba0b3b1e581d3707cfdd1b89823bccfb777d8ca7cf4a89883557f60af474df3b",
            bytes: 13_521_408,
        },
        Source {
            name: "files",
            address: "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/netboot-3.25.1/initramfs-virt",
            sha512: "3bfcd8aa20648c825b654278c110ca9f1d52003a1c70b9051a0ab348bf9bae54e267fbf69fa7e72176ca16f31ba9805483f3e1705189f2799016aeb537106f27",
            bytes: 9_621_066,
        },
        Source {
            name: "modules",
            address: "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/netboot-3.25.1/modloop-virt",
            sha512: "3fa68f836cf7e377a067c609029887aea9cf813008903fe57ea6359c8ecb11104494a378797e3b4d867b912ce0148fe9738769422d8ea38c94e29aa9189f77dc",
            bytes: 22_609_920,
        },
    ]
};

/// What programs find in it is Debian's, for Intel.
const DEBIAN: Source = Source {
    name: "debian",
    address: "https://github.com/debuerreotype/docker-debian-artifacts/raw/487d9833dca11a746bb161bf9c7d7277a17c41b3/trixie/slim/oci/blobs/rootfs.tar.gz",
    sha512: "095118ddd0828ce26cf62502bf65fa0a5b4e89b8d605695d7c0a93646b6a18bce6904d3afdfad975ad2d0a86a66be39b41aae8f97a1c84f4d09139f455d1dc79",
    bytes: 29_929_815,
};

/// The folder of this very one in `folder`. Another version of Paperboard may have others.
fn place(folder: &Path) -> PathBuf {
    folder.join(format!("{}-{}", &ALPINE[0].sha512[..8], &DEBIAN.sha512[..8]))
}

/// Why this computer can't have one.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Lacks {
    /// It's not a Mac, or one that's too old.
    Mac,
    /// What runs programs for Intel, before macOS 27.
    Rosetta,
}

pub fn can() -> Result<(), Lacks> {
    #[cfg(target_os = "macos")]
    return machine::can();
    #[cfg(not(target_os = "macos"))]
    Err(Lacks::Mac)
}

/// Whether what it takes is in this folder.
pub fn is_here(folder: &Path) -> bool {
    place(folder).is_dir()
}

/// Gets what it takes into this folder.
pub async fn get(folder: &Path, mut progress: impl FnMut(Progress)) -> Result<()> {
    let (own, new) = (place(folder), folder.join("new"));
    if new.exists() {
        fs::remove_dir_all(&new)?;
    }
    fs::create_dir_all(&new)?;
    let all: Vec<_> = ALPINE.iter().chain([&DEBIAN]).collect();
    let of = all.iter().map(|own| own.bytes).sum();
    let mut had = 0;
    for Source { name, address, sha512, bytes } in all {
        let hear = |now: Progress| progress(Progress { bytes: had + now.bytes, of: Some(of) });
        fetch::file(address, &new.join(name), &Check::Sha512((*sha512).into()), hear).await?;
        had += bytes;
    }
    let into = new.clone();
    tokio::task::spawn_blocking(move || unpack(&into)).await??;
    // Older ones may still run, and have all that they need in memory or open
    for old in fs::read_dir(folder)?.flatten().map(|old| old.path()).filter(|old| *old != new) {
        fs::remove_dir_all(old)?;
    }
    Ok(fs::rename(new, own)?)
}

fn unpack(folder: &Path) -> Result<()> {
    let (kernel, packed, root) = (folder.join("kernel"), folder.join(DEBIAN.name), folder.join("root"));
    fs::write(&kernel, boot::kernel(&fs::read(&kernel)?)?)?;
    fs::create_dir(&root)?;
    let went = Command::new("/usr/bin/tar").arg("-xzf").arg(&packed).arg("-C").arg(&root).output()?;
    ensure!(went.status.success(), "{}", String::from_utf8_lossy(&went.stderr).trim());
    Ok(fs::remove_file(packed)?)
}

/// What a program has of the Mac.
pub struct Given<'a> {
    /// Folders that it can change, and what it only reads.
    pub folders: &'a [&'a Path],
    pub ports: &'a [u16],
    /// Those that only this computer reaches.
    pub private: &'a [u16],
    /// The columns and rows of the terminal that it's in, if it's in one.
    pub terminal: Option<(u16, u16)>,
}

/// The command that runs another one in a small Linux. `folder` is where `get` put what it takes. The program that
/// asks for this has to know `COMMAND`.
pub fn within(folder: &Path, command: &Command, given: &Given) -> Result<Command> {
    let mut own = Command::new(std::env::current_exe()?);
    let runs_in = command.get_current_dir().context("it runs in no folder")?;
    own.current_dir(runs_in).arg(COMMAND).arg(place(folder));
    for path in given.folders {
        own.arg("--folder").arg(path);
    }
    for (word, ports) in [("--port", given.ports), ("--private", given.private)] {
        for port in ports {
            own.args([word, &port.to_string()]);
        }
    }
    if let Some((columns, rows)) = given.terminal {
        own.args(["--terminal", &format!("{columns} {rows}")]);
    }
    // Only the names: others on the computer can read what a program is started with
    for (name, value) in command.get_envs() {
        if let Some(value) = value {
            own.arg("--env").arg(name).env(name, value);
        }
    }
    own.arg("--").arg(command.get_program()).args(command.get_args());
    Ok(own)
}

/// What a program does that was started with `COMMAND`, and the rest of its words.
pub fn main(words: impl Iterator<Item = String>) -> ExitCode {
    #[cfg(target_os = "macos")]
    return run::run(words).unwrap_or_else(|error| {
        println!("Linux didn't start: {error:#}");
        ExitCode::FAILURE
    });
    #[cfg(not(target_os = "macos"))]
    {
        println!("Only a Mac runs this in Linux: {}", words.collect::<Vec<_>>().join(" "));
        ExitCode::FAILURE
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_says_no_secret_in_its_words() {
        let mut command = Command::new("server");
        command.current_dir("/srv/a b").args(["--port", "1"]).env("PASSWORD", "secret").env_remove("PATH");
        let given = Given { folders: &[Path::new("/srv/a b")], ports: &[34197], private: &[34198], terminal: Some((80, 24)) };
        let own = within(Path::new("/linux"), &command, &given).unwrap();
        let words: Vec<_> = own.get_args().map(|own| own.to_string_lossy()).collect();
        assert_eq!(
            words[2..],
            ["--folder", "/srv/a b", "--port", "34197", "--private", "34198", "--terminal", "80 24", "--env", "PASSWORD", "--", "server", "--port", "1"]
        );
        assert!(own.get_envs().eq([("PASSWORD".as_ref(), Some("secret".as_ref()))]));
        assert_eq!(own.get_current_dir(), command.get_current_dir());
    }
}
