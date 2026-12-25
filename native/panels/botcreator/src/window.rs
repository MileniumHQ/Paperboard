//! What a window shows of the bots: all of them, one with its pages, or how a new one is made.
use std::collections::HashMap;

use botcreator::{WORDS, platform::Platform};
use paper::{
    everywhere::{self, Away, place_of},
    panel::Panel,
    *,
};
use serde::{Deserialize, Serialize};

use crate::{
    pages::{
        commands::{Draft, Field},
        credential::Credential,
        servers::Visit,
        setup::{SETUPS, Setup},
    },
    words::{Look, Overview, Seen, Shown, State},
};

/// What other computers call this panel.
pub const NAME: &str = "Bot Creator";

pub type Computer = everywhere::Computer<State, Then>;

/// Everything a person can do here. Bots go by their `key`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Act {
    Open(String),
    Home,
    /// The page that's chosen in a bot's menu is the value.
    Tab,
    New,
    Pick(Platform),
    /// Whether it's on is.
    Enable(String),
    Menu(String),
    CloseMenu,
    Ask(Dialog),
    CloseDialog,
    /// The bots of this computer.
    ReadAgain(String),
    // What's typed for a new bot, or for the one that the dialog is about
    Token,
    AppToken,
    Replace,
    Delete,
    // The steps to a new one
    Back,
    On,
    Leave,
    RunsOn,
    SlackName,
    NeedsName,
    // Of the bot that's shown
    NewCommand,
    Set(Field),
    /// Someone was in this one, so it says what's wrong with it.
    Touch(Field),
    AddOption,
    RemoveOption(String),
    /// Up or down.
    MoveOption(String, bool),
    Create,
    RemoveCommand,
    Server(String),
    LeaveServer,
    LookAgain,
    Seek,
    Search,
    Channel,
    Message,
    Send,
    /// Whether an invite asks for this.
    Permission(String),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Dialog {
    /// Which platform a new bot is for.
    Platforms,
    Replace(String),
    /// Its platform kept its commands when it's `refused`.
    Delete {
        bot: String,
        refused: bool,
    },
    NewCommand(String),
    /// By its ID and its name.
    RemoveCommand {
        bot: String,
        id: String,
        name: String,
    },
}

impl Dialog {
    fn bot(&self) -> Option<&str> {
        match self {
            Self::Platforms => None,
            Self::Replace(bot) | Self::Delete { bot, .. } | Self::NewCommand(bot) | Self::RemoveCommand { bot, .. } => Some(bot),
        }
    }
}

/// What a window does once something it asked for is done.
pub enum Then {
    Nothing,
    /// A new bot on this computer.
    Added(String),
    Replaced,
    Deleted,
    /// It's to be online or not by now. What's said when that didn't go well comes with it.
    Flipped {
        bot: String,
        on: bool,
        title: String,
    },
    Created,
    /// The command of this name.
    Removed {
        bot: String,
        name: String,
    },
    /// Into the channel of this name.
    Sent(String),
}

/// The pages of a bot.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tab {
    #[default]
    Overview,
    Commands,
    Servers,
    Invite,
    Configuration,
}

impl Tab {
    /// What it goes by in the menu.
    fn name(self) -> &'static str {
        match self {
            Self::Overview => "overview",
            Self::Commands => "commands",
            Self::Servers => "servers",
            Self::Invite => "invite",
            Self::Configuration => "configuration",
        }
    }
}

#[derive(Default)]
pub enum Page {
    #[default]
    All,
    Bot(String),
    Setup(Setup),
}

/// The names of the pictures.
pub struct Art {
    logos: HashMap<Platform, String>,
    /// The screenshots of each step to a new bot, for a light theme and a dark one.
    pub shots: HashMap<&'static str, (String, String)>,
}

impl Art {
    pub fn new(panel: &mut Panel) -> Self {
        let logos: [(Platform, &[u8]); 3] = [
            (Platform::Discord, include_bytes!("../art/platforms/discord.png")),
            (Platform::Telegram, include_bytes!("../art/platforms/telegram.png")),
            (Platform::Slack, include_bytes!("../art/platforms/slack.png")),
        ];
        Self {
            logos: logos.into_iter().map(|(platform, file)| (platform, panel.picture(file))).collect(),
            shots: SETUPS
                .iter()
                .flat_map(|own| own.steps)
                .filter_map(|own| own.shot.as_ref())
                .map(|own| (own.name, (panel.picture(own.light), panel.picture(own.dark))))
                .collect(),
        }
    }

