//! The commands that ask the Paperboard that's running here.
use std::{
    collections::BTreeSet,
    io::{self, ErrorKind},
    net::IpAddr,
    path::Path,
    pin::pin,
    process::ExitCode,
    thread,
    time::Duration,
};

use anyhow::{Context, Error, Result, bail};
use paper::{
    ComputerInfo, Control, Frame, FrameKind, PROTOCOL,
    cloud::{CloudNews, CloudWant, LATE},
    lang::in_words,
    link::{self, Reader, Sender},
    place,
};
use serde_json::json;
use tokio::{
    sync::oneshot,
    time::{sleep, timeout},
};

use crate::{asked_to_end, cli, keep, older};

const ANSWER: Duration = Duration::from_secs(5);
/// How long it has to end: its panels save what they hold, and get 30 seconds at most.
const END: Duration = Duration::from_secs(40);
/// How long a code shows, and then some for the other computer to join.
const JOIN: Duration = Duration::from_secs(11 * 60);

pub struct Running {
    sender: Sender,
    reader: Reader,
    pub version: String,
    pub own: ComputerInfo,
    pub others: Vec<ComputerInfo>,
}

impl Running {
    /// `None` when it isn't running.
    pub async fn reach(home: &Path) -> Result<Option<Self>> {
        let (sender, reader) = match link::connect(&place::socket(home)).await {
            Ok(link) => link,
            Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) => return Ok(None),
            Err(error) => return Err(error).context("Paperboard can't be reached"),
        };
        let mut own = Self { sender, reader, version: String::new(), own: ComputerInfo::default(), others: Vec::new() };
        own.say(&Control::HelloApp { protocol: PROTOCOL, pass: String::new(), again: String::new() });
        let greeted = async {
            loop {
                match own.hear().await? {
                    Control::Welcome { version, .. } => own.version = version,
                    Control::Computers { own: this, others } => {
                        (own.own, own.others) = (this, others);
                        return Ok::<_, anyhow::Error>(());
                    }
                    _ => {}
                }
            }
        };
        timeout(ANSWER, greeted).await.context("Paperboard is running, but doesn't answer")??;
        Ok(Some(own))
    }

    async fn need(home: &Path) -> Result<Self> {
        match Self::reach(home).await? {
            Some(running) => Ok(running),
            None if older::is_running(home).await => bail!("an older version of Paperboard is running. Update it first"),
            None => bail!("Paperboard isn't running for {}. Start it with `papercrane`, or `papercrane install-service`", home.display()),
        }
    }

    fn say(&self, message: &Control) {
        self.sender.send(Frame::json(FrameKind::Control, 0, message));
    }

    /// Finishes once it has ended, which it said it does.
    async fn gone(self) -> Result<()> {
        let Self { sender, mut reader, .. } = self;
        drop(sender);
        // quiet: that the connection breaks is what this waits for
        let gone = async { while let Ok(Some(_)) = reader.next().await {} };
        timeout(ANSWER, gone).await.context("Paperboard doesn't end")
    }

    async fn hear(&mut self) -> Result<Control> {
        while let Some(frame) = self.reader.next().await? {
            if frame.kind == FrameKind::Control {
                match frame.read_json()? {
                    Control::Refused { why, .. } => bail!("{why}"),
                    Control::GroupTrouble { why } => return Err(why.into()),
                    said => return Ok(said),
                }
            }
        }
        bail!("Paperboard stopped")
    }

    /// `192.168.1.20:45464`, for people.
    fn address(&self) -> &str {
        if self.own.address.is_empty() { "this computer isn't on a network" } else { &self.own.address }
    }
}

pub async fn status(home: &Path) -> Result<ExitCode> {
    let Some(running) = Running::reach(home).await? else {
        let older = if older::is_running(home).await { "An older version of Paperboard is running" } else { "Paperboard isn't running" };
        println!("{older} for {}.", home.display());
        return Ok(ExitCode::from(cli::NOT_RUNNING));
    };
    println!("Paperboard is running.");
    let row = |name: &str, value: &str| println!("  {name:<9} {value}");
    row("Version", &running.version);
    row("Computer", &running.own.name);
    row("Address", running.address());
    row("Files", &home.display().to_string());
    for (at, other) in running.others.iter().enumerate() {
        let state = match &other.trouble {
            Some(trouble) => trouble.say("en"),
            None if other.online => "connected".into(),
            None => "not reached yet".into(),
        };
        row(if at == 0 { "Paired" } else { "" }, &format!("{} ({state})", other.name));
    }
    Ok(ExitCode::SUCCESS)
}

pub async fn page(home: &Path) -> Result<ExitCode> {
    let mut running = Running::need(home).await?;
    running.say(&Control::AskPage);
    loop {
        if let Control::Page { address } = running.hear().await? {
            println!("{address}");
            return Ok(ExitCode::SUCCESS);
        }
    }
}

/// Ends when the person does: whatever waits for the approval goes with the connection.
pub async fn link_cloud(home: &Path, cloud: Option<String>, app: Option<String>) -> Result<ExitCode> {
    let mut running = Running::need(home).await?;
    running.say(&Control::Cloud { ask: 1, want: CloudWant::Link { cloud: cloud.unwrap_or_default(), app: app.unwrap_or_default(), stay: false } });
    loop {
        match running.hear().await? {
            Control::CloudSays { news: CloudNews::Page { address, code, .. }, .. } => {
                println!("Open this page and approve with your passkey:\n\n  {address}\n\nThe page shows the code {code}. Waiting… (Ctrl+C cancels)");
            }
            Control::CloudSays { news: CloudNews::Linked { .. }, .. } => {
                println!("Linked. Every computer paired with this one is linked too.");
                return Ok(ExitCode::SUCCESS);
            }
            Control::CloudSays { news: CloudNews::Failed { code, why }, .. } => {
                bail!("{}{}", in_words(&why, "en"), if code == LATE { " Run papercrane cloud link again." } else { "" })
            }
            _ => {}
        }
    }
}

