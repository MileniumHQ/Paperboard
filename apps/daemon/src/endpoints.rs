//! Where the online services are that Paperboard and its panels use. A person can have chosen
//! another address for each, such as a mirror's.
use std::{collections::BTreeMap, net::Ipv4Addr, path::Path, sync::LazyLock};

use anyhow::{Context, Result};
use paper::{
    Endpoint, PAPERBOARD_ITSELF,
    lang::Strings,
    problem::{self, Problem},
    store, strings,
};
use url::{Host, Url};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// The most characters of an address, as v0.5 has it.
const LONGEST: usize = 1024;

/// Those that were chosen, by what uses them and by their IDs. The same as v0.5's.
type Chosen = BTreeMap<String, BTreeMap<String, String>>;

const FILE: &str = "local/endpoints.json";

fn chosen(home: &Path) -> Result<Chosen> {
    Ok(store::load(&home.join(FILE)).with_context(|| format!("{FILE} is damaged"))?.unwrap_or_default())
}

/// Those of Paperboard or a panel, which has these unless a person chose others.
pub fn of(home: &Path, part: &str, own: &[Endpoint]) -> Result<Vec<Endpoint>> {
    // One it doesn't use anymore may still be there
    let chosen = chosen(home)?.remove(part).unwrap_or_default();
    let used = |own: &Endpoint| chosen.get(&own.id).map_or(&own.url, |url| url).trim_end_matches('/').to_string();
    Ok(own.iter().map(|own| Endpoint { url: used(own), ..own.clone() }).collect())
}

/// What someone chose for services that Settings doesn't list.
pub fn hosts(home: &Path, mut own: BTreeMap<String, String>) -> Result<BTreeMap<String, String>> {
    let chosen = chosen(home)?.remove(PAPERBOARD_ITSELF).unwrap_or_default();
    for (id, url) in &mut own {
        if let Some(chosen) = chosen.get(id) {
            *url = chosen.trim_end_matches('/').into();
        }
    }
    Ok(own)
}

/// Paperboard's own, with v0.5's names and addresses.
pub fn paperboard() -> Vec<Endpoint> {
    [
        ("registry", "Panel store", "https://origami.ariapis.com"),
        ("downloads", "Updates", "https://i.paperboard.dev/pb"),
        ("issues", "Issue reports", "https://issues.ariapis.com"),
    ]
    .map(|(id, name, url)| Endpoint { id: id.into(), name: name.into(), url: url.into(), default: url.into() })
    .into()
}

/// Where packages come from.
pub fn registry(home: &Path) -> Result<String> {
    own(home, "registry")
}

/// Where the app's own releases are.
pub fn downloads(home: &Path) -> Result<String> {
    own(home, "downloads")
}

fn own(home: &Path, id: &str) -> Result<String> {
    of(home, PAPERBOARD_ITSELF, &paperboard())?.into_iter().find(|own| own.id == id).map(|own| own.url).with_context(|| format!("Paperboard has no {id}"))
}

/// Another address for one from now on, or its own.
pub fn choose(home: &Path, part: &str, own: &Endpoint, url: Option<&str>) -> problem::Result<()> {
    let url = url.map(address).transpose()?.filter(|url| *url != own.default);
    let mut all = chosen(home).map_err(|error| Problem::system(format!("{error:#}")))?;
    let of_part = all.entry(part.into()).or_default();
    match url {
        Some(url) => of_part.insert(own.id.clone(), url),
        None => of_part.remove(&own.id),
    };
    all.retain(|_, own| !own.is_empty());
    Ok(store::save(&home.join(FILE), &all)?)
}

/// An address as it's kept. Panels and updates come from these, so nobody on the way may change what's said.
fn address(typed: &str) -> problem::Result<String> {
    let wrong = |key| Err(Problem::new(&WORDS, key));
    let typed = typed.trim();
    if typed.is_empty() {
        return wrong("address.none");
    }
    if typed.chars().count() > LONGEST {
        return Err(Problem::new(&WORDS, "address.long").with("count", LONGEST));
    }
    let Ok(url) = Url::parse(typed) else { return wrong("address.unreadable") };
    let is_here = match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(own)) => own.octets()[0] == Ipv4Addr::LOCALHOST.octets()[0],
        Some(Host::Ipv6(own)) => own.is_loopback(),
        None => false,
    };
    match url.scheme() {
        "https" => {}
        "http" if is_here => {}
        "http" => return wrong("address.plain"),
        _ => return wrong("address.secure"),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return wrong("address.signIn");
    }
    if url.query().is_some() || url.fragment().is_some() {
        return wrong("address.query");
    }
    Ok(url.as_str().trim_end_matches('/').into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_safe_to_ask() {
        for (typed, kept) in [
            (" https://mirror.example/files/ ", "https://mirror.example/files"),
            ("HTTPS://Mirror.example", "https://mirror.example"),
            ("http://localhost:8080", "http://localhost:8080"),
            ("http://127.0.0.2/x", "http://127.0.0.2/x"),
            ("http://[::1]:1", "http://[::1]:1"),
        ] {
            assert_eq!(address(typed).unwrap(), kept);
        }
        for (typed, why) in [
            ("  ", "none"),
            ("mirror", "unreadable"),
            ("http://mirror.example", "plain"),
            ("http://localhost.example", "plain"),
            ("ftp://mirror.example", "secure"),
            ("https://me:secret@mirror.example", "signIn"),
            ("https://mirror.example/?a", "query"),
            ("https://mirror.example/#a", "query"),
        ] {
            assert_eq!(address(typed).unwrap_err().key, format!("address.{why}"), "{typed}");
        }
        assert_eq!(address(&format!("https://{}", "a".repeat(LONGEST))).unwrap_err().key, "address.long");
    }
}
