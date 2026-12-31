//! How busy this computer is, and which panels keep it so.
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process,
    sync::{Arc, Mutex, PoisonError},
    thread,
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use sysinfo::{Networks, Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// How long the computer is looked at when it wasn't lately.
const LOOK: Duration = Duration::from_millis(250);
/// For whoever asks so soon after another, it's the same.
const FRESH: Duration = Duration::from_secs(1);
/// What was counted until longer ago says nothing about now.
const OLD: Duration = Duration::from_secs(10);

/// Keeps what was counted last, since how busy something is only shows between two looks.
#[derive(Clone, Default)]
pub struct Meter(Arc<Mutex<Counted>>);

#[derive(Default)]
struct Counted {
    computer: Look,
    panels: Look,
}

#[derive(Default)]
struct Look {
    system: System,
    networks: Networks,
    at: Option<Instant>,
    said: Value,
}

impl Look {
    /// What `count` says of the time since the last look, which is this long. It isn't asked twice at once.
    fn take(&mut self, begin: impl Fn(&mut Self), count: impl Fn(&mut Self, Duration) -> Value) -> Value {
        let since = self.at.map(|at| at.elapsed());
        if since.is_some_and(|since| since < FRESH) {
            return self.said.clone();
        }
        let mut from = self.at;
        if since.is_none_or(|since| since > OLD) {
            begin(self);
            from = Some(Instant::now());
            thread::sleep(LOOK);
        }
        self.said = count(self, from.map(|from| from.elapsed()).unwrap_or(LOOK));
        self.at = Some(Instant::now());
        self.said.clone()
    }
}

fn percent(share: f32) -> f32 {
    (share * 10.).round() / 10.
}

/// Whether the system says how busy its processor is. Android keeps that from apps, and then nothing is
/// said of it rather than that nothing is in use.
fn says_busy(system: &System) -> bool {
    !system.cpus().is_empty()
}

/// How many cores there are, also where the system doesn't say how busy they are.
fn cores(system: &System) -> usize {
    #[cfg(unix)]
    if !says_busy(system) {
        // SAFETY: it only reads a value of the system's. It's -1 when there's none
        return unsafe { libc::sysconf(libc::_SC_NPROCESSORS_CONF) }.max(0) as usize;
    }
    system.cpus().len()
}

impl Meter {
    async fn count(&self, what: impl FnOnce(&mut Counted) -> Value + Send + 'static) -> Result<Value, String> {
        let own = self.0.clone();
        let counted = tokio::task::spawn_blocking(move || what(&mut own.lock().unwrap_or_else(PoisonError::into_inner)));
        counted.await.map_err(|error| error.to_string())
    }

    /// Of the whole computer. The disk is the one with Paperboard's folder.
    pub async fn computer(&self, home: PathBuf) -> Result<Value, String> {
        let begin = |look: &mut Look| {
            look.system.refresh_cpu_usage();
            look.networks = Networks::new_with_refreshed_list();
        };
        let count = move |look: &mut Look, time: Duration| {
            let system = &mut look.system;
            system.refresh_cpu_usage();
            system.refresh_memory();
            look.networks.refresh(true);
            // What only goes through this computer would count as traffic once more
            let real = || look.networks.iter().filter(|(name, _)| !is_inner(name)).map(|(_, network)| network);
            let each_second = |bytes: u64| (bytes as f64 / time.as_secs_f64()) as u64;
            // Asked of the folder itself: its path can lead through links, which a list of what's mounted says nothing of.
            // quiet: Home says that it couldn't be read
            let disk = fs4::total_space(&home).ok().zip(fs4::available_space(&home).ok());
            // One that's kept from its programs lists none, not even the one to itself
            let says_traffic = look.networks.iter().next().is_some();
            json!({
                "cpu": says_busy(system).then(|| percent(system.global_cpu_usage())),
                "cores": cores(system),
                "memory-used": system.total_memory() - system.available_memory(),
                "memory-total": system.total_memory(),
                "disk-used": disk.map(|(total, free)| total.saturating_sub(free)),
                "disk-total": disk.map(|(total, _)| total),
                "received": says_traffic.then(|| each_second(real().map(sysinfo::NetworkData::received).sum())),
                "sent": says_traffic.then(|| each_second(real().map(sysinfo::NetworkData::transmitted).sum())),
                "uptime": System::uptime() * 1000,
            })
        };
        self.count(move |own| own.computer.take(begin, count)).await
    }

    /// Of each panel with the programs that it keeps, and of Paperboard itself, which has no panel's ID. `programs` are
    /// the panels' own, by their IDs.
    pub async fn panels(&self, home: &Path, programs: HashMap<PathBuf, String>) -> Result<Value, String> {
        let kept = home.join("keep");
        // Without their threads, whose work each has too, and which are ten times as many
        let what = ProcessRefreshKind::nothing().without_tasks().with_cpu().with_memory().with_cmd(UpdateKind::OnlyIfNotSet).with_exe(UpdateKind::OnlyIfNotSet);
        let refresh = move |look: &mut Look| {
            look.system.refresh_processes_specifics(ProcessesToUpdate::All, true, what);
        };
        let begin = move |look: &mut Look| {
            look.system.refresh_cpu_usage();
            refresh(look);
        };
        let count = move |look: &mut Look, _: Duration| {
            refresh(look);
            let busy = says_busy(&look.system);
            let cores = cores(&look.system).max(1) as f32;
            let mut used: HashMap<String, (f32, u64)> = HashMap::new();
            let mut owners: HashMap<Pid, Option<String>> = HashMap::new();
            for (pid, process) in look.system.processes() {
                if let Some(owner) = owner(&look.system, *pid, &kept, &programs, &mut owners) {
                    let own = used.entry(owner).or_default();
                    own.0 += process.cpu_usage() / cores;
                    own.1 += process.memory();
                }
            }
            let mut all: Vec<_> = used.into_iter().collect();
            all.sort_by(|a, b| a.0.cmp(&b.0));
            all.into_iter().map(|(panel, (cpu, memory))| json!({ "panel": panel, "cpu": busy.then(|| percent(cpu)), "memory": memory })).collect()
        };
        self.count(move |own| own.panels.take(begin, count)).await
    }
}

/// One that goes to this computer itself, or that others go through.
fn is_inner(name: &str) -> bool {
    ["lo", "veth", "docker", "br-", "virbr", "tun", "tap", "wg", "utun", "bridge", "awdl", "llw", "vEthernet"]
        .iter()
        .any(|own| name.strip_prefix(own).is_some_and(|rest| own.ends_with('-') || rest.is_empty() || !rest.starts_with(char::is_alphabetic)))
        || name.contains("Loopback")
}

/// The panel that a process is of, which is an empty one for Paperboard's own, or `None` for all others.
fn owner(system: &System, pid: Pid, kept: &Path, programs: &HashMap<PathBuf, String>, known: &mut HashMap<Pid, Option<String>>) -> Option<String> {
    if let Some(known) = known.get(&pid) {
        return known.clone();
    }
    // Until it's known, for two that say they started each other
    known.insert(pid, None);
    let process = system.process(pid)?;
    let command = process.cmd();
    let holds = || {
        let folder = command.get(1).filter(|word| *word == "keep").and(command.get(2))?;
        let name = Path::new(folder).strip_prefix(kept).ok()?.components().next()?;
        Some(name.as_os_str().to_string_lossy().into_owned())
    };
    let is_own = || pid.as_u32() == process::id() || process.exe().is_some_and(is_app);
    let of_parent = |known: &mut _| process.parent().and_then(|parent| owner(system, parent, kept, programs, known));
    let own = holds()
        .or_else(|| command.first().and_then(|program| programs.get(Path::new(program))).cloned())
        .or_else(|| is_own().then(String::new))
        .or_else(|| of_parent(known));
    known.insert(pid, own.clone());
    own
}

/// Whether it's the app that came with this program.
fn is_app(program: &Path) -> bool {
    let own = std::env::current_exe().ok();
    program.file_stem().is_some_and(|name| name == "paperboard") && own.is_some_and(|own| own.parent() == program.parent())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn what_a_panel_runs_counts_as_its_own() {
        let folder = tempfile::tempdir().unwrap();
        // What a keeper's command says, and a program with one of its own
        let script = folder.path().join("scripts");
        std::fs::create_dir(&script).unwrap();
        std::fs::write(script.join("keep"), "sleep 30 & wait").unwrap();
        let mut kept = process::Command::new("sh").arg("keep").arg(folder.path().join("keep/terminal/1")).current_dir(&script).spawn().unwrap();
        let mut panel = process::Command::new("sleep").arg("30").spawn().unwrap();
        let programs = HashMap::from([(PathBuf::from("sleep"), "drive".to_string())]);
        // The shell may not have come to its own program yet
        let mut said = Value::Null;
        let of = |said: &Value, panel: &str| said.as_array().unwrap().iter().find(|own| own["panel"] == panel).and_then(|own| own["memory"].as_u64());
        for _ in 0..50 {
            said = Meter::default().panels(folder.path(), programs.clone()).await.unwrap();
            if of(&said, "terminal").is_some() && of(&said, "drive").is_some() {
                break;
            }
        }
        for own in [&mut kept, &mut panel] {
            own.kill().unwrap();
            own.wait().unwrap();
        }
        for own in ["terminal", "drive", ""] {
            assert!(of(&said, own).is_some_and(|memory| memory > 0), "{own}: {said}");
        }
    }

    #[test]
    fn networks_within_this_computer_are_told_apart() {
        for name in ["lo", "lo0", "veth12ab", "docker0", "br-1f2e", "utun3", "Loopback Pseudo-Interface 1"] {
            assert!(is_inner(name), "{name}");
        }
        for name in ["eth0", "enp4s0", "wlan0", "en0", "Wi-Fi", "Ethernet 2", "wlp3s0", "bond0"] {
            assert!(!is_inner(name), "{name}");
        }
    }
}
