//! A keeper's program on Windows. The keeper runs in a console that nobody sees, which the program
//! shares unless it has a terminal of its own. It and all it starts are in one job with the keeper.
use std::{
    ffi::OsStr,
    io::{self, PipeReader, PipeWriter},
    mem,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    process::{self, Command, Stdio},
    ptr,
    sync::{Arc, Mutex, PoisonError},
    thread,
};

use anyhow::{Context, Result, ensure};
use tokio::signal::windows::{ctrl_c, ctrl_close, ctrl_logoff, ctrl_shutdown};
use windows_sys::Win32::{
    Foundation::{ERROR_MORE_DATA, FILETIME, GetLastError, HANDLE, WAIT_FAILED},
    System::{
        Console::{COORD, CTRL_C_EVENT, ClosePseudoConsole, CreatePseudoConsole, GenerateConsoleCtrlEvent, HPCON, ResizePseudoConsole, SetConsoleCtrlHandler},
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOBOBJECT_BASIC_PROCESS_ID_LIST, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JobObjectBasicProcessIdList, JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
        },
        Threading::{
            CreateProcessW, DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcess, GetExitCodeProcess, GetProcessTimes, INFINITE,
            InitializeProcThreadAttributeList, OpenProcess, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, PROCESS_INFORMATION, PROCESS_NAME_WIN32,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, QueryFullProcessImageNameW, STARTF_USESTDHANDLES, STARTUPINFOEXW,
            TerminateProcess, UpdateProcThreadAttribute, WaitForSingleObject,
        },
    },
};

use super::{Started, as_word};

/// How often what a program starts while it's made to end is looked for again.
const SWEEPS: usize = 20;

pub struct Held {
    /// Its terminal, if it's in one.
    terminal: Option<Terminal>,
    job: Job,
}

pub fn in_terminal(program: &[String], cols: u16, rows: u16) -> Result<Started> {
    let job = Job::around_this()?;
    let (reads, to) = io::pipe()?;
    let (from, writes) = io::pipe()?;
    let terminal = Terminal::new(cols, rows, reads, writes)?;
    let process = terminal.start(program)?;
    let own = terminal.clone();
    let ended = Box::new(move || {
        let code = wait(&process);
        // It still prints what it holds, and then its output ends
        own.close();
        code
    });
    Ok(Started { from: Box::new(from), to: Box::new(to), ended, held: Held { terminal: Some(terminal), job } })
}

/// What it prints as errors comes in its place among the rest, as in a terminal.
pub fn plain(program: &[String]) -> Result<Started> {
    let job = Job::around_this()?;
    let (from, out) = io::pipe()?;
    let mut command = Command::new(&program[0]);
    command.args(&program[1..]).stdin(Stdio::piped()).stderr(out.try_clone()?).stdout(out);
    let mut child = command.spawn()?;
    // It holds this end of the pipe open until then
    drop(command);
    let to = child.stdin.take().context("it has no input")?;
    let ended = Box::new(move || child.wait().map_or(1, |status| status.code().unwrap_or(1) as u32));
    Ok(Started { from: Box::new(from), to: Box::new(to), ended, held: Held { terminal: None, job } })
}

impl Held {
    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        self.terminal.as_ref().context("it isn't in one")?.resize(cols, rows)
    }

    /// The program the keyboard reaches. Windows doesn't say, but it's the one that started last.
    pub fn in_front(&self) -> Option<String> {
        self.terminal.as_ref()?;
        self.job.programs().ok()?.into_iter().max_by_key(|program| program.since).map(|program| program.name)
    }

    /// Asks the program and what it runs to end, or makes them.
    pub fn end(&self, by_force: bool) {
        let ended = match &self.terminal {
            _ if by_force => self.job.end(),
            Some(terminal) => {
                let terminal = terminal.clone();
                // It waits until everything that was printed has been read
                thread::Builder::new().name("close".into()).spawn(move || terminal.close()).map(drop)
            }
            // SAFETY: a plain system call. It reaches all in this console, and this keeper takes no notice
            None => done(unsafe { GenerateConsoleCtrlEvent(CTRL_C_EVENT, 0) }),
        };
        if let Err(error) = ended {
            eprintln!("a program couldn't be ended: {error}");
        }
    }
}

