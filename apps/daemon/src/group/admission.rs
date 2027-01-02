//! What another computer's lines may change here. Being on the list is being trusted, so this is
//! where trust is given: nothing gets into the list but as `Admitted`, and only this file makes one.
//!
//! Pairing lets a computer in by itself. Any other line that would let one in, a new one or a new
//! life of one that was removed, needs the vouch of a computer on the list, signed for that life.
//! So a removed computer can't raise its own line past its removal, and neither can one that
//! hasn't heard of the removal, since it never vouched for that life.
use std::collections::{BTreeMap, BTreeSet, btree_map::Entry};

use serde_json::Value;

use crate::cloud::lines;

use super::{
    door::{Cert, vouches},
    list::{Line, Lines},
    pairing::Paired,
};

pub const COMPUTER: &str = "computer/";
pub const PANEL: &str = "panel/";
/// Which version of a panel runs somewhere. v0.5 hands these on without knowing them.
pub const RUNS: &str = "runs/";
/// A panel that someone uploaded: the same one is on every computer.
pub const UPLOAD: &str = "upload/";
pub const LOCATION: &str = "location/";
pub const HOME: &str = "home/";
pub const CLOUD: &str = "cloud/";
pub const VOUCH: &str = "vouch/";

/// Lines as another computer said them. Each could be there, but none is believed yet.
pub struct Handed(Vec<Line>);

/// Lines that may be in the list.
pub struct Admitted(Vec<Line>);

impl Admitted {
    pub fn into_lines(self) -> Vec<Line> {
        self.0
    }
}

impl Handed {
    /// Leaves out, aloud, what makes no sense.
    pub fn read(lines: Value) -> Self {
        let lines = if let Value::Array(lines) = lines { lines } else { Vec::new() };
        let read = |line: Value| {
            let key: String = line["key"].as_str().unwrap_or("one without a name").chars().take(100).collect();
            let line = serde_json::from_value::<Line>(line).ok().filter(|line| line.fits() && makes_sense(line));
            if line.is_none() {
                eprintln!("papercrane: a line of the shared list makes no sense and is left out: {key}");
            }
            line
        };
        Self(lines.into_iter().filter_map(read).collect())
    }

    pub fn iter(&self) -> impl Iterator<Item = &Line> {
        self.0.iter()
    }

    pub fn find(&self, key: &str) -> Option<&Line> {
        self.iter().find(|line| line.key == key)
    }

    pub fn only(self, which: impl Fn(&Line) -> bool) -> Self {
        Self(self.0.into_iter().filter(which).collect())
    }

    /// All of these, on the word of whoever typed or showed the code.
    pub fn paired(self, _: &Paired) -> Admitted {
        Admitted(self.0)
    }

    /// Those of these that may stand beside `known`. `from` is the listed computer that said them.
    pub fn admit(self, known: &Lines, from: &str) -> Admitted {
        let lets_in = |line: &Line| line.key.starts_with(COMPUTER) && !line.gone && known.get(&line.key).is_none_or(|known| line.life > known.life);
        let (asking, plain): (Vec<Line>, Vec<Line>) = self.0.into_iter().partition(lets_in);
        if asking.is_empty() {
            return Admitted(plain);
        }
        let mut listed: BTreeSet<&str> = known.values().filter(|line| !line.gone).filter_map(print_of).collect();
        // A removal among these counts first
        let removed = |line: &&Line| line.gone && known.get(&line.key).is_none_or(|known| line.wins(known));
        for print in plain.iter().filter(removed).filter_map(print_of) {
            listed.remove(print);
        }
        let mut certs: BTreeMap<&str, Cert> = BTreeMap::new();
        for line in known.values().chain(&asking).chain(&plain) {
            if let Some(print) = print_of(line)
                && let Entry::Vacant(place) = certs.entry(print)
                && let Some(cert) = cert_of(line)
            {
                place.insert(cert);
            }
        }
        let words: Vec<Vouch> = plain.iter().filter_map(Vouch::read).collect();
        // TODO(remove after v0.7): v0.5.0 vouches for nobody. Such a computer is taken at its word
        // for one in its first life that was never heard of here, and never for itself
        let vouches_never = listed.contains(from) && !words.iter().any(|word| word.by == from);
        let mut inside: Vec<bool> =
            asking.iter().map(|line| vouches_never && line.life == 1 && print_of(line) != Some(from) && !known.contains_key(&line.key)).collect();
        listed.extend(asking.iter().zip(&inside).filter(|(_, inside)| **inside).filter_map(|(line, _)| print_of(line)));
        // One that's let in can vouch for the next
        loop {
            let next = asking.iter().enumerate().find(|(place, line)| {
                !inside[*place]
                    && words.iter().any(|word| {
                        Some(word.about) == print_of(line)
                            && word.life == line.life
                            && listed.contains(word.by)
                            && certs.get(word.by).is_some_and(|cert| vouches(cert, word.about, word.life, word.signature))
                    })
            });
            let Some((place, line)) = next else { break };
            inside[place] = true;
            listed.extend(print_of(line));
        }
        drop((listed, certs, words));
        let let_in = asking.into_iter().zip(inside).filter_map(|(line, inside)| inside.then_some(line));
        let let_in: Vec<Line> = let_in.collect();
        Admitted(plain.into_iter().chain(let_in).collect())
    }
}

