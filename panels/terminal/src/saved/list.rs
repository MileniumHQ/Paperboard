//! The commands themselves, which all computers share.
use anyhow::Result;
use paper::{panel::Panel, problem::Problem};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{WORDS, now};

pub const LONGEST: usize = 4096;
pub const LONGEST_NAME: usize = 48;
pub const MOST: usize = 32;
/// What each is shared as, with its ID after this.
const SHARED: &str = "commands/";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Saved {
    pub id: String,
    /// Its name, or what it runs.
    pub label: String,
    pub command: String,
}

#[derive(Serialize, Deserialize)]
struct Shared {
    label: String,
    command: String,
    /// They're in this order.
    place: i64,
}

fn shared(panel: &Panel) -> impl Iterator<Item = (&str, Shared)> {
    let all = panel.shared().range(SHARED.to_string()..).map_while(|(key, value)| Some((key.strip_prefix(SHARED)?, value)));
    all.filter_map(|(id, value)| Some((id, Shared::deserialize(value).ok()?)))
}

pub fn list(panel: &Panel) -> Vec<Saved> {
    let mut all: Vec<_> = shared(panel).collect();
    all.sort_by_key(|(_, own)| own.place);
    all.into_iter().map(|(id, Shared { label, command, .. })| Saved { id: id.into(), label, command }).collect()
}

fn add(panel: &mut Panel, id: &str, label: String, command: String) {
    let place = shared(panel).map(|(_, own)| own.place).max().unwrap_or_default() + 1;
    panel.share(&format!("{SHARED}{id}"), json!(Shared { label, command, place }));
}

/// What's kept of a name and a command that someone wrote.
fn checked(name: &str, command: &str, lang: &str) -> Result<(String, String), Problem> {
    let (name, command) = (name.trim(), command.trim());
    let wrong = |key| Err(Problem::new(&WORDS, key));
    let too_long = |key, max: usize| Err(Problem::new(&WORDS, key).with("max", max));
    match () {
        () if command.is_empty() => return wrong("commandRequired"),
        () if command.chars().count() > LONGEST => return too_long("commandTooLong", LONGEST),
        () if command.contains('\0') => return wrong("commandNul"),
        () if name.contains(char::is_control) => return wrong("nameControl"),
        () if name.chars().count() > LONGEST_NAME => return too_long("nameTooLong", LONGEST_NAME),
        () => {}
    }
    let first = command.lines().next().unwrap_or_default().replace(char::is_control, " ");
    let label = match (name, first.trim()) {
        ("", "") => WORDS.get(lang, "savedCommands.fallbackName", &[]),
        ("", first) => first.chars().take(LONGEST_NAME).collect(),
        (name, _) => name.into(),
    };
    Ok((label, command.into()))
}

/// Keeps one more, and returns its ID.
pub fn keep(panel: &mut Panel, name: &str, command: &str, lang: &str) -> Result<String, Problem> {
    let (label, command) = checked(name, command, lang)?;
    if list(panel).len() >= MOST {
        return Err(Problem::new(&WORDS, "tooMany").with("max", MOST));
    }
    let mut random = [0; 4];
    getrandom::fill(&mut random).map_err(Problem::system)?;
    let id = format!("cmd_{}{:08x}", now(), u32::from_le_bytes(random));
    add(panel, &id, label, command);
    Ok(id)
}

pub fn forget(panel: &mut Panel, id: &str) {
    panel.share(&format!("{SHARED}{id}"), Value::Null);
}

/// TODO(remove after v0.6): v0.4 had the list in each computer's own file.
pub fn take_over(panel: &mut Panel, commands: &Value) {
    for own in commands.as_array().into_iter().flatten() {
        let text = |key: &str| own[key].as_str().unwrap_or_default().to_string();
        let id = text("id");
        if id.starts_with("cmd_") && !panel.shared().contains_key(&format!("{SHARED}{id}")) {
            add(panel, &id, text("label"), text("command"));
        }
    }
}
