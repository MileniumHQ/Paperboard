//! Another computer over SSH, with this computer's own `ssh`: whatever its configuration, keys, agent
//! and known hosts are, they count here as they do in a terminal.
//!
//! What `ssh` wants to know it asks a program for, which is this one again: [`help`] hands the
//! question to the daemon that started it. So a password is in no argument, variable or file.
use std::{
    cell::RefCell,
    env,
    ffi::{OsStr, OsString},
    io::{self, Error, ErrorKind},
    path::{Path, PathBuf},
    process::{ExitCode, Stdio},
    rc::Rc,
    sync::LazyLock,
    time::Duration,
};

use paper::{Password, lang::Strings, local::Listener, problem::Problem, strings};
use tempfile::TempDir;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader, split},
    join, pin,
    process::{Child, Command},
    select,
    task::JoinSet,
    time::{sleep, timeout},
};

use super::nearby::is_let;

pub static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../../lang"));

/// Where the program that `ssh` asks finds the daemon.
pub const ASKS: &str = "PAPERBOARD_ASKS";
/// The folder of another `ssh` and `scp`, for a test.
const PROGRAMS: &str = "PAPERBOARD_SSH";
/// How much is kept of what the other computer says.
const SAID: usize = 256 << 10;
/// How long output may still come once a program has ended: one that it left running may hold it.
const REST: Duration = Duration::from_millis(500);

pub fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// Why something over SSH didn't work.
pub enum Trouble {
    /// Nobody has said yet that this is its key.
    NewKey(HostKey),
    /// It wants a password, or another one.
    SignIn(Option<Problem>),
    Other(Problem),
}

impl From<Problem> for Trouble {
    fn from(problem: Problem) -> Self {
        Self::Other(problem)
    }
}

#[derive(Clone)]
pub struct HostKey {
    pub host: String,
    pub kind: String,
    pub fingerprint: String,
}

/// What a program there said.
pub struct Said {
    pub code: Option<i32>,
    pub out: String,
    pub err: String,
}

impl Said {
    /// The value after this word in a line of its own.
    pub fn value(&self, name: &str) -> Option<&str> {
        self.out.lines().find_map(|line| line.trim_end().strip_prefix(name)?.strip_prefix(' '))
    }

    /// Its last lines, the very last first: that's the one that says why.
    pub fn why(&self) -> Problem {
        let lines = [&self.err, &self.out].into_iter().flat_map(|text| text.lines()).map(plain).filter(|line| !line.is_empty()).collect::<Vec<_>>();
        let Some((last, before)) = lines.split_last() else {
            return match self.code {
                Some(code) => problem("setup.saidNothing").with("code", code),
                None => problem("setup.saidNothingNoCode"),
            };
        };
        let before = &before[before.len().saturating_sub(5)..];
        problem("said").with("text", [std::slice::from_ref(last), before].concat().join("\n"))
    }
}

/// A line from elsewhere, fit to be shown.
pub fn plain(line: &str) -> String {
    line.chars().filter(|c| !c.is_control()).take(500).collect::<String>().trim().into()
}

impl From<Error> for Trouble {
    fn from(error: Error) -> Self {
        Self::Other(error.into())
    }
}

/// What this computer's configuration makes of a host.
#[derive(Clone, Default)]
pub struct Target {
    /// Where it is.
    pub name: String,
    pub port: u16,
    pub user: String,
    /// It's reached through something else.
    pub through: bool,
}

/// Whether it's a host, and nothing that `ssh` or a shell could take for something else.
fn is_host(host: &str) -> bool {
    (1..=253).contains(&host.len()) && !host.starts_with('-') && host.chars().all(|c| c.is_alphanumeric() || "-_.:%".contains(c))
}

/// Whether someone can be called so. `ssh` puts it into lines of its own.
fn is_user(user: &str) -> bool {
    (1..=128).contains(&user.chars().count())
        && !user.starts_with('-')
        && !user.chars().any(|c| c.is_control() || "'\"`;&<>|(){}$%*?!#".contains(c))
        && !user.ends_with('\\')
}

