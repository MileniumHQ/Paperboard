//! Minecraft's servers: a folder with a jar, run by Java.
mod addons;
mod bedrock;
mod crossplay;
mod install;
mod launch;
mod lists;
mod loader;
mod map;
mod message;
mod modrinth;
mod nbt;
mod needs;
mod options;
mod output;
mod packs;
mod players;
mod properties;
mod pumpkin;
mod rules;
mod settings;
mod software;
mod worlds;

use std::{collections::HashSet, fs, io::ErrorKind, path::Path};

use anyhow::{Context, Result};
use paper::{ConsoleLineType, StyledFormat, styled::Styled};
use serde_json::{Map, Value, json};

use self::{properties::Properties, settings::Settings};
use super::{
    Addons, Agreement, Crossplay, Endpoints, Its, Job, Launch, Listing, Maps, Packs, Pending, Players, Rules, Run, Runs, Said, Software, Tile, Version, Worlds,
    colors, config::File, options::Field,
};
use crate::{
    WORDS,
    list::Saved,
    words::{Choice, Facts, Moved, Order},
};

#[cfg(test)]
pub use worlds::make as make_world;

const PORT: u16 = 25565;
const ICON: &str = "server-icon.png";

pub struct Minecraft;

fn at<'a>(endpoints: &'a Endpoints, name: &str) -> Result<&'a str> {
    endpoints.get(name).map(String::as_str).with_context(|| format!("no address for {name}"))
}

/// What's in a file, or `None` when there's no such file.
fn read(path: &Path) -> Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(found) => Ok(Some(found)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| path.display().to_string()),
    }
}

