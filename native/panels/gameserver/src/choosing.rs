//! What a window shows of how a server is set.
use std::collections::BTreeMap;

use paper::*;
use serde_json::{Map, Value};

use crate::{
    WORDS,
    games::options::{Field, Kind, Page, text},
    window::{Act, Computer, Tab, Then, Window, find},
    words::{Look, Rule, Seen, Server, Status, To},
};

/// From how many on there's a field to search them.
const MANY: usize = 12;

/// What was typed and chosen on a page of options.
#[derive(Default)]
pub struct Choosing {
    pub search: String,
    /// What was typed that an option can't be.
    drafts: BTreeMap<String, String>,
    /// What was chosen and isn't done yet.
    sent: BTreeMap<String, (u32, Value)>,
    last: u32,
}

/// Something to set.
pub struct Row {
    id: String,
    title: String,
    about: String,
    kind: Kind,
    value: Value,
    /// How a slider says its value.
    format: String,
    /// What there is to pick, by name.
    picks: Vec<(&'static str, String)>,
    act: Act,
}

impl Choosing {
    /// Shows this at once, until it's done. Nothing, when it can't be that.
    fn choose(&mut self, kind: Kind, id: &str, value: &Value) -> Option<(Value, Then)> {
        let Some(value) = kind.fit(value) else {
            self.drafts.insert(id.into(), text(value));
            return None;
        };
        self.drafts.remove(id);
        self.last += 1;
        self.sent.insert(id.into(), (self.last, value.clone()));
        Some((value, Then::Set(id.into(), self.last)))
    }

    /// It's done, or won't be.
    pub fn over(&mut self, id: &str, number: u32) {
        if self.sent.get(id).is_some_and(|(own, _)| *own == number) {
            self.sent.remove(id);
        }
    }
}

impl Window {
    /// The words of an option.
    fn of_option(&self, server: &Server, id: &str, part: &str) -> Option<String> {
        WORDS.find(&self.lang, &format!("options.{}.{id}.{part}", server.game), &[])
    }

    fn name_of(&self, server: &Server, field: &Field) -> String {
        self.of_option(server, field.id, "name").unwrap_or_else(|| field.id.into())
    }

    /// What's to be done when an option was set, or typed. Nothing, when it can't be that.
    pub fn set(&mut self, computers: &[Computer], server: &str, id: String, value: Value) -> Option<(To, Then)> {
        let (_, own) = find(computers, server)?;
        let field = fields(own).into_iter().find(|field| field.id == id)?;
        let (value, then) = self.choosing.choose(field.kind, &id, &value)?;
        Some((To::Set { option: id, value }, then))
    }

    /// The same for a rule of its world.
    pub fn set_rule(&mut self, computers: &[Computer], server: &str, id: String, value: Value) -> Option<(To, Then)> {
        let (computer, own) = find(computers, server)?;
        let Some(Seen::Rules { all, .. }) = computer.seen(&self.looks_at_rules(own)) else { return None };
        let rule = all.iter().find(|rule| rule.id == id)?;
        let (value, then) = self.choosing.choose(kind(rule), &id, &value)?;
        Some((To::Rule { id, value }, then))
    }

    pub fn looks_at_rules(&self, server: &Server) -> Look {
        Look::Rules { server: server.id.clone(), lang: self.lang.clone() }
    }

    pub fn rules_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let mut children = nodes![PaperPageHeader { icon: "list_alt_check".into(), title: self.say("rules.title"), ..Default::default() }];
        children.extend(self.away(computer));
        match computer.seen(&self.looks_at_rules(server)) {
            Some(Seen::Rules { all, trouble, untranslated }) => {
                let quote = |title, why: &String, variant| PaperQuote {
                    variant: Some(variant),
                    icon: "error".into(),
                    title: self.say(title),
                    children: nodes![why.as_str()],
                };
                children.extend(trouble.iter().flat_map(|why| nodes![quote("rules.unreadable", why, PaperRole::Danger)]));
                children.extend(untranslated.iter().flat_map(|why| nodes![quote("rules.untranslated", why, PaperRole::Warning)]));
                if !all.is_empty() {
                    if server.live.status != Status::Online && computer.away.is_none() {
                        children.extend(nodes![PaperQuote { icon: "info".into(), title: self.say("options.nextStart"), ..Default::default() }]);
                    }
                    let row = |rule: &Rule| Row {
                        id: rule.id.clone(),
                        title: rule.name.clone(),
                        about: rule.about.clone(),
                        kind: kind(rule),
                        value: rule.value.clone(),
                        format: String::new(),
                        picks: Vec::new(),
                        act: Act::SetRule(id.into(), rule.id.clone()),
                    };
                    children.extend(self.rows(computer, all.iter().map(row).collect(), "rules.search"));
                } else if trouble.is_none() {
                    let (title, description) = (self.say("rules.noneTitle"), self.say("rules.noneDescription"));
                    children.extend(nodes![PaperEmptyState { icon: "public".into(), title, description, ..Default::default() }]);
                }
            }
            _ if computer.away.is_some() => {}
            _ => children.extend(nodes![PaperLoader { centered: true, ..Default::default() }]),
        }
        PaperPage { key: "rules".into(), children, ..Default::default() }.into()
    }

