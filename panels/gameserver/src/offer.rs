//! All that flows and agents can do with servers. What each one does is in `blocks.rs`.
use paper::blocks::{Block, Choice, Field, Offer, Project, command, event, field, flag, kind, number, own, text, value, widget};
use serde_json::Value;

use crate::{
    WORDS,
    games::{
        self, Runs,
        options::{Field as Setting, Kind, Page},
    },
    widgets::{CONSOLE, MESSAGE, PLAYERS, SERVER, STATUS},
    words::Server,
};

/// Which blocks one of a server has, besides those of every server and those of its game.
fn sets(server: &Server) -> Vec<String> {
    let runs: Option<&dyn Runs> = games::find(&server.game).and_then(|own| own.runs);
    let software = &server.choice.software;
    let takes = runs.filter(|_| server.is_set_up).and_then(|own| own.addons()).is_some_and(|own| {
        let mods = own.mods();
        own.kinds(software).iter().any(|kind| mods.contains(kind))
    });
    let mods = runs.and_then(|own| own.addons()).is_some_and(|own| own.notes().is_some() && !own.kinds(software).is_empty()) && server.is_set_up;
    let packs = runs.filter(|_| server.is_set_up).and_then(|own| own.packs()).is_some_and(|own| own.fits(software));
    let set_up = runs.filter(|_| server.is_set_up);
    let loader = set_up.and_then(|own| own.loader(software)).is_some_and(|own| !own.is_empty());
    let crossplay = set_up.is_some_and(|own| own.crossplay(software).is_some());
    let updates = runs.is_some_and(|own| own.updates());
    let roster = runs.is_some_and(|own| own.players().plain().is_some());
    let kicks = roster && runs.is_some_and(|own| own.players().kicks());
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
        (roster, "roster"),
        (saves, "saves"),
        (levels, "levels"),
        (cycles, "cycles"),
    ]
    .into_iter()
    .filter(|(has, _)| *has)
    .map(|(_, set)| set.to_string());
    ["server".into(), server.game.clone()].into_iter().chain(family.into_iter().chain(beside).map(String::from)).chain(more).collect()
}

/// What blocks see of these servers. One that isn't here yet can't be used.
pub fn projects(servers: &[Server]) -> Vec<Project> {
    let one = |own: &Server| Project { id: own.id.clone(), name: own.name.clone(), sets: sets(own) };
    servers.iter().filter(|own| !own.arriving).map(one).collect()
}

/// What there is with these servers, in a language.
pub fn offer(projects: &[Project], lang: &str) -> Offer {
    let mut all = Offer { projects: projects.into(), ..Default::default() };
    types(&mut all);
    servers(&mut all);
    server(&mut all);
    minecraft(&mut all);
    alike(&mut all);
    factorio(&mut all);
    terraria(&mut all);
    valheim(&mut all);
    palworld(&mut all);
    rust(&mut all);
    source(&mut all);
    // Not each game has a list of servers with a message
    let lists = |own: &&Project| own.sets.iter().filter_map(|set| games::find(set)?.runs?.listing()).next().is_some();
    let choice = |own: &Project| Choice { label: own.name.clone(), value: own.id.clone().into() };
    all.widgets = vec![
        widget(STATUS, &[(2, 1), (2, 2)]).asks(SERVER, projects.iter().map(choice)),
        widget(PLAYERS, &[(2, 2)]).asks(SERVER, projects.iter().map(choice)),
        widget(CONSOLE, &[(4, 1)]).asks(SERVER, projects.iter().map(choice)),
        widget(MESSAGE, &[(4, 1)]).asks(SERVER, projects.iter().filter(lists).map(choice)),
    ];
    all.say(lang, &WORDS)
}