/// Finishes once the program that started this one has ended.
pub fn parent() -> Result<impl Future<Output = ()>> {
    let own = sysinfo::get_current_pid().map_err(anyhow::Error::msg)?;
    let mut all = sysinfo::System::new();
    all.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[own]));
    let parent = all.process(own).and_then(sysinfo::Process::parent).context("nothing started this")?;
    // SAFETY: what it returns is this process's own, once it's checked
    let parent = unsafe {
        let parent = OpenProcess(PROCESS_SYNCHRONIZE, 0, parent.as_u32());
        done((!parent.is_null()).into())?;
        OwnedHandle::from_raw_handle(parent)
    };
    let (ended, mut hear) = tokio::sync::mpsc::unbounded_channel::<()>();
    thread::Builder::new().name("parent".into()).spawn(move || {
        // SAFETY: the handle is open for as long as this waits
        unsafe { WaitForSingleObject(parent.as_raw_handle(), INFINITE) };
        drop(ended);
    })?;
    // Nothing is said: that the other end is gone says it
    Ok(async move {
        hear.recv().await;
    })
}

/// Finishes once the computer wants this keeper to end.
pub fn asked_to_end() -> io::Result<impl Future<Output = ()>> {
    let (mut closed, mut left, mut off) = (ctrl_close()?, ctrl_logoff()?, ctrl_shutdown()?);
    // While something listens for it, it doesn't end this keeper
    let deaf = ctrl_c()?;
    Ok(async move {
        tokio::select! { _ = closed.recv() => {}, _ = left.recv() => {}, _ = off.recv() => {} }
        drop(deaf);
    })
}

/// A console that a program is attached to, and whose other side is here.
#[derive(Clone)]
struct Terminal(Arc<Mutex<Option<HPCON>>>);

impl Terminal {
    fn new(cols: u16, rows: u16, reads: PipeReader, writes: PipeWriter) -> Result<Self> {
        let mut console = 0;
        // SAFETY: both ends are open. The console has its own copies of them once this returns
        let failed = unsafe { CreatePseudoConsole(size(cols, rows), reads.as_raw_handle(), writes.as_raw_handle(), 0, &mut console) };
        ensure!(failed >= 0, "no terminal could be made: {}", io::Error::from_raw_os_error(failed));
        Ok(Self(Arc::new(Mutex::new(Some(console)))))
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        if let Some(console) = *self.0.lock().unwrap_or_else(PoisonError::into_inner) {
            // SAFETY: it's only closed after it was taken out of here
            let failed = unsafe { ResizePseudoConsole(console, size(cols, rows)) };
            ensure!(failed >= 0, "{}", io::Error::from_raw_os_error(failed));
        }
        Ok(())
    }

    /// Ends what's still attached to it, as closing a terminal's window does.
    fn close(&self) {
        let console = self.0.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(console) = console {
            // SAFETY: it was just taken out, so it's closed once
            unsafe { ClosePseudoConsole(console) };
        }
    }

    /// Starts a program in it, with this keeper's folder and environment.
    fn start(&self, program: &[String]) -> Result<OwnedHandle> {
        let console = self.0.lock().unwrap_or_else(PoisonError::into_inner).context("its terminal is closed")?;
        let mut line = command_line(program)?;
        // SAFETY: the list has the room its first call asks for, and outlives the program's start.
        // The console's handle is itself the attribute's value. Named with no handles, the program
        // takes the console's instead of this keeper's
        unsafe {
            let mut room = 0;
            InitializeProcThreadAttributeList(ptr::null_mut(), 1, 0, &mut room);
            let mut list = vec![0usize; room.div_ceil(mem::size_of::<usize>())];
            let list = list.as_mut_ptr().cast();
            done(InitializeProcThreadAttributeList(list, 1, 0, &mut room))?;
            let mut startup: STARTUPINFOEXW = mem::zeroed();
            startup.StartupInfo.cb = mem::size_of::<STARTUPINFOEXW>() as u32;
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.lpAttributeList = list;
            let mut made: PROCESS_INFORMATION = mem::zeroed();
            let started = done(UpdateProcThreadAttribute(
                list,
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
                console as *const _,
                mem::size_of::<HPCON>(),
                ptr::null_mut(),
                ptr::null(),
            ))
            .and_then(|()| {
                done(CreateProcessW(
                    ptr::null(),
                    line.as_mut_ptr(),
                    ptr::null(),
                    ptr::null(),
                    0,
                    EXTENDED_STARTUPINFO_PRESENT,
                    ptr::null(),
                    ptr::null(),
                    &startup.StartupInfo,
                    &mut made,
                ))
            });
            DeleteProcThreadAttributeList(list);
            started?;
            drop(OwnedHandle::from_raw_handle(made.hThread));
            Ok(OwnedHandle::from_raw_handle(made.hProcess))
        }
    }
}

/// Everything this keeper starts, and what that starts.
struct Job(OwnedHandle);

struct Running {
    process: OwnedHandle,
    name: String,
    since: u64,
}

