//! Finding computers on the same network, the way v0.5 does (multicast DNS). Anyone there can say
//! anything, so what's found only saves typing an address: the code proves who's at it.
use std::{
    collections::BTreeMap,
    io::ErrorKind,
    net::{Ipv4Addr, UdpSocket},
};

use anyhow::Result;
use mdns_sd::{IfKind, IfPredicate, Receiver, ServiceDaemon, ServiceEvent, ServiceInfo};
use paper::NearbyComputer;

use super::{
    group::Group,
    here::{here, is_virtual, nearest},
};

const SERVICE: &str = "_papercrane._tcp.local.";
/// More than this is somebody's joke.
const MOST: usize = 64;
/// The longest name for a computer, as v0.5 has it.
const NAME: usize = 64;

/// Where multicast DNS is spoken.
const EVERYONE: (Ipv4Addr, u16) = (Ipv4Addr::new(224, 0, 0, 251), 5353);

/// Whether Paperboard may talk to this network. macOS asks someone about that when it's first tried, and has it find no way
/// there until they allow it.
pub fn is_let() -> bool {
    // A question with nothing in it, which nobody answers
    let asked = || UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?.send_to(&[0; 12], EVERYONE);
    !cfg!(target_os = "macos") || !asked().is_err_and(|error| error.kind() == ErrorKind::HostUnreachable)
}

/// This thread's part in multicast DNS. It ends, and says goodbye, when it's dropped.
struct Mdns(ServiceDaemon);

impl Mdns {
    fn start() -> Result<Self> {
        let mdns = Self(ServiceDaemon::new()?);
        mdns.0.disable_interface(IfKind::Predicate(IfPredicate::new(|network| network.is_loopback() || is_virtual(&network.name))))?;
        Ok(mdns)
    }
}

impl Drop for Mdns {
    fn drop(&mut self) {
        // quiet: fails only when it has ended by itself
        let _ = self.0.shutdown();
    }
}

/// Tells the network where this computer is, for as long as it lives.
pub struct Announced(#[expect(dead_code)] Mdns);

impl Announced {
    pub fn start(group: &Group, port: u16) -> Result<Self> {
        let (cert, here) = (&group.identity().cert, here());
        let name = group.name();
        let os = match std::env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            os => os,
        };
        let mut said =
            vec![("name", name.clone()), ("ver", env!("CARGO_PKG_VERSION").into()), ("os", os.into()), ("icon", group.icon()), ("fp", cert.fingerprint())];
        if let Some(local) = here.hosts.into_iter().find(|host| host.ends_with(".local")) {
            said.push(("mdns", local));
        }
        // Neither may be a name that's already taken. The host isn't the system's own .local name:
        // it answers for that itself, and would rename the computer over another answer.
        let own = &cert.print[..8];
        let short: String = name.chars().scan(0, |length, c| Some(c).filter(|c| (*length += c.len_utf8(), *length <= 48).1)).collect();
        let service = ServiceInfo::new(SERVICE, &format!("{short} ({own})"), &format!("paperboard-{own}.local."), (), port, said.as_slice())?;
        let mdns = Mdns::start()?;
        mdns.0.register(service.enable_addr_auto())?;
        Ok(Self(mdns))
    }
}

/// Looks for the others, for as long as it lives.
pub struct Looking {
    _mdns: Mdns,
    /// By the name of what announced it, with its certificate's fingerprint.
    found: BTreeMap<String, (String, NearbyComputer)>,
}

impl Looking {
    /// What's heard goes to `hear`.
    pub fn start() -> Result<(Self, Receiver<ServiceEvent>)> {
        let mdns = Mdns::start()?;
        let heard = mdns.0.browse(SERVICE)?;
        Ok((Self { _mdns: mdns, found: BTreeMap::new() }, heard))
    }

    /// Whether that changed what's nearby.
    pub fn hear(&mut self, event: ServiceEvent) -> bool {
        match event {
            ServiceEvent::ServiceResolved(service) => {
                let said = |key| service.get_property_val_str(key).unwrap_or_default();
                let addresses: Vec<_> = service.get_addresses_v4().into_iter().collect();
                match read(said, &addresses, service.get_port()) {
                    Some(found) if self.found.len() < MOST || self.found.contains_key(&service.fullname) => {
                        let found = (said("fp").to_string(), found);
                        self.found.insert(service.fullname.clone(), found.clone()) != Some(found)
                    }
                    Some(_) => false,
                    None => self.found.remove(&service.fullname).is_some(),
                }
            }
            ServiceEvent::ServiceRemoved(_, name) => self.found.remove(&name).is_some(),
            _ => false,
        }
    }

    /// Those that aren't known yet, by their fingerprints.
    pub fn new_ones(&self, known: &[String]) -> Vec<NearbyComputer> {
        let mut new: Vec<_> = self.found.values().filter(|(print, _)| !known.contains(print)).map(|(_, found)| found.clone()).collect();
        new.sort_by(|a, b| (a.name.to_lowercase(), &a.address).cmp(&(b.name.to_lowercase(), &b.address)));
        new.dedup_by(|a, b| a.address == b.address);
        new
    }
}

/// `None` for one without a name or an address.
fn read<'a>(said: impl Fn(&'static str) -> &'a str, addresses: &[Ipv4Addr], port: u16) -> Option<NearbyComputer> {
    let name: String = said("name").chars().filter(|c| !c.is_control()).take(NAME).collect();
    let is_symbol = |icon: &&str| !icon.is_empty() && icon.len() <= 64 && icon.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_');
    let icon = Some(said("icon")).filter(is_symbol).unwrap_or("computer").into();
    let address = nearest(addresses).filter(|_| port != 0 && !name.trim().is_empty())?;
    Some(NearbyComputer { name, icon, address: format!("{address}:{port}") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_others_say_is_taken_with_care() {
        let at = |address: [u8; 4]| Ipv4Addr::from(address);
        let of = |name: &'static str, icon: &'static str, addresses: &[Ipv4Addr], port| {
            read(
                move |key| {
                    if key == "name" {
                        name
                    } else if key == "icon" {
                        icon
                    } else {
                        ""
                    }
                },
                addresses,
                port,
            )
        };
        let good = of("Base\u{7}ment", "dns", &[at([203, 0, 113, 9])], 45464).unwrap();
        assert_eq!(good, NearbyComputer { name: "Basement".into(), icon: "dns".into(), address: "203.0.113.9:45464".into() });
        assert_eq!(of("a", "../dns", &[at([203, 0, 113, 9])], 1).unwrap().icon, "computer");
        assert_eq!(of(" ", "dns", &[at([203, 0, 113, 9])], 1), None);
        assert_eq!(of("a", "dns", &[at([203, 0, 113, 9])], 0), None);
        assert_eq!(of("a", "dns", &[at([127, 0, 0, 1])], 1), None);
        assert_eq!(of(Box::leak("x".repeat(500).into_boxed_str()), "dns", &[at([203, 0, 113, 9])], 1).unwrap().name.len(), NAME);
    }
}