fn types(all: &mut Offer) {
    all.add(
        "",
        [
            kind("player", "text").with([flag("online").about("On this server, right now").in_project()]).listed(),
            kind("backup", "object").with([
                text("id"),
                text("name").about("A backup nobody named has none").maybe(),
                field("created", "timestamp"),
                number("size"),
            ]),
            kind("log-file", "object").with([text("name"), number("size"), field("modified", "timestamp")]),
            kind("automation", "object").about("What a server does on its own").with([
                flag("restart-after-crash"),
                text("daily-restart").about("The hour it restarts each day, as 04:00; none when it doesn't").maybe(),
                flag("automatic-updates").about("Always off for a game that can't update itself"),
                text("time-zone").about("The computer's, which the daily restart hour is on"),
            ]),
            kind("routine-backups", "object").about("The backups a server makes on its own, every so many hours").with([
                number("every-hours"),
                number("keep"),
                field("next", "timestamp").about("When the next one is due"),
            ]),
            kind("world", "object").with([
                text("name"),
                flag("active").about("The world the server starts with"),
                flag("generated").about("False until the server first starts with it"),
                flag("nether").about("Only a Minecraft world has one").maybe(),
                flag("end").about("Only a Minecraft world has one").maybe(),
            ]),
            kind("eula", "object").about("The agreement a game's maker requires before its server runs").with([
                text("name"),
                text("holder").about("Who it is with"),
                text("address").about("Where its text is"),
                flag("accepted"),
            ]),
            kind("plugin", "object").with([text("file"), text("name"), text("version")]),
            kind("datapack", "object").with([
                text("name").about("Its file or folder in the world's datapacks folder"),
                text("title").about("Empty for a datapack Paperboard did not install"),
                text("version").about("Empty for a datapack Paperboard did not install"),
            ]),
            kind("modpack", "object").with([text("title"), text("version"), text("minecraft")]),
            kind("player-statistics", "object").with([
                own("player"),
                field("play-time", "duration"),
                number("deaths"),
                number("mob-kills"),
                number("player-kills"),
                number("jumps"),
                number("blocks-mined"),
                number("distance"),
            ]),
            kind("update", "object").about("Whether a newer build of a server's game is out").with([
                text("installed").about("The build the server has; none before its first install").maybe(),
                text("latest").about("The newest build there is"),
                flag("available").about("True when the server has an older build than the newest"),
            ]),
            kind("server", "text")
                .about("One of the panel's game servers")
                .with([
                    text("name").asked(),
                    text("game").about("The game it runs, as Minecraft").asked(),
                    text("status").about("offline, starting, online, stopping or restarting").asked(),
                ])
                .listed(),
        ],
    );
}

/// The servers themselves.
fn servers(all: &mut Offer) {
    let games = games::all().iter().filter(|own| own.runs.is_some()).map(|own| own.id.into()).collect();
    all.add(
        "",
        [
            command("create-server")
                .about("Adds a server for the game. It's set up, with its software and version, in the panel or with its own blocks")
                .with([Field { choices: games, ..text("game") }, text("name").longest(100)])
                .gives("server"),
            command("create-server-from-backup")
                .about("Adds a server with the files and settings of the newest backup of a server, which may have been on another computer")
                .with([text("name").longest(100), text("server").asks()])
                .gives("server"),
            command("rename-server").with([own("server"), text("name").longest(100)]),
            command("remove-server")
                .about("Stops the server and removes it from the panel. Its files and backups are kept. Refused while something is still running on it")
                .with([own("server")]),
            command("start-server").about("Launches the server; done once it is online, and fails when it stops before that").with([own("server")]),
            command("stop-server").about("Saves and stops the server; done once it is offline").with([own("server")]),
            command("restart-server").about("Stops the running server and starts it again").with([own("server")]),
            value("servers", "list<server>").about("Every server in the panel, in the order the panel lists them").changes(),
            value("server", "server").with([own("server")]),
            event("server-started").about("Runs once a server has finished starting").with([own("server").narrows("server")]).tells([own("server")]),
            event("server-stopped").about("Runs when a server's process ends, however it ended").with([own("server").narrows("server")]).tells([own("server")]),
            event("server-crashed").about("Runs when a server stops without being asked to").with([own("server").narrows("server")]).tells([own("server")]),
        ],
    );
}

