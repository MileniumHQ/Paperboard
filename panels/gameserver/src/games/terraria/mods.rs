//! tModLoader's mods. They come from Steam's Workshop, or from someone's own computer.
//!
//! The loader reads `tModLoader/Mods` when it starts, and `enabled.json` in there says which of them are on. Where each
//! is from is beside that in `paperboard-mods.json`, as v0.5 has it.
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{self, BufReader, Read, Seek},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail, ensure};
use flate2::read::DeflateDecoder;
use paper::{
    lang::{compact, day_of, size},
    problem::Problem,
    store,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value};

use super::releases::MODDED;
use crate::{
    WORDS,
    games::{
        AddonKind, Addons, Comes, Download, Endpoints, Label, Link, Notes, Pending, Record, numbers,
        steam::workshop::{Item, Workshop, page},
    },
    words::{Choice, Known, Offer, Offers, Part, Plan, Project, Release, Terms, Wanted},
};

/// What Steam and Paperboard's service call the game with mods.
const APP: u32 = 1_281_930;
const GAME: &str = "tmodloader";
/// Where the loader keeps what's its own, which has a folder with the mods.
const OWN: &str = "tModLoader";
const MODS: &str = "Mods";
const ON: &str = "enabled.json";
const RECORDS: &str = "paperboard-mods.json";
/// The longest text in a mod that's read, and the most files that one can have.
const LONGEST: usize = 1 << 20;
const MOST: i32 = 1_000_000;

static MOD: AddonKind = AddonKind { id: "tmod", symbol: "extension", ending: "tmod", folders: false, of_world: false, reload: None, linked: false };

pub struct Mods;

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// What a file can't be read as, so nothing it says counts.
fn damaged(error: io::Error) -> anyhow::Error {
    if error.kind() == io::ErrorKind::UnexpectedEof { problem("mods.damaged").into() } else { error.into() }
}

/// What .NET writes.
struct Reader<R>(R);

impl<R: Read> Reader<R> {
    fn some<const N: usize>(&mut self) -> Result<[u8; N]> {
        let mut own = [0; N];
        self.0.read_exact(&mut own).map_err(damaged)?;
        Ok(own)
    }

    fn number(&mut self) -> Result<i32> {
        Ok(i32::from_le_bytes(self.some()?))
    }

    /// How long it is comes first, seven bits at a time.
    fn text(&mut self) -> Result<String> {
        let mut long = 0;
        for place in 0..4 {
            let [own] = self.some()?;
            long |= usize::from(own & 0x7f) << (7 * place);
            if own < 0x80 {
                ensure!(long <= LONGEST, problem("mods.damaged"));
                let mut text = vec![0; long];
                self.0.read_exact(&mut text).map_err(damaged)?;
                return String::from_utf8(text).ok().with_context(|| problem("mods.damaged"));
            }
        }
        bail!(problem("mods.damaged"))
    }
}

/// What a mod says about itself: its name for people, and the mods it can't do without.
fn info(own: impl Read) -> Result<(String, Vec<String>)> {
    let mut own = Reader(own);
    let (mut name, mut needs) = (String::new(), Vec::new());
    // It may end without saying so
    while let Ok(tag) = own.text() {
        // Lists come first, so what's not known here has none of these after it
        match &*tag {
            tag @ ("dllReferences" | "modReferences" | "weakReferences" | "sortAfter" | "sortBefore") => loop {
                let text = own.text()?;
                if text.is_empty() {
                    break;
                }
                if tag == "modReferences" {
                    // It can say which version it needs too
                    needs.push(text.split('@').next().unwrap_or_default().trim().to_string());
                }
            },
            "displayName" => name = own.text()?,
            "author" | "version" | "homepage" | "description" | "modSource" | "eacPath" | "translationMod" | "buildVersion" => drop(own.text()?),
            "side" => drop(own.some::<1>()?),
            "noCompile" | "!playableOnPreview" | "!hideCode" | "!hideResources" | "includeSource" => {}
            _ => break,
        }
    }
    Ok((name, needs))
}

