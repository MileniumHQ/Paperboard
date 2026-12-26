//! Settings that software, or what's added to it, keeps in files of its own. One that's set is written in
//! its place: the rest of the file stays as it is, comments and all.
use std::{
    fs,
    ops::Range,
    path::{Component, Path},
};

use anyhow::{Context, Result, bail, ensure};
use saphyr_parser::{Event, Parser, ScalarStyle, StrInput};
use serde_json::{Map, Value, json};

use super::options::{Kind, text};
use crate::{WORDS, words::ConfigFile};

/// A file that's larger isn't one of these.
const MOST: u64 = 2 << 20;
/// Nor is one with more in each other.
const DEEPEST: usize = 64;

pub struct File {
    /// Empty when `configs.files.<id>` says it.
    pub name: &'static str,
    pub id: &'static str,
    pub format: Format,
    /// Where it can be in the server's folder, the one that counts first. `{world}` is the world's.
    pub places: &'static [&'static str],
    /// Whatever isn't in it is as usual, so it can be made here with one setting in it. That's YAML.
    pub partial: bool,
    pub settings: &'static [Setting],
}

pub struct Setting {
    pub id: &'static str,
    /// `configs.<words>` has its `name`, what it's `about`, and what each choice is called.
    pub words: &'static str,
    /// Where in the file.
    pub path: &'static [&'static str],
    pub kind: Kind,
    /// `configs.warnings.<it>`, unless it's empty.
    pub warning: &'static str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Yaml,
    Toml,
    /// Forge's own, from before it took TOML: `B:key=true` in `category { }`.
    Forge,
}

/// A value in a file, and where it is there.
#[derive(Debug, PartialEq)]
struct Found {
    text: String,
    at: Range<usize>,
    /// It isn't a number, nor on or off.
    is_words: bool,
}

/// What's in a file of YAML.
enum Yaml {
    Nothing,
    Value(Found),
    /// Where it starts.
    Map(usize, Vec<(String, Yaml)>),
    Other,
}

impl Yaml {
    fn read(file: &str) -> Result<Self> {
        let mut events = Parser::new_from_str(file);
        while let Some(event) = events.next() {
            if matches!(event?.0, Event::DocumentStart(_)) {
                return Self::next(file, &mut events, 0);
            }
        }
        Ok(Self::Nothing)
    }

    fn next(file: &str, events: &mut Parser<'_, StrInput<'_>>, deep: usize) -> Result<Self> {
        ensure!(deep < DEEPEST, "it's too deep");
        let place = |wanted: usize| file.char_indices().nth(wanted).map_or(file.len(), |(at, _)| at);
        let (event, span) = events.next().context("it ends too soon")??;
        Ok(match event {
            Event::Scalar(own, ScalarStyle::Plain, ..) if matches!(&*own, "" | "~" | "null") => Self::Nothing,
            Event::Scalar(own, style, ..) => {
                let is_words = style != ScalarStyle::Plain || !(matches!(&*own, "true" | "false") || own.parse::<f64>().is_ok());
                Self::Value(Found { at: place(span.start.index())..place(span.end.index()), text: own.into_owned(), is_words })
            }
            Event::MappingStart(..) => {
                let mut all = Vec::new();
                while !matches!(events.peek().context("it ends too soon")??.0, Event::MappingEnd) {
                    let key = match Self::next(file, events, deep + 1)? {
                        Self::Value(own) => own.text,
                        _ => String::new(),
                    };
                    all.push((key, Self::next(file, events, deep + 1)?));
                }
                events.next();
                Self::Map(place(span.start.index()), all)
            }
            Event::SequenceStart(..) => {
                while !matches!(events.peek().context("it ends too soon")??.0, Event::SequenceEnd) {
                    Self::next(file, events, deep + 1)?;
                }
                events.next();
                Self::Other
            }
            _ => Self::Other,
        })
    }

    fn get(&self, key: &str) -> Option<&Self> {
        if let Self::Map(_, all) = self { all.iter().find(|(own, _)| own == key).map(|(_, own)| own) } else { None }
    }