/// What every server has.
fn server(all: &mut Offer) {
    all.add(
        "server",
        [
            command("start-server").about("Launches the server; done once it is online, and fails when it stops before that"),
            command("stop-server").about("Saves and stops the server; done once it is offline"),
            command("restart-server").about("Stops the running server and starts it again"),
            command("save-world").about("Writes the running world to disk, once the server confirms it"),
            command("run-command").about("Runs a console command on the server").with([text("command")]),
            value("server-status", "text").about("offline, starting, online, stopping or restarting").changes(),
            event("server-started").about("Runs once the server has finished starting"),
            event("server-stopped").about("Runs when the server's process ends, however it ended"),
            event("server-crashed").about("Runs when the server stops without being asked to"),
        ],
    );
    all.add(
        "server",
        [
            command("say").about("Says a message to everyone in the game").with([text("message").longest(500)]),
            event("chat-message").with([own("player").narrows("player"), text("message").narrows("message")]).tells([own("player"), text("message")]),
        ],
    );
    all.add(
        "server",
        [
            command("back-up").about("Backs the server up to where its backups go").with([text("name").maybe().longest(128)]).gives("backup"),
            command("restore-backup")
                .about("Puts the server's files and settings back as they were in one of its backups. A running server is stopped for it")
                .with([own("backup")])
                .gives("backup")
                .dangerous(),
            command("delete-backup")
                .about("Deletes one of the server's backups from where its backups go. It can't be brought back")
                .with([own("backup")])
                .dangerous(),
            command("set-routine-backups")
                .about("Backs the server up every so many hours, keeping the newest few of those; the backups someone makes are never deleted. Its backups need somewhere to go first")
                .with([number("hours").one_of([1, 3, 6, 12, 24, 48, 168]), number("keep").whole().within(1., 100.)])
                .gives("routine-backups"),
            command("stop-routine-backups").about("Stops the server's routine backups. The ones it made are kept"),
            value("backups", "list<backup>").about("The server's backups, newest first"),
            value("routine-backups", "routine-backups")
                .about("How often the server backs itself up, how many of those it keeps, and when the next is due; none while it doesn't")
                .maybe(),
            event("backup-finished")
                .about("Runs once a backup of the server is saved where its backups go: one made with Back Up Now, Back Up the Server or the routine schedule")
                .tells([own("backup")]),
            event("backup-failed")
                .about("Runs when a backup of the server made with Back Up Now, Back Up the Server or the routine schedule could not be made")
                .tells([text("error")]),
        ],
    );
    all.add(
        "server",
        [
            command("set-restart-after-crash").about("Whether the server starts again on its own after it crashes").with([flag("restart")]),
            command("set-daily-restart").about("The hour a running server restarts each day, on the computer's clock. Players are warned before it does").with(
                [text("hour").one_of([
                    "never", "00:00", "01:00", "02:00", "03:00", "04:00", "05:00", "06:00", "07:00", "08:00", "09:00", "10:00", "11:00", "12:00", "13:00",
                    "14:00", "15:00", "16:00", "17:00", "18:00", "19:00", "20:00", "21:00", "22:00", "23:00",
                ])],
            ),
            value("automation", "automation").about("Whether the server restarts after a crash, the hour it restarts each day, and whether it updates itself"),
        ],
    );
    all.add(
        "server",
        [
            command("set-option")
                .about("Changes one of the server's options, as the Options tab does; some apply at once, the rest when the server next starts")
                .with([text("option").asks(), field("value", "any")]),
            value("option", "any").about("What one of the server's options is set to, as the Options tab shows it").with([text("option").asks()]),
        ],
    );
    all.add(
        "server",
        [
            command("write-file")
                .about("Replaces the text of one of the server's text files; the file must already be there")
                .with([text("text"), text("file")]),
            value("files", "list<text>")
                .about("The paths of the files and folders in a folder of the server, folders first; an empty folder name is the server folder")
                .with([text("folder").maybe()]),
            value("file-text", "text").about("The text of one of the server's files, such as server.properties; at most 2 MB").with([text("file")]),
        ],
    );
    all.add(
        "server",
        [
            value("player-count", "number").changes(),
            value("online-players", "list<player>").changes(),
            event("player-joined").with([own("player").narrows("player")]).tells([own("player")]),
            event("player-left").with([own("player").narrows("player")]).tells([own("player")]),
        ],
    );
    all.add(
        "server",
        [
            value("log-files", "list<log-file>").about("The server's log files, newest first"),
            value("log", "text").about("What a log file says: the end of a long one, all of an archived one").with([text("file")]),
            value("console-output", "text")
                .about("The last lines the server's console showed, oldest first")
                .with([number("lines").whole().within(1., 1000.).default(50)]),
        ],
    );
}

