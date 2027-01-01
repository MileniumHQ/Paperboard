//! What a window shows of how a server is set.
use std::{collections::BTreeMap, iter};

use paper::*;
use serde_json::{Map, Value};

use crate::{
    WORDS,
    games::{
        self,
        options::{Field, Kind, Page, text},
    },
    window::{Act, Computer, Tab, Then, Window, find, row},
    words::{Look, Rule, Seen, Server, Status, To},
};

/// The most that a number can be to Java.
const UNLIMITED: i64 = i32::MAX as i64;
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
    pub id: String,
    pub title: String,
    pub about: String,
    /// What can go wrong with it.
    pub warning: String,
    pub kind: Kind,
    pub value: Value,
    /// How a slider says its value.
    pub format: String,
    /// What's to be typed, where nothing is yet.
    pub placeholder: String,
    /// What there is to pick, by name.
    pub picks: Vec<(&'static str, String)>,
    pub act: Act,
    /// What it's listed under.
    pub section: &'static str,
    /// Nobody can set it now.
    pub locked: bool,
}

impl Row {
    /// One that nothing is said of yet.
    pub fn new(id: &str, kind: Kind, value: Value, act: Act) -> Self {
        let (title, about, warning) = Default::default();
        Self {
            id: id.into(),
            title,
            about,
            warning,
            kind,
            value,
            format: String::new(),
            placeholder: String::new(),
            picks: Vec::new(),
            act,
            section: "",
            locked: false,
        }
    }
}

impl Choosing {
    /// Shows this at once, until it's done. Nothing, when it can't be that.
    pub fn choose(&mut self, kind: Kind, id: &str, value: &Value) -> Option<(Value, Then)> {
        let Some(value) = kind.fit(value) else {
            self.drafts.insert(id.into(), text(value));
            return None;
        };
        self.drafts.remove(id);
        self.last += 1;
        self.sent.insert(id.into(), (self.last, value.clone()));
        Some((value, Then::Set(id.into(), self.last)))
    }

    /// What was chosen for this, and isn't done yet.
    pub fn sent(&self, id: &str) -> Option<&Value> {
        self.sent.get(id).map(|(_, value)| value)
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
        let limits = match fields(server).iter().find(|own| own.id == id).map(|own| own.kind) {
            Some(Kind::Slider { least, most, step, .. }) => (least, most, step),
            _ => (0., 0., 0.),
        };
        let values: [(&str, &dyn std::fmt::Display); 3] = [("min", &limits.0), ("max", &limits.1), ("step", &limits.2)];
        games::words(&self.lang, "options", &server.game, &format!("{id}.{part}"), &values)
    }

    /// Whether someone can set it by hand.
    pub fn is_named(&self, server: &Server, id: &str) -> bool {
        self.of_option(server, id, "name").is_some()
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
        Look::Rules { server: server.id.clone() }
    }

