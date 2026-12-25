//! What a window shows of what's said in a server's game.
use paper::*;

use crate::{
    roster,
    window::{Act, Computer, Window, icon, row},
    words::{Look, Player, Seen, Server, Spoken, Status, Talk, Who},
};

/// What someone is writing there.
#[derive(Default)]
pub struct Writing {
    pub words: String,
    /// How often something was sent, which is what one wants to see then.
    pub sent: u32,
}

fn bold(words: &str) -> String {
    format!("\x1b[1m{words}\x1b[0m")
}

impl Window {
    /// Faces are of those who are known.
    pub fn looks_at_chat(server: &Server) -> Vec<Look> {
        vec![Look::Chat { server: server.id.clone() }, Look::Players { server: server.id.clone() }]
    }

    pub fn chat_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let mut children = nodes![PaperPageHeader { icon: "chat".into(), title: self.say("chat.title"), ..Default::default() }];
        children.extend(self.away(computer));
        let players = match computer.seen(&Look::Players { server: server.id.clone() }) {
            Some(Seen::Players { all, .. }) => all.as_slice(),
            _ => &[],
        };
        let lines = match computer.seen(&Look::Chat { server: server.id.clone() }) {
            Some(Seen::Chat(all)) if all.is_empty() => nodes![PaperEmptyState { icon: "chat".into(), title: self.say("chat.empty"), ..Default::default() }],
            Some(Seen::Chat(all)) => all.iter().map(|own| self.talk(server, own, players)).collect(),
            _ => Vec::new(),
        };
        let lines = PaperFlex {
            key: format!("chat {id}"),
            grow: true,
            scrollable: true,
            at_end: Some(self.writing.sent),
            padding: PaperSpacing::Full,
            gap: PaperSpacing::Onefourth,
            children: lines,
            ..Default::default()
        };
        children.extend(nodes![PaperCard { key: "chat".into(), flex: true, padding: Some(PaperSpacing::None), children: nodes![lines], ..Default::default() }]);

        let off = server.live.status == Status::Offline || computer.away.is_some();
        let speak = Action::new(Act::Speak(id.into()));
        let field = PaperInput {
            key: "say".into(),
            placeholder: self.say("chat.placeholder"),
            value: self.writing.words.clone(),
            full_width: true,
            disabled: off,
            on_input: Action::new(Act::Write),
            on_submit: speak.clone(),
            clears: true,
            ..Default::default()
        };
        let say = PaperButton {
            key: "send".into(),
            disabled: off || self.writing.words.trim().is_empty(),
            on_click: speak,
            children: nodes![icon("send"), self.say("chat.say")],
            ..Default::default()
        };
        children.extend(nodes![row(PaperSpacing::Half, nodes![PaperFlex { grow: true, children: nodes![field], ..Default::default() }, say])]);
        PaperPage { key: "chat".into(), fill: PageFill::Always, children, ..Default::default() }.into()
    }

    fn talk(&self, server: &Server, own: &Talk, players: &[Player]) -> Node {
        let line = |name: &str, words: &str, color| {
            Node::from(PaperText { size: Some(3), color, break_word: true, children: format!("{} {words}", bold(name)), ..Default::default() })
        };
        let (align, words) = match &own.what {
            Spoken::Joined => (Align::Center, line(&own.who, &self.say("chat.joined"), Some(PaperColor::SuccessInk))),
            Spoken::Left => (Align::Center, line(&own.who, &self.say("chat.left"), Some(PaperColor::DangerInk))),
            Spoken::Words(words) if own.who.is_empty() => {
                let children = vec![line(&self.say("chat.serverTag"), words, None)];
                return PaperFlex { key: own.id.to_string(), children, ..Default::default() }.into();
            }
            Spoken::Words(words) => (Align::Start, line(&own.who, words, None)),
        };
        let unknown = || Player { who: Who { name: own.who.clone(), ..Default::default() }, ..Default::default() };
        let player = players.iter().find(|player| player.who.is(&own.who)).cloned().unwrap_or_else(unknown);
        let face = roster::face(server, &player, AvatarSize::Small);
        PaperFlex { key: own.id.to_string(), align, ..row(PaperSpacing::Half, vec![face, words]) }.into()
    }
}
