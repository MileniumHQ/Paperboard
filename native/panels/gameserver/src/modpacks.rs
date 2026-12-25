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
    window::{Act, Art, Computer, Dialog, Notice, Window, find, icon, row},
    words::{Choice, Given, NewPack, Offer, Server, Setup, Status, Step},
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
    /// Why it wasn't done.
    pub why: String,
}

/// What a server had before it gets another pack.
#[derive(Clone, Debug, PartialEq)]
pub struct Packed {
    pub server: String,
    /// Of the game.
    version: String,
    /// The project of its pack.
    project: String,
    /// What the window offered for it.
    pub offer: Option<String>,
}

impl Window {
    pub fn packs_of(server: &Server) -> Option<&'static dyn Packs> {
        Self::game(server)?.runs?.packs().filter(|packs| packs.fits(&server.choice.software))
    }

    /// The software that a pack has to be for: what a server has, or what's chosen for a new one.
    fn packs_run_on<'a>(&'a self, server: &'a Server) -> &'a str {
        if server.is_set_up { &server.choice.software } else { &self.draft.software }
    }

    /// Those that a new server can begin with, once it's said what it runs.
    pub fn packs_to_begin(&self, server: &Server) -> Option<&'static dyn Packs> {
        Self::game(server)?.runs?.packs().filter(|packs| packs.fits(self.packs_run_on(server)))
    }

    fn packs_found(&self, server: &Server) -> impl Iterator<Item = Query> {
        let own = (server.game.clone(), self.packs_run_on(server).to_string(), self.browsing.typed.trim().to_string());
        self.browsing.asks().map(move |many| {
            let (game, software, typed) = own.clone();
            Query::Packs { game, software, typed, many }
        })
    }

    fn pack_versions(server: &Server, project: &str) -> Query {
        Query::Releases { game: server.game.clone(), project: project.into() }
    }

    /// What this page looks up.
    pub fn looks_for_packs(&self, server: &Server) -> Vec<Query> {
        let own = server.choice.pack.as_ref().map(|own| own.project.as_str());
        let dialog = if let Some(Dialog::Pack(own)) = &self.dialog { Some(own.project.as_str()) } else { None };
        let all = own.into_iter().chain(dialog).filter(|project| !project.is_empty());
        self.packs_found(server).chain(all.map(|project| Self::pack_versions(server, project))).collect()
    }

    /// The versions of a pack that this server's software can run, the newest first.
    fn fitting<'a>(&self, server: &Server, catalog: &'a Catalog, project: &str) -> Option<Result<(&'a Offer, Vec<&'a PackRelease>), &'a anyhow::Error>> {
        Some(match catalog.of(&Self::pack_versions(server, project))? {
            Ok(Answer::Releases(offer, all)) => Ok((offer, all.iter().filter(|own| own.choice.software == self.packs_run_on(server)).collect())),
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
        let loader = software_of(server, self.packs_run_on(server)).map_or("", |own| own.name);
        let own: [(&str, &dyn Display); 3] = [("loader", &loader), ("loaderVersion", &server.facts.build), ("mcVersion", &server.facts.version)];
        WORDS.get(&self.lang, &format!("packs.{key}"), &[more, &own].concat())
    }

    pub fn packs_page(&self, id: &str, computer: &Computer, server: &Server, art: &Art, catalog: &Catalog) -> Node {
        let Some(packs) = Self::packs_of(server) else { return Node::Text(String::new()) };
        let unpacks = self.unpacks.as_deref() == Some(id);
        let upload = PaperButton {
            key: "upload".into(),
            disabled: !self.may_repack(computer, server),
            picks: Some(FileKind::File),
            on_click: Action::new(Act::UploadPack(id.into())),
            children: nodes![self.busy_icon(unpacks, "upload_file"), self.say("packs.upload.button")],
            ..Default::default()
        };
        let mut children = nodes![PaperPageHeader { icon: SYMBOL.into(), title: self.say("packs.title"), children: nodes![upload], ..Default::default() }];
        children.extend(self.away(computer));
        if unpacks {
            let title = self.say("packs.uploading");
            let stop = row(PaperSpacing::None, nodes![PaperButton { size: ControlSize::Small, ..self.stop_getting(id, computer.away.is_some()) }]);
            children.extend(nodes![PaperQuote {
                variant: None,
                icon: "info".into(),
                title,
                children: nodes![self.pack_step(server), stop],
                ..Default::default()
            }]);
        }
        if server.live.status != Status::Offline {
            let (title, words) = (self.say("packs.runningTitle"), self.say("packs.runningBody"));
            children.extend(nodes![PaperQuote { variant: None, icon: "info".into(), title, children: nodes![words], ..Default::default() }]);
        }
        if let Some(Notice::Pack { name, version, switched, trashed, kept }) = &self.notice {
            let title = WORDS.get(&self.lang, "packs.installedTitle", &[("title", name), ("version", &versioned(version))]);
            let switched = switched.then(|| self.of_pack(server, "switchedServer", &[]));
            let words: Vec<String> = switched.into_iter().chain(trashed.then(|| self.say("packs.replacedInTrash"))).collect();
            let words = Some(words.join(" ")).filter(|own| !own.is_empty()).into_iter().chain(self.kept_words(kept));
            // Each on its own line
            let words = words.map(|own| PaperFlex { children: nodes![own], ..Default::default() }.into()).collect();
            children.extend(nodes![PaperQuote {
                variant: Some(PaperRole::Success),
                icon: "check_circle".into(),
                title,
                children: nodes![PaperFlex { gap: PaperSpacing::Half, children: words, ..Default::default() }],
                ..Default::default()
            }]);
        }
        children.extend(self.installed_pack(id, computer, server, art, catalog));
        children.extend(self.pack_library(id, server, packs, art, catalog));
        PaperPage { key: "packs".into(), children, ..Default::default() }.into()
    }

    /// Those that this server could have, to choose one.
    pub fn pack_library(&self, id: &str, server: &Server, packs: &dyn Packs, art: &Art, catalog: &Catalog) -> Vec<Node> {
        let (source, page) = packs.library();
        let mut children = Vec::new();
        children.extend(nodes![self.search_card(&self.say("packs.noun"), &self.of_pack(server, "scope", &[]), source, page, None)]);
        let found = self.packs_found(server).enumerate().find_map(|(place, query)| Some((catalog.of(&query)?, place > 0)));
        match found {
            Some((Ok(Answer::Packs(own)), waits)) => {
                let card = |own: &Offer| {
                    let has = server.choice.pack.as_ref().is_some_and(|pack| pack.project == own.project);
                    let badge = PaperBadge { variant: PaperBadgeVariant::Success, children: self.say("addons.installed"), ..Default::default() };
                    let drawn = Offer { icon: art.web_icon(&own.icon), ..own.clone() };
                    let asks = Dialog::Pack(Packing { server: id.into(), project: own.project.clone(), name: own.name.clone(), ..Default::default() });
                    self.offer(&drawn, SYMBOL, if has { nodes![badge] } else { Vec::new() }, Action::new(Act::Ask(asks)))
                };
                children.push(Self::offers(own.all.iter().map(card).collect(), &self.of_pack(server, "emptySearch", &[])));
                children.extend(self.more(own.more, waits));
            }
            Some((Err(error), _)) => {
                let title = WORDS.get(&self.lang, "addons.cards.searchFailedTitle", &[("source", &source)]);
                children.extend(nodes![self.look_again(title, error)]);
            }
            _ => children.push(Self::searching()),
        }
        children
    }

    fn look_again(&self, title: String, error: &anyhow::Error) -> PaperError {
        let action = self.say("common.tryAgain");
        PaperError { title, error: explain(error, &self.lang), action, on_action: Action::new(Act::Again), ..Default::default() }
    }

    /// What a pack didn't change, as the server has its own.
    fn kept_words(&self, kept: &[String]) -> Option<String> {
        let (first, more) = kept.split_at(kept.len().min(3));
        let names = first.join(", ");
        let key = if more.is_empty() { "packs.keptSome" } else { "packs.keptMore" };
        (!first.is_empty()).then(|| WORDS.get(&self.lang, key, &[("names", &names), ("more", &more.len())]))
    }

    /// Nothing else is being done to it.
    fn may_repack(&self, computer: &Computer, server: &Server) -> bool {
        let busy = server.backing.is_some() || matches!(server.setup, Some(Setup::Going { .. })) || self.waits || self.unpacks.is_some();
        computer.away.is_none() && server.live.status == Status::Offline && !busy
    }

    /// The one that the server has.
    fn installed_pack(&self, id: &str, computer: &Computer, server: &Server, art: &Art, catalog: &Catalog) -> Option<Node> {
        let pack = server.choice.pack.as_ref()?;
        let count = self.shelf_of(computer, server).map_or(0, |shelf| shelf.packed);
        let icon_of = self.fitting(server, catalog, &pack.project).and_then(Result::ok).map(|(own, _)| art.web_icon(&own.icon)).unwrap_or_default();
        let ready = self.may_repack(computer, server);
        let asks = |removes| Packing { server: id.into(), project: pack.project.clone(), name: pack.name.clone(), removes, ..Default::default() };
        let button = |symbol: &str, words: &str, variant, removes: bool| {
            Node::from(PaperButton {
                key: words.into(),
                size: ControlSize::Tiny,
                variant,
                disabled: !ready,
                on_click: Action::new(Act::Ask(Dialog::Pack(asks(removes)))),
                children: nodes![icon(symbol), self.say(words)],
                ..Default::default()
            })
        };
        let update = || button("update", "packs.changeVersion", PaperButtonVariant::Primary, false);
        // One that isn't from the library has no other versions there
        let mut buttons: Vec<Node> = (!pack.project.is_empty()).then(update).into_iter().collect();
        buttons.push(button("delete", "common.remove", PaperButtonVariant::Danger, true));
        let version = versioned(&pack.version);
        let badge = match pack.project.is_empty() {
            true => PaperBadge { children: self.say("packs.uploaded.badge"), ..Default::default() },
            false => PaperBadge { variant: PaperBadgeVariant::Success, children: version.clone(), ..Default::default() },
        };
        let footer = self.of_pack(server, "footer", &[("version", &version), ("count", &count)]);
        let card = PaperMediaCard {
            key: "pack".into(),
            icon: vec![avatar(&icon_of, SYMBOL, AvatarSize::Large)],
            title: pack.name.clone(),
            subtitle: format!("{} · {footer}", self.of_pack(server, "subtitle", &[])),
            badge: nodes![badge],
            footer_right: nodes![row(PaperSpacing::Half, buttons)],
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
        let packs = self.packs_to_begin(server)?;
        let found = self.fitting(server, catalog, &own.project);
        let mut children = Vec::new();
        if let Some(Ok((offer, _))) = &found {
            children.extend(nodes![
                PaperText { preset: PaperTextPreset::Body, children: offer.about.clone(), ..Default::default() },
                PaperLink {
                    href: format!("{}/{}", packs.library().1.replace("modpacks", "modpack"), own.project),
                    children: self.say("addons.openPage"),
                    ..Default::default()
                }
            ]);
        }
        let release = found.as_ref().and_then(|own| own.as_ref().ok()).and_then(|(_, all)| Self::chosen_release(server, own, all));
        match &found {
            None => {
                let source = packs.library().0;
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
                    return Some(self.packing(computer, own, children, false));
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
                // A new server has nothing that it could replace
                children.extend(server.is_set_up.then(|| self.warning(title, words)));
                children.extend(self.pack_went(server, own, "packs.installFailed"));
            }
        }
        let ready = release.is_some() && self.may_repack(computer, server);
        Some(self.packing(computer, own, children, ready))
    }

    fn packing(&self, computer: &Computer, own: &Packing, children: Vec<Node>, ready: bool) -> Node {
        let title = WORDS.get(&self.lang, "addons.installTitle", &[("title", &own.name)]);
        let children = nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }];
        let mut footer = self.install_footer(ready, "download", false, Act::ChangePack);
        if self.waits {
            footer[0] = self.stop_getting(&own.server, computer.away.is_some()).into();
        }
        Self::modal(title, ModalSize::Medium, children, footer)
    }

    fn pack_leaves(&self, computer: &Computer, server: &Server, own: &Packing) -> Node {
        let count = self.shelf_of(computer, server).map_or(0, |shelf| shelf.packed);
        let body = self.of_pack(server, "removeBody", &[("count", &count), ("title", &own.name)]);
        let far = self.pack_went(server, own, "packs.removeFailed");
        self.sure_dialog(self.say("packs.removeTitle"), body, far, false, Act::ChangePack)
    }

    /// Whether to put this in place of what the server has.
    pub fn add_pack_dialog(&self, offered: &FilesOffered) -> Node {
        let name = offered.files.first().map_or("", |own| own.path.as_str());
        let body = WORDS.get(&self.lang, "packs.upload.text", &[("name", &name)]);
        let body = PaperText { preset: PaperTextPreset::Body, children: body, ..Default::default() };
        let children = nodes![PaperFlex { gap: PaperSpacing::Half, children: nodes![body], ..Default::default() }];
        Self::modal(self.say("packs.upload.title"), ModalSize::Small, children, self.install_footer(true, "download", false, Act::ChangePack))
    }

    /// How it goes, or why it didn't.
    fn pack_went(&self, server: &Server, own: &Packing, failed: &str) -> Option<Node> {
        if !own.why.is_empty() {
            let title = WORDS.get(&self.lang, failed, &[("title", &own.name)]);
            return Some(PaperError { title, error: own.why.clone(), ..Default::default() }.into());
        }
        (self.waits && !own.removes).then(|| self.pack_step(server))
    }

    /// What the server is getting right now.
    fn pack_step(&self, server: &Server) -> Node {
        let (step, share, of) = match &server.setup {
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
        PaperFlex { gap: PaperSpacing::Half, children: nodes![self.quiet_text(words), bar], ..Default::default() }.into()
    }

    /// What the dialog that's open wants, and how that's called when it can't be.
    pub fn change_pack(&mut self, computers: &[Computer], catalog: &Catalog, view: u64) -> Option<(&'static str, NewPack, Packed)> {
        let (id, asks) = match self.dialog.as_ref().filter(|_| !self.waits)? {
            Dialog::Pack(own) => (own.server.clone(), Some(own.clone())),
            Dialog::AddPack { server, .. } => (server.clone(), None),
            _ => return None,
        };
        let (_, server) = find(computers, &id)?;
        let project = server.choice.pack.as_ref().map(|own| own.project.clone()).unwrap_or_default();
        let had = Packed { server: id.clone(), version: server.facts.version.clone(), project, offer: None };
        let Some(asks) = asks else {
            let Some(Dialog::AddPack { offered: what, .. }) = self.dialog.take() else { return None };
            (self.unpacks, self.notice) = (Some(id), None);
            let offer = Some(what.offer.clone());
            let given = Given::Window { computer: computers.first()?.info.id.clone(), view, what };
            return Some(("packs.uploadFailed", NewPack::File(given), Packed { offer, ..had }));
        };
        let new = match asks.removes {
            true => NewPack::Remove,
            false => NewPack::Of(Self::chosen_release(server, &asks, &self.fitting(server, catalog, &asks.project)?.ok()?.1)?.choice.clone()),
        };
        (self.dialog, self.waits, self.notice) = (Some(Dialog::Pack(Packing { why: String::new(), ..asks })), true, None);
        // The dialog says why not
        Some(("", new, had))
    }

    /// The pack that a new server is to begin with.
    pub fn begins_with(&self, computers: &[Computer], catalog: &Catalog) -> Option<(String, Choice)> {
        let Some(Dialog::Pack(asks)) = &self.dialog else { return None };
        let (_, server) = find(computers, &asks.server).filter(|(_, server)| !server.is_set_up)?;
        let (_, all) = self.fitting(server, catalog, &asks.project)?.ok()?;
        Some((asks.server.clone(), Self::chosen_release(server, asks, &all)?.choice.clone()))
    }

    /// It has what it was to have.
    pub fn packed(&mut self, computers: &[Computer], had: &Packed) {
        self.unpacks = None;
        if self.dialog.take_if(|own| matches!(own, Dialog::Pack(own) if own.server == had.server)).is_some() {
            self.waits = false;
        }
        let Some((_, server)) = find(computers, &had.server) else { return };
        self.notice = server.choice.pack.clone().map(|pack| Notice::Pack {
            name: pack.name,
            version: pack.version,
            switched: had.version != server.facts.version,
            // Those of another version of the same one were replaced
            trashed: pack.project.is_empty() || had.project != pack.project,
            kept: pack.kept,
        });
    }

    pub fn not_packed(&mut self, why: &str) {
        self.unpacks = None;
        if let Some(Dialog::Pack(own)) = &mut self.dialog {
            (own.why, self.waits) = (why.into(), false);
        }
    }
}
