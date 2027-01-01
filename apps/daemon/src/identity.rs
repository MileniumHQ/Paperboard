//! What this computer is: its system, what's built on that, what it runs in, its motherboard, and
//! an agent that operates it. It says what v0.5 says, since either can be asked by the other.
use std::{
    collections::HashMap,
    env,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, ExitCode},
    sync::LazyLock,
};

use anyhow::{Context, Result, ensure};
use paper::{Identity, Part};
use serde_json::Value;

/// This computer's own. It's found once, as a computer doesn't become another while this runs.
pub static OWN: LazyLock<Identity> = LazyLock::new(|| identify(&Facts::here()));

/// As Node names it, which v0.5 goes by.
pub fn arch() -> &'static str {
    match env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "ia32",
        "powerpc64" => "ppc64",
        other => other,
    }
}

/// `papercrane identify`
pub fn print(json: bool) -> Result<ExitCode> {
    let own = &*OWN;
    if json {
        let mut all = serde_json::to_value(own)?;
        all["arch"] = arch().into();
        println!("{}", serde_json::to_string_pretty(&all)?);
        return Ok(ExitCode::SUCCESS);
    }
    let system = own.distro_id.as_ref().unwrap_or(&own.os);
    let system = own.os_version.as_ref().map_or_else(|| system.clone(), |version| format!("{system} {version}"));
    let rows = [
        ("Operated by", own.operator.as_ref().map(Part::to_string)),
        ("System", own.flavor.as_ref().map(Part::to_string)),
        ("OS", Some(format!("{} ({system})", own.distro_name.as_ref().unwrap_or(&own.os)))),
        ("Runs in", own.machine.as_ref().map(Part::to_string)),
        ("Board", own.board.clone()),
        ("Arch", Some(arch().into())),
    ];
    for (name, value) in rows {
        if let Some(value) = value {
            println!("{name:<12} {value}");
        }
    }
    Ok(ExitCode::SUCCESS)
}

/// All that's known of a computer before it's named.
#[derive(Default)]
struct Facts {
    /// As `env::consts::OS`.
    system: String,
    /// The folder that all of its files are in: `/`, unless a test has others.
    root: PathBuf,
    /// This account's, in `root`.
    home: PathBuf,
    env: HashMap<String, String>,
    host: String,
    /// What the system says of itself: Windows' registry by the names of its values, macOS' `version` and `virtual`, and
    /// Android's `characteristics`.
    said: HashMap<String, String>,
    /// On Windows and macOS. On Linux there are files for it.
    has_battery: bool,
}

const VERSION: &str = r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion";
const BIOS: &str = r"HKLM\HARDWARE\DESCRIPTION\System\BIOS";
const DEVICES: &str = r"HKLM\SYSTEM\CurrentControlSet\Enum\ACPI";
/// The battery of a computer, rather than one of something plugged in to it.
const BATTERY: &str = "PNP0C0A";

impl Facts {
    fn here() -> Self {
        let mut own = Self {
            system: env::consts::OS.into(),
            root: "/".into(),
            home: env::home_dir().unwrap_or_default(),
            env: env::vars_os().filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?))).collect(),
            host: gethostname::gethostname().to_string_lossy().into_owned(),
            ..Self::default()
        };
        if cfg!(windows) {
            for key in [VERSION, BIOS] {
                own.said.extend(ask("reg.exe", &["query", key]).map(|said| values(&said)).unwrap_or_default());
            }
            // It answers with an error when it finds none
            own.has_battery = Command::new("reg.exe")
                .args(["query", DEVICES, "/k", "/f", BATTERY])
                .output()
                .is_ok_and(|said| String::from_utf8_lossy(&said.stdout).lines().any(|line| line.trim_end().ends_with(&format!("\\{BATTERY}"))));
        } else if cfg!(target_os = "macos") {
            let said = [("version", ask("sw_vers", &["-productVersion"])), ("virtual", ask("sysctl", &["-n", "kern.hv_vmm_present"]))];
            own.said = said.into_iter().filter_map(|(name, said)| Some((name.into(), said?.trim().into()))).collect();
            own.has_battery = ask("pmset", &["-g", "batt"]).is_some_and(|said| said.contains("InternalBattery"));
        } else if cfg!(target_os = "android") {
            own.said.extend(ask("getprop", &["ro.build.characteristics"]).map(|said| ("characteristics".into(), said.trim().into())));
        }
        own
    }

    fn at(&self, path: &str) -> PathBuf {
        self.root.join(path.trim_start_matches('/'))
    }

    fn has(&self, path: &str) -> bool {
        self.at(path).exists()
    }

    /// `None` when there's nothing, or this account may not know.
    fn read(&self, path: &str) -> Option<String> {
        text(&self.at(path))
    }

    /// A file that holds one word or name.
    fn line(&self, path: &str) -> Option<String> {
        first_line(&self.read(path)?)
    }

    fn list(&self, folder: &str) -> Vec<String> {
        // quiet: a folder that isn't there has nothing in it
        fs::read_dir(self.at(folder)).map_or_else(|_| Vec::new(), |all| all.flatten().map(|own| own.file_name().to_string_lossy().into_owned()).collect())
    }

    fn is_linux(&self) -> bool {
        self.system == "linux"
    }
}

