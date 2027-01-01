//! The page with what a server wrote down of its runs.
use paper::{everywhere::key, lang::stamp, *};
use serde_json::json;

use crate::{
    server::LOG,
    window::{Act, Computer, Window, icon, row},
    words::{Log, Look, Seen, Server, WantedLog},
};

impl Window {
    pub fn looks_at_logs(server: &Server) -> Look {
        Look::Logs { server: server.id.clone() }
    }

    /// The last run, or when another one ended.
    fn log_name(&self, log: &Log, last: &str) -> String {
        if log.name == last { self.say("logs.latest") } else { stamp(log.modified) }
    }

    pub fn logs_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let refresh = PaperButton {
            key: "refresh".into(),
            disabled: computer.away.is_some(),
            on_click: Action::new(Act::ReadLogAgain),
            children: nodes![icon("refresh"), self.say("logs.refresh")],
            ..Default::default()
        };
        let mut children =
            nodes![PaperPageHeader { icon: "description".into(), title: self.say("logs.title"), children: nodes![refresh], ..Default::default() }];
        let away = self.away(computer);
        let is_away = away.is_some();
        children.extend(away);
        if !is_away {
            let (all, trouble) = match computer.seen(&Self::looks_at_logs(server)) {
                Some(Seen::Logs { all, trouble }) => (Some(all.as_slice()), trouble.as_deref()),
                _ => (None, None),
            };
            let log = all.and_then(|all| all.iter().find(|own| own.name == self.log.name).or(all.first()));
            children.push(self.choose_log(all.unwrap_or_default(), log, server));
            let words = if all.is_none() { "logs.loading" } else { "logs.none" };
            let inside = match (log, trouble) {
                (Some(log), None) => self.log_lines(id, computer, server, log),
                (_, Some(why)) => PaperError { fill: true, ..self.trouble_with("logs.unreadable", why) }.into(),
                _ => PaperEmptyState { icon: "description".into(), title: self.say(words), ..Default::default() }.into(),
            };
            let inside = PaperFlex { grow: true, justify: Justify::Center, children: vec![inside], ..Default::default() };
            children.extend(nodes![PaperCard {
                key: "lines".into(),
                flex: true,
                padding: Some(PaperSpacing::Full),
                children: nodes![inside],
                ..Default::default()
            }]);
        }
        PaperPage { key: "logs".into(), fill: PageFill::Always, children, ..Default::default() }.into()
    }

    fn choose_log(&self, all: &[Log], log: Option<&Log>, server: &Server) -> Node {
        let last = Self::game(server).and_then(|game| game.runs).and_then(|runs| runs.logs(&server.choice.version)).map_or("", |(_, last)| last);
        let item = |own: &Log| PaperSelectMenuItem { value: own.name.clone(), children: self.log_name(own, last), ..Default::default() }.into();
        let which = PaperSelectMenu {
            key: "which".into(),
            value: log.map(|own| own.name.clone()).unwrap_or_default(),
            full_width: true,
            on_value_change: Action::new(Act::Log),
            children: all.iter().map(item).collect(),
            ..Default::default()
        };
        let find = PaperInput {
            key: "find".into(),
            icon: "search".into(),
            placeholder: self.say("logs.find"),
            value: self.log.find.clone(),
            full_width: true,
            on_input: Action::new(Act::FindInLog),
            ..Default::default()
        };
        let part = |share, own: Node| PaperFlex { share: Some(share), min_width: Some(PaperSize::CardMin), children: vec![own], ..Default::default() };
        let both = PaperFlex { wrap: true, ..row(PaperSpacing::Half, nodes![part(1, which.into()), part(2, find.into())]) };
        PaperCard { key: "which".into(), padding: Some(PaperSpacing::Full), children: nodes![both], ..Default::default() }.into()
    }

    fn log_lines(&self, id: &str, computer: &Computer, server: &Server, log: &Log) -> Node {
        let wanted = WantedLog { name: log.name.clone(), find: self.log.find.trim().into() };
        let console = PaperConsole {
            // Read anew when someone asks for that
            key: format!("log {id} {}", self.log_reads),
            file: key(&computer.info.id, &format!("{LOG}/{}/{}", server.id, json!(wanted))),
            plain: true,
            ..Default::default()
        };
        console.into()
    }
}
