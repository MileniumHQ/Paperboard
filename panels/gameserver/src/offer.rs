//! All that agents and scripts can do with servers. What each one does is in `blocks.rs`.
use paper::blocks::{Block, Choice, Field, Offer, command, event, field, flag, kind, number, own, text, value, widget};

use crate::{
    WORDS,
    games::{
        self, Runs,
        options::{Kind, Page},
    },
    widgets::{CONSOLE, MESSAGE, PLAYERS, SERVER, STATUS},
    words::{Server, Status},
};

/// A block, and which servers have it: those with one of these sets, or all of them without any. The latter are there before
/// any server is, so that one call can make a server and start it.
type Of = (&'static [&'static str], Block);
const EVERY: &[&str] = &[];

/// Which sets a server has: its game, and what goes for more than one.
fn sets(server: &Server) -> Vec<&'static str> {
    let Some(game) = games::find(&server.game) else { return Vec::new() };
    let runs: Option<&dyn Runs> = game.runs;
    let (software, version) = (&server.choice.software, &server.choice.version);
    let takes = runs.filter(|_| server.is_set_up).and_then(|own| own.addons()).is_some_and(|own| {
        let mods = own.mods();
        own.kinds(software, version).iter().any(|kind| mods.contains(kind))
    });
    let mods = runs.and_then(|own| own.addons()).is_some_and(|own| own.notes().is_some() && !own.kinds(software, version).is_empty()) && server.is_set_up;
    let packs = runs.filter(|_| server.is_set_up).and_then(|own| own.packs()).is_some_and(|own| own.fits(software));
    let set_up = runs.filter(|_| server.is_set_up);
    let loader = set_up.and_then(|own| own.loader(software)).is_some_and(|own| !own.is_empty());
    let crossplay = set_up.is_some_and(|own| own.crossplay(software, version).is_some());
    let updates = runs.is_some_and(|own| own.updates());
    let kicks = runs.is_some_and(|own| own.players().kicks());
    let saves = runs.and_then(|own| own.worlds()).is_some_and(|own| own.ending().is_some());
    let map = set_up.is_some_and(|own| own.map(&server.facts.version).is_some());
    let levels = runs.is_some_and(|own| own.levels().is_some());
    let cycles = runs.and_then(|own| own.levels()?.cycles()).is_some();
    let beside = runs.and_then(|own| own.mods()).map(|own| own.setting());
    let family = runs.and_then(|own| own.family());
    let more = [
        (takes, "plugins"),
        (mods, "mods"),
        (packs, "modpacks"),
        (loader, "loader"),
        (crossplay, "crossplay"),
        (map, "map"),
        (updates, "updates"),
        (kicks, "kicks"),
        (saves, "saves"),
        (levels, "levels"),
        (cycles, "cycles"),
    ];
    [game.id].into_iter().chain(family).chain(beside).chain(more.into_iter().filter(|(has, _)| *has).map(|(_, set)| set)).collect()
}

fn has(server: &Server, sets_of: &[&str]) -> bool {
    sets_of.is_empty() || sets(server).iter().any(|own| sets_of.contains(own))
}

/// All that an offer depends on.
pub fn shape(servers: &[Server]) -> Vec<(&str, &str, Vec<&'static str>)> {
    here(servers).map(|own| (own.id.as_str(), own.name.as_str(), sets(own))).collect()
}

/// Those that can be used. One that isn't here yet can't be.
fn here(servers: &[Server]) -> impl Iterator<Item = &Server> {
    servers.iter().filter(|own| !own.arriving)
}

fn names<'a>(all: impl Iterator<Item = &'a Server>) -> String {
    all.map(|own| own.name.as_str()).collect::<Vec<_>>().join(", ")
}

