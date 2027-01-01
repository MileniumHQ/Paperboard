//! How a server is started: the Java its version needs, tuned the way Minecraft's servers are.
use std::{fs, path::Path, process::Command};

use anyhow::{Context, Result, bail};
use paper::{ConsoleLineType, lang::decimal, panel::Panel};
use serde::Deserialize;
use sysinfo::{MemoryRefreshKind, RefreshKind, System};

use super::{pumpkin, settings::Settings, software, worlds};
use crate::{
    WORDS,
    games::{Its, Lacks, Launch},
    list::Saved,
    words::{Facts, Runtime},
};

/// The oldest whose console and settings are understood.
pub const OLDEST: [u32; 3] = [1, 12, 2];
const GB: f64 = (1_u64 << 30) as f64;
/// What a server has unless someone says otherwise.
pub const MEMORY: f64 = 4.;
/// What Java takes beyond its heap: about 0.7 GB for a Paper server with 2 GB.
const JAVA_OWN: f64 = 0.75;
/// What the system needs beside the server.
const SYSTEM_OWN: f64 = 0.5;

/// How a server before 1.17 writes its log, by the name it has in the server's folder.
const LOGGING: (&str, &str) = ("paperboard-logging.xml", include_str!("logging.xml"));
/// Paper's versions before 1.17 whose last build is safe by itself. The others never got that.
const SAFE_PAPER: [[u32; 3]; 5] = [[1, 12, 2], [1, 13, 2], [1, 14, 4], [1, 15, 2], [1, 16, 5]];

/// What the last install left to start.
#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Entry {
    Jar {
        jar: String,
    },
    /// One that needs no Java.
    Program {
        program: String,
    },
    /// NeoForge's and Forge's: a file of arguments for each system.
    Argfile {
        unix: String,
        windows: String,
    },
}

impl Entry {
    /// What has to be in the server's folder.
    fn file(&self) -> &str {
        match self {
            Self::Jar { jar } => jar,
            Self::Program { program } => program,
            Self::Argfile { unix, windows } => {
                if cfg!(windows) {
                    windows
                } else {
                    unix
                }
            }
        }
    }
}

pub fn software(saved: &Saved, lang: &str) -> Result<&'static str> {
    let id = saved.settings.get("software").map_or("paper", |own| own.as_str().unwrap_or_default());
    let own = software::ALL.iter().find(|own| own.id == id);
    Ok(own.with_context(|| WORDS.get(lang, "launch.unknownSoftware", &[("software", &id)]))?.name)
}

pub fn version(saved: &Saved) -> String {
    saved.settings.get("version").and_then(|own| own.as_str()).unwrap_or_default().into()
}

/// Which one of that version it is. Empty when its makers don't number them.
pub fn build(saved: &Saved) -> String {
    saved.settings.get("install").and_then(|own| own["build"].as_str()).unwrap_or_default().into()
}

pub fn memory(saved: &Saved) -> f64 {
    saved.settings.get("ramGB").and_then(|own| own.as_f64()).unwrap_or(MEMORY)
}

/// The computer's.
fn total_memory() -> f64 {
    let own = System::new_with_specifics(RefreshKind::nothing().with_memory(MemoryRefreshKind::nothing().with_ram()));
    own.total_memory() as f64 / GB
}

/// What a new server may use: as much as is good for one, but no more than half of what there is.
pub fn fitting_memory(good: f64) -> f64 {
    (total_memory().round() / 2.).clamp(1., good)
}

/// `1.21.4` as numbers. A pre-release counts as what it leads to.
pub fn numbers(version: &str) -> Option<[u32; 3]> {
    let mut parts = version.split(['-', ' ']).next()?.split('.');
    let mut next = || parts.next().map_or(Some(0), |part| part.parse().ok());
    let numbers = [next()?, next()?, next()?];
    (numbers[0] > 0).then_some(numbers)
}

