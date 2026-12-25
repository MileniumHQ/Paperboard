//! What a window shows of modpacks: the one that a server has, and the library that others come from.
use std::fmt::Display;

use paper::*;
use serde::{Deserialize, Serialize};

use crate::{
    WORDS,
    addons::{avatar, versioned},
    catalog::{Answer, Catalog, Query},
    games::{PackRelease, Packs},
    server::explain,
    setup::software_of,
    window::{Act, Art, Computer, Dialog, Notice, Window, find, icon},
    words::{Choice, Offer, Server, Setup, Status, Step, To},
};

pub const SYMBOL: &str = "package_2";

/// One that a server is to get, or to lose.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Packing {
    pub server: String,
    /// Which one it is, and what it's called. The server has the one that's to go.
    pub project: String,
    pub name: String,
    /// Which version of it. The one that fits best is taken when it's empty.
    pub release: String,
    pub removes: bool,
    /// What the server is getting, and whether that was seen.
    pub asked: Option<Choice>,
    pub begun: bool,
    /// The version of the game that it had before that, and the project of its pack.
    pub before: Option<(String, String)>,
}

impl Window {
    pub fn packs_of(server: &Server) -> Option<&'static dyn Packs> {
        Self::game(server)?.runs?.packs().filter(|packs| packs.fits(&server.choice.software))
    }

    fn packs_found(&self, server: &Server) -> Query {
        Query::Packs { game: server.game.clone(), software: server.choice.software.clone(), typed: self.browsing.typed.trim().into() }
    }

    fn releases_of(server: &Server, project: &str) -> Query {
        Query::Releases { game: server.game.clone(), project: project.into() }
    }

    /// What this page looks up.
    pub fn looks_for_packs(&self, server: &Server) -> Vec<Query> {
        let own = server.choice.pack.as_ref().map(|own| own.project.as_str());
        let dialog = if let Some(Dialog::Pack(own)) = &self.dialog { Some(own.project.as_str()) } else { None };
        let all = own.into_iter().chain(dialog).filter(|project| !project.is_empty());
        [self.packs_found(server)].into_iter().chain(all.map(|project| Self::releases_of(server, project))).collect()
    }

    /// The versions of a pack that this server's software can run, the newest first.
    fn fitting<'a>(server: &Server, catalog: &'a Catalog, project: &str) -> Option<Result<(&'a Offer, Vec<&'a PackRelease>), &'a anyhow::Error>> {
        Some(match catalog.of(&Self::releases_of(server, project))? {
            Ok(Answer::Releases(offer, all)) => Ok((offer, all.iter().filter(|own| own.choice.software == server.choice.software).collect())),
            Ok(_) => return None,
            Err(error) => Err(error),
        })
    }

    /// The one that someone chose, or that leaves the server its version of the game.
    fn chosen_release<'a>(server: &Server, own: &Packing, all: &[&'a PackRelease]) -> Option<&'a PackRelease> {
        let id = |own: &PackRelease| own.choice.pack.as_ref().map(|own| own.release.clone()).unwrap_or_default();
        let fits = |own: &&&PackRelease| own.games.contains(&server.facts.version);
        all.iter().find(|other| id(other) == own.release).or_else(|| all.iter().find(fits)).or(all.first()).copied()
    }

    fn of_pack(&self, server: &Server, key: &str, more: &[(&str, &dyn Display)]) -> String {
        let loader = software_of(server, &server.choice.software).map_or("", |own| own.name);
        let own: [(&str, &dyn Display); 3] = [("loader", &loader), ("loaderVersion", &server.facts.build), ("mcVersion", &server.facts.version)];
        WORDS.get(&self.lang, &format!("packs.{key}"), &[more, &own].concat())
    }

    pub fn packs_page(&self, id: &str, computer: &Computer, server: &Server, art: &Art, catalog: &Catalog) -> Node {
        let Some(packs) = Self::packs_of(server) else { return Node::Text(String::new()) };
        let mut children = nodes![PaperPageHeader { icon: SYMBOL.into(), title: self.say("packs.title"), ..Default::default() }];
        children.extend(self.away(computer));
        if server.live.status != Status::Offline {
            let (title, words) = (self.say("packs.runningTitle"), self.say("packs.runningBody"));
            children.extend(nodes![PaperQuote { variant: None, icon: "info".into(), title, children: nodes![words], ..Default::default() }]);
        }
        if let Some(Notice::Pack { name, version, switched, trashed }) = &self.notice {
            let title = WORDS.get(&self.lang, "packs.installedTitle", &[("title", name), ("version", &versioned(version))]);
            let switched = switched.then(|| self.of_pack(server, "switchedServer", &[]));
            let words: Vec<String> = switched.into_iter().chain(trashed.then(|| self.say("packs.replacedInTrash"))).collect();
            let words = words.join(" ");
            children.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Success),
                icon: "check_circle".into(),
                title,
                children: nodes![words],
                ..Default::default()
            }]);
        }
        children.extend(self.installed_pack(id, computer, server, art, catalog));
        let (source, page) = packs.library();
        children.extend(nodes![self.search_card(&self.say("packs.noun"), &self.of_pack(server, "scope", &[]), source, page)]);
        match catalog.of(&self.packs_found(server)) {
            Some(Ok(Answer::Packs(all))) => {
                let card = |own: &Offer| {
                    let has = server.choice.pack.as_ref().is_some_and(|pack| pack.project == own.project);
                    let badge = PaperBadge { variant: PaperBadgeVariant::Success, children: self.say("addons.installed"), ..Default::default() };
                    let drawn = Offer { icon: art.web_icon(&own.icon), ..own.clone() };
                    let asks = Dialog::Pack(Packing { server: id.into(), project: own.project.clone(), name: own.name.clone(), ..Default::default() });
                    self.offer(&drawn, SYMBOL, if has { nodes![badge] } else { Vec::new() }, Action::new(Act::Ask(asks)))
                };
                children.push(Self::offers(all.iter().map(card).collect(), &self.of_pack(server, "emptySearch", &[])));
            }
            Some(Err(error)) => {
                let title = WORDS.get(&self.lang, "addons.cards.searchFailedTitle", &[("source", &source)]);
                children.extend(nodes![self.look_again(title, error)]);
            }
            _ => children.push(Self::searching()),
        }
        PaperPage { key: "packs".into(), children, ..Default::default() }.into()
    }

    fn look_again(&self, title: String, error: &anyhow::Error) -> PaperError {
        let action = self.say("common.tryAgain");
        PaperError { title, error: explain(error, &self.lang), action, on_action: Action::new(Act::Again), ..Default::default() }
    }

    /// The one that the server has.
    fn installed_pack(&self, id: &str, computer: &Computer, server: &Server, art: &Art, catalog: &Catalog) -> Option<Node> {
        let pack = server.choice.pack.as_ref()?;
        let count = self.shelf_of(computer, server).map_or(0, |shelf| shelf.packed);
        let icon_of = Self::fitting(server, catalog, &pack.project).and_then(Result::ok).map(|(own, _)| art.web_icon(&own.icon)).unwrap_or_default();
        let ready = computer.away.is_none() && server.live.status == Status::Offline && server.backing.is_none() && !self.waits;
        let asks = |removes| Packing { server: id.into(), project: pack.project.clone(), name: pack.name.clone(), removes, ..Default::default() };
        let button = |symbol: &str, words: &str, variant, removes: bool| {
            Node::from(PaperButton {
                key: words.into(),
                size: ControlSize::Tiny,
                variant,
                // One that isn't from the library has no other versions there
                disabled: !ready || !removes && pack.project.is_empty(),
                on_click: Action::new(Act::Ask(Dialog::Pack(asks(removes)))),
                children: nodes![icon(symbol), self.say(words)],
                ..Default::default()
            })
        };
        let buttons = vec![
            button("update", "packs.changeVersion", PaperButtonVariant::Primary, false),
            button("delete", "common.remove", PaperButtonVariant::Danger, true),
        ];
        let version = versioned(&pack.version);
        let footer = self.of_pack(server, "footer", &[("version", &version), ("count", &count)]);
        let footer = PaperText { size: Some(2), color: Some(PaperColor::TextSubtle), children: footer, ..Default::default() };
        let card = PaperMediaCard {
            key: "pack".into(),
            icon: vec![avatar(&icon_of, SYMBOL, AvatarSize::Large)],
            title: pack.name.clone(),
            subtitle: self.of_pack(server, "subtitle", &[]),
            badge: nodes![PaperBadge { variant: PaperBadgeVariant::Success, children: version, ..Default::default() }],
            footer_left: nodes![footer],
            footer_right: buttons,
            ..Default::default()
        };
        Some(Self::installed_list(self.say("packs.installed"), nodes![card]))
    }

    /// Whether to install this, or to remove it, and how that goes.
    pub fn pack_dialog(&self, computers: &[Computer], own: &Packing, catalog: &Catalog) -> Option<Node> {
        let (computer, server) = find(computers, &own.server)?;
        if own.removes {
            return Some(self.pack_leaves(computer, server, own));
        }
        let found = Self::fitting(server, catalog, &own.project);
        let mut children = Vec::new();
        if let Some(Ok((offer, _))) = &found {
            children.extend(nodes![
                PaperText { preset: PaperTextPreset::Body, children: offer.about.clone(), ..Default::default() },
                PaperLink {
                    href: format!("{}/{}", Self::packs_of(server)?.library().1.replace("modpacks", "modpack"), own.project),
                    children: self.say("addons.openPage"),
                    ..Default::default()
                }
            ]);
        }
        let release = found.as_ref().and_then(|own| own.as_ref().ok()).and_then(|(_, all)| Self::chosen_release(server, own, all));
        match &found {
            None => {
                let source = Self::packs_of(server)?.library().0;
                children.push(self.quiet_text(WORDS.get(&self.lang, "addons.modals.loadingVersions", &[("source", &source)])));
            }
            Some(Err(error)) => {
                let title = WORDS.get(&self.lang, "addons.modals.versionsFailedTitle", &[("title", &own.name)]);
                children.extend(nodes![self.look_again(title, error)]);
            }
            Some(Ok((_, all))) => {
                let Some(release) = release else {
                    let (title, words) = (self.say("packs.noVersionTitle"), self.of_pack(server, "noVersion", &[]));
                    children.extend(nodes![PaperQuote {
                        variant: Some(PaperRole::Warning),
                        icon: "warning".into(),
                        title,
                        children: nodes![words],
                        ..Default::default()
                    }]);
                    return Some(self.packing(own, children, false));
                };
                let label = |other: &&PackRelease| {
                    let pack = other.choice.pack.clone().unwrap_or_default();
                    let games = other.games.join(", ");
                    (pack.release, WORDS.get(&self.lang, "packs.versionLabel", &[("version", &pack.version), ("gameVersions", &games)]))
                };
                let chosen = release.choice.pack.as_ref().map_or("", |own| own.release.as_str());
                children.push(self.releases_menu(all.iter().map(label).collect(), chosen));
                let keeps = server.choice.pack.as_ref().is_some_and(|pack| pack.project == own.project);
                let mut words = self.say(if keeps { "packs.keepsYours" } else { "packs.replacesBody" });
                if !release.games.contains(&server.facts.version) {
                    words = format!("{words} {}", self.of_pack(server, "switchesVersion", &[("versions", &release.games.join(", "))]));
                }
                let title = self.say(if keeps { "packs.updatesTitle" } else { "packs.replacesTitle" });
                children.extend(nodes![PaperQuote {
                    variant: Some(PaperRole::Warning),
                    icon: "warning".into(),
                    title,
                    children: nodes![words],
                    ..Default::default()
                }]);
                children.extend(self.pack_step(server, own, "packs.installFailed"));
            }
        }
        let ready = release.is_some() && computer.away.is_none() && server.live.status == Status::Offline && server.backing.is_none();
        Some(self.packing(own, children, ready))
    }

    fn packing(&self, own: &Packing, children: Vec<Node>, ready: bool) -> Node {
        let title = WORDS.get(&self.lang, "addons.installTitle", &[("title", &own.name)]);
        let children = nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }];
        Self::modal(title, ModalSize::Medium, children, self.install_footer(ready, "download", false, Act::ChangePack))
    }

    fn pack_leaves(&self, computer: &Computer, server: &Server, own: &Packing) -> Node {
        let count = self.shelf_of(computer, server).map_or(0, |shelf| shelf.packed);
        let body = self.of_pack(server, "removeBody", &[("count", &count), ("title", &own.name)]);
        let far = self.pack_step(server, own, "packs.removeFailed");
        self.sure_dialog(self.say("packs.removeTitle"), body, far, false, Act::ChangePack)
    }

    /// What the server is getting right now, or why it didn't.
    fn pack_step(&self, server: &Server, own: &Packing, failed: &str) -> Option<Node> {
        let (step, share, of) = match &server.setup {
            Some(Setup::Failed { why, .. }) if own.begun => {
                let title = WORDS.get(&self.lang, failed, &[("title", &own.name)]);
                return Some(PaperError { title, error: why.clone(), ..Default::default() }.into());
            }
            _ if own.asked.is_none() || own.removes => return None,
            Some(Setup::Going { step, share, of }) => (*step, *share, *of),
            _ => (Step::Looking, None, None),
        };
        let mut words = self.say(match step {
            Step::Looking | Step::Pack => "packs.stage.preparing",
            Step::Addons => "packs.stage.downloading",
            Step::BackedUp => "packs.stage.placing",
            _ => "packs.stage.installingServer",
        });
        let share = share.filter(|_| step == Step::Addons);
        if let Some((share, of)) = share.zip(of) {
            let [done, total] = [of * u64::from(share) / 100, of].map(|own| lang::size(&self.lang, own));
            words = format!("{words} {}", WORDS.get(&self.lang, "packs.progress", &[("done", &done), ("total", &total)]));
        }
        let bar = PaperProgress { value: share.map(f32::from), variant: None };
        Some(PaperFlex { gap: PaperSpacing::Half, children: nodes![self.quiet_text(words), bar], ..Default::default() }.into())
    }

    /// What the dialog that's open wants.
    pub fn change_pack(&mut self, computers: &[Computer], catalog: &Catalog) -> Option<(String, To)> {
        let Some(Dialog::Pack(own)) = &mut self.dialog else { return None };
        let (_, server) = find(computers, &own.server)?;
        let choice = match own.removes {
            true => Choice { pack: None, version: server.facts.version.clone(), ..server.choice.clone() },
            false => Self::chosen_release(server, own, &Self::fitting(server, catalog, &own.project)?.ok()?.1)?.choice.clone(),
        };
        own.before = Some((server.facts.version.clone(), server.choice.pack.as_ref().map(|own| own.project.clone()).unwrap_or_default()));
        (own.asked, own.begun, self.waits) = (Some(choice.clone()), false, true);
        Some((own.server.clone(), To::Change(choice)))
    }

    /// Goes on from that once it's over.
    pub fn follow_pack(&mut self, computers: &[Computer]) {
        let Some(Dialog::Pack(own)) = &mut self.dialog else { return };
        let Some((_, server)) = find(computers, &own.server) else { return };
        let Some(asked) = &own.asked else { return };
        match &server.setup {
            Some(Setup::Going { .. }) => own.begun = true,
            Some(Setup::Failed { .. }) if own.begun => (own.asked, self.waits) = (None, false),
            Some(Setup::Failed { .. }) => {}
            None if server.choice.is(asked) => {
                if let Some(pack) = asked.pack.clone() {
                    let before = own.before.as_ref();
                    self.notice = Some(Notice::Pack {
                        name: pack.name,
                        version: pack.version,
                        switched: before.is_some_and(|(was, _)| *was != server.facts.version),
                        trashed: before.is_some_and(|(_, was)| *was != pack.project),
                    });
                } else {
                    self.notice = None;
                }
                (self.dialog, self.waits) = (None, false);
            }
            // Someone called it off
            None if own.begun => (own.asked, own.begun, self.waits) = (None, false, false),
            None => {}
        }
    }
}