fn install_software(game: &str) -> Block {
    let software = games::find(game).and_then(|own| own.runs).into_iter().flat_map(|own| own.software());
    let choices = software.map(|own| own.id.into()).collect();
    let version = text("version").longest(64).follows(&["software"]).any_value();
    command("install-software")
        .about("Installs a server software for a Minecraft version over this one; the server must be stopped")
        .with([Field { choices, ..text("software") }, version])
}

/// What one of Minecraft has.
fn minecraft(all: &mut Offer) {
    all.add(
        "minecraft",
        [
            command("kick-player").about("Disconnects a player from the server, with a reason they see").with([own("player"), text("reason").maybe()]),
            command("ban-player").about("Bans a player from the server, with a reason they see").with([own("player"), text("reason").maybe()]),
            command("pardon-player").with([own("player")]),
            command("kill-player").with([own("player")]),
            command("op-player").with([own("player")]),
            command("deop-player").with([own("player")]),
            command("whitelist-player").with([own("player")]),
            command("unwhitelist-player").with([own("player")]),
            command("delete-player-data")
                .about("Moves a player's inventory, position, advancements and statistics to the trash; they start over on their next join")
                .with([own("player")]),
            value("whitelisted-players", "list<player>"),
            value("operators", "list<player>"),
            value("banned-players", "list<player>"),
            value("player-by-uuid", "player").about("The player a UUID belongs to, from the server's player files").with([text("uuid")]),
            value("player-statistics", "list<player-statistics>").about("Every player's statistics in the active world, as of its last save"),
            value("statistics-of", "player-statistics").about("A player's statistics in the active world, as of its last save").with([own("player")]),
            value("player-head", "image")
                .about("A picture of a player's head, from their skin; none when their skin can't be found")
                .with([own("player")])
                .maybe(),
        ],
    );
    all.add(
        "minecraft",
        [
            command("set-game-rule").about("Sets a game rule now, or for the next start when the server is offline").with([text("rule").asks(), text("value")]),
            value("game-rule", "text").about("A game rule's value, as the running server last reported it").with([text("rule").asks()]),
        ],
    );
    all.add(
        "minecraft",
        [
            command("switch-world").about("Makes a world on this server the one it starts with; the server must be stopped").with([text("world")]),
            command("create-world")
                .about("Makes a new world the one the server starts with; it generates on the next start")
                .with([text("world"), text("seed").maybe()]),
            command("delete-world").about("Moves a world, with its Nether and End, to the trash; the server must be stopped").with([text("world")]),
            command("reset-world").about("Moves the active world to the trash, so the next start generates it fresh"),
            command("export-world")
                .about("Zips a world with its Nether and End, as Worlds' Download does, to hand to another block")
                .with([text("world").asks()])
                .gives("file"),
            command("import-world")
                .about("Adds a world from a zip, as Worlds' Upload does; it's played once Switch World picks it")
                .with([own("file"), text("world").longest(64)]),
            value("worlds", "list<world>"),
            value("active-world", "text").about("The name of the world the server starts with"),
        ],
    );
    all.add(
        "minecraft",
        [
            install_software("minecraft"),
            command("set-server-icon")
                .about("Sets the picture players see beside the server in their server list from a PNG, made 64 by 64 as the game shows it")
                .with([field("icon", "image")]),
            command("remove-server-icon").about("Takes the server's icon away, so players see the game's own"),
            command("accept-eula").about(
                "Agrees to the Minecraft End User License Agreement (https://aka.ms/MinecraftEULA) for this server. Running it is agreeing to Mojang's terms",
            ),
            value("server-icon", "image").about("The picture players see beside the server in their server list; none when it has none").maybe(),
            value("eula", "eula").about("The Minecraft End User License Agreement, and whether it is accepted; the server starts only once it is"),
        ],
    );
    all.add(
        "minecraft",
        [
            command("install-datapack")
                .about("Installs a build of a Modrinth datapack for this server's Minecraft version into the active world, the newest unless one is picked")
                .with([
                    text("datapack").about("Its id or the name in its Modrinth address, such as terralith"),
                    text("version").about("A version Modrinth lists for it on this server; the newest when left out").maybe().follows(&["datapack"]),
                ])
                .gives("datapack"),
            command("remove-datapack")
                .about("Moves a datapack out of the active world into the trash")
                .with([text("datapack").about("Its name, as Datapacks lists it")]),
            command("upload-datapack").about("Adds a datapack from its zip file to the active world, as the Datapacks tab's Upload does").with([own("file")]),
            value("datapacks", "list<datapack>").about("The datapacks in the active world"),
        ],
    );
    all.add(
        "minecraft",
        [
            command("set-resource-pack")
                .about("Offers players a build of a Modrinth resource pack for this server's Minecraft version when they join, the newest unless one is picked, in place of the one it offered")
                .with([text("pack").about("Its id or the name in its Modrinth address"), text("version").about("A version Modrinth lists for it on this server; the newest when left out").maybe().follows(&["pack"])]),
            command("set-resource-pack-address")
                .about("Offers players the resource pack at an address when they join, in place of the one it offered")
                .with([field("address", "url")]),
            command("remove-resource-pack").about("Stops offering players a resource pack when they join"),
            value("resource-pack", "url")
                .about("The address of the resource pack players are offered when they join; none when it offers none")
                .maybe(),
        ],
    );
    all.add(
        "plugins",
        [
            command("install-plugin")
                .about("Installs a build of a Modrinth plugin or mod for this server's software and Minecraft version, the newest unless one is picked; it loads when the server next starts")
                .with([text("plugin").about("Its id or the name in its Modrinth address, such as essentialsx"), text("version").about("A version Modrinth lists for it on this server; the newest when left out").maybe().follows(&["plugin"])])
                .gives("plugin"),
            command("delete-plugin").about("Moves a plugin's file to the trash").with([text("file")]),
            command("uninstall-plugins").about("Moves every plugin and mod to the trash, and gives how many went").gives("number"),
            command("upload-plugin")
                .about("Adds a plugin or mod from its jar file, as the Plugins tab's Upload does; it loads when the server next starts")
                .with([own("file")]),
            value("plugins", "list<plugin>"),
        ],
    );
    all.add(
        "modpacks",
        [
            command("install-modpack")
                .about("Installs a Modrinth modpack in place of the server's mods, while the server is stopped; with no version, its newest")
                .with([
                    text("modpack").about("Its id or the name in its Modrinth address"),
                    text("version").about("A version Modrinth lists for it on this server; the newest when left out").maybe().follows(&["modpack"]),
                ]),
            command("remove-modpack").about("Moves the modpack's files to the trash, keeping the server software, while the server is stopped"),
            command("upload-modpack")
                .about("Installs a modpack from its .mrpack file in place of the server's mods, as the Modpack tab's Upload does, while the server is stopped")
                .with([own("file")]),
            value("modpack", "modpack").about("The modpack the server runs; none when it runs none").maybe(),
        ],
    );
    let place = [number("x").whole(), number("z").whole(), text("dimension").one_of(["overworld", "the_nether", "the_end"]).default("overworld")];
    all.add(
        "map",
        [value("map-picture", "image")
            .about("A picture of the active world from above, the 512 by 512 blocks around a spot, as the Map tab draws it; none where nobody has been")
            .with(place)
            .maybe()],
    );
    let setting = || [text("setting").asks(), text("value").follows(&["setting"]).any_value()];
    all.add(
        "loader",
        [
            command("set-loader-setting")
                .about("Changes one of the server's loader settings, as the Loader tab does; it applies when the server next starts")
                .with(setting()),
            value("loader-setting", "text").about("What one of the server's loader settings is, as the Loader tab shows it").with([text("setting").asks()]),
        ],
    );
    all.add(
        "crossplay",
        [
            command("set-crossplay-setting")
                .about("Changes one of the server's crossplay settings, as the Crossplay tab does; it applies when the server next starts")
                .with(setting()),
            command("set-crossplay")
                .about("Turns crossplay on, installing Geyser and Floodgate, or off, moving them to the trash, as the Crossplay tab does; it applies when the server next starts")
                .with([flag("on")]),
            value("crossplay-setting", "text")
                .about("What one of the server's crossplay settings is, as the Crossplay tab shows it")
                .with([text("setting").asks()]),
            value("crossplay", "boolean").about("Whether Bedrock players can join, as the Crossplay tab's switch shows it"),
        ],
    );
}

