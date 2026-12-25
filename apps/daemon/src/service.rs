//! `papercrane install-service`: has the system run Paperboard in the background. That's a unit of
//! systemd, a job of launchd or a task of Windows.
//!
//! Each is told to end only the daemon. What it left with keepers goes on, and the next one finds it.
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::{self, ExitCode},
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail, ensure};
use paper::place;
use tokio::time::sleep;

use crate::{
    cli::{Install, Listen, Service},
    keep::as_word,
    older,
    running::{self, Running},
};

const START: Duration = Duration::from_secs(20);
const END: Duration = Duration::from_secs(40);
/// How large its log gets before another is begun.
const LOG: u64 = 8 << 20;
/// Before the folder that a service is for, in its file.
const FOLDER: &str = "Paperboard data: ";

type Line = Vec<String>;

/// What the system has to be told, and in what order.
#[derive(Default)]
struct Plan {
    file: PathBuf,
    text: String,
    /// Before anything else, when it's there already.
    stop: Vec<Line>,
    start: Vec<Line>,
    /// To take it away: before its file goes, and after.
    remove: Vec<Line>,
    forget: Vec<Line>,
    /// Where one reads what it says.
    logs: String,
}

/// Whose Paperboard a service runs.
#[derive(Clone, Debug)]
struct Account {
    name: String,
    id: String,
    home: PathBuf,
}

/// All that a service's file is made of.
struct Wanted<'a> {
    service: &'a Service,
    account: Account,
    program: Line,
    folder: PathBuf,
}

pub async fn install(how: Install, chosen: Option<PathBuf>) -> Result<ExitCode> {
    let service = &how.service;
    let account = allowed(service).and_then(|()| account(service, how.run_as.as_deref()))?;
    let is_own = how.run_as.is_none();
    let folder = match &chosen {
        Some(folder) => folder.clone(),
        None => place::home_of(&account.home, |name| env::var_os(name).filter(|_| is_own))?,
    };
    // Said only when it has to be, so that the service follows when Settings moves the folder. Without
    // someone signed in, macOS and Windows don't say whose it is
    let said = chosen.is_some() || service.system && !cfg!(target_os = "linux");
    let program = program(&how.listen, said.then_some(&folder))?;
    let wanted = Wanted { service, account, program, folder };
    let plan = plan(&wanted)?;
    if service.dry_run {
        println!("Would write {}:\n\n{}\nWould run:", plan.file.display(), indent(&plan.text));
        if plan.file.exists() {
            show(&plan.stop);
        }
        show(&plan.start);
        return Ok(ExitCode::SUCCESS);
    }

    let was_there = plan.file.exists();
    if was_there {
        stop(&plan.stop, &wanted.folder).await?;
    }
    ensure!(!is_running(&wanted.folder).await?, "Paperboard is already running for {}. Quit it, then run this again", wanted.folder.display());
    if let Some(folder) = plan.file.parent() {
        fs::create_dir_all(folder)?;
    }
    fs::write(&plan.file, encoded(&plan.text)).with_context(|| format!("can't write {}", plan.file.display()))?;
    for line in &plan.start {
        run(line)?;
    }
    let since = Instant::now();
    let running = loop {
        if let Some(running) = Running::reach(&wanted.folder).await? {
            break running;
        }
        if since.elapsed() > START {
            eprintln!("The service is there, but Paperboard doesn't start. The last it said:\n\n{}\n", indent(&last_words(&wanted, &plan)));
            eprintln!("Run this again once that's solved, or remove it with `papercrane uninstall-service{}`.", service.flags());
            return Ok(ExitCode::FAILURE);
        }
        sleep(Duration::from_millis(250)).await;
    };
    println!("{} the service {}, and Paperboard {} is running.\n", if was_there { "Updated" } else { "Installed" }, service.name, running.version);
    let data = if chosen.is_some() { format!(" --data-dir {}", quoted(&wanted.folder.to_string_lossy())) } else { String::new() };
    let row = |name: &str, value: &str| println!("  {name:<9} {value}");
    row("Service", &plan.file.display().to_string());
    row("Files", &wanted.folder.display().to_string());
    row("Log", &plan.logs);
    row("Pair", &format!("papercrane pair{data}"));
    row("Remove", &format!("papercrane uninstall-service{}", service.flags()));
    if let Some(note) = note(&wanted) {
        println!("\n{note}");
    }
    Ok(ExitCode::SUCCESS)
}