    fn found(self, path: &[&str]) -> Option<Found> {
        match (self, path) {
            (Self::Value(own), []) => Some(own),
            (Self::Map(_, all), [key, rest @ ..]) => all.into_iter().find(|(own, _)| own == key)?.1.found(rest),
            _ => None,
        }
    }
}

/// `[section]`, and then `key = value`. The section is all of the path but its end.
fn toml(file: &str, path: &[&str]) -> Option<Found> {
    let (wanted, section) = path.split_last()?;
    let (section, mut now) = (section.join("."), "");
    lines(file).find_map(|(start, line)| {
        if let Some(name) = line.trim().strip_prefix('[').and_then(|own| own.strip_suffix(']')) {
            now = name.trim();
            return None;
        }
        let (_, value) = line.split_once('=').filter(|(key, _)| now == section && key.trim() == *wanted)?;
        let value = value.trim_start();
        let from = start + line.len() - value.len();
        let quoted = value.strip_prefix('"').and_then(|own| own.find('"')).map(|end| end + 2);
        let value = &value[..quoted.or_else(|| value.find('#')).unwrap_or(value.len())];
        let value = value.trim_end();
        Some(Found { text: value.trim_matches('"').into(), at: from..from + value.len(), is_words: quoted.is_some() })
    })
}

fn forge(file: &str, path: &[&str]) -> Option<Found> {
    let (wanted, category) = path.split_last()?;
    let mut inside: Vec<&str> = Vec::new();
    lines(file).find_map(|(start, line)| {
        let own = line.trim();
        if let Some(name) = own.strip_suffix('{').filter(|_| !own.starts_with('#')) {
            inside.push(name.trim().trim_matches('"'));
        } else if own == "}" {
            inside.pop();
        }
        let (key, value) = own.split_once('=')?;
        let (_, key) = key.split_once(':').filter(|(kind, _)| matches!(*kind, "B" | "I" | "D" | "S"))?;
        let end = start + line.trim_end().len();
        (key == *wanted && inside == category).then(|| Found { text: value.into(), at: end - value.len()..end, is_words: false })
    })
}

/// Each with where it starts.
fn lines(file: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut end = 0;
    file.split_inclusive('\n').map(move |line| {
        end += line.len();
        (end - line.len(), line)
    })
}

impl Setting {
    fn find(&self, file: &str, format: Format) -> Result<Option<Found>> {
        Ok(match format {
            Format::Yaml => Yaml::read(file)?.found(self.path),
            Format::Toml => toml(file, self.path),
            Format::Forge => forge(file, self.path),
        })
    }

    /// The file with this in it.
    fn set(&self, file: &str, own: &File, value: &Value) -> Result<String> {
        let value = text(value);
        if let Some(Found { at, is_words, .. }) = self.find(file, own.format)? {
            let value = match own.format {
                Format::Yaml if is_words => words(&value),
                Format::Toml if is_words => json!(value).to_string(),
                _ => value,
            };
            return Ok([&file[..at.start], &value, &file[at.end..]].concat());
        }
        ensure!(own.partial, "it has no {}", self.path.join("."));
        let whole = Yaml::read(file)?;
        // What's there of the way to it
        let (mut inside, mut into) = (&whole, 0);
        while let Some(next) = inside.get(self.path[into]) {
            (inside, into) = (next, into + 1);
            if into == self.path.len() || !matches!(inside, Yaml::Map(..) | Yaml::Nothing) {
                bail!("{} is something else", self.path[..into].join("."));
            }
        }
        let (at, indent) = match inside {
            Yaml::Map(at, _) => {
                let line = file[..*at].rfind('\n').map_or(0, |end| end + 1);
                ensure!(file[line..*at].trim().is_empty(), "{} is in one line", self.path[..into].join("."));
                (line, &file[line..*at])
            }
            Yaml::Nothing if into == 0 => (file.len(), ""),
            _ => bail!("{} is empty", self.path[..into].join(".")),
        };
        let mut new = if file[..at].is_empty() || file[..at].ends_with('\n') { String::new() } else { "\n".into() };
        let last = self.path.len() - 1;
        for (deep, key) in self.path[into..].iter().enumerate() {
            let is_words = matches!(self.kind, Kind::Pick { .. } | Kind::Text { .. });
            let value = if into + deep < last { String::new() } else { format!(" {}", if is_words { words(&value) } else { value.clone() }) };
            new += &format!("{indent}{}{key}:{value}\n", "  ".repeat(deep));
        }
        Ok([&file[..at], &new, &file[at..]].concat())
    }
}

