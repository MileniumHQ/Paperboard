//! What a window shows of how a server is set.
use std::collections::BTreeMap;

use paper::*;
use serde_json::{Map, Value};

use crate::{
    WORDS,
    games::options::{Field, Kind, text},
    window::{Act, Computer, Tab, Then, Window, find},
    words::{Look, Seen, Server, Status, To},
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

impl Choosing {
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
        match field.kind.fit(&value) {
            Some(value) => {
                self.choosing.drafts.remove(&id);
                self.choosing.last += 1;
                let number = self.choosing.last;
                self.choosing.sent.insert(id.clone(), (number, value.clone()));
                Some((To::Set { option: id.clone(), value }, Then::Set(id, number)))
            }
            None => {
                self.choosing.drafts.insert(id, text(&value));
                None
            }
        }
    }

    pub fn options_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let advanced = self.tab == Tab::Advanced;
        let (symbol, title) = if advanced { ("settings", "options.advanced") } else { ("tune", "options.title") };
        let mut children = nodes![PaperPageHeader { icon: symbol.into(), title: self.say(title), ..Default::default() }];
        children.extend(self.away(computer));
        let fields: Vec<Field> = fields(server).into_iter().filter(|field| field.advanced == advanced).collect();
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
        if fields.len() > MANY {
            children.extend(nodes![PaperInput {
                key: "search".into(),
                icon: "search".into(),
                placeholder: self.say("options.search"),
                value: self.choosing.search.clone(),
                full_width: true,
                on_input: Action::new(Act::Find),
                ..Default::default()
            }]);
        }
        let wanted = self.choosing.search.trim().to_lowercase();
        let rows: Vec<Node> = fields
            .iter()
            .filter_map(|field| {
                let (title, description) = (self.name_of(server, field), self.of_option(server, field.id, "about").unwrap_or_default());
                let found = [title.as_str(), &description, field.id].iter().any(|words| words.to_lowercase().contains(&wanted));
                // A computer that's behind may not know it
                let children = vec![self.control(id, computer, server, field, all.get(field.id).filter(|_| found)?)];
                Some(PaperSettingItem { key: field.id.into(), title, description, children }.into())
            })
            .collect();
        children.push(match rows.is_empty() {
            true => PaperEmptyState { icon: "search".into(), title: self.say("options.noMatches"), ..Default::default() }.into(),
            false => PaperSettingList { key: "options".into(), children: rows }.into(),
        });
        children
    }

    fn control(&self, id: &str, computer: &Computer, server: &Server, field: &Field, value: &Value) -> Node {
        let value = self.choosing.sent.get(field.id).map_or(value, |(_, sent)| sent);
        let (key, disabled) = (field.id.to_string(), computer.away.is_some());
        let on_change = Action::new(Act::Set(id.into(), key.clone()));
        match field.kind {
            Kind::Switch { usual } => PaperToggle { key, checked: value.as_bool().unwrap_or(usual), disabled, on_change, ..Default::default() }.into(),
            Kind::Number { least, most, .. } => {
                let draft = self.choosing.drafts.get(field.id);
                let error = (draft.is_some() || field.kind.fit(value).is_none()).then(|| {
                    let label = self.name_of(server, field);
                    WORDS.get(&self.lang, "options.wholeNumber", &[("label", &label), ("min", &least), ("max", &most)])
                });
                PaperInput {
                    key,
                    r#type: InputType::Number,
                    value: draft.cloned().unwrap_or_else(|| text(value)),
                    error: error.unwrap_or_default(),
                    disabled,
                    on_change,
                    ..Default::default()
                }
                .into()
            }
            Kind::Slider { least, most, step, marks, usual } => PaperRange {
                key,
                value: value.as_f64().unwrap_or(usual),
                min: least,
                max: most,
                step: Some(step),
                format_value: self.of_option(server, field.id, "format").unwrap_or_else(|| "{value}".into()),
                marks: marks.into(),
                disabled,
                on_change,
            }
            .into(),
            // Never among them
            Kind::Message => Node::Text(String::new()),
            Kind::Pick { of, .. } => {
                let item = |own: &&str| {
                    let children = self.of_option(server, field.id, own).unwrap_or_else(|| (*own).into());
                    Node::from(PaperSelectMenuItem { value: (*own).into(), children, ..Default::default() })
                };
                let children = of.iter().map(item).collect();
                PaperSelectMenu { key, value: text(value), disabled, on_value_change: on_change, children, ..Default::default() }.into()
            }
        }
    }
}

fn fields(server: &Server) -> Vec<Field> {
    let runs = crate::games::find(&server.game).and_then(|game| game.runs);
    let mut all = runs.map(|runs| runs.fields(&server.facts.version)).unwrap_or_default();
    all.retain(|field| !matches!(field.kind, Kind::Message));
    all
}