pub async fn uninstall(service: &Service) -> Result<ExitCode> {
    allowed(service)?;
    let account = Account { name: String::new(), id: own_id()?, home: env::home_dir().context("this account has no home folder")? };
    let plan = plan(&Wanted { service, account, program: Vec::new(), folder: PathBuf::new() })?;
    ensure!(
        plan.file.exists(),
        "there's no service {} ({} isn't there){}",
        service.name,
        plan.file.display(),
        if service.system { "" } else { ". One for the whole computer needs --system" }
    );
    if service.dry_run {
        println!("Would run:");
        show(&plan.stop);
        show(&plan.remove);
        println!("  remove {}", plan.file.display());
        show(&plan.forget);
        return Ok(ExitCode::SUCCESS);
    }
    let text = decoded(&fs::read(&plan.file)?);
    let folder =
        text.lines().find_map(|line| Some(line.split_once(FOLDER)?.1.trim_end_matches(" -->"))).context("its file doesn't say which folder it's for")?;
    stop(&plan.stop, Path::new(folder)).await?;
    for line in &plan.remove {
        run(line)?;
    }
    fs::remove_file(&plan.file)?;
    for line in &plan.forget {
        run(line)?;
    }
    println!("Removed the service {}. Your files in {folder} stay, and game servers go on running until you end them:", service.name);
    println!("papercrane closeall --data-dir {}", quoted(folder));
    Ok(ExitCode::SUCCESS)
}

/// Whether the one who runs this may do it, and means it.
fn allowed(service: &Service) -> Result<()> {
    if service.dry_run {
        return Ok(());
    }
    match (service.system, is_administrator()) {
        (true, false) if cfg!(windows) => bail!("--system needs an administrator. Open a terminal with Run as administrator, and run this there"),
        (true, false) => bail!("--system needs an administrator. Run this with sudo"),
        (false, true) if cfg!(unix) => {
            bail!("this would be a service for root. Run it without sudo, or add --system for one that starts before anyone signs in")
        }
        _ => Ok(()),
    }
}

fn is_administrator() -> bool {
    // SAFETY: plain system calls
    #[cfg(unix)]
    return unsafe { libc::geteuid() } == 0;
    #[cfg(windows)]
    return unsafe { windows_sys::Win32::UI::Shell::IsUserAnAdmin() } != 0;
}

fn own_id() -> Result<String> {
    // SAFETY: a plain system call
    #[cfg(unix)]
    return Ok(unsafe { libc::geteuid() }.to_string());
    // Windows' own: Git's, which can come first, only says the name
    #[cfg(windows)]
    return Ok(run(&line(&[&system32("whoami.exe")]))?.trim().into());
}

/// Whose Paperboard a service runs: panels run code with all the rights this one has, so it's never
/// root's unless someone says so.
fn account(service: &Service, run_as: Option<&str>) -> Result<Account> {
    let own_home = || env::home_dir().context("this account has no home folder");
    if cfg!(windows) {
        let own = own_id()?;
        // Named as `COMPUTER\\user`. Another's home isn't known, so its folder has to be said
        let name = match run_as {
            Some(name) if name.contains(['\\', '@']) => name.into(),
            Some(name) => format!("{}\\{name}", own.split('\\').next().unwrap_or_default()),
            None => own.clone(),
        };
        let is_own = name.eq_ignore_ascii_case(&own);
        ensure!(is_own || env::var_os("PAPERBOARD_DIR").is_some(), "say where {name}'s Paperboard keeps its files, with --data-dir");
        return Ok(Account { id: name.clone(), name, home: own_home()? });
    }
    let name = match run_as.map(str::to_string).or_else(|| env::var("SUDO_USER").ok()) {
        Some(name) if service.system => name,
        _ if service.system && !service.dry_run => bail!("say whose Paperboard it is, with --run-as"),
        _ => return Ok(Account { name: run(&line(&["id", "-un"]))?.trim().into(), id: own_id()?, home: own_home()? }),
    };
    let id = run(&line(&["id", "-u", &name])).with_context(|| format!("there's no user {name}"))?.trim().to_string();
    let home = if cfg!(target_os = "macos") {
        let said = run(&line(&["dscl", ".", "-read", &format!("/Users/{name}"), "NFSHomeDirectory"]))?;
        said.split_once(':').map(|(_, home)| home.trim().to_string())
    } else {
        run(&line(&["getent", "passwd", &id]))?.split(':').nth(5).map(str::to_string)
    };
    Ok(Account { home: home.filter(|home| home.starts_with('/')).with_context(|| format!("{name} has no home folder"))?.into(), name, id })
}

