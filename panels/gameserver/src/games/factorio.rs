//! Factorio's servers: the headless one, whose maps are its saves.
//!
//! In the server's folder, `install` has the release and `data` all that it writes. It takes commands where it runs,
//! and answers there.
mod launch;
mod options;
mod output;
mod players;
mod worlds;

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};
use fetch::Check;
use paper::ConsoleLineType;
use serde_json::{Map, Value, json};

use super::{
    Endpoints, Hosts, Icon, Its, Keep, Lacks, Launch, Pending, Players, Runs, Said, Software, Steps, Tile, Worlds,
    options::Field,
    release::{self, Releases, Source, service},
};
use crate::{
    WORDS,
    words::{Facts, Moved, Runtime},
};

const PORT: u16 = 34197;
/// All that a server writes.
const DATA: &str = "data";

/// The headless server, for Linux.
struct Headless;

impl Releases for Headless {
    fn software(&self) -> &'static str {
        "factorio"
    }

    fn name(&self) -> &'static str {
        "Factorio"
    }

    fn newest(&self, endpoints: &Endpoints) -> Pending<String> {
        let at = service(endpoints, "factorio").map(|own| format!("{own}/api/latest-releases"));
        Box::pin(async move {
            let all: Value = fetch::json(&at?).await?;
            Ok(all["stable"]["headless"].as_str().context("it names no headless server")?.into())
        })
    }

    fn source(&self, version: &str, endpoints: &Endpoints) -> Pending<Source> {
        let (service, version) = (service(endpoints, "factorio").map(str::to_string), version.to_string());
        Box::pin(async move {
            let service = service?;
            let sums = fetch::text(&format!("{service}/download/sha256sums/")).await?;
            // The second is what it was called before 2.0
            let names = [format!("factorio-headless_linux_{version}.tar.xz"), format!("factorio_headless_x64_{version}.tar.xz")];
            let sum = sums.lines().filter_map(|own| own.split_once(' ')).find(|(_, file)| names.iter().any(|own| own == file.trim()));
            let sum = sum.with_context(|| format!("factorio.com has no headless server {version}"))?.0;
            Ok(Source { address: format!("{service}/get-download/{version}/headless/linux64"), check: Check::Sha256(sum.into()) })
        })
    }

    fn runs_on(&self) -> Option<Runtime> {
        cfg!(target_os = "macos").then_some(Runtime::Linux)
    }

    fn place(&self, _version: &str, name: &str) -> Option<String> {
        name.starts_with("factorio/").then(|| name.into())
    }

    fn record(&self, _version: &str) -> String {
        "release.json".into()
    }

    fn program(&self, _version: &str) -> String {
        "factorio/bin/x64/factorio".into()
    }
}

/// The program of a server's version, when that's here.
fn program(folder: &Path, version: &str) -> Result<PathBuf> {
    Ok(release::program(&Headless, folder, version)?.ok_or(Lacks::Software)?)
}

pub struct Factorio;

