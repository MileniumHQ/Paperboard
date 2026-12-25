//! Valheim's servers, which Steam has. They read no commands: one saves its world when it's told to end, and goes by
//! the lists of players in its files.
//!
//! In the server's folder, `install` has what Steam got, `save` its worlds and those lists, and `profile` what it
//! would otherwise put where the settings of this account are.
mod launch;
mod options;
mod output;
mod players;

use std::{collections::HashSet, path::Path};

use anyhow::Result;
use paper::ConsoleLineType;
use serde_json::{Map, Value, json};

use super::{
    Hosts, Icon, Its, Job, Keep, Launch, Notice, Pending, Players, Run, Runs, Said, Software, Steps, Tile,
    options::Field,
    release::FOLDER,
    steam::{self, App, BUILD, PUBLIC},
};
use crate::{
    WORDS,
    words::{Facts, Live, Moved},
};

const PORT: u16 = 2456;
/// More than these it turns away, whatever anyone sets.
const MOST: u32 = 10;
/// It listens on the next one, too.
const PORTS: u16 = 2;
/// What it writes its worlds and its lists to.
const SAVE: &str = "save";
const PROFILE: &str = "profile";
/// The setting that has the version it said it is.
const VERSION: &str = "version";

pub static APP: App = App { id: 896_660, name: "Valheim", branch: PUBLIC, program: "valheim_server.x86_64" };

pub struct Valheim;

impl Runs for Valheim {
    fn software(&self) -> &'static [Software] {
        &[Software { id: "steam", name: "Steam", icon: Icon::Symbol("forest"), recommended: false, steps: Steps::Program }]
    }

    fn steam(&self) -> Option<&'static App> {
        Some(&APP)
    }

    fn hosts(&self) -> Option<Hosts> {
        Some(Hosts { server: "valheim.server", systems: &[("linux", "Linux")], processors: &["x86_64"], processor: "hosts.processor" })
    }

    fn refuses(&self, system: &str, processor: &str, lang: &str) -> Option<String> {
        // There's one for Windows, but it only saves for what's typed in its console
        if (system, processor) == ("windows", "x86_64") {
            return Some(WORDS.get(lang, "valheim.notWindows", &[]));
        }
        // A Mac with another processor could run it on neither account, and that one it can't change
        let system = if ["", "x86_64"].contains(&processor) { system } else { "linux" };
        self.hosts()?.refuse(system, processor, lang)
    }

    fn install(&self, job: Job) -> Pending<Map<String, Value>> {
        steam::install(&APP, job)
    }

    fn managed(&self) -> &'static [&'static str] {
        &[FOLDER]
    }

    fn first(&self, _folder: &Path, taken: &HashSet<u16>) -> Result<Map<String, Value>> {
        let port = (PORT..).step_by(PORTS.into()).find(|port| (*port..port + PORTS).all(|own| !taken.contains(&own))).unwrap_or(PORT);
        Ok(Map::from_iter([("port".into(), port.into())]))
    }

    fn facts(&self, its: &Its) -> Result<(Facts, Option<Vec<u8>>)> {
        let set = |id: &str| options::value(&its.saved.settings, id);
        let text = |id: &str| set(id).as_str().unwrap_or_default().to_string();
        let facts = Facts {
            software: "Steam".into(),
            version: its.saved.text(VERSION).into(),
            build: steam::installed(&APP, its.folder)?.map_or_else(|| its.saved.text(BUILD).into(), |own| own.build),
            port: set("port").as_u64().and_then(|port| u16::try_from(port).ok()).unwrap_or(PORT),
            message: text("name"),
            world: text("world"),
            agreed: true,
            most: Some(MOST),
            own: Map::from_iter(["public", "crossplay"].map(|id| (id.into(), set(id)))),
            ..Default::default()
        };
        Ok((facts, None))
    }

    fn tiles(&self, facts: &Facts, lang: &str) -> [Tile; 2] {
        let say = |words: &str| WORDS.get(lang, words, &[]);
        let listed = facts.own.get("public") == Some(&json!(true));
        [
            Tile { icon: "public", label: say("server.world"), value: facts.world.clone() },
            Tile { icon: "list", label: say("valheim.list"), value: say(if listed { "valheim.listed" } else { "valheim.notListed" }) },
        ]
    }

    fn code(&self, live: &Live) -> Option<String> {
        output::code(live).map(String::from)
    }

    fn notice(&self, facts: &Facts, live: &Live, lang: &str) -> Option<Notice> {
        let body = match (output::code(live), output::address(live)) {
            _ if facts.own.get("crossplay") != Some(&json!(true)) => return None,
            (None, _) => WORDS.get(lang, "valheim.crossplay.registering", &[]),
            (_, None) => WORDS.get(lang, "valheim.crossplay.body", &[]),
            (_, Some(address)) => WORDS.get(lang, "valheim.crossplay.bodyAddress", &[("address", &address)]),
        };
        Some(Notice { icon: "hub", title: WORDS.get(lang, "valheim.crossplay.title", &[]), body })
    }

    fn ports(&self) -> u16 {
        PORTS
    }

    fn is_udp(&self) -> bool {
        true
    }

    fn launch(&self, its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
        launch::launch(its, facts, moved)
    }

    fn begins(&self, its: &Its, facts: &Facts) -> Map<String, Value> {
        output::begins(launch::is_made(its.folder, &facts.world))
    }

    fn over(&self, _folder: &Path, _moved: Option<Moved>) -> Result<()> {
        Ok(())
    }

    fn program(&self) -> &'static str {
        APP.program
    }

    fn read(&self, _line: &str) -> Said {
        Said::Nothing
    }

    fn hear(&self, line: &str, run: &mut Run) -> Said {
        output::hear(line, run)
    }

    fn kind(&self, line: &str) -> ConsoleLineType {
        output::kind(line)
    }

    fn has_commands(&self) -> bool {
        false
    }

    /// A world of years takes a while to write.
    fn stopping(&self) -> u32 {
        120
    }

    /// It has none, but whoever puts some there can read them.
    fn logs(&self) -> Option<(&'static str, &'static str)> {
        Some(("logs", ""))
    }

    fn not_backed_up(&self) -> &'static [&'static str] {
        &[]
    }

    /// The lists aren't among these, as it reads them again while it runs.
    fn kept(&self, runs: bool) -> Vec<Keep> {
        let mut all = vec![(FOLDER, false, "valheim.managed")];
        if runs {
            all.extend(["save/worlds_local", PROFILE, players::SEEN].map(|own| (own, false, "valheim.stopFirst")));
        }
        all
    }

    fn players(&self) -> &'static dyn Players {
        &players::Valheim
    }

    fn fields(&self, _software: &str, _version: &str) -> Vec<Field> {
        options::fields()
    }

    fn check(&self, its: &Its, all: &Map<String, Value>) -> Result<()> {
        options::check(its, all)
    }
}
