//! The disks that are plugged into this computer: USB drives, memory cards, and a second disk for
//! someone's files. Neither the one the system runs from, nor what a system mounts for itself.
//!
//! Windows doesn't say which there are so far, so it has none.
use std::{io, path::PathBuf};

use sha2::{Digest, Sha256};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as system;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as system;
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
mod system {
    use super::*;

    pub fn all() -> io::Result<Vec<Mounted>> {
        Ok(Vec::new())
    }

    pub struct Watch;

    impl Watch {
        pub fn new() -> io::Result<Self> {
            Ok(Self)
        }

        pub async fn next(&mut self) -> io::Result<()> {
            std::future::pending().await
        }
    }

    pub async fn eject(_: &Disk) -> Result<(), Stays> {
        Err(Stays::NoTool)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Disk {
    /// The same wherever and whenever it's plugged in. v0.5's own.
    pub id: String,
    pub name: String,
    /// Where its files are.
    pub root: PathBuf,
}

struct Mounted {
    root: PathBuf,
    name: String,
    /// What its files are kept in says who it is. Some don't.
    volume: Option<String>,
}

/// Why a disk can't be let go.
#[derive(Debug, PartialEq)]
pub enum Stays {
    /// Something uses its files.
    Busy,
    /// It isn't there, or it isn't one that can be.
    NotOne,
    /// This computer has nothing that does it.
    NoTool,
    /// The system's own words.
    Said(String),
}

/// Those that are plugged in now, by name.
pub fn all() -> io::Result<Vec<Disk>> {
    let mut disks: Vec<Disk> = Vec::new();
    for Mounted { root, name, volume } in system::all()? {
        let own = volume.map_or_else(|| format!("mount:{}", root.display()), |volume| format!("volume:{volume}"));
        let id = Sha256::digest(own).iter().take(8).map(|byte| format!("{byte:02x}")).collect::<String>();
        // One in two places is one disk
        if !disks.iter().any(|disk| disk.id.ends_with(&id)) {
            disks.push(Disk { id: format!("storage-{id}"), name, root });
        }
    }
    disks.sort_by(|a, b| (&a.name, &a.root).cmp(&(&b.name, &b.root)));
    Ok(disks)
}

/// Says when one may have been plugged in or pulled out, from when it's made.
pub use system::Watch;

/// Lets a disk go, so that it can be pulled out.
pub async fn eject(disk: &Disk) -> Result<(), Stays> {
    system::eject(disk).await
}
