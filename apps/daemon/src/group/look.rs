//! What answers at an address: Paperboard, SSH, both or nothing.
use std::{
    io::{self, ErrorKind},
    time::Duration,
};

use paper::{AtAddress, problem::Problem};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpStream, lookup_host},
    time::timeout,
};

use super::{
    nearby::is_let,
    peers::place_in,
    ssh::{Session, problem},
    tls::{ANSWER, Expected, one},
};

/// The first that adds computers with a code.
const OLDEST: Version = Version(0, 5, 0);
const BANNER: Duration = Duration::from_secs(3);

/// What comes after the last number doesn't count.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version(u64, u64, u64);

impl std::fmt::Display for Version {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

impl Version {
    /// The first one in a text.
    pub fn read(text: &str) -> Option<Self> {
        text.split(|c: char| !c.is_ascii_digit() && c != '.').find_map(|word| {
            let mut numbers = word.split('.').map(|number| number.parse().ok());
            Some(Self(numbers.next()??, numbers.next()??, numbers.next()??))
        })
    }

    pub fn own() -> Self {
        Self::read(env!("CARGO_PKG_VERSION")).expect("this version has three numbers")
    }
}

pub async fn look_at(address: &str) -> AtAddress {
    let Some((host, port)) = place_in(address) else {
        return AtAddress { why: Some((&problem("connection.invalidAddress")).into()), ..Default::default() };
    };
    let (paperboard, ssh) = tokio::join!(version_at(&host, port), has_ssh(&host));
    let (version, why) = paperboard.map_or_else(|why| (None, Some(why)), |version| (Some(version), None));
    let older = version.as_deref().is_some_and(|own| Version::read(own).is_none_or(|own| own < OLDEST));
    let (ssh, no_ssh) = ssh.map_or_else(|why| (false, Some(why)), |ssh| (ssh, None));
    AtAddress { version, older, why: why.as_ref().map(Into::into), ssh, no_ssh: no_ssh.as_ref().map(Into::into) }
}

/// The version of the Paperboard that answers there.
pub async fn version_at(host: &str, port: u16) -> Result<String, Problem> {
    let of = |key| Err(problem(key));
    let went = timeout(ANSWER, async {
        if lookup_host((host, port)).await.is_err() {
            return Err(None::<anyhow::Error>);
        }
        let mut connection = one(host, port, Expected::Anyone, false).await.map_err(Some)?.connection;
        let ask = async {
            connection.write_all(format!("GET /health HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n").as_bytes()).await?;
            let mut said = Vec::new();
            // It may end without a goodbye
            // quiet: what it said until then counts
            let _ = connection.take(16 << 10).read_to_end(&mut said).await;
            Ok(String::from_utf8_lossy(&said).into_owned())
        };
        ask.await.map_err(|error: io::Error| Some(error.into()))
    });
    let said = match went.await {
        Err(_) => return of("connection.timedOut"),
        Ok(Err(None)) => return of("connection.hostNotFound"),
        Ok(Err(Some(error))) => {
            return of(match error.downcast_ref::<io::Error>().map(io::Error::kind) {
                Some(ErrorKind::ConnectionRefused) => "connection.refused",
                Some(ErrorKind::NetworkUnreachable) => "connection.networkUnreachable",
                Some(ErrorKind::HostUnreachable) if !is_let() => "connection.notLet",
                Some(ErrorKind::HostUnreachable) => "connection.unreachable",
                Some(ErrorKind::TimedOut) => "connection.timedOut",
                _ => "connection.notTheDaemon",
            });
        }
        Ok(Ok(said)) => said,
    };
    // v0.5 may send it in pieces, each after its length
    let read = |body: &str| serde_json::from_str::<serde_json::Value>(body).ok();
    let health = said.split_once("\r\n\r\n").and_then(|(_, body)| read(body.trim()).or_else(|| read(body.lines().find(|line| line.starts_with('{'))?)));
    match health.filter(|health| health["service"] == "papercrane").as_ref().and_then(|health| health["version"].as_str()) {
        Some(version) => Ok(version.chars().filter(|c| !c.is_control()).take(40).collect()),
        None => of("connection.notTheDaemon"),
    }
}

/// Whether someone can sign in there over SSH, as this computer's configuration has it.
async fn has_ssh(host: &str) -> Result<bool, Problem> {
    let target = match Session::new(host).await {
        Ok(session) => session.target,
        Err(why) => return Err(why),
    };
    if target.through {
        return Ok(true);
    }
    let greeted = async {
        let mut start = [0; 4];
        TcpStream::connect((&*target.name, target.port)).await?.read_exact(&mut start).await?;
        Ok::<_, io::Error>(&start == b"SSH-")
    };
    // quiet: none that answers is the answer
    Ok(timeout(BANNER, greeted).await.is_ok_and(|greeted| greeted.unwrap_or(false)))
}
