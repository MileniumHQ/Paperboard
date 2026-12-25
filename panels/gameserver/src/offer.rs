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
    let one = |own: &Server| Project { id: own.id.clone(), name: own.name.clone(), icon: "dns".into(), sets: sets(own), ..Default::default() };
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
    factorio(&mut all, lang);
    terraria(&mut all, lang);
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
        "",
        "",
        [
            kind("player", "text").icon("person").with([flag("online").in_project()]).listed(),
            kind("backup", "object").icon("backup").with([text("id"), text("name").maybe(), field("created", "timestamp"), number("size")]),
            kind("log-file", "object").icon("description").with([text("name"), number("size"), field("modified", "timestamp")]),
            kind("automation", "object").icon("autorenew").with([
                flag("restart-after-crash"),
                text("daily-restart").maybe(),
                flag("automatic-updates"),
                text("time-zone"),
            ]),
            kind("routine-backups", "object").icon("event_repeat").with([number("every-hours"), number("keep"), field("next", "timestamp")]),
            kind("world", "object").icon("public").with([text("name"), flag("active"), flag("generated"), flag("nether").maybe(), flag("end").maybe()]),
            kind("eula", "object").icon("gavel").with([text("name"), text("holder"), text("address"), flag("accepted")]),
            kind("plugin", "object").icon("extension").with([text("file"), text("name"), text("version")]),
            kind("datapack", "object").icon("deployed_code").with([text("name"), text("title"), text("version")]),
            kind("modpack", "object").icon("package_2").with([text("title"), text("version"), text("minecraft")]),
            kind("player-statistics", "object").icon("leaderboard").with([
                own("player"),
                field("play-time", "duration"),
                number("deaths"),
                number("mob-kills"),
                number("player-kills"),
                number("jumps"),
                number("blocks-mined"),
                number("distance"),
            ]),
            kind("update", "object").icon("update").with([text("installed").maybe(), text("latest"), flag("available")]),
            kind("server", "text").icon("dns").with([text("name").asked(), text("game").asked(), text("status").asked()]).listed(),
        ],
    );
}

/// The servers themselves.
fn servers(all: &mut Offer) {
    let games = games::all().iter().filter(|own| own.runs.is_some()).map(|own| Choice { label: own.name.into(), value: own.id.into() }).collect();
    all.add(
        "servers",
        "storage",
        "",
        [
            command("create-server").icon("add").with([Field { choices: games, ..text("game") }, text("name").longest(100)]).gives("server"),
            command("create-server-from-backup").icon("settings_backup_restore").with([text("name").longest(100), text("server").asks()]).gives("server"),
            command("rename-server").icon("edit").with([own("server"), text("name").longest(100)]),
            command("remove-server").icon("delete").with([own("server")]),
            command("start-server").icon("power").with([own("server")]),
            command("stop-server").icon("stop").with([own("server")]),
            command("restart-server").icon("restart_alt").with([own("server")]),
            value("servers", "list<server>").icon("dns").changes(),
            value("server", "server").icon("dns").with([own("server")]),
            event("server-started").icon("play_arrow").with([own("server").narrows("server")]).tells([own("server")]),
            event("server-stopped").icon("stop").with([own("server").narrows("server")]).tells([own("server")]),
            event("server-crashed").icon("error").with([own("server").narrows("server")]).tells([own("server")]),
        ],
    );
}

