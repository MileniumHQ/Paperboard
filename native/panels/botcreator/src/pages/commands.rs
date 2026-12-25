//! A bot's commands, and how one is made.
use std::collections::HashSet;

use botcreator::{
    WORDS,
    commands::{self, Command, CommandOption, GLOBAL, LONGEST_DESCRIPTION, LONGEST_NAME, OptionType},
    platform::Platform,
};
use paper::{everywhere::key, problem::Result, *};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    window::{Act, Computer, Dialog, Window, column, icon, overview, row, text},
    words::{Shown, Standing},
};

/// What's set for a new command. Its parameters go by an ID that's only for this.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Field {
    Name,
    Description,
    Scope,
    UserInstall,
    OptionType(String),
    OptionName(String),
    OptionDescription(String),
    Required(String),
}

#[derive(Default)]
pub struct Draft {
    pub own: Command,
    /// These say what's wrong with them: one that was only just opened isn't a mistake.
    touched: HashSet<Field>,
    options: u32,
}

impl Draft {
    /// In the only server that a bot is in, as it's there at once. For all of them it takes a while.
    pub fn new(platform: Platform, servers: &[botcreator::life::Place]) -> Self {
        let scope = match servers {
            [only] if platform == Platform::Discord => only.id.clone(),
            _ => GLOBAL.into(),
        };
        Self { own: Command { scope, ..Default::default() }, ..Default::default() }
    }

    pub fn touch(&mut self, field: Field) {
        self.touched.insert(field);
    }

    pub fn set(&mut self, field: Field, value: Value) {
        let text = value.as_str().unwrap_or_default().to_string();
        let own = &mut self.own;
        match &field {
            Field::Name => own.name = text,
            Field::Description => own.description = text,
            Field::Scope => {
                // Discord has those only for all servers
                own.user_install &= text == GLOBAL;
                own.scope = text;
            }
            Field::UserInstall => own.user_install = value == true,
            Field::OptionType(id) | Field::OptionName(id) | Field::OptionDescription(id) | Field::Required(id) => {
                let Some(option) = own.options.iter_mut().find(|own| own.id == *id) else { return };
                match &field {
                    Field::OptionType(_) => option.r#type = serde_json::from_value(value).unwrap_or_default(),
                    Field::OptionName(_) => option.name = text,
                    Field::OptionDescription(_) => option.description = text,
                    _ => option.required = value == true,
                }
            }
        }
        self.touch(field);
    }

    pub fn add_option(&mut self) {
        self.options += 1;
        self.own.options.push(CommandOption { id: self.options.to_string(), ..Default::default() });
    }

    pub fn remove_option(&mut self, id: &str) {
        self.own.options.retain(|own| own.id != id);
    }

    pub fn move_option(&mut self, id: &str, up: bool) {
        let options = &mut self.own.options;
        let Some(at) = options.iter().position(|own| own.id == id) else { return };
        let to = if up { at.checked_sub(1) } else { Some(at + 1) };
        if let Some(to) = to.filter(|to| *to < options.len()) {
            options.swap(at, to);
        }
    }

    fn is_taken(&self, bot: &Shown) -> bool {
        let name = commands::plain(&self.own.name);
        bot.commands.iter().any(|own| own.scope == self.own.scope && own.name == name)
    }

    /// It can be made.
    pub fn is_right(&self, bot: &Shown) -> bool {
        let options = &self.own.options;
        commands::check_name(&self.own.name, bot.platform).is_ok()
            && commands::check_description(&self.own.description).is_ok()
            && !self.is_taken(bot)
            && (0..options.len()).all(|at| commands::check_option(options, at).is_ok())
    }
}

fn symbol_of(kind: OptionType) -> &'static str {
    match kind {
        OptionType::String => "text_fields",
        OptionType::Integer | OptionType::Number => "numbers",
        OptionType::Boolean => "toggle_on",
        OptionType::User => "person",
        OptionType::Channel => "tag",
        OptionType::Role => "badge",
        OptionType::Mentionable => "group",
    }
}

pub(super) fn id_of(kind: OptionType) -> String {
    serde_json::to_value(kind).ok().and_then(|own| own.as_str().map(Into::into)).unwrap_or_default()
}

