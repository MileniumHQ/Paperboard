//! What a bot logs in with, where it's set up, and how it's deleted.
use botcreator::{WORDS, platform::Platform};
use paper::*;

use crate::{
    window::{Act, Dialog, Window, text},
    words::Shown,
};

impl Window {
    pub(crate) fn configuration(&self, id: &str, bot: &Shown) -> Node {
        let (platform, slack) = (bot.platform, bot.platform == Platform::Slack);
        let of_platform = |words: &str| self.say(&format!("configuration.{}.{words}", platform.id()));
        let item = |key: &str, title: String, description: String, control: Node| {
            Node::from(PaperSettingItem { key: key.into(), title, description, children: vec![control], ..Default::default() })
        };
        let known_by = if bot.application_id.is_empty() { self.say("configuration.id.unknown") } else { bot.application_id.clone() };
        let settings = match platform {
            Platform::Discord => format!("https://discord.com/developers/applications/{}", bot.application_id),
            Platform::Telegram => "https://t.me/BotFather".into(),
            Platform::Slack => format!("https://api.slack.com/apps/{}", bot.application_id),
        };
        let kept = match bot.has_token {
            true => WORDS.get(&self.lang, "configuration.token.kept", &[("replace", &of_platform("replace"))]),
            false => self.say("configuration.token.missing"),
        };
        let button = |words: &str, variant, dialog| PaperButton {
            variant,
            on_click: Action::new(Act::Ask(dialog)),
            children: nodes![self.say(words)],
            ..Default::default()
        };
        let replace = button("common.replace", PaperButtonVariant::Primary, Dialog::Replace(id.into()));
        let delete = button("common.delete", PaperButtonVariant::Danger, Dialog::Delete { bot: id.into(), refused: false });
        let about_delete =
            if slack { self.say("configuration.delete.descriptionSlack") } else { self.platform_words("configuration.delete.description", platform) };
        let items = vec![
            item("id", of_platform("idName"), self.platform_words("configuration.id.description", platform), text(PaperTextPreset::Hint, known_by).into()),
            item(
                "platform",
                self.platform_words("configuration.platform.title", platform),
                of_platform("where"),
                self.opens(settings, self.say("common.open")).into(),
            ),
            item("token", self.say(if slack { "configuration.token.titleMany" } else { "configuration.token.titleOne" }), kept, replace.into()),
            item("delete", self.say("configuration.delete.title"), about_delete, delete.into()),
        ];
        let header = PaperPageHeader {
            icon: "settings".into(),
            title: self.say("configuration.header.title"),
            subtitle: self.say("configuration.header.subtitle"),
            ..Default::default()
        };
        Self::page("configuration", nodes![header, PaperSettingList { key: "settings".into(), children: items }])
    }
}