/// What the file of a mod says, without reading all of it.
fn read(path: &Path) -> Result<Label> {
    let file = File::open(path)?;
    let whole = file.metadata()?.len();
    let mut own = Reader(BufReader::new(file));
    ensure!(own.some().is_ok_and(|start: [u8; 4]| start == *b"TMOD"), problem("mods.notOne"));
    let built = own.text()?;
    ensure!(built.split('.').count() >= 2 && built.split('.').all(|own| own.parse::<u32>().is_ok()), problem("mods.notOne"));
    // Its checksum, and who signed it
    own.some::<276>()?;
    let rest = own.number()?;
    ensure!(u64::try_from(rest).is_ok_and(|rest| own.0.stream_position().is_ok_and(|at| at + rest == whole)), problem("mods.damaged"));
    let (id, version, many) = (own.text()?, own.text()?, own.number()?);
    // It becomes the name of a file
    let is_plain = (1..=128).contains(&id.len()) && id.bytes().all(|own| own.is_ascii_alphanumeric() || own == b'_');
    ensure!(is_plain && (0..=MOST).contains(&many), problem("mods.damaged"));
    let (mut at, mut found) = (0, None);
    for _ in 0..many {
        let (name, long, packed) = (own.text()?, own.number()?, own.number()?);
        let packed = u64::try_from(packed).ok().with_context(|| problem("mods.damaged"))?;
        if name == "Info" {
            found = Some((at, packed, i64::from(long) != packed as i64));
        }
        at += packed;
    }
    let (at, long, is_packed) = found.with_context(|| problem("mods.damaged"))?;
    own.0.seek_relative(at as i64)?;
    let own = own.0.take(long);
    let (name, needs) = if is_packed { info(DeflateDecoder::new(own))? } else { info(own)? };
    Ok(Label { name: if name.is_empty() { id.clone() } else { name }, id, version, built, needs, stranger: false })
}

/// Where one's from, as v0.5 has it.
#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Origin {
    #[serde(skip_serializing_if = "Option::is_none")]
    workshop_id: Option<String>,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview_image_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    time_updated: Option<u64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    uploaded: bool,
}

/// What's in one of its files, which people can change too.
fn load<T: DeserializeOwned + Default>(path: &Path, else_key: &'static str) -> Result<T> {
    match store::load(path) {
        Err(error) if error.get_ref().is_some_and(|own| own.is::<serde_json::Error>()) => bail!(problem(else_key)),
        own => Ok(own.with_context(|| path.display().to_string())?.unwrap_or_default()),
    }
}

/// The files that say which ones are on, and where they're from.
fn files(folder: &Path) -> [PathBuf; 2] {
    let own = folder.join(OWN);
    [own.join(MODS).join(ON), own.join(RECORDS)]
}

fn load_both(folder: &Path) -> Result<(Vec<String>, BTreeMap<String, Origin>)> {
    let [on, records] = files(folder);
    Ok((load(&on, "mods.badList")?, load(&records, "mods.badRecords")?))
}

impl Notes for Mods {
    fn read(&self, folder: &Path) -> Result<(BTreeMap<String, Record>, HashSet<String>)> {
        let (on, records) = load_both(folder)?;
        let record = |own: Origin| Record {
            project: own.workshop_id.unwrap_or_default(),
            name: own.title,
            icon: own.preview_image_url.unwrap_or_default(),
            release: own.time_updated.unwrap_or_default().to_string(),
        };
        Ok((records.into_iter().map(|(file, own)| (file, record(own))).collect(), on.into_iter().collect()))
    }

    fn write(&self, folder: &Path, new: &[(&str, &str, &Record)], gone: &[(&str, &str)]) -> Result<()> {
        let (mut on, mut records) = load_both(folder)?;
        for (file, id) in gone {
            records.remove(*file);
            on.retain(|own| own != id);
        }
        for (file, id, own) in new {
            let is_theirs = !own.project.is_empty();
            let origin = Origin {
                workshop_id: is_theirs.then(|| own.project.clone()),
                title: own.name.clone(),
                preview_image_url: Some(own.icon.clone()).filter(|own| !own.is_empty()),
                time_updated: own.release.parse().ok(),
                uploaded: !is_theirs,
            };
            records.insert(file.to_string(), origin);
            if !on.iter().any(|own| own == id) {
                on.push(id.to_string());
            }
        }
        let [of_on, of_records] = files(folder);
        store::save(&of_records, &records)?;
        Ok(store::save(&of_on, &on)?)
    }
}