/// What every server has.
fn server(all: &mut Offer) {
    all.add(
        "server",
        "dns",
        "server",
        [
            command("start-server").icon("power"),
            command("stop-server").icon("stop"),
            command("restart-server").icon("restart_alt"),
            command("save-world").icon("save"),
            command("run-command").icon("terminal").with([text("command")]),
            value("server-status", "text").icon("dns").changes(),
            event("server-started").icon("play_arrow"),
            event("server-stopped").icon("stop"),
            event("server-crashed").icon("error"),
        ],
    );
    all.add(
        "chat",
        "chat",
        "server",
        [
            command("say").icon("chat").with([text("message").longest(500)]),
            event("chat-message")
                .icon("chat")
                .with([own("player").narrows("player"), text("message").narrows("message")])
                .tells([own("player"), text("message")]),
        ],
    );
    all.add(
        "backups",
        "backup",
        "server",
        [
            command("back-up").icon("backup").with([text("name").maybe().longest(128)]).gives("backup"),
            command("restore-backup").icon("settings_backup_restore").with([own("backup")]).gives("backup").dangerous(),
            command("delete-backup").icon("delete").with([own("backup")]).dangerous(),
            command("set-routine-backups")
                .icon("event_repeat")
                .with([number("hours").one_of([1, 3, 6, 12, 24, 48, 168]), number("keep").whole().within(1., 100.)])
                .gives("routine-backups"),
            command("stop-routine-backups").icon("event_busy"),
            value("backups", "list<backup>").icon("backup"),
            value("routine-backups", "routine-backups").icon("event_repeat").maybe(),
            event("backup-finished").icon("backup").tells([own("backup")]),
            event("backup-failed").icon("error").tells([text("error")]),
        ],
    );
    all.add(
        "automation",
        "autorenew",
        "server",
        [
            command("set-restart-after-crash").icon("restart_alt").with([flag("restart").one_of([true, false])]),
            command("set-daily-restart").icon("schedule").with([text("hour").one_of([
                "never", "00:00", "01:00", "02:00", "03:00", "04:00", "05:00", "06:00", "07:00", "08:00", "09:00", "10:00", "11:00", "12:00", "13:00", "14:00",
                "15:00", "16:00", "17:00", "18:00", "19:00", "20:00", "21:00", "22:00", "23:00",
            ])]),
            value("automation", "automation").icon("autorenew"),
        ],
    );
    all.add(
        "options",
        "tune",
        "server",
        [
            command("set-option").icon("tune").with([text("option").asks(), field("value", "any")]),
            value("option", "any").icon("tune").with([text("option").asks()]),
        ],
    );
    all.add(
        "files",
        "folder",
        "server",
        [
            command("write-file").icon("save").with([text("text"), text("file")]),
            value("files", "list<text>").icon("folder").with([text("folder").maybe()]),
            value("file-text", "text").icon("draft").with([text("file")]),
        ],
    );
    all.add(
        "players",
        "group",
        "server",
        [
            value("player-count", "number").icon("tag").changes(),
            value("online-players", "list<player>").icon("group").changes(),
            event("player-joined").icon("person_add").with([own("player").narrows("player")]).tells([own("player")]),
            event("player-left").icon("logout").with([own("player").narrows("player")]).tells([own("player")]),
        ],
    );
    all.add(
        "logs",
        "receipt_long",
        "server",
        [
            value("log-files", "list<log-file>").icon("description"),
            value("log", "text").icon("article").with([text("file")]),
            value("console-output", "text").icon("terminal").with([number("lines").whole().within(1., 1000.).default(50)]),
        ],
    );
}

fn install_software(game: &str) -> Block {
    let software = games::find(game).and_then(|own| own.runs).into_iter().flat_map(|own| own.software());
    let choices = software.map(|own| Choice { label: own.name.into(), value: own.id.into() }).collect();
    let version = text("version").longest(64).follows(&["software"]).any_value();
    command("install-software").icon("deployed_code").with([Field { choices, ..text("software") }, version])
}

