//! What a window shows of the settings that a server's software keeps in files of its own.
use paper::*;
use serde_json::Value;

use crate::{
    WORDS,
    choosing::Row,
    games::{
        config::{File, Setting},
        options::Kind,
    },
    window::{Act, Computer, Then, Window, find, row},
    words::{ConfigFile, Look, Seen, Server, Status, To},
};

impl Window {
    pub fn loader_of(server: &Server) -> Option<&'static [File]> {
        Self::game(server)?.runs?.loader(&server.choice.software)
    }

    pub fn looks_at_configs(server: &Server) -> Look {
        Look::Config { server: server.id.clone() }
    }

    pub fn loader_page(&self, id: &str, computer: &Computer, server: &Server) -> Node {
        let software = &server.facts.software;
        let say = |words: &str| WORDS.get(&self.lang, words, &[("software", software)]);
        let quote = |variant, title: &str, words: &str| {
            Node::from(PaperQuote { variant, icon: "info".into(), title: say(title), children: nodes![say(words)], ..Default::default() })
        };
        let mut children = nodes![PaperPageHeader { icon: "settings_applications".into(), title: say("loader.title"), ..Default::default() }];
        children.extend(self.away(computer));
        match computer.seen(&Self::looks_at_configs(server)) {
            _ if Self::loader_of(server).is_none_or(<[File]>::is_empty) => {
                children.push(quote(None, "loader.none", &format!("loader.empty.{}", server.choice.software)));
            }
            Some(Seen::Config(all)) => {
                let restart = if server.live.status == Status::Offline { "loader.restart" } else { "loader.restartRunning" };
                children.push(quote(Some(PaperRole::Warning), "loader.restartTitle", restart));
                let (shown, _): (Vec<_>, Vec<_>) = all.iter().partition(|own| own.trouble.is_some() || !own.all.is_empty());
                if shown.is_empty() && all.iter().any(|own| !own.made) {
                    children.push(quote(None, "loader.notCreatedTitle", "loader.notCreated"));
                }
                children.extend(shown.into_iter().filter_map(|own| self.config(id, computer, server, own)));
            }
            _ if computer.away.is_some() => {}
            _ => children.push(self.quiet("options.loading")),
        }
        PaperPage { key: "loader".into(), children, ..Default::default() }.into()
    }

    /// One file, and what's set in it.
    fn config(&self, id: &str, computer: &Computer, server: &Server, own: &ConfigFile) -> Option<Node> {
        // A computer that's ahead may have one that's not known here
        let file = Self::loader_of(server)?.iter().find(|file| file.id == own.id)?;
        let name = PaperText { size: Some(3), weight: Some(700), children: file.called(&self.lang), ..Default::default() };
        let path = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: own.path.clone(), ..Default::default() };
        let mut children = nodes![PaperFlex { justify: Justify::SpaceBetween, ..row(PaperSpacing::Full, nodes![name, path]) }];
        children.extend(self.unreadable(own));
        let rows = file.settings.iter().filter_map(|setting| Some(self.setting(computer, self.row_of_setting(id, setting, own.all.get(setting.id)?.clone()))));
        children.extend(nodes![PaperSettingList { key: own.id.clone(), children: rows.collect() }]);
        Some(PaperFlex { key: format!("file {}", own.id), gap: PaperSpacing::Half, children, ..Default::default() }.into())
    }

    pub fn unreadable(&self, own: &ConfigFile) -> Option<Node> {
        let title = WORDS.get(&self.lang, "configs.unreadable", &[("path", &own.path)]);
        Some(PaperError { title, error: own.trouble.clone()?, ..Default::default() }.into())
    }

    pub fn row_of_setting(&self, server: &str, own: &Setting, value: Value) -> Row {
        let say = |part: &str| WORDS.get(&self.lang, &format!("configs.{}.{part}", own.words), &[]);
        Row {
            title: say("name"),
            about: say("about"),
            warning: if own.warning.is_empty() { String::new() } else { WORDS.get(&self.lang, &format!("configs.warnings.{}", own.warning), &[]) },
            picks: if let Kind::Pick { of, .. } = own.kind { of.iter().map(|own| (*own, say(own))).collect() } else { Vec::new() },
            ..Row::new(own.id, own.kind, value, Act::Configure(server.into(), own.id.into()))
        }
    }

    /// What's to be done when one was set, or typed. Nothing, when it can't be that.
    pub fn configure(&mut self, computers: &[Computer], server: &str, id: String, value: &Value) -> Option<(To, Then)> {
        let (_, own) = find(computers, server)?;
        let crossplay = Self::crossplay_of(own).map(|own| own.files()).unwrap_or_default();
        let mut all = Self::loader_of(own).unwrap_or_default().iter().chain(crossplay).flat_map(|file| file.settings);
        let kind = all.find(|own| own.id == id)?.kind;
        let (value, then) = self.choosing.choose(kind, &id, value)?;
        Some((To::Configure { id, value }, then))
    }
}
