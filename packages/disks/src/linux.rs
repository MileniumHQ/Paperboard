//! What's mounted where desktops, udisks and people mount disks.
use std::{
    env,
    ffi::OsString,
    fs::{self, File},
    io::{self, ErrorKind},
    os::unix::ffi::OsStringExt,
    path::{Path, PathBuf},
    process::Stdio,
};

use tokio::{
    io::{Interest, unix::AsyncFd},
    process::Command,
};

use crate::{Disk, Mounted, Stays};

const MOUNTS: &str = "/proc/self/mountinfo";
const SAYS: Interest = Interest::PRIORITY.add(Interest::ERROR);
/// Where they're mounted, unless `PAPERBOARD_DISKS` says it's somewhere else. A test's are.
const PLACES: &str = "/media:/run/media:/mnt";
/// What systems mount for themselves.
const SYSTEMS: [&str; 26] = [
    "autofs",
    "binfmt_misc",
    "bpf",
    "cgroup",
    "cgroup2",
    "configfs",
    "debugfs",
    "devpts",
    "devtmpfs",
    "efivarfs",
    "fusectl",
    "fuse.gvfsd-fuse",
    "fuse.portal",
    "hugetlbfs",
    "mqueue",
    "nsfs",
    "overlay",
    "proc",
    "pstore",
    "ramfs",
    "rpc_pipefs",
    "securityfs",
    "squashfs",
    "sysfs",
    "tmpfs",
    "tracefs",
];

#[derive(Debug, PartialEq)]
struct Mount {
    root: PathBuf,
    /// The folder of the disk that's there: `/` for all of it.
    inside: String,
    /// Such as `/dev/sdb1`.
    source: PathBuf,
}

/// A space, tab, line break or backslash in a path is written as `\040` and so on.
fn plain(field: &str) -> PathBuf {
    let (mut out, mut rest) = (Vec::new(), field.as_bytes());
    while let Some((&first, after)) = rest.split_first() {
        let digits = after.get(..3).and_then(|digits| std::str::from_utf8(digits).ok()).and_then(|digits| u8::from_str_radix(digits, 8).ok());
        match digits.filter(|_| first == b'\\') {
            Some(byte) => (out.push(byte), rest = &after[3..]),
            None => (out.push(first), rest = after),
        };
    }
    OsString::from_vec(out).into()
}

/// Those that are someone's disks. A line is `id parent device inside root options … - type source options`.
fn mounts(text: &str, places: &str) -> Vec<Mount> {
    let mut all: Vec<Mount> = Vec::new();
    for line in text.lines() {
        let Some((head, tail)) = line.split_once(" - ") else { continue };
        let (head, tail): (Vec<_>, Vec<_>) = (head.split(' ').collect(), tail.split(' ').collect());
        let ([_, _, _, inside, root, ..], [kind, source, ..]) = (head.as_slice(), tail.as_slice()) else { continue };
        let root = plain(root);
        // Only what was mounted there last is seen
        all.retain(|mount| mount.root != root);
        if !SYSTEMS.contains(kind) && places.split(':').any(|place| root.starts_with(place) && root != Path::new(place)) {
            all.push(Mount { root, inside: plain(inside).to_string_lossy().into(), source: plain(source) });
        }
    }
    all
}

fn mounted() -> io::Result<Vec<Mount>> {
    let places = env::var("PAPERBOARD_DISKS").unwrap_or_else(|_| PLACES.into());
    Ok(mounts(&fs::read_to_string(MOUNTS)?, &places))
}

pub fn all() -> io::Result<Vec<Mounted>> {
    let mounts = mounted()?;
    if mounts.is_empty() {
        return Ok(Vec::new());
    }
    let volumes: Vec<(PathBuf, String)> = match fs::read_dir("/dev/disk/by-uuid") {
        // One that was pulled out just now leads nowhere
        Ok(links) => links.flatten().filter_map(|link| Some((link.path().canonicalize().ok()?, link.file_name().into_string().ok()?))).collect(),
        // A container has none, and knows its disks by where they are
        Err(error) if error.kind() == ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(error),
    };
    let named = |Mount { root, inside, source }: Mount| {
        let device = source.canonicalize().unwrap_or(source);
        let volume = volumes.iter().find(|(own, _)| *own == device).map(|(_, id)| if inside == "/" { id.clone() } else { format!("{id}:{inside}") });
        let name = root.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        Mounted { root, name, volume }
    };
    Ok(mounts.into_iter().map(named).collect())
}

/// The system says on this very file that something was mounted or let go.
pub struct Watch(AsyncFd<File>);

impl Watch {
    pub fn new() -> io::Result<Self> {
        let file = File::open(MOUNTS)?;
        // SAFETY: the file is only this one's, and stays open as long as it's listened to
        Ok(Self(unsafe { AsyncFd::register_with_interest(file, SAYS) }?))
    }

    pub async fn next(&mut self) -> io::Result<()> {
        self.0.ready(SAYS).await?.clear_ready();
        Ok(())
    }
}

async fn udisks(does: &str, device: &Path) -> Result<(), Stays> {
    let run = Command::new("udisksctl").args([does, "--no-user-interaction", "-b"]).arg(device).stdin(Stdio::null()).output().await;
    match run {
        Ok(run) if run.status.success() => Ok(()),
        Ok(run) => {
            let said = String::from_utf8_lossy(&run.stderr);
            Err(if said.to_lowercase().contains("busy") { Stays::Busy } else { Stays::Said(said.trim().into()) })
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Err(Stays::NoTool),
        Err(error) => Err(Stays::Said(error.to_string())),
    }
}

pub async fn eject(disk: &Disk) -> Result<(), Stays> {
    let mounts = mounted().map_err(|error| Stays::Said(error.to_string()))?;
    let mount = mounts.into_iter().find(|mount| mount.root == disk.root && mount.source.starts_with("/dev")).ok_or(Stays::NotOne)?;
    udisks("unmount", &mount.source).await?;
    if let Err(why) = udisks("power-off", &mount.source).await {
        // It can be pulled out already. A card in a reader that's built in can't be turned off
        eprintln!("{} isn't used anymore, but it couldn't be turned off: {why:?}", mount.source.display());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Mount, PLACES, mounts};

    #[test]
    fn someones_disks_are_told_from_the_systems() {
        let text = "\
22 1 0:21 / /proc rw - proc proc rw
30 1 259:2 /@ / rw shared:1 - btrfs /dev/nvme0n1p2 rw
41 30 8:1 / /mnt/Storage rw shared:9 - ext4 /dev/sda1 rw
42 30 8:17 / /run/media/me/My\\040Stick rw - exfat /dev/sdb1 rw
43 30 0:50 / /mnt/wsl rw - tmpfs none rw
44 30 8:33 /photos /mnt/Storage rw - ext4 /dev/sdc1 rw
45 30 0:60 / /run/media rw - ext4 /dev/sdd1 rw";
        let mount = |root: &str, inside: &str, source: &str| Mount { root: root.into(), inside: inside.into(), source: source.into() };
        assert_eq!(mounts(text, PLACES), [mount("/run/media/me/My Stick", "/", "/dev/sdb1"), mount("/mnt/Storage", "/photos", "/dev/sdc1")]);
    }
}
