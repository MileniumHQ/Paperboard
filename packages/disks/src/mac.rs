//! What's mounted in `/Volumes`, where a Mac puts every disk but its own.
use std::{
    env,
    ffi::{CStr, CString, OsStr},
    io::{self, ErrorKind},
    mem::{self, MaybeUninit},
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::ffi::OsStrExt,
    },
    path::{Path, PathBuf},
    process::Stdio,
    ptr,
    time::Duration,
};

use tokio::{
    io::{Interest, unix::AsyncFd},
    process::Command,
    time::sleep,
};

use crate::{Disk, Mounted, Stays};

/// Where they're mounted, unless `PAPERBOARD_DISKS` says it's somewhere else. A test's are.
const PLACE: &str = "/Volumes";
/// How often the list may grow while it's read before that's given up.
const TRIES: usize = 5;
/// The Mac itself looks through a disk that just came, and doesn't always let go the first time.
const EJECTS: usize = 3;
const BETWEEN: Duration = Duration::from_secs(1);

/// Those that Finder shows. The system hides its own.
fn mounted() -> io::Result<Vec<PathBuf>> {
    let place = env::var_os("PAPERBOARD_DISKS").map_or_else(|| PLACE.into(), PathBuf::from);
    for _ in 0..TRIES {
        // SAFETY: without a place for them, it only counts
        let count = unsafe { libc::getfsstat(ptr::null_mut(), 0, libc::MNT_NOWAIT) };
        let count = usize::try_from(count).map_err(|_| io::Error::last_os_error())?;
        // One more says whether there are others by now
        let mut all: Vec<libc::statfs> = Vec::with_capacity(count + 1);
        let bytes = libc::c_int::try_from((count + 1) * size_of::<libc::statfs>()).map_err(io::Error::other)?;
        // SAFETY: there's room for as many bytes as it's told
        let found = unsafe { libc::getfsstat(all.as_mut_ptr(), bytes, libc::MNT_NOWAIT) };
        let found = usize::try_from(found).map_err(|_| io::Error::last_os_error())?;
        if found > count {
            continue;
        }
        // SAFETY: it says how many it wrote
        unsafe { all.set_len(found) };
        let root = |own: &libc::statfs| {
            // SAFETY: the system ends the name with a zero
            let name = unsafe { CStr::from_ptr(own.f_mntonname.as_ptr()) };
            PathBuf::from(OsStr::from_bytes(name.to_bytes()))
        };
        let is_shown = |own: &&libc::statfs| own.f_flags & libc::MNT_DONTBROWSE.cast_unsigned() == 0;
        return Ok(all.iter().filter(is_shown).map(root).filter(|root| root.parent() == Some(&place)).collect());
    }
    Err(io::Error::other("the disks change all the time"))
}

/// The one that `diskutil` calls the volume's UUID.
fn volume(root: &Path) -> io::Result<Option<String>> {
    #[repr(C, packed(4))]
    struct Said {
        length: u32,
        uuid: [u8; 16],
    }
    let path = CString::new(root.as_os_str().as_bytes())?;
    let mut asked = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: 0,
        volattr: libc::ATTR_VOL_INFO | libc::ATTR_VOL_UUID,
        dirattr: 0,
        fileattr: 0,
        forkattr: 0,
    };
    let mut said = MaybeUninit::<Said>::zeroed();
    // SAFETY: what's asked for fits into what it's given, and it's told how large that is
    let went = unsafe { libc::getattrlist(path.as_ptr(), (&raw mut asked).cast(), said.as_mut_ptr().cast(), size_of::<Said>(), 0) };
    if went != 0 {
        let error = io::Error::last_os_error();
        // Not every kind of disk has one
        return if matches!(error.raw_os_error(), Some(libc::EINVAL | libc::ENOTSUP)) { Ok(None) } else { Err(error) };
    }
    // SAFETY: any bytes are one, and they're all written
    let uuid = unsafe { said.assume_init() }.uuid;
    if uuid == [0; 16] {
        return Ok(None);
    }
    let hex = |part: &[u8]| part.iter().map(|byte| format!("{byte:02X}")).collect::<String>();
    Ok(Some([&uuid[..4], &uuid[4..6], &uuid[6..8], &uuid[8..10], &uuid[10..]].map(hex).join("-")))
}

