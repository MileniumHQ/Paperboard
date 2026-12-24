//! Minecraft's servers: a folder with a jar, run by Java.
mod launch;
mod output;
mod properties;

use std::{fs, io::ErrorKind, path::Path};

use anyhow::{Context, Result};
use paper::ConsoleLineType;

use self::properties::Properties;
use super::{Agreement, Launch, Runs, Said};
use crate::{
    list::Saved,
    words::{Facts, Moved},
};

const PORT: u16 = 25565;

pub struct Minecraft;

/// What's in a file, or `None` when there's no such file.
fn read(path: &Path) -> Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(found) => Ok(Some(found)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| path.display().to_string()),
    }
}

impl Runs for Minecraft {
    fn agreement(&self) -> Option<Agreement> {
        Some(Agreement { name: "Minecraft End User License Agreement", holder: "Mojang", url: "https://aka.ms/MinecraftEULA" })
    }

    fn agree(&self, folder: &Path) -> Result<()> {
        let mut agreement = Properties::load(&folder.join("eula.txt"))?;
        agreement.set("eula", "true");
        agreement.save()
    }

    fn facts(&self, saved: &Saved, folder: &Path, lang: &str) -> Result<(Facts, Option<Vec<u8>>)> {
        let own = Properties::load(&folder.join("server.properties"))?;
        let port = own.get("server-port").and_then(|port| port.trim().parse().ok()).filter(|port| *port > 0);
        let world = own.get("level-name").map(|name| name.trim().to_string()).filter(|name| !name.is_empty());
        let facts = Facts {
            software: launch::software(saved, lang)?.into(),
            version: launch::version(saved),
            port: port.unwrap_or(PORT),
            message: plain_message(&own.get("motd").unwrap_or_else(|| "A Minecraft Server".into())),
            world: world.unwrap_or_else(|| "world".into()),
            memory: launch::memory(saved),
            icon: String::new(),
            agreed: Properties::load(&folder.join("eula.txt"))?.get("eula").is_some_and(|answer| answer.eq_ignore_ascii_case("true")),
        };
        Ok((facts, read(&folder.join("server-icon.png"))?))
    }

    fn launch(&self, saved: &Saved, facts: &Facts, folder: &Path, moved: Option<u16>, lang: &str) -> Result<Launch> {
        launch::launch(saved, facts, folder, moved, lang)
    }

    /// Paper and those built on it write the port they were given into the file.
    fn over(&self, folder: &Path, moved: Moved) -> Result<()> {
        let mut own = Properties::load(&folder.join("server.properties"))?;
        if own.get("server-port").is_some_and(|port| port.trim() == moved.to.to_string()) {
            own.set("server-port", &moved.from.to_string());
            own.save()?;
        }
        Ok(())
    }

    fn read(&self, line: &str) -> Said {
        output::read(line)
    }

    fn kind(&self, line: &str) -> ConsoleLineType {
        output::kind(line)
    }

    fn stop(&self) -> &'static str {
        "stop"
    }

    fn save(&self) -> &'static str {
        "save-all flush"
    }

    fn who(&self) -> &'static str {
        "list"
    }
}

/// Without the codes that color it, each a § and the character after it.
fn plain_message(message: &str) -> String {
    let mut out = String::new();
    let mut rest = message.chars();
    while let Some(next) = rest.next() {
        match next {
            '§' => _ = rest.next(),
            _ => out.push(next),
        }
    }
    out
}