/// What there is with these servers, in a language.
pub fn offer(servers: &[Server], lang: &str) -> Offer {
    let mut all = Offer::default();
    let of_all = || here(servers).map(|own| Choice::new(&own.name, own.id.clone()));
    all.add(types());
    all.add([server_type().among(of_all())]);
    all.add(panel());
    for (sets, block) in blocks(servers) {
        let having = || here(servers).filter(|own| has(own, sets));
        if sets.is_empty() || having().next().is_some() {
            let is_all = having().count() == here(servers).count();
            all.add([if is_all { block } else { block.only_for(names(having())) }]);
        }
    }
    // Not each game has a list of servers with a message
    let lists = |own: &&Server| games::find(&own.game).and_then(|own| own.runs?.listing()).is_some();
    all.widgets = vec![
        widget(STATUS, &[(2, 1), (2, 2)]).asks(SERVER, of_all()),
        widget(PLAYERS, &[(2, 2)]).asks(SERVER, of_all()),
        widget(CONSOLE, &[(4, 1)]).asks(SERVER, of_all()),
        widget(MESSAGE, &[(4, 1)]).asks(SERVER, here(servers).filter(lists).map(|own| Choice::new(&own.name, own.id.clone()))),
    ];
    all.say(lang, &WORDS)
}

/// The names of the servers that have this block, when this one doesn't.
pub fn instead(servers: &[Server], server: &Server, id: &str) -> Option<String> {
    let (sets, _) = blocks(servers).into_iter().find(|(_, own)| own.id == id)?;
    (!has(server, sets)).then(|| names(here(servers).filter(|own| has(own, sets))))
}

pub fn status(own: &Server) -> &'static str {
    match own.live.status {
        Status::Offline => "offline",
        Status::Starting => "starting",
        Status::Online => "online",
        Status::Stopping => "stopping",
        Status::Restarting => "restarting",
    }
}

fn server_type() -> Block {
    kind("server", "text").with([
        text("id"),
        text("name"),
        text("game"),
        text("status").about("offline, starting, online, stopping or restarting"),
        text("software").maybe().about("None before it's installed, and so is its version"),
        text("version").maybe(),
        field("players", "list<text>").about("Who's on now"),
        number("most-players").maybe(),
        text("trouble").maybe().about("What's wrong with its files"),
    ])
}

fn types() -> Vec<Block> {
    vec![
        kind("player", "object").with([
            text("name"),
            text("id").maybe().about("What the game knows them by"),
            flag("online"),
            flag("admin"),
            flag("whitelisted"),
            flag("banned"),
        ]),
        kind("stop", "object").with([
            flag("crashed").maybe().about("None when it didn't stop since Paperboard started"),
            number("exit-code").maybe(),
            field("stopped", "timestamp").maybe(),
            text("last-lines").about("Of its console"),
            field("crash-report", "crash-report").maybe().about("The newest one, which can be of an earlier crash"),
        ]),
        kind("crash-report", "object").with([text("file"), field("modified", "timestamp"), text("text")]),
        kind("backup", "text").with([text("id"), text("name").maybe(), field("created", "timestamp"), number("size")]),
        kind("log-file", "object").with([text("name"), number("size"), field("modified", "timestamp")]),
        kind("automation", "object").with([
            flag("restart-after-crash"),
            text("daily-restart").maybe().about("When, as 04:00"),
            flag("automatic-updates"),
            text("time-zone").about("The computer's, which the daily restart goes by"),
        ]),
        kind("routine-backups", "object").with([number("every-hours"), number("keep"), field("next", "timestamp")]),
        kind("world", "object").with([
            text("name"),
            flag("active").about("The one the server starts with"),
            flag("generated").about("False until the server first starts with it"),
            flag("nether").about("Of Minecraft's, as is the End"),
            flag("end"),
        ]),
        kind("eula", "object").with([text("name"), text("holder").about("Who it is with"), text("address"), flag("accepted")]),
        kind("add-on", "object").with([text("file"), text("name"), text("version").maybe(), flag("on").maybe().about("Only told of SourceMod's")]),
        kind("modpack", "object").with([text("title"), text("version"), text("minecraft")]),
        kind("player-statistics", "object").with([
            text("player"),
            field("play-time", "duration"),
            number("deaths"),
            number("mob-kills"),
            number("player-kills"),
            number("jumps"),
            number("blocks-mined"),
            number("distance"),
        ]),
        kind("update", "object").with([text("installed").maybe(), text("latest"), flag("available")]),
        kind("maps", "object").with([
            field("all", "list<text>").about("Those it can play, with the Workshop's"),
            text("current").maybe().about("What a running server plays, once it said so"),
            field("rotation", "list<text>").about("What it goes through in order, in a game that does"),
            field("workshop", "list<text>").about("Those added from the Steam Workshop"),
        ]),
        kind("crossplay", "object").with([flag("on"), field("settings", "any").about("By their ID")]),
        kind("figures", "object").with([
            number("server-fps").maybe().about("The frames a second it simulates"),
            number("in-game-days").maybe(),
            number("entities").maybe(),
            number("bots").maybe(),
        ]),
    ]
}