pub async fn unlink_cloud(home: &Path) -> Result<ExitCode> {
    let mut running = Running::need(home).await?;
    running.say(&Control::Cloud { ask: 1, want: CloudWant::Unlink });
    loop {
        match running.hear().await? {
            Control::CloudSays { news: CloudNews::Done { .. }, .. } => {
                println!("Unlinked. No computer of yours can be reached through Paperboard Cloud anymore.");
                return Ok(ExitCode::SUCCESS);
            }
            Control::CloudSays { news: CloudNews::Failed { why, .. }, .. } => bail!("{}", in_words(&why, "en")),
            _ => {}
        }
    }
}

/// `json` is for a program, which has this end by ending the input.
pub async fn pair(home: &Path, json: bool) -> Result<ExitCode> {
    let mut running = Running::need(home).await?;
    let known: BTreeSet<String> = running.others.iter().map(|other| other.id.clone()).collect();
    let ended = asked_to_end()?;
    let cancelled = async {
        tokio::select! { () = ended => {}, () = left_alone(), if json => {} }
    };
    let mut over = pin!(sleep(JOIN));
    tokio::pin!(cancelled);
    running.say(&Control::ShowCode);
    let mut shown = false;
    loop {
        let said = tokio::select! {
            said = running.hear() => said?,
            () = &mut over => bail!("the code is over. Run this again for a new one"),
            () = &mut cancelled => {
                running.say(&Control::HideCode);
                // quiet: once it answers it has heard that, and otherwise the code ends by itself
                let _ = timeout(ANSWER, running.hear()).await;
                if !json {
                    println!("Cancelled.");
                }
                return Ok(ExitCode::from(cli::CANCELLED));
            }
        };
        match said {
            Control::Computers { others, .. } => {
                if let Some(new) = others.iter().find(|other| !known.contains(&other.id)) {
                    if json {
                        println!("{}", json!({ "paired": new.name }));
                    } else {
                        println!("Paired with {}.", new.name);
                    }
                    return Ok(ExitCode::SUCCESS);
                }
            }
            Control::Pairing { code: Some(code), .. } if !shown && json => {
                shown = true;
                if let Some(host) = code.host.as_deref().filter(|host| host.parse::<IpAddr>().is_ok_and(|host| host.is_loopback())) {
                    running.say(&Control::HideCode);
                    bail!("this Paperboard only listens on {host}, so other computers can't reach it. Start it with --host ::");
                }
                let listen = json!({ "host": code.host.as_deref().unwrap_or("::"), "port": code.port });
                println!("{}", json!({ "code": code.digits, "listen": listen, "fingerprint": code.fingerprint }));
            }
            Control::Pairing { code: Some(code), .. } if !shown => {
                shown = true;
                let (first, last) = code.digits.split_at(code.digits.len() / 2);
                let address = if code.address.is_empty() { running.address() } else { &code.address };
                println!("Code: {first} {last}\n");
                println!("On the other computer, open Settings, choose Add Computer, pick {} ({address}),", running.own.name);
                println!("and enter this code. It ends in 10 minutes, or with Ctrl+C.");
            }
            // It's typed right, and the person there may still have something to confirm
            Control::Pairing { code: None, .. } if shown && !json => println!("Waiting for the other computer..."),
            _ => {}
        }
    }
}

/// Finishes once nothing more can come in. That's how a program that's reached over SSH hears that nobody is there anymore.
async fn left_alone() {
    let (gone, wait) = oneshot::channel();
    // A thread of its own, which doesn't keep this program from ending
    thread::spawn(move || {
        // quiet: input that can't be read has ended too
        let _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
        let _ = gone.send(());
    });
    // quiet: the same
    let _ = wait.await;
}

/// Ends the Paperboard that runs here, if any does, and waits until it has. True if one did.
pub async fn end(home: &Path) -> Result<bool> {
    let Some(mut running) = Running::reach(home).await? else { return Ok(false) };
    running.say(&Control::End);
    let gone = async {
        // quiet: that the connection breaks is what this waits for
        while let Ok(Some(_)) = running.reader.next().await {}
        // It lets go of its socket last
        while link::connect(&place::socket(home)).await.is_ok() {
            sleep(Duration::from_millis(50)).await;
        }
    };
    timeout(END, gone).await.context("Paperboard doesn't end")?;
    Ok(true)
}

pub async fn close_all(home: &Path) -> Result<ExitCode> {
    if older::is_running(home).await {
        bail!("an older version of Paperboard is running. Update it first");
    }
    let running = Running::reach(home).await?;
    let ran = running.is_some();
    let ended = match running {
        Some(mut running) => {
            running.say(&Control::EndAll);
            let ended = loop {
                if let Control::EndedAll { ended } = running.hear().await? {
                    break ended.map_err(Error::msg)?;
                }
            };
            running.gone().await?;
            ended
        }
        None => {
            let _lock = crate::lock(home)?;
            keep::end_all(&home.join("keep")).await?
        }
    };
    println!(
        "{}",
        match (ran, ended) {
            (false, 0) => "Nothing was running.".into(),
            (true, 0) => "Ended Paperboard.".into(),
            (true, 1) => "Ended Paperboard and 1 program.".into(),
            (true, ended) => format!("Ended Paperboard and {ended} programs."),
            (false, 1) => "Ended 1 program.".into(),
            (false, ended) => format!("Ended {ended} programs."),
        }
    );
    Ok(ExitCode::SUCCESS)
}