impl Window {
    pub(crate) fn commands(&self, computer: &Computer, bot: &Shown) -> Node {
        let id = key(&computer.info.id, &bot.id);
        let create = PaperButton {
            key: "create".into(),
            variant: PaperButtonVariant::Success,
            effect: true,
            on_click: Action::new(Act::NewCommand),
            children: nodes![icon("add"), self.say("commands.create")],
            ..Default::default()
        };
        let mut children = nodes![PaperPageHeader {
            icon: "terminal".into(),
            title: self.say("commands.title"),
            subtitle: self.say(&format!("commands.subtitle.{}", bot.platform.id())),
            children: nodes![create],
            ..Default::default()
        }];
        let online = bot.standing == Standing::Online;
        if !online {
            children.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "cloud_off".into(),
                title: self.say("commands.offline.title"),
                children: nodes![self.say("commands.offline.body")],
                ..Default::default()
            }]);
        }
        if let Some(why) = bot.commands_trouble.as_ref().filter(|_| online) {
            children.extend(nodes![PaperError {
                title: self.platform_words("commands.registerFailed", bot.platform),
                error: why.clone(),
                ..Default::default()
            }]);
        }
        if bot.platform == Platform::Slack {
            children.push(self.in_slack(bot));
        }
        if bot.commands.is_empty() {
            let empty = PaperEmptyState {
                icon: "terminal".into(),
                title: self.say(if bot.platform == Platform::Discord { "commands.empty.titleDiscord" } else { "commands.empty.title" }),
                description: self.say("commands.empty.description"),
                ..Default::default()
            };
            children.extend(nodes![PaperCard { padding: Some(PaperSpacing::None), children: nodes![empty], ..Default::default() }]);
        } else {
            let items = bot.commands.iter().map(|own| self.command(&id, computer, bot, own)).collect();
            children.extend(nodes![PaperSettingList { key: "commands".into(), children: items }]);
        }
        Self::page("commands", children)
    }

    /// Slack has nobody but a person add a command: that's done in its app's settings.
    fn in_slack(&self, bot: &Shown) -> Node {
        let link = PaperLink {
            href: format!("https://api.slack.com/apps/{}/slash-commands", bot.application_id),
            size: Some(2),
            children: self.say("commands.slack.link"),
        };
        let body = WORDS.get(&self.lang, "commands.slack.body", &[]);
        let (before, after) = body.split_once("{link}").unwrap_or((&body, ""));
        PaperQuote {
            variant: Some(PaperRole::Primary),
            icon: "info".into(),
            title: self.say("commands.slack.title"),
            children: nodes![before, link, after],
            ..Default::default()
        }
        .into()
    }

    fn command(&self, id: &str, computer: &Computer, bot: &Shown, own: &Command) -> Node {
        let badge = |variant, children| Node::from(PaperBadge { variant, children, ..Default::default() });
        let mut controls = Vec::new();
        if !own.options.is_empty() {
            controls.push(badge(PaperBadgeVariant::Monochrome, WORDS.get(&self.lang, "commands.parameters", &[("count", &own.options.len())])));
        }
        if own.user_install {
            controls.push(badge(PaperBadgeVariant::Monochrome, self.say("commands.userApp")));
        }
        if bot.platform == Platform::Discord {
            let places = overview(computer, bot).map(|own| own.places.as_slice()).unwrap_or_default();
            let server = || places.iter().find(|place| place.id == own.scope).map_or(own.scope.clone(), |place| place.name.clone());
            controls.push(match own.scope == GLOBAL {
                true => badge(PaperBadgeVariant::Monochrome, self.say("commands.scopeGlobal")),
                false => badge(PaperBadgeVariant::Primary, server()),
            });
        }
        let name = format!("/{}", own.name);
        let remove = Dialog::RemoveCommand { bot: id.into(), id: own.id.clone(), name: own.name.clone() };
        controls.extend(nodes![
            PaperCopyButton { text: name.clone(), title: self.say("commands.copy"), ..Default::default() },
            PaperButton {
                key: "remove".into(),
                size: ControlSize::Tiny,
                variant: PaperButtonVariant::Danger,
                icon: true,
                title: self.say("commands.deleteTitle"),
                on_click: Action::new(Act::Ask(remove)),
                children: nodes![icon("delete")],
                ..Default::default()
            }
        ]);
        PaperSettingItem {
            key: own.id.clone(),
            title: name,
            family: TextFamily::Code,
            description: own.description.clone(),
            warning: String::new(),
            children: nodes![PaperFlex { wrap: true, ..row(PaperSpacing::Half, controls) }],
        }
        .into()
    }

    /// What's wrong with a field, once someone was in it.
    fn wrong(&self, field: &Field, checked: Result<()>) -> String {
        checked.err().filter(|_| self.draft.touched.contains(field)).map(|why| why.say(&self.lang)).unwrap_or_default()
    }

    fn typed(&self, field: Field, words: &str, value: &str, error: String) -> PaperInput {
        PaperInput {
            key: format!("{field:?}"),
            value: value.into(),
            label: self.say(words),
            full_width: true,
            error,
            on_input: Action::new(Act::Set(field.clone())),
            on_blur: Action::new(Act::Touch(field)),
            ..Default::default()
        }
    }

    pub(crate) fn new_command(&self, computer: &Computer, bot: &Shown) -> Node {
        let (draft, discord) = (&self.draft, bot.platform == Platform::Discord);
        let own = &draft.own;
        let name_wrong = match draft.is_taken(bot) && draft.touched.contains(&Field::Name) {
            true => self.say("commands.alreadyExists"),
            false => self.wrong(&Field::Name, commands::check_name(&own.name, bot.platform)),
        };
        let description_wrong = self.wrong(&Field::Description, commands::check_description(&own.description));
        let mut first = nodes![
            PaperInput {
                placeholder: self.say("commands.form.commandPlaceholder"),
                // The slash before it can be typed too
                max_length: Some(LONGEST_NAME as u32 + 1),
                ..self.typed(Field::Name, "commands.form.command", &own.name, name_wrong)
            },
            PaperInput {
                max_length: Some(LONGEST_DESCRIPTION as u32),
                ..self.typed(Field::Description, "commands.form.description", &own.description, description_wrong)
            },
        ];
        if discord {
            first.extend(self.reach(computer, bot));
        }
        let mut children = nodes![column(PaperSpacing::Half, first)];
        if discord {
            children.push(self.parameters());
        }
        let (words, symbol) = if self.waits { ("commands.form.creating", "hourglass_top") } else { ("commands.form.create", "add") };
        let create = PaperButton {
            key: "make".into(),
            variant: PaperButtonVariant::Success,
            disabled: self.waits || !draft.is_right(bot),
            on_click: Action::new(Act::Create),
            children: nodes![icon(symbol), self.say(words)],
            ..Default::default()
        };
        let (title, size) = if discord { ("commands.form.titleDiscord", ModalSize::Large) } else { ("commands.form.title", ModalSize::Medium) };
        let children = nodes![column(PaperSpacing::Full, children)];
        Self::modal(self.say(title), size, children, nodes![self.cancel(), create])
    }

    /// Where it can be used.
    fn reach(&self, computer: &Computer, bot: &Shown) -> Vec<Node> {
        let own = &self.draft.own;
        let item = |value: &str, symbol: &str, children: String| {
            Node::from(PaperSelectMenuItem { value: value.into(), icon: symbol.into(), children, ..Default::default() })
        };
        let places = overview(computer, bot).map(|own| own.places.as_slice()).unwrap_or_default();
        let in_server = |own: &botcreator::life::Place| item(&own.id, "dns", WORDS.get(&self.lang, "commands.form.thisServerOnly", &[("server", &own.name)]));
        let scopes = [item(GLOBAL, "public", self.say("commands.form.globalScope"))].into_iter().chain(places.iter().map(in_server)).collect();
        let mut children = nodes![PaperSelectMenu {
            key: "scope".into(),
            value: own.scope.clone(),
            full_width: true,
            on_value_change: Action::new(Act::Set(Field::Scope)),
            children: scopes,
            ..Default::default()
        }];
        if own.scope != GLOBAL {
            return children;
        }
        children.extend(nodes![
            PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "schedule".into(),
                title: self.say("commands.form.propagation.title"),
                children: nodes![self.say("commands.form.propagation.body")],
                ..Default::default()
            },
            PaperCheckbox {
                key: "user install".into(),
                checked: own.user_install,
                label: self.say("commands.form.userApp"),
                on_change: Action::new(Act::Set(Field::UserInstall)),
                ..Default::default()
            }
        ]);
        if own.user_install {
            children.extend(nodes![text(PaperTextPreset::Hint, self.say("commands.form.userAppHint"))]);
        }
        children
    }

    fn parameters(&self) -> Node {
        let options = &self.draft.own.options;
        let add = PaperButton {
            key: "add".into(),
            on_click: Action::new(Act::AddOption),
            children: nodes![icon("add"), self.say("commands.form.addParameter")],
            ..Default::default()
        };
        let heading = text(PaperTextPreset::Heading, self.say("commands.form.parameters"));
        let mut children = nodes![PaperFlex { justify: Justify::SpaceBetween, ..row(PaperSpacing::None, nodes![heading, add]) }];
        if options.is_empty() {
            children.extend(nodes![text(PaperTextPreset::Hint, self.say("commands.form.noParameters"))]);
        }
        children.extend((0..options.len()).map(|at| self.parameter(options, at)));
        column(PaperSpacing::Half, children).into()
    }

    fn parameter(&self, options: &[CommandOption], at: usize) -> Node {
        let own = &options[at];
        let kind = |kind: OptionType| {
            let value = id_of(kind);
            let children = self.say(&format!("optionTypes.{value}"));
            Node::from(PaperSelectMenuItem { value, icon: symbol_of(kind).into(), children, ..Default::default() })
        };
        let kinds = PaperSelectMenu {
            key: "type".into(),
            value: id_of(own.r#type),
            on_value_change: Action::new(Act::Set(Field::OptionType(own.id.clone()))),
            children: OptionType::ALL.into_iter().map(kind).collect(),
            ..Default::default()
        };
        let field = Field::OptionName(own.id.clone());
        let wrong = self.wrong(&field, commands::check_option_name(options, at));
        let name = self.typed(field, "commands.form.parameterName", &own.name, wrong);
        let field = Field::OptionDescription(own.id.clone());
        let wrong = self.wrong(&field, commands::check_option_description(own));
        let description = self.typed(field, "commands.form.parameterDescription", &own.description, wrong);
        let button = |symbol: &str, words: &str, disabled, act| PaperButton {
            key: symbol.into(),
            size: ControlSize::Tiny,
            icon: true,
            title: self.say(words),
            disabled,
            on_click: Action::new(act),
            children: nodes![icon(symbol)],
            ..Default::default()
        };
        let buttons = nodes![
            button("arrow_upward", "commands.form.moveUp", at == 0, Act::MoveOption(own.id.clone(), true)),
            button("arrow_downward", "commands.form.moveDown", at + 1 == options.len(), Act::MoveOption(own.id.clone(), false)),
            PaperButton { variant: PaperButtonVariant::Danger, ..button("delete", "commands.form.removeParameter", false, Act::RemoveOption(own.id.clone())) },
        ];
        let line = nodes![
            PaperFlex { width: Some(PaperSize::Field), children: nodes![kinds], ..Default::default() },
            PaperFlex { grow: true, min_width: Some(PaperSize::FieldMedium), children: nodes![name], ..Default::default() },
            PaperFlex { align: Align::Stretch, ..row(PaperSpacing::Onefourth, buttons) },
        ];
        let required = PaperCheckbox {
            key: "required".into(),
            checked: own.required,
            label: self.say("commands.form.required"),
            on_change: Action::new(Act::Set(Field::Required(own.id.clone()))),
            ..Default::default()
        };
        let mut children = nodes![PaperFlex { align: Align::End, wrap: true, ..row(PaperSpacing::Half, line) }, description, required];
        if own.required && options[..at].iter().any(|before| !before.required) {
            children.extend(nodes![text(PaperTextPreset::Hint, self.say("commands.form.requiredFirst"))]);
        }
        PaperCard { key: own.id.clone(), gap: PaperSpacing::Half, children, ..Default::default() }.into()
    }
}