pub struct Session {
    host: String,
    /// The one that was typed.
    user: Option<String>,
    pub target: Target,
    asked: Rc<RefCell<Asked>>,
    /// Private: holds the socket for its questions, and that of its connection.
    folder: TempDir,
    _answering: JoinSet<()>,
}

/// What may be answered, and what was asked.
#[derive(Default)]
struct Asked {
    /// Nothing before `Session::look`.
    target: Target,
    password: Option<Password>,
    /// It was given, to the program that runs now.
    given: bool,
    /// The prints of keys that someone agreed to.
    trusted: Vec<String>,
    new: Option<HostKey>,
}

impl Session {
    pub async fn new(host: &str) -> Result<Self, Problem> {
        if !is_host(host) {
            return Err(problem("connection.invalidAddress"));
        }
        let mut folder = tempfile::Builder::new();
        #[cfg(unix)]
        folder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700));
        let folder = folder.prefix("pb-ssh-").tempdir().map_err(Problem::from)?;
        let listener = Listener::bind(&folder.path().join("ask")).map_err(Problem::from)?;
        let asked = Rc::new(RefCell::new(Asked::default()));
        let mut answering = JoinSet::new();
        answering.spawn_local(answer(listener, asked.clone()));
        let mut own = Self { host: host.into(), user: None, target: Target::default(), asked, folder, _answering: answering };
        own.look().await?;
        Ok(own)
    }

    /// Signs in with these from now on.
    pub async fn sign_in(&mut self, user: &str, password: Password) -> Result<(), Trouble> {
        if !is_user(user) {
            return Err(Trouble::SignIn(Some(problem("ssh.badUser"))));
        }
        self.user = Some(user.into());
        self.asked.borrow_mut().password = Some(password);
        Ok(self.look().await?)
    }

    /// What `sudo` there wants to read, if anything was typed.
    pub fn password(&self) -> Option<Vec<u8>> {
        self.asked.borrow().password.as_ref().map(|own| format!("{}\n", own.0).into())
    }

    pub fn trust(&self, fingerprint: &str) {
        self.asked.borrow_mut().trusted.push(fingerprint.into());
    }

    /// Reads the configuration for this host.
    async fn look(&mut self) -> Result<(), Problem> {
        let mut command = program("ssh");
        if let Some(user) = &self.user {
            command.args(["-o", &user_option(user)]);
        }
        command.args(["-G", "--", &self.host]).stdin(Stdio::null());
        let said = ended(started(command)?, &[]).await?;
        if said.code != Some(0) {
            return Err(problem("ssh.badConfig").because("reason", said.why()));
        }
        let value = |name| said.value(name).unwrap_or_default().to_string();
        let set = |name| !["", "none"].contains(&said.value(name).unwrap_or_default());
        let port = value("port").parse().map_err(|_| problem("ssh.badConfig").because("reason", said.why()))?;
        self.target = Target { name: value("hostname"), port, user: value("user"), through: set("proxycommand") || set("proxyjump") };
        self.asked.borrow_mut().target = self.target.clone();
        Ok(())
    }

    fn command(&self, name: &str) -> Command {
        let (mut command, folder) = (program(name), self.folder.path());
        let has_password = self.asked.borrow().password.is_some();
        let mut set = |options: &[&str]| {
            for option in options {
                command.args(["-o", option]);
            }
        };
        set(&[
            "RequestTTY=no",
            "ForwardX11=no",
            "ForwardAgent=no",
            "ClearAllForwardings=yes",
            "PermitLocalCommand=no",
            "RemoteCommand=none",
            "LogLevel=ERROR",
            "ConnectTimeout=10",
            "ServerAliveInterval=15",
            "ServerAliveCountMax=4",
            "BatchMode=no",
            "StrictHostKeyChecking=ask",
            "FingerprintHash=sha256",
            "UpdateHostKeys=no",
            "NumberOfPasswordPrompts=1",
        ]);
        // The keys were tried before anyone typed a password, and each counts as a try
        set(if has_password {
            &["PreferredAuthentications=password,keyboard-interactive,publickey"]
        } else {
            &["PasswordAuthentication=no", "KbdInteractiveAuthentication=no"]
        });
        if let Some(user) = &self.user {
            set(&[&user_option(user)]);
        }
        // One connection for everything that follows. Windows' `ssh` can't, and signs in each time
        #[cfg(unix)]
        set(&["ControlMaster=auto", "ControlPersist=30", &format!("ControlPath=\"{}\"", folder.join("on").display().to_string().replace('%', "%%"))]);
        command.env(ASKS, folder.join("ask"));
        command
    }

    pub fn start(&self, line: &str) -> Result<Child, Problem> {
        (self.asked.borrow_mut().given, self.asked.borrow_mut().new) = (false, None);
        let mut command = self.command("ssh");
        command.args(["--", &self.host, line]).stdin(Stdio::piped());
        started(command)
    }

    /// Runs a line there, in the shell of whoever is signed in.
    pub async fn run(&self, line: &str, input: &[u8]) -> Result<Said, Trouble> {
        self.checked(ended(self.start(line)?, input).await?)
    }

    /// Puts a file into the folder that one is in after signing in.
    pub async fn copy(&self, from: &Path, name: &str) -> Result<Said, Trouble> {
        (self.asked.borrow_mut().given, self.asked.borrow_mut().new) = (false, None);
        let mut command = self.command("scp");
        let host = if self.host.contains(':') { format!("[{}]", self.host) } else { self.host.clone() };
        command.args(["-q", "--"]).arg(from).arg(format!("{host}:{name}")).stdin(Stdio::null());
        self.checked(ended(started(command)?, &[]).await?)
    }

    /// `ssh` ends with this when it's the one with the trouble.
    fn checked(&self, said: Said) -> Result<Said, Trouble> {
        if said.code == Some(255) { Err(self.trouble(&said)) } else { Ok(said) }
    }

    pub fn trouble(&self, said: &Said) -> Trouble {
        let mut asked = self.asked.borrow_mut();
        if let Some(new) = asked.new.take() {
            return Trouble::NewKey(new);
        }
        let err = &said.err;
        let word_after = |before: &str| err.split_once(before)?.1.split_whitespace().next().map(plain);
        if err.contains("REVOKED HOST KEY") {
            let host = word_after("host key for ").unwrap_or_else(|| self.host.clone());
            return problem("ssh.hostKeyRevoked").with("command", format!("ssh-keygen -R {host}")).with("where", host).into();
        }
        if err.contains("HOST IDENTIFICATION HAS CHANGED") {
            let host = word_after("Host key for ").unwrap_or_else(|| self.host.clone());
            let offending = err.lines().find_map(|line| line.trim().strip_prefix("Offending ")?.split_once(" key in "));
            let (kind, file) = offending.unwrap_or(("host", "known_hosts"));
            return problem("ssh.hostKeyChanged")
                .with("command", format!("ssh-keygen -R {host}"))
                .with("where", host)
                .with("types", plain(kind))
                .with("fingerprint", print_in(err).unwrap_or_default())
                .with("files", plain(file))
                .into();
        }
        let of = |key| problem(key).with("where", &self.host).with("username", &asked.target.user);
        if ["Permission denied (", "Too many authentication failures", "No more authentication methods"].iter().any(|own| err.contains(own)) {
            return Trouble::SignIn(asked.password.is_some().then(|| of(if asked.given { "ssh.passwordRefused" } else { "ssh.keysOnly" })));
        }
        let reasons = [
            ("Connection refused", "ssh.reasons.refused"),
            ("Could not resolve hostname", "ssh.reasons.notFound"),
            ("No route to host", "ssh.reasons.hostUnreachable"),
            ("Network is unreachable", "ssh.reasons.networkUnreachable"),
            ("timed out", "ssh.reasons.timedOut"),
            ("Connection reset", "ssh.reasons.reset"),
        ];
        match reasons.iter().find(|(own, _)| err.contains(own)) {
            Some((_, "ssh.reasons.hostUnreachable")) if !is_let() => return problem("connection.notLet").into(),
            Some((_, reason)) => of("ssh.unreachable").because("reason", problem(reason)),
            None => of("ssh.connectionFailed").because("reason", said.why()),
        }
        .into()
    }
}

