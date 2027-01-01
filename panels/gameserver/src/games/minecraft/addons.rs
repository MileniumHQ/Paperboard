//! What can be added to Minecraft's servers, and what the files of that say.
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{BufReader, Read},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value};
use zip::ZipArchive;

use super::{launch::numbers, modrinth, options};
use crate::{
    games::{AddonKind, Addons, Download, Endpoints, Label, Link, Pending},
    words::{Choice, Known, Offers, Plan, Project, Terms, Wanted},
};

static PLUGIN: AddonKind = AddonKind { id: "plugin", symbol: "extension", ending: "jar", folders: false, of_world: false, reload: None, linked: false };
static MOD: AddonKind = AddonKind { id: "mod", ..PLUGIN };
static DATAPACK: AddonKind =
    AddonKind { id: "datapack", symbol: "dataset", ending: "zip", folders: true, of_world: true, reload: Some("reload"), linked: false };
static RESOURCEPACK: AddonKind = AddonKind { id: "resourcepack", symbol: "texture", ending: "zip", folders: false, of_world: true, reload: None, linked: true };

/// The first version that has any.
const DATAPACKS: [u32; 3] = [1, 13, 0];
/// The largest resource pack that the game takes.
const LARGEST_PACK: u64 = 250 << 20;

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
            return Label { id: text("id"), name: text("name"), version: text("version"), ..Default::default() };
        }
        Some((_, "toml")) => ("modId", "displayName", '='),
        _ => ("name", "name", ':'),
    };
    // Before this it's about the file as a whole
    let text = text.split_once("[[mods]]").map_or(text, |(_, own)| own);
    Label { id: line(text, id, sign), name: line(text, title, sign), version: line(text, "version", sign), ..Default::default() }
}

impl Addons for Minecraft {
    fn kinds(&self, software: &str, version: &str) -> Vec<&'static AddonKind> {
        let own = match software {
            "paper" => Some(&PLUGIN),
            "fabric" | "forge" | "neoforge" => Some(&MOD),
            _ => None,
        };
        let since = |kind, first| numbers(version).is_none_or(|own| own >= first).then_some(kind);
        own.into_iter().chain(since(&DATAPACK, DATAPACKS)).chain(since(&RESOURCEPACK, options::LINKS)).collect()
    }

    fn mods(&self) -> Vec<&'static AddonKind> {
        vec![&PLUGIN, &MOD]
    }

    fn link(&self, options: &Map<String, Value>) -> Option<Link> {
        let text = |id: &str| options.get(id).and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let sum = text(options::PACK_SUM).to_lowercase();
        Some(Link { url: text(options::PACK), sum: if sum.len() == 40 { sum } else { String::new() } }).filter(|own| !own.url.is_empty())
    }

    fn linked(&self, link: Option<Link>) -> Map<String, Value> {
        let link = link.unwrap_or_default();
        // The game makes an ID of the link when there's none
        let all = [(options::PACK, link.url), (options::PACK_SUM, link.sum), (options::PACK_ID, String::new())];
        all.into_iter().map(|(id, value)| (id.into(), value.into())).collect()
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
        if [&DATAPACK, &RESOURCEPACK].contains(&kind) {
            // Both have this. What's in them is in a folder of its own
            let has = |folder: &str| zip.file_names().any(|name| name.is_ok_and(|name| name.starts_with(folder)));
            let is_other = if kind.linked { fs::metadata(path)?.len() > LARGEST_PACK } else { has("assets/") && !has("data/") };
            return Ok(Label { stranger: is_other || zip.index_for_name("pack.mcmeta").is_none(), ..Default::default() });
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

    fn page(&self, kind: &AddonKind) -> &'static str {
        match kind.id {
            "datapack" => "https://modrinth.com/datapacks",
            "resourcepack" => "https://modrinth.com/resourcepacks",
            _ => "https://modrinth.com",
        }
    }

    fn known(&self, choice: Choice, files: Vec<(&'static AddonKind, String)>, endpoints: Endpoints) -> Pending<BTreeMap<String, Known>> {
        Box::pin(modrinth::known(choice, files, endpoints))
    }

    fn find(&self, choice: Choice, kind: &'static AddonKind, typed: String, many: u32, endpoints: Endpoints) -> Pending<(Offers, Terms)> {
        Box::pin(async move { Ok((modrinth::find(choice, kind, typed, many, endpoints).await?, Terms::default())) })
    }

    fn about(&self, choice: Choice, kind: &'static AddonKind, project: String, endpoints: Endpoints, lang: String) -> Pending<Project> {
        Box::pin(modrinth::about(choice, kind, project, endpoints, lang))
    }

    fn plan(&self, choice: Choice, wanted: Vec<Wanted>, has: HashSet<String>, endpoints: Endpoints, lang: String) -> Pending<Plan> {
        Box::pin(modrinth::plan(choice, wanted, has, endpoints, lang))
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