/// What several games have in the same way.
fn alike(all: &mut Offer) {
    all.add("kicks", [command("kick-player").about("Disconnects a player from the server").with([own("player")])]);
    all.add(
        "roster",
        [
            command("ban-player").about("Bans a player from the server, and disconnects them if they're on it").with([own("player")]),
            command("unban-player").about("Lets a banned player join again").with([own("player")]),
            value("banned-players", "list<player>").about("The players banned from the server, as the Players tab lists them"),
        ],
    );
    all.add(
        "saves",
        [
            command("switch-world").about("Makes a world on this server the one it starts with; the server must be stopped").with([text("world").asks()]),
            command("delete-world").about("Moves a world to the trash; the server must be stopped").with([text("world").asks()]),
            command("import-world")
                .about("Adds a world from its file, as Worlds uploads one; without a name it's named as the world names itself")
                .with([own("file"), text("world").longest(64).maybe()]),
            value("worlds", "list<world>"),
            value("active-world", "text").about("The name of the world the server starts with; none before it has one").maybe(),
            value("world-file", "file").about("A world's file, as Worlds downloads it").with([text("world").asks()]),
        ],
    );
    let map = || text("map").asks().any_value();
    all.add(
        "levels",
        [
            value("maps", "list<text>").about("The maps the server can play: the ones installed, and the Steam Workshop maps added to it"),
            value("current-map", "text").about("The map the running server plays now"),
            value("map-picture", "image").about("A map's picture, as the Overview shows it; none for a map the game has no picture of").with([map()]).maybe(),
            command("change-map").about("Changes the map the server plays, at once on a running server, and makes it the one it starts on").with([map()]),
        ],
    );
    all.add(
        "cycles",
        [
            value("map-rotation", "list<text>").about("The maps the server plays through in order, then starts over, as the Maps tab lists them"),
            value("workshop-maps", "list<text>").about("The Steam Workshop maps added to the server, by the names the server plays them by"),
            command("set-map-rotation")
                .about("Makes these maps the ones the server plays through, in order, as the Maps tab does; a running server takes them at its next map")
                .with([field("maps", "list<text>")]),
            command("reset-map-rotation").about("Hands the rotation back to the game's own map cycle, as the Maps tab's reset does"),
            command("add-workshop-map")
                .about("Adds a Steam Workshop map, as the Maps tab does, so the server can change to it and cycle through it; gives the map's name")
                .with([text("item").about("Its Steam Workshop id or link").asks().any_value()])
                .gives("text"),
            command("remove-workshop-map")
                .about("Takes a Steam Workshop map off the server, as the Maps tab does; refused while the server starts on it, cycles through it or plays it")
                .with([text("map").asks()]),
        ],
    );
    all.add(
        "updates",
        [
            command("update-server").about(
                "Installs the newest build of the game, as the Updates tab does, or its first one on a server made from Blocks; the server must be stopped",
            ),
            value("update", "update").about("The build the server has, the newest one, and whether it's behind"),
        ],
    );
    all.add(
        "updates",
        [command("set-automatic-updates")
            .about(
                "Whether the server installs a newer build before each start, restarting a running server for one. Only for games that can update themselves",
            )
            .with([flag("update")])],
    );
}

