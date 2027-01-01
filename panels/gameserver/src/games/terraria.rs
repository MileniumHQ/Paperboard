//! Terraria's servers: the one from its maker, and tModLoader's, which has mods.
//!
//! In the server's folder, `install` has the release, `worlds` its worlds, and `profile` and `tModLoader` what the
//! game writes for itself. It takes commands where it runs, and answers there.
mod launch;
mod message;
mod mods;
mod options;
mod output;
mod players;
mod releases;
mod worlds;

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

use anyhow::Result;
use paper::{ConsoleLineType, styled::Styled};
use serde_json::{Map, Value, json};

use self::releases::{MODDED, Modded, VANILLA, Vanilla};
use super::{Addons, Hosts, Icon, Its, Keep, Launch, Listing, Players, Releases, Runs, Said, Software, Steps, Tile, Worlds, colors, options::Field, release};
use crate::{
    WORDS,
    words::{Facts, Moved},
};

const PORT: u16 = 7777;

static SOFTWARE: [Software; 2] = [
    Software {
        id: VANILLA,
        name: "Vanilla",
        icon: Icon::Picture(include_bytes!("../../art/software/vanilla.webp")),
        recommended: false,
        steps: Steps::Program,
    },
    Software {
        id: MODDED,
        name: "tModLoader",
        icon: Icon::Picture(include_bytes!("../../art/software/tmodloader.webp")),
        recommended: false,
        steps: Steps::Program,
    },
];

pub struct Terraria;