/// What takes no server, or any that there is.
fn panel() -> Vec<Block> {
    let runs = || games::all().iter().filter_map(|own| Some((own.id, own.runs?)));
    vec![
        value("servers", "list<server>").changes(),
        command("create-server")
            .about("Adds a server and installs it: the newest version of what its game usually runs on, unless it's said. The user has to accept a game's agreement before it starts: see eula")
            .with([
                text("name").longest(100),
                text("game").one_of(runs().map(|(id, _)| id)),
                text("software").maybe().one_of(software(runs().map(|(_, own)| own))),
                text("version").maybe().longest(64),
            ])
            .gives("server"),
        command("create-server-from-backup")
            .about("Adds a server from the newest backup of one, which may be another computer's")
            .with([text("name").longest(100), text("server").asks()])
            .gives("server"),
    ]
}

/// What `create-world` asks of these games, which is what their pages of a new world do.
fn new_world(servers: &[Server]) -> Vec<Field> {
    let mut all: Vec<Field> = Vec::new();
    for game in games::all().iter().filter(|game| here(servers).any(|own| own.game == game.id)) {
        let Some(runs) = game.runs.filter(|own| own.worlds().is_some_and(|own| own.ending().is_some())) else { continue };
        let say = |id: &str, part: &str| games::words("en", "options", game.id, &format!("{id}.{part}"), &[]).unwrap_or_default();
        for own in runs.fields("", "").into_iter().filter(|own| own.page == Page::NewWorld) {
            let key = key_of(own.id);
            if Some(own.id) == runs.worlds().map(|own| own.option()) || key == SEED {
                continue;
            }
            let (field, can_be) = match own.kind {
                Kind::Switch { .. } => (flag(&key), String::new()),
                Kind::Pick { of, .. } => {
                    let called: Vec<_> = of.iter().map(|id| format!("{id} {}", say(own.id, id))).collect();
                    // What says enough by itself isn't named too
                    let is_number = of.iter().all(|id| id.parse::<u8>().is_ok());
                    (text(&key).one_of(of.iter().copied()), if is_number { format!(": {}", called.join(", ")) } else { String::new() })
                }
                _ => continue,
            };
            all.push(field.maybe().about(format!("{}'s {}{can_be}", game.name, say(own.id, "name").to_lowercase())));
        }
    }
    all
}

/// What a new world is made from.
pub const SEED: &str = "seed";

/// What an option is called among a new world's inputs, such as `space-age`.
pub fn key_of(option: &str) -> String {
    option.chars().flat_map(|own| own.is_ascii_uppercase().then_some('-').into_iter().chain([own.to_ascii_lowercase()])).collect()
}