/// What one of Minecraft has.
fn minecraft(all: &mut Offer) {
    all.add(
        "players",
        "group",
        "minecraft",
        [
            command("kick-player").icon("person_remove").with([own("player"), text("reason").maybe()]),
            command("ban-player").icon("gavel").with([own("player"), text("reason").maybe()]),
            command("pardon-player").icon("undo").with([own("player")]),
            command("kill-player").icon("heart_broken").with([own("player")]),
            command("op-player").icon("shield").with([own("player")]),
            command("deop-player").icon("shield_person").with([own("player")]),
            command("whitelist-player").icon("verified_user").with([own("player")]),
            command("unwhitelist-player").icon("person_off").with([own("player")]),
            command("delete-player-data").icon("delete").with([own("player")]),
            value("whitelisted-players", "list<player>").icon("verified_user"),
            value("operators", "list<player>").icon("shield"),
            value("banned-players", "list<player>").icon("gavel"),
            value("player-by-uuid", "player").icon("badge").with([text("uuid")]),
            value("player-statistics", "list<player-statistics>").icon("leaderboard"),
            value("statistics-of", "player-statistics").icon("leaderboard").with([own("player")]),
            value("player-head", "image").icon("face").with([own("player")]).maybe(),
        ],
    );
    all.add(
        "game-rules",
        "rule",
        "minecraft",
        [
            command("set-game-rule").icon("list_alt_check").with([text("rule").asks(), text("value")]),
            value("game-rule", "text").icon("list_alt_check").with([text("rule").asks()]),
        ],
    );
    all.add(
        "worlds",
        "public",
        "minecraft",
        [
            command("switch-world").icon("public").with([text("world")]),
            command("create-world").icon("add_location_alt").with([text("world"), text("seed").maybe()]),
            command("delete-world").icon("delete").with([text("world")]),
            command("reset-world").icon("restart_alt"),
            command("export-world").icon("download").with([text("world").asks()]).gives("file"),
            command("import-world").icon("upload").with([own("file"), text("world").longest(64)]),
            value("worlds", "list<world>").icon("public"),
            value("active-world", "text").icon("public"),
        ],
    );
    all.add(
        "server",
        "dns",
        "minecraft",
        [
            install_software("minecraft"),
            command("set-server-icon").icon("image").with([field("icon", "image")]),
            command("remove-server-icon").icon("hide_image"),
            command("accept-eula").icon("gavel"),
            value("server-icon", "image").icon("image").maybe(),
            value("eula", "eula").icon("gavel"),
        ],
    );
    all.add(
        "datapacks",
        "deployed_code",
        "minecraft",
        [
            command("install-datapack").icon("download").with([text("datapack"), text("version").maybe().follows(&["datapack"])]).gives("datapack"),
            command("remove-datapack").icon("delete").with([text("datapack")]),
            command("upload-datapack").icon("upload_file").with([own("file")]),
            value("datapacks", "list<datapack>").icon("deployed_code"),
        ],
    );
    all.add(
        "resource-pack",
        "palette",
        "minecraft",
        [
            command("set-resource-pack").icon("palette").with([text("pack"), text("version").maybe().follows(&["pack"])]),
            command("set-resource-pack-address").icon("link").with([field("address", "url")]),
            command("remove-resource-pack").icon("delete"),
            value("resource-pack", "url").icon("palette").maybe(),
        ],
    );
    all.add(
        "plugins",
        "extension",
        "plugins",
        [
            command("install-plugin").icon("download").with([text("plugin"), text("version").maybe().follows(&["plugin"])]).gives("plugin"),
            command("delete-plugin").icon("delete").with([text("file")]),
            command("uninstall-plugins").icon("delete_sweep").gives("number"),
            command("upload-plugin").icon("upload_file").with([own("file")]),
            value("plugins", "list<plugin>").icon("extension"),
        ],
    );
    all.add(
        "modpack",
        "package_2",
        "modpacks",
        [
            command("install-modpack").icon("package_2").with([text("modpack"), text("version").maybe().follows(&["modpack"])]),
            command("remove-modpack").icon("delete"),
            command("upload-modpack").icon("upload_file").with([own("file")]),
            value("modpack", "modpack").icon("package_2").maybe(),
        ],
    );
    let place = [number("x").whole(), number("z").whole(), text("dimension").one_of(["overworld", "the_nether", "the_end"]).default("overworld")];
    all.add("maps", "map", "map", [value("map-picture", "image").icon("map").with(place).maybe()]);
    let setting = || [text("setting").asks(), text("value").follows(&["setting"]).any_value()];
    all.add(
        "loader",
        "settings_applications",
        "loader",
        [
            command("set-loader-setting").icon("settings_applications").with(setting()),
            value("loader-setting", "text").icon("settings_applications").with([text("setting").asks()]),
        ],
    );
    all.add(
        "crossplay",
        "devices",
        "crossplay",
        [
            command("set-crossplay-setting").icon("devices").with(setting()),
            command("set-crossplay").icon("toggle_on").with([flag("on").one_of([true, false])]),
            value("crossplay-setting", "text").icon("devices").with([text("setting").asks()]),
            value("crossplay", "boolean").icon("devices"),
        ],
    );
}

