//! What's asked over a page.
use botcreator::{WORDS, platform::Platform};
use paper::*;

use crate::{
    window::{Act, Art, Computer, Dialog, Window, column, find, text},
    words::Shown,
};

impl Window {
    pub(crate) fn dialogs(&self, computers: &[Computer], art: &Art) -> Option<Node> {
        Some(match self.dialog.as_ref()? {
            Dialog::Platforms => self.platforms(art),
            Dialog::Replace(bot) => self.replacing(find(computers, bot)?.1),
            Dialog::Delete { bot, refused } => self.deleting(find(computers, bot)?.1, *refused),
            Dialog::NewCommand(bot) => {
                let (computer, bot) = find(computers, bot)?;
                self.new_command(computer, bot)
            }
            Dialog::RemoveCommand { name, .. } => {
                let remove = PaperButton {
                    key: "remove".into(),
                    variant: PaperButtonVariant::Danger,
                    on_click: Action::new(Act::RemoveCommand),
                    children: nodes![self.say("common.delete")],
                    ..Default::default()
                };
                let title = WORDS.get(&self.lang, "commands.delete.title", &[("name", name)]);
                let words = text(PaperTextPreset::Text, self.say("commands.delete.body"));
                Self::modal(title, ModalSize::Small, nodes![words], nodes![self.cancel(), remove])
            }
        })
    }

    fn platforms(&self, art: &Art) -> Node {
        let card = |platform: Platform| {
            Node::from(PaperMediaCard {
                key: platform.id().into(),
                picture: art.logo(platform),
                title: platform.name().into(),
                description: self.say(&format!("setup.taglines.{}", platform.id())),
                on_click: Action::new(Act::Pick(platform)),
                ..Default::default()
            })
        };
        let cards = Platform::ALL.into_iter().map(card).collect();
        let cards = PaperGrid { key: "platforms".into(), min: Some(PaperSize::Sidebar), even: true, children: cards, ..Default::default() };
        Self::modal(self.say("setup.choosePlatform"), ModalSize::Large, nodes![cards], Vec::new())
    }

    fn replacing(&self, bot: &Shown) -> Node {
        let title = self.say(if bot.platform == Platform::Slack { "replaceToken.titleMany" } else { "replaceToken.titleOne" });
        let place = self.say(&format!("replaceToken.{}", bot.platform.id()));
        let intro = text(PaperTextPreset::Text, WORDS.get(&self.lang, "replaceToken.intro", &[("where", &place)]));
        let fields = self.fields(&self.credential, bot.platform, &bot.application_id, None, Act::Replace);
        let replace = PaperButton {
            key: "replace".into(),
            disabled: self.waits,
            on_click: Action::new(Act::Replace),
            children: nodes![self.say("common.replace")],
            ..Default::default()
        };
        let children = nodes![column(PaperSpacing::Half, nodes![intro, fields])];
        Self::modal(title, ModalSize::Small, children, nodes![self.cancel(), replace])
    }

    fn deleting(&self, bot: &Shown, refused: bool) -> Node {
        let names: [(&str, &dyn std::fmt::Display); 2] = [("name", &bot.name), ("platform", &bot.platform.name())];
        // Slack's are in its app's settings, which can't be changed from here
        let clears = bot.has_token && !bot.commands.is_empty() && bot.platform != Platform::Slack;
        let words = WORDS.get(&self.lang, if clears { "deleteBot.withCommands" } else { "deleteBot.plain" }, &names);
        let mut children = nodes![text(PaperTextPreset::Text, words)];
        if refused {
            children.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Warning),
                icon: "cloud_off".into(),
                title: self.platform_words("deleteBot.keptTitle", bot.platform),
                children: nodes![self.platform_words("deleteBot.keptBody", bot.platform)],
                ..Default::default()
            }]);
        }
        let delete = PaperButton {
            key: "delete".into(),
            variant: PaperButtonVariant::Danger,
            disabled: self.waits,
            on_click: Action::new(Act::Delete),
            children: nodes![self.say(if refused { "deleteBot.anyway" } else { "common.delete" })],
            ..Default::default()
        };
        let children = nodes![column(PaperSpacing::Half, children)];
        Self::modal(self.say("deleteBot.title"), ModalSize::Small, children, nodes![self.cancel(), delete])
    }
}
