//! Who a Minecraft server knows. Its lists are files that it owns while it runs, so they're changed
//! with its commands then, and by hand when it's stopped. An account's ID never changes. Its name
//! can, and the lists keep the one it had when it got on them.
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{Cursor, ErrorKind},
    path::{Component, Path, PathBuf},
    thread::sleep,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, bail};
use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use fetch::Trouble;
use image::{ImageFormat, RgbaImage, imageops};
use md5::{Digest, Md5};
use paper::store;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{
    at, bedrock,
    launch::{numbers, version},
    lists,
    options::SHUT_SINCE,
    output::{self, VITALS, message},
    pumpkin,
    settings::Settings,
};
use crate::{
    WORDS,
    games::{Endpoints, Its, Pending, Players},
    list::new_name,
    words::{Naming, Order, Player, Record, Shut, Who},
};

const WHITELIST: &str = "whitelist.json";
const OPERATORS: &str = "ops.json";
const BANNED: &str = "banned-players.json";
/// The name each account last joined with.
const NAMES: &str = "usercache.json";
/// How many players' records are read.
const MOST: usize = 2000;
/// How many times a list is read that the server is just writing.
const TRIES: usize = 4;
/// The first version where someone is sent away with a reason, the first that kills someone else than whoever says so,
/// and the first that says what's in a player's data.
const TAKES_WHY: [u32; 3] = [1, 3, 0];
const KILLS: [u32; 3] = [1, 8, 0];
const TELLS_DATA: [u32; 3] = [1, 13, 0];

type Entry = Map<String, Value>;

pub struct Minecraft;

/// One of the server's lists. It has none before its first start.
fn list(folder: &Path, file: &str) -> Result<Vec<Entry>> {
    if let Some(old) = lists::old(folder, file) {
        return Ok(super::read(&folder.join(old))?.map(|own| lists::read(&String::from_utf8_lossy(&own))).unwrap_or_default());
    }
    let mut tries = 0;
    loop {
        tries += 1;
        let Some(text) = super::read(&pumpkin::list(folder, file))? else { return Ok(Vec::new()) };
        match serde_json::from_slice(&text) {
            Ok(list) => return Ok(list),
            Err(_) if tries < TRIES => sleep(Duration::from_millis(50)),
            Err(error) => return Err(error).with_context(|| file.to_string()),
        }
    }
}

fn text<'a>(entry: &'a Entry, key: &str) -> &'a str {
    entry.get(key).and_then(Value::as_str).unwrap_or_default().trim()
}

fn id(entry: &Entry) -> Option<String> {
    let id = text(entry, "uuid").to_lowercase();
    is_id(&id).then_some(id)
}

fn is_id(id: &str) -> bool {
    let parts = id.split('-').map(str::len);
    parts.eq([8, 4, 4, 4, 12]) && id.bytes().all(|byte| byte == b'-' || byte.is_ascii_hexdigit())
}

fn dashed(id: &str) -> Option<String> {
    let id = id.to_lowercase();
    if id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    Some([&id[..8], &id[8..12], &id[12..16], &id[16..20], &id[20..]].join("-"))
}

/// What a server that doesn't check accounts takes for a name's ID.
fn made_up(name: &str) -> String {
    let mut sum: [u8; 16] = Md5::digest(format!("OfflinePlayer:{name}")).into();
    sum[6] = sum[6] & 0x0f | 0x30;
    sum[8] = sum[8] & 0x3f | 0x80;
    let hex: String = sum.iter().map(|byte| format!("{byte:02x}")).collect();
    dashed(&hex).expect("a sum is 32 digits")
}

/// Whether an entry is about them.
fn is_of(entry: &Entry, who: &Who) -> bool {
    text(entry, "name").eq_ignore_ascii_case(&who.name) || !who.id.is_empty() && id(entry).is_some_and(|id| id == who.id)
}