/// What several games have in the same way.
fn alike(all: &mut Offer) {
    all.add("players", "group", "kicks", [command("kick-player").icon("person_remove").with([own("player")])]);
    all.add(
        "players",
        "group",
        "roster",
        [
            command("ban-player").icon("gavel").with([own("player")]),
            command("unban-player").icon("undo").with([own("player")]),
            value("banned-players", "list<player>").icon("block"),
        ],
    );
    all.add(
        "worlds",
        "public",
        "saves",
        [
            command("switch-world").icon("public").with([text("world").asks()]),
            command("delete-world").icon("delete").with([text("world").asks()]),
            command("import-world").icon("upload").with([own("file"), text("world").longest(64).maybe()]),
            value("worlds", "list<world>").icon("public"),
            value("active-world", "text").icon("public").maybe(),
            value("world-file", "file").icon("download").with([text("world").asks()]),
        ],
    );
    let map = || text("map").asks().any_value();
    all.add(
        "maps",
        "map",
        "levels",
        [
            value("maps", "list<text>").icon("map"),
            value("current-map", "text").icon("map"),
            value("map-picture", "image").icon("image").with([map()]).maybe(),
            command("change-map").icon("map").with([map()]),
        ],
    );
    all.add(
        "maps",
        "map",
        "cycles",
        [
            value("map-rotation", "list<text>").icon("repeat"),
            value("workshop-maps", "list<text>").icon("travel_explore"),
            command("set-map-rotation").icon("repeat").with([field("maps", "list<text>")]),
            command("reset-map-rotation").icon("restart_alt"),
            command("add-workshop-map").icon("add_location_alt").with([text("item").asks().any_value()]).gives("text"),
            command("remove-workshop-map").icon("wrong_location").with([text("map").asks()]),
        ],
    );
    all.add("server", "dns", "updates", [command("update-server").icon("system_update_alt"), value("update", "update").icon("update")]);
    all.add("automation", "autorenew", "updates", [command("set-automatic-updates").icon("update").with([flag("update").one_of([true, false])])]);
}

/// What blocks call an option, such as `space-age`.
pub fn key_of(option: &str) -> String {
    option.chars().flat_map(|own| own.is_ascii_uppercase().then_some('-').into_iter().chain([own.to_ascii_lowercase()])).collect()
}

/// What `create-world` asks of a game, which is what its page of a new world does.
fn new_world(game: &str, lang: &str) -> Vec<Field> {
    let Some(runs) = games::find(game).and_then(|own| own.runs) else { return Vec::new() };
    let Some(worlds) = runs.worlds() else { return Vec::new() };
    let say = |id: &str, part: &str| games::words(lang, "options", game, &format!("{id}.{part}"), &[]);
    let one = |own: Setting| {
        let key = key_of(own.id);
        let field = match own.kind {
            Kind::Switch { usual } => flag(&key).default(usual),
            Kind::Number { least, most, usual } => number(&key).whole().within(least as f64, most as f64).default(usual),
            Kind::Decimal { least, most, usual } | Kind::Slider { least, most, usual, .. } => number(&key).within(least, most).default(usual),
            Kind::Pick { of, usual } => {
                let choice = |id: &&str| Choice { label: say(own.id, id).unwrap_or_else(|| id.to_string()), value: (*id).into() };
                Field { choices: of.iter().map(choice).collect(), ..text(&key).default(usual) }
            }
            Kind::Text { optional, longest, usual } => {
                Field { maybe: optional, ..text(&key).longest(longest).default(if optional { Value::Null } else { usual.into() }) }
            }
            Kind::Secret { .. } | Kind::Message => return None,
        };
        Some(Field { name: say(own.id, "name")?, description: say(own.id, "about").unwrap_or_default(), ..field })
    };
    let own = runs.fields("", "").into_iter().filter(|own| own.page == Page::NewWorld && own.id != worlds.option()).filter_map(one);
    [text("world").longest(64)].into_iter().chain(own).collect()
}

fn factorio(all: &mut Offer, lang: &str) {
    all.add(
        "players",
        "group",
        "factorio",
        [
            command("make-admin").icon("shield_person").with([own("player")]),
            command("remove-admin").icon("remove_moderator").with([own("player")]),
            command("whitelist-player").icon("how_to_reg").with([own("player")]),
            command("unwhitelist-player").icon("person_off").with([own("player")]),
            value("admins", "list<player>").icon("shield_person"),
            value("whitelisted-players", "list<player>").icon("how_to_reg"),
        ],
    );
    all.add("worlds", "public", "factorio", [command("create-world").icon("add_location_alt").with(new_world("factorio", lang))]);
}