pub fn all() -> io::Result<Vec<Mounted>> {
    let mut all = Vec::new();
    for root in mounted()? {
        let volume = match volume(&root) {
            Ok(volume) => volume,
            // It was pulled out just now
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        let name = root.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        all.push(Mounted { root, name, volume });
    }
    Ok(all)
}

/// The system says here that something was mounted or let go.
pub struct Watch(AsyncFd<OwnedFd>);

impl Watch {
    pub fn new() -> io::Result<Self> {
        // SAFETY: what it gives is a new one, or -1
        let queue = unsafe { libc::kqueue() };
        if queue < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: it's open, and nobody else's
        let queue = unsafe { OwnedFd::from_raw_fd(queue) };
        let wanted = libc::kevent { ident: 0, filter: libc::EVFILT_FS, flags: libc::EV_ADD | libc::EV_CLEAR, fflags: 0, data: 0, udata: ptr::null_mut() };
        // SAFETY: there's one to read, and no room for any to be written
        if unsafe { libc::kevent(queue.as_raw_fd(), &raw const wanted, 1, ptr::null_mut(), 0, ptr::null()) } < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the queue is only this one's, and stays open as long as it's listened to
        Ok(Self(unsafe { AsyncFd::register_with_interest(queue, Interest::READABLE) }?))
    }

    pub async fn next(&mut self) -> io::Result<()> {
        let mut ready = self.0.readable().await?;
        // SAFETY: zeros are one that says nothing
        let mut said: libc::kevent = unsafe { mem::zeroed() };
        let now = libc::timespec { tv_sec: 0, tv_nsec: 0 };
        // SAFETY: there's room for the one it may write. It's taken, so that the next is news again
        let went = unsafe { libc::kevent(ready.get_ref().as_raw_fd(), ptr::null(), 0, &raw mut said, 1, &raw const now) };
        ready.clear_ready();
        if went < 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
    }
}

pub async fn eject(disk: &Disk) -> Result<(), Stays> {
    let there = mounted().map_err(|error| Stays::Said(error.to_string()))?;
    if !there.contains(&disk.root) {
        return Err(Stays::NotOne);
    }
    let mut tries = EJECTS;
    loop {
        let run = Command::new("/usr/sbin/diskutil").arg("eject").arg(&disk.root).stdin(Stdio::null()).output().await;
        let run = run.map_err(|error| if error.kind() == ErrorKind::NotFound { Stays::NoTool } else { Stays::Said(error.to_string()) })?;
        if run.status.success() {
            return Ok(());
        }
        // It says some of it in the one, and some in the other
        let said = [run.stderr, run.stdout].map(|own| String::from_utf8_lossy(&own).trim().to_string());
        let is_busy =
            said.iter().any(|own| ["busy", "in use", "dissented", "failed to eject", "failed to unmount"].iter().any(|word| own.to_lowercase().contains(word)));
        if !is_busy {
            return Err(Stays::Said(said.into_iter().find(|own| !own.is_empty()).unwrap_or_default()));
        }
        tries -= 1;
        // Another part of the same disk can be what's still used
        if tries == 0 || !mounted().map_err(|error| Stays::Said(error.to_string()))?.contains(&disk.root) {
            return Err(Stays::Busy);
        }
        sleep(BETWEEN).await;
    }
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use super::*;

    /// A disk image is a disk as any other to a Mac. It's one that no one else has.
    #[tokio::test]
    async fn a_disk_comes_is_known_again_and_goes() {
        let folder = tempfile::tempdir().unwrap();
        let (image, name) = (folder.path().join("disk.dmg"), format!("Paperboard {}", std::process::id()));
        let run = |program: &str, args: &[&str]| {
            let went = Command::new(program).args(args).output().unwrap();
            assert!(went.status.success(), "{}", String::from_utf8_lossy(&went.stderr));
            String::from_utf8(went.stdout).unwrap()
        };
        let file = image.to_str().unwrap();
        run("/usr/bin/hdiutil", &["create", "-size", "8m", "-fs", "HFS+", "-volname", &name, file]);
        // A slow Mac can look through a new disk for longer than `eject` waits, and then a person asks again too.
        // What was busy can also be gone by then: its volume was let go of before the rest of the disk was
        let eject_soon = async |disk: &Disk| {
            let went = async {
                let mut was_busy = false;
                loop {
                    match eject(disk).await {
                        Err(Stays::Busy) => was_busy = true,
                        Err(Stays::NotOne) if was_busy => break Ok(()),
                        went => break went,
                    }
                }
            };
            tokio::time::timeout(Duration::from_secs(180), went).await.expect("the disk stays busy").unwrap();
        };
        let find = || crate::all().unwrap().into_iter().find(|disk| disk.name == name);
        assert_eq!(find(), None);
        let mut watch = Watch::new().unwrap();
        run("/usr/bin/hdiutil", &["attach", "-noautoopen", file]);
        tokio::time::timeout(Duration::from_secs(10), watch.next()).await.unwrap().unwrap();
        let disk = find().unwrap();
        let said = run("/usr/sbin/diskutil", &["info", "-plist", disk.root.to_str().unwrap()]);
        assert!(said.contains(&volume(&disk.root).unwrap().unwrap()), "{said}");
        eject_soon(&disk).await;
        assert_eq!(find(), None);
        assert_eq!(eject(&disk).await, Err(Stays::NotOne));
        run("/usr/bin/hdiutil", &["attach", "-noautoopen", file]);
        let again = find().unwrap();
        assert_eq!(again, disk);
        eject_soon(&again).await;
    }
}