/// What blocks call an option, such as `space-age`.
pub fn key_of(option: &str) -> String {
    option.chars().flat_map(|own| own.is_ascii_uppercase().then_some('-').into_iter().chain([own.to_ascii_lowercase()])).collect()
}

/// What `create-world` asks of a game, which is what its page of a new world does.
fn new_world(game: &str) -> Vec<Field> {
    let Some(runs) = games::find(game).and_then(|own| own.runs) else { return Vec::new() };
    let Some(worlds) = runs.worlds() else { return Vec::new() };
    let say = |id: &str, part: &str| games::words("en", "options", game, &format!("{id}.{part}"), &[]);
    let one = |own: Setting| {
        let key = key_of(own.id);
        let field = match own.kind {
            Kind::Switch { usual } => flag(&key).default(usual),
            Kind::Number { least, most, usual } => number(&key).whole().within(least as f64, most as f64).default(usual),
            Kind::Decimal { least, most, usual } | Kind::Slider { least, most, usual, .. } => number(&key).within(least, most).default(usual),
            Kind::Pick { of, usual } => text(&key).one_of(of.iter().copied()).default(usual),
            Kind::Text { optional, longest, usual } => {
                Field { maybe: optional, ..text(&key).longest(longest).default(if optional { Value::Null } else { usual.into() }) }
            }
            Kind::Secret { .. } | Kind::Message => return None,
        };
        Some(field.about(say(own.id, "about").or_else(|| say(own.id, "name"))?))
    };
    let own = runs.fields("", "").into_iter().filter(|own| own.page == Page::NewWorld && own.id != worlds.option()).filter_map(one);
    [text("world").longest(64)].into_iter().chain(own).collect()
}

