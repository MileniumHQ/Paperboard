//! Files at addresses that anyone could have chosen. Nothing on this computer or its network is asked.
use std::{
    io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::{Arc, LazyLock},
    time::Duration,
};

use reqwest::{
    Client, Url,
    dns::{Addrs, Name, Resolve, Resolving},
    redirect::Policy,
};
use tokio::{net::lookup_host, time::timeout};

use crate::{CONNECT, Trouble, client, host_of, trouble};

/// How long all of it may take, and to how many others it may be sent on.
const LONGEST: Duration = Duration::from_secs(60);
const REDIRECTS: usize = 3;

/// It connects to exactly the addresses that were looked at: another answer for the same name later
/// changes nothing. A proxy would look names up by itself, so there's none.
static CLIENT: LazyLock<Client> = LazyLock::new(|| {
    let redirects = Policy::custom(|to| match to.previous().len() > REDIRECTS || !may_be_public(to.url()) {
        true => to.stop(),
        false => to.follow(),
    });
    client().no_proxy().dns_resolver(Arc::new(Public)).redirect(redirects).connect_timeout(CONNECT).build().expect("a web client")
});

struct Public;

impl Resolve for Public {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let found: Vec<SocketAddr> = lookup_host((name.as_str(), 0)).await?.filter(|own| is_public(own.ip())).collect();
            if found.is_empty() {
                return Err(io::Error::new(io::ErrorKind::PermissionDenied, "it's on this computer or its network").into());
            }
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

/// Whether an address may be asked. A name is looked up later.
fn may_be_public(url: &Url) -> bool {
    let is_web = matches!(url.scheme(), "http" | "https") && url.username().is_empty() && url.password().is_none();
    let host = url.host_str().unwrap_or_default();
    is_web && host.trim_matches(['[', ']']).parse().map_or(!host.is_empty(), is_public)
}

/// Whether it's an address of the internet, and not of a computer, its network, or nothing.
fn is_public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(own) => is_public_v4(own),
        IpAddr::V6(own) => {
            if let Some(inside) = own.to_ipv4_mapped() {
                return is_public_v4(inside);
            }
            let parts = own.segments();
            // Networks without the old addresses have them inside of these
            if parts[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
                return is_public_v4(Ipv4Addr::from(((parts[6] as u32) << 16) | parts[7] as u32));
            }
            // Only these are given out. Tunnels to old addresses, and those for examples, aren't
            (0x2000..0x4000).contains(&parts[0]) && !(parts[0] == 0x2001 && (parts[1] < 0x200 || parts[1] == 0xdb8)) && parts[0] != 0x2002 && !is_example(&own)
        }
    }
}

fn is_example(address: &Ipv6Addr) -> bool {
    address.segments()[0] == 0x3fff && address.segments()[1] < 0x1000
}

fn is_public_v4(address: Ipv4Addr) -> bool {
    let [a, b, c, _] = address.octets();
    let is_shared = a == 100 && (64..128).contains(&b);
    let is_for_tests = a == 198 && matches!(b, 18 | 19);
    let is_reserved = a == 0 || a >= 224 || (a, b, c) == (192, 0, 0) || (a, b, c) == (192, 88, 99);
    !(address.is_private() || address.is_loopback() || address.is_link_local() || address.is_documentation() || is_shared || is_for_tests || is_reserved)
}

/// The file at an address that someone gave, unless it's larger than `largest`, with the address that
/// it came from in the end.
pub async fn public(address: &str, largest: usize) -> Result<(String, Vec<u8>), Trouble> {
    let url = Url::parse(address.trim()).ok().filter(may_be_public).ok_or_else(|| Trouble::Address { address: address.chars().take(200).collect() })?;
    let asked = host_of(&url);
    let all = async {
        let mut answer = CLIENT.get(url).send().await.map_err(|error| trouble(&asked, &error))?;
        let (from, host) = (answer.url().to_string(), host_of(answer.url()));
        if !answer.status().is_success() {
            return Err(Trouble::Refused { host, status: answer.status().as_u16() });
        }
        let mut bytes = Vec::new();
        let mut expected = answer.content_length().unwrap_or_default();
        loop {
            if expected.max(bytes.len() as u64) > largest as u64 {
                return Err(Trouble::TooLarge { host });
            }
            expected = 0;
            match answer.chunk().await.map_err(|error| trouble(&host, &error))? {
                Some(more) => bytes.extend(more),
                None => return Ok((from, bytes)),
            }
        }
    };
    timeout(LONGEST, all).await.unwrap_or_else(|_| Err(Trouble::Stalled { host: asked.clone() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_of_the_internet_are_public() {
        let is = |own: &str| is_public(own.parse().unwrap());
        for own in ["1.1.1.1", "100.128.0.1", "172.32.0.1", "2606:4700::1111", "::ffff:1.1.1.1", "64:ff9b::101:101", "2001:4860::8888"] {
            assert!(is(own), "{own}");
        }
        let own = [
            "0.0.0.0",
            "10.1.2.3",
            "100.64.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "192.0.0.1",
            "192.168.1.1",
            "198.18.0.1",
            "203.0.113.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "::7f00:1",
            "64:ff9b::7f00:1",
            "fc00::1",
            "fe80::1",
            "ff02::1",
            "2001::1",
            "2001:db8::1",
            "2002:7f00:1::",
            "3fff::1",
        ];
        for own in own {
            assert!(!is(own), "{own}");
        }
    }

    #[tokio::test]
    async fn nothing_here_is_asked() {
        for own in
            ["http://127.0.0.1:1/a", "http://[::1]/", "http://2130706433/", "http://0x7f.1/", "file:///etc/passwd", "http://me:pw@example.com/", "nothing"]
        {
            assert_eq!(public(own, 10).await, Err(Trouble::Address { address: own.into() }));
        }
        // A name that leads here
        assert!(matches!(public("http://localhost:1/", 10).await, Err(Trouble::Unreachable { .. })));
    }
}