/// Its page is what its maker wrote there. None of that is Markdown, only its addresses are links.
fn plain(text: &str) -> String {
    let escaped = |word: &str| word.chars().flat_map(|own| "\\`*_{}[]()#+-.!|>~<".contains(own).then_some('\\').into_iter().chain([own])).collect();
    let is_address =
        |word: &str| ["https://", "http://"].iter().any(|own| word.starts_with(own)) && !word.contains(['*', '[', ']', '(', ')', '<', '>', '`', '\\', '|']);
    let words = text.split_inclusive(char::is_whitespace);
    words.map(|word| if is_address(word) { word.into() } else { escaped(word) }).collect::<Vec<String>>().concat()
}

fn project(own: &Item, lang: &str) -> Project {
    let count = |own: Option<u64>| own.map_or_else(|| WORDS.get(lang, "addons.unknown", &[]), |own| compact(lang, own));
    let tags = if own.tags.is_empty() { WORDS.get(lang, "addons.detail.none", &[]) } else { own.tags.join(", ") };
    let updated = day_of(own.time_updated * 1000);
    let facts = [
        ("subscribers", count(own.subscriptions)),
        ("favorites", count(own.favorites)),
        ("lastUpdated", updated.clone()),
        ("size", size(lang, own.file_size)),
        ("tags", tags),
    ];
    Project {
        offer: Offer { about: own.description.clone(), ..own.offer() },
        body: plain(&own.description),
        pictures: BTreeMap::new(),
        link: page(&own.id),
        facts: facts.map(|(words, value)| (WORDS.get(lang, &format!("addons.detail.{words}"), &[]), value)).into(),
        // There's one of each. The build in it that's for this loader is looked for once it's here
        releases: vec![Release { id: own.time_updated.to_string(), version: updated }],
    }
}