/// The world's folder.
pub(super) fn world(folder: &Path) -> Result<PathBuf> {
    let name = Settings::load(folder)?.get("level-name").map(|name| name.trim().to_string());
    let name = PathBuf::from(name.filter(|name| !name.is_empty()).unwrap_or_else(|| "world".into()));
    if !name.components().all(|part| matches!(part, Component::Normal(_) | Component::CurDir)) {
        bail!("{} isn't in the server's folder", name.display());
    }
    Ok(name)
}

fn is_whitelist_on(folder: &Path, version: Option<[u32; 3]>) -> Result<bool> {
    let own = Settings::load(folder)?.get("white-list");
    Ok(own.map_or(version.is_some_and(|version| version >= SHUT_SINCE), |own| own.trim().eq_ignore_ascii_case("true")))
}

/// Whom it turns away because nobody is on its whitelist.
pub fn shut(folder: &Path, version: Option<[u32; 3]>) -> Result<Option<Shut>> {
    if !is_whitelist_on(folder, version)? || !list(folder, WHITELIST)?.is_empty() {
        return Ok(None);
    }
    Ok(Some(if list(folder, OPERATORS)?.is_empty() { Shut::Everyone } else { Shut::AllButOperators }))
}

/// `world/stats/<id>.json`, or since 26.1 `world/players/stats/<id>.json`.
fn records(world: &Path) -> Result<Vec<(String, Record)>> {
    let mut found = Vec::new();
    for folder in [world.join("players/stats"), world.join("stats")] {
        let entries = match fs::read_dir(&folder) {
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            entries => entries.with_context(|| folder.display().to_string())?,
        };
        for entry in entries.take(MOST) {
            let path = entry?.path();
            let id = path.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
            if !is_id(&id) || path.extension().is_none_or(|own| own != "json") {
                continue;
            }
            // One that the server is just writing is there the next time
            match super::read(&path)?.map(|text| serde_json::from_slice::<Value>(&text)) {
                Some(Ok(own)) => found.extend(record(&own).map(|record| (id, record))),
                Some(Err(error)) => eprintln!("{} isn't a record: {error}", path.display()),
                None => {}
            }
        }
        break;
    }
    Ok(found)
}

/// `None` for one from before 1.13, which had other names for all of it.
fn record(own: &Value) -> Option<Record> {
    let own = &own["stats"];
    let done = own["minecraft:custom"].as_object()?;
    let of = |key: &str| done.get(&format!("minecraft:{key}")).and_then(Value::as_u64).unwrap_or_default();
    let mined = own["minecraft:mined"].as_object().map(|mined| mined.values().filter_map(Value::as_u64).sum());
    Some(Record {
        // Its old name was wrong: it always counted twentieths of a second
        played: of("play_time").max(of("play_one_minute")) / 20,
        deaths: of("deaths"),
        mobs: of("mob_kills"),
        players: of("player_kills"),
        mined: mined.unwrap_or_default(),
        jumps: of("jump"),
        distance: done.iter().filter(|(key, _)| key.ends_with("_one_cm")).filter_map(|(_, value)| value.as_u64()).sum::<u64>() / 100,
    })
}

/// Everyone's newest name by their ID. The last file is written at every join.
fn names(folder: &Path) -> Result<HashMap<String, String>> {
    let mut names = HashMap::new();
    for file in [BANNED, WHITELIST, OPERATORS, NAMES] {
        names.extend(list(folder, file)?.iter().filter_map(|own| Some((id(own)?, text(own, "name").to_string()))));
    }
    Ok(names)
}

#[derive(Deserialize)]
struct Account {
    id: String,
    name: String,
}