/// Where a version is among the others: 1.21.9 comes after 1.21.9-rc1, that after -pre4, and that after -pre3.
pub fn place(version: &str) -> Option<([u32; 3], u8, u32)> {
    let stage = match version.split_once('-') {
        None => 3,
        Some((_, rest)) if rest.starts_with("rc") => 2,
        Some((_, rest)) if rest.starts_with("pre") => 1,
        Some(_) => 0,
    };
    let count = version.rsplit(|c: char| !c.is_ascii_digit()).next().and_then(|count| count.parse().ok()).filter(|_| stage < 3);
    Some((numbers(version)?, stage, count.unwrap_or_default()))
}

/// The Java that runs a version.
pub fn java_for(version: [u32; 3]) -> u32 {
    match version {
        version if version >= [26, 1, 0] => 25,
        version if version >= [1, 20, 5] => 21,
        // Its own 16 is no longer kept up
        version if version >= [1, 17, 0] => 17,
        _ => 8,
    }
}

fn entry(saved: &Saved) -> Option<Entry> {
    let Some(install) = saved.settings.get("install").filter(|own| !own.is_null()) else {
        // Before installs were recorded there was only this
        return Some(Entry::Jar { jar: "server.jar".into() });
    };
    let entry: Entry = serde_json::from_value(install["launch"].clone()).ok()?;
    let plain = |file: &str| file.split('/').all(|part| !matches!(part, "" | "." | "..") && !part.contains(['\\', ':', '\0']));
    let safe = match &entry {
        Entry::Jar { jar: own } | Entry::Program { program: own } => plain(own),
        Entry::Argfile { unix, windows } => plain(unix) && plain(windows),
    };
    safe.then_some(entry)
}

/// A heap as large as the memory can never run. Returns a warning for one that barely fits.
fn check_memory(heap: f64, total: f64, lang: &str) -> Result<Option<String>> {
    let gb = |amount: f64| {
        let text = format!("{amount:.1}");
        let text = text.strip_suffix(".0").unwrap_or(&text);
        WORDS.get(lang, "server.gb", &[("amount", &decimal(lang, text))])
    };
    if heap + JAVA_OWN > total {
        let limit = ((total - JAVA_OWN - SYSTEM_OWN) * 10.).floor() / 10.;
        let values = [gb(heap), gb(total), gb(JAVA_OWN), gb(limit.max(0.5))];
        let [heap, total, overhead, limit] = &values;
        bail!(WORDS.get(lang, "launch.memoryRefused", &[("heap", heap), ("total", total), ("overhead", overhead), ("limit", limit)]));
    }
    Ok((heap + JAVA_OWN + SYSTEM_OWN > total).then(|| WORDS.get(lang, "launch.memoryTight", &[("heap", &gb(heap)), ("total", &gb(total))])))
}

/// Aikar's flags (<https://docs.papermc.io/paper/aikars-flags>): short pauses, for a heap of a fixed
/// size. On top come huge pages where Linux offers them, and smaller objects where Java has them.
fn flags(heap: f64, java: u32, huge_pages: bool) -> Vec<String> {
    let megabytes = (heap * 1024.).round() as u64;
    let pick = |small: u32, large: u32| if heap > 12. { large } else { small };
    let mut flags = vec![
        format!("-Xmx{megabytes}M"),
        format!("-Xms{megabytes}M"),
        format!("-XX:G1NewSizePercent={}", pick(30, 40)),
        format!("-XX:G1MaxNewSizePercent={}", pick(40, 50)),
        format!("-XX:G1HeapRegionSize={}M", pick(8, 16)),
        format!("-XX:G1ReservePercent={}", pick(20, 15)),
        format!("-XX:InitiatingHeapOccupancyPercent={}", pick(15, 20)),
    ];
    // This one allows those of the rest that need it
    flags.insert(2, "-XX:+UnlockExperimentalVMOptions".into());
    let rest = [
        "+UseG1GC",
        "+ParallelRefProcEnabled",
        "MaxGCPauseMillis=200",
        "+DisableExplicitGC",
        "+AlwaysPreTouch",
        "G1HeapWastePercent=5",
        "G1MixedGCCountTarget=4",
        "G1MixedGCLiveThresholdPercent=90",
        "G1RSetUpdatingPauseTimePercent=5",
        "SurvivorRatio=32",
        "+PerfDisableSharedMem",
        "MaxTenuringThreshold=1",
    ];
    flags.extend(rest.iter().map(|flag| format!("-XX:{flag}")));
    if huge_pages {
        flags.push("-XX:+UseTransparentHugePages".into());
    }
    if java >= 25 {
        flags.push("-XX:+UseCompactObjectHeaders".into());
    }
    flags
}