fn text(path: &Path) -> Option<String> {
    let mut text = Vec::new();
    // quiet: what isn't there isn't said. None of these is long
    File::open(path).ok()?.take(1 << 20).read_to_end(&mut text).ok()?;
    Some(String::from_utf8_lossy(&text).into_owned())
}

fn first_line(text: &str) -> Option<String> {
    let line = text.lines().next()?.replace('\0', "");
    Some(line.trim().to_string()).filter(|line| !line.is_empty())
}

/// What one of the system's own programs says. A computer that doesn't answer is named without it.
fn ask(program: &str, words: &[&str]) -> Option<String> {
    let said = Command::new(program).args(words).output().map_err(anyhow::Error::from).and_then(|said| {
        ensure!(said.status.success(), "{}", String::from_utf8_lossy(&said.stderr).trim());
        String::from_utf8(said.stdout).context("it didn't answer with text")
    });
    said.inspect_err(|error| eprintln!("papercrane: {program} doesn't say what this computer is: {error:#}")).ok()
}

/// What `reg query` prints: `    Name    REG_SZ    Value`.
fn values(said: &str) -> HashMap<String, String> {
    let value = |line: &str| {
        let (name, rest) = line.split_once("    REG_")?;
        let (_, value) = rest.split_once("    ")?;
        Some((name.trim().to_string(), value.trim().to_string()))
    };
    said.lines().filter_map(value).collect()
}

/// `NAME=value` in each line, as in os-release.
fn names(text: &str) -> HashMap<String, String> {
    let name = |line: &str| {
        let (name, value) = line.trim().split_once('=')?;
        let value = value.trim();
        let quoted = ['"', '\''].into_iter().find_map(|quote| Some((quote, value.strip_prefix(quote)?.strip_suffix(quote)?)));
        let value = match quoted {
            Some(('"', inside)) => ["\\\"", "\\$", "\\`", "\\\\"].into_iter().fold(inside.to_string(), |text, own| text.replace(own, &own[1..])),
            Some((_, inside)) => inside.into(),
            None => value.into(),
        };
        (!name.starts_with('#')).then(|| (name.into(), value))
    };
    text.lines().filter_map(name).collect()
}

fn part(id: &str, name: &str, version: Option<String>) -> Part {
    Part { id: id.into(), name: name.into(), version: version.filter(|own| !own.is_empty()) }
}

fn identify(facts: &Facts) -> Identity {
    let board = Board::of(facts);
    let mut own = match facts.system.as_str() {
        "linux" => linux(facts, &board),
        "macos" => macos(facts),
        "windows" => windows(facts, &board),
        other => Identity { os: other.into(), ..Identity::default() },
    };
    if own.machine.is_none() {
        own.board = board.name();
    }
    own.operator = operator(facts);
    own.icon = icon(facts, &own, &board).into();
    own
}