async fn find(folder: PathBuf, name: String, naming: Option<Naming>, endpoints: Endpoints, lang: String) -> Result<Who> {
    if let Some((id, name)) = names(&folder)?.into_iter().find(|(_, own)| own.eq_ignore_ascii_case(&name)) {
        return Ok(Who { id, name });
    }
    if let Some((naming, gamertag)) = naming.as_ref().and_then(|own| Some((own, own.gamertag(&name)?))) {
        return bedrock::find(&gamertag, naming, &endpoints, &lang).await;
    }
    let checks = Settings::load(&folder)?.get("online-mode").is_none_or(|own| !own.trim().eq_ignore_ascii_case("false"));
    if !checks {
        return Ok(Who { id: made_up(&name), name });
    }
    let missing = || WORDS.get(&lang, "players.noAccount", &[("name", &name)]);
    let host = at(&endpoints, "mojang-accounts")?;
    // Of a name that can't be one, it says so with either
    let account: Account = match fetch::json(&format!("{host}/users/profiles/minecraft/{name}")).await {
        Err(Trouble::Refused { status: 404 | 400, .. }) => bail!(missing()),
        account => account?,
    };
    Ok(Who { id: dashed(&account.id).with_context(missing)?, name: account.name })
}

/// A skin is a picture with the front of the head at (8, 8), and that of what's over it, such as a
/// hat, at (40, 8). In the game the second is a little larger than the first, and so it is here.
fn face(skin: &[u8]) -> Result<Vec<u8>> {
    const SIDE: u32 = 8;
    let skin = image::load_from_memory_with_format(skin, ImageFormat::Png)?.into_rgba8();
    if skin.width() < 64 || skin.height() < 32 {
        bail!("a skin of {}×{}", skin.width(), skin.height());
    }
    let part = |x: u32, dots: u32| imageops::resize(&*imageops::crop_imm(&skin, x, 8, SIDE, SIDE), SIDE * dots, SIDE * dots, imageops::FilterType::Nearest);
    let mut out = part(8, 9);
    let hat = part(40, 9);
    // Old skins are half as high, and have black where nothing is
    if skin.height() >= 64 && hat.pixels().any(|dot| dot.0[3] > 0) {
        out = RgbaImage::new(SIDE * 9, SIDE * 9);
        imageops::overlay(&mut out, &part(8, 8), 4, 4);
        imageops::overlay(&mut out, &hat, 0, 0);
    }
    let mut file = Vec::new();
    out.write_to(&mut Cursor::new(&mut file), ImageFormat::Png)?;
    Ok(file)
}

/// `None` for an account that's gone.
async fn profile(id: &str, endpoints: &Endpoints) -> Result<Option<Value>> {
    let own = fetch::text(&format!("{}/session/minecraft/profile/{}", at(endpoints, "mojang-sessions")?, id.replace('-', ""))).await?;
    Ok(if own.is_empty() { None } else { Some(serde_json::from_str(&own)?) })
}

/// The name of the skin that they chose.
async fn skin(id: &str, endpoints: &Endpoints) -> Result<Option<String>> {
    let Some(own) = profile(id, endpoints).await? else { return Ok(None) };
    let looks = own["properties"].as_array().into_iter().flatten().find(|own| own["name"] == "textures");
    let Some(looks) = looks.and_then(|own| own["value"].as_str()) else { return Ok(None) };
    let looks: Value = serde_json::from_slice(&BASE64.decode(looks)?)?;
    let Some(skin) = looks["textures"]["SKIN"]["url"].as_str() else { return Ok(None) };
    let (_, name) = skin.rsplit_once('/').context("a skin with no name")?;
    if !name.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        bail!("{name} isn't a skin's name");
    }
    Ok(Some(name.into()))
}

async fn look_up_face(id: String, endpoints: Endpoints) -> Result<Option<Vec<u8>>> {
    let skin = match bedrock::xuid(&id) {
        Some(xuid) => bedrock::skin(xuid, &endpoints).await?,
        None => skin(&id, &endpoints).await?,
    };
    let Some(skin) = skin else { return Ok(None) };
    face(&fetch::bytes(&format!("{}/texture/{skin}", at(&endpoints, "minecraft-textures")?)).await?).map(Some)
}

/// Whether it's of an account of Java, and not made up by a server that doesn't check them. Only those have a 4 here.
fn is_java(id: &str) -> bool {
    is_id(id) && id[14..].starts_with('4')
}