/// How YAML has what's no number, nor on or off. In quotes, unless it's taken for words anyway.
fn words(value: &str) -> String {
    let is_name = value.starts_with(|own: char| own.is_ascii_alphabetic()) && value.chars().all(|own| own.is_ascii_alphanumeric() || "_.-".contains(own));
    // To some that read it, these mean something else
    let is_other = ["true", "false", "null", "yes", "no", "on", "off", "y", "n"].iter().any(|own| value.eq_ignore_ascii_case(own));
    if is_name && !is_other { value.into() } else { json!(value).to_string() }
}

impl File {
    /// What people know it by.
    pub fn called(&self, lang: &str) -> String {
        if self.name.is_empty() { WORDS.get(lang, &format!("configs.files.{}", self.id), &[]) } else { self.name.into() }
    }

    /// Where it is from the server's folder, or `None` when it isn't there.
    fn place(&self, folder: &Path, world: &str) -> Option<String> {
        self.at(world).find(|own| folder.join(own).is_file())
    }

    fn at(&self, world: &str) -> impl Iterator<Item = String> {
        // A world is one folder in the server's
        let is_one = matches!(Path::new(world).components().collect::<Vec<_>>()[..], [Component::Normal(_)]);
        self.places.iter().filter(move |own| is_one || !own.contains("{world}")).map(move |own| own.replace("{world}", world))
    }

    /// How it's set. A setting that this version's file doesn't have isn't among them.
    pub fn read(&self, folder: &Path, world: &str) -> ConfigFile {
        let at = self.place(folder, world);
        let (made, path) = (at.is_some(), at.or_else(|| self.at(world).next()).unwrap_or_default());
        let mut own = ConfigFile { id: self.id.into(), path, made, ..Default::default() };
        if !made && !self.partial {
            return own;
        }
        match if made { load(&folder.join(&own.path)) } else { Ok(String::new()) }.and_then(|file| self.values(&file)) {
            Ok(all) => own.all = all,
            Err(error) => own.trouble = Some(format!("{error:#}")),
        }
        own
    }

    fn values(&self, file: &str) -> Result<Map<String, Value>> {
        let mut all = Map::new();
        for own in self.settings {
            let plain = |text: String| match (own.kind, text.trim().parse::<f64>()) {
                // Software writes whole ones as 100.0 too
                (Kind::Number { .. }, Ok(number)) => number.to_string(),
                _ => text,
            };
            let found = own.find(file, self.format)?.map(|own| Value::from(plain(own.text)));
            // One that can't be what it is comes as the text that's there
            let value = found.map(|found| own.kind.fit(&found).unwrap_or(found)).or_else(|| self.partial.then(|| own.kind.usual()));
            all.extend(value.map(|value| (own.id.to_string(), value)));
        }
        Ok(all)
    }

    /// `None` when the software has to make it first.
    pub fn set(&self, folder: &Path, world: &str, setting: &Setting, value: &Value) -> Result<Option<()>> {
        let at = self.place(folder, world);
        if at.is_none() && !self.partial {
            return Ok(None);
        }
        let at = folder.join(at.or_else(|| self.at(world).next()).unwrap_or_default());
        let file = if at.exists() { load(&at)? } else { String::new() };
        let write = || {
            fs::create_dir_all(at.parent().unwrap_or(folder))?;
            let new = at.with_extension("new");
            fs::write(&new, setting.set(&file, self, value)?)?;
            Ok::<_, anyhow::Error>(fs::rename(&new, &at)?)
        };
        write().with_context(|| at.display().to_string()).map(Some)
    }
}