impl Runs for Minecraft {
    fn software(&self) -> &'static [Software] {
        &software::ALL
    }

    fn unsaid(&self) -> &'static str {
        "paper"
    }

    fn versions(&self, software: &str, endpoints: &Endpoints) -> Pending<Vec<Version>> {
        let (software, endpoints) = (software.to_string(), endpoints.clone());
        Box::pin(async move { software::versions(&software, &endpoints).await })
    }

    fn install(&self, job: Job) -> Pending<Map<String, Value>> {
        Box::pin(install::install(job))
    }

    fn is_older(&self, version: &str, than: &str) -> bool {
        launch::place(version).zip(launch::place(than)).is_some_and(|(version, than)| version < than)
    }

    fn first(&self, folder: &Path, taken: &HashSet<u16>) -> Result<Map<String, Value>> {
        // The game writes the rest of it at its first start
        let mut own = Settings::load(folder)?;
        if let Some(port) = (PORT..).find(|port| !taken.contains(port)).filter(|port| *port != PORT && own.get("server-port").is_none()) {
            own.set("server-port", &port.to_string());
            own.save()?;
        }
        Ok(Map::from_iter([("ramGB".into(), json!(launch::fitting_memory(launch::MEMORY)))]))
    }

    fn agreement(&self) -> Option<Agreement> {
        Some(Agreement { name: "Minecraft End User License Agreement", holder: "Mojang", url: "https://aka.ms/MinecraftEULA" })
    }

    fn agree(&self, folder: &Path) -> Result<()> {
        let mut agreement = Properties::load(&folder.join("eula.txt"))?;
        agreement.set("eula", "true");
        agreement.save()
    }

    fn facts(&self, &Its { saved, folder, lang, .. }: &Its) -> Result<(Facts, Option<Vec<u8>>)> {
        let own = Settings::load(folder)?;
        let port = own.get("server-port").and_then(|port| port.trim().parse().ok()).filter(|port| *port > 0);
        let held = |id: &str| saved.held(id).and_then(|held| held.as_str().map(String::from)).or_else(|| own.get(id));
        let world = held("level-name").map(|name| name.trim().to_string()).filter(|name| !name.is_empty());
        let message = held(options::MESSAGE);
        let is_pumpkin = saved.text("software") == pumpkin::ID;
        let numbers = launch::numbers(&launch::version(saved));
        let most = || own.get("max-players").and_then(|most| most.trim().parse().ok()).unwrap_or(20);
        let facts = Facts {
            software: launch::software(saved, lang)?.into(),
            version: launch::version(saved),
            build: launch::build(saved),
            port: port.unwrap_or(PORT),
            message: message::read(&message.unwrap_or_else(|| options::USUAL_MESSAGE.into())).to_string(),
            world: world.unwrap_or_else(|| "world".into()),
            memory: if is_pumpkin { 0. } else { launch::memory(saved) },
            icon: String::new(),
            // It has nothing of Mojang's
            agreed: is_pumpkin || Properties::load(&folder.join("eula.txt"))?.get("eula").is_some_and(|answer| answer.eq_ignore_ascii_case("true")),
            shut: players::shut(folder, numbers)?,
            most: numbers.filter(|own| *own < launch::SAYS_MOST).map(|_| most()),
            ..Default::default()
        };
        Ok((facts, read(&folder.join(ICON))?))
    }

    fn tiles(&self, facts: &Facts, lang: &str) -> [Tile; 2] {
        let gb = if facts.memory > 0. { WORDS.get(lang, "server.gb", &[("amount", &facts.memory)]) } else { WORDS.get(lang, "server.unlimited", &[]) };
        [
            Tile { icon: "public", label: WORDS.get(lang, "server.world", &[]), value: facts.world.clone() },
            Tile { icon: "memory", label: WORDS.get(lang, "server.memory", &[]), value: gb },
        ]
    }

    fn placeholder(&self) -> &'static str {
        "server.command"
    }

    fn listing(&self) -> Option<Listing> {
        let formats = &[StyledFormat::Bold, StyledFormat::Italic, StyledFormat::Underline, StyledFormat::Strikethrough, StyledFormat::Hidden];
        let (option, default_color, icon) = (options::MESSAGE, message::DEFAULT.into(), Some((64, ICON)));
        Some(Listing { option, words: "listing", lines: 2, longest: 256, formats, colors: colors::shades(), default_color, icon })
    }

    fn read_message(&self, own: &str) -> Styled {
        message::read(own)
    }

    fn write_message(&self, message: &Styled) -> String {
        message::write(message)
    }

    fn put_icon(&self, folder: &Path, icon: Option<&[u8]>) -> Result<()> {
        let (own, new) = (folder.join(ICON), folder.join("server-icon.new"));
        match icon {
            Some(icon) => fs::write(&new, icon).and_then(|()| fs::rename(&new, &own)),
            None => fs::remove_file(&own).or_else(|error| if error.kind() == ErrorKind::NotFound { Ok(()) } else { Err(error) }),
        }
        .with_context(|| own.display().to_string())
    }

    fn launch(&self, its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
        launch::launch(its, facts, moved)
    }

    fn parting(&self, was: &Choice, choice: &Choice) -> Option<&'static str> {
        pumpkin::parts(was, choice).then_some("versions.newWorld")
    }

    /// Paper and those built on it write the port they were given into the file.
    fn over(&self, folder: &Path, moved: Option<Moved>) -> Result<()> {
        let Some(moved) = moved else { return Ok(()) };
        let mut own = Settings::load(folder)?;
        if own.get("server-port").is_some_and(|port| port.trim() == moved.to.to_string()) {
            own.set("server-port", &moved.from.to_string());
            own.save()?;
        }
        Ok(())
    }

    fn program(&self) -> &'static str {
        "java"
    }

    /// Paper writes the game's codes for colors when its log is ours.
    fn plain(&self, line: &str) -> Styled {
        if line.contains('§') { Styled::read(&message::read(line).to_string()) } else { Styled::read(line) }
    }

    fn read(&self, line: &str) -> Said {
        output::read(line)
    }

    fn hear(&self, line: &str, run: &mut Run) -> Said {
        let is_old = launch::numbers(&launch::version(run.its.saved)).is_some_and(|own| own < output::SAYS_JOINED);
        if is_old { output::read_old(line, run.live) } else { output::read(line) }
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

    fn logs(&self, version: &str) -> Option<(&'static str, &'static str)> {
        // At first there was one that it always goes on with
        Some(if launch::numbers(version).is_some_and(|own| own < [1, 7, 0]) { ("", "server.log") } else { ("logs", "latest.log") })
    }

    fn crash_reports(&self) -> Option<(&'static str, &'static str)> {
        Some(("crash-reports", ".txt"))
    }

    fn tell(&self, words: &str) -> Result<String, &'static str> {
        Ok(format!("say {words}"))
    }

    fn repeats(&self, version: &str) -> bool {
        // These keep that to themselves
        launch::numbers(version).is_none_or(|own| !([1, 3, 0]..[1, 4, 6]).contains(&own))
    }

    fn pause(&self) -> &'static [&'static str] {
        &["save-off", "save-all flush"]
    }

    fn unpause(&self) -> Option<&'static str> {
        Some("save-on")
    }

    fn not_backed_up(&self) -> &'static [&'static str] {
        &["session.lock"]
    }

    fn players(&self) -> &'static dyn Players {
        &players::Minecraft
    }

    fn rules(&self, version: &str) -> Option<&'static dyn Rules> {
        launch::numbers(version).is_none_or(|own| own >= rules::SINCE).then_some(&rules::Minecraft)
    }

    fn worlds(&self) -> Option<&'static dyn Worlds> {
        Some(&worlds::Minecraft)
    }

    fn addons(&self) -> Option<&'static dyn Addons> {
        Some(&addons::Minecraft)
    }

    fn packs(&self) -> Option<&'static dyn Packs> {
        Some(&packs::Minecraft)
    }

    fn loader(&self, software: &str) -> Option<&'static [File]> {
        loader::files(software)
    }

    fn crossplay(&self, software: &str, version: &str) -> Option<&'static dyn Crossplay> {
        crossplay::on(software, launch::numbers(version).map_or(u32::MAX, launch::java_for))
    }

    fn map(&self, version: &str) -> Option<&'static dyn Maps> {
        launch::numbers(version).is_some_and(|own| own >= [1, 18, 0]).then_some(&map::Minecraft)
    }

    fn fields(&self, software: &str, version: &str) -> Vec<Field> {
        options::fields(software, version)
    }

    fn options(&self, saved: &Saved, folder: &Path, moved: Option<Moved>) -> Result<Map<String, Value>> {
        options::read(saved, folder, moved)
    }

    fn set(&self, saved: &mut Saved, folder: &Path, changes: &Map<String, Value>) -> Result<()> {
        options::write(saved, folder, changes)
    }

    fn commands(&self, version: &str, id: &str, all: &Map<String, Value>) -> Vec<String> {
        options::commands(version, id, all)
    }

    fn order(&self, id: &str, value: &Value) -> Option<Order> {
        options::whitelist(id, value).map(Order::Whitelist)
    }
}
