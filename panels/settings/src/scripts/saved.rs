//! The scripts on this computer: a folder for each, with its files and a `script.json` that says what it is.
use std::{
    fs, io,
    path::{Component, Path},
    sync::LazyLock,
};

use paper::{problem::Problem, store};
use serde::{Deserialize, Serialize};

use super::{icon, language, problem};

const ABOUT: &str = "script.json";
/// What a script in TypeScript or JavaScript imports to use Paperboard.
const CLIENT: &str = "paperboard.ts";
/// What one that isn't whole yet, or not anymore, has before its name.
const HIDDEN: &str = ".";
/// The longest title, and the longest of its other words.
pub const TITLE: usize = 60;
pub const WORDS: usize = 400;
/// The largest file that's added, in bytes.
pub const LARGEST: u64 = 1024 * 1024;

/// The one that npm has, in one file.
static PAPERBOARD: LazyLock<String> = LazyLock::new(|| {
    let client = include_str!("../../../../packages/paperapi/src/client.ts").replace("\r\n", "\n");
    let import = "import { paperboardDirIn, readFileIfThere } from \"./dataDir\";\n";
    assert!(client.contains(import), "the client is in other files now");
    let head = "// Paperboard writes this file again each time that the script starts, so changes to it are lost.\n";
    [head, &client.replacen(import, "", 1), "\n", include_str!("../../../../packages/paperapi/src/dataDir.ts")].concat()
});

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Script {
    /// Its folder's name.
    #[serde(skip)]
    pub id: String,
    pub title: String,
    /// As `icon::check` has it.
    #[serde(default = "own_icon")]
    pub icon: String,
    #[serde(default)]
    pub description: String,
    /// Who or what made it, in their own words.
    #[serde(default)]
    pub made_by: String,
    /// The one that's run, in its folder.
    pub file: String,
    /// It's to run whenever Paperboard does.
    #[serde(default)]
    pub on: bool,
    /// It has run for a while, so it's one that goes on: when it ends, it isn't done.
    #[serde(default)]
    pub steady: bool,
    /// In milliseconds since 1970.
    #[serde(default)]
    pub created: u64,
}

fn own_icon() -> String {
    icon::DEFAULT.into()
}

impl Script {
    /// Tidies what someone wrote, and says what's wrong with it.
    pub fn check(&mut self) -> Result<(), Problem> {
        for (words, longest) in [(&mut self.title, TITLE), (&mut self.description, WORDS), (&mut self.made_by, WORDS)] {
            *words = words.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(longest).collect();
        }
        if self.title.is_empty() {
            return Err(problem("noTitle"));
        }
        let is_inside = Path::new(&self.file).components().all(|part| matches!(part, Component::Normal(_)));
        if self.file.is_empty() || !is_inside || [ABOUT, CLIENT].contains(&self.file.as_str()) {
            return Err(problem("badFile").with("file", &self.file));
        }
        match language::of(&self.file) {
            Some(_) => Ok(()),
            None => Err(problem("noLanguage").with("file", &self.file).with("languages", language::ALL.map(|own| own.name).join(", "))),
        }
    }
}

/// All of them, the oldest first, and those that can't be read: the folder's name, and why.
pub fn all(folder: &Path) -> (Vec<Script>, Vec<(String, Problem)>) {
    let (mut found, mut lost) = (Vec::new(), Vec::new());
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return (found, lost),
        Err(error) => return (found, vec![(String::new(), error.into())]),
    };
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                lost.push((String::new(), error.into()));
                continue;
            }
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(HIDDEN) || !entry.path().is_dir() {
            continue;
        }
        match read(&entry.path(), &name) {
            Ok(script) => found.push(script),
            Err(why) => lost.push((name, why)),
        }
    }
    found.sort_by(|a, b| (a.created, &a.id).cmp(&(b.created, &b.id)));
    lost.sort_by(|a, b| a.0.cmp(&b.0));
    (found, lost)
}

fn read(folder: &Path, id: &str) -> Result<Script, Problem> {
    // What keeps it running goes by this name
    if !paper::keep::is_name(id) {
        return Err(problem("badFolder"));
    }
    let script: Option<Script> = store::load(&folder.join(ABOUT))?;
    let mut script = Script { id: id.into(), ..script.ok_or_else(|| problem("noAbout"))? };
    script.check()?;
    Ok(script)
}

pub fn save(folder: &Path, script: &Script) -> Result<(), Problem> {
    Ok(store::save(&folder.join(&script.id).join(ABOUT), script)?)
}