/// All that there is of single servers.
fn blocks(servers: &[Server]) -> Vec<Of> {
    let server = || own("server");
    let on = |id: &str| command(id).with([server()]);
    let of = |id: &str, gives: &str| value(id, gives).with([server()]);
    let tells = |id: &str| event(id).tells([server()]);
    let who = || text("player");
    let version = |of: &str| text("version").maybe().about("The newest that fits when left out").follows(&["server", of]);
    let mut all: Vec<Of> = Vec::new();
    let mut add = |sets, blocks: Vec<Block>| all.extend(blocks.into_iter().map(|block| (sets, block)));

    add(
        EVERY,
        vec![
            on("start-server").about("Done once it's online, and fails when it stops before that"),
            on("stop-server").about("Saves its world first. Done once it's offline"),
            on("restart-server").about("Only one that's online"),
            of("why-stopped", "stop").about("What's known of the last time it stopped or crashed"),
            on("save-world"),
            on("run-command").about("Runs a command in its console").with([text("command")]),
            of("console-output", "text").about("The last lines of its console").with([number("lines").whole().within(1., 1000.).default(50)]),
            on("say").about("Says it to everyone in the game").with([text("message").longest(500)]),
            on("rename-server").with([text("name").longest(100)]),
            on("remove-server").about("Stops it and takes it off the list. Its files and backups are kept"),
            on("install-software")
                .about("Installs another version or software on a stopped server, which keeps its world and settings. The newest of what it has, with neither")
                .with([
                    text("software").maybe().one_of(software(here(servers).filter_map(|own| games::find(&own.game)?.runs))),
                    text("version").maybe().longest(64).follows(&["server"]).any_value(),
                ]),
            tells("server-started"),
            tells("server-stopped").about("However it ended"),
            tells("server-crashed").about("It stopped without being asked to"),
            tells("chat-message").tells([who(), text("message")]),
            tells("player-joined").tells([who()]),
            tells("player-left").tells([who()]),
        ],
    );
    add(
        EVERY,
        vec![
            on("back-up").with([text("name").maybe().longest(128)]).gives("backup"),
            of("backups", "list<backup>").about("The newest first"),
            on("restore-backup").about("Puts its files and settings back as they were. A running server is stopped for it").with([own("backup")]).dangerous(),
            on("delete-backup").with([own("backup")]).dangerous(),
            on("set-routine-backups")
                .about("Backs it up every so many hours, and keeps the newest few of those. Those that someone made are never deleted")
                .with([number("hours").one_of([1, 3, 6, 12, 24, 48, 168]), number("keep").whole().within(1., 100.)]),
            on("stop-routine-backups").about("Keeps those it made"),
            of("routine-backups", "routine-backups").maybe(),
            tells("backup-finished").tells([own("backup")]),
            tells("backup-failed").tells([text("error")]),
            on("set-automation").about("What it does by itself. What's left out stays").with([
                flag("restart-after-crash").maybe(),
                text("daily-restart").maybe().about("An hour on the computer's clock, such as 04:00, or never"),
                flag("automatic-updates").maybe().about("Before each start, and it restarts for one. Not in every game"),
            ]),
            of("automation", "automation"),
        ],
    );
    add(
        EVERY,
        vec![
            of("options", "any")
                .about("What each of its options is, by ID: difficulty, game mode, port, most players and so on. Of a secret, whether it's set"),
            on("set-option")
                .about("Changes one of its options, such as its difficulty. Some apply at once, the rest at its next start")
                .with([text("option").follows(&["server"]), field("value", "any").follows(&["server", "option"])]),
            of("files", "list<text>").about("What's in a folder of its, or in its own").with([text("folder").maybe()]),
            of("file-text", "text").about("At most 2 MB").with([text("file")]),
            on("write-file").about("Replaces the text of a file that's there").with([text("file"), text("text")]),
            of("log-files", "list<log-file>").about("The newest first"),
            of("log", "text").about("The end of one of its log files").with([text("file")]),
        ],
    );
    add(EVERY, vec![of("players", "list<player>").about("Everyone who played on it or is on one of its lists")]);
    add(&["kicks"], vec![on("kick-player").with([who(), text("reason").maybe()])]);
    add(EVERY, vec![on("ban-player").with([who(), text("reason").maybe()]), on("unban-player").with([who()])]);
    add(&["minecraft", "factorio", "valheim", "sourcemod"], vec![on("make-admin").with([who()]), on("remove-admin").with([who()])]);
    add(
        &["minecraft", "factorio", "valheim"],
        vec![
            on("whitelist-player").about("In Valheim, only those on the list can join once anyone is on it").with([who()]),
            on("unwhitelist-player").with([who()]),
        ],
    );
    add(
        &["minecraft"],
        vec![
            on("kill-player").with([who()]),
            on("delete-player-data").about("Moves their inventory, position, advancements and statistics to the trash").with([who()]),
            of("player-statistics", "list<player-statistics>").about("In the active world, as of its last save").with([who().maybe()]),
            of("player-head", "image").maybe().about("A picture, from their skin").with([who()]),
            of("game-rules", "any").about("What each is, as the running server last said"),
            on("set-game-rule").with([text("rule").follows(&["server"]), text("value")]),
        ],
    );
    add(
        &["minecraft", "saves"],
        vec![
            of("worlds", "list<world>"),
            on("switch-world").about("Which one it starts with. The server must be stopped").with([text("world").follows(&["server"])]),
            on("create-world")
                .about("Makes a new world, which the stopped server starts with from then on")
                .with([text("world").longest(64), text(SEED).maybe().longest(100)])
                .with(new_world(servers)),
            on("delete-world")
                .about("Moves it to the trash. The server must be stopped. It makes a new one when that was the active one")
                .with([text("world").follows(&["server"])]),
            on("export-world").about("Gives it as one file").with([text("world").follows(&["server"])]).gives("file"),
            on("import-world")
                .about("Adds a world from its file, or a .zip in Minecraft. switch-world has it played")
                .with([own("file"), text("world").longest(64).maybe()]),
        ],
    );
    add(
        &["minecraft"],
        vec![
            of("eula", "eula").about("What the game's maker requires before the server runs"),
            on("accept-eula")
                .about("Agrees to the Minecraft End User License Agreement (https://aka.ms/MinecraftEULA). Only once the user said that they accept it"),
            of("server-icon", "image").maybe().about("What players see in their server list"),
            on("set-server-icon").about("From a PNG").with([field("icon", "image")]),
            on("remove-server-icon"),
            of("datapacks", "list<add-on>").about("In the active world"),
            on("install-datapack").with([modrinth("datapack"), version("datapack")]).gives("add-on"),
            on("upload-datapack").about("From its .zip").with([own("file")]),
            on("remove-datapack").about("Moves it to the trash").with([text("file")]),
            of("resource-pack", "url").maybe().about("What players are offered when they join"),
            on("set-resource-pack").with([text("pack").about("Its Modrinth ID or slug, or the address of any other"), version("pack")]),
            on("remove-resource-pack"),
        ],
    );
    let plugin =
        || text("plugin").about("Its Modrinth ID or slug, such as essentialsx, or its Steam Workshop ID for Terraria").asks().follows(&["server"]).any_value();
    add(
        &["plugins", "mods", "sourcemod"],
        vec![of("plugins", "list<add-on>").about("Its plugins and mods"), on("upload-plugin").about("Adds a plugin or mod from its file").with([own("file")])],
    );
    add(
        &["plugins", "mods"],
        vec![
            on("install-plugin").about("Installs a plugin or mod, and what that needs. It loads at the next start").with([plugin(), version("plugin")]),
            on("remove-plugin").about("Moves a plugin or mod to the trash").with([text("file")]),
        ],
    );
    add(&["mods"], vec![on("update-plugins").about("Gets the newest of each mod. It gives the names of those that changed").gives("list<text>")]);
    add(&["plugins"], vec![on("remove-all-plugins").about("Moves every plugin and mod to the trash")]);
    add(
        &["sourcemod"],
        vec![
            of("sourcemod", "boolean").about("Whether SourceMod loads at the next start"),
            on("set-sourcemod").about("Turns SourceMod on, which downloads it the first time, or off").with([flag("on")]),
            on("set-plugin").about("Turns one of SourceMod's plugins on or off").with([text("file").follows(&["server"]), flag("on")]),
            on("delete-plugin").about("Deletes a plugin that was added to SourceMod").with([text("file").follows(&["server"])]).dangerous(),
        ],
    );
    add(
        &["modpacks"],
        vec![
            of("modpack", "modpack").maybe(),
            on("install-modpack").about("In place of its mods, on a stopped server").with([modrinth("modpack"), version("modpack")]),
            on("upload-modpack").about("The same from an .mrpack file").with([own("file")]),
            on("remove-modpack").about("Moves its files to the trash, on a stopped server"),
        ],
    );
    add(
        &["map", "levels", "rust"],
        vec![
            of("map-picture", "image")
                .maybe()
                .about("Of its map from above: around a spot in Minecraft, all of it in Rust once it was drawn, or a map's own picture in others")
                .with([
                    number("x").maybe().whole(),
                    number("z").maybe().whole(),
                    text("dimension").maybe().one_of(["overworld", "the_nether", "the_end"]),
                    text("map").maybe().about("In a game with several. The current one when left out"),
                ]),
        ],
    );
    add(&["levels"], vec![of("maps", "maps"), on("change-map").about("At once on a running server, which starts on it from then on too").with([text("map")])]);
    add(
        &["cycles"],
        vec![
            on("set-map-rotation").about("Which maps it plays in order. The game's own cycle when left out").with([field("maps", "list<text>").maybe()]),
            on("add-workshop-map")
                .about("Gives the map's name")
                .with([text("item").about("Its Steam Workshop ID or link").follows(&["server"]).any_value()])
                .gives("text"),
            on("remove-workshop-map").with([text("map")]),
        ],
    );
    add(
        &["rust"],
        vec![
            on("draw-map").about("Has the running server draw its map").gives("image"),
            on("wipe-map")
                .about("Moves the map to the trash, and the next start makes another. The server must be stopped")
                .with([flag("blueprints").about("Also what players learned")]),
        ],
    );
    let setting = || [text("setting").follows(&["server"]), text("value").follows(&["server", "setting"]).any_value()];
    add(
        &["loader"],
        vec![
            of("loader-settings", "any").about("Those of its software, such as Paper's, by ID"),
            on("set-loader-setting").about("Applies at the next start").with(setting()),
        ],
    );
    add(
        &["crossplay"],
        vec![
            of("crossplay", "crossplay").about("Whether Bedrock players can join"),
            on("set-crossplay").about("Installs Geyser and Floodgate, or moves them to the trash. Applies at the next start").with([flag("on")]),
            on("set-crossplay-setting").about("Applies at the next start").with(setting()),
        ],
    );
    add(&["updates"], vec![of("update", "update").about("Whether there's a newer one. install-software gets it")]);
    add(&["palworld", "rust", "source"], vec![of("figures", "figures").about("How a running server is doing")]);
    add(&["valheim"], vec![of("join-code", "text").maybe().about("What players join a running server with, while its crossplay is on")]);
    all
}