/// The computer a line is about.
pub fn print_of(line: &Line) -> Option<&str> {
    line.key.strip_prefix(COMPUTER)
}

pub fn cert_of(line: &Line) -> Option<Cert> {
    Cert::read(line.value["cert"].as_str()?).ok()
}

/// One computer's word that another is on the list, in one life of its line.
pub struct Vouch<'a> {
    pub about: &'a str,
    pub by: &'a str,
    pub life: u64,
    signature: &'a str,
}

impl<'a> Vouch<'a> {
    pub fn read(line: &'a Line) -> Option<Self> {
        let (about, by) = line.key.strip_prefix(VOUCH)?.split_once('/')?;
        let print = |text: &str| text.len() == 64 && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
        let value = line.value.as_object().filter(|value| value.len() == 1)?;
        let signature = value["sig"].as_str().filter(|text| text.len() == 86)?;
        (print(about) && print(by) && about != by && !line.gone).then_some(Self { about, by, life: line.life, signature })
    }
}

/// Whether a line can say what its name promises. One of a kind this version doesn't know is kept
/// and handed on.
fn makes_sense(line: &Line) -> bool {
    let value = &line.value;
    let text = |value: &Value, most: usize| value.as_str().is_some_and(|text| (1..=most).contains(&text.encode_utf16().count()));
    let maybe = |name: &str, fits: &dyn Fn(&Value) -> bool| value.get(name).is_none_or(fits);
    if let Some(print) = print_of(line) {
        return text(&value["name"], 256)
            && !value["name"].as_str().is_some_and(|name| name.chars().any(char::is_control))
            && text(&value["cert"], 8192)
            && value["port"].as_u64().is_some_and(|port| (1..=65535).contains(&port))
            && value["hosts"].as_array().is_some_and(|hosts| hosts.len() <= 8 && hosts.iter().all(|host| text(host, 256)))
            && maybe("icon", &|icon| text(icon, 250))
            && maybe("customIcon", &|icon| icon.is_null() || text(icon, 250))
            && (value.get("cloud").is_none() || lines::facts(line).is_some())
            && maybe("stopped", &|stopped| *stopped == true)
            && cert_of(line).is_some_and(|cert| cert.print == print);
    }
    if let Some(id) = line.key.strip_prefix(PANEL) {
        // `true` is from v0.4, which names no version
        return is_panel_id(id) && (*value == true || text(&value["version"], 32));
    }
    // It's part of a path when it's asked for
    let build = |value: &Value| text(value, 64) && value.as_str().is_some_and(|own| own.bytes().all(|byte| byte.is_ascii_hexdigit()));
    if let Some(id) = line.key.strip_prefix(RUNS) {
        return is_panel_id(id) && text(&value["version"], 32) && maybe("build", &build);
    }
    if let Some(id) = line.key.strip_prefix(UPLOAD) {
        return is_panel_id(id) && text(&value["version"], 32) && build(&value["build"]) && text(&value["system"], 32);
    }
    if let Some(id) = line.key.strip_prefix(LOCATION) {
        return value["id"] == id && !id.is_empty();
    }
    if let Some(layout) = line.key.strip_prefix(HOME) {
        return ["window", "phone"].contains(&layout) && value.is_object();
    }
    if line.key.starts_with(VOUCH) {
        return Vouch::read(line).is_some();
    }
    !line.key.starts_with(CLOUD) || lines::makes_sense(line)
}

/// A panel's ID names its folder, so what isn't one is never used as one.
pub fn is_panel_id(id: &str) -> bool {
    let part = |part: &str| {
        part.starts_with(|first: char| first.is_ascii_lowercase() || first.is_ascii_digit())
            && part.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
    };
    id.len() <= 128
        && id.split('.').all(part)
        && !["library", "settings", "landing", "app-settings", "crane_version", "default"].contains(&id)
        && !id.starts_with("shell-")
}