impl Players for Minecraft {
    fn is_name(&self, name: &str) -> bool {
        output::name(name).is_some()
    }

    fn is_account(&self, name: &str, naming: Option<&Naming>) -> bool {
        self.is_name(name) && (naming.is_some_and(|own| own.gamertag(name).is_some()) || !name.contains(['.', '+', '-']))
    }

    fn read(&self, folder: &Path, online: &[String], naming: Option<&Naming>) -> Result<Vec<Player>> {
        let names = names(folder)?;
        let mut all: BTreeMap<String, Player> = BTreeMap::new();
        fn of<'a>(all: &'a mut BTreeMap<String, Player>, names: &HashMap<String, String>, id: String, name: &str) -> &'a mut Player {
            let who = Who { name: names.get(&id).cloned().unwrap_or_else(|| name.into()), id };
            all.entry(who.key()).or_insert_with(|| Player { who, ..Default::default() })
        }
        for (file, note) in [
            (WHITELIST, (|own, _| own.whitelisted = true) as fn(&mut Player, &Entry)),
            (OPERATORS, |own, _| own.operator = true),
            (BANNED, |own, entry| own.banned = Some(text(entry, "reason").into())),
        ] {
            for entry in list(folder, file)? {
                // Before 1.7.6 there's only a name
                let id = id(&entry).or_else(|| lists::old(folder, file).map(|_| String::new()));
                if let (Some(id), name) = (id, text(&entry, "name"))
                    && !(id.is_empty() && name.is_empty())
                {
                    note(of(&mut all, &names, id, name), &entry);
                }
            }
        }
        for (id, record) in records(&folder.join(world(folder)?))? {
            let first = id[..8].to_string();
            of(&mut all, &names, id, &first).record = Some(record);
        }
        for name in online {
            // Their record isn't written before they leave
            match names.iter().find(|(_, own)| own.eq_ignore_ascii_case(name)) {
                Some((id, _)) => _ = of(&mut all, &names, id.clone(), name),
                // Lists with only names have them in small letters
                None => of(&mut all, &names, String::new(), name).who.name.clone_from(name),
            }
        }
        for own in all.values_mut() {
            own.crosses = bedrock::xuid(&own.who.id).is_some() || naming.is_some_and(|naming| naming.gamertag(&own.who.name).is_some());
        }
        Ok(all.into_values().collect())
    }

    fn find(&self, folder: PathBuf, name: String, naming: Option<Naming>, endpoints: Endpoints, lang: String) -> Pending<Who> {
        Box::pin(find(folder, name, naming, endpoints, lang))
    }

    fn name(&self, id: &str, naming: Option<&Naming>, endpoints: &Endpoints) -> Option<Pending<Option<String>>> {
        let endpoints = endpoints.clone();
        if let Some(xuid) = bedrock::xuid(id) {
            return Some(Box::pin(bedrock::name(xuid, naming?.clone(), endpoints)));
        }
        let id = is_java(id).then(|| id.to_string())?;
        Some(Box::pin(async move { Ok(profile(&id, &endpoints).await?.and_then(|own| Some(own["name"].as_str()?.into()))) }))
    }

    fn command(&self, &Its { saved, folder, lang, .. }: &Its, order: &Order, naming: Option<&Naming>) -> Result<Option<String>> {
        // At first all that came after it was the name
        let takes_why = self.takes_why(&version(saved));
        let gamertag = |who: &Who| naming.and_then(|own| own.gamertag(&who.name));
        Ok(Some(match order {
            // The game's own command only finds accounts of Java
            Order::Allow { who, on } if let Some(gamertag) = gamertag(who) => {
                let id = if who.id.is_empty() { names(folder)?.into_iter().find(|(_, own)| who.is(own)).map(|(id, _)| id) } else { Some(who.id.clone()) };
                match id.filter(|id| !on && bedrock::xuid(id).is_some()) {
                    Some(id) => format!("fwhitelist remove {id}"),
                    None => {
                        let gamertag = if gamertag.contains(' ') { format!("\"{gamertag}\"") } else { gamertag };
                        format!("fwhitelist {} {gamertag}", if *on { "add" } else { "remove" })
                    }
                }
            }
            // Of those of Bedrock, it only finds who was there before
            Order::Operator { who, on } if gamertag(who).is_some() && !list(folder, NAMES)?.iter().any(|own| who.is(text(own, "name"))) => {
                bail!(WORDS.get(lang, if *on { "players.notJoinedMakeOperator" } else { "players.notJoinedTakeOperator" }, &[("name", &who.name)]))
            }
            Order::Whitelist(on) => format!("whitelist {}", if *on { "on" } else { "off" }),
            Order::Allow { who, on } => format!("whitelist {} {}", if *on { "add" } else { "remove" }, who.name),
            Order::Operator { who, on } => format!("{} {}", if *on { "op" } else { "deop" }, who.name),
            Order::Kick { who, .. } if !takes_why => format!("kick {}", who.name),
            Order::Ban { who, .. } if !takes_why => format!("ban {}", who.name),
            Order::Kick { who, why } => format!("kick {} {why}", who.name).trim_end().into(),
            Order::Ban { who, why } => format!("ban {} {why}", who.name).trim_end().into(),
            Order::Pardon(who) => format!("pardon {}", who.name),
            Order::Kill(who) => format!("kill {}", who.name),
            Order::Forget(who) => format!("kick {}", who.name),
        }))
    }

    fn answer(&self, order: &Order, line: &str) -> Option<Result<(), String>> {
        let line = message(line);
        let is = |before: &str, who: &Who, after: &str| {
            let rest = line.strip_prefix(before).and_then(|rest| Some((rest.get(..who.name.len())?, rest.get(who.name.len()..)?)));
            rest.is_some_and(|(name, rest)| who.is(name) && rest.starts_with(after))
        };
        // The second of each is what 1.3 to 1.12 say, and the last what came before
        let done = match order {
            Order::Whitelist(true) => {
                line.starts_with("Whitelist is now turned on") || line.starts_with("Turned on the whitelist") || line.starts_with("Turned on white-listing")
            }
            Order::Whitelist(false) => {
                line.starts_with("Whitelist is now turned off") || line.starts_with("Turned off the whitelist") || line.starts_with("Turned off white-listing")
            }
            Order::Allow { who, on: true } => is("Added ", who, " to the whitelist") || is("Added ", who, " to white-list"),
            Order::Allow { who, on: false } => is("Removed ", who, " from the whitelist") || is("Removed ", who, " from white-list"),
            Order::Operator { who, on: true } => is("Made ", who, " a server operator") || is("Opped ", who, "") || is("Opping ", who, ""),
            Order::Operator { who, on: false } => is("Made ", who, " no longer a server operator") || is("De-opped ", who, "") || is("De-opping ", who, ""),
            Order::Kick { who, .. } => is("Kicked ", who, "") || is("Kicking ", who, ""),
            Order::Ban { who, .. } => is("Banned ", who, "") || is("Banned player ", who, "") || is("Banning ", who, ""),
            Order::Pardon(who) => is("Unbanned ", who, "") || is("Unbanned player ", who, "") || is("Pardoning ", who, "") || is("Pardoned ", who, ""),
            Order::Kill(who) => is("Killed ", who, ""),
            Order::Forget(_) => false,
        };
        // It was that way already
        if done
            || line.starts_with("Nothing changed")
            || line.starts_with("Nothing has changed")
            || line.starts_with("Whitelist is already")
            || line.starts_with("Player is ")
        {
            return Some(Ok(()));
        }
        let refused = [
            "That player does not exist",
            "Unknown player",
            "No player was found",
            "No entity was found",
            "That player cannot be found",
            "Can't find user ",
            "The entity UUID provided is",
            "You must specify which player",
            "Unknown command",
            "Unknown console command",
            "Could not ",
            // Floodgate's
            "The given username",
            "The Global API is",
            "We were unable to find",
            "An unexpected error happened",
        ];
        // "Ash not found."
        let is_missing = matches!(order, Order::Kick { who, .. } if is("", who, " not found"));
        (is_missing || refused.iter().any(|own| line.starts_with(own))).then(|| Err(line.into()))
    }

    fn is_so(&self, folder: &Path, order: &Order) -> Result<bool> {
        let listed = |file: &str, who: &Who| Ok::<_, anyhow::Error>(list(folder, file)?.iter().any(|own| is_of(own, who)));
        Ok(match order {
            Order::Whitelist(on) => is_whitelist_on(folder, None)? == *on,
            Order::Allow { who, on } => listed(WHITELIST, who)? == *on,
            Order::Operator { who, on } => listed(OPERATORS, who)? == *on,
            Order::Ban { who, .. } => listed(BANNED, who)?,
            Order::Pardon(who) => !listed(BANNED, who)?,
            Order::Kick { .. } | Order::Kill(_) | Order::Forget(_) => false,
        })
    }

    fn apply(&self, folder: &Path, order: &Order, _lang: &str) -> Result<()> {
        let set = |file: &str, who: &Who, more: Option<Value>| {
            let mut all = list(folder, file)?;
            all.retain(|own| !is_of(own, who));
            if let Some(Value::Object(more)) = more {
                all.push(Entry::from_iter([("uuid".into(), json!(who.id)), ("name".into(), json!(who.name))].into_iter().chain(more)));
            }
            if let Some(old) = lists::old(folder, file) {
                return lists::save(folder, old, &all);
            }
            // Only this one is picky about what's in it
            if file == BANNED && pumpkin::is_here(folder) {
                pumpkin::date_bans(&mut all, true);
            }
            store::save(&pumpkin::list(folder, file), &all).with_context(|| file.to_string())
        };
        match order {
            Order::Whitelist(on) => {
                let mut own = Settings::load(folder)?;
                own.set("white-list", if *on { "true" } else { "false" });
                own.save()
            }
            Order::Allow { who, on } => set(WHITELIST, who, on.then(|| json!({}))),
            Order::Operator { who, on } => {
                // What `op` gives
                let level = Settings::load(folder)?.get("op-permission-level");
                let level = level.and_then(|level| level.trim().parse().ok()).filter(|level| (1..=4).contains(level)).unwrap_or(4);
                set(OPERATORS, who, on.then(|| json!({"level": level, "bypassesPlayerLimit": false})))
            }
            Order::Ban { who, why } => {
                let why = if why.is_empty() { "Banned by an operator." } else { why };
                set(BANNED, who, Some(json!({"source": "Server", "expires": "forever", "reason": why})))
            }
            Order::Pardon(who) => set(BANNED, who, None),
            Order::Forget(who) => forget(folder, who),
            Order::Kick { .. } | Order::Kill(_) => Ok(()),
        }
    }

    fn takes_why(&self, version: &str) -> bool {
        numbers(version).is_none_or(|own| own >= TAKES_WHY)
    }

    fn kills(&self, version: &str) -> bool {
        numbers(version).is_none_or(|own| own >= KILLS)
    }

    fn ask(&self, version: &str, name: &str) -> Vec<String> {
        if numbers(version).is_some_and(|own| own < TELLS_DATA) {
            return Vec::new();
        }
        VITALS.iter().map(|(_, path, scale)| format!("data get entity {name} {path} {scale}")).collect()
    }

    fn face(&self, id: &str, endpoints: &Endpoints) -> Option<Pending<Option<Vec<u8>>>> {
        (is_java(id) || bedrock::xuid(id).is_some()).then(|| Box::pin(look_up_face(id.into(), endpoints.clone())) as _)
    }
}

