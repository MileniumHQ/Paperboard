//! The pages of a game that comes from Steam, which has one version of it: getting that, and updating it.
use paper::{everywhere, lang::size, *};

use crate::{
    WORDS,
    games::steam::App,
    window::{Act, Computer, Dialog, Window, icon, row},
    words::{Choice, Look, Newest, Seen, Server, Setup, Status, To},
};

impl Window {
    pub fn steam_of(server: &Server) -> Option<&'static App> {
        Self::game(server)?.runs?.steam()
    }

    pub fn look_at_steam(&self, server: &Server) -> Look {
        Look::Steam { server: server.id.clone(), lang: self.lang.clone() }
    }

    /// Whether Steam is being asked for its newest, and what it said.
    fn newest<'a>(&self, computer: &'a Computer, server: &Server) -> (bool, Option<&'a Result<Newest, String>>) {
        match computer.seen(&self.look_at_steam(server)) {
            Some(Seen::Steam { asking, newest }) => (*asking, newest.as_ref()),
            // It's asked any moment
            _ => (true, None),
        }
    }

    fn of_steam(&self, app: &App, words: &str) -> String {
        WORDS.get(&self.lang, &format!("steam.{words}"), &[("name", &app.name)])
    }

    /// One that couldn't ask Steam, and asks again.
    fn unasked(&self, id: &str, app: &App, title: &str, why: &str, away: bool) -> PaperError {
        PaperError {
            title: self.of_steam(app, title),
            error: why.into(),
            action: self.say("common.tryAgain"),
            busy: away,
            on_action: Action::new(Act::Do(id.into(), To::AskSteam)),
            ..Default::default()
        }
    }

    /// Asks someone who sets one up whether to get it, once it's known how large it is.
    pub fn offer_steam(&mut self, computers: &[Computer]) {
        let Some((computer, server)) = self.shown(computers) else { return };
        let ready = !server.is_set_up && server.setup.is_none() && computer.away.is_none() && self.dialog.is_none();
        if ready && !self.draft.offered && Self::steam_of(server).is_some() && matches!(self.newest(computer, server).1, Some(Ok(_))) {
            let server = everywhere::key(&computer.info.id, &server.id);
            (self.draft.offered, self.dialog) = (true, Some(Dialog::Download(server)));
        }
    }

    /// What's there to set it up before it's on its way.
    pub fn steam_step(&self, id: &str, computer: &Computer, server: &Server, app: &App) -> Vec<Node> {
        let away = computer.away.is_some();
        match self.newest(computer, server).1 {
            Some(Ok(newest)) => nodes![PaperEmptyState {
                icon: "download".into(),
                title: self.of_steam(app, "notDownloaded"),
                description: WORDS.get(&self.lang, "steam.serverSize", &[("size", &size(&self.lang, newest.size))]),
                children: nodes![PaperButton {
                    key: "download".into(),
                    disabled: away,
                    on_click: Action::new(Act::Ask(Dialog::Download(id.into()))),
                    children: nodes![self.say("common.download")],
                    ..Default::default()
                }],
            }],
            Some(Err(why)) => nodes![PaperError { fill: true, ..self.unasked(id, app, "sizeFailed", why, away) }],
            None => {
                let label = WORDS.get(&self.lang, "setup.steps.running", &[("label", &self.of_steam(app, "checkingSize"))]);
                let row = PaperLoader { loader_status: LoaderStatus::Indeterminate, percent: Some(0.), label, ..Default::default() };
                nodes![PaperFlex { align: Align::Center, children: nodes![PaperLoaderGroup { children: nodes![row] }], ..Default::default() }]
            }
        }
    }

    pub fn download_dialog(&self, id: &str, computer: &Computer, server: &Server) -> Option<Node> {
        let (app, (_, newest)) = (Self::steam_of(server)?, self.newest(computer, server));
        let size = size(&self.lang, newest?.as_ref().ok()?.size);
        let say = |words: &str| WORDS.get(&self.lang, words, &[("name", &app.name), ("size", &size)]);
        let body = PaperText { preset: PaperTextPreset::Body, children: say("steam.downloadBody"), ..Default::default() };
        let cancel = PaperButton {
            variant: PaperButtonVariant::Text,
            on_click: Action::new(Act::CloseDialog),
            children: nodes![self.say("common.cancel")],
            ..Default::default()
        };
        let sure = PaperButton {
            key: "sure".into(),
            on_click: Action::new(Act::SetUp(id.into(), server.choice.clone())),
            children: nodes![say("steam.downloadSize")],
            ..Default::default()
        };
        Some(Self::modal(say("steam.downloadTitle"), ModalSize::Small, nodes![body], nodes![cancel, sure]))
    }

    pub fn steam_page(&self, id: &str, computer: &Computer, server: &Server, app: &App) -> Node {
        let (facts, away) = (&server.facts, computer.away.is_some());
        let mut children = nodes![PaperPageHeader { icon: "update".into(), title: self.say("tabs.updates"), ..Default::default() }];
        children.extend(self.away(computer));
        if let Some(title) = server.trouble.clone() {
            children.extend(nodes![PaperError { title, ..Default::default() }]);
        }
        if server.live.status != Status::Offline {
            children.push(self.warning(self.say("options.running"), self.say("steam.stopFirst")));
        }
        let refuses = self.refuses(computer, server);
        let runs_here = refuses.is_none();
        children.extend(refuses);
        let busy = matches!(server.setup, Some(Setup::Going { .. })) || server.backing.is_some();
        let (asking, newest) = self.newest(computer, server);
        if let Some(Err(why)) = newest {
            children.extend(nodes![self.unasked(id, app, "checkFailed", why, away || asking)]);
        }

        let newest = newest.and_then(|own| own.as_ref().ok()).filter(|_| !asking);
        let or = |own: &str, words: &str| if own.is_empty() { self.of_steam(app, words) } else { own.into() };
        let line = |label: &str, value: Node| Node::from(PaperTableRow { label: self.of_steam(app, label), children: vec![value] });
        let latest = match newest {
            _ if asking => {
                let label = self.of_steam(app, "checkingSteam");
                PaperLoader { loader_status: LoaderStatus::Indeterminate, size: ControlSize::Small, label, ..Default::default() }.into()
            }
            Some(own) => own.build.clone().into(),
            None => self.of_steam(app, "notChecked").into(),
        };
        let badge = |variant, symbol: &str, words: &str| PaperBadge { variant, icon: symbol.into(), children: self.of_steam(app, words) };
        let status = match newest {
            None => self.of_steam(app, "notChecked").into(),
            Some(_) if facts.build.is_empty() => self.of_steam(app, "notInstalled").into(),
            Some(own) if own.build == facts.build => badge(PaperBadgeVariant::Success, "check_circle", "upToDate").into(),
            Some(_) => badge(PaperBadgeVariant::Warning, "update", "updateAvailable").into(),
        };
        let rows = vec![
            line("version", or(&facts.version, "shownAfterStart").into()),
            line("steamBuild", or(&facts.build, "notInstalled").into()),
            line("latestBuild", latest),
            line("status", status),
        ];
        let card = nodes![
            PaperText { size: Some(3), weight: Some(700), children: self.of_steam(app, "serverTitle"), ..Default::default() },
            PaperText { preset: PaperTextPreset::Body, color: Some(PaperColor::TextSubtle), children: self.of_steam(app, "about"), ..Default::default() },
            PaperTable { children: rows, ..Default::default() }
        ];
        let card = PaperFlex { gap: PaperSpacing::Half, children: card, ..Default::default() };
        let check = PaperButton {
            key: "check".into(),
            variant: PaperButtonVariant::Outline,
            disabled: asking || busy || away,
            on_click: Action::new(Act::Do(id.into(), To::AskSteam)),
            children: nodes![icon("refresh"), self.of_steam(app, if asking { "checking" } else { "checkForUpdates" })],
            ..Default::default()
        };
        let choice = Choice { version: newest.map(|own| own.build.clone()).unwrap_or_default(), ..server.choice.clone() };
        let update = PaperButton {
            key: "update".into(),
            variant: PaperButtonVariant::Success,
            disabled: !runs_here || busy || away || server.live.status != Status::Offline,
            on_click: Action::new(Act::Switch(id.into(), choice)),
            children: nodes![icon("update"), self.of_steam(app, "update")],
            ..Default::default()
        };
        let stop = matches!(server.setup, Some(Setup::Going { .. })).then(|| self.stop_getting(id, away).into());
        children.extend(nodes![
            PaperCard { key: "server".into(), children: nodes![card], ..Default::default() },
            PaperFlex { justify: Justify::End, wrap: true, ..row(PaperSpacing::Full, stop.into_iter().chain(nodes![check, update]).collect()) }
        ]);
        PaperPage { key: "versions".into(), children, ..Default::default() }.into()
    }
}
