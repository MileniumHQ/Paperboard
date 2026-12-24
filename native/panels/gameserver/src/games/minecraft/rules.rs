//! The game rules, which a world has and the game itself names.
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use zip::ZipArchive;

use super::{
    launch,
    nbt::{self, Tag},
    output, software,
};
use crate::{
    games::{Endpoints, Names, Pending, Rules, options::text},
    list::Saved,
};

/// Where a world has them since 26.1. Before that they were in its `level.dat`.
const FILE: &str = "data/minecraft/game_rules.dat";
/// With what Paper calls their folders before 26.1.
const OTHERS: [(&str, &str); 2] = [("the_nether", "_nether"), ("the_end", "_the_end")];
/// The first that can do a command somewhere else.
const EXECUTE_IN: [u32; 3] = [1, 13, 0];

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
    all.iter().filter_map(|(id, own)| Some((id.strip_prefix("minecraft:").unwrap_or(id).into(), value(own)?))).collect()
}

impl Rules for Minecraft {
    fn read(&self, folder: &Path, world: &str) -> Result<Vec<(String, Value)>> {
        let world = folder.join(world);
        for file in [world.join(FILE), dimension(&world, "overworld")] {
            if let Some(own) = nbt::load(&file)? {
                return Ok(own.get("data").map(values).unwrap_or_default());
            }
        }
        let own = nbt::load(&world.join("level.dat"))?;
        Ok(own.as_ref().and_then(|own| own.get("Data")?.get("GameRules")).map(values).unwrap_or_default())
    }

    fn names(&self, saved: &Saved, folder: &Path, lang: &str, endpoints: &Endpoints) -> Pending<(Names, Option<String>)> {
        let (version, folder, lang, endpoints) = (launch::version(saved), folder.to_path_buf(), lang.to_string(), endpoints.clone());
        Box::pin(async move {
            let own = version.clone();
            let (mut all, renamed) = tokio::task::spawn_blocking(move || english(&folder, &own)).await??;
            let mut why = None;
            if let Some(theirs) = translation(&lang) {
                match software::words(&version, theirs, &endpoints).await {
                    Ok(words) => all.extend(words),
                    Err(error) => why = Some(crate::server::explain(&error, &lang)),
                }
            }
            // The game's words are kept by the names they had at first
            for (old, new) in renamed {
                if let Some(own) = all.remove(&old) {
                    all.insert(new, own);
                }
            }
            Ok((names(&all), why))
        })
    }

    fn commands(&self, saved: &Saved, folder: &Path, world: &str, id: &str, value: &Value) -> Vec<String> {
        let own = format!("gamerule {id} {}", text(value));
        let elsewhere = launch::numbers(&launch::version(saved)).is_none_or(|version| version >= EXECUTE_IN);
        let has = |(name, folders): &(&str, &str)| {
            elsewhere && (dimension(&folder.join(world), name).exists() || folder.join(format!("{world}{folders}/level.dat")).exists())
        };
        let others = OTHERS.iter().filter(|own| has(own)).map(|(name, _)| format!("execute in minecraft:{name} run {own}"));
        [own.clone()].into_iter().chain(others).collect()
    }

    /// "Gamerule keepInventory is now set to: true", or since 26.1 "Game rule keep_inventory is now
    /// set to true". When a player does it, their name is before that, in brackets.
    fn heard(&self, line: &str) -> Option<(String, Value)> {
        let message = output::message(line);
        let message = message.strip_prefix('[').and_then(|own| own.strip_suffix(']')?.split_once(": ")).map_or(message, |(_, own)| own);
        let rest = message.strip_prefix("Gamerule ").or_else(|| message.strip_prefix("Game rule "))?;
        let (id, value) = [" is now set to", " is already set to", " has been successfully updated to"].iter().find_map(|said| rest.split_once(said))?;
        let value = value.trim_start_matches([':', ' ']);
        let id = id.strip_prefix("minecraft:").unwrap_or(id);
        Some((id.into(), serde_json::from_str(value).unwrap_or_else(|_| json!(value))))
    }
}

