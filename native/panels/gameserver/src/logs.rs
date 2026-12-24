//! The page with what a server wrote down of its runs.
use paper::{everywhere::key, lang::when, *};
use serde_json::json;

use crate::{
    WORDS,
    server::LOG,
    window::{Act, Computer, Window, row},
    words::{Log, Look, Seen, Server, WantedLog},
};

impl Window {
    pub fn looks_at_logs(server: &Server) -> Look {
        Look::Logs { server: server.id.clone() }
    }

    /// The last run, or when another one ended.
    fn log_name(&self, log: &Log, last: &str) -> String {
        if log.name == last {
            return self.say("logs.latest");
        }
        let name = log.name.split(".log").next().unwrap_or_default();
        let when = when(log.modified);
        // Most are called after their day
        if name.starts_with(|own: char| own.is_ascii_digit()) { when } else { format!("{when} · {name}") }
    }

    pub fn logs_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let away = self.away(computer);
        let is_away = away.is_some();
        let mut above = nodes![PaperPageHeader { icon: "article".into(), title: self.say("logs.title"), ..Default::default() }];
        above.extend(away);
        let mut lines = None;
        match computer.seen(&Self::looks_at_logs(server)) {
            _ if is_away => {}
            Some(Seen::Logs { all, trouble: None }) if all.is_empty() => {
                above.extend(nodes![PaperEmptyState {
                    icon: "article".into(),
                    title: self.say("logs.none"),
                    description: self.say("logs.noneNote"),
                    ..Default::default()
                }]);
            }
            Some(Seen::Logs { all, trouble }) => {
                if let Some(why) = trouble {
                    let title = self.say("logs.unreadable");
                    above.extend(nodes![PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, children: nodes![why.as_str()] }]);
                }
                let last = Self::game(server).and_then(|game| game.runs).and_then(|runs| runs.logs()).map_or("", |(_, last)| last);
                if let Some(log) = all.iter().find(|own| own.name == self.log.name).or(all.first()) {
                    above.push(self.choose_log(all, log, last));
                    lines = Some(self.log_lines(id, computer, server, log));
                }
            }
            _ => above.extend(nodes![PaperLoader { centered: true, ..Default::default() }]),
        }
        let above = PaperFlex { key: "above".into(), gap: PaperSpacing::Full, children: above, ..Default::default() };
        let children = [Node::from(above)].into_iter().chain(lines).collect();
        PaperFlex { key: "logs".into(), gap: PaperSpacing::Full, padding: PaperSpacing::Full, grow: true, children, ..Default::default() }.into()
    }

    fn choose_log(&self, all: &[Log], log: &Log, last: &str) -> Node {
        let which = PaperSelectMenu {
            key: "which".into(),
            label: self.say("logs.which"),
            value: log.name.clone(),
            on_value_change: Action::new(Act::Log),
            children: all
                .iter()
                .map(|own| PaperSelectMenuItem { value: own.name.clone(), children: self.log_name(own, last), ..Default::default() }.into())
                .collect(),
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
        row(PaperSpacing::Half, nodes![which, PaperFlex { grow: true, children: nodes![find], ..Default::default() }]).into()
    }

    fn log_lines(&self, id: &str, computer: &Computer, server: &Server, log: &Log) -> Node {
        let wanted = WantedLog { name: log.name.clone(), find: self.log.find.trim().into() };
        let title = match wanted.find.as_str() {
            "" => self.say("logs.empty"),
            find => WORDS.get(&self.lang, "logs.notFound", &[("words", &find)]),
        };
        let console = PaperConsole {
            key: format!("log {id}"),
            file: key(&computer.info.id, &format!("{LOG}/{}/{}", server.id, json!(wanted))),
            empty: nodes![PaperEmptyState { icon: "article".into(), title, ..Default::default() }],
            ..Default::default()
        };
        PaperCard { key: "lines".into(), flex: true, min_height: Some(PaperSize::FieldWide), children: nodes![console], ..Default::default() }.into()
    }
}