fn modrinth(key: &str) -> Field {
    text(key).about("Its Modrinth ID or slug")
}

/// What these games can run on, for those where that's a choice.
fn software(games: impl Iterator<Item = &'static dyn Runs>) -> Vec<&'static str> {
    let mut all = Vec::new();
    for own in games.map(|own| own.software()).filter(|own| own.len() > 1).flatten() {
        all.extend((!all.contains(&own.id)).then_some(own.id));
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_block_is_whole() {
        let of = |game: &str, id: &str, software: &str| {
            let choice = crate::words::Choice { software: software.into(), ..Default::default() };
            Server { id: id.into(), name: id.to_uppercase(), game: game.into(), is_set_up: true, choice, ..Default::default() }
        };
        let server = |id: &str, software: &str| of("minecraft", id, software);
        let all = [server("a", "paper"), server("b", "vanilla"), server("c", "fabric"), of("terraria", "d", "tmodloader")];
        let sets: Vec<Vec<&str>> = all.iter().map(sets).collect();
        let kicks = vec!["minecraft", "kicks"];
        assert_eq!(sets[0], ["minecraft", "plugins", "loader", "crossplay", "kicks"]);
        assert_eq!((&sets[1], &sets[2][1..], &sets[3][1..]), (&kicks, &["plugins", "modpacks", "crossplay", "kicks"][..], &["mods", "kicks", "saves"][..]));
        // Of each game, and of none
        let each: Vec<_> = games::all().iter().map(|own| of(own.id, own.id, own.runs.map_or("", |own| own.software()[0].id))).collect();
        for servers in [&all[..], &each, &[]] {
            assert_eq!(offer(servers, "en").mistakes(), Vec::<String>::new());
        }
        let own = offer(&all, "en");
        let group = |id: &str| own.blocks.iter().find(|block| block.id == id).map(|own| own.group.as_str());
        assert_eq!([group("back-up"), group("install-plugin"), group("install-modpack"), group("wipe-map")], [Some(""), Some("A, C, D"), Some("C"), None]);
        let before = offer(&[], "en");
        assert!(["start-server", "why-stopped"].iter().all(|id| before.blocks.iter().any(|own| own.id == *id && own.group.is_empty())));
        assert!(!before.blocks.iter().any(|own| own.id == "install-plugin"));
        assert_eq!((instead(&all, &all[1], "install-plugin"), instead(&all, &all[0], "install-plugin")), (Some("A, C, D".into()), None));
    }

    #[test]
    fn every_option_that_blocks_set_has_a_name() {
        for (game, runs) in games::all().iter().filter_map(|own| Some((own.id, own.runs?))) {
            for field in ["", "1.12.2", "1.21.4", "26.1"]
                .into_iter()
                .flat_map(|version| runs.fields("", version))
                .filter(|own| matches!(own.page, Page::Options | Page::Advanced | Page::Overview))
            {
                assert!(games::words("en", "options", game, &format!("{}.name", field.id), &[]).is_some(), "{game} {}", field.id);
            }
        }
    }
}