    pub fn logo(&self, platform: Platform) -> String {
        self.logos[&platform].clone()
    }

    /// A bot's picture, or its platform's logo when it has none. While there's none yet that's an empty one.
    pub fn of(&self, bot: &Shown) -> String {
        if bot.has_picture { bot.picture.clone() } else { self.logo(bot.platform) }
    }

    /// The same, with what stands for a picture that isn't there.
    pub fn avatar(&self, bot: &Shown, size: AvatarSize) -> PaperAvatar {
        let accent = bot.picture_lost.then_some(PaperRole::Danger);
        PaperAvatar { src: self.of(bot), alt: bot.name.clone(), size, fallback_icon: "smart_toy".into(), accent, ..Default::default() }
    }
}

#[derive(Default)]
pub struct Window {
    pub lang: String,
    pub page: Page,
    pub tab: Tab,
    /// Of this bot.
    pub menu: Option<String>,
    pub dialog: Option<Dialog>,
    /// Something that can't be taken back is on its way.
    pub waits: bool,
    /// For the bot that the dialog is about.
    pub credential: Credential,
    pub draft: Draft,
    pub visit: Visit,
    /// Which an invite asks for, unless that's the usual ones.
    pub permissions: Option<Vec<String>>,
    /// Bots that were turned on and aren't online yet, with what's said when they can't be.
    pub flips: Vec<(String, String)>,
}

pub fn icon(symbol: &str) -> PaperIcon {
    PaperIcon { symbol: symbol.into(), ..Default::default() }
}

pub fn row(gap: PaperSpacing, children: Vec<Node>) -> PaperFlex {
    PaperFlex { direction: FlexDirection::Row, align: Align::Center, gap, children, ..Default::default() }
}

pub fn column(gap: PaperSpacing, children: Vec<Node>) -> PaperFlex {
    PaperFlex { gap, children, ..Default::default() }
}

pub fn text(preset: PaperTextPreset, words: String) -> PaperText {
    PaperText { preset, children: words, ..Default::default() }
}

pub fn find<'a>(computers: &'a [Computer], bot: &str) -> Option<(&'a Computer, &'a Shown)> {
    let (computer, id) = place_of(bot);
    let computer = computers.iter().find(|own| own.info.id == computer)?;
    Some((computer, computer.state.bots.iter().find(|own| own.id == id)?))
}

/// What's known of it besides its card.
pub fn overview<'a>(computer: &'a Computer, bot: &Shown) -> Option<&'a Overview> {
    if let Some(Seen::Bot(own)) = computer.seen(&Look::Bot { bot: bot.id.clone() }) { Some(own) } else { None }
}