    pub fn rules_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let mut children = nodes![PaperPageHeader { icon: "list_alt_check".into(), title: self.say("rules.title"), ..Default::default() }];
        children.extend(self.away(computer));
        match computer.seen(&self.looks_at_rules(server)) {
            Some(Seen::Rules { all, trouble }) => {
                children.extend(trouble.iter().flat_map(|why| nodes![self.trouble_with("rules.unreadable", why)]));
                let online = server.live.status == Status::Online;
                let row = |rule: &Rule| Row {
                    title: rule.name.clone(),
                    about: rule.about.clone(),
                    ..Row::new(&rule.id, kind(rule), rule.value.clone(), Act::SetRule(id.into(), rule.id.clone()))
                };
                if !all.is_empty() {
                    children.push(self.search("rules.search"));
                    let quote = PaperQuote {
                        variant: Some(PaperRole::Warning),
                        icon: "info".into(),
                        title: self.say("rules.offlineTitle"),
                        children: nodes![self.say("rules.offline")],
                        ..Default::default()
                    };
                    children.extend((!online && computer.away.is_none()).then(|| quote.into()));
                    children.push(self.rows(computer, all.iter().map(row).collect()));
                    children.push(self.credit(online));
                }
            }
            _ if computer.away.is_some() => {}
            _ => children.push(self.quiet("options.loading")),
        }
        PaperPage { key: "rules".into(), children, ..Default::default() }.into()
    }

    /// Whose words those of the rules are.
    fn credit(&self, online: bool) -> Node {
        let credit = self.say("rules.credit");
        let live = if online { self.say("rules.live") + " " } else { String::new() };
        Self::linking(&(live + &credit), "{link}", "Minecraft Wiki", "https://minecraft.wiki/w/Game_rule")
    }

    pub fn options_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let advanced = self.tab == Tab::Advanced;
        let (symbol, title) = if advanced { ("settings", "options.advanced") } else { ("tune", "options.title") };
        let mut children = nodes![PaperPageHeader { icon: symbol.into(), title: self.say(title), ..Default::default() }];
        children.extend(self.away(computer));
        let fields: Vec<Field> = fields(server).into_iter().filter(|field| field.page == if advanced { Page::Advanced } else { Page::Options }).collect();
        match computer.seen(&Look::Options { server: server.id.clone() }) {
            Some(Seen::Options { all, trouble }) => {
                children.extend(trouble.iter().flat_map(|why| nodes![self.trouble_with("options.unreadable", why)]));
                if !all.is_empty() {
                    if fields.len() > MANY {
                        children.push(self.search("options.search"));
                    }
                    let locked = is_locked(server);
                    children.push(if locked { self.not_now("options.running", "options.runningMessage") } else { self.when(server, &fields) });
                    // A computer that's behind may not know it
                    let row = |field: &Field| {
                        let own = self.row_of(server, field, all.get(field.id)?.clone(), Act::Set(id.into(), field.id.into()));
                        Some(Row { locked, ..own })
                    };
                    children.push(self.sections(computer, server, fields.iter().filter_map(row).collect()));
                }
            }
            _ if computer.away.is_some() => {}
            _ => children.push(self.quiet("options.loading")),
        }
        PaperPage { key: title.into(), children, ..Default::default() }.into()
    }

    /// Small words where something isn't there yet, or never will be.
    pub fn quiet(&self, words: &str) -> Node {
        PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: self.say(words), ..Default::default() }.into()
    }

    /// What went wrong, and why.
    pub fn trouble_with(&self, title: &str, why: &str) -> PaperError {
        PaperError { title: self.say(title), error: why.into(), ..Default::default() }
    }

    /// What a server that runs takes in at once.
    fn when(&self, server: &Server, fields: &[Field]) -> Node {
        let runs = Self::game(server).and_then(|game| game.runs).filter(|_| server.live.status != Status::Offline);
        let at_once = |field: &&Field| {
            let usual = field.kind.usual();
            runs.is_some_and(|runs| {
                runs.order(field.id, &usual).is_some()
                    || !runs.commands(&server.choice.version, field.id, &Map::from_iter([(field.id.into(), usual.clone())])).is_empty()
            })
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
        PaperQuote { variant: Some(PaperRole::Warning), icon: "info".into(), title: self.say("options.when"), children: nodes![words], ..Default::default() }
            .into()
    }

    /// It can't be done while the server runs.
    pub fn not_now(&self, title: &str, words: &str) -> Node {
        PaperQuote {
            variant: Some(PaperRole::Warning),
            icon: "warning".into(),
            title: self.say(title),
            children: nodes![self.say(words)],
            ..Default::default()
        }
        .into()
    }

    /// An option, that's set to this.
    pub fn row_of(&self, server: &Server, field: &Field, value: Value, act: Act) -> Row {
        // What was set is told to nobody, only that it was
        let is_set = matches!(field.kind, Kind::Secret { .. }) && self.choosing.sent(field.id).unwrap_or(&value).as_bool() == Some(true);
        let named = |own: &&'static str| (*own, self.of_option(server, field.id, own).unwrap_or_else(|| (*own).into()));
        Row {
            title: self.name_of(server, field),
            about: self.of_option(server, field.id, "about").unwrap_or_default(),
            format: self.of_option(server, field.id, "format").unwrap_or_else(|| "{value}".into()),
            placeholder: self.of_option(server, field.id, if is_set { "set" } else { "placeholder" }).unwrap_or_default(),
            picks: if let Kind::Pick { of, .. } = field.kind { of.iter().map(named).collect() } else { Vec::new() },
            section: field.section,
            ..Row::new(field.id, field.kind, value, act)
        }
    }

    pub fn setting(&self, computer: &Computer, own: Row) -> Node {
        let (key, title, description, warning) = (own.id.clone(), own.title.clone(), own.about.clone(), own.warning.clone());
        PaperSettingItem { key, title, description, warning, children: vec![self.control(computer, own)], ..Default::default() }.into()
    }

    /// Where someone says which ones they look for.
    fn search(&self, words: &str) -> Node {
        let input = PaperInput {
            key: "search".into(),
            icon: "search".into(),
            placeholder: self.say(words),
            value: self.choosing.search.clone(),
            full_width: true,
            on_input: Action::new(Act::Find),
            ..Default::default()
        };
        PaperCard { key: "search".into(), padding: Some(PaperSpacing::Full), children: nodes![input], ..Default::default() }.into()
    }

    /// Those that someone looks for, under the titles of their sections.
    fn sections(&self, computer: &Computer, server: &Server, mut all: Vec<Row>) -> Node {
        self.find(&mut all);
        let mut sections: Vec<(&str, Vec<Row>)> = Vec::new();
        for own in all {
            match sections.iter_mut().find(|(section, _)| *section == own.section) {
                Some((_, rows)) => rows.push(own),
                None => sections.push((own.section, vec![own])),
            }
        }
        // The first are those that need no title
        sections.sort_by_key(|(section, _)| !section.is_empty());
        if sections.len() < 2 && sections.first().is_none_or(|(section, _)| section.is_empty()) {
            return self.rows(computer, sections.into_iter().flat_map(|(_, rows)| rows).collect());
        }
        let draw = |(section, rows): (&str, Vec<Row>)| {
            let say = |part: &str| games::words(&self.lang, "options", &server.game, &format!("sections.{section}.{part}"), &[]);
            let words = |weight, words| PaperText { size: Some(2), weight, color: Some(PaperColor::TextSubtle), children: words, ..Default::default() }.into();
            let title = say("title").map(|title| {
                let children = iter::once(words(Some(700), title)).chain(say("about").map(|about| words(None, about))).collect();
                PaperFlex { direction: FlexDirection::Column, gap: PaperSpacing::Onefourth, children, ..Default::default() }.into()
            });
            let children = title.into_iter().chain([self.rows(computer, rows)]).collect();
            Node::from(PaperFlex { key: section.into(), direction: FlexDirection::Column, gap: PaperSpacing::Half, children, ..Default::default() })
        };
        let children = sections.into_iter().map(draw).collect();
        PaperFlex { key: "sections".into(), direction: FlexDirection::Column, gap: PaperSpacing::Full, children, ..Default::default() }.into()
    }

    fn find(&self, all: &mut Vec<Row>) {
        let wanted = self.choosing.search.trim().to_lowercase();
        all.retain(|own| [&own.title, &own.about, &own.id].iter().any(|words| words.to_lowercase().contains(&wanted)));
    }

    /// Those that someone looks for.
    pub fn rows(&self, computer: &Computer, mut all: Vec<Row>) -> Node {
        self.find(&mut all);
        match all.is_empty() {
            true => PaperEmptyState { icon: "search".into(), title: self.say("options.noMatches"), ..Default::default() }.into(),
            false => PaperSettingList { key: "options".into(), children: all.into_iter().map(|own| self.setting(computer, own)).collect() }.into(),
        }
    }

    fn control(&self, computer: &Computer, own: Row) -> Node {
        let Row { id: key, title, kind, format, placeholder, picks, act, locked, .. } = own;
        let value = self.choosing.sent(&key).unwrap_or(&own.value);
        let (disabled, on_change) = (locked || computer.away.is_some(), Action::new(act));
        let draft = self.choosing.drafts.get(&key);
        let typed = draft.cloned().unwrap_or_else(|| text(value));
        match kind {
            Kind::Switch { usual } => PaperToggle { key, checked: value.as_bool().unwrap_or(usual), disabled, on_change, ..Default::default() }.into(),
            Kind::Number { least, most, .. } => {
                let words = match (least, most) {
                    (i64::MIN, _) => "rules.wholeNumber",
                    // The game has no limit of its own
                    (_, UNLIMITED) => "options.wholeAtLeast",
                    _ => "options.wholeNumber",
                };
                let wrong = draft.is_some() || kind.fit(value).is_none();
                let error = if wrong { WORDS.get(&self.lang, words, &[("label", &title), ("min", &least), ("max", &most)]) } else { String::new() };
                PaperInput { key, r#type: InputType::Number, value: typed, error, disabled, on_change, ..Default::default() }.into()
            }
            Kind::Decimal { least, most, .. } => {
                let wrong = draft.is_some() || kind.fit(value).is_none();
                let error = if wrong { WORDS.get(&self.lang, "options.number", &[("label", &title), ("min", &least), ("max", &most)]) } else { String::new() };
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
            Kind::Text { longest, .. } => {
                PaperInput { key, value: typed, placeholder, max_length: u32::try_from(longest).ok(), disabled, on_change, ..Default::default() }.into()
            }
            Kind::Secret { .. } => {
                let input = PaperInput {
                    key: key.clone(),
                    r#type: InputType::Password,
                    // What was set is told to nobody
                    clears: true,
                    placeholder,
                    full_width: true,
                    disabled,
                    on_change: on_change.clone(),
                    ..Default::default()
                };
                let remove = PaperButton {
                    key: "remove".into(),
                    size: ControlSize::Tiny,
                    disabled,
                    on_click: on_change,
                    children: nodes![self.say("options.removeSecret")],
                    ..Default::default()
                };
                let field = PaperFlex { width: Some(PaperSize::FieldWide), children: nodes![input], ..Default::default() };
                let is_set = matches!(value, Value::Bool(true)) || value.as_str().is_some_and(|own| !own.is_empty());
                let children = iter::once(field.into()).chain(is_set.then(|| remove.into())).collect();
                PaperFlex { key, ..row(PaperSpacing::Half, children) }.into()
            }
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
        _ => Kind::Text { usual: "", optional: false, longest: usize::MAX },
    }
}

/// Nothing about it can be set until it stops.
pub fn is_locked(server: &Server) -> bool {
    let runs = Window::game(server).and_then(|game| game.runs);
    server.live.status != Status::Offline && runs.is_some_and(|runs| !runs.sets_while_running())
}

pub fn fields(server: &Server) -> Vec<Field> {
    let runs = crate::games::find(&server.game).and_then(|game| game.runs);
    let mut all = runs.map(|runs| runs.fields(&server.choice.software, &server.facts.version)).unwrap_or_default();
    all.retain(|field| !matches!(field.kind, Kind::Message));
    all
}
