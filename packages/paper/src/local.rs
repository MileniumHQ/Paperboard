//! How programs on one computer reach each other: through a file only this person's programs can
//! use. It's a Unix socket; on Windows, where a socket's file can't say who may use it, it's a file
//! with the name of a pipe that can.
use std::{
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
};

use tokio::io::{ReadHalf, WriteHalf};

#[cfg(unix)]
use unix as system;
#[cfg(windows)]
use windows as system;

pub struct Listener {
    at: PathBuf,
    waiting: system::Waiting,
}

impl Listener {
    /// Fails when there's a file at that path, which can be one that a program left as it crashed.
    pub fn bind(at: &Path) -> io::Result<Self> {
        if fs::symlink_metadata(at).is_ok() {
            return Err(ErrorKind::AddrInUse.into());
        }
        Ok(Self { waiting: system::Waiting::at(at)?, at: at.into() })
    }

    /// The next program that connects. Dropping this before then loses nobody.
    pub async fn accept(&mut self) -> io::Result<(ReadHalf<system::Heard>, WriteHalf<system::Heard>)> {
        Ok(tokio::io::split(self.waiting.accept().await?))
    }

    /// Nobody else can connect. Those who did stay.
    pub fn close(self) -> io::Result<()> {
        fs::remove_file(self.at)
    }
}

/// Reaches the program that listens there.
pub use system::connect;

#[cfg(unix)]
mod unix {
    use std::{
        fs, io,
        os::unix::fs::{DirBuilderExt, PermissionsExt},
        path::Path,
        process,
    };

    use tokio::net::{UnixListener, UnixStream};

    pub type Heard = UnixStream;

    pub struct Waiting(UnixListener);

    impl Waiting {
        /// The socket is made inside a private folder and moved out, so it's never open to others,
        /// not even for a moment.
        pub fn at(at: &Path) -> io::Result<Self> {
            let private = at.with_extension(process::id().to_string());
            fs::DirBuilder::new().mode(0o700).create(&private)?;
            let made = private.join("s");
            let bound = UnixListener::bind(&made).and_then(|bound| {
                fs::set_permissions(&made, fs::Permissions::from_mode(0o600))?;
                fs::rename(&made, at)?;
                Ok(Self(bound))
            });
            if bound.is_err() {
                // quiet: it may not have been made, and why it failed says more
                let _ = fs::remove_file(&made);
            }
            fs::remove_dir(&private)?;
            bound
        }

        pub async fn accept(&mut self) -> io::Result<Heard> {
            Ok(self.0.accept().await?.0)
        }
    }

    pub async fn connect(at: &Path) -> io::Result<UnixStream> {
        UnixStream::connect(at).await
    }
}

#[cfg(windows)]
mod windows {
    use std::{
        ffi::c_void,
        fs,
        io::{self, ErrorKind, Write},
        mem,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        path::Path,
        ptr,
        time::Duration,
    };

    use tokio::{
        net::windows::named_pipe::{ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions},
        time::sleep,
    };
    use windows_sys::{
        Win32::{
            Foundation::{ERROR_NO_DATA, ERROR_PIPE_BUSY, LocalFree},
            Security::{
                Authorization::{
                    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1, SE_KERNEL_OBJECT,
                },
                EqualSid, GetTokenInformation, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser,
            },
            System::Threading::{GetCurrentProcess, OpenProcessToken},
        },
        core::PWSTR,
    };

    pub type Heard = NamedPipeServer;

    /// The most a pipe holds that nobody has read yet.
    const HOLDS: u32 = 64 * 1024;

    pub struct Waiting {
        name: String,
        next: NamedPipeServer,
    }

    impl Waiting {
        /// The name is new each time, so whoever still has an earlier one's doesn't reach this one.
        pub fn at(at: &Path) -> io::Result<Self> {
            let name = format!(r"\\.\pipe\paperboard-{:016x}", getrandom::u64().map_err(io::Error::other)?);
            let next = pipe(&name, true)?;
            fs::File::create_new(at)?.write_all(name.as_bytes())?;
            Ok(Self { name, next })
        }

        pub async fn accept(&mut self) -> io::Result<Heard> {
            loop {
                match self.next.connect().await {
                    Ok(()) => return Ok(mem::replace(&mut self.next, pipe(&self.name, false)?)),
                    // It was gone again before this looked
                    Err(error) if error.raw_os_error() == Some(ERROR_NO_DATA as i32) => self.next = pipe(&self.name, false)?,
                    Err(error) => return Err(error),
                }
            }
        }
    }

    pub async fn connect(at: &Path) -> io::Result<NamedPipeClient> {
        let name = fs::read_to_string(at)?;
        if name.is_empty() {
            return Err(ErrorKind::NotFound.into());
        }
        let pipe = loop {
            match ClientOptions::new().open(&name) {
                // Another just connected, and the next place for one isn't there yet
                Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => sleep(Duration::from_millis(5)).await,
                opened => break opened?,
            }
        };
        // Once a program is gone, anyone on this computer can make a pipe that has its name
        if !is_ours(&pipe)? {
            return Err(io::Error::new(ErrorKind::PermissionDenied, "someone else's program has its place"));
        }
        Ok(pipe)
    }

