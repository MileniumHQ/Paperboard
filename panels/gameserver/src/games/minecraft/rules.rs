//! The game rules, which a world has. They go by the names they have since 1.21.11, as in v0.5.
use std::{
    path::{Path, PathBuf},
    sync::LazyLock,
};

use anyhow::Result;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    launch,
    nbt::{self, Tag},
    output,
};
use crate::{
    games::{Rules, options::text},
    list::Saved,
    words::Rule,
};

/// What the Minecraft Wiki says of each, in its order.
static KNOWN: LazyLock<Vec<Known>> = LazyLock::new(|| serde_json::from_str(include_str!("rules.json")).expect("rules.json is what it should be"));
/// From here on they have those names.
const RENAMED: [u32; 3] = [1, 21, 11];
/// Those whose names before that aren't the same words.
const OLD: [(&str, &str); 25] = [
    ("announceAdvancements", "show_advancement_messages"),
    ("commandBlocksEnabled", "command_blocks_work"),
    ("disableElytraMovementCheck", "elytra_movement_check"),
    ("disablePlayerMovementCheck", "player_movement_check"),
    ("disableRaids", "raids"),
    ("doDaylightCycle", "advance_time"),
    ("doEntityDrops", "entity_drops"),
    ("doImmediateRespawn", "immediate_respawn"),
    ("doInsomnia", "spawn_phantoms"),
    ("doLimitedCrafting", "limited_crafting"),
    ("doMobLoot", "mob_drops"),
    ("doMobSpawning", "spawn_mobs"),
    ("doPatrolSpawning", "spawn_patrols"),
    ("doTileDrops", "block_drops"),
    ("doTraderSpawning", "spawn_wandering_traders"),
    ("doVinesSpread", "spread_vines"),
    ("doWardenSpawning", "spawn_wardens"),
    ("doWeatherCycle", "advance_weather"),
    ("maxCommandChainLength", "max_command_sequence_length"),
    ("maxCommandForkCount", "max_command_forks"),
    ("minecartMaxSpeed", "max_minecart_speed"),
    ("naturalRegeneration", "natural_health_regeneration"),
    ("snowAccumulationHeight", "max_snow_accumulation_height"),
    ("spawnRadius", "respawn_radius"),
    ("spawnerBlocksEnabled", "spawner_blocks_work"),
];
/// These said the opposite.
const OPPOSITE: [&str; 3] = ["elytra_movement_check", "player_movement_check", "raids"];

#[derive(Deserialize)]
struct Known {
    id: String,
    /// The first version that has it.
    #[serde(default)]
    since: String,
    /// It's only there with an experiment that a world was made with.
    #[serde(default)]
    experiment: bool,
    usual: Value,
    about: String,
}

/// A rule as a world or the server has it.
fn renamed(id: &str, value: Value) -> (String, Value) {
    let id = id.strip_prefix("minecraft:").unwrap_or(id);
    let Some((_, new)) = OLD.iter().find(|(old, _)| *old == id) else { return (snake(id), value) };
    let value = value.as_bool().filter(|_| OPPOSITE.contains(new)).map_or(value, |on| json!(!on));
    ((*new).into(), value)
}

/// The same for a server of this version.
fn as_before(version: Option<[u32; 3]>, id: &str, value: &Value) -> (String, Value) {
    if version.is_none_or(|version| version >= RENAMED) {
        return (id.into(), value.clone());
    }
    let value = value.as_bool().filter(|_| OPPOSITE.contains(&id)).map_or_else(|| value.clone(), |on| json!(!on));
    (OLD.iter().find(|(_, new)| *new == id).map_or_else(|| camel(id), |(old, _)| (*old).into()), value)
}

/// `keepInventory` as `keep_inventory`.
fn snake(id: &str) -> String {
    let mut own = String::new();
    let mut last = '_';
    for letter in id.chars() {
        if letter.is_ascii_uppercase() && last.is_ascii_alphanumeric() && !last.is_ascii_uppercase() {
            own.push('_');
        }
        own.push(letter.to_ascii_lowercase());
        last = letter;
    }
    own
}

fn camel(id: &str) -> String {
    let mut parts = id.split('_');
    let first = parts.next().unwrap_or_default().to_string();
    parts.fold(first, |own, part| own + &capital(part))
}