fn linux(facts: &Facts, board: &Board) -> Identity {
    let release = ["/etc/os-release", "/usr/lib/os-release"].into_iter().find_map(|path| facts.read(path)).map(|text| names(&text)).unwrap_or_default();
    let said = |name: &str| release.get(name).filter(|value| !value.is_empty()).cloned();
    Identity {
        os: "linux".into(),
        os_version: said("VERSION_ID").or_else(|| said("BUILD_ID").filter(|own| own != "rolling")),
        distro_id: Some(said("ID").map_or_else(|| "linux".into(), |id| id.to_lowercase())),
        distro_name: Some(said("PRETTY_NAME").or_else(|| said("NAME")).unwrap_or_else(|| "Linux".into())),
        flavor: flavor(facts, said("VERSION_CODENAME")),
        machine: container(facts).or_else(|| board.machine()).or_else(|| {
            // Amazon's older ones only say Xen, and one that no rule names is still virtual
            let is_amazon = facts.line("/sys/hypervisor/uuid").is_some_and(|id| id.to_lowercase().starts_with("ec2"));
            let is_virtual = || {
                let processor = facts.read("/proc/cpuinfo").unwrap_or_default();
                processor.lines().any(|line| line.starts_with("flags") && line.split_whitespace().any(|flag| flag == "hypervisor"))
            };
            if is_amazon { Some(part("aws", "AWS EC2", None)) } else { is_virtual().then(virtual_machine) }
        }),
        ..Identity::default()
    }
}

fn virtual_machine() -> Part {
    part("vm", "Virtual machine", None)
}

/// What's built on a Linux that names itself after that.
fn flavor(facts: &Facts, codename: Option<String>) -> Option<Part> {
    let in_home = facts.home.join(".local/share/omarchy");
    // Its entry in pacman's list is `omarchy-<version>-<build>`
    let packages = facts.list("/var/lib/pacman/local");
    let package = |name: &str| {
        packages.iter().find_map(|own| {
            let (version, build) = own.strip_prefix(name)?.strip_prefix('-')?.split_once('-')?;
            (!version.is_empty() && !build.is_empty() && !build.contains('-')).then(|| version.split_once(':').map_or(version, |(_, own)| own).to_string())
        })
    };
    let omarchy = package("omarchy").or_else(|| package("omarchy-dev")).or_else(|| first_line(&text(&in_home.join("version"))?));
    if omarchy.is_some() || facts.has("/usr/share/omarchy") || in_home.exists() {
        return Some(part("omarchy", "Omarchy", omarchy));
    }
    if facts.has("/etc/rpi-issue") {
        let codename = codename.map(|name| name.chars().take(1).flat_map(char::to_uppercase).chain(name.chars().skip(1)).collect());
        return Some(part("raspberrypi", "Raspberry Pi OS", codename));
    }
    if facts.has("/usr/bin/pveversion") {
        // `sub version { return '8.2.4' }`, over a few lines
        let text = facts.read("/usr/share/perl5/PVE/pvecfg.pm").unwrap_or_default();
        let version = text.split_once("sub version ").and_then(|(_, rest)| rest.split('\'').nth(1)).map(String::from);
        return Some(part("proxmox", "Proxmox VE", version));
    }
    if facts.has("/usr/local/bin/freenas-debug") {
        // quiet: one that's written otherwise is still TrueNAS
        let all = facts.read("/data/manifest.json").and_then(|text| serde_json::from_str::<Value>(&text).ok());
        return Some(part("truenas", "TrueNAS", all.and_then(|all| all["version"].as_str().map(String::from))));
    }
    if let Some(text) = facts.read("/etc/unraid-version") {
        return Some(part("unraid", "Unraid", names(&text).remove("version")));
    }
    if facts.has("/usr/syno") {
        let text = ["/etc.defaults/VERSION", "/etc/VERSION"].into_iter().find_map(|path| facts.read(path)).unwrap_or_default();
        return Some(part("synology", "Synology DSM", names(&text).remove("productversion")));
    }
    None
}