impl Runs for Terraria {
    fn software(&self) -> &'static [Software] {
        &SOFTWARE
    }

    fn unsaid(&self) -> &'static str {
        VANILLA
    }

    fn releases(&self) -> &'static [&'static dyn Releases] {
        &[&Vanilla, &Modded]
    }

    fn hosts(&self) -> Option<Hosts> {
        let systems = &[("linux", "Linux"), ("windows", "Windows")];
        Some(Hosts { server: "terraria.server", systems, processors: &["x86_64"], processor: "hosts.processor", on_a_mac: true })
    }

    /// What it runs on is there for each of them.
    fn is_everywhere(&self, software: &str) -> bool {
        software == MODDED
    }

    fn addons(&self) -> Option<&'static dyn Addons> {
        Some(&mods::Mods)
    }

    fn first(&self, _folder: &Path, taken: &HashSet<u16>) -> Result<Map<String, Value>> {
        let port = (PORT..).find(|port| !taken.contains(port)).unwrap_or(PORT);
        Ok(Map::from_iter([("port".into(), port.into())]))
    }

    fn facts(&self, its: &Its) -> Result<(Facts, Option<Vec<u8>>)> {
        let set = |id: &str| options::value(&its.saved.settings, id);
        let whole = |id: &str| set(id).as_u64().unwrap_or_default();
        let choice = its.saved.choice();
        let message = its.saved.held(options::MESSAGE).cloned().unwrap_or_else(|| set(options::MESSAGE));
        let facts = Facts {
            software: SOFTWARE.iter().find(|own| own.id == choice.software).map(|own| own.name.into()).unwrap_or_default(),
            version: choice.version,
            port: u16::try_from(whole("port")).unwrap_or(PORT),
            message: message::read(message.as_str().unwrap_or_default()).to_string(),
            world: worlds::active(its.saved),
            agreed: true,
            most: u32::try_from(whole("maxplayers")).ok(),
            own: Map::from_iter([
                ("password".into(), its.secrets.contains_key(options::PASSWORD).into()),
                // A running server has no command that takes its message away
                ("messageStays".into(), (its.saved.held(options::MESSAGE) == Some(&json!(""))).into()),
            ]),
            ..Default::default()
        };
        Ok((facts, None))
    }

    fn tiles(&self, facts: &Facts, lang: &str) -> [Tile; 2] {
        let say = |words: &str| WORDS.get(lang, words, &[]);
        let is_shut = facts.own.get("password") == Some(&json!(true));
        [
            Tile { icon: "public", label: say("terraria.activeWorld"), value: facts.world.clone() },
            Tile {
                icon: if is_shut { "lock" } else { "lock_open" },
                label: say("terraria.password"),
                value: say(if is_shut { "terraria.on" } else { "terraria.off" }),
            },
        ]
    }

    fn listing(&self) -> Option<Listing> {
        let (option, words, default_color) = (options::MESSAGE, "terraria.message", message::DEFAULT.into());
        Some(Listing { option, words, lines: 1, longest: 256, formats: &[], colors: colors::shades(), default_color, icon: None })
    }

    fn read_message(&self, own: &str) -> Styled {
        message::read(own)
    }

    fn write_message(&self, message: &Styled) -> String {
        message::write(message)
    }

    fn launch(&self, its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
        launch::launch(its, facts, moved)
    }

    fn over(&self, folder: &Path, _moved: Option<Moved>) -> Result<()> {
        launch::forget(folder)
    }

    fn program(&self) -> &'static str {
        "terraria"
    }

    fn plain(&self, line: &str) -> Styled {
        Styled::read(output::plain(line))
    }

    fn progress<'a>(&self, line: &'a str) -> Option<&'a str> {
        output::progress(line)
    }

    fn read(&self, line: &str) -> Said {
        output::read(line)
    }

    fn kind(&self, line: &str) -> ConsoleLineType {
        output::kind(line)
    }

    /// Its console reads UTF-16 on Windows.
    fn bytes(&self, line: &str) -> Vec<u8> {
        let line = format!("{line}\n");
        if cfg!(windows) { line.encode_utf16().flat_map(u16::to_le_bytes).collect() } else { line.into_bytes() }
    }

    /// It saves its world first.
    fn stop(&self) -> &'static str {
        "exit"
    }

    /// It doesn't say when it has saved, but only answers the next one then.
    fn save(&self) -> &'static str {
        "save\nport"
    }

    fn who(&self) -> &'static str {
        "playing"
    }

    fn tell(&self, words: &str) -> Result<String, &'static str> {
        Ok(format!("say {words}"))
    }

    fn typed(&self, typed: &str) -> Result<String, &'static str> {
        // Someone may write it as in other games
        let typed = typed.strip_prefix('/').unwrap_or(typed);
        let first = typed.split_whitespace().next().unwrap_or_default().to_lowercase();
        if ["password", "exit-nosave"].contains(&&*first) { Err("terraria.reserved") } else { Ok(typed.into()) }
    }

    fn placeholder(&self) -> &'static str {
        "server.command"
    }

    fn pause(&self) -> &'static [&'static str] {
        &["save", "port"]
    }

    fn rewrites(&self, its: &Its) -> Vec<PathBuf> {
        let world = its.folder.join(worlds::file_of(&worlds::active(its.saved)));
        vec![world.with_extension("twld"), world]
    }

    fn logs(&self, _version: &str) -> Option<(&'static str, &'static str)> {
        Some(("logs", ""))
    }

    fn not_backed_up(&self) -> &'static [&'static str] {
        // It's written anew for each run, with the password
        &[launch::CONFIG]
    }

    fn kept(&self, runs: bool) -> Vec<Keep> {
        let mut all = vec![(launch::CONFIG, true, "terraria.useOptions"), (release::FOLDER, false, "terraria.managed")];
        if runs {
            all.push(("", false, "terraria.stopFirst"));
        }
        all
    }

    fn players(&self) -> &'static dyn Players {
        &players::Terraria
    }

    fn worlds(&self) -> Option<&'static dyn Worlds> {
        Some(&worlds::Terraria)
    }

    fn fields(&self, _software: &str, _version: &str) -> Vec<Field> {
        options::fields()
    }

    fn sets_while_running(&self) -> bool {
        false
    }

    fn commands(&self, _version: &str, id: &str, all: &Map<String, Value>) -> Vec<String> {
        let message = options::line(all.get(options::MESSAGE).unwrap_or_default());
        if id == options::MESSAGE && !message.is_empty() { vec![format!("motd {message}")] } else { Vec::new() }
    }
}