fn user_option(user: &str) -> String {
    format!("User=\"{user}\"")
}

/// This program, on Linux also once an update has put another in its place.
pub fn own_program() -> io::Result<PathBuf> {
    if cfg!(target_os = "linux") { Ok(format!("/proc/{}/exe", std::process::id()).into()) } else { env::current_exe() }
}

fn program(name: &str) -> Command {
    let mut command = Command::new(env::var_os(PROGRAMS).map_or_else(|| name.into(), |folder| PathBuf::from(folder).join(name)));
    command.env("LC_ALL", "C").env("SSH_ASKPASS_REQUIRE", "force").env_remove(ASKS);
    if let Ok(own) = own_program() {
        command.env("SSH_ASKPASS", own);
    }
    if env::var_os("DISPLAY").is_none() {
        // Before OpenSSH 8.4 it only asks a program with one
        command.env("DISPLAY", ":0");
    }
    command
}

fn started(mut command: Command) -> Result<Child, Problem> {
    command.stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    // Without a terminal, which it would ask on
    #[cfg(unix)]
    // SAFETY: it's one system call, which may be made there
    unsafe {
        command.pre_exec(|| if libc::setsid() == -1 { Err(Error::last_os_error()) } else { Ok(()) });
    }
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    command.spawn().map_err(|error| match error.kind() {
        ErrorKind::NotFound => problem("ssh.missing"),
        _ => error.into(),
    })
}