/// What a Linux runs in that shares its kernel, or a system of someone else's.
fn container(facts: &Facts) -> Option<Part> {
    if ["/opt/google/cros-containers", "/dev/.container_token", "/etc/apt/sources.list.d/cros.list"].iter().any(|path| facts.has(path)) {
        let version = facts.line("/dev/.cros_milestone").filter(|own| own.bytes().all(|own| own.is_ascii_digit()));
        return Some(part("chromeos", "ChromeOS", version));
    }
    let kernel = facts.line("/proc/sys/kernel/osrelease").unwrap_or_default();
    let env = |name: &str| facts.env.get(name);
    if kernel.to_lowercase().contains("microsoft-standard-wsl2") {
        return Some(part("wsl", "WSL", Some("2".into())));
    }
    // The first WSL has no kernel of Linux
    if kernel.ends_with("-Microsoft") {
        return Some(part("wsl", "WSL", Some("1".into())));
    }
    if env("WSL_DISTRO_NAME").is_some() {
        return Some(part("wsl", "WSL", env("WSL_INTEROP").map(|_| "2".into())));
    }
    let all = [
        (env("CODESPACES").is_some_and(|own| own == "true"), "codespaces", "GitHub Codespaces"),
        (env("GITPOD_WORKSPACE_ID").is_some_and(|own| !own.is_empty()), "gitpod", "Gitpod"),
        (facts.has("/.dockerenv"), "docker", "Docker"),
        (facts.has("/run/.containerenv"), "podman", "Podman"),
    ];
    all.into_iter().find(|(is, ..)| *is).map(|(_, id, name)| part(id, name, None))
}

fn macos(facts: &Facts) -> Identity {
    const NAMES: [(&str, &str); 7] =
        [("11", "Big Sur"), ("12", "Monterey"), ("13", "Ventura"), ("14", "Sonoma"), ("15", "Sequoia"), ("26", "Tahoe"), ("27", "Golden Gate")];
    let version = facts.said.get("version").map(|own| own.split('.').next().unwrap_or(own).to_string());
    let name = NAMES.iter().find(|(own, _)| version.as_deref() == Some(own));
    Identity {
        os: "macos".into(),
        os_version: version,
        distro_id: Some("macos".into()),
        distro_name: Some(name.map_or_else(|| "macOS".into(), |(_, name)| format!("macOS {name}"))),
        machine: facts.said.get("virtual").filter(|own| *own == "1").map(|_| virtual_machine()),
        ..Identity::default()
    }
}

fn windows(facts: &Facts, board: &Board) -> Identity {
    let said = |name: &str| facts.said.get(name).filter(|value| !value.is_empty()).cloned();
    let build = said("CurrentBuildNumber").unwrap_or_default();
    let release = said("DisplayVersion");
    let (id, name, version) = if said("InstallationType").is_some_and(|kind| kind.starts_with("Server")) {
        // "Windows Server 2025 Datacenter": people know it by the year
        let product = said("ProductName").unwrap_or_default();
        let year = product.split_whitespace().find(|word| word.len() == 4 && word.bytes().all(|own| own.is_ascii_digit())).map(String::from);
        ("windows-server", "Windows Server", year.or(release).unwrap_or(build))
    } else {
        // Its name in there is Windows 10 on 11 too
        let major = if build.parse::<u32>().is_ok_and(|build| build < 22000) { "10" } else { "11" };
        ("windows", "Windows", release.map_or_else(|| major.into(), |release| format!("{major} {release}")))
    };
    Identity {
        os: "windows".into(),
        os_version: Some(version),
        distro_id: Some(id.into()),
        distro_name: Some(name.into()),
        machine: board.machine(),
        ..Identity::default()
    }
}

/// An agent whose computer it is.
fn operator(facts: &Facts) -> Option<Part> {
    // quiet: a file that's written otherwise is another container's
    let container = facts.read("/container_info.json").and_then(|text| serde_json::from_str::<Value>(&text).ok());
    let is_duet = facts.has("/mnt/project-files/uploads/hearth")
        || container.is_some_and(|own| own["container_name"].as_str().is_some_and(|name| name.contains("--aibo--")));
    if is_duet {
        return Some(part("claude-duet", "Claude Duet", None));
    }
    let user = ["USER", "USERNAME"].into_iter().find_map(|name| facts.env.get(name));
    let marks = [
        facts.host.to_lowercase().starts_with("grok-bot-vm-"),
        user.is_some_and(|user| user == "box"),
        facts.env.keys().any(|name| name.starts_with("SAND_")),
        facts.has("/exec-daemon"),
    ];
    if marks.into_iter().filter(|mark| *mark).count() >= 2 {
        return Some(part("grok-bot", "Grok Bot", None));
    }
    // Duet has this too
    if facts.env.get("CLAUDE_CODE_REMOTE").is_some_and(|own| own == "true") {
        return Some(part("claude-code", "Claude Code", None));
    }
    // ChatGPT's cloud tasks and Dots run in the same containers, and nothing in one says which it is
    (facts.line("/proc/1/comm").as_deref() == Some("codex")).then(|| part("openai-cloud", "OpenAI Cloud", None))
}