impl Addons for Mods {
    fn kinds(&self, software: &str, _version: &str) -> Vec<&'static AddonKind> {
        if software == MODDED { vec![&MOD] } else { Vec::new() }
    }

    fn mods(&self) -> Vec<&'static AddonKind> {
        Vec::new()
    }

    fn link(&self, _options: &Map<String, Value>) -> Option<Link> {
        None
    }

    fn linked(&self, _link: Option<Link>) -> Map<String, Value> {
        Map::new()
    }

    fn folder(&self, _kind: &AddonKind, _world: &str) -> PathBuf {
        Path::new(OWN).join(MODS)
    }

    fn is_own(&self, _kind: &AddonKind, _file: &str) -> bool {
        false
    }

    fn notes(&self) -> Option<&'static dyn Notes> {
        Some(&Mods)
    }

    fn label(&self, _kind: &AddonKind, _software: &str, path: &Path) -> Result<Label> {
        read(path)
    }

    fn library(&self) -> &'static str {
        "Steam Workshop"
    }

    fn page(&self, _kind: &AddonKind) -> &'static str {
        "https://steamcommunity.com/app/1281930/workshop/"
    }

    fn page_of(&self, _kind: &AddonKind, project: &str) -> String {
        page(project)
    }

    /// What's newest is a time, and so is what there is.
    fn known(&self, _choice: Choice, files: Vec<(&'static AddonKind, String)>, endpoints: Endpoints) -> Pending<BTreeMap<String, Known>> {
        Box::pin(async move {
            let marks: Vec<(String, String)> = files.iter().filter_map(|(_, own)| own.split_once('@')).map(|(id, at)| (id.into(), at.into())).collect();
            let ids: Vec<String> = marks.iter().map(|(id, _)| id.clone()).collect();
            let found = Workshop::of(GAME, &endpoints)?.items(&ids).await?;
            let known = marks.iter().filter_map(|(id, at)| {
                let own = found.get(id)?;
                let newest = own.time_updated.to_string();
                Some((format!("{id}@{at}"), Known { offer: own.offer(), update: (newest != *at).then_some(newest), ..Default::default() }))
            });
            Ok(known.collect())
        })
    }

    fn find(&self, _choice: Choice, _kind: &'static AddonKind, typed: String, _many: u32, endpoints: Endpoints) -> Pending<(Offers, Terms)> {
        Box::pin(async move { Workshop::of(GAME, &endpoints)?.find(&typed).await })
    }

    fn about(&self, _choice: Choice, _kind: &'static AddonKind, id: String, endpoints: Endpoints, lang: String) -> Pending<Project> {
        Box::pin(async move {
            let found = Workshop::of(GAME, &endpoints)?.items(std::slice::from_ref(&id)).await?;
            Ok(project(found.get(&id).with_context(|| problem("workshop.gone").with("ids", &id))?, &lang))
        })
    }

    fn plan(&self, _choice: Choice, wanted: Vec<Wanted>, _has: HashSet<String>, endpoints: Endpoints, _lang: String) -> Pending<Plan> {
        Box::pin(async move {
            let wanted: Vec<String> = wanted.into_iter().map(|own| own.project).collect();
            let all = Workshop::of(GAME, &endpoints)?.whole(&wanted, &HashSet::new()).await?;
            let part = |own: Item| Part { project: own.id, name: own.title, version: Some(String::new()), games: Vec::new() };
            Ok(Plan { needs: all.into_iter().skip(wanted.len()).map(part).collect(), ..Default::default() })
        })
    }

    fn get(&self, _choice: Choice, wanted: Vec<Wanted>, has: HashSet<String>, endpoints: Endpoints, _lang: String) -> Pending<Vec<Download>> {
        Box::pin(async move {
            let wanted: Vec<String> = wanted.into_iter().map(|own| own.project).collect();
            let all = Workshop::of(GAME, &endpoints)?.whole(&wanted, &has).await?;
            let download = |own: Item| {
                let record =
                    Record { project: own.id.clone(), name: own.title, icon: own.preview_image_url.unwrap_or_default(), release: own.time_updated.to_string() };
                let from = Comes::Workshop { app: APP, item: own.id.parse()? };
                Ok(Download { kind: &MOD, project: own.id, file: String::new(), from, record: Some(record) })
            };
            all.into_iter().map(download).collect()
        })
    }

    /// Whoever made it may have a build in it for each month's loader. The newest that this one can load counts, as the
    /// loader itself has it.
    fn pick(&self, item: &Path, version: &str) -> Result<PathBuf> {
        let ours = &numbers(version)[..];
        let (ours, mut months) = (&ours[..ours.len().min(2)], Vec::new());
        for entry in fs::read_dir(item)? {
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else { continue };
            let is_month = name.split_once('.').is_some_and(|(year, month)| year.len() == 4 && matches!(month.len(), 1..=2) && numbers(&name).len() == 2);
            if is_month && entry.file_type()?.is_dir() && numbers(&name)[..] <= *ours {
                months.push((numbers(&name), entry.path()));
            }
        }
        let folder = months.into_iter().max().map_or(item.to_path_buf(), |(_, own)| own);
        let mut own = Vec::new();
        for entry in fs::read_dir(&folder)? {
            let path = entry?.path();
            own.extend(path.extension().is_some_and(|own| own == MOD.ending).then_some(path));
        }
        match own.len() {
            1 => Ok(own.remove(0)),
            0 => bail!(problem("mods.noBuild").with("version", version)),
            _ => bail!(problem("mods.manyBuilds")),
        }
    }
}