async fn ended(mut child: Child, input: &[u8]) -> io::Result<Said> {
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    let status = {
        let write = async {
            if let Some(mut stdin) = stdin {
                // quiet: one that ends without reading it says why
                let _ = stdin.write_all(input).await;
            }
        };
        let all = async { join!(write, keep(stdout, &mut out), keep(stderr, &mut err)) };
        pin!(all);
        select! {
            _ = &mut all => child.wait().await,
            status = child.wait() => {
                // quiet: what's missing then isn't from this program
                let _ = timeout(REST, &mut all).await;
                status
            }
        }?
    };
    let text = |bytes: Vec<u8>| String::from_utf8_lossy(&bytes).into_owned();
    Ok(Said { code: status.code(), out: text(out), err: text(err) })
}

/// Reads all of it, and keeps the beginning.
async fn keep(from: Option<impl AsyncRead + Unpin>, into: &mut Vec<u8>) {
    let Some(mut from) = from else { return };
    let mut bytes = [0; 8 << 10];
    // quiet: how the program ended says more
    while let Ok(length @ 1..) = from.read(&mut bytes).await {
        let fits = length.min(SAID - into.len());
        into.extend_from_slice(&bytes[..fits]);
    }
}

/// Reads what a program that goes on running says up to a line that fits.
pub async fn line_of(child: &mut Child, fits: impl Fn(&str) -> bool) -> io::Result<Result<String, Said>> {
    let mut stdout = BufReader::new(child.stdout.take().ok_or(ErrorKind::BrokenPipe)?);
    let (mut out, mut line) = (String::new(), Vec::new());
    while out.len() < SAID {
        line.clear();
        if (&mut stdout).take(SAID as u64).read_until(b'\n', &mut line).await? == 0 {
            break;
        }
        let text = String::from_utf8_lossy(&line);
        if fits(&text) {
            // It has to stay open for as long as the program runs
            child.stdout = Some(stdout.into_inner());
            return Ok(Ok(text.into()));
        }
        out.push_str(&text);
    }
    let mut err = Vec::new();
    // quiet: what's missing then is from a program it left running
    let _ = timeout(REST, keep(child.stderr.take(), &mut err)).await;
    drop(child.stdin.take());
    let status = select! { status = child.wait() => Some(status?), () = sleep(REST) => None };
    Ok(Err(Said { code: status.and_then(|status| status.code()), out, err: String::from_utf8_lossy(&err).into() }))
}

