//! `PalWorldSettings.ini`, which has everything in one line: `OptionSettings=(ExpRate=1.000000,ServerName="Mine",…)`.
//! What isn't changed stays as it's written there.
use std::{
    fs, io,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};

use crate::{WORDS, games::keep_private};

const SECTION: &str = "[/Script/Pal.PalGameWorldSettings]";
const LINE: &str = "OptionSettings=";

/// How a setting is written there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Text,
    Switch,
    Decimal,
    Whole,
    /// One of the game's own words.
    Name,
}

pub struct Ini {
    path: PathBuf,
    lines: Vec<String>,
    /// As they're written, in the order they're in.
    all: Vec<(String, String)>,
}

fn read(path: &Path) -> Result<Option<String>> {
    match fs::read_to_string(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        text => text.map(Some).with_context(|| path.display().to_string()),
    }
}

/// What's between the commas that are in no quotes and no parentheses. `None` when some of those aren't closed.
fn parts(text: &str) -> Option<Vec<&str>> {
    let (mut all, mut from, mut quoted, mut depth) = (Vec::new(), 0, false, 0);
    for (at, own) in text.char_indices() {
        match own {
            '"' => quoted = !quoted,
            '(' if !quoted => depth += 1,
            ')' if !quoted => depth -= 1,
            ',' if !quoted && depth == 0 => {
                all.push(&text[from..at]);
                from = at + 1;
            }
            _ => {}
        }
    }
    all.extend((from < text.len()).then(|| &text[from..]));
    (!quoted && depth == 0).then_some(all)
}

/// Whether this can be in the quotes there. Nothing in it can stand for a quote.
pub fn is_text(text: &str) -> bool {
    !text.contains(['"', '\\']) && !text.contains(char::is_control)
}

impl Ini {
    fn of(path: &Path, text: &str, lang: &str) -> Result<Self> {
        let say = |words: &str| WORDS.get(lang, &format!("palworld.ini.{words}"), &[]);
        let lines: Vec<String> = text.trim_start_matches('\u{feff}').lines().map(String::from).collect();
        let own = lines.iter().find_map(|own| own.strip_prefix(LINE)).with_context(|| say("noOptionSettings"))?.trim();
        let own = own.strip_prefix('(').and_then(|own| own.strip_suffix(')')).with_context(|| say("notWrapped"))?;
        let one = |part: &str| match part.split_once('=') {
            Some((key, value)) if !key.trim().is_empty() => Ok((key.trim().to_string(), value.to_string())),
            _ => bail!(WORDS.get(lang, "palworld.ini.noValue", &[("entry", &part)])),
        };
        let all = parts(own).with_context(|| say("unclosed"))?.into_iter().map(one).collect::<Result<_>>()?;
        Ok(Self { path: path.into(), lines, all })
    }

    /// The server's own, or before there's one what it's made from. `None` when that isn't here either.
    pub fn load(path: &Path, first: &Path, lang: &str) -> Result<Option<Self>> {
        if let Some(text) = read(path)? {
            return Self::of(path, &text, lang).map(Some);
        }
        let Some(text) = read(first)? else { return Ok(None) };
        // These only say that nothing is read from that file
        let text: Vec<&str> = text.lines().filter(|own| !own.starts_with(';') && !own.is_empty()).collect();
        Self::of(path, &text.join("\n"), lang).map(Some)
    }

    /// As it's written.
    pub fn raw(&self, key: &str) -> Option<&str> {
        self.all.iter().find(|(own, _)| own == key).map(|(_, value)| value.trim())
    }

    /// One that isn't what it should be comes as the text that's there.
    pub fn get(&self, key: &str, kind: Kind) -> Option<Value> {
        let own = self.raw(key)?;
        let read = match kind {
            Kind::Text if own.is_empty() => Some(json!("")),
            Kind::Text => own.strip_prefix('"').and_then(|own| own.strip_suffix('"')).map(Value::from),
            Kind::Switch => own.to_ascii_lowercase().parse().ok().map(Value::Bool),
            // Those that are whole are written with decimals too
            Kind::Decimal | Kind::Whole => own.parse().ok().map(|own: f64| if own.fract() == 0. { json!(own as i64) } else { json!(own) }),
            Kind::Name => Some(own.into()),
        };
        Some(read.unwrap_or_else(|| own.into()))
    }

