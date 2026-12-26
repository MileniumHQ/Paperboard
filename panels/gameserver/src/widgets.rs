//! What Home shows of one server.
use paper::{
    widget::{Shown, button, icon_button},
    *,
};
use serde::{Deserialize, Serialize};

use crate::{
    WORDS, games,
    listing::shown_message,
    window::{Computer, address, software},
    words::{Lock, Look, Player, Seen, Server, Setup, Status, To},
};

pub const STATUS: &str = "status";
pub const PLAYERS: &str = "players";
pub const CONSOLE: &str = "console";
pub const MESSAGE: &str = "motd";
/// The option that says which server.
pub const SERVER: &str = "server";

/// How many players there's room for, and how many lines.
const PLAYERS_SHOWN: usize = 6;
pub const LINES_SHOWN: usize = 2;

#[derive(Serialize, Deserialize)]
pub enum Act {
    Start,
    Stop,
    /// There are players on it, so that has to be sure.
    AskStop,
    Cancel,
    Dismiss,
    Open,
}

pub struct Tile {
    pub shown: Shown,
    /// It asks whether to stop it, for as long as this is how it is.
    asks: Option<Status>,
    /// The title and the reason of what didn't work.
    failed: Option<(&'static str, String)>,
}

/// How it is, where getting ready to start is a part of starting.
fn status_of(server: &Server) -> Status {
    match (server.live.status, &server.setup) {
        (Status::Offline, Some(Setup::Going { .. })) if server.is_set_up => Status::Starting,
        (own, _) => own,
    }
}

fn tone_of(status: Status) -> Option<PaperRole> {
    match status {
        Status::Offline => None,
        Status::Online => Some(PaperRole::Success),
        Status::Starting | Status::Restarting => Some(PaperRole::Warning),
        Status::Stopping => Some(PaperRole::Danger),
    }
}

/// What's in the way of running it, and more about that.
fn issue(server: &Server, lang: &str) -> Option<(String, String)> {
    let say = |key| WORDS.get(lang, key, &[]);
    if server.lock != Lock::Free {
        return Some((say("locked.title"), say("locked.body")));
    }
    if let Some(Setup::Failed { installing, why, .. }) = &server.setup {
        return Some((say(if *installing { "errors.change" } else { "errors.start" }), why.clone()));
    }
    server.trouble.clone().map(|why| (why, String::new()))
}

/// The time that a line starts with, and what follows it: `[12:00:00] [Server thread/INFO]: Done`, or `[12:00:00 INFO]: Done`.
fn timed(line: &str) -> (&str, &str) {
    let read = || {
        let (time, rest) = line.strip_prefix('[')?.split_at_checked(8)?;
        let is_time = time.bytes().enumerate().all(|(at, own)| if at % 3 == 2 { own == b':' } else { own.is_ascii_digit() });
        let (kind, rest) = rest.split_once(']').filter(|_| is_time)?;
        if !kind.is_empty() && !kind.strip_prefix(' ').is_some_and(|own| !own.is_empty() && own.bytes().all(|own| own.is_ascii_uppercase())) {
            return None;
        }
        let rest = rest.strip_prefix(" [").and_then(|own| own.split_once(']')).map_or(rest, |(_, rest)| rest);
        let rest = rest.strip_prefix(':').unwrap_or(rest).trim();
        (!rest.is_empty()).then_some((time, rest))
    };
    read().unwrap_or(("", line.trim()))
}

impl Tile {
    pub fn new(shown: Shown) -> Self {
        Self { shown, asks: None, failed: None }
    }

    pub fn server(&self) -> &str {
        self.shown.option(SERVER)
    }

    fn say(&self, key: &str) -> String {
        self.tell(key, &[])
    }

    fn tell(&self, key: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
        WORDS.get(&self.shown.lang, &format!("widget.{key}"), values)
    }

    pub fn looks(&self, here: &str) -> Vec<(String, Look)> {
        let players = self.shown.ask.id == PLAYERS && !self.server().is_empty();
        players.then(|| (here.into(), Look::Players { server: self.server().into() })).into_iter().collect()
    }