/// What a computer's maker wrote into it.
#[derive(Default)]
struct Board {
    maker: String,
    model: String,
    asset: String,
    board_maker: String,
    board: String,
    /// The number of its shape. Only Linux says it.
    chassis: String,
    /// The name of a small computer that has none of those, such as a Raspberry Pi.
    whole: Option<String>,
}

/// Shapes that are carried around, those of servers, and those of neither: hand-helds, tablets, sticks.
const PORTABLE: [&str; 9] = ["8", "9", "10", "11", "12", "14", "30", "31", "32"];
const SERVER: [&str; 5] = ["17", "23", "25", "28", "29"];
const ODD: [&str; 4] = ["11", "30", "33", "36"];

impl Board {
    fn of(facts: &Facts) -> Self {
        if facts.is_linux() {
            let at = |name: &str| facts.line(&format!("/sys/class/dmi/id/{name}")).unwrap_or_default();
            return Self {
                maker: at("sys_vendor"),
                model: at("product_name"),
                asset: at("chassis_asset_tag"),
                board_maker: at("board_vendor"),
                board: at("board_name"),
                chassis: at("chassis_type"),
                whole: facts.line("/proc/device-tree/model"),
            };
        }
        let said = |name: &str| facts.said.get(name).cloned().unwrap_or_default();
        Self {
            maker: said("SystemManufacturer"),
            model: said("SystemProductName"),
            board_maker: said("BaseBoardManufacturer"),
            board: said("BaseBoardProduct"),
            ..Self::default()
        }
    }

    /// The cloud or the program that a virtual one runs in.
    fn machine(&self) -> Option<Part> {
        let (maker, model) = (self.maker.as_str(), self.model.as_str());
        let either = |start: &str| maker.starts_with(start) || model.starts_with(start);
        let all = [
            (self.asset == "7783-7084-3265-9085-8269-3286-77", "azure", "Azure"),
            (maker == "Amazon EC2", "aws", "AWS EC2"),
            (model == "Google Compute Engine", "gcp", "Google Cloud"),
            (maker == "DigitalOcean", "digitalocean", "DigitalOcean"),
            (maker == "Hetzner", "hetzner", "Hetzner Cloud"),
            (["Linode", "Akamai"].contains(&maker), "linode", "Akamai Cloud"),
            (maker == "Vultr", "vultr", "Vultr"),
            (self.asset == "OracleCloud.com", "oracle", "Oracle Cloud"),
            (maker == "Scaleway", "scaleway", "Scaleway"),
            (model.starts_with("Alibaba Cloud ECS"), "alibaba", "Alibaba Cloud"),
            (["OpenStack Nova", "OpenStack Compute"].contains(&model), "openstack", "OpenStack"),
            (either("Apple Virtualization"), "apple-virtualization", "Apple Virtualization"),
            (maker.starts_with("VMware"), "vmware", "VMware"),
            (maker == "innotek GmbH" || model == "VirtualBox", "virtualbox", "VirtualBox"),
            (maker == "Microsoft Corporation" && model == "Virtual Machine", "hyperv", "Hyper-V"),
            (either("BHYVE"), "bhyve", "bhyve"),
            (maker.starts_with("Parallels"), "parallels", "Parallels"),
            (maker == "Xen", "xen", "Xen"),
            (["QEMU", "KVM", "Bochs"].into_iter().any(either), "qemu", "QEMU"),
        ];
        all.into_iter().find(|(is, ..)| *is).map(|(_, id, name)| part(id, name, None))
    }