fn factorio(all: &mut Offer) {
    all.add(
        "factorio",
        [
            command("make-admin").about("Makes a player an admin: they can kick, ban and run the server's commands").with([own("player")]),
            command("remove-admin").about("Takes a player's admin rights away").with([own("player")]),
            command("whitelist-player").about("Adds a player to the whitelist, which decides who joins while Whitelist is on in Options").with([own("player")]),
            command("unwhitelist-player").about("Takes a player off the whitelist").with([own("player")]),
            value("admins", "list<player>").about("The players on Factorio's admin list"),
            value("whitelisted-players", "list<player>").about("The players on Factorio's whitelist"),
        ],
    );
    all.add( "factorio", [command("create-world").about("Makes a new world the one the server starts with, with the settings New World asks for; it's generated now, which takes a while. The server must be stopped").with(new_world("factorio"))]);
}

fn terraria(all: &mut Offer) {
    all.add("terraria", [install_software("terraria")]);
    all.add( "terraria", [command("create-world").about("Makes a new world the one the server starts with, with the settings New World asks for; it generates on the next start. The server must be stopped").with(new_world("terraria"))]);
    all.add( "terraria", [command("set-message-of-the-day").about("The message players see when they join, as the Overview sets it: a running server takes it at once, except an empty one, which waits for the next start").with([text("message").maybe()])]);
    all.add(
        "mods",
        [
            command("install-mod")
                .about("Installs a Steam Workshop mod and the mods it needs, as Mods does; a running server takes it at its next start")
                .with([text("mod").about("Its Steam Workshop id").any_value()]),
            command("update-mods")
                .about("Downloads the newest upload of every Steam Workshop mod, as Mods does; a running server takes it at its next start")
                .gives("list<text>"),
            command("remove-mod")
                .about("Uninstalls a mod, unless another mod needs it; a running server takes it at its next start")
                .with([text("mod").about("Its file in Mods")]),
            command("add-mod-file")
                .about("Adds a .tmod file, as uploading one in Mods does; a running server takes it at its next start")
                .with([own("file")])
                .gives("list<text>"),
            value("mods", "list<text>").about("The files of the mods the server has, as Mods lists them"),
        ],
    );
}

fn valheim(all: &mut Offer) {
    all.add(
        "valheim",
        [
            command("make-admin").about("Lets a player use Valheim's admin console: kick, ban and the rest").with([own("player")]),
            command("remove-admin").about("Takes a player's admin console away").with([own("player")]),
            command("permit-player").about("Adds a player to the permitted list. Once the list has anyone on it, only they can join").with([own("player")]),
            command("unpermit-player").about("Takes a player off the permitted list; with nobody left on it, anyone can join").with([own("player")]),
            value("admins", "list<player>").about("The players on Valheim's admin list"),
            value("permitted-players", "list<player>").about("The players on Valheim's permitted list; when it has anyone, only they can join"),
        ],
    );
    all.add( "valheim", [value("join-code", "text").about("The code players join the running server with, while crossplay is on; none while it's offline, before Valheim gives it one, or with crossplay off").maybe()]);
}