// What it asks

fn print_in(text: &str) -> Option<String> {
    let print = text.split_whitespace().find(|word| word.starts_with("SHA256:"))?;
    Some(print.trim_end_matches('.').chars().take(64).collect())
}

impl Asked {
    fn answer(&mut self, prompt: &str) -> Option<String> {
        if prompt.starts_with("The authenticity of host ") && prompt.contains("continue connecting") {
            let fingerprint = print_in(prompt)?;
            if self.trusted.contains(&fingerprint) {
                return Some("yes".into());
            }
            let between = |start: &str, end: &str| Some(plain(prompt.split_once(start)?.1.split_once(end)?.0));
            let kind = between("\n", " key fingerprint is").unwrap_or_default();
            // `far (192.0.2.7)`, but one that was given by its address has that twice
            let host = between("'", "'").unwrap_or_default();
            let host = match host.strip_suffix(')').and_then(|own| own.split_once(" (")) {
                Some((name, address)) if name == address => name.to_string(),
                _ => host,
            };
            self.new = Some(HostKey { host, kind, fingerprint });
            return None;
        }
        if self.given || !self.is_for_target(prompt) {
            return None;
        }
        self.given = true;
        self.password.as_ref().map(|own| own.0.clone())
    }

    /// Whether it's the password of the computer itself that's wanted, not of one on the way there or
    /// of a key.
    fn is_for_target(&self, prompt: &str) -> bool {
        let Target { name, user, through, .. } = &self.target;
        // `ssh` cuts them off
        let who = format!("{}@{}", user.chars().take(30).collect::<String>(), name.to_lowercase().chars().take(128).collect::<String>());
        let asks = prompt.strip_prefix('(').unwrap_or(prompt);
        if asks.get(..who.len()).is_some_and(|own| own.eq_ignore_ascii_case(&who)) {
            let rest = &asks[who.len()..];
            return rest.starts_with(")") || rest.starts_with("'s password:");
        }
        // Before OpenSSH 8.9 it left out who asks
        !through && !prompt.contains('@') && !["Enter passphrase", "Enter PIN", "Confirm user"].iter().any(|own| prompt.starts_with(own))
    }
}

async fn answer(mut listener: Listener, asked: Rc<RefCell<Asked>>) {
    // quiet: without answers `ssh` says that it can't sign in
    while let Ok((read, mut write)) = listener.accept().await {
        let mut line = String::new();
        // quiet: as above
        let Ok(1..) = BufReader::new(read.take(8 << 10)).read_line(&mut line).await else { continue };
        let Ok(prompt) = serde_json::from_str::<String>(&line) else { continue };
        let answer = asked.borrow_mut().answer(&prompt);
        let said = serde_json::to_string(&answer).expect("it's always JSON") + "\n";
        // quiet: as above
        let _ = write.write_all(said.as_bytes()).await;
    }
}

/// What this program does when it's `ssh` that starts it.
pub async fn help(socket: &OsStr, prompt: Option<OsString>) -> io::Result<ExitCode> {
    let prompt = prompt.unwrap_or_default().to_string_lossy().into_owned();
    let (read, mut write) = split(paper::local::connect(Path::new(socket)).await?);
    write.write_all((serde_json::to_string(&prompt)? + "\n").as_bytes()).await?;
    let mut line = String::new();
    BufReader::new(read).read_line(&mut line).await?;
    Ok(match serde_json::from_str::<Option<String>>(&line)? {
        Some(answer) => {
            println!("{answer}");
            ExitCode::SUCCESS
        }
        None => ExitCode::FAILURE,
    })
}