    pub fn options_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let advanced = self.tab == Tab::Advanced;
        let (symbol, title) = if advanced { ("settings", "options.advanced") } else { ("tune", "options.title") };
        let mut children = nodes![PaperPageHeader { icon: symbol.into(), title: self.say(title), ..Default::default() }];
        children.extend(self.away(computer));
        let fields: Vec<Field> =
            fields(server).into_iter().filter(|field| (field.page == Page::Advanced) == advanced && field.page != Page::NewWorld).collect();
        match computer.seen(&Look::Options { server: server.id.clone() }) {
            Some(Seen::Options { all, trouble }) => {
                if let Some(trouble) = trouble {
                    let title = self.say("options.unreadable");
                    children.extend(nodes![PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, children: nodes![trouble.as_str()] }]);
                }
                if !all.is_empty() {
                    children.extend(self.when(server, &fields));
                    children.extend(self.fields(id, computer, server, &fields, all));
                }
            }
            _ if computer.away.is_some() => {}
            _ => children.extend(nodes![PaperLoader { centered: true, ..Default::default() }]),
        }
        PaperPage { key: title.into(), children, ..Default::default() }.into()
    }

    /// A server that runs only takes some things in at once.
    fn when(&self, server: &Server, fields: &[Field]) -> Option<Node> {
        let runs = Self::game(server)?.runs.filter(|_| server.live.status != Status::Offline)?;
        let at_once = |field: &&Field| {
            let usual = field.kind.usual();
            runs.order(field.id, &usual).is_some() || !runs.commands(field.id, &Map::from_iter([(field.id.into(), usual)])).is_empty()
        };
        let mut names: Vec<String> = fields.iter().filter(at_once).map(|field| self.name_of(server, field)).collect();
        let last = names.pop();
        let words = match (names.len(), last) {
            (_, None) => self.say("options.nextStart"),
            (0, Some(name)) => WORDS.get(&self.lang, "options.liveOne", &[("name", &name)]),
            (_, Some(last)) => {
                let names = WORDS.get(&self.lang, "options.nameList", &[("first", &names.join(", ")), ("last", &last)]);
                WORDS.get(&self.lang, "options.liveMany", &[("names", &names)])
            }
        };
        Some(PaperQuote { icon: "info".into(), title: words, ..Default::default() }.into())
    }

    fn fields(&self, id: &str, computer: &Computer, server: &Server, fields: &[Field], all: &Map<String, Value>) -> Vec<Node> {
        let mut children = Vec::new();
        for field in fields {
            if let Some(value) = all.get(field.id).filter(|value| field.kind.fit(value).is_none()) {
                let title = WORDS.get(&self.lang, "options.wrong", &[("name", &self.name_of(server, field)), ("value", &text(value))]);
                children.extend(nodes![PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, ..Default::default() }]);
            }
        }
        // A computer that's behind may not know it
        let row = |field: &Field| Some(self.row_of(server, field, all.get(field.id)?.clone(), Act::Set(id.into(), field.id.into())));
        children.extend(self.rows(computer, fields.iter().filter_map(row).collect(), "options.search"));
        children
    }

    /// An option, that's set to this.
    pub fn row_of(&self, server: &Server, field: &Field, value: Value, act: Act) -> Row {
        let named = |own: &&'static str| (*own, self.of_option(server, field.id, own).unwrap_or_else(|| (*own).into()));
        Row {
            id: field.id.into(),
            title: self.name_of(server, field),
            about: self.of_option(server, field.id, "about").unwrap_or_default(),
            kind: field.kind,
            value,
            format: self.of_option(server, field.id, "format").unwrap_or_else(|| "{value}".into()),
            picks: if let Kind::Pick { of, .. } = field.kind { of.iter().map(named).collect() } else { Vec::new() },
            act,
        }
    }

    pub fn setting(&self, computer: &Computer, own: Row) -> Node {
        let (key, title, description) = (own.id.clone(), own.title.clone(), own.about.clone());
        PaperSettingItem { key, title, description, children: vec![self.control(computer, own)] }.into()
    }

    fn rows(&self, computer: &Computer, mut all: Vec<Row>, search: &str) -> Vec<Node> {
        let mut children = Vec::new();
        if all.len() > MANY {
            children.extend(nodes![PaperInput {
                key: "search".into(),
                icon: "search".into(),
                placeholder: self.say(search),
                value: self.choosing.search.clone(),
                full_width: true,
                on_input: Action::new(Act::Find),
                ..Default::default()
            }]);
        }
        let wanted = self.choosing.search.trim().to_lowercase();
        all.retain(|own| [&own.title, &own.about, &own.id].iter().any(|words| words.to_lowercase().contains(&wanted)));
        children.push(match all.is_empty() {
            true => PaperEmptyState { icon: "search".into(), title: self.say("options.noMatches"), ..Default::default() }.into(),
            false => PaperSettingList { key: "options".into(), children: all.into_iter().map(|own| self.setting(computer, own)).collect() }.into(),
        });
        children
    }

    fn control(&self, computer: &Computer, own: Row) -> Node {
        let Row { id: key, title, kind, format, picks, act, .. } = own;
        let value = self.choosing.sent.get(&key).map_or(&own.value, |(_, sent)| sent);
        let (disabled, on_change) = (computer.away.is_some(), Action::new(act));
        let draft = self.choosing.drafts.get(&key);
        let typed = draft.cloned().unwrap_or_else(|| text(value));
        match kind {
            Kind::Switch { usual } => PaperToggle { key, checked: value.as_bool().unwrap_or(usual), disabled, on_change, ..Default::default() }.into(),
            Kind::Number { least, most, .. } => {
                let words = if least == i64::MIN { "rules.wholeNumber" } else { "options.wholeNumber" };
                let wrong = draft.is_some() || kind.fit(value).is_none();
                let error = if wrong { WORDS.get(&self.lang, words, &[("label", &title), ("min", &least), ("max", &most)]) } else { String::new() };
                PaperInput { key, r#type: InputType::Number, value: typed, error, disabled, on_change, ..Default::default() }.into()
            }
            Kind::Slider { least, most, step, marks, usual } => PaperRange {
                key,
                value: value.as_f64().unwrap_or(usual),
                min: least,
                max: most,
                step: Some(step),
                format_value: format,
                marks: marks.into(),
                disabled,
                on_change,
            }
            .into(),
            Kind::Text { .. } => PaperInput { key, value: typed, disabled, on_change, ..Default::default() }.into(),
            // Never among them
            Kind::Message => Node::Text(String::new()),
            Kind::Pick { .. } => {
                let item = |(value, children): (&str, String)| Node::from(PaperSelectMenuItem { value: value.into(), children, ..Default::default() });
                let children = picks.into_iter().map(item).collect();
                PaperSelectMenu { key, value: text(value), disabled, on_value_change: on_change, children, ..Default::default() }.into()
            }
        }
    }
}

/// What a rule can be. The game takes any whole number, and says so when it doesn't.
fn kind(rule: &Rule) -> Kind {
    match rule.value {
        Value::Bool(usual) => Kind::Switch { usual },
        Value::Number(ref number) if number.is_i64() => Kind::Number { least: i64::MIN, most: i64::MAX, usual: 0 },
        _ => Kind::Text { usual: "", optional: false },
    }
}

pub fn fields(server: &Server) -> Vec<Field> {
    let runs = crate::games::find(&server.game).and_then(|game| game.runs);
    let mut all = runs.map(|runs| runs.fields(&server.facts.version)).unwrap_or_default();
    all.retain(|field| !matches!(field.kind, Kind::Message));
    all
}