fn palworld(all: &mut Offer) {
    all.add("palworld", [value("server-fps", "number").about("The frames a second the running server simulates, on average, as the Overview shows them")]);
    all.add("palworld", [value("in-game-days", "number").about("How many days have passed in the running server's world")]);
}

fn rust(all: &mut Offer) {
    all.add(
        "rust",
        [
            value("server-fps", "number").about("The frames a second the running server simulates, as the Overview shows them"),
            value("entities", "number").about("How many entities the running server's world holds, as the Overview counts them"),
        ],
    );
    let learned = flag("blueprints");
    all.add(
        "rust",
        [
            command("draw-map").about("Has the running server draw its map from above, as the Map tab does, and gives the picture").gives("image"),
            command("wipe-map")
                .about("Moves the map, and the blueprints if chosen, to the trash and picks a new seed, as Wipe does, so the next start makes a fresh map; the server must be stopped")
                .with([learned]),
            value("map-size", "number").about("The size of the map the server plays, in metres; the Map size option sets it"),
            value("map-seed", "number").about("The number the server makes its map from; the Map seed option sets it"),
            value("map-picture", "image").about("The map from above, as the Map tab shows it; none until the server has drawn it").maybe(),
        ],
    );
}

fn source(all: &mut Offer) {
    all.add(
        "source",
        [value("bots", "number").about("How many bots are on the running server, as the Overview counts them; the Bots option sets how many it fills up to")],
    );
    all.add(
        "sourcemod",
        [
            value("admins", "list<text>").about("SourceMod's admins, by name where the server has seen them and by Steam id otherwise"),
            command("make-admin").about("Makes a player a SourceMod admin with every right, as the Players tab does").with([own("player")]),
            command("remove-admin").about("Takes a player's SourceMod admin rights away").with([own("player")]),
        ],
    );
    let (plugin, on) = (|| text("plugin").asks(), || flag("on"));
    all.add(
        "sourcemod",
        [
            value("sourcemod", "boolean").about("Whether SourceMod loads when the server next starts"),
            value("plugins", "list<text>")
                .about("The files of SourceMod's plugins, on or off, as Mods lists them; none while SourceMod's files are missing"),
            command("set-sourcemod")
                .about("Turns SourceMod on, downloading it the first time, or off, as Mods does; a running server takes it at its next start")
                .with([on()]),
            command("set-plugin")
                .about("Turns a SourceMod plugin on or off, as Mods does; a running server with SourceMod loaded takes it at once")
                .with([plugin(), on()]),
            command("remove-plugin")
                .about("Deletes a plugin that was added to SourceMod; one SourceMod comes with can only be turned off. A running server with SourceMod loaded takes it at once")
                .with([plugin()]),
            command("add-plugin-file")
                .about("Adds a compiled SourceMod plugin (.smx), as uploading one in Mods does; SourceMod must be on. A running server with SourceMod loaded takes it at once")
                .with([own("file")])
                .gives("list<text>"),
        ],
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_block_is_whole() {
        let of = |game: &str, id: &str, software: &str| {
            let choice = crate::words::Choice { software: software.into(), ..Default::default() };
            Server { id: id.into(), name: id.into(), game: game.into(), is_set_up: true, choice, ..Default::default() }
        };
        let server = |id: &str, software: &str| of("minecraft", id, software);
        let all = projects(&[server("a", "paper"), server("b", "vanilla"), server("c", "fabric"), of("terraria", "d", "tmodloader")]);
        let sets: Vec<Vec<&str>> = all.iter().map(|own| own.sets[2..].iter().map(String::as_str).collect()).collect();
        assert_eq!(sets, [vec!["plugins", "loader", "crossplay"], vec![], vec!["plugins", "modpacks", "crossplay"], vec!["mods", "kicks", "roster", "saves"]]);
        assert_eq!(offer(&all, "en").mistakes(), Vec::<String>::new());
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