    /// A pipe that only this person's programs can use, from this computer.
    fn pipe(name: &str, first: bool) -> io::Result<NamedPipeServer> {
        let me = User::this()?;
        let rules: Vec<u16> = format!("O:{0}D:P(A;;GA;;;{0})\0", me.name()?).encode_utf16().collect();
        let mut described: PSECURITY_DESCRIPTOR = ptr::null_mut();
        // SAFETY: the text ends with a zero, and what's made is freed below
        done(unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(rules.as_ptr(), SDDL_REVISION_1, &mut described, ptr::null_mut()) })?;
        let mut attributes = SECURITY_ATTRIBUTES { nLength: mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: described, bInheritHandle: 0 };
        let mut options = ServerOptions::new();
        options.first_pipe_instance(first).in_buffer_size(HOLDS).out_buffer_size(HOLDS);
        // SAFETY: the attributes and what they point to are valid until it returns
        let made = unsafe { options.create_with_security_attributes_raw(name, ptr::from_mut(&mut attributes).cast()) };
        // SAFETY: it was allocated by the call above, and nothing uses it anymore
        unsafe { LocalFree(described) };
        made
    }

    fn is_ours(pipe: &NamedPipeClient) -> io::Result<bool> {
        let me = User::this()?;
        let (mut owner, mut described): (PSID, PSECURITY_DESCRIPTOR) = (ptr::null_mut(), ptr::null_mut());
        // SAFETY: the handle is open, and the owner is read before the descriptor that holds it is freed
        unsafe {
            let failed = GetSecurityInfo(
                pipe.as_raw_handle(),
                SE_KERNEL_OBJECT,
                OWNER_SECURITY_INFORMATION,
                &mut owner,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                &mut described,
            );
            if failed != 0 {
                return Err(io::Error::from_raw_os_error(failed as i32));
            }
            let same = EqualSid(owner, me.sid()) != 0;
            LocalFree(described);
            Ok(same)
        }
    }

    /// Whose program this is.
    struct User(Vec<usize>);

    impl User {
        fn this() -> io::Result<Self> {
            let mut token = ptr::null_mut();
            // SAFETY: plain system calls. The token is closed when it's dropped, and the second
            // call gets as much room as the first says it needs, aligned for a pointer
            unsafe {
                done(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token))?;
                let token = OwnedHandle::from_raw_handle(token);
                let mut length = 0;
                GetTokenInformation(token.as_raw_handle(), TokenUser, ptr::null_mut(), 0, &mut length);
                let mut user = vec![0usize; (length as usize).div_ceil(mem::size_of::<usize>())];
                done(GetTokenInformation(token.as_raw_handle(), TokenUser, user.as_mut_ptr().cast::<c_void>(), length, &mut length))?;
                Ok(Self(user))
            }
        }

        fn sid(&self) -> PSID {
            // SAFETY: `this` filled it with one, and what it points to is in the same memory
            unsafe { (*self.0.as_ptr().cast::<TOKEN_USER>()).User.Sid }
        }

        /// Like `S-1-5-21-…`.
        fn name(&self) -> io::Result<String> {
            let mut text: PWSTR = ptr::null_mut();
            // SAFETY: the text that's made ends with a zero, and is freed once it's copied
            unsafe {
                done(ConvertSidToStringSidW(self.sid(), &mut text))?;
                let length = (0..).take_while(|at| *text.add(*at) != 0).count();
                let name = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
                LocalFree(text.cast());
                Ok(name)
            }
        }
    }

    fn done(result: i32) -> io::Result<()> {
        if result == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Frame, FrameKind, link};

    #[tokio::test]
    async fn programs_reach_each_other_until_either_is_done() {
        let dir = tempfile::tempdir().unwrap();
        let at = dir.path().join("s");
        assert_eq!(link::connect(&at).await.err().unwrap().kind(), ErrorKind::NotFound);
        let mut listener = Listener::bind(&at).unwrap();
        assert_eq!(Listener::bind(&at).err().unwrap().kind(), ErrorKind::AddrInUse);

        let said = |text: &str| Frame { kind: FrameKind::Control, view: 0, body: text.into() };
        let big = said(&"a".repeat(1 << 20));
        for _ in 0..3 {
            let (here, there) = tokio::join!(link::connect(&at), listener.accept());
            let ((mine, mut heard), (read, write)) = (here.unwrap(), there.unwrap());
            let (theirs, mut hears) = link::open(read, write);
            mine.send(big.clone());
            theirs.send(said("hello"));
            assert_eq!(hears.next().await.unwrap(), Some(big.clone()));
            assert_eq!(heard.next().await.unwrap(), Some(said("hello")));
            // One side is done, and the other still says something
            drop(theirs);
            assert_eq!(heard.next().await.unwrap(), None);
            mine.send(said("bye"));
            assert_eq!(hears.next().await.unwrap(), Some(said("bye")));
            drop((mine, heard));
            assert_eq!(hears.next().await.unwrap(), None);
        }

        listener.close().unwrap();
        assert!(link::connect(&at).await.is_err());
        // What a program that crashed left behind
        drop(Listener::bind(&at).unwrap());
        assert!(matches!(link::connect(&at).await.err().unwrap().kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused));
    }
}