    /// What's to be done to the server, for what was pressed.
    pub fn act(&mut self, act: &Act, servers: &[Server]) -> Option<To> {
        (self.asks, self.failed) = (None, None);
        match act {
            Act::Start => return Some(To::Start { agree: false }),
            Act::Stop => return Some(To::Stop),
            Act::AskStop => self.asks = servers.iter().find(|own| own.id == self.server()).map(status_of),
            Act::Cancel | Act::Dismiss | Act::Open => {}
        }
        None
    }

    pub fn fail(&mut self, act: &Act, why: String) {
        self.failed = Some((if matches!(act, Act::Stop) { "stopFailedTitle" } else { "startFailedTitle" }, why));
    }

    fn open(&self, words: &str) -> Node {
        button(self.say(words), Action::new(Act::Open)).into()
    }

    fn dot(&self, server: &Server) -> Node {
        let status = status_of(server);
        PaperWidgetDot { tone: tone_of(status), children: self.word(status) }.into()
    }

    fn word(&self, status: Status) -> String {
        self.say(match status {
            Status::Offline => "status.offline",
            Status::Starting => "status.starting",
            Status::Online => "status.online",
            Status::Stopping => "status.stopping",
            Status::Restarting => "status.restarting",
        })
    }

    /// `lines` are the last its console has.
    pub fn draw(&mut self, computer: &Computer, lines: Vec<ConsoleLine>) -> Node {
        let id = self.shown.ask.id.as_str();
        let (title, icon) = match id {
            PLAYERS => ("players", "group"),
            CONSOLE => ("console", "terminal"),
            MESSAGE => ("serverList", "dns"),
            _ => ("", "dns"),
        };
        let widget = PaperWidget {
            title: if title.is_empty() { WORDS.get(&self.shown.lang, "widgets.options.server", &[]) } else { self.say(title) },
            icon: icon.into(),
            ..Default::default()
        };
        let cannot = |title, description| {
            let message = PaperWidgetMessage { title, description, tone: Some(PaperRole::Warning), children: nodes![self.open("open")], ..Default::default() };
            PaperWidget { children: nodes![message], ..widget.clone() }.into()
        };
        if let Some(why) = &computer.state.unreadable {
            return cannot(WORDS.get(&self.shown.lang, "errors.unreadableOn", &[("computer", &computer.info.name)]), why.clone());
        }
        let Some(server) = computer.state.servers.iter().find(|own| own.id == self.server() && !own.arriving) else {
            return cannot(self.say("chooseServer"), self.say("notChosen"));
        };
        match id {
            PLAYERS => self.players(widget, computer, server),
            CONSOLE => self.console(widget, server, lines),
            MESSAGE => match shown_message(server, &self.shown.lang, Some(1)) {
                Some(message) => {
                    let is_online = server.live.status == Status::Online;
                    let detail = if is_online { Node::from(self.count(server)) } else { self.dot(server) };
                    PaperWidget { detail: vec![detail], children: vec![message], ..widget }.into()
                }
                None => {
                    let game = games::find(&server.game).map_or(server.game.as_str(), |own| own.name);
                    cannot(self.tell("unsupported", &[("game", &game), ("widget", &widget.title)]), String::new())
                }
            },
            _ => self.status(computer, server),
        }
    }

    /// Such as `3/20`.
    fn count(&self, server: &Server) -> String {
        let online = server.live.players.len();
        server.most_players().map_or_else(|| online.to_string(), |max| self.tell("short", &[("online", &online), ("max", &max)]))
    }