impl Window {
    pub fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }

    pub fn shown<'a>(&self, computers: &'a [Computer]) -> Option<(&'a Computer, &'a Shown)> {
        if let Page::Bot(id) = &self.page { find(computers, id) } else { None }
    }

    /// Shows a bot from its first page.
    pub fn open(&mut self, bot: String) {
        (self.page, self.tab) = (Page::Bot(bot), Tab::default());
        (self.dialog, self.visit, self.permissions) = (None, Visit::default(), None);
    }

    /// Asks about something, from the start.
    pub fn ask(&mut self, dialog: Dialog) {
        (self.dialog, self.waits, self.credential) = (Some(dialog), false, Credential::default());
    }

    /// What this looks at more closely, and on which computer.
    pub fn looks(&self, computers: &[Computer]) -> Vec<(String, Look)> {
        let Some((computer, bot)) = self.shown(computers) else { return Vec::new() };
        let mut looks = vec![Look::Bot { bot: bot.id.clone() }];
        if self.tab == Tab::Servers {
            looks.extend(self.visit.looks(&bot.id));
        }
        looks.into_iter().map(|look| (computer.info.id.clone(), look)).collect()
    }

    /// Lets go of what isn't there anymore.
    fn follow(&mut self, computers: &[Computer]) {
        if matches!(&self.page, Page::Bot(_)) && self.shown(computers).is_none() {
            self.page = Page::All;
        }
        let gone = |bot: &str| find(computers, bot).is_none();
        self.menu.take_if(|bot| gone(bot));
        self.dialog.take_if(|own| own.bot().is_some_and(gone));
        self.waits &= self.dialog.is_some();
        if let Some((computer, bot)) = self.shown(computers)
            && let Some(own) = overview(computer, bot)
        {
            self.visit.follow(computer, bot, own);
        }
    }

    pub fn draw(&mut self, computers: &[Computer], art: &Art) -> Node {
        self.follow(computers);
        let (page, places) = match &self.page {
            Page::Setup(setup) => (self.setup(setup, computers, art), Vec::new()),
            _ => match self.shown(computers) {
                Some((computer, bot)) => (self.bot(computer, bot, art), vec![Place { title: bot.name.clone(), on_back: Action::new(Act::Home) }]),
                None => (self.home(computers, art), Vec::new()),
            },
        };
        let mut children = vec![page];
        children.extend(self.menu(computers));
        children.extend(self.dialogs(computers, art));
        PaperPlaces { key: "view".into(), places, children }.into()
    }

    /// A bot's pages, and the menu to choose one of them.
    fn bot(&self, computer: &Computer, bot: &Shown, art: &Art) -> Node {
        let id = everywhere::key(&computer.info.id, &bot.id);
        // Servers and invites are Discord's
        let only_discord = [(Tab::Servers, "dns"), (Tab::Invite, "person_add")];
        let tabs = [(Tab::Overview, "dashboard"), (Tab::Commands, "terminal")]
            .into_iter()
            .chain(only_discord.into_iter().filter(|_| bot.platform == Platform::Discord))
            .chain([(Tab::Configuration, "settings")]);
        let item = |(tab, symbol): (Tab, &str)| PaperListItem {
            value: tab.name().into(),
            icon: symbol.into(),
            children: self.say(&format!("app.tabs.{}", tab.name())),
            ..Default::default()
        };
        let menu = PaperList {
            key: "pages".into(),
            variant: ListVariant::Menu,
            value: self.tab.name().into(),
            scrollable: true,
            on_value_change: Action::new(Act::Tab),
            children: tabs.map(item).map(Node::from).collect(),
            ..Default::default()
        };
        let page = match self.tab {
            Tab::Overview => self.overview(&id, computer, bot, art),
            Tab::Commands => self.commands(computer, bot),
            Tab::Servers => self.servers(computer, bot),
            Tab::Invite => self.invite(bot),
            Tab::Configuration => self.configuration(&id, bot),
        };
        let panel = PaperPanel { key: format!("bot {id}"), menu: nodes![menu], children: vec![page] };
        let away = matches!(computer.away, Some(Away::Lost(_)));
        // It stays as it was last seen, and nothing in it can be used until its computer is back
        let mut children = Vec::new();
        if let Some((title, message)) = computer.why_not(&self.lang, NAME).filter(|_| away) {
            let why = PaperQuote { variant: Some(PaperRole::Warning), icon: "cloud_off".into(), title, children: nodes![message], ..Default::default() };
            children.extend(nodes![PaperFlex { key: "why".into(), padding: PaperSpacing::Half, children: nodes![why], ..Default::default() }]);
        }
        children.extend(nodes![PaperFlex { key: "bot".into(), grow: true, inert: away, children: nodes![panel], ..Default::default() }]);
        PaperFlex { key: "pages".into(), grow: true, children, ..Default::default() }.into()
    }

    /// One page of a bot.
    pub fn page(key: &str, children: Vec<Node>) -> Node {
        PaperPage { key: key.into(), children, ..Default::default() }.into()
    }

    pub fn modal(title: String, size: ModalSize, children: Vec<Node>, footer: Vec<Node>) -> Node {
        PaperModal { key: "dialog".into(), title, size, on_close: Action::new(Act::CloseDialog), children, footer, ..Default::default() }.into()
    }

    pub fn cancel(&self) -> PaperButton {
        PaperButton {
            key: "cancel".into(),
            variant: PaperButtonVariant::Text,
            disabled: self.waits,
            on_click: Action::new(Act::CloseDialog),
            children: nodes![self.say("common.cancel")],
            ..Default::default()
        }
    }

    pub fn platform_words(&self, key: &str, platform: Platform) -> String {
        WORDS.get(&self.lang, key, &[("platform", &platform.name())])
    }

    /// Opens a page in the browser.
    pub fn opens(&self, address: String, words: String) -> PaperButton {
        PaperButton { href: address, children: nodes![icon("open_in_new"), words], ..Default::default() }
    }
}
