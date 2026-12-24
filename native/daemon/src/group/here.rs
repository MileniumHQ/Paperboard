//! What this computer says of itself.
use std::{fs, net::Ipv4Addr, path::Path};

use if_addrs::{IfAddr, Ifv4Addr};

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
    networks().first().map(|own| own.ip.to_string())
}

/// The one of another computer's addresses that's most likely reached from here.
pub fn nearest(addresses: &[Ipv4Addr]) -> Option<Ipv4Addr> {
    let networks = networks();
    let shared = |address: &Ipv4Addr| networks.iter().position(|own| address.to_bits() & own.netmask.to_bits() == own.ip.to_bits() & own.netmask.to_bits());
    let usable = addresses.iter().filter(|address| !address.is_loopback() && !address.is_unspecified() && !address.is_multicast());
    usable.copied().min_by_key(|address| (shared(address).unwrap_or(usize::MAX), !address.is_private(), *address))
}

pub fn is_virtual(network: &str) -> bool {
    VIRTUAL.iter().any(|start| network.to_lowercase().starts_with(start))
}

/// The networks this computer is on, the likeliest to have others on it first.
fn networks() -> Vec<Ifv4Addr> {
    let found = if_addrs::get_if_addrs().unwrap_or_else(|error| {
        eprintln!("papercrane: can't tell this computer's address: {error}");
        Vec::new()
    });
    let mut found: Vec<_> =
        found.into_iter().filter_map(|one| if let IfAddr::V4(own) = one.addr { Some((is_virtual(&one.name), own)) } else { None }).collect();
    found.retain(|(_, own)| !own.ip.is_loopback() && !own.ip.is_unspecified());
    found.sort_by_key(|(is_virtual, own)| *is_virtual || !own.ip.is_private());
    found.into_iter().map(|(_, own)| own).collect()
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