impl Runs for Factorio {
    fn software(&self) -> &'static [Software] {
        &[Software { id: "factorio", name: "Factorio", icon: Icon::Symbol("factory"), recommended: false, steps: Steps::Program }]
    }

    fn releases(&self) -> &'static [&'static dyn Releases] {
        &[&Headless]
    }

    fn updates(&self) -> bool {
        true
    }

    fn hosts(&self) -> Option<Hosts> {
        Some(Hosts { server: "factorio.server", systems: &[("linux", "Linux")], processors: &["x86_64"], processor: "factorio.notArm", on_a_mac: true })
    }

    fn first(&self, _folder: &Path, taken: &HashSet<u16>) -> Result<Map<String, Value>> {
        let port = (PORT..).find(|port| !taken.contains(port)).unwrap_or(PORT);
        Ok(Map::from_iter([("port".into(), port.into())]))
    }

    fn facts(&self, its: &Its) -> Result<(Facts, Option<Vec<u8>>)> {
        let set = |id: &str| options::value(&its.saved.settings, id);
        let whole = |id: &str| set(id).as_u64().unwrap_or_default();
        let facts = Facts {
            software: Headless.name().into(),
            version: its.saved.text("version").into(),
            port: u16::try_from(whole("port")).unwrap_or(PORT),
            message: set("name").as_str().unwrap_or_default().into(),
            world: worlds::active(its.folder, its.saved.text(worlds::OPTION))?,
            agreed: true,
            most: u32::try_from(whole("maxPlayers")).ok().filter(|most| *most > 0),
            own: Map::from_iter([
                ("password".into(), its.secrets.contains_key("password").into()),
                ("spaceAge".into(), worlds::has_space_age(its.folder)?.unwrap_or(set("spaceAge") == true).into()),
                ("whitelist".into(), set("whitelist")),
            ]),
            ..Default::default()
        };
        Ok((facts, None))
    }

    fn badge(&self, facts: &Facts) -> Option<&'static str> {
        Some(if facts.own.get("spaceAge") == Some(&json!(true)) { "factorio.spaceAge" } else { "factorio.baseGame" })
    }

    fn tiles(&self, facts: &Facts, lang: &str) -> [Tile; 2] {
        let say = |words: &str| WORDS.get(lang, words, &[]);
        let is_shut = facts.own.get("password") == Some(&json!(true));
        let world = if facts.world.is_empty() { "…".into() } else { facts.world.clone() };
        [
            Tile { icon: "public", label: say("server.world"), value: world },
            Tile {
                icon: if is_shut { "lock" } else { "lock_open" },
                label: say("factorio.password"),
                value: say(if is_shut { "factorio.on" } else { "factorio.off" }),
            },
        ]
    }

    fn is_udp(&self) -> bool {
        true
    }

    fn launch(&self, its: &Its, facts: &Facts, moved: Option<u16>) -> Result<Launch> {
        launch::launch(its, facts, moved)
    }

    fn over(&self, folder: &Path, _moved: Option<Moved>) -> Result<()> {
        launch::forget(folder)
    }

    fn program(&self) -> &'static str {
        "factorio"
    }

    fn read(&self, line: &str) -> Said {
        output::read(line)
    }

    fn kind(&self, line: &str) -> ConsoleLineType {
        output::kind(line)
    }

    /// It saves its map first.
    fn stop(&self) -> &'static str {
        "/quit"
    }

    fn save(&self) -> &'static str {
        "/server-save"
    }

    fn who(&self) -> &'static str {
        "/players online"
    }

    fn logs(&self, _version: &str) -> Option<(&'static str, &'static str)> {
        Some((DATA, "factorio-current.log"))
    }

    fn tell(&self, words: &str) -> Result<String, &'static str> {
        if words.starts_with('/') { Err("factorio.noSlash") } else { Ok(words.into()) }
    }

    fn typed(&self, typed: &str) -> Result<String, &'static str> {
        // The one in the options is what the next start goes by
        let sets_password = typed.split_whitespace().take(3).eq(["/config", "set", "password"]);
        if sets_password { Err("factorio.reserved") } else { Ok(typed.into()) }
    }

    fn placeholder(&self) -> &'static str {
        "factorio.command"
    }

    /// A save takes the place of the one before all at once, so there's nothing to hold back.
    fn pause(&self) -> &'static [&'static str] {
        &["/server-save"]
    }

    fn not_backed_up(&self) -> &'static [&'static str] {
        // The game makes that anew
        &[launch::SETTINGS, launch::PLAYER_DATA]
    }

    fn kept(&self, runs: bool) -> Vec<Keep> {
        let mut all = vec![("data/.server-settings.json", true, "factorio.secretFile"), (release::FOLDER, false, "factorio.managed")];
        if runs {
            all.extend([("data/player-data.json", true, "factorio.secretWhileRunning"), ("", false, "factorio.stopFirst")]);
        }
        all
    }

    fn players(&self) -> &'static dyn Players {
        &players::Factorio
    }

    fn worlds(&self) -> Option<&'static dyn Worlds> {
        Some(&worlds::Factorio)
    }

    fn fields(&self, _software: &str, _version: &str) -> Vec<Field> {
        options::fields()
    }

    fn sets_while_running(&self) -> bool {
        false
    }
}