/// Before 1.18.1, whatever a player wrote in the chat could make the server's log get a program from anywhere and run
/// it (Log4Shell). This is what Mojang has servers start with against that:
/// <https://www.minecraft.net/en-us/article/important-message--security-vulnerability-java-edition>.
fn guard(folder: &Path, software: &str, version: [u32; 3]) -> Result<Option<String>> {
    if version >= [1, 18, 1] {
        return Ok(None);
    }
    if version >= [1, 17, 0] {
        return Ok(Some("-Dlog4j2.formatMsgNoLookups=true".into()));
    }
    // It has colors in its console that way. A modpack can want any build of the others, also an unsafe one
    if software == "paper" && SAFE_PAPER.contains(&version) {
        return Ok(None);
    }
    let (name, text) = LOGGING;
    fs::write(folder.join(name), text).with_context(|| name.to_string())?;
    Ok(Some(format!("-Dlog4j.configurationFile={name}")))
}

pub fn launch(&Its { saved, folder, lang, .. }: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
    let say = |key: &str, values: &[(&str, &dyn std::fmt::Display)]| WORDS.get(lang, key, values);
    let version = numbers(&facts.version).with_context(|| say("launch.noVersion", &[("version", &format!("{:?}", facts.version))]))?;
    if version < OLDEST {
        bail!(say("launch.tooOld", &[("version", &facts.version), ("minimum", &OLDEST.map(|part| part.to_string()).join("."))]));
    }
    let entry = entry(saved).with_context(|| say("launch.unreadable", &[]))?;
    if !folder.join(entry.file()).is_file() {
        bail!(say("launch.entryMissing", &[("entry", &entry.file()), ("software", &facts.software), ("version", &facts.version)]));
    }
    let is_pumpkin = matches!(entry, Entry::Program { .. });
    if !pumpkin::fits(folder, &facts.world, is_pumpkin)? {
        bail!(say(if is_pumpkin { "launch.othersWorld" } else { "launch.pumpkinsWorld" }, &[("world", &facts.world), ("software", &facts.software)]));
    }
    if is_pumpkin {
        if let Some(port) = moved {
            // It takes that from nowhere else. `over` puts it back
            let mut own = Settings::load(folder)?;
            own.set("server-port", &port.to_string());
            own.save()?;
        }
        let mut command = Command::new(folder.join(entry.file()));
        command.current_dir(folder);
        let starting = say("launch.startingAlone", &[("software", &facts.software), ("version", &facts.version)]);
        return Ok(Launch { command, says: vec![(ConsoleLineType::Info, starting)] });
    }
    let software = &saved.choice().software;
    worlds::settle(folder, &facts.world, software == "paper" && version < worlds::TOGETHER, lang)?;
    let java = java_for(version);
    let name = Runtime::Java(java);
    let Some(home) = Panel::package(&name.package()) else { bail!(Lacks::Runtime(name)) };
    let program = home.join("bin").join(if cfg!(windows) { "java.exe" } else { "java" });
    let tight = check_memory(facts.memory, total_memory(), lang)?;
    // "always [madvise] never" has brackets around what's chosen. Only Linux has the file
    let huge_pages = fs::read_to_string("/sys/kernel/mm/transparent_hugepage/enabled").is_ok_and(|modes| !modes.contains("[never]"));

    let mut command = Command::new(program);
    command.current_dir(folder).env("JAVA_HOME", home).args(flags(facts.memory, java, huge_pages));
    // Nothing here is a terminal to it, but the console shows its colors
    command.args(["-Dterminal.ansi=true", "-Dnet.kyori.ansi.colorLevel=truecolor"]);
    command.args(guard(folder, software, version)?);
    if software == "paper" && version == [1, 17, 0] {
        // It wants the 16 that's no longer kept up, and runs just as well on this one
        command.arg("-DPaper.IgnoreJavaVersion=true");
    }
    match &entry {
        Entry::Argfile { .. } => command.arg(format!("@{}", entry.file())),
        _ => command.args(["-jar", entry.file()]),
    };
    command.arg("nogui");
    if let Some(port) = moved {
        command.args(["--port", &port.to_string()]);
    }
    let starting = say("launch.starting", &[("software", &facts.software), ("version", &facts.version), ("java", &name)]);
    let says = tight.map(|tight| (ConsoleLineType::Warn, tight)).into_iter().chain([(ConsoleLineType::Info, starting)]).collect();
    Ok(Launch { command, says })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn each_version_gets_its_java_and_a_record_cannot_lead_outside() {
        let java = |version| numbers(version).map(java_for);
        assert_eq!(["1.12.2", "1.17", "1.20.4", "1.20.5-rc1", "1.21.11", "26.1"].map(java), [Some(8), Some(17), Some(17), Some(21), Some(21), Some(25)]);
        assert_eq!(["", "latest", "24w14a"].map(java), [None; 3]);

        let with = |launch| {
            let server = json!({"id": "a", "name": "A", "game": "minecraft", "directory": "", "settings": {"install": {"launch": launch}}});
            entry(&serde_json::from_value(server).unwrap())
        };
        assert_eq!(with(json!({"type": "jar", "jar": "paper.jar"})), Some(Entry::Jar { jar: "paper.jar".into() }));
        assert!(with(json!({"type": "argfile", "unix": "libraries/x/unix_args.txt", "windows": "libraries/x/win_args.txt"})).is_some());
        for bad in ["../a.jar", "/a.jar", "a//b.jar", "C:\\a.jar", ""] {
            assert_eq!(with(json!({"type": "jar", "jar": bad})), None, "{bad}");
        }
    }

    #[test]
    fn no_message_makes_an_old_server_get_a_program() {
        let folder = tempfile::tempdir().unwrap();
        let guard = |software, version| guard(folder.path(), software, numbers(version).unwrap()).unwrap();
        let flag = Some("-Dlog4j2.formatMsgNoLookups=true".to_string());
        assert_eq!(["1.17", "1.18-rc1", "1.18"].map(|version| guard("vanilla", version)), [flag.clone(), flag.clone(), flag.clone()]);
        assert_eq!((guard("paper", "1.17.1"), guard("paper", "1.16.5"), guard("vanilla", "1.18.1")), (flag, None, None));
        let file = folder.path().join(LOGGING.0);
        assert!(!file.exists());
        for (software, version) in [("vanilla", "1.12.2"), ("vanilla", "1.16.5"), ("paper", "1.16.4"), ("fabric", "1.16.5"), ("forge", "1.12.2")] {
            assert_eq!(guard(software, version), Some(format!("-Dlog4j.configurationFile={}", LOGGING.0)));
            // Also when someone changed it
            assert_eq!(fs::read_to_string(&file).unwrap(), LOGGING.1);
            fs::write(&file, "<Configuration/>").unwrap();
        }
        assert!(!LOGGING.1.replace("%msg{nolookups}", "").contains("%m"));
    }

    #[test]
    fn a_heap_that_cannot_fit_is_refused() {
        assert!(check_memory(8., 8., "en").is_err());
        assert!(check_memory(7., 8., "en").unwrap().is_some());
        assert_eq!(check_memory(4., 8., "en").unwrap(), None);
    }
}