/// What the game calls its translation into one of the app's languages.
fn translation(lang: &str) -> Option<&'static str> {
    match lang.split('-').next()? {
        "es" => Some("es_mx"),
        "fr" => Some("fr_ca"),
        _ => None,
    }
}

/// `gamerule.keepInventory`, or since 26.1 also `gamerule.minecraft.keep_inventory`.
fn names(words: &Words) -> Names {
    let own = words.iter().filter_map(|(key, name)| {
        let id = key.strip_prefix("gamerule.")?;
        let about = words.get(&format!("{key}.description")).cloned().unwrap_or_default();
        (!id.ends_with(".description") && !id.starts_with("category.")).then(|| (id.strip_prefix("minecraft.").unwrap_or(id).into(), (name.clone(), about)))
    });
    own.collect()
}

type Words = BTreeMap<String, String>;

/// The server has all of the game's words in English, for its own console, and what those are called by now.
fn english(folder: &Path, version: &str) -> Result<(Words, Words)> {
    let mut jars = Vec::new();
    for place in [folder.join("versions").join(version), folder.join("libraries/net/minecraft/server").join(version)] {
        // quiet: which of these there is depends on the software, and what's missing is found below
        let found = fs::read_dir(place).into_iter().flatten().flatten().map(|entry| entry.path());
        jars.extend(found.filter(|path| path.extension().is_some_and(|own| own == "jar")));
    }
    jars.push(folder.join("server.jar"));
    for jar in jars {
        let Ok(file) = fs::File::open(&jar) else { continue };
        let mut zip = ZipArchive::new(file).with_context(|| jar.display().to_string())?;
        let mut text = |name: &str| -> Result<Option<String>> {
            let Ok(mut entry) = zip.by_name(&format!("assets/minecraft/lang/{name}.json")) else { return Ok(None) };
            let mut text = String::new();
            entry.read_to_string(&mut text)?;
            Ok(Some(text))
        };
        let Some(words) = text("en_us")? else { continue };
        #[derive(Default, Deserialize)]
        struct Old {
            renamed: Words,
        }
        let old: Old = text("deprecated")?.map(|text| serde_json::from_str(&text)).transpose()?.unwrap_or_default();
        return Ok((serde_json::from_str(&words)?, old.renamed));
    }
    // Versions before 1.13 have none
    Ok(Default::default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_is_heard_from_every_version_and_not_from_a_player_who_says_so() {
        let heard = |message: &str| Minecraft.heard(&format!("[12:00:00] [Server thread/INFO]: {message}"));
        for (said, id, value) in [
            ("Gamerule keepInventory is now set to: true", "keepInventory", json!(true)),
            ("[Ash: Gamerule maxEntityCramming is now set to: 24]", "maxEntityCramming", json!(24)),
            ("Game rule minecraft:pvp is now set to false", "pvp", json!(false)),
            ("Game rule keep_inventory is already set to true", "keep_inventory", json!(true)),
            ("Game rule doFireTick has been successfully updated to false", "doFireTick", json!(false)),
        ] {
            assert_eq!(heard(said), Some((id.into(), value)), "{said}");
        }
        assert_eq!((heard("<Ash> Gamerule pvp is now set to: true"), heard("Gamerule pvp is currently set to: true")), (None, None));
    }

    #[test]
    fn rules_have_the_names_the_game_gives_them() {
        let words = [
            ("gamerule.keepInventory", "Keep inventory"),
            ("gamerule.category.mobs", "Mobs"),
            ("gamerule.minecraft.raids", "Raids"),
            ("gamerule.minecraft.raids.description", "They come"),
            ("gui.ok", "OK"),
        ];
        let own = names(&words.map(|(key, name)| (key.into(), name.into())).into());
        assert_eq!(
            own,
            Names::from([("keepInventory".into(), ("Keep inventory".into(), String::new())), ("raids".into(), ("Raids".into(), "They come".into()))])
        );
    }
}