/// How it's started.
fn program(listen: &Listen, folder: Option<&PathBuf>) -> Result<Line> {
    let mut line = vec![text(&folders::real(&env::current_exe()?)?)?, "serve".into()];
    if !cfg!(target_os = "linux") {
        line.push("--log".into());
    }
    let port = listen.port.map(|port| ("--port", port.to_string()));
    let host = listen.host.map(|host| ("--host", host.to_string()));
    let folder = folder.map(|folder| Ok::<_, anyhow::Error>(("--data-dir", text(folder)?))).transpose()?;
    for (flag, value) in [port, host, folder].into_iter().flatten() {
        line.extend([flag.into(), value]);
    }
    Ok(line)
}

fn text(path: &Path) -> Result<String> {
    let text = path.to_str().with_context(|| format!("{} isn't text, so no service can name it", path.display()))?;
    ensure!(!text.contains(['\n', '\r']), "{text:?} has a line break in it, so no service can name it");
    Ok(text.into())
}

fn plan(wanted: &Wanted) -> Result<Plan> {
    if cfg!(windows) {
        let base = if wanted.service.system { env::var_os("ProgramData") } else { env::var_os("LOCALAPPDATA") };
        Ok(task(wanted, &PathBuf::from(base.context("this Windows doesn't say where programs keep their files")?)))
    } else if cfg!(target_os = "macos") {
        Ok(job(wanted))
    } else if cfg!(target_os = "linux") {
        let settings = env::var_os("XDG_CONFIG_HOME").filter(|folder| !folder.is_empty()).map_or_else(|| wanted.account.home.join(".config"), PathBuf::from);
        Ok(unit(wanted, &settings))
    } else {
        bail!("services aren't supported on this system")
    }
}

/// For systemd.
fn unit(wanted: &Wanted, settings: &Path) -> Plan {
    let system = wanted.service.system;
    let name = format!("{}.service", wanted.service.name);
    let control = |words: &[&str]| [&["systemctl"][..], if system { &[] } else { &["--user"] }, words].concat().into_iter().map(String::from).collect::<Line>();
    let network = if system { "After=network-online.target\nWants=network-online.target\n" } else { "" };
    let user = if system { format!("User={}\n", wanted.account.name) } else { String::new() };
    let program = wanted.program.iter().map(|word| unit_word(word)).collect::<Vec<_>>().join(" ");
    let text = format!(
        "# Written by papercrane install-service, and removed by papercrane uninstall-service
# {FOLDER}{}
[Unit]
Description=Paperboard
Documentation=https://paperboard.dev
{network}
[Service]
{user}ExecStart={program}
Restart=on-failure
RestartSec=5
# Game servers and other programs go on, and the next one finds them
KillMode=process
# One that takes too much memory is ended alone
OOMPolicy=continue

[Install]
WantedBy={}
",
        wanted.folder.display(),
        if system { "multi-user.target" } else { "default.target" }
    );
    Plan {
        file: if system { "/etc/systemd/system".into() } else { settings.join("systemd/user") }.join(&name),
        text,
        stop: vec![control(&["stop", &name])],
        start: vec![control(&["daemon-reload"]), control(&["enable", &name]), control(&["restart", &name])],
        remove: vec![control(&["disable", &name])],
        forget: vec![control(&["daemon-reload"])],
        logs: format!("journalctl {}-u {} -f", if system { "" } else { "--user " }, wanted.service.name),
    }
}

/// A word of `ExecStart`, which is no shell's: `%` and `$` mean something of their own there.
fn unit_word(word: &str) -> String {
    let word = word.replace('%', "%%").replace('$', "$$");
    let plain = !word.is_empty() && word.chars().all(|c| c.is_ascii_alphanumeric() || "_@%+=:,./-$".contains(c));
    if plain { word } else { format!("\"{}\"", word.replace('\\', "\\\\").replace('"', "\\\"")) }
}