    fn status(&mut self, computer: &Computer, server: &Server) -> Node {
        let status = status_of(server);
        self.asks.take_if(|own| *own != status);
        let (is_tall, lang) = (self.shown.is_tall(), &self.shown.lang);
        let (is_offline, is_online) = (status == Status::Offline, status == Status::Online);
        let has_players = is_online && !server.live.players.is_empty();
        let short = |words: String| if is_tall { words } else { String::new() };

        let control = (self.asks.is_none() && (server.is_set_up || !is_offline)).then(|| {
            let (title, words, symbol, variant, act) = match is_offline {
                true => ("startServer", "common.start", "play_arrow", PaperButtonVariant::Success, Act::Start),
                false => ("stopServer", "common.stop", "stop", PaperButtonVariant::Danger, if has_players { Act::AskStop } else { Act::Stop }),
            };
            let (title, on_click) = (self.say(title), Action::new(act));
            let disabled = matches!(status, Status::Stopping | Status::Restarting);
            match is_tall {
                true => {
                    let children = nodes![WORDS.get(lang, words, &[])];
                    PaperButton { size: ControlSize::Small, variant, disabled, title, on_click, children, ..Default::default() }
                }
                false => PaperButton { variant, disabled, ..icon_button(symbol, title, on_click) },
            }
        });

        let message = |title, description, tone, children| PaperWidgetMessage { title, description, tone, children, ..Default::default() };
        let children = if self.asks.is_some() {
            let cancel = PaperButton { variant: PaperButtonVariant::Text, ..button(WORDS.get(lang, "common.cancel", &[]), Action::new(Act::Cancel)) };
            let stop = PaperButton { variant: PaperButtonVariant::Danger, ..button(WORDS.get(lang, "common.stop", &[]), Action::new(Act::Stop)) };
            let title = self.tell("stopTitle", &[("name", &server.name)]);
            let about = self.tell("playersOnlineStop", &[("count", &server.live.players.len())]);
            nodes![message(title, about, Some(PaperRole::Warning), nodes![cancel, stop])]
        } else if let Some((title, why)) = &self.failed {
            let buttons = nodes![button(self.say("dismiss"), Action::new(Act::Dismiss)), self.open("open")];
            nodes![message(self.say(title), short(why.clone()), Some(PaperRole::Danger), buttons)]
        } else if !server.is_set_up && is_offline {
            nodes![message(self.say("nothingInstalled"), short(self.say("pickVersion")), None, nodes![self.open("setUp")])]
        } else if let Some((title, more)) = issue(server, lang) {
            nodes![message(title, short(more), Some(PaperRole::Warning), nodes![self.open("open")])]
        } else {
            let (online, max) = (server.live.players.len(), server.most_players());
            let address = address(computer, server);
            nodes![if is_online {
                let value = max.map_or_else(|| online.to_string(), |max| format!("{online} / {max}"));
                let count = max.map_or(online, |max| max as usize);
                let caption = if is_tall { address } else { self.tell("playersOnline", &[("count", &count)]) };
                PaperWidgetStat { value, caption, ..Default::default() }
            } else {
                PaperWidgetStat { value: self.word(status), caption: address, tone: tone_of(status), ..Default::default() }
            }]
        };
        let detail = if server.is_set_up { software(server, lang) } else { self.say("notSetUp") };
        let (action, footer) = match control {
            Some(own) if is_tall => (Vec::new(), nodes![if is_online { self.dot(server) } else { Node::from(String::new()) }, own]),
            own => (own.map(Node::from).into_iter().collect(), Vec::new()),
        };
        // Beside the version and the button, an icon would cut the name off
        let icon = short("dns".into());
        PaperWidget { title: server.name.clone(), icon, detail: nodes![detail], action, footer, children, ..Default::default() }.into()
    }