impl Job {
    /// The keeper is in it before it starts anything, so nothing can get away. There's one.
    fn around_this() -> io::Result<Self> {
        // SAFETY: plain system calls, with a handle that was just made and limits of the right size
        unsafe {
            let job = CreateJobObjectW(ptr::null(), ptr::null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = OwnedHandle::from_raw_handle(job);
            // What asks to be on its own may be
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            done(SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                ptr::from_ref(&limits).cast(),
                mem::size_of_val(&limits) as u32,
            ))?;
            done(AssignProcessToJobObject(job.as_raw_handle(), GetCurrentProcess()))?;
            // Whoever started the daemon may have turned Ctrl+C off, and programs inherit that
            done(SetConsoleCtrlHandler(None, 0))?;
            Ok(Self(job))
        }
    }

    fn programs(&self) -> io::Result<Vec<Running>> {
        const HEAD: usize = mem::offset_of!(JOBOBJECT_BASIC_PROCESS_ID_LIST, ProcessIdList) / mem::size_of::<usize>();
        let mut list = vec![0usize; HEAD + 64];
        // SAFETY: it writes no more than the size it's given, and what it wrote is read within that
        let ids = unsafe {
            while QueryInformationJobObject(
                self.0.as_raw_handle(),
                JobObjectBasicProcessIdList,
                list.as_mut_ptr().cast(),
                (list.len() * mem::size_of::<usize>()) as u32,
                ptr::null_mut(),
            ) == 0
            {
                if GetLastError() != ERROR_MORE_DATA {
                    return Err(io::Error::last_os_error());
                }
                list.resize(list.len() * 2, 0);
            }
            let count = (*list.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>()).NumberOfProcessIdsInList as usize;
            &list[HEAD..HEAD + count]
        };
        let own = process::id() as usize;
        Ok(ids.iter().filter(|id| **id != own).filter_map(|id| look(*id as u32)).collect())
    }

    /// Makes everything in it end but this keeper.
    fn end(&self) -> io::Result<()> {
        for _ in 0..SWEEPS {
            let programs = self.programs()?;
            if programs.is_empty() {
                break;
            }
            for program in programs {
                // SAFETY: the handle is open. One that ended by itself just now doesn't need it
                unsafe { TerminateProcess(program.process.as_raw_handle(), 1) };
            }
        }
        Ok(())
    }
}

/// `None` when it's gone, isn't this person's, or only serves a console.
fn look(id: u32) -> Option<Running> {
    // SAFETY: the handle is closed when it's dropped, and each call gets room of the size it's told
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE, 0, id);
        if process.is_null() {
            return None;
        }
        let process = OwnedHandle::from_raw_handle(process);
        let handle: HANDLE = process.as_raw_handle();
        let mut name = [0u16; 1024];
        let mut length = name.len() as u32;
        let mut times: [FILETIME; 4] = mem::zeroed();
        let [started, ended, system, user] = &mut times;
        if QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, name.as_mut_ptr(), &mut length) == 0
            || GetProcessTimes(handle, started, ended, system, user) == 0
        {
            return None;
        }
        let name = String::from_utf16_lossy(&name[..length as usize]);
        let name = Path::new(&name).file_stem()?.to_string_lossy().into_owned();
        let serves = ["conhost", "openconsole"].iter().any(|own| name.eq_ignore_ascii_case(own));
        let since = u64::from(started.dwHighDateTime) << 32 | u64::from(started.dwLowDateTime);
        (!serves).then_some(Running { process, name, since })
    }
}

/// The code it ended with, all of it: a program that crashed has a large one.
fn wait(process: &OwnedHandle) -> u32 {
    let mut code = 1;
    // SAFETY: the handle is open for as long as it's borrowed
    unsafe {
        if WaitForSingleObject(process.as_raw_handle(), INFINITE) == WAIT_FAILED || GetExitCodeProcess(process.as_raw_handle(), &mut code) == 0 {
            eprintln!("how a program ended can't be told: {}", io::Error::last_os_error());
        }
    }
    code
}

/// A program and what it's given in one line, as Windows wants it.
fn command_line(program: &[String]) -> Result<Vec<u16>> {
    ensure!(program.iter().all(|piece| !piece.contains('\0')) && !program[0].contains('"'), "its name or what it's given isn't text");
    let mut line = format!("\"{}\"", program[0]);
    program[1..].iter().for_each(|word| line.extend([" ", &as_word(word)]));
    Ok(OsStr::new(&line).encode_wide().chain([0]).collect())
}

fn size(cols: u16, rows: u16) -> COORD {
    let within = |number: u16| number.clamp(1, i16::MAX as u16) as i16;
    COORD { X: within(cols), Y: within(rows) }
}

fn done(result: i32) -> io::Result<()> {
    if result == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}