/// Makes the folder of a new one, whole or not at all, and names it.
pub fn add(folder: &Path, mut script: Script, code: &str) -> Result<Script, Problem> {
    script.check()?;
    script.icon = icon::check(&script.icon)?;
    if code.len() as u64 > LARGEST {
        return Err(problem("tooLarge"));
    }
    fs::create_dir_all(folder)?;
    let first = id_of(&script.title);
    let ids = [first.clone()].into_iter().chain((2..).map(|number| format!("{first}-{number}")));
    script.id = ids.into_iter().find(|id| !folder.join(id).exists()).unwrap_or(first);
    let new = folder.join(format!("{HIDDEN}{}", script.id));
    let made = || {
        clear(&new)?;
        let file = new.join(&script.file);
        fs::create_dir_all(file.parent().unwrap_or(&new))?;
        fs::write(file, code)?;
        store::save(&new.join(ABOUT), &script)?;
        prepare(&new, &script)?;
        fs::rename(&new, folder.join(&script.id))
    };
    if let Err(error) = made() {
        // quiet: why it isn't there is said, and nobody sees what's left of it
        let _ = clear(&new);
        return Err(error.into());
    }
    Ok(script)
}

/// Puts what it uses Paperboard with beside it.
pub fn prepare(folder: &Path, script: &Script) -> io::Result<()> {
    if language::of(&script.file).is_some_and(language::Language::is_for_the_web) {
        fs::write(folder.join(CLIENT), PAPERBOARD.as_bytes())?;
    }
    Ok(())
}

/// Deletes one, with all that's in its folder.
pub fn delete(folder: &Path, id: &str) -> Result<(), Problem> {
    let gone = folder.join(format!("{HIDDEN}{id}"));
    clear(&gone)?;
    fs::rename(folder.join(id), &gone)?;
    Ok(clear(&gone)?)
}

fn clear(folder: &Path) -> io::Result<()> {
    match fs::remove_dir_all(folder) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// A folder's name from a title.
fn id_of(title: &str) -> String {
    let plain: String = title.to_lowercase().chars().map(|own| if own.is_ascii_alphanumeric() { own } else { ' ' }).collect();
    let id: String = plain.split_whitespace().collect::<Vec<_>>().join("-").chars().take(40).collect();
    let id = id.trim_end_matches('-');
    if id.is_empty() { "script".into() } else { id.into() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script(title: &str, file: &str) -> Script {
        Script { title: title.into(), icon: own_icon(), file: file.into(), ..Default::default() }
    }

    #[test]
    fn one_is_added_beside_others_and_deleted() {
        let folder = tempfile::tempdir().unwrap();
        let first = add(folder.path(), script(" Greet  players! ", "greet.ts"), "1").unwrap();
        let second = add(folder.path(), script("Greet players", "src/greet.py"), "2").unwrap();
        assert_eq!((first.id.as_str(), first.title.as_str(), second.id.as_str()), ("greet-players", "Greet players!", "greet-players-2"));
        assert!(fs::read_to_string(folder.path().join("greet-players/paperboard.ts")).unwrap().contains("export const connect"));
        assert!(!folder.path().join("greet-players-2/paperboard.ts").exists());
        assert_eq!(all(folder.path()), (vec![first.clone(), second.clone()], Vec::new()));
        delete(folder.path(), &first.id).unwrap();
        assert_eq!(all(folder.path()).0, [second]);
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn what_cannot_be_one_is_refused() {
        let folder = tempfile::tempdir().unwrap();
        let why = |title: &str, file: &str| add(folder.path(), script(title, file), "").unwrap_err().key;
        assert_eq!(why(" ", "a.ts"), "noTitle");
        assert_eq!(why("A", "../a.ts"), "badFile");
        assert_eq!(why("A", "/a.ts"), "badFile");
        assert_eq!(why("A", "paperboard.ts"), "badFile");
        assert_eq!(why("A", "a.exe"), "noLanguage");
        assert_eq!(all(folder.path()), Default::default());
        // One that someone made by hand
        fs::create_dir(folder.path().join("mine")).unwrap();
        assert_eq!(all(folder.path()).1[0].1.key, "noAbout");
        fs::write(folder.path().join("mine/script.json"), r#"{"title":"Mine","file":"a.sh"}"#).unwrap();
        assert_eq!(all(folder.path()).0[0].title, "Mine");
    }
}