    /// Its motherboard, when that's one that people buy. A laptop's only has a part's number.
    fn name(&self) -> Option<String> {
        const MAKERS: [(&str, &str); 9] = [
            ("asustek", "ASUS"),
            ("micro-star", "MSI"),
            ("gigabyte", "Gigabyte"),
            ("asrock", "ASRock"),
            ("biostar", "Biostar"),
            ("evga", "EVGA"),
            ("nzxt", "NZXT"),
            ("supermicro", "Supermicro"),
            ("super micro", "Supermicro"),
        ];
        let sold = || {
            let maker = self.board_maker.to_lowercase();
            let (_, maker) = MAKERS.into_iter().find(|(start, _)| maker.starts_with(start))?;
            let (board, model) = (self.board.to_lowercase(), self.model.to_lowercase());
            // A computer that someone built is named after its board, or not at all
            let is_built = !is_filled(&model) || board.contains(&model);
            let is_one = is_filled(&board) && is_built && !PORTABLE.contains(&self.chassis.as_str());
            is_one.then(|| if board.starts_with(&maker.to_lowercase()) { self.board.clone() } else { format!("{maker} {}", self.board) })
        };
        sold().or_else(|| self.whole.clone())
    }
}

/// Whether a maker wrote something there, rather than leaving what was in it.
fn is_filled(name: &str) -> bool {
    const LEFT: [&str; 22] = [
        "tobefilledbyoem",
        "tbdbyoem",
        "defaultstring",
        "productname",
        "systemproductname",
        "systemname",
        "systemmanufacturer",
        "baseboardproductname",
        "notapplicable",
        "notspecified",
        "notavailable",
        "noassetinformation",
        "superserver",
        "n/a",
        "none",
        "null",
        "invalid",
        "unknown",
        "oem",
        "123456789",
        "0123456789",
        "",
    ];
    let name: String = name.to_lowercase().chars().filter(|own| !own.is_whitespace() && *own != '.').collect();
    let is_one_letter = |own: char| name.chars().all(|c| c == own);
    !LEFT.contains(&name.as_str()) && !name.starts_with("type2-board") && !is_one_letter('0') && !is_one_letter('x')
}

/// For a computer of its own kind, or one that nothing is known of.
const ODD_ICON: &str = "indeterminate_question_box";

