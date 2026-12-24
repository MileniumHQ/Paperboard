//! What can be added to Minecraft's servers, and what the files of that say.
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
    io::{BufReader, Read},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use serde_json::Value;
use zip::ZipArchive;

use super::modrinth;
use crate::{
    games::{AddonKind, Addons, Download, Endpoints, Label, Pending},
    words::{Choice, Known, Offer, Project, Wanted},
};

static PLUGIN: AddonKind = AddonKind { id: "plugin", symbol: "extension", ending: "jar" };
static MOD: AddonKind = AddonKind { id: "mod", symbol: "extension", ending: "jar" };
static DATAPACK: AddonKind = AddonKind { id: "datapack", symbol: "dataset", ending: "zip" };

/// The largest file in an add-on that's read.
const LARGEST: u64 = 1 << 20;
/// What says which mods and plugins these are, and the software they're for.
const LABELS: [(&str, &[&str]); 5] = [
    ("paper-plugin.yml", &["paper"]),
    ("plugin.yml", &["paper"]),
    ("fabric.mod.json", &["fabric"]),
    ("META-INF/neoforge.mods.toml", &["neoforge"]),
    // NeoForge had it too at first
    ("META-INF/mods.toml", &["forge", "neoforge"]),
];

pub struct Minecraft;

/// The value of the first line `name: value` or `name = value`. Whole YAML and TOML files are read by the game.
fn line(text: &str, name: &str, sign: char) -> String {
    let own = |line: &str| {
        let (key, value) = line.split_once(sign)?;
        // What's under something else in YAML isn't the add-on's own
        let key = if sign == ':' { key } else { key.trim() };
        let value = value.trim();
        let value = match value.chars().next().filter(|quote| "\"'".contains(*quote)) {
            Some(quote) => value[1..].split(quote).next()?,
            None => value.split(" #").next()?.trim(),
        };
        // Those that are made of others' names are for the game
        (key == name && !value.contains("${")).then(|| value.to_string())
    };
    text.lines().find_map(own).unwrap_or_default()
}

fn label(name: &str, text: &str) -> Label {
    let (id, title, sign) = match name.rsplit_once('.') {
        Some((_, "json")) => {
            // The game takes line breaks in its texts, which JSON doesn't
            let own: Value = serde_json::from_str(&text.replace(['\n', '\r', '\t'], " ")).unwrap_or_default();
            let text = |key: &str| own[key].as_str().filter(|own| !own.contains("${")).unwrap_or_default().to_string();
            return Label { id: text("id"), name: text("name"), version: text("version"), stranger: false };
        }
        Some((_, "toml")) => ("modId", "displayName", '='),
        _ => ("name", "name", ':'),
    };
    // Before this it's about the file as a whole
    let text = text.split_once("[[mods]]").map_or(text, |(_, own)| own);
    Label { id: line(text, id, sign), name: line(text, title, sign), version: line(text, "version", sign), stranger: false }
}

impl Addons for Minecraft {
    fn kinds(&self, software: &str) -> Vec<&'static AddonKind> {
        match software {
            "paper" => vec![&PLUGIN, &DATAPACK],
            "fabric" | "forge" | "neoforge" => vec![&MOD, &DATAPACK],
            _ => vec![&DATAPACK],
        }
    }

    fn folder(&self, kind: &AddonKind, world: &str) -> PathBuf {
        match kind.id {
            "plugin" => "plugins".into(),
            "mod" => "mods".into(),
            _ => Path::new(world).join("datapacks"),
        }
    }

    /// Paper has one for what it adds to the game itself.
    fn is_own(&self, kind: &AddonKind, file: &str) -> bool {
        *kind == DATAPACK && file == "bukkit"
    }

    fn label(&self, kind: &AddonKind, software: &str, path: &Path) -> Result<Label> {
        if path.is_dir() {
            return Ok(Label { stranger: !path.join("pack.mcmeta").is_file(), ..Default::default() });
        }
        let mut zip = ZipArchive::new(BufReader::new(File::open(path)?))?;
        ensure!(!zip.is_empty(), "there's nothing in it");
        if *kind == DATAPACK {
            return Ok(Label { stranger: zip.index_for_name("pack.mcmeta").is_none(), ..Default::default() });
        }
        let mut stranger = false;
        for (name, of) in LABELS {
            let Some(place) = zip.index_for_name(name) else { continue };
            if !of.contains(&software) {
                stranger = true;
                continue;
            }
            let mut text = Vec::new();
            zip.by_index(place)?.take(LARGEST).read_to_end(&mut text).with_context(|| name.to_string())?;
            return Ok(label(name, &String::from_utf8_lossy(&text)));
        }
        Ok(Label { stranger, ..Default::default() })
    }

    fn library(&self) -> &'static str {
        "Modrinth"
    }

    fn known(&self, choice: Choice, files: Vec<(&'static AddonKind, String)>, endpoints: Endpoints) -> Pending<BTreeMap<String, Known>> {
        Box::pin(modrinth::known(choice, files, endpoints))
    }

    fn find(&self, choice: Choice, kind: &'static AddonKind, typed: String, many: u32, endpoints: Endpoints) -> Pending<(Vec<Offer>, bool)> {
        Box::pin(modrinth::find(choice, kind, typed, many, endpoints))
    }

    fn about(&self, choice: Choice, wanted: Wanted, has: HashSet<String>, endpoints: Endpoints, lang: String) -> Pending<Project> {
        Box::pin(modrinth::about(choice, wanted, has, endpoints, lang))
    }

    fn get(&self, choice: Choice, wanted: Vec<Wanted>, has: HashSet<String>, endpoints: Endpoints, lang: String) -> Pending<Vec<Download>> {
        Box::pin(modrinth::get(choice, wanted, has, endpoints, lang))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_add_on_says_what_it_is() {
        let is = |file: &str, text: &str| {
            let own = label(file, text);
            [own.id, own.name, own.version]
        };
        let plugin = "main: a.B\nname: \"Fast Travel\"\nversion: 1.2 # newest\ncommands:\n  name: other\n";
        assert_eq!(is("plugin.yml", plugin), ["Fast Travel", "Fast Travel", "1.2"]);
        let toml = "license = \"MIT\"\nversion='9'\n[[mods]]\n  modId = \"jei\"\n  version=\"${file.jarVersion}\"\n  displayName=\"Just Enough Items\"\n[[mods]]\nmodId=\"b\"\nversion=\"3\"";
        // Nothing is better than something wrong
        assert_eq!(is("META-INF/mods.toml", toml)[..2], ["jei", "Just Enough Items"]);
        assert_eq!(
            is("fabric.mod.json", "{\"id\": \"lithium\", \"name\": \"Lithium\", \"version\": \"0.1\", \"description\": \"a\nb\"}"),
            ["lithium", "Lithium", "0.1"]
        );
        assert_eq!(is("fabric.mod.json", "{"), ["", "", ""]);
    }
}