fn terraria(all: &mut Offer, lang: &str) {
    all.add("server", "dns", "terraria", [install_software("terraria")]);
    all.add("worlds", "public", "terraria", [command("create-world").icon("add_location_alt").with(new_world("terraria", lang))]);
    all.add("chat", "chat", "terraria", [command("set-message-of-the-day").icon("campaign").with([text("message").maybe()])]);
    all.add(
        "plugins",
        "extension",
        "mods",
        [
            command("install-mod").icon("download").with([text("mod").any_value()]),
            command("update-mods").icon("sync").gives("list<text>"),
            command("remove-mod").icon("delete").with([text("mod")]),
            command("add-mod-file").icon("upload").with([own("file")]).gives("list<text>"),
            value("mods", "list<text>").icon("extension"),
        ],
    );
}

fn valheim(all: &mut Offer) {
    all.add(
        "players",
        "group",
        "valheim",
        [
            command("make-admin").icon("shield_person").with([own("player")]),
            command("remove-admin").icon("remove_moderator").with([own("player")]),
            command("permit-player").icon("how_to_reg").with([own("player")]),
            command("unpermit-player").icon("person_off").with([own("player")]),
            value("admins", "list<player>").icon("shield_person"),
            value("permitted-players", "list<player>").icon("how_to_reg"),
        ],
    );
    all.add("server", "dns", "valheim", [value("join-code", "text").icon("key").maybe()]);
}

fn palworld(all: &mut Offer) {
    all.add("server", "dns", "palworld", [value("server-fps", "number").icon("speed")]);
    all.add("worlds", "public", "palworld", [value("in-game-days", "number").icon("wb_sunny")]);
}

fn rust(all: &mut Offer) {
    all.add("server", "dns", "rust", [value("server-fps", "number").icon("speed"), value("entities", "number").icon("deployed_code")]);
    let learned = flag("blueprints").one_of([true, false]);
    all.add(
        "worlds",
        "public",
        "rust",
        [
            command("draw-map").icon("image").gives("image"),
            command("wipe-map").icon("layers_clear").with([learned]),
            value("map-size", "number").icon("straighten"),
            value("map-seed", "number").icon("tag"),
            value("map-picture", "image").icon("image").maybe(),
        ],
    );
}

fn source(all: &mut Offer) {
    all.add("players", "group", "source", [value("bots", "number").icon("smart_toy")]);
    all.add(
        "players",
        "group",
        "sourcemod",
        [
            value("admins", "list<text>").icon("shield_person"),
            command("make-admin").icon("shield_person").with([own("player")]),
            command("remove-admin").icon("remove_moderator").with([own("player")]),
        ],
    );
    let (plugin, on) = (|| text("plugin").asks(), || flag("on").one_of([true, false]));
    all.add(
        "plugins",
        "extension",
        "sourcemod",
        [
            value("sourcemod", "boolean").icon("extension"),
            value("plugins", "list<text>").icon("extension"),
            command("set-sourcemod").icon("toggle_on").with([on()]),
            command("set-plugin").icon("toggle_on").with([plugin(), on()]),
            command("remove-plugin").icon("delete").with([plugin()]),
            command("add-plugin-file").icon("upload").with([own("file")]).gives("list<text>"),
        ],
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_block_is_whole_in_every_language() {
        let of = |game: &str, id: &str, software: &str| {
            let choice = crate::words::Choice { software: software.into(), ..Default::default() };
            Server { id: id.into(), name: id.into(), game: game.into(), is_set_up: true, choice, ..Default::default() }
        };
        let server = |id: &str, software: &str| of("minecraft", id, software);
        let all = projects(&[server("a", "paper"), server("b", "vanilla"), server("c", "fabric"), of("terraria", "d", "tmodloader")]);
        let sets: Vec<Vec<&str>> = all.iter().map(|own| own.sets[2..].iter().map(String::as_str).collect()).collect();
        assert_eq!(sets, [vec!["plugins", "loader", "crossplay"], vec![], vec!["plugins", "modpacks", "crossplay"], vec!["mods", "kicks", "roster", "saves"]]);
        for lang in ["en", "es-419", "fr-CA"] {
            assert_eq!(offer(&all, lang).mistakes(), Vec::<String>::new(), "{lang}");
        }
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
