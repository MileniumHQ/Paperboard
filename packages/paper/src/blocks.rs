//! Blocks: what a panel can do, know and tell, for whoever isn't a person at one of its windows, such
//! as an agent, a script or Home.
//!
//! Whoever uses them opens a line to a panel, on any computer, with an `OpenView` that has `by`. On it
//! goes a `BlockAsk` one way and `BlockAnswer`s the other, all plain JSON. The daemon starts the panel
//! for it, and doesn't look at what's said.
//!
//! - There are four kinds: a command does something, a value is read, an event tells that something
//!   happened, and a type says what the others take and give.
//! - A block goes by its ID, which only one command, value or event of a panel has. A type is named
//!   `type.id`. What one is about, such as a server, is among its inputs.
//! - Only Bot Creator still has blocks of a project, which are named `project/id`. Each has a set, and
//!   can be used in the projects that have that.
//! - What's said of one is English, in the code beside it: agents and scripts read it. Errors are in the
//!   language of whoever asks, as they can end up before a person.
//! - Types are `text`, `number`, `boolean`, `timestamp` and `duration` (milliseconds), `color`
//!   (`#rrggbb`), `url`, `file` and `image` (a `BlockFile`), `secret` (`{"secret": text}`) and `any`,
//!   one of the panel's own by its ID, another panel's as `panel:id`, or `list<…>` of those.
//! - A type of `text` with fields is a thing that's known by its ID, such as a server: its first field.
//!   A value gives all of it, and an event can tell just its ID. An input takes either, or its name when
//!   only one is called that.
//! - Whoever shows, logs or saves a value leaves out what's secret in it.
use std::{
    collections::HashMap,
    future::Future,
    path::Path,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::{oneshot, watch};

use crate::{
    Frame, FrameKind, PanelInfo, WidgetSize,
    files::{Fetcher, GIVEN, Incoming},
    lang::{Strings, size},
    link::Sender,
    message::WORDS,
    problem::Problem,
};

/// Paperboard's own blocks, which the daemon answers on every computer.
pub const PAPERBOARD: &str = "dev.paperboard.self";

/// What a panel is asked on such a line.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockAsk {
    /// Numbered by whoever asks.
    pub ask: u32,
    /// The language of any words in the answer.
    #[serde(default)]
    pub lang: String,
    pub want: BlockWant,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BlockWant {
    /// All there is: an `Offer` happens now, and again whenever it changed, until it's stopped.
    List,
    /// Runs a command. What it gives comes with `Done`.
    Run {
        block: String,
        #[serde(default)]
        inputs: Map<String, Value>,
    },
    /// Reads a value.
    Read {
        block: String,
        #[serde(default)]
        inputs: Map<String, Value>,
    },
    /// What an input can be now, as `Choice`s. `inputs` are the others, as far as they're known.
    Choices {
        block: String,
        input: String,
        #[serde(default)]
        inputs: Map<String, Value>,
    },
    /// The values that there are of a type now, as `Choice`s.
    Values { block: String },
    /// A field of a type's value that isn't in the value itself.
    Field { block: String, field: String, value: Value },
    /// Tells each time that an event happens, with its values, or that a value changed, until it's
    /// stopped. `inputs` are what some of an event's values have to be.
    Listen {
        block: String,
        #[serde(default)]
        inputs: Map<String, Value>,
    },
    /// Whoever asked this number doesn't wait for it anymore.
    Stop,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockAnswer {
    pub ask: u32,
    pub news: BlockNews,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BlockNews {
    /// From 0 to 1.
    Progress {
        done: f64,
    },
    Happened {
        value: Value,
    },
    Done {
        value: Value,
    },
    /// In the language asked for.
    Failed {
        why: String,
    },
}

/// What a panel has.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Offer {
    pub blocks: Vec<Block>,
    pub projects: Vec<Project>,
    /// The panels of this computer, from Paperboard itself.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub panels: Vec<PanelInfo>,
    /// What it can show on Home, which is asked for with a `WidgetAsk`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub widgets: Vec<Widget>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Widget {
    pub id: String,
    pub name: String,
    pub description: String,
    /// The first is the one it's usually added with.
    pub sizes: Vec<WidgetSize>,
    /// What has to be chosen for it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<WidgetOption>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WidgetOption {
    pub id: String,
    pub name: String,
    /// All there is to choose from now, with `value`s that are text.
    pub choices: Vec<Choice>,
}

/// Something of the panel's that blocks are about, such as one bot. Only Bot Creator has these.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    /// Which `Block::set`s it has. They're listed once, however many projects have them.
    pub sets: Vec<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    #[default]
    Command,
    Value,
    Event,
    Type,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Block {
    pub kind: Kind,
    pub id: String,
    /// Empty for one of the panel as a whole. Otherwise it's used in a project that has this set.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub set: String,
    /// What it can be used with, when that's not all there is of the panel's: the names of some servers.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub group: String,
    /// What there's to know that its ID doesn't say.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub inputs: Vec<Field>,
    /// The type of what a command or a value gives, or what a type's values are: `text`, `number`,
    /// `boolean` or `object`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub gives: String,
    /// It may give nothing, which is `null`.
    #[serde(skip_serializing_if = "no")]
    pub maybe: bool,
    /// What an event tells, or what a type's values have.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<Field>,
    /// What a command does can't be undone, or it runs whatever it's given in a shell.
    #[serde(skip_serializing_if = "no")]
    pub dangerous: bool,
    /// A value that can be listened to.
    #[serde(skip_serializing_if = "no")]
    pub changes: bool,
    /// A type whose values can be asked for. Those that aren't in `all` are only Bot Creator's.
    #[serde(skip_serializing_if = "no")]
    pub listed: bool,
    /// All that there are of a type now, by name. An input of it has to be one of these.
    #[serde(skip)]
    pub all: Option<Vec<Choice>>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Field {
    pub key: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(skip_serializing_if = "no")]
    pub maybe: bool,
    /// Of an input: all it can be, unless `any_value`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<Value>,
    /// Its choices are asked for.
    #[serde(skip_serializing_if = "no")]
    pub asks: bool,
    #[serde(skip_serializing_if = "no")]
    pub any_value: bool,
    /// The inputs that its choices depend on.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub follows: Vec<String>,
    #[serde(skip_serializing_if = "Value::is_null")]
    pub default: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(skip_serializing_if = "no")]
    pub whole: bool,
    /// The most characters.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub longest: Option<usize>,
    /// Of a type: it isn't in the value, and is asked for. Only Bot Creator has these.
    #[serde(skip_serializing_if = "no")]
    pub asked: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Choice {
    pub label: String,
    pub value: Value,
}

/// A file as a value: where it is, on which computer. It's there for as long as whoever gave it says.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockFile {
    pub name: String,
    /// A media type, such as `image/png`.
    #[serde(rename = "type")]
    pub kind: String,
    pub size: u64,
    pub path: String,
    /// Its ID.
    pub computer: String,
}

impl Choice {
    pub fn new(label: &str, value: impl Into<Value>) -> Self {
        Self { label: label.into(), value: value.into() }
    }
}

fn no(is: &bool) -> bool {
    !is
}

/// A widget with these sizes, `2x1` each. Its words are `widgets.<id>.name` and `.description`, and its options'
/// `widgets.options.<id>`.
pub fn widget(id: &str, sizes: &[(u32, u32)]) -> Widget {
    Widget { id: id.into(), sizes: sizes.iter().map(|(w, h)| WidgetSize { w: *w, h: *h }).collect(), ..Default::default() }
}

impl Widget {
    pub fn asks(mut self, id: &str, choices: impl IntoIterator<Item = Choice>) -> Self {
        self.options.push(WidgetOption { id: id.into(), name: String::new(), choices: choices.into_iter().collect() });
        self
    }

    fn say(&mut self, lang: &str, words: &Strings) {
        self.name = words.get(lang, &format!("widgets.{}.name", self.id), &[]);
        self.description = words.get(lang, &format!("widgets.{}.description", self.id), &[]);
        for option in &mut self.options {
            option.name = words.get(lang, &format!("widgets.options.{}", option.id), &[]);
        }
    }
}

// Saying what there is.

pub fn command(id: &str) -> Block {
    Block { kind: Kind::Command, id: id.into(), ..Default::default() }
}

pub fn value(id: &str, gives: &str) -> Block {
    Block { kind: Kind::Value, id: id.into(), gives: gives.into(), ..Default::default() }
}

pub fn event(id: &str) -> Block {
    Block { kind: Kind::Event, id: id.into(), ..Default::default() }
}

/// `base` is `text`, `number`, `boolean` or `object`.
pub fn kind(id: &str, base: &str) -> Block {
    Block { kind: Kind::Type, id: id.into(), gives: base.into(), ..Default::default() }
}

/// One whose type has the same ID as its key.
pub fn own(key: &str) -> Field {
    field(key, key)
}

pub fn text(key: &str) -> Field {
    field(key, "text")
}

pub fn number(key: &str) -> Field {
    field(key, "number")
}

pub fn flag(key: &str) -> Field {
    field(key, "boolean")
}

pub fn field(key: &str, kind: &str) -> Field {
    Field { key: key.into(), kind: kind.into(), ..Default::default() }
}

impl Block {
    pub fn about(self, words: impl Into<String>) -> Self {
        Self { description: words.into(), ..self }
    }

    /// Its inputs, or a type's fields.
    pub fn with(mut self, fields: impl IntoIterator<Item = Field>) -> Self {
        if self.kind == Kind::Type {
            self.fields.extend(fields)
        } else {
            self.inputs.extend(fields)
        }
        self
    }

    /// What an event tells.
    pub fn tells(mut self, fields: impl IntoIterator<Item = Field>) -> Self {
        self.fields.extend(fields);
        self
    }

    pub fn gives(mut self, kind: &str) -> Self {
        self.gives = kind.into();
        self
    }

    pub fn maybe(self) -> Self {
        Self { maybe: true, ..self }
    }

    pub fn dangerous(self) -> Self {
        Self { dangerous: true, ..self }
    }

    pub fn changes(self) -> Self {
        Self { changes: true, ..self }
    }

    pub fn listed(self) -> Self {
        Self { listed: true, ..self }
    }

    pub fn among(self, all: impl IntoIterator<Item = Choice>) -> Self {
        Self { listed: true, all: Some(all.into_iter().collect()), ..self }
    }

    /// It can't be used with others than these, which are named with commas between.
    pub fn only_for(self, names: impl Into<String>) -> Self {
        Self { group: names.into(), ..self }
    }

    /// The field that has its ID, of a type that has one.
    fn known_by(&self) -> Option<&str> {
        self.fields.iter().find(|field| self.gives == "text" && !field.asked).map(|field| field.key.as_str())
    }

    /// Its name within its panel or project.
    pub fn entry(&self) -> String {
        if self.kind == Kind::Type { format!("type.{}", self.id) } else { self.id.clone() }
    }
}

impl Field {
    pub fn about(self, words: impl Into<String>) -> Self {
        Self { description: words.into(), ..self }
    }

    pub fn maybe(self) -> Self {
        Self { maybe: true, ..self }
    }

    pub fn longest(self, characters: usize) -> Self {
        Self { longest: Some(characters), ..self }
    }

    pub fn within(self, min: f64, max: f64) -> Self {
        Self { min: Some(min), max: Some(max), ..self }
    }

    pub fn least(self, min: f64) -> Self {
        Self { min: Some(min), ..self }
    }

    pub fn whole(self) -> Self {
        Self { whole: true, ..self }
    }

    pub fn default(self, value: impl Into<Value>) -> Self {
        Self { default: value.into(), ..self }
    }

    pub fn one_of(self, values: impl IntoIterator<Item = impl Into<Value>>) -> Self {
        Self { choices: values.into_iter().map(Into::into).collect(), ..self }
    }

    pub fn asks(self) -> Self {
        Self { asks: true, ..self }
    }

    pub fn any_value(self) -> Self {
        Self { any_value: true, ..self }
    }

    pub fn follows(self, inputs: &[&str]) -> Self {
        Self { asks: true, follows: inputs.iter().map(|input| input.to_string()).collect(), ..self }
    }

    pub fn asked(self) -> Self {
        Self { asked: true, ..self }
    }
}

/// What a list's type is a list of, or the type itself.
pub fn item(kind: &str) -> &str {
    kind.rsplit('<').next().unwrap_or_default().trim_end_matches('>')
}

/// The types that every panel knows.
const CORE: [&str; 11] = ["text", "number", "boolean", "timestamp", "duration", "color", "url", "file", "image", "secret", "any"];

impl Offer {
    /// Adds blocks for projects that have `set`, or for the panel when that's empty.
    pub fn add(&mut self, set: &str, blocks: impl IntoIterator<Item = Block>) {
        self.blocks.extend(blocks.into_iter().map(|block| Block { set: set.into(), ..block }));
    }

    /// Finds the words of its widgets, which people see.
    pub fn say(mut self, lang: &str, words: &Strings) -> Self {
        self.widgets.iter_mut().for_each(|widget| widget.say(lang, words));
        self
    }

    /// What's wrong with how it's made, for the tests of its panel.
    pub fn mistakes(&self) -> Vec<String> {
        let known = |kind: &str| {
            let item = item(kind);
            CORE.contains(&item) || item.contains(':') || self.blocks.iter().any(|block| block.kind == Kind::Type && block.id == item)
        };
        let mut wrong = Vec::new();
        for (place, block) in self.blocks.iter().enumerate() {
            let entry = format!("{} {}", block.set, block.entry());
            if self.blocks[..place].iter().any(|other| other.entry() == block.entry() && (other.set == block.set || block.kind == Kind::Type)) {
                wrong.push(format!("{entry} is there twice"));
            }
            let gives = Some(&block.gives).filter(|gives| !gives.is_empty() && block.kind != Kind::Type);
            let kinds = block.inputs.iter().chain(&block.fields).map(|field| &field.kind).chain(gives);
            wrong.extend(kinds.filter(|kind| !known(kind)).map(|kind| format!("{entry}: there's no type {kind}")));
        }
        wrong
    }

    /// The block with this name, as in `BlockAsk`, and which project's it is.
    pub fn find<'a, 'b>(&'a self, name: &'b str) -> Option<(&'a Block, &'b str)> {
        let (project, entry) = name.split_once('/').unwrap_or(("", name));
        let sets = if project.is_empty() { None } else { Some(&self.projects.iter().find(|own| own.id == project)?.sets) };
        let block = self.blocks.iter().find(|block| {
            let here = match sets {
                // A type is the same in every project
                None => block.set.is_empty() || block.kind == Kind::Type,
                Some(sets) => sets.contains(&block.set) || block.kind == Kind::Type,
            };
            here && block.entry() == entry
        })?;
        Some((block, project))
    }

    /// Why a value isn't of this type, or `None`. What another panel's types are isn't known here.
    fn problem(&self, kind: &str, value: &Value, lang: &str) -> Option<String> {
        let say = |key: &str| Some(WORDS.get(lang, &format!("blocks.wrong.{key}"), &[]));
        if let Some(item) = kind.strip_prefix("list<").and_then(|item| item.strip_suffix('>')) {
            let Some(items) = value.as_array() else { return say("list") };
            return items.iter().find_map(|value| self.problem(item, value, lang));
        }
        let fits = match kind {
            "any" => !value.is_null(),
            "text" => value.is_string(),
            "number" | "timestamp" | "duration" => value.is_number(),
            "boolean" => value.is_boolean(),
            "color" => value
                .as_str()
                .is_some_and(|color| color.strip_prefix('#').is_some_and(|digits| digits.len() == 6 && digits.bytes().all(|digit| digit.is_ascii_hexdigit()))),
            "url" => value.as_str().is_some_and(|url| url.split_once(':').is_some_and(|(scheme, rest)| !scheme.is_empty() && !rest.is_empty())),
            "file" => BlockFile::deserialize(value).is_ok(),
            "image" => BlockFile::deserialize(value).is_ok_and(|file| file.kind.starts_with("image/")),
            "secret" => value["secret"].is_string(),
            own => {
                let Some(block) = self.blocks.iter().find(|block| block.kind == Kind::Type && block.id == own) else {
                    return (value.is_null() || !own.contains(':')).then(|| say("any")).flatten();
                };
                if block.gives != "object" && (block.known_by().is_none() || !value.is_object()) {
                    return self.problem(&block.gives, value, lang);
                }
                if !value.is_object() {
                    return say("object");
                }
                let inside = block.fields.iter().filter(|field| !field.asked && !(field.maybe && value[&field.key].is_null()));
                return inside.into_iter().find_map(|field| self.problem(&field.kind, &value[&field.key], lang));
            }
        };
        if fits { None } else { say(kind) }
    }

    /// The ID of what's given: by that, by a name that only one has, or as all of it.
    fn known(&self, field: &Field, given: &Value, lang: &str) -> Result<Option<Value>, String> {
        let Some(block) = self.blocks.iter().find(|block| block.kind == Kind::Type && block.id == field.kind) else { return Ok(None) };
        let given = block.known_by().filter(|_| given.is_object()).map_or(given, |key| &given[key]);
        let (Some(all), Some(said)) = (&block.all, given.as_str()) else { return Ok(Some(given.clone())) };
        if all.iter().any(|own| own.value == said) {
            return Ok(Some(said.into()));
        }
        let called: Vec<_> = all.iter().filter(|own| own.label.to_lowercase() == said.trim().to_lowercase()).collect();
        let named = |all: &[&Choice]| all.iter().map(|own| format!("{} ({})", own.label, plain(&own.value))).collect::<Vec<_>>().join(", ");
        let (key, than) = match called[..] {
            [one] => return Ok(Some(one.value.clone())),
            [] if field.any_value => return Ok(Some(said.into())),
            [] if all.is_empty() => ("noneYet", String::new()),
            [] => ("notThere", named(&all.iter().collect::<Vec<_>>())),
            _ => ("several", named(&called)),
        };
        Err(WORDS.get(lang, &format!("blocks.{key}"), &[("input", &field.key), ("given", &said), ("than", &than)]))
    }

    /// Fills in what's left out, and says what's wrong.
    fn check(&self, fields: &[Field], given: &mut Map<String, Value>, lang: &str) -> Result<(), String> {
        let say = |key: &str, field: &str, than: &dyn std::fmt::Display| WORDS.get(lang, &format!("blocks.{key}"), &[("input", &field), ("than", than)]);
        if let Some(key) = given.keys().find(|key| fields.iter().all(|field| field.key != **key)) {
            return Err(say("noInput", key, &""));
        }
        for field in fields {
            let empty = |value: &Value| value.is_null() || value == "";
            if given.get(&field.key).is_none_or(empty) {
                given.remove(&field.key);
                if !field.default.is_null() {
                    given.insert(field.key.clone(), field.default.clone());
                } else if !field.maybe {
                    return Err(say("needed", &field.key, &""));
                }
                continue;
            }
            let Some(value) = given.get_mut(&field.key) else { continue };
            // A secret can be typed in too
            if field.kind == "secret" && value.is_string() {
                *value = json!({ "secret": value });
            }
            if let Some(id) = self.known(field, value, lang)? {
                *value = id;
            }
            if let Some(why) = self.problem(&field.kind, value, lang) {
                return Err(say("wrong.input", &field.key, &why));
            }
            if !field.choices.is_empty() && !field.any_value && !field.choices.contains(value) {
                let all = field.choices.iter().map(plain).collect::<Vec<_>>().join(", ");
                return Err(say("notOneOf", &field.key, &all));
            }
            if let Some(number) = value.as_f64() {
                match (field.min, field.max) {
                    _ if field.whole && number.fract() != 0. => return Err(say("notWhole", &field.key, &"")),
                    (Some(min), _) if number < min => return Err(say("tooSmall", &field.key, &min)),
                    (_, Some(max)) if number > max => return Err(say("tooBig", &field.key, &max)),
                    _ => {}
                }
            }
            if let (Some(longest), Some(text)) = (field.longest, value.as_str())
                && text.chars().count() > longest
            {
                return Err(say("tooLong", &field.key, &longest));
            }
        }
        Ok(())
    }
}

fn plain(value: &Value) -> String {
    value.as_str().map_or_else(|| value.to_string(), Into::into)
}

/// Something about lines that others opened to a panel's blocks, each with its line.
pub enum Said {
    Opened(u64),
    Ended(u64),
    /// This was asked, and is answered over this.
    Asked(u64, Sender, Value),
}

/// Where an answer goes.
#[derive(Clone)]
struct To {
    line: u64,
    ask: u32,
    sender: Sender,
}

impl To {
    fn tell(&self, news: BlockNews) {
        self.sender.send(Frame::json(FrameKind::View, self.line, &BlockAnswer { ask: self.ask, news }));
    }
}

struct Listener {
    to: To,
    /// A block's whole name, or none for what there is.
    block: String,
    lang: String,
    /// Which of its values have to be what.
    only: Vec<(String, Value)>,
    /// The last `Offer` it was sent.
    last: Value,
}

/// A panel's blocks, for everyone who uses them.
#[derive(Default)]
pub struct Blocks {
    listeners: Vec<Listener>,
    /// Dropped to stop what's asked, by line and number.
    calls: HashMap<(u64, u32), oneshot::Sender<()>>,
}

impl Blocks {
    /// Sees to what's said, and returns what's for the panel itself to answer. `offer` is what there
    /// is now, in a language.
    pub fn hear(&mut self, said: Said, offer: impl FnOnce(&str) -> Offer) -> Option<Call> {
        let (line, sender, asked) = match said {
            Said::Asked(line, sender, asked) => (line, sender, asked),
            Said::Opened(line) | Said::Ended(line) => {
                self.listeners.retain(|own| own.to.line != line);
                self.calls.retain(|own, _| own.0 != line);
                return None;
            }
        };
        let BlockAsk { ask, lang, want } = match serde_json::from_value(asked) {
            Ok(asked) => asked,
            Err(error) => {
                eprintln!("nothing that blocks can be asked: {error}");
                return None;
            }
        };
        let to = To { line, ask, sender };
        if want == BlockWant::Stop {
            self.listeners.retain(|own| (own.to.line, own.to.ask) != (line, ask));
            self.calls.remove(&(line, ask));
            return None;
        }
        let offer = offer(&lang);
        if want == BlockWant::List {
            let mut own = Listener { to, block: String::new(), lang, only: Vec::new(), last: Value::Null };
            own.offers(offer);
            self.listeners.push(own);
            return None;
        }
        match understand(want, &offer, &lang) {
            Ok(Understood::Listen { block, only }) => self.listeners.push(Listener { to, block, lang, only, last: Value::Null }),
            Ok(Understood::Known(value)) => to.tell(BlockNews::Done { value }),
            Ok(Understood::Call { does, project, id, inputs, gives }) => {
                let (keep, stopped) = oneshot::channel();
                self.calls.retain(|_, call| !call.is_closed());
                self.calls.insert((line, ask), keep);
                let reply = Reply { to: Some(to), stopped, check: gives.map(|(kind, maybe)| (offer, kind, maybe)), lang: lang.clone(), told: None };
                return Some(Call { does, project, id, inputs: Inputs(inputs), lang, reply });
            }
            Err(why) => to.tell(BlockNews::Failed { why }),
        }
        None
    }

    /// What there is may be different.
    pub fn changed_offer(&mut self, offer: impl Fn(&str) -> Offer) {
        let mut offers: HashMap<String, Offer> = HashMap::new();
        self.listeners.retain_mut(|own| {
            let now = offers.entry(own.lang.clone()).or_insert_with(|| offer(&own.lang));
            if own.block.is_empty() {
                own.offers(now.clone());
                return true;
            }
            let there = now.find(&own.block).is_some();
            if !there {
                own.to.tell(BlockNews::Failed { why: no_block(&own.lang, &own.block) });
            }
            there
        });
    }

    /// Whether anyone wants to hear of this one with these values. `project` is empty for the panel's own.
    pub fn heard(&self, project: &str, event: &str, values: &Value) -> bool {
        self.listeners.iter().any(|own| own.is(project, event, values))
    }

    /// An event of this ID happened.
    pub fn happened(&self, project: &str, event: &str, values: &Value) {
        for own in self.listeners.iter().filter(|own| own.is(project, event, values)) {
            own.to.tell(BlockNews::Happened { value: values.clone() });
        }
    }

    /// A value of this ID isn't what it was.
    pub fn changed(&self, project: &str, value: &str) {
        self.happened(project, value, &Value::Null);
    }
}

impl Listener {
    fn is(&self, project: &str, id: &str, values: &Value) -> bool {
        let (own, name) = self.block.split_once('/').unwrap_or(("", &self.block));
        own == project && name == id && self.only.iter().all(|(key, only)| values.get(key) == Some(only))
    }

    fn offers(&mut self, offer: Offer) {
        let now = json!(offer);
        if now != self.last {
            self.to.tell(BlockNews::Happened { value: now.clone() });
            self.last = now;
        }
    }
}

fn no_block(lang: &str, name: &str) -> String {
    WORDS.get(lang, "blocks.noBlock", &[("block", &name)])
}

enum Understood {
    Known(Value),
    Listen { block: String, only: Vec<(String, Value)> },
    Call { does: Does, project: String, id: String, inputs: Map<String, Value>, gives: Option<(String, bool)> },
}

fn understand(want: BlockWant, offer: &Offer, lang: &str) -> Result<Understood, String> {
    fn find<'a, 'b>(offer: &'a Offer, name: &'b str, kinds: &[Kind], lang: &str) -> Result<(&'a Block, &'b str), String> {
        offer.find(name).filter(|(block, _)| kinds.contains(&block.kind)).ok_or_else(|| no_block(lang, name))
    }
    let none = |name: &str| no_block(lang, name);
    let call = |does, name: &str, kind, mut inputs: Map<String, Value>| {
        let (block, project) = find(offer, name, &[kind], lang)?;
        if matches!(does, Does::Run | Does::Read) {
            offer.check(&block.inputs, &mut inputs, lang)?;
        }
        let gives = matches!(does, Does::Run | Does::Read).then(|| (block.gives.clone(), block.maybe));
        Ok(Understood::Call { does, project: project.into(), id: block.id.clone(), inputs, gives })
    };
    match want {
        BlockWant::Run { block, inputs } => call(Does::Run, &block, Kind::Command, inputs),
        BlockWant::Read { block, inputs } => call(Does::Read, &block, Kind::Value, inputs),
        BlockWant::Values { block } if let Some((Block { all: Some(all), .. }, _)) = offer.find(&block) => Ok(Understood::Known(json!(all))),
        BlockWant::Values { block } => call(Does::Values, &block, Kind::Type, Map::new()),
        BlockWant::Choices { block, input, mut inputs } => {
            let (found, project) = find(offer, &block, &[Kind::Command, Kind::Value], lang)?;
            found.inputs.iter().find(|own| own.key == input && own.asks).ok_or_else(|| none(&block))?;
            for field in &found.inputs {
                if let Some(given) = inputs.get_mut(&field.key)
                    && let Some(id) = offer.known(field, given, lang)?
                {
                    *given = id;
                }
            }
            Ok(Understood::Call { does: Does::Choices(input), project: project.into(), id: found.id.clone(), inputs, gives: None })
        }
        BlockWant::Field { block, field, value } => {
            let (found, project) = find(offer, &block, &[Kind::Type], lang)?;
            let own = found.fields.iter().find(|own| own.key == field).ok_or_else(|| none(&block))?;
            if let Some(why) = offer.problem(&found.id, &value, lang) {
                return Err(why);
            }
            let gives = Some((own.kind.clone(), own.maybe));
            Ok(Understood::Call { does: Does::Field(field, value), project: project.into(), id: found.id.clone(), inputs: Map::new(), gives })
        }
        BlockWant::Listen { block, mut inputs } => {
            let (found, _) = find(offer, &block, &[Kind::Event, Kind::Value], lang)?;
            if found.kind == Kind::Value && !found.changes {
                return Err(none(&block));
            }
            let open: Vec<Field> = found.fields.iter().map(|field| Field { maybe: true, ..field.clone() }).collect();
            offer.check(&open, &mut inputs, lang)?;
            Ok(Understood::Listen { only: inputs.into_iter().collect(), block })
        }
        BlockWant::List | BlockWant::Stop => Err(none("")),
    }
}

/// What a panel is asked to do. Its inputs are of the types that the block says.
pub struct Call {
    pub does: Does,
    /// Empty for the panel's own.
    pub project: String,
    /// The block's.
    pub id: String,
    pub inputs: Inputs,
    pub lang: String,
    pub reply: Reply,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Does {
    Run,
    Read,
    /// `Choice`s for this input.
    Choices(String),
    /// `Choice`s for a type.
    Values,
    /// This field of this value.
    Field(String, Value),
}

/// Where the answer goes. When it's dropped without one, whoever asked hears that too.
pub struct Reply {
    to: Option<To>,
    stopped: oneshot::Receiver<()>,
    /// What it has to be, and whether it can be nothing.
    check: Option<(Offer, String, bool)>,
    lang: String,
    /// When progress was last told.
    told: Option<Instant>,
}

impl Reply {
    /// The language of whoever asked.
    pub fn lang(&self) -> &str {
        &self.lang
    }

    pub fn done(self, value: impl Into<Value>) {
        self.answer(Ok(value.into()));
    }

    pub fn fail(self, why: impl Into<String>) {
        self.answer(Err(why.into()));
    }

    pub fn answer(mut self, answer: Result<Value, String>) {
        let Some(to) = self.to.take() else { return };
        let wrong = |value: &Value| match &self.check {
            Some((_, kind, _)) if kind.is_empty() => None,
            Some((_, _, maybe)) if value.is_null() => (!maybe).then(|| WORDS.get(&self.lang, "blocks.wrong.any", &[])),
            Some((offer, kind, _)) => offer.problem(kind, value, &self.lang),
            None => None,
        };
        to.tell(match answer.and_then(|value| wrong(&value).map_or(Ok(value), Err)) {
            Ok(value) => BlockNews::Done { value },
            Err(why) => BlockNews::Failed { why },
        });
    }

    /// How far it is, from 0 to 1.
    pub fn progress(&mut self, done: f64) {
        if let Some(to) = &self.to
            && self.told.is_none_or(|told| told.elapsed() >= Duration::from_millis(100))
        {
            self.told = Some(Instant::now());
            to.tell(BlockNews::Progress { done: done.clamp(0., 1.) });
        }
    }

    /// Whoever asked doesn't wait for it anymore.
    pub async fn stopped(&mut self) {
        // quiet: that it's dropped is the news
        let _ = (&mut self.stopped).await;
    }

    /// Answers with what this comes to, and drops it when nobody waits for it anymore.
    pub fn with(self, work: impl Future<Output = Result<Value, String>> + Send + 'static) {
        self.going(|_| work);
    }

    /// The same, for work that says how far it is.
    pub fn going<F: Future<Output = Result<Value, String>> + Send + 'static>(mut self, work: impl FnOnce(watch::Sender<f64>) -> F) {
        let (tell, mut far) = watch::channel(0.);
        let work = work(tell);
        tokio::spawn(async move {
            tokio::pin!(work);
            let answer = loop {
                tokio::select! {
                    answer = &mut work => break Some(answer),
                    () = self.stopped() => break None,
                    Ok(()) = far.changed() => {
                        let far = *far.borrow_and_update();
                        self.progress(far);
                    }
                }
            };
            match answer {
                Some(answer) => self.answer(answer),
                None => drop(self.to.take()),
            }
        });
    }
}

impl Drop for Reply {
    fn drop(&mut self) {
        if let Some(to) = self.to.take() {
            to.tell(BlockNews::Failed { why: WORDS.get(&self.lang, "blocks.stopped", &[]) });
        }
    }
}

/// What a block was given. Those that it needs are there, or have their default.
#[derive(Clone, Debug, Default)]
pub struct Inputs(pub Map<String, Value>);

impl Inputs {
    pub fn get(&self, key: &str) -> Option<&Value> {
        self.0.get(key)
    }

    /// Empty when it's left out.
    pub fn text(&self, key: &str) -> &str {
        self.get(key).and_then(Value::as_str).unwrap_or_default()
    }

    pub fn number(&self, key: &str) -> Option<f64> {
        self.get(key).and_then(Value::as_f64)
    }

    pub fn flag(&self, key: &str) -> bool {
        self.get(key) == Some(&Value::Bool(true))
    }

    pub fn list(&self, key: &str) -> &[Value] {
        self.get(key).and_then(Value::as_array).map_or(&[], Vec::as_slice)
    }

    pub fn secret(&self, key: &str) -> &str {
        self.get(key).and_then(|value| value["secret"].as_str()).unwrap_or_default()
    }

    pub fn file(&self, key: &str) -> Option<BlockFile> {
        BlockFile::deserialize(self.get(key)?).ok()
    }
}

impl BlockFile {
    /// One on this computer, which has this ID.
    pub fn of(path: &Path, size: u64, computer: &str) -> Self {
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        Self { kind: media_type(&name).into(), name, size, path: path.to_string_lossy().into_owned(), computer: computer.into() }
    }

    /// What's in it, wherever it is, unless that's more bytes than `most`. `own` is this computer's
    /// ID, and the panel has to be on `Everywhere`.
    pub async fn read(&self, own: &str, fetcher: &Fetcher, most: u64, lang: &str) -> Result<Vec<u8>, String> {
        let too_big = || WORDS.get(lang, "blocks.fileTooBig", &[("name", &self.name), ("most", &size(lang, most))]);
        if self.size > most {
            return Err(too_big());
        }
        if self.computer == own {
            return tokio::fs::read(&self.path).await.map_err(|error| Problem::from(error).say(lang));
        }
        let mut coming = self.fetch(fetcher, lang).await?;
        let mut all = Vec::new();
        while let Some(bytes) = coming.next().await? {
            all.extend(bytes);
            if all.len() as u64 > most {
                return Err(too_big());
            }
        }
        Ok(all)
    }

    /// The first bytes of it, at most so many.
    pub async fn start(&self, own: &str, fetcher: &Fetcher, most: usize, lang: &str) -> Result<Vec<u8>, String> {
        if self.computer != own {
            return self.fetch(fetcher, lang).await?.start(most).await;
        }
        let read = async {
            let mut start = Vec::new();
            tokio::io::AsyncReadExt::read_to_end(&mut tokio::io::AsyncReadExt::take(tokio::fs::File::open(&self.path).await?, most as u64), &mut start).await?;
            Ok(start)
        };
        read.await.map_err(|error: std::io::Error| Problem::from(error).of(&self.name).say(lang))
    }

    async fn fetch(&self, fetcher: &Fetcher, lang: &str) -> Result<Incoming, String> {
        fetcher.get(format!("{}/{GIVEN}{}", self.computer, self.path), lang).await
    }

    /// Writes all of it to `to`, where there's nothing yet, however much it is.
    pub async fn save(&self, own: &str, fetcher: &Fetcher, to: &Path, lang: &str) -> Result<(), String> {
        if self.computer == own {
            return tokio::fs::copy(&self.path, to).await.map(drop).map_err(|error| Problem::from(error).of(&self.name).say(lang));
        }
        let (got, _heard) = watch::channel(0);
        self.fetch(fetcher, lang).await?.save(to.into(), got).await
    }
}

/// What a file with this name most likely is.
pub fn media_type(name: &str) -> &'static str {
    match name.rsplit_once('.').map(|(_, end)| end.to_lowercase()).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("bmp") => "image/bmp",
        Some("txt" | "log") => "text/plain",
        Some("md") => "text/markdown",
        Some("csv") => "text/csv",
        Some("html") => "text/html",
        Some("json") => "application/json",
        Some("xml") => "application/xml",
        Some("yml" | "yaml") => "application/yaml",
        Some("zip") => "application/zip",
        Some("jar") => "application/java-archive",
        Some("gz") => "application/gzip",
        Some("tar") => "application/x-tar",
        Some("7z") => "application/x-7z-compressed",
        Some("pdf") => "application/pdf",
        Some("mp3") => "audio/mpeg",
        Some("ogg") => "audio/ogg",
        Some("wav") => "audio/wav",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::link::{self, Reader};

    fn offer(_: &str) -> Offer {
        let mut all = Offer { projects: vec![Project { id: "s1".into(), sets: vec!["server".into()], ..Default::default() }], ..Default::default() };
        let kick = [own("player"), text("reason").longest(5).maybe(), text("mode").one_of(["soft", "hard"]).default("soft")];
        let more = [number("times").whole().within(1., 3.).maybe(), field("key", "secret").maybe()];
        all.add("server", [command("kick").with(kick).with(more).gives("list<player>"), event("joined").tells([own("player")])]);
        all.add("", [value("players", "list<player>").changes(), kind("player", "object").with([text("name"), flag("online").asked()])]);
        all
    }

    struct Line(Blocks, Sender, Reader);

    impl Line {
        fn ask(&mut self, ask: u32, want: Value) -> Option<Call> {
            self.0.hear(Said::Asked(7, self.1.clone(), json!({ "ask": ask, "lang": "en", "want": want })), offer)
        }

        async fn hears(&mut self) -> Value {
            self.2.next().await.unwrap().unwrap().read_json::<Value>().unwrap()["news"].take()
        }

        async fn why(&mut self, inputs: Value) -> String {
            assert!(self.ask(1, json!({ "is": "run", "block": "s1/kick", "inputs": inputs })).is_none());
            self.hears().await["why"].as_str().unwrap().into()
        }
    }

    fn line() -> Line {
        let (near, far) = tokio::io::duplex(1 << 20);
        let ((near, to), (from, back)) = (tokio::io::split(near), tokio::io::split(far));
        Line(Blocks::default(), link::open(near, to).0, link::open(from, back).1)
    }

    #[test]
    fn a_good_offer_has_no_mistakes_and_a_bad_one_does() {
        assert_eq!(offer("en").mistakes(), Vec::<String>::new());
        let mut bad = Offer::default();
        bad.add("", [command("one").gives("nothing"), event("two"), value("two", "text")]);
        assert_eq!(bad.mistakes().len(), 2, "{:?}", bad.mistakes());
    }

    #[tokio::test]
    async fn what_a_block_is_given_is_checked_before_it_runs() {
        let mut line = line();
        let ann = json!({ "name": "Ann" });
        assert_eq!(line.why(json!({})).await, "player is needed.");
        assert_eq!(line.why(json!({ "player": ann, "who": 1 })).await, "There's no input named who.");
        assert_eq!(line.why(json!({ "player": { "name": 3 } })).await, "player: This has to be text.");
        assert_eq!(line.why(json!({ "player": ann, "reason": "too long" })).await, "reason can't be longer than 5 characters.");
        assert_eq!(line.why(json!({ "player": ann, "mode": "odd" })).await, "mode has to be one of these: soft, hard.");
        assert_eq!(line.why(json!({ "player": ann, "times": 1.5 })).await, "times has to be a whole number.");
        assert_eq!(line.why(json!({ "player": ann, "times": 4 })).await, "times can't be more than 3.");
        assert!(line.ask(1, json!({ "is": "read", "block": "s2/players" })).is_none());
        assert_eq!(line.hears().await["why"], "There's no block s2/players here.");

        let call = line.ask(2, json!({ "is": "run", "block": "s1/kick", "inputs": { "player": ann, "key": "k", "reason": "" } })).unwrap();
        assert_eq!((call.project.as_str(), call.id.as_str(), call.does), ("s1", "kick", Does::Run));
        assert_eq!((call.inputs.text("mode"), call.inputs.secret("key"), call.inputs.get("reason")), ("soft", "k", None));
        call.reply.done(json!([{ "name": 1 }]));
        assert_eq!(line.hears().await["is"], "failed", "it gave something else than it said");
        drop(line.ask(2, json!({ "is": "read", "block": "players" })).unwrap());
        assert_eq!(line.hears().await["why"], "It stopped before it was done.");
        let field = |block: &str| json!({ "is": "field", "block": block, "field": "online", "value": ann });
        line.ask(2, field("type.player")).unwrap().reply.done(true);
        assert_eq!(line.hears().await, json!({ "is": "done", "value": true }));
    }

    #[tokio::test]
    async fn a_thing_is_given_by_its_id_its_name_or_whole() {
        let offer = |names: &[(&str, &str)]| {
            let server = kind("server", "text").with([text("id"), text("name"), flag("online")]);
            let mut all = Offer::default();
            all.add("", [server.among(names.iter().map(|(name, id)| Choice::new(name, *id))), command("start").with([own("server")]).gives("server")]);
            all
        };
        let mut line = line();
        let mut say = |all: &[(&str, &str)], server: Value| {
            let asked = json!({ "ask": 1, "lang": "en", "want": { "is": "run", "block": "start", "inputs": { "server": server } } });
            line.0.hear(Said::Asked(7, line.1.clone(), asked), |_| offer(all))
        };
        let all = [("Survival", "s-1"), ("Lobby", "s-2"), ("lobby", "s-3")];
        for own in [json!("s-1"), json!("survival "), json!({ "id": "s-1", "name": "Before", "online": false })] {
            let call = say(&all, own).unwrap();
            assert_eq!(call.inputs.text("server"), "s-1");
            // All of it, or just which one
            call.reply.done("s-1");
        }
        say(&all, json!("s-2")).unwrap().reply.done(json!({ "id": "s-2", "name": "Lobby", "online": true }));
        say(&all, json!("s-2")).unwrap().reply.done(json!({ "id": "s-2" }));
        for (all, own) in [(&all[..], "Lobby"), (&all, "Attic"), (&[], "Attic")] {
            assert!(say(all, json!(own)).is_none());
        }
        for is in ["done", "done", "done", "done", "failed"] {
            assert_eq!(line.hears().await["is"], is);
        }
        assert_eq!(line.hears().await["why"], "server: several are called Lobby. Give the ID of one: Lobby (s-2), lobby (s-3).");
        assert_eq!(line.hears().await["why"], "server: there's no Attic. There are: Survival (s-1), Lobby (s-2), lobby (s-3).");
        assert_eq!(line.hears().await["why"], "server: there's no Attic, or any other yet.");
    }

    #[tokio::test]
    async fn work_that_nobody_waits_for_is_stopped() {
        let mut line = line();
        let read = json!({ "is": "read", "block": "players" });
        let (working, stopped) = oneshot::channel::<()>();
        line.ask(1, read.clone()).unwrap().reply.with(async move {
            let _working = working;
            std::future::pending().await
        });
        line.ask(1, json!({ "is": "stop" }));
        assert!(stopped.await.is_err());
        line.ask(2, read).unwrap().reply.with(async { Ok(json!([])) });
        assert_eq!(line.hears().await, json!({ "is": "done", "value": [] }), "nothing was said of the first");
    }

    #[tokio::test]
    async fn listeners_hear_what_they_asked_for() {
        let mut line = line();
        let (ann, bo) = (json!({ "name": "Ann" }), json!({ "name": "Bo" }));
        line.ask(1, json!({ "is": "listen", "block": "s1/joined", "inputs": { "player": ann } }));
        line.ask(2, json!({ "is": "listen", "block": "players" }));
        line.ask(3, json!({ "is": "list" }));
        assert_eq!(line.hears().await["value"]["projects"][0]["id"], "s1");
        assert!(
            line.0.heard("s1", "joined", &json!({ "player": ann }))
                && !line.0.heard("s1", "joined", &json!({ "player": bo }))
                && !line.0.heard("", "joined", &Value::Null)
        );
        line.0.happened("s1", "joined", &json!({ "player": bo }));
        line.0.happened("s1", "joined", &json!({ "player": ann }));
        line.0.changed("", "players");
        assert_eq!(line.hears().await, json!({ "is": "happened", "value": { "player": ann } }));
        assert_eq!(line.hears().await, json!({ "is": "happened", "value": null }));
        // The server is gone, and so is what happens on it
        line.0.changed_offer(offer);
        line.0.changed_offer(|lang| Offer { projects: Vec::new(), ..offer(lang) });
        assert_eq!(line.hears().await["is"], "failed");
        assert_eq!(line.hears().await["value"]["projects"], json!([]));
        line.0.hear(Said::Ended(7), offer);
        assert!(!line.0.heard("", "players", &Value::Null));
    }
}