/// Moves what the world has of them into a trash folder of its own, where v0.5 has them too.
fn forget(folder: &Path, who: &Who) -> Result<()> {
    let old = lists::old(folder, WHITELIST).is_some();
    if !old && !is_id(&who.id) {
        bail!("no ID for {}", who.name);
    }
    let (world, id) = (world(folder)?, &who.id);
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let trash = folder.join(format!(".trash-{now}-{}", new_name()));
    // Before 1.7.6 it goes by the name, which only whoever joined it has right
    let named = match fs::read_dir(folder.join(world.join("players"))) {
        Ok(all) if old => all
            .filter_map(|own| own.ok()?.file_name().into_string().ok())
            .filter(|own| own.strip_suffix(".dat").is_some_and(|own| who.is(own)))
            .map(|own| format!("players/{own}"))
            .collect(),
        Err(error) if old && error.kind() != ErrorKind::NotFound => return Err(error.into()),
        _ => Vec::new(),
    };
    for file in named
        .iter()
        .map(String::as_str)
        .chain(["players/data/ID.dat", "players/data/ID.dat_old", "playerdata/ID.dat", "playerdata/ID.dat_old"])
        .chain(["players/advancements/ID.json", "advancements/ID.json", "players/stats/ID.json", "stats/ID.json"])
    {
        let file = world.join(file.replace("ID", id));
        if !folder.join(&file).try_exists()? {
            continue;
        }
        let to = trash.join(&file);
        fs::create_dir_all(to.parent().unwrap_or(&trash)).and_then(|()| fs::rename(folder.join(&file), &to)).with_context(|| file.display().to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn players_of_a_server_with_only_names_are_kept_by_those() {
        let folder = tempfile::tempdir().unwrap();
        let folder = folder.path();
        lists::settle(folder, folder, "1.5.2").unwrap();
        let who = |name: &str| Who { id: String::new(), name: name.into() };
        let all = || Minecraft.read(folder, &["Ash".into()], None).unwrap();
        for order in
            [Order::Allow { who: who("Ash"), on: true }, Order::Operator { who: who("ash"), on: true }, Order::Ban { who: who("Bee"), why: "Rude".into() }]
        {
            assert!(!Minecraft.is_so(folder, &order).unwrap());
            Minecraft.apply(folder, &order, "en").unwrap();
            assert!(Minecraft.is_so(folder, &order).unwrap());
        }
        let own: Vec<_> = all().into_iter().map(|own| (own.who.name, own.whitelisted, own.operator, own.banned)).collect();
        assert_eq!(own, [("Ash".into(), true, true, None), ("Bee".into(), false, false, Some("Rude".into()))]);
        Minecraft.apply(folder, &Order::Pardon(who("bee")), "en").unwrap();
        assert_eq!(all().len(), 1);
        assert!(!folder.join("ops.json").exists());

        // What it has of them is under the name they joined with
        fs::create_dir_all(folder.join("world/players")).unwrap();
        for file in ["Ash.dat", "Ashley.dat"] {
            fs::write(folder.join("world/players").join(file), "").unwrap();
        }
        Minecraft.apply(folder, &Order::Forget(who("ash")), "en").unwrap();
        assert_eq!(["Ash.dat", "Ashley.dat"].map(|file| folder.join("world/players").join(file).exists()), [false, true]);
    }

    #[test]
    fn a_server_from_before_1_3_answers_in_its_own_words() {
        let who = || Who { id: String::new(), name: "Ash".into() };
        let said = |order: Order, words: &str| Minecraft.answer(&order, &format!("2012-04-04 12:00:00 [INFO] {words}"));
        assert_eq!(said(Order::Allow { who: who(), on: true }, "CONSOLE: Added ash to white-list"), Some(Ok(())));
        assert_eq!(said(Order::Operator { who: who(), on: false }, "CONSOLE: De-opping Ash"), Some(Ok(())));
        assert_eq!(said(Order::Ban { who: who(), why: String::new() }, "CONSOLE: Banning Ash"), Some(Ok(())));
        assert_eq!(said(Order::Ban { who: who(), why: String::new() }, "CONSOLE: Banning Bee"), None);
        let no = "Can't find user Ash. No kick.";
        assert_eq!(said(Order::Kick { who: who(), why: String::new() }, no), Some(Err(no.into())));
    }
}