/// A Material Symbol for what kind of computer it is.
fn icon(facts: &Facts, own: &Identity, board: &Board) -> &'static str {
    const CLOUDS: [&str; 11] = ["azure", "aws", "gcp", "digitalocean", "hetzner", "linode", "vultr", "oracle", "scaleway", "alibaba", "openstack"];
    let id = |part: &Option<Part>| part.as_ref().map_or("", |own| own.id.as_str()).to_string();
    let (machine, flavor) = (id(&own.machine), id(&own.flavor));
    let chassis = board.chassis.as_str();
    // What comes and goes with whatever made it
    if own.operator.is_some() || ["docker", "podman", "codespaces", "gitpod"].contains(&machine.as_str()) {
        return ODD_ICON;
    }
    if machine == "chromeos" {
        return "laptop_chromebook";
    }
    if own.os == "android" {
        let is_tablet = facts.said.get("characteristics").is_some_and(|own| own.split(',').any(|own| own == "tablet"));
        return if is_tablet { "tablet_android" } else { "smartphone" };
    }
    if own.os == "macos" {
        return if facts.has_battery { "laptop_mac" } else { "desktop_mac" };
    }
    let supplies = if facts.is_linux() { facts.list("/sys/class/power_supply") } else { Vec::new() };
    let is_battery =
        |name: &String| ["BAT", "CMB"].iter().any(|start| name.strip_prefix(start).is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit())));
    let is_portable = facts.has_battery || supplies.iter().any(|name| is_battery(name) || name.starts_with("macsmc-battery")) || PORTABLE.contains(&chassis);
    let is_server = own.distro_id.as_deref() == Some("windows-server")
        || ["proxmox", "truenas", "unraid", "synology"].contains(&flavor.as_str())
        || CLOUDS.contains(&machine.as_str());
    if is_server {
        return "dns";
    }
    if own.os == "windows" || machine == "wsl" {
        return if is_portable { "laptop_windows" } else { "desktop_windows" };
    }
    // A Steam Deck says that it's a laptop, or something else
    if !facts.is_linux() || board.maker == "Valve" || ODD.contains(&chassis) {
        return ODD_ICON;
    }
    if SERVER.contains(&chassis) {
        return "dns";
    }
    let is_apple =
        board.maker.split_whitespace().next() == Some("Apple") || board.maker.is_empty() && board.whole.as_ref().is_some_and(|own| own.starts_with("Apple "));
    if is_apple && machine.is_empty() {
        return if is_portable { "laptop_mac" } else { "desktop_mac" };
    }
    if is_portable {
        return if board.maker.eq_ignore_ascii_case("google") { "laptop_chromebook" } else { "computer" };
    }
    // Someone sits at one that has a desktop to sign in to. NixOS keeps those elsewhere
    let mut desktops =
        ["/usr/share", "/run/current-system/sw/share"].into_iter().flat_map(|share| ["wayland-sessions", "xsessions"].map(|own| format!("{share}/{own}")));
    if desktops.any(|folder| !facts.list(&folder).is_empty()) { "monitor" } else { "dns" }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Linux with these files.
    fn linux(files: &[(&str, &str)], change: impl FnOnce(&mut Facts)) -> Identity {
        let root = tempfile::tempdir().unwrap();
        for (path, inside) in files {
            let path = root.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, inside).unwrap();
        }
        let mut facts = Facts { system: "linux".into(), root: root.path().into(), home: root.path().join("home"), ..Facts::default() };
        change(&mut facts);
        identify(&facts)
    }

    fn windows(said: &[(&str, &str)]) -> Identity {
        let said = said.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect();
        identify(&Facts { system: "windows".into(), said, ..Facts::default() })
    }

    fn part_of(part: &Option<Part>) -> String {
        part.as_ref().map(Part::to_string).unwrap_or_default()
    }

    #[cfg(not(windows))]
    const ARCH: (&str, &str) = ("etc/os-release", "NAME=\"Arch Linux\"\nPRETTY_NAME=\"Arch Linux\"\nID=arch\nBUILD_ID=rolling\n");
    const DEBIAN: (&str, &str) =
        ("etc/os-release", "PRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"\nVERSION_ID=\"12\"\nVERSION_CODENAME=bookworm\nID=debian\n");

    /// What it's named is what v0.5 names it, by the same marks. Windows can't have a file with the name of Omarchy's.
    #[cfg(not(windows))]
    #[test]
    fn a_computer_is_named_after_what_it_is() {
        let built = [
            ARCH,
            ("sys/class/dmi/id/board_vendor", "ASUSTeK COMPUTER INC.\n"),
            ("sys/class/dmi/id/board_name", "ROG STRIX B650E-F GAMING WIFI\n"),
            ("sys/class/dmi/id/product_name", "System Product Name\n"),
            ("sys/class/dmi/id/chassis_type", "3\n"),
            ("usr/share/wayland-sessions/plasma.desktop", ""),
            ("var/lib/pacman/local/omarchy-keyring-1-1/desc", ""),
            ("var/lib/pacman/local/omarchy-1:4.0.1-2/desc", ""),
        ];
        let own = linux(&built, |_| {});
        assert_eq!((own.icon.as_str(), own.board.as_deref(), own.os_version), ("monitor", Some("ASUS ROG STRIX B650E-F GAMING WIFI"), None));
        assert_eq!((own.distro_name.as_deref(), part_of(&own.flavor).as_str()), (Some("Arch Linux"), "Omarchy 4.0.1"));

        let laptop = [
            DEBIAN,
            ("sys/class/dmi/id/board_vendor", "ASUSTeK COMPUTER INC."),
            ("sys/class/dmi/id/board_name", "G513QY"),
            ("sys/class/dmi/id/product_name", "ROG Strix G513QY"),
            ("sys/class/power_supply/BAT0/type", "Battery"),
        ];
        let own = linux(&laptop, |_| {});
        assert_eq!((own.icon.as_str(), own.board, own.os_version.as_deref()), ("computer", None, Some("12")));

        let pi = linux(&[DEBIAN, ("etc/rpi-issue", ""), ("proc/device-tree/model", "Raspberry Pi 5 Model B Rev 1.0\0")], |_| {});
        assert_eq!(
            (part_of(&pi.flavor).as_str(), pi.board.as_deref(), pi.icon.as_str()),
            ("Raspberry Pi OS Bookworm", Some("Raspberry Pi 5 Model B Rev 1.0"), "dns")
        );

        let proxmox = [
            DEBIAN,
            ("usr/bin/pveversion", ""),
            ("usr/share/perl5/PVE/pvecfg.pm", "sub package {\n return 'pve-manager';\n}\nsub version {\n return '8.2.4';\n}"),
        ];
        assert_eq!(part_of(&linux(&proxmox, |_| {}).flavor), "Proxmox VE 8.2.4");
    }

    #[test]
    fn a_virtual_one_is_named_after_what_it_runs_in() {
        let hetzner = linux(&[DEBIAN, ("sys/class/dmi/id/sys_vendor", "Hetzner"), ("sys/class/dmi/id/board_name", "Standard PC")], |_| {});
        assert_eq!((part_of(&hetzner.machine).as_str(), hetzner.icon.as_str(), hetzner.board), ("Hetzner Cloud", "dns", None));
        let other = linux(&[DEBIAN, ("proc/cpuinfo", "model name : hypervisor\nflags\t\t: fpu hypervisor lahf_lm\n")], |_| {});
        assert_eq!(part_of(&other.machine), "Virtual machine");
        let wsl = linux(&[DEBIAN, ("proc/sys/kernel/osrelease", "5.15.90.1-microsoft-standard-WSL2\n")], |_| {});
        assert_eq!((part_of(&wsl.machine).as_str(), wsl.icon.as_str()), ("WSL 2", "desktop_windows"));
        let docker = linux(&[DEBIAN, (".dockerenv", "")], |_| {});
        assert_eq!((part_of(&docker.machine).as_str(), docker.icon.as_str()), ("Docker", ODD_ICON));
        let agent = linux(&[DEBIAN], |facts| drop(facts.env.insert("CLAUDE_CODE_REMOTE".into(), "true".into())));
        assert_eq!((part_of(&agent.operator).as_str(), agent.icon.as_str()), ("Claude Code", ODD_ICON));
        let openai = linux(&[DEBIAN, ("proc/1/comm", "codex\n")], |_| {});
        assert_eq!((part_of(&openai.operator).as_str(), openai.icon.as_str()), ("OpenAI Cloud", ODD_ICON));
        assert_eq!(linux(&[DEBIAN, ("proc/1/comm", "systemd\n")], |_| {}).operator, None);
    }

    #[test]
    fn windows_and_macos_have_the_names_people_know() {
        let said = values(
            "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\r\n    ProductName    REG_SZ    Windows 10 Pro\r\n    CurrentBuildNumber    REG_SZ    22631\r\n    DisplayVersion    REG_SZ    23H2\r\n",
        );
        let own = identify(&Facts { system: "windows".into(), said, has_battery: true, ..Facts::default() });
        assert_eq!((own.os_version.as_deref(), own.icon.as_str()), (Some("11 23H2"), "laptop_windows"));
        let server = windows(&[("InstallationType", "Server Core"), ("ProductName", "Windows Server 2025 Datacenter"), ("SystemManufacturer", "QEMU")]);
        assert_eq!(
            (server.distro_name.as_deref(), server.os_version.as_deref(), part_of(&server.machine).as_str()),
            (Some("Windows Server"), Some("2025"), "QEMU")
        );
        let said = [("version".into(), "15.1.1".into()), ("virtual".into(), "0".into())].into();
        let mac = identify(&Facts { system: "macos".into(), said, ..Facts::default() });
        assert_eq!(
            (mac.distro_name.as_deref(), mac.os_version.as_deref(), mac.icon.as_str(), mac.machine),
            (Some("macOS Sequoia"), Some("15"), "desktop_mac", None)
        );
    }
}