/// For launchd.
fn job(wanted: &Wanted) -> Plan {
    let system = wanted.service.system;
    let name = format!("dev.paperboard.{}", wanted.service.name);
    let folder = if system { "/Library/LaunchDaemons".into() } else { wanted.account.home.join("Library/LaunchAgents") };
    let file = folder.join(format!("{name}.plist"));
    let domain = if system { "system".into() } else { format!("gui/{}", wanted.account.id) };
    let words: String = wanted.program.iter().map(|word| format!("        <string>{}</string>\n", xml(word))).collect();
    let user = if system { format!("    <key>UserName</key>\n    <string>{}</string>\n", xml(&wanted.account.name)) } else { String::new() };
    let text = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by papercrane install-service, and removed by papercrane uninstall-service -->
<!-- {FOLDER}{} -->
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{name}</string>
    <key>ProgramArguments</key>
    <array>
{words}    </array>
{user}    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <!-- Game servers and other programs go on, and the next one finds them -->
    <key>AbandonProcessGroup</key>
    <true/>
</dict>
</plist>
"#,
        xml(&wanted.folder.to_string_lossy())
    );
    Plan {
        text,
        stop: vec![line(&["launchctl", "bootout", &format!("{domain}/{name}")])],
        start: vec![line(&["launchctl", "bootstrap", &domain, &file.to_string_lossy()])],
        logs: log(&wanted.folder).display().to_string(),
        file,
        ..Plan::default()
    }
}

/// For Windows' Task Scheduler. A Windows service would have to answer its service manager, and
/// couldn't be a person's own.
fn task(wanted: &Wanted, base: &Path) -> Plan {
    let service = wanted.service;
    let account = &wanted.account.id;
    // All accounts have their tasks in one place
    let owner = account.rsplit('\\').next().unwrap_or_default().replace([':', '*', '?', '"', '<', '>', '|', '/'], "_");
    let name = if service.system { format!("\\Paperboard\\{}", service.name) } else { format!("\\Paperboard\\{owner}\\{}", service.name) };
    let trigger =
        if service.system { "    <BootTrigger />".into() } else { format!("    <LogonTrigger>\n      <UserId>{}</UserId>\n    </LogonTrigger>", xml(account)) };
    // A console program would open a window, which ends it when it's closed. `conhost --headless` gives
    // it one that nobody sees. Without someone signed in there are no windows
    let (command, words) = match &wanted.program[..] {
        [] => (String::new(), Vec::new()),
        program if service.system => (program[0].clone(), program[1..].to_vec()),
        program => (system32("conhost.exe"), [&line(&["--headless"]), program, &line(&["--exit-with-parent"])].concat()),
    };
    let words = words.iter().map(|word| as_word(word)).collect::<Vec<_>>().join(" ");
    let text = format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<!-- Written by papercrane install-service, and removed by papercrane uninstall-service -->
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>{FOLDER}{}</Description>
  </RegistrationInfo>
  <Triggers>
{trigger}
    <!-- Windows doesn't start a program again that ended. This does within a minute, unless it runs -->
    <TimeTrigger>
      <Repetition>
        <Interval>PT1M</Interval>
      </Repetition>
      <StartBoundary>2000-01-01T00:00:00</StartBoundary>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>{}</UserId>
      <LogonType>{}</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <!-- Without these it's ended after three days, and game servers get less of the computer -->
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>{}</Command>
      <Arguments>{}</Arguments>
    </Exec>
  </Actions>
</Task>
"#,
        xml(&wanted.folder.to_string_lossy()),
        xml(account),
        if service.system { "S4U" } else { "InteractiveToken" },
        xml(&command),
        xml(&words)
    );
    let file = base.join("Paperboard\\services").join(format!("{}.xml", service.name));
    let mut plan = Plan {
        text,
        // Off first, or it would be started again within a minute
        stop: vec![line(&["schtasks", "/Change", "/TN", &name, "/DISABLE"]), line(&["schtasks", "/End", "/TN", &name])],
        start: vec![line(&["schtasks", "/Create", "/TN", &name, "/XML", &file.to_string_lossy(), "/F"]), line(&["schtasks", "/Run", "/TN", &name])],
        remove: vec![line(&["schtasks", "/Delete", "/TN", &name, "/F"])],
        logs: log(&wanted.folder).display().to_string(),
        file,
        ..Plan::default()
    };
    if service.system {
        let rule = format!("name=Paperboard ({})", service.name);
        let rules = |words: &[&str]| line(&[&["netsh", "advfirewall", "firewall"], words].concat());
        if let Some(program) = wanted.program.first() {
            let program = format!("program={program}");
            plan.start.insert(0, rules(&["add", "rule", &rule, "dir=in", "action=allow", &program]));
        }
        // There's none the first time, or when someone took it away
        plan.stop.push(rules(&["delete", "rule", &rule]));
    }
    plan
}