#[cfg(test)]
#[path = "../../../tests/common/made.rs"]
mod made;

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::{made::made, *};

    #[test]
    fn a_mod_says_what_it_is_and_what_it_needs() {
        let folder = tempdir().unwrap();
        let path = folder.path().join("a.tmod");
        let read = |own: &[u8]| {
            fs::write(&path, own).unwrap();
            super::read(&path)
        };
        let own = made("MagicStorage", "2026.8.3", "Magic Storage", &["SerousCommonLib@1.0.5", "Other"]);
        let label = read(&own).unwrap();
        assert_eq!([&*label.id, &*label.name, &*label.version, &*label.built], ["MagicStorage", "Magic Storage", "1.2", "2026.8.3"]);
        assert_eq!(label.needs, ["SerousCommonLib", "Other"]);
        let why = |own: &[u8]| read(own).unwrap_err().downcast::<Problem>().unwrap().key;
        assert_eq!(why(b"PK\x03\x04"), "mods.notOne");
        assert_eq!(why(&own[..own.len() - 1]), "mods.damaged");
        assert_eq!(why(&made("../up", "2026.8", "", &[])), "mods.damaged");
        for end in 0..own.len() {
            assert!(read(&own[..end]).is_err(), "{end}");
        }
    }

    #[test]
    fn the_newest_build_that_the_loader_can_load_counts() {
        let item = tempdir().unwrap();
        let add = |path: &str| {
            let path = item.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "").unwrap();
        };
        let pick = |version: &str| Mods.pick(item.path(), version).map(|own| own.strip_prefix(item.path()).unwrap().to_path_buf());
        assert!(pick("2026.8.3.1").is_err());
        ["A.tmod", "workshop.json", "2026.3/A.tmod", "2026.10/A.tmod", "2026.9/A.tmod", "2027.1/A.tmod"].into_iter().for_each(add);
        assert_eq!(
            ["2026.8.3.1", "2026.10.0.0", "2026.12.1", "2025.9.1"].map(|own| pick(own).unwrap()),
            ["2026.3/A.tmod", "2026.10/A.tmod", "2026.10/A.tmod", "A.tmod"].map(PathBuf::from)
        );
        add("2026.3/B.tmod");
        assert!(pick("2026.3.1.0").is_err());
    }

    #[test]
    fn what_was_written_down_stays_beside_what_is_new() {
        let folder = tempdir().unwrap();
        let [on, records] = files(folder.path());
        fs::create_dir_all(on.parent().unwrap()).unwrap();
        fs::write(&on, r#"["Hand", "Old"]"#).unwrap();
        fs::write(&records, r#"{"Old.tmod": {"workshopId": "7", "title": "Old", "previewImageUrl": null, "timeUpdated": 5}}"#).unwrap();
        let (own, is_on) = Mods.read(folder.path()).unwrap();
        assert_eq!((own["Old.tmod"].release.as_str(), is_on.len()), ("5", 2));
        let theirs = Record { project: "9".into(), name: "New".into(), icon: "https://a/b".into(), release: "6".into() };
        let ours = Record { name: "Mine".into(), ..Default::default() };
        Mods.write(folder.path(), &[("New.tmod", "New", &theirs), ("Mine.tmod", "Mine", &ours)], &[("Old.tmod", "Old")]).unwrap();
        assert_eq!(store::load::<Value>(&on).unwrap(), Some(serde_json::json!(["Hand", "New", "Mine"])));
        let kept = serde_json::json!({
            "New.tmod": {"workshopId": "9", "title": "New", "previewImageUrl": "https://a/b", "timeUpdated": 6},
            "Mine.tmod": {"title": "Mine", "uploaded": true},
        });
        assert_eq!(store::load::<Value>(&records).unwrap(), Some(kept));
        fs::write(&on, "{}").unwrap();
        assert_eq!(Mods.read(folder.path()).unwrap_err().downcast::<Problem>().unwrap().key, "mods.badList");
    }

    #[test]
    fn a_page_shows_what_its_maker_typed() {
        assert_eq!(plain("*Look* at https://a.b/c-d_e, or <b>\n"), r"\*Look\* at https://a.b/c-d_e, or \<b\>".to_string() + "\n");
        assert_eq!(plain("https://a.b/)[x](https://c.d)"), r"https://a\.b/\)\[x\]\(https://c\.d\)");
    }
}