    pub fn put(&mut self, key: &str, raw: String) {
        match self.all.iter_mut().find(|(own, _)| own == key) {
            Some((_, value)) => *value = raw,
            None => self.all.push((key.into(), raw)),
        }
    }

    pub fn set(&mut self, key: &str, kind: Kind, value: &Value) -> Result<()> {
        let raw = match (kind, value) {
            (Kind::Text, Value::String(own)) if is_text(own) => format!("\"{own}\""),
            (Kind::Switch, Value::Bool(own)) => if *own { "True" } else { "False" }.into(),
            (Kind::Decimal, own) => format!("{:.6}", own.as_f64().with_context(|| format!("{key} is no number"))?),
            (Kind::Whole, own) => own.as_i64().with_context(|| format!("{key} is no number"))?.to_string(),
            (Kind::Name, Value::String(own)) if own.bytes().all(|own| own.is_ascii_alphanumeric() || own == b'_') => own.clone(),
            _ => bail!("{key} can't be written there"),
        };
        self.put(key, raw);
        Ok(())
    }

    /// Only this account can read it, as it has passwords while the server starts.
    pub fn save(&self) -> Result<()> {
        let all: Vec<String> = self.all.iter().map(|(key, value)| format!("{key}={value}")).collect();
        let line = format!("{LINE}({})", all.join(","));
        let mut lines = self.lines.clone();
        match lines.iter_mut().find(|own| own.starts_with(LINE)) {
            Some(own) => *own = line,
            None => lines.extend([SECTION.into(), line]),
        }
        let text = lines.join("\n");
        fs::create_dir_all(self.path.parent().context("it's in no folder")?)?;
        let new = self.path.with_extension("new");
        keep_private(&new, &format!("{}\n", text.trim_end()))?;
        fs::rename(&new, &self.path).with_context(|| self.path.display().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_is_set_changes() {
        let folder = tempfile::tempdir().unwrap();
        let (path, first) = (folder.path().join("Config/own.ini"), folder.path().join("first.ini"));
        assert!(Ini::load(&path, &first, "en").unwrap().is_none());
        let rest = r#"CrossplayPlatforms=(Steam,Xbox),Region="",DenyTechnologyList=,Odd="a, (b)=c""#;
        fs::write(&first, format!("; A sample.\r\n\r\n{SECTION}\r\n{LINE}(ExpRate=1.000000,ServerName=\"Mine\",bIsPvP=False,{rest})\r\n")).unwrap();
        let mut ini = Ini::load(&path, &first, "en").unwrap().unwrap();
        assert_eq!((ini.get("ExpRate", Kind::Decimal), ini.get("bIsPvP", Kind::Switch)), (Some(json!(1)), Some(json!(false))));
        assert_eq!((ini.get("Odd", Kind::Text), ini.get("None", Kind::Text)), (Some(json!("a, (b)=c")), None));
        assert_eq!(ini.get("ServerName", Kind::Decimal), Some(json!("\"Mine\"")));
        ini.set("ExpRate", Kind::Decimal, &json!(2.5)).unwrap();
        ini.set("ServerName", Kind::Text, &json!("L'\u{ee}le (2), oui")).unwrap();
        ini.set("RESTAPIPort", Kind::Whole, &json!(8212)).unwrap();
        assert!(ini.set("ServerName", Kind::Text, &json!("a\",AdminPassword=\"b")).is_err());
        ini.save().unwrap();
        let wanted = format!("{SECTION}\n{LINE}(ExpRate=2.500000,ServerName=\"L'\u{ee}le (2), oui\",bIsPvP=False,{rest},RESTAPIPort=8212)\n");
        assert_eq!(fs::read_to_string(&path).unwrap(), wanted);
        assert_eq!(Ini::load(&path, &first, "en").unwrap().unwrap().get("ExpRate", Kind::Decimal), Some(json!(2.5)));

        for own in ["", "OptionSettings=", "OptionSettings=(a=(b)", "OptionSettings=(a=\"b)", "OptionSettings=(a)"] {
            assert!(Ini::of(&path, own, "en").is_err(), "{own}");
        }
    }
}