    fn players(&self, widget: PaperWidget, computer: &Computer, server: &Server) -> Node {
        let status = status_of(server);
        let detail = if status == Status::Online { nodes![self.count(server)] } else { Vec::new() };
        let message = |title: &str, description, children| PaperWidgetMessage { title: self.say(title), description, children, ..Default::default() };
        let on = &server.live.players;
        let child: Node = match status {
            Status::Offline => message("offlineTitle", self.say("offlineBody"), nodes![self.open("open")]).into(),
            Status::Online if on.is_empty() => message("noOne", String::new(), Vec::new()).into(),
            Status::Online => {
                let seen = computer.seen(&Look::Players { server: server.id.clone() });
                let (all, trouble) = match seen {
                    Some(Seen::Players { all, trouble, .. }) => (all.as_slice(), trouble.as_ref()),
                    _ => (&[] as &[Player], None),
                };
                let lost = trouble.map(|error| WidgetRow {
                    key: "names".into(),
                    label: self.tell("namesNotRead", &[("error", error)]),
                    about: self.tell("namesNotReadAria", &[("error", error)]),
                    tone: Some(PaperRole::Danger),
                    on_click: Action::new(Act::Open),
                    ..Default::default()
                });
                let shown = if on.len() > PLAYERS_SHOWN { PLAYERS_SHOWN - 1 } else { on.len() };
                let left = on.len() - shown;
                let rows = on[..shown].iter().map(|name| {
                    // Some games say it in other letters than the player wrote it
                    let own = all.iter().find(|own| own.who.is(name));
                    WidgetRow {
                        key: name.clone(),
                        label: own.map_or(name, |own| &own.who.name).clone(),
                        picture: own.map(|own| own.face.clone()).unwrap_or_default(),
                        icon: if own.is_some_and(|own| own.bot) { "smart_toy" } else { "person" }.into(),
                        ..Default::default()
                    }
                });
                let more = (left > 0).then(|| WidgetRow {
                    key: "more".into(),
                    label: self.tell("more", &[("count", &left)]),
                    about: self.tell("moreAria", &[("count", &left)]),
                    on_click: Action::new(Act::Open),
                    ..Default::default()
                });
                PaperWidgetRows { rows: lost.into_iter().chain(rows).chain(more).collect() }.into()
            }
            _ => PaperWidgetMessage { title: self.word(status), ..Default::default() }.into(),
        };
        PaperWidget { detail, children: vec![child], ..widget }.into()
    }

    fn console(&self, widget: PaperWidget, server: &Server, lines: Vec<ConsoleLine>) -> Node {
        let rows: Vec<_> = lines
            .into_iter()
            .enumerate()
            .map(|(place, line)| {
                let text = styled::Styled::read(&line.content).text;
                let (time, text) = timed(&text);
                let (tone, word) = match line.r#type {
                    ConsoleLineType::Error => (Some(PaperRole::Danger), Some("toneError")),
                    ConsoleLineType::Warn => (Some(PaperRole::Warning), Some("toneWarning")),
                    _ => (None, None),
                };
                WidgetRow {
                    key: place.to_string(),
                    label: text.into(),
                    code: true,
                    detail: time.into(),
                    tone,
                    hollow: tone.is_none(),
                    about: match word {
                        Some(word) => self.tell("lineAriaTone", &[("tone", &self.say(word)), ("text", &text)]),
                        None => self.tell("lineAria", &[("text", &text)]),
                    },
                    on_click: Action::new(Act::Open),
                    ..Default::default()
                }
            })
            .collect();
        let child: Node = match rows.is_empty() {
            true => PaperWidgetMessage { title: self.say("noOutput"), ..Default::default() }.into(),
            false => PaperWidgetRows { rows }.into(),
        };
        let open = PaperButton { variant: PaperButtonVariant::Text, ..icon_button("open_in_new", self.say("openConsole"), Action::new(Act::Open)) };
        PaperWidget { detail: vec![self.dot(server)], action: nodes![open], children: vec![child], ..widget }.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_split_after_its_time() {
        assert_eq!(timed("[12:00:00] [Server thread/INFO]: Done (1s)! "), ("12:00:00", "Done (1s)!"));
        assert_eq!(timed("[12:00:00 INFO]: [Not Secure] hi"), ("12:00:00", "[Not Secure] hi"));
        assert_eq!(timed("[12:00:00 INFO]:"), ("", "[12:00:00 INFO]:"));
        for plain in ["[Server] Starting", "[12:00:00 so]: no", "[1é:00:00] x", "Done", ""] {
            assert_eq!(timed(plain), ("", plain));
        }
    }
}
