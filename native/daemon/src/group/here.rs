//! What this computer says of itself.
use std::{fs, net::IpAddr, path::Path};

use super::group::Here;

/// Networks of containers and virtual machines, which other computers aren't on.
const VIRTUAL: [&str; 8] = ["docker", "podman", "br-", "veth", "virbr", "vmnet", "vboxnet", "vethernet"];

pub fn here() -> Here {
    let name = name();
    // The name that the system itself answers for on the local network
    let label: String = name.split('.').next().unwrap_or_default().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let label = label.trim_matches('-');
    let local = (!label.is_empty()).then(|| format!("{label}.local"));
    Here { icon: icon().into(), hosts: local.into_iter().chain(address()).collect(), name }
}

fn name() -> String {
    let name = gethostname::gethostname().to_string_lossy().into_owned();
    match name.strip_suffix(".local").unwrap_or(&name) {
        "" => "Paperboard".into(),
        name => name.into(),
    }
}

/// Where others on the same network reach it, if it's on one.
pub fn address() -> Option<String> {
    let found = match if_addrs::get_if_addrs() {
        Ok(found) => found,
        Err(error) => {
            eprintln!("papercrane: can't tell this computer's address: {error}");
            return None;
        }
    };
    let usable = |address: IpAddr| matches!(address, IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_unspecified());
    let mut found: Vec<_> = found.into_iter().filter(|one| usable(one.ip())).collect();
    let is_virtual = |name: &str| VIRTUAL.iter().any(|start| name.to_lowercase().starts_with(start));
    let is_private = |address: IpAddr| matches!(address, IpAddr::V4(v4) if v4.is_private());
    found.sort_by_key(|one| !is_private(one.ip()) || is_virtual(&one.name));
    found.first().map(|one| one.ip().to_string())
}

/// A Material Symbol for what kind of computer it is.
fn icon() -> &'static str {
    let any = |folder: &str, starts: &str| {
        // quiet: a folder that isn't there says no
        fs::read_dir(folder).is_ok_and(|found| found.flatten().any(|entry| entry.file_name().to_string_lossy().starts_with(starts)))
    };
    let has_battery = any("/sys/class/power_supply", "BAT");
    if cfg!(target_os = "macos") {
        "desktop_mac"
    } else if cfg!(windows) {
        "desktop_windows"
    } else if has_battery {
        "computer"
    } else if ["wayland-sessions", "xsessions"].iter().any(|kind| Path::new("/usr/share").join(kind).is_dir()) {
        "monitor"
    } else {
        "dns"
    }
}