fn capital(word: &str) -> String {
    let mut letters = word.chars();
    letters.next().map(|first| first.to_uppercase().chain(letters).collect()).unwrap_or_default()
}

/// `keep_inventory` or `some_mod:keep_inventory` as "Keep Inventory".
fn spelled(id: &str) -> String {
    id.rsplit(':').next().unwrap_or(id).split(['_', '.', '-']).filter(|word| !word.is_empty()).map(capital).collect::<Vec<_>>().join(" ")
}

/// Where a world has them since 26.1. Before that they were in its `level.dat`.
const FILE: &str = "data/minecraft/game_rules.dat";
/// With what Paper calls their folders before 26.1.
const OTHERS: [(&str, &str); 2] = [("the_nether", "_nether"), ("the_end", "_the_end")];
/// The first that can do a command somewhere else.
const EXECUTE_IN: [u32; 3] = [1, 13, 0];
/// The first that has any.
pub const SINCE: [u32; 3] = [1, 4, 2];

pub struct Minecraft;

/// Paper has rules for each dimension, and elsewhere there's one of each.
fn dimension(world: &Path, name: &str) -> PathBuf {
    world.join("dimensions/minecraft").join(name).join(FILE)
}

fn values(tag: &Tag) -> Vec<(String, Value)> {
    let Tag::Group(all) = tag else { return Vec::new() };
    let value = |tag: &Tag| match tag {
        Tag::Byte(on) => Some(json!(*on != 0)),
        Tag::Whole(number) => Some(json!(number)),
        Tag::Decimal(number) => Some(json!(number)),
        // It's what the command takes
        Tag::Text(text) => Some(serde_json::from_str(text).ok().filter(|own: &Value| own.is_boolean() || own.is_i64()).unwrap_or_else(|| json!(text))),
        _ => None,
    };
    all.iter().filter_map(|(id, own)| Some((id.clone(), value(own)?))).collect()
}

/// How they're set in a world's files.
fn found(folder: &Path, world: &str) -> Result<Vec<(String, Value)>> {
    let world = folder.join(world);
    for file in [world.join(FILE), dimension(&world, "overworld")] {
        if let Some(own) = nbt::load(&file)? {
            return Ok(own.get("data").map(values).unwrap_or_default());
        }
    }
    let own = nbt::load(&world.join("level.dat"))?;
    Ok(own.as_ref().and_then(|own| own.get("Data")?.get("GameRules")).map(values).unwrap_or_default())
}

impl Rules for Minecraft {
    fn read(&self, saved: &Saved, folder: &Path, world: &str) -> Result<Vec<Rule>> {
        let version = launch::numbers(&launch::version(saved));
        let mut found: Vec<_> = found(folder, world)?.into_iter().map(|(id, value)| renamed(&id, value)).collect();
        let mut all = Vec::new();
        for known in KNOWN.iter() {
            let own = found.iter().position(|(id, _)| *id == known.id).map(|place| found.remove(place).1);
            let is_there = own.is_some() || version.is_none_or(|version| launch::numbers(&known.since).is_none_or(|since| since <= version));
            if is_there && !known.experiment {
                let value = own.unwrap_or_else(|| known.usual.clone());
                all.push(Rule { id: known.id.clone(), name: spelled(&known.id), about: known.about.clone(), value });
            }
        }
        // Those of mods, and any that nobody wrote about
        all.extend(found.into_iter().map(|(id, value)| Rule { name: spelled(&id), id, about: String::new(), value }));
        Ok(all)
    }

    fn commands(&self, saved: &Saved, folder: &Path, world: &str, id: &str, value: &Value) -> Vec<String> {
        let version = launch::numbers(&launch::version(saved));
        let (id, value) = as_before(version, id, value);
        let own = format!("gamerule {id} {}", text(&value));
        let elsewhere = version.is_none_or(|version| version >= EXECUTE_IN);
        let has = |(name, folders): &(&str, &str)| {
            elsewhere && (dimension(&folder.join(world), name).exists() || folder.join(format!("{world}{folders}/level.dat")).exists())
        };
        let others = OTHERS.iter().filter(|own| has(own)).map(|(name, _)| format!("execute in minecraft:{name} run {own}"));
        // Before that it doesn't always say which one changed, so it's asked
        let asked = (!elsewhere).then(|| format!("gamerule {id}"));
        [own.clone()].into_iter().chain(others).chain(asked).collect()
    }

