//! Which mods others need. Modpacks call some libraries a player's own that mods on their server don't start without.
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{BufReader, Read},
    path::Path,
};

use anyhow::Result;
use serde_json::Value;
use zip::ZipArchive;

const LARGEST: u64 = 1 << 20;

/// What the mods in a file are called, and which others they need on a server.
#[derive(Default)]
struct Mods {
    are: Vec<String>,
    need: Vec<String>,
}

fn fabric(own: &Value) -> Mods {
    let names = |key: &str| own[key].as_array().into_iter().flatten().filter_map(Value::as_str);
    let are = own["id"].as_str().into_iter().chain(names("provides")).map(String::from).collect();
    let runs = own["environment"] != "client";
    Mods { are, need: own["depends"].as_object().into_iter().flatten().filter(|_| runs).map(|(id, _)| id.clone()).collect() }
}

fn forge(own: &Value) -> Mods {
    let id = |own: &Value| own["modId"].as_str().map(String::from);
    let all = own["dependencies"].as_object().into_iter().flatten().flat_map(|(_, all)| all.as_array().into_iter().flatten());
    // The second is how Forge says it, and how NeoForge did at first
    let is_needed = |own: &&Value| own["type"].as_str().map_or(own["mandatory"] == true, |own| own.eq_ignore_ascii_case("required"));
    let on_servers = |own: &&Value| own["side"].as_str().is_none_or(|side| !side.eq_ignore_ascii_case("client"));
    Mods { are: own["mods"].as_array().into_iter().flatten().filter_map(id).collect(), need: all.filter(is_needed).filter(on_servers).filter_map(id).collect() }
}

fn try_read(path: &Path, software: &str) -> Result<Mods> {
    let mut zip = ZipArchive::new(BufReader::new(File::open(path)?))?;
    let names: &[&str] = match software {
        "fabric" => &["fabric.mod.json"],
        "neoforge" => &["META-INF/neoforge.mods.toml", "META-INF/mods.toml"],
        _ => &["META-INF/mods.toml"],
    };
    let Some(at) = names.iter().find_map(|name| zip.index_for_name(name)) else { return Ok(Mods::default()) };
    let mut text = String::new();
    zip.by_index(at)?.take(LARGEST).read_to_string(&mut text)?;
    Ok(match software {
        // The game takes line breaks in its texts, which JSON doesn't
        "fabric" => fabric(&serde_json::from_str(&text.replace(['\n', '\r', '\t'], " "))?),
        _ => forge(&toml::from_str(&text)?),
    })
}

fn read(path: &Path, software: &str) -> Mods {
    // quiet: the game itself says what's wrong with a mod that can't be read
    try_read(path, software).unwrap_or_default()
}

/// The mods that those in this folder need and that aren't there.
pub fn missing(mods: &Path, software: &str) -> Result<HashSet<String>> {
    if !mods.is_dir() {
        return Ok(HashSet::new());
    }
    let (mut are, mut need) = (HashSet::new(), HashSet::new());
    for own in fs::read_dir(mods)? {
        let path = own?.path();
        if path.extension().is_some_and(|own| own.eq_ignore_ascii_case("jar")) {
            let own = read(&path, software);
            are.extend(own.are);
            need.extend(own.need);
        }
    }
    need.retain(|id| !are.contains(id));
    Ok(need)
}

/// Whether a file could be the mod `id`, as what it's called is all there is to go by before it's here.
pub fn could_be(file: &str, id: &str) -> bool {
    let plain = |text: &str| text.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_lowercase();
    let id = plain(id);
    id.len() > 2 && plain(file).contains(&id)
}

/// Whether a file is one of these mods.
pub fn is_one(path: &Path, software: &str, of: &HashSet<String>) -> bool {
    read(path, software).are.iter().any(|id| of.contains(id))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn mods_say_what_they_need_on_a_server() {
        let own = fabric(&json!({"id": "a", "provides": ["b"], "depends": {"minecraft": "*", "s_lib": ">=4"}, "recommends": {"c": "*"}}));
        assert_eq!((own.are, own.need), (vec!["a".to_string(), "b".into()], vec!["minecraft".into(), "s_lib".into()]));
        assert!(fabric(&json!({"id": "a", "environment": "client", "depends": {"s_lib": "*"}})).need.is_empty());
        let own = "[[mods]]\nmodId='a'\n[[dependencies.a]]\nmodId='new'\ntype='required'\nside='BOTH'\n[[dependencies.a]]\nmodId='old'\nmandatory=true\n\
            [[dependencies.a]]\nmodId='maybe'\ntype='optional'\nmandatory=true\n[[dependencies.a]]\nmodId='seen'\ntype='required'\nside='CLIENT'";
        assert_eq!(forge(&toml::from_str(own).unwrap()).need, ["new", "old"]);
        assert!(could_be("s-lib-fabric-4.1.1.jar", "s_lib") && !could_be("sodium.jar", "s_lib"));
    }
}
