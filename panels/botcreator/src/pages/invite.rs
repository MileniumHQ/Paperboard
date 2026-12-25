//! The links that a Discord bot is added with.
use botcreator::{
    WORDS,
    discord::permissions::{self, USUAL},
};
use paper::{problem::Result, *};

use crate::{
    window::{Act, Window, column, row, text},
    words::Shown,
};

/// By what they're for. There are others, which no page asks for.
pub(super) const GROUPS: [(&str, &[&str]); 3] = [
    (
        "general",
        &[
            "Administrator",
            "ViewChannel",
            "ManageChannels",
            "ManageRoles",
            "ManageGuild",
            "ViewAuditLog",
            "ChangeNickname",
            "ManageNicknames",
            "KickMembers",
            "BanMembers",
        ],
    ),
    (
        "text",
        &[
            "SendMessages",
            "SendMessagesInThreads",
            "CreatePublicThreads",
            "CreatePrivateThreads",
            "EmbedLinks",
            "AttachFiles",
            "ReadMessageHistory",
            "MentionEveryone",
            "UseExternalEmojis",
            "AddReactions",
            "ManageMessages",
        ],
    ),
    ("voice", &["Connect", "Speak", "Stream", "MuteMembers", "DeafenMembers", "MoveMembers", "PrioritySpeaker"]),
];

/// Where a permission's words are: under the same name, which begins small.
pub(super) fn words_of(name: &str) -> String {
    name.chars().take(1).flat_map(char::to_lowercase).chain(name.chars().skip(1)).collect()
}

impl Window {
    /// Those that the invite asks for.
    pub fn allowed(&self) -> Vec<String> {
        self.permissions.clone().unwrap_or_else(|| USUAL.map(Into::into).into())
    }

    pub(crate) fn invite(&self, bot: &Shown) -> Node {
        let allowed = self.allowed();
        let check = |name: &&str| {
            Node::from(PaperCheckbox {
                key: (*name).into(),
                checked: allowed.iter().any(|own| own == name),
                label: self.say(&format!("invite.permissions.{}", words_of(name))),
                on_change: Action::new(Act::Permission((*name).into())),
                ..Default::default()
            })
        };
        let group = |(group, names): (&str, &[&str])| {
            let mut children = nodes![text(PaperTextPreset::Label, self.say(&format!("invite.groups.{group}"))), PaperSeparator::default()];
            children.extend(names.iter().map(check));
            Node::from(PaperCard { key: group.into(), gap: PaperSpacing::Half, children, ..Default::default() })
        };
        let groups = PaperGrid { key: "groups".into(), columns: Some(3), phone: Some(1), children: GROUPS.map(group).into(), ..Default::default() };
        let link = permissions::bits(allowed.iter().map(String::as_str)).and_then(|bits| permissions::invite_link(&bot.application_id, bits));
        let own_link = permissions::own_link(&bot.application_id);
        let header = PaperPageHeader {
            icon: "person_add".into(),
            title: self.say("invite.header.title"),
            subtitle: self.say("invite.header.subtitle"),
            ..Default::default()
        };
        let children = nodes![
            header,
            self.way_in("server", nodes![groups], link, "invite.whatServer", "invite.serverFailed"),
            self.way_in("account", Vec::new(), own_link, "invite.whatInstall", "invite.installFailed"),
        ];
        Self::page("invite", children)
    }

    fn way_in(&self, words: &str, between: Vec<Node>, link: Result<String>, what: &str, failed: &str) -> PaperCard {
        let title = text(PaperTextPreset::Heading, self.say(&format!("invite.{words}.title")));
        let hint = text(PaperTextPreset::Hint, self.say(&format!("invite.{words}.hint")));
        let mut children = nodes![column(PaperSpacing::Onefourth, nodes![title, hint])];
        children.extend(between);
        children.push(match link {
            Ok(link) => {
                let copy = PaperCopyButton {
                    text: link.clone(),
                    title: WORDS.get(&self.lang, "invite.copyTitle", &[("what", &self.say(what))]),
                    label: self.say("invite.copyLink"),
                    variant: PaperButtonVariant::Outline,
                    ..Default::default()
                };
                PaperFlex { wrap: true, ..row(PaperSpacing::Half, nodes![copy, self.opens(link, self.say("common.open"))]) }.into()
            }
            Err(why) => PaperError { title: self.say(failed), error: why.say(&self.lang), ..Default::default() }.into(),
        });
        PaperCard { key: words.into(), gap: PaperSpacing::Full, children, ..Default::default() }
    }
}