fn xml(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn system32(program: &str) -> String {
    let windows = env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    format!("{windows}\\System32\\{program}")
}

/// Task Scheduler reads UTF-16.
fn encoded(text: &str) -> Vec<u8> {
    if cfg!(windows) { "\u{feff}".encode_utf16().chain(text.replace('\n', "\r\n").encode_utf16()).flat_map(u16::to_le_bytes).collect() } else { text.into() }
}

fn decoded(bytes: &[u8]) -> String {
    match bytes.strip_prefix(&[0xff, 0xfe]) {
        Some(wide) => String::from_utf16_lossy(&wide.as_chunks().0.iter().map(|two| u16::from_le_bytes(*two)).collect::<Vec<_>>()),
        None => String::from_utf8_lossy(bytes).into(),
    }
}

async fn is_running(folder: &Path) -> Result<bool> {
    Ok(Running::reach(folder).await?.is_some() || older::is_running(folder).await)
}

/// Ends the service, however it was started, and waits until nothing answers for its folder.
async fn stop(lines: &[Line], folder: &Path) -> Result<()> {
    // One that isn't running can't be stopped, which is no trouble
    let mut said = String::new();
    for (at, line) in lines.iter().enumerate() {
        if let Err(error) = run(line) {
            said = format!("\n{error:#}");
        }
        // Windows' own way is to end it at once, so it's asked before that
        if cfg!(windows) && at == 0 {
            running::end(folder).await?;
        }
    }
    let since = Instant::now();
    while is_running(folder).await? {
        ensure!(since.elapsed() < END, "Paperboard still runs for {}{said}", folder.display());
        sleep(Duration::from_millis(100)).await;
    }
    Ok(())
}

fn last_words(wanted: &Wanted, plan: &Plan) -> String {
    if cfg!(target_os = "linux") {
        let mut words = line(&["journalctl", "-n", "20", "--no-pager", "-o", "cat", "-u", &wanted.service.name]);
        words.extend((!wanted.service.system).then(|| "--user".into()));
        return run(&words).unwrap_or_else(|error| format!("{error:#}"));
    }
    let said = fs::read_to_string(log(&wanted.folder)).unwrap_or_else(|error| format!("{}: {error}", plan.logs));
    let lines: Vec<&str> = said.lines().collect();
    lines[lines.len().saturating_sub(20)..].join("\n")
}

fn note(wanted: &Wanted) -> Option<String> {
    if wanted.service.system {
        return None;
    }
    if !cfg!(target_os = "linux") {
        let how = if cfg!(windows) { "in a terminal opened with Run as administrator: papercrane" } else { "sudo papercrane" };
        return Some(format!("It runs while you're signed in. For one that always does, remove it and run {how} install-service --system"));
    }
    let name = &wanted.account.name;
    let stays = run(&line(&["loginctl", "show-user", name, "--property=Linger", "--value"])).is_ok_and(|said| said.trim() == "yes");
    (!stays).then(|| format!("It runs while you're signed in. To have it always run: sudo loginctl enable-linger {name}"))
}

fn line(words: &[&str]) -> Line {
    words.iter().map(|word| (*word).to_string()).collect()
}

fn run(line: &[String]) -> Result<String> {
    let done = process::Command::new(&line[0]).args(&line[1..]).output().with_context(|| format!("can't run {}", line[0]))?;
    let said = |bytes: &[u8]| String::from_utf8_lossy(bytes).trim().to_string();
    ensure!(done.status.success(), "{} didn't work: {}", written(line), [said(&done.stderr), said(&done.stdout)].join("\n").trim());
    Ok(said(&done.stdout))
}

fn show(lines: &[Line]) {
    lines.iter().for_each(|line| println!("  {}", written(line)));
}

fn written(line: &[String]) -> String {
    line.iter().map(|word| quoted(word)).collect::<Vec<_>>().join(" ")
}

fn quoted(word: &str) -> String {
    if word.contains([' ', '(', '\'']) { format!("\"{word}\"") } else { word.into() }
}

fn indent(text: &str) -> String {
    text.lines().map(|line| if line.is_empty() { "\n".into() } else { format!("    {line}\n") }).collect()
}

fn log(folder: &Path) -> PathBuf {
    folder.join("logs").join("papercrane.log")
}

/// What this program says goes to a file from now on, as does what the ones it starts say.
pub fn log_to_file(folder: &Path) -> io::Result<()> {
    let file = log(folder);
    fs::create_dir_all(folder.join("logs"))?;
    if fs::metadata(&file).is_ok_and(|file| file.len() > LOG) {
        fs::rename(&file, file.with_extension("old.log"))?;
    }
    let file = fs::File::options().create(true).append(true).open(file)?;
    #[cfg(unix)]
    for own in [libc::STDOUT_FILENO, libc::STDERR_FILENO] {
        // SAFETY: both are open
        if unsafe { libc::dup2(std::os::fd::AsRawFd::as_raw_fd(&file), own) } < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Console::{STD_ERROR_HANDLE, STD_OUTPUT_HANDLE, SetStdHandle};
        let handle = std::os::windows::io::IntoRawHandle::into_raw_handle(file);
        for own in [STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            // SAFETY: it stays open for as long as this program runs
            if unsafe { SetStdHandle(own, handle) } == 0 {
                return Err(io::Error::last_os_error());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wanted(service: &Service) -> Wanted<'_> {
        Wanted {
            service,
            account: Account { name: "pim".into(), id: "PC\\pim".into(), home: "/home/pim".into() },
            program: line(&["/opt/a \"b\" 100%/$x/papercrane", "serve", "--port", "45465"]),
            folder: "/srv/a & b".into(),
        }
    }

    #[test]
    fn its_files_say_what_was_meant() {
        let mut service = Service { system: false, name: "one".into(), dry_run: false };
        let own = unit(&wanted(&service), Path::new("/c"));
        assert_eq!(own.file, Path::new("/c/systemd/user/one.service"));
        assert!(own.text.contains("\nExecStart=\"/opt/a \\\"b\\\" 100%%/$$x/papercrane\" serve --port 45465\n"), "{}", own.text);
        assert!(own.text.contains("KillMode=process") && !own.text.contains("User="));
        assert_eq!(own.start[2], ["systemctl", "--user", "restart", "one.service"]);
        let own = job(&wanted(&service));
        assert!(own.text.contains("<string>/opt/a &quot;b&quot; 100%/$x/papercrane</string>") && own.text.contains("Paperboard data: /srv/a &amp; b -->"));
        let own = task(&wanted(&service), Path::new("/l"));
        assert!(
            own.text.contains(r"<Arguments>--headless &quot;/opt/a \&quot;b\&quot; 100%/$x/papercrane&quot; serve --port 45465 --exit-with-parent</Arguments>")
        );
        assert_eq!(own.remove, [["schtasks", "/Delete", "/TN", r"\Paperboard\pim\one", "/F"]]);

        service.system = true;
        assert!(unit(&wanted(&service), Path::new("/c")).text.contains("\nUser=pim\n"));
        assert!(job(&wanted(&service)).text.contains("<key>UserName</key>\n    <string>pim</string>"));
        let own = task(&wanted(&service), Path::new("/l"));
        assert!(own.text.contains("<LogonType>S4U</LogonType>") && own.start[0].contains(&"action=allow".into()) && !own.text.contains("conhost"));
    }

    #[test]
    fn words_reach_a_windows_program_as_they_are() {
        for (word, written) in [("a", "a"), ("", "\"\""), ("a b\\", "\"a b\\\\\""), ("c:\\a", "c:\\a"), ("a\\\"b", "\"a\\\\\\\"b\"")] {
            assert_eq!(as_word(word), written);
        }
        assert_eq!(decoded(&[0xff, 0xfe, 0x61, 0, 0x3d, 0xd8, 0, 0xde]), "a😀");
    }
}