    /// "Gamerule keepInventory is now set to: true", or since 26.1 "Game rule keep_inventory is now
    /// set to true". When a player does it, their name is before that, in brackets. Before 1.13, one that's asked for it
    /// says "keepInventory = true".
    fn heard(&self, line: &str) -> Option<(String, Value)> {
        let message = output::message(line);
        let message = message.strip_prefix('[').and_then(|own| own.strip_suffix(']')?.split_once(": ")).map_or(message, |(_, own)| own);
        let (id, value) = match message.strip_prefix("Gamerule ").or_else(|| message.strip_prefix("Game rule ")) {
            Some(rest) => [" is now set to", " is already set to", " has been successfully updated to"].iter().find_map(|said| rest.split_once(said))?,
            None => message.split_once(" = ").filter(|(id, _)| id.bytes().all(|byte| byte.is_ascii_alphanumeric()))?,
        };
        let value = value.trim_start_matches([':', ' ']);
        Some(renamed(id, serde_json::from_str(value).unwrap_or_else(|_| json!(value))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_is_heard_from_every_version_and_not_from_a_player_who_says_so() {
        let heard = |message: &str| Minecraft.heard(&format!("[12:00:00] [Server thread/INFO]: {message}"));
        for (said, id, value) in [
            ("Gamerule keepInventory is now set to: true", "keep_inventory", json!(true)),
            ("[Ash: Gamerule maxEntityCramming is now set to: 24]", "max_entity_cramming", json!(24)),
            ("Game rule minecraft:pvp is now set to false", "pvp", json!(false)),
            ("Game rule keep_inventory is already set to true", "keep_inventory", json!(true)),
            ("Game rule doFireTick has been successfully updated to false", "do_fire_tick", json!(false)),
            ("keepInventory = true", "keep_inventory", json!(true)),
            ("disableElytraMovementCheck = true", "elytra_movement_check", json!(false)),
        ] {
            assert_eq!(heard(said), Some((id.into(), value)), "{said}");
        }
        for faked in ["<Ash> Gamerule pvp is now set to: true", "<Ash> keepInventory = true", "[Server] keepInventory = true"] {
            assert_eq!(heard(faked), None);
        }
        assert_eq!(heard("Gamerule pvp is currently set to: true"), None);
    }

    #[test]
    fn rules_are_those_of_the_version_and_go_by_the_names_they_have_since() {
        let folder = tempfile::tempdir().unwrap();
        let mut list = crate::list::List::default();
        let mut of = |version: &str| {
            let settings = serde_json::Map::from_iter([("version".into(), json!(version))]);
            list.make(&folder.path().join(format!("{version}.json")), (version, "One", "minecraft"), settings).unwrap()
        };
        let (oldest, old, new) = (of("1.8"), of("1.21.4"), of("26.3"));
        let all = Minecraft.read(&old, folder.path(), "world").unwrap();
        assert_eq!((all[0].name.as_str(), &all[0].value), ("Command Block Output", &json!(true)));
        let has = |all: &[Rule], id: &str| all.iter().any(|own| own.id == id);
        assert!(!has(&all, "pvp") && !has(&all, "max_minecart_speed") && has(&all, "raids"));
        assert!(has(&Minecraft.read(&new, folder.path(), "world").unwrap(), "pvp"));

        let tell = |saved: &Saved, id: &str, value: Value| Minecraft.commands(saved, folder.path(), "world", id, &value).remove(0);
        assert_eq!(
            [tell(&old, "raids", json!(false)), tell(&old, "keep_inventory", json!(true))],
            ["gamerule disableRaids true", "gamerule keepInventory true"]
        );
        let all = Minecraft.commands(&oldest, folder.path(), "world", "keep_inventory", &json!(true));
        assert_eq!(all, ["gamerule keepInventory true", "gamerule keepInventory"]);
        assert_eq!(tell(&new, "raids", json!(false)), "gamerule raids false");
        assert_eq!(renamed("disableRaids", json!(true)), ("raids".into(), json!(false)));
    }
}