fn load(path: &Path) -> Result<String> {
    ensure!(fs::metadata(path)?.len() <= MOST, "it's too large to be one of these");
    Ok(fs::read_to_string(path)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn own(id: &'static str, path: &'static [&'static str], kind: Kind) -> Setting {
        Setting { id, words: "", path, kind, warning: "" }
    }

    const fn file(format: Format, places: &'static [&'static str], partial: bool, settings: &'static [Setting]) -> File {
        File { name: "It", id: "it", format, places, partial, settings }
    }

    /// Sets one after the other, and has what's in the file then.
    fn set(own: &File, folder: &Path, changes: &[(&str, Value)]) -> String {
        for (id, value) in changes {
            let setting = own.settings.iter().find(|own| own.id == *id).unwrap();
            own.set(folder, "world", setting, value).unwrap().unwrap();
        }
        fs::read_to_string(folder.join(own.read(folder, "world").path)).unwrap()
    }

    const NUMBER: Kind = Kind::Number { least: -1, most: 100, usual: 8 };
    const WORDS: Kind = Kind::Text { usual: ".", optional: true, longest: 16 };

    #[test]
    fn a_value_in_yaml_is_set_where_it_is_and_the_rest_stays() {
        const OWN: File = file(
            Format::Yaml,
            &["it.yml"],
            false,
            &[
                own("mode", &["a-b", "x-ray", "mode"], Kind::Pick { of: &["1", "2"], usual: "1" }),
                own("on", &["a-b", "x-ray", "on"], Kind::Switch { usual: false }),
                own("far", &["a-b", "far"], NUMBER),
                own("radius", &["world", "radius"], Kind::Decimal { least: 0., most: 16., usual: 0. }),
                own("kind", &["world", "kind"], WORDS),
                own("name", &["world", "name"], WORDS),
                own("new", &["world", "new"], NUMBER),
            ],
        );
        let folder = tempfile::tempdir().unwrap();
        let at = folder.path().join("it.yml");
        let text = "# é: which is long\n_version: 31\na-b:\n  # mode: 5\n  x-ray:\n    blocks:\n    - mode\n    - a: {mode: 7}\n    mode: 1 # as before\n    on: false\n  \
                    far: default\nworld:\n    radius: 0.5\n    kind: VANILLA\n    name: 'it''s'\n    mode: 9\n";
        fs::write(&at, text.replace('\n', "\r\n")).unwrap();
        let read = OWN.read(folder.path(), "world");
        assert!(read.made && read.path == "it.yml" && read.trouble.is_none(), "{read:?}");
        // What isn't in it isn't there, and what can't be is as it is
        assert_eq!(Value::from(read.all), json!({ "mode": "1", "on": false, "far": "default", "radius": 0.5, "kind": "VANILLA", "name": "it's" }));
        let changes =
            [("mode", json!("2")), ("on", json!(true)), ("far", json!(-1)), ("radius", json!(3.0)), ("kind", json!("no")), ("name", json!("a: \"b\" #"))];
        let wanted = text
            .replace("mode: 1", "mode: 2")
            .replace("on: false", "on: true")
            .replace("far: default", "far: \"-1\"")
            .replace("0.5", "3")
            .replace("VANILLA", "\"no\"")
            .replace("'it''s'", r##""a: \"b\" #""##);
        assert_eq!(set(&OWN, folder.path(), &changes), wanted.replace('\n', "\r\n"));
        let is = |id: &str| OWN.read(folder.path(), "world").all[id].clone();
        assert_eq!((is("far"), is("kind"), is("name")), (json!(-1), json!("no"), json!("a: \"b\" #")));
        assert!(OWN.set(folder.path(), "world", &OWN.settings[6], &json!(1)).is_err());
        fs::write(&at, "a-b:\n  far: 100.0\n").unwrap();
        assert_eq!(is("far"), json!(100));
        fs::write(&at, "a: [\nb: }").unwrap();
        assert!(OWN.read(folder.path(), "world").trouble.is_some());
    }

    #[test]
    fn one_that_can_be_partial_is_made_and_gets_what_it_lacks() {
        const OWN: File = file(
            Format::Yaml,
            &["plugins/It/config.yml"],
            true,
            &[own("port", &["bedrock", "port"], NUMBER), own("deep", &["bedrock", "more", "port"], NUMBER), own("prefix", &["prefix"], WORDS)],
        );
        let folder = tempfile::tempdir().unwrap();
        let read = OWN.read(folder.path(), "world");
        assert_eq!((read.made, Value::from(read.all)), (false, json!({ "port": 8, "deep": 8, "prefix": "." })));
        assert_eq!(set(&OWN, folder.path(), &[("port", json!(9))]), "bedrock:\n  port: 9\n");
        let whole = "bedrock:\n  more:\n    port: 1\n  port: 9\n";
        assert_eq!(set(&OWN, folder.path(), &[("deep", json!(1))]), whole);
        assert_eq!(set(&OWN, folder.path(), &[("prefix", json!(""))]), format!("prefix: \"\"\n{whole}"));
        // What a comment or the end of a line does
        fs::write(folder.path().join("plugins/It/config.yml"), "# own\nbedrock:\n    # its\n    port: 9").unwrap();
        assert_eq!(set(&OWN, folder.path(), &[("deep", json!(1)), ("port", json!(2))]), "# own\nbedrock:\n    # its\n    more:\n      port: 1\n    port: 2");
        // What's in the way of it isn't lost
        for other in ["bedrock: 5\n", "bedrock: {port: 1}\n", "- bedrock\n"] {
            fs::write(folder.path().join("plugins/It/config.yml"), other).unwrap();
            assert!(OWN.set(folder.path(), "world", &OWN.settings[1], &json!(1)).is_err(), "{other}");
        }
    }

    #[test]
    fn a_value_in_the_files_of_forge_is_set_where_it_is() {
        const TOML: File = file(
            Format::Toml,
            &["{world}/own.toml", "own.toml"],
            false,
            &[own("on", &["server", "on"], Kind::Switch { usual: false }), own("name", &["name"], WORDS), own("server", &["server"], WORDS)],
        );
        let folder = tempfile::tempdir().unwrap();
        fs::create_dir(folder.path().join("world")).unwrap();
        fs::write(folder.path().join("own.toml"), "on = 1\n#name = 2\nname = \"a # b\" # why\n[client]\n  on = 3\n[server]\n\t#Range\n\ton = false # so\n")
            .unwrap();
        assert_eq!(Value::from(TOML.read(folder.path(), "world").all), json!({ "on": false, "name": "a # b" }));
        assert_eq!(
            set(&TOML, folder.path(), &[("on", json!(true)), ("name", json!("c"))]),
            "on = 1\n#name = 2\nname = \"c\" # why\n[client]\n  on = 3\n[server]\n\t#Range\n\ton = true # so\n"
        );
        // The world's own counts instead, and only a world's
        fs::write(folder.path().join("world/own.toml"), "[server]\non = false\n").unwrap();
        assert_eq!(TOML.read(folder.path(), "world").path, "world/own.toml");
        assert_eq!(TOML.read(folder.path(), "../world").path, "own.toml");

        const BEFORE: File = file(
            Format::Forge,
            &["forge.cfg"],
            false,
            &[
                own("on", &["general", "on"], Kind::Switch { usual: false }),
                own("share", &["general", "share"], Kind::Decimal { least: 0., most: 1., usual: 0. }),
            ],
        );
        let text = "# Configuration file\r\n\r\ngeneral {\r\n    # why {\r\n    B:on=false\r\n    D:share=0.1\r\n    more {\r\n        B:on=true\r\n    }\r\n}\r\nother {\r\n    B:on=true\r\n}\r\n";
        fs::write(folder.path().join("forge.cfg"), text).unwrap();
        assert_eq!(Value::from(BEFORE.read(folder.path(), "world").all), json!({ "on": false, "share": 0.1 }));
        assert_eq!(set(&BEFORE, folder.path(), &[("on", json!(true)), ("share", json!(0.25))]), text.replacen("on=false", "on=true", 1).replace("0.1", "0.25"));
    }
}
