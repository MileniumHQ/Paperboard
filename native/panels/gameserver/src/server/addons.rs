//! The add-ons of a server: what's in their folders, and what its library knows of that. Nothing about them is
//! written down.
use std::{collections::BTreeMap, fs, io::ErrorKind, path::Path};

use anyhow::ensure;
use fetch::Check;

use super::*;
use crate::{
    games::{AddonKind, Addons, Download, Label, Link, Packs},
    list::new_name,
    words::{Addon, Errand, Known as Entry, Look, Offer, Project, Seen, Shelf as Shown},
    world_files::{self, Upload},
};

/// How often the folders are read again while someone looks.
const AGAIN: Duration = Duration::from_secs(30);
/// How long what the library says is good for, and how long until it's asked again after it didn't answer.
const FRESH: Duration = Duration::from_secs(600);
const TROUBLE: Duration = Duration::from_secs(60);
/// How long nothing may be typed before the library is asked.
const TYPING: Duration = Duration::from_millis(300);
/// How long the library may take before they're shown without what it says.
const WAIT: Duration = Duration::from_millis(1500);
/// The most that can be asked for at once.
const MANY: u32 = 100;

/// One in its folder, or what's linked.
#[derive(Clone)]
pub struct Here {
    kind: &'static AddonKind,
    /// Its name there, or the link.
    file: String,
    /// What tells whether it's still the same file.
    size: u64,
    changed: Option<SystemTime>,
    /// Its SHA-512, or the SHA-1 of what's linked. Folders have none.
    sum: String,
    /// `None` when it's damaged.
    label: Option<Label>,
    /// It came in a modpack, which says which version it has to be.
    packed: bool,
}

/// Something someone looks for in the library. It ends when nobody does.
#[derive(Default)]
struct Finding {
    _work: JoinSet<()>,
    found: Option<Result<Hit>>,
}

pub enum Hit {
    Library(Vec<Offer>, bool),
    Project(Box<Project>),
}

#[derive(Default)]
pub struct Shelf {
    here: Vec<Here>,
    trouble: Option<String>,
    read: Option<Instant>,
    reading: bool,
    /// Something changed since that began.
    outdated: bool,
    /// By their checksum.
    known: BTreeMap<String, Entry>,
    unsure: Option<Error>,
    /// When the library was asked about these last, and for which server.
    asked: Option<(Instant, Vec<String>, Choice)>,
    asking: bool,
    finds: HashMap<Look, Finding>,
    going: Vec<String>,
    /// These are here, but not among the others yet.
    landing: Vec<String>,
    /// Some came or went while it ran.
    changed: bool,
}

impl Shelf {
    pub fn stale(&mut self) {
        (self.read, self.outdated) = (None, self.reading);
    }

    /// How much longer until they're shown, the first time that someone looks.
    fn waits(&self) -> Option<Duration> {
        if self.asked.is_some() || self.trouble.is_some() {
            return None;
        }
        let since = self.read.map(|at| at.elapsed()).unwrap_or_default();
        WAIT.checked_sub(since).filter(|left| !left.is_zero())
    }

    /// It starts, with all that's there.
    pub fn loaded(&mut self) {
        self.changed = false;
    }
}

/// A file that's to be an add-on, where it is by now.
pub struct New {
    kind: &'static AddonKind,
    file: String,
    project: String,
    at: PathBuf,
    /// The folder it goes to.
    to: PathBuf,
}

pub enum Arrived {
    Files(Vec<New>),
    /// Nothing came: it's players who get it.
    Link(Link),
}

/// What came of what took a while.
pub enum Shelved {
    Read(Result<Vec<Here>>),
    Known(Vec<String>, Choice, Result<BTreeMap<String, Entry>>),
    Found(Look, Result<Hit>),
    /// These are here, in a folder of their own, and were on their way as these projects.
    Came {
        ticket: u64,
        hidden: PathBuf,
        going: Vec<String>,
        went: Result<Arrived>,
    },
}

/// An add-on's picture.
pub fn icon(url: String) -> Pending<Option<Vec<u8>>> {
    Box::pin(async move { Ok(Some(fetch::bytes(&url).await?)) })
}

fn is_one(kind: &AddonKind, file: &str) -> bool {
    !kind.linked && file.to_lowercase().ends_with(&format!(".{}", kind.ending))
}

fn sum_of(path: &Path) -> Result<String> {
    if path.is_dir() { Ok(String::new()) } else { fetch::sha512(path).with_context(|| path.display().to_string()) }
}

/// All that's in the folders. Those that were read before aren't again.
fn read(addons: &dyn Addons, packs: Option<&dyn Packs>, saved: &Saved, folder: &Path, world: &str, before: &[Here]) -> Result<Vec<Here>> {
    let (mut all, software) = (Vec::new(), saved.text("software"));
    let brought = packs.map(|own| own.brought(saved, folder)).transpose()?.unwrap_or_default();
    for kind in addons.kinds(software).into_iter().filter(|kind| !kind.linked) {
        let place = addons.folder(kind, world);
        let own = folder.join(&place);
        let entries = match fs::read_dir(&own) {
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            entries => entries.with_context(|| own.display().to_string())?,
        };
        for entry in entries {
            let entry = entry?;
            // One with a name that can't be said is none that anyone added here
            let Ok(file) = entry.file_name().into_string() else { continue };
            let path = entry.path();
            let about = match fs::metadata(&path) {
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                about => about.with_context(|| path.display().to_string())?,
            };
            if addons.is_own(kind, &file) || about.is_file() && !is_one(kind, &file) {
                continue;
            }
            let packed = !brought.is_empty() && place.join(&file).to_str().is_some_and(|path| brought.contains(&path.replace('\\', "/")));
            let (size, changed) = (about.len(), about.modified().ok());
            if let Some(known) = before.iter().find(|own| (own.kind, &own.file, own.size, own.changed) == (kind, &file, size, changed)) {
                all.push(Here { packed, ..known.clone() });
                continue;
            }
            let label = addons.label(kind, software, &path).ok();
            // Add-ons have folders for their settings here too
            if about.is_dir() && label.as_ref().is_none_or(|own| own.stranger) {
                continue;
            }
            all.push(Here { kind, sum: sum_of(&path)?, label, file, size, changed, packed });
        }
    }
    Ok(all)
}

/// Puts these where they belong, instead of `olds`, or leaves everything as it was. `hidden` takes in what's gone.
fn put(new: &[New], olds: &[PathBuf], hidden: &Path) -> Result<()> {
    let mut moves: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut all = || {
        let mut go = |from: PathBuf, to: PathBuf| {
            fs::rename(&from, &to).with_context(|| from.display().to_string())?;
            moves.push((from, to));
            Ok::<_, Error>(())
        };
        let taken = new.iter().map(|own| own.to.join(&own.file)).filter(|path| path.symlink_metadata().is_ok());
        let gone: HashSet<PathBuf> = olds.iter().cloned().chain(taken).collect();
        for path in gone {
            go(path, hidden.join(new_name()))?;
        }
        for own in new {
            fs::create_dir_all(&own.to).with_context(|| own.to.display().to_string())?;
            go(own.at.clone(), own.to.join(&own.file))?;
        }
        Ok(())
    };
    let went = all();
    if went.is_err() {
        for (from, to) in moves.iter().rev() {
            fs::rename(to, from).with_context(|| format!("{} is still {}", from.display(), to.display()))?;
        }
    }
    went
}

impl Server {
    fn addons(&self) -> Result<&'static dyn Addons> {
        self.runs().filter(|_| self.saved.is_set_up()).and_then(|runs| runs.addons()).context("it takes no add-ons")
    }

    /// What add-ons have to fit.
    fn fits(&self) -> Choice {
        Choice { software: self.saved.text("software").into(), version: self.facts.version.clone(), pack: None }
    }

    fn kind(&self, addons: &dyn Addons, id: &str) -> Result<&'static AddonKind> {
        addons.kinds(self.saved.text("software")).into_iter().find(|own| own.id == id).with_context(|| format!("it takes no {id}"))
    }

    /// The projects of the library that it has.
    fn projects(&self) -> HashSet<String> {
        self.shelf.here.iter().filter_map(|own| self.shelf.known.get(&own.sum)).map(|own| own.offer.project.clone()).collect()
    }

    fn shelves(&self, work: impl Future<Output = Shelved> + Send + 'static) {
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        tokio::spawn(async move {
            // quiet: fails only when this program is ending
            let _ = news.send(News { server, run, what: What::Addons(work.await) }).await;
        });
    }

    /// Does something about its add-ons. Returns whether that's done by now. If it isn't, `answers` has this ticket
    /// once it is.
    pub fn shelve(&mut self, panel: &Panel, errand: Errand, ticket: u64) -> Result<bool> {
        let addons = self.addons()?;
        if self.backing().is_some() || self.is_busy() {
            bail!(self.word("backups.busy", &[]));
        }
        let (folder, world, lang) = (self.folder.clone(), self.facts.world.clone(), self.lang.clone());
        let to = move |kind: &AddonKind| folder.join(addons.folder(kind, &world));
        let hidden = world_files::folder_of(&self.saved.id).join(new_name());
        match errand {
            Errand::Remove { kind, file } => {
                let kind = self.kind(addons, &kind)?;
                // One that's gone already is gone
                if kind.linked {
                    self.set_for_next(addons.linked(None))?;
                } else if self.shelf.here.iter().any(|own| own.kind == kind && own.file == file) {
                    let path = to(kind).join(&file);
                    let is_folder = path.symlink_metadata().is_ok_and(|about| about.is_dir());
                    match if is_folder { fs::remove_dir_all(&path) } else { fs::remove_file(&path) } {
                        Err(error) if error.kind() != ErrorKind::NotFound => return Err(self.locked(error.into())),
                        _ => {}
                    }
                    self.shelf.here.retain(|own| own.kind != kind || own.file != file);
                }
                self.changed_addons();
                Ok(true)
            }
            Errand::Get(wanted) => {
                for own in &wanted {
                    self.kind(addons, &own.kind)?;
                }
                let going: Vec<String> = wanted.iter().map(|own| own.project.clone()).collect();
                if going.iter().any(|own| self.shelf.going.contains(own)) {
                    // Someone pressed twice
                    return Ok(true);
                }
                self.shelf.going.extend(going.iter().cloned());
                self.known.news = true;
                let getting = addons.get(self.fits(), wanted, self.projects(), panel.endpoints().clone(), lang);
                self.shelves(async move {
                    let went = async {
                        let all = getting.await?;
                        if let Some(Download { url, check: Check::Sha1(sum), .. }) = all.iter().find(|own| own.kind.linked) {
                            return Ok(Arrived::Link(Link { url: url.clone(), sum: sum.clone() }));
                        }
                        fs::create_dir_all(&hidden)?;
                        let mut files = Vec::new();
                        for own in all {
                            let at = hidden.join(new_name());
                            fetch::file(&own.url, &at, &own.check, |_| {}).await?;
                            files.push(New { to: to(own.kind), kind: own.kind, file: own.file, project: own.project, at });
                        }
                        Ok(Arrived::Files(files))
                    };
                    let went = went.await;
                    Shelved::Came { ticket, hidden, going, went }
                });
                Ok(false)
            }
            Errand::Link { kind, url } => {
                let (kind, url, software) = (self.kind(addons, &kind)?, url.trim().to_string(), self.saved.text("software").to_string());
                self.shelves(async move {
                    // What's there is looked at once, so that the game can tell if it's something else later
                    let went = async {
                        fs::create_dir_all(&hidden)?;
                        let at = hidden.join(new_name());
                        fetch::file(&url, &at, &Check::Nothing, |_| {}).await?;
                        spawn_blocking(move || {
                            let fits = addons.label(kind, &software, &at).is_ok_and(|label| !label.stranger);
                            ensure!(fits, WORDS.get(&lang, &format!("addons.badLink.{}", kind.id), &[]));
                            Ok(Arrived::Link(Link { url, sum: fetch::sha1(&at)? }))
                        })
                        .await?
                    };
                    let went = went.await;
                    Shelved::Came { ticket, hidden, going: Vec::new(), went }
                });
                Ok(false)
            }
            Errand::Add { computer, view, what } => {
                let kinds = addons.kinds(self.saved.text("software"));
                let mut files = Vec::new();
                for own in &what.files {
                    let file = own.path.rsplit('/').next().unwrap_or_default().to_string();
                    let is_plain = !file.starts_with('.') && !file.contains(['\\', ':', '\0']);
                    let kind = kinds.iter().find(|kind| is_plain && is_one(kind, &file)).with_context(|| self.word("addons.noFile", &[("file", &file)]))?;
                    files.push(New { to: to(kind), kind, file, project: String::new(), at: hidden.join(new_name()) });
                }
                let offered = Upload { name: String::new(), computer, view, what, lang: lang.clone() };
                let (fetcher, software) = (panel.fetcher(), self.saved.text("software").to_string());
                self.shelves(async move {
                    let went = async {
                        fs::create_dir_all(&hidden)?;
                        world_files::has_room(&hidden, offered.what.files.iter().map(|file| file.size).sum(), &lang)?;
                        let places = files.iter().map(|own| own.at.clone()).enumerate().collect();
                        world_files::fetch(&fetcher, &offered, places, &(Arc::new(|_, _| {}) as world_files::Going)).await?;
                        spawn_blocking(move || {
                            for own in &files {
                                let say = |words: &str| WORDS.get(&lang, words, &[("file", &own.file)]);
                                let label = addons.label(own.kind, &software, &own.at).with_context(|| say("addons.damagedFile"))?;
                                let is = |kind: &&&AddonKind| kind.linked && addons.label(kind, &software, &own.at).is_ok_and(|label| !label.stranger);
                                if let Some(kind) = kinds.iter().find(is).filter(|_| label.stranger) {
                                    bail!(say(&format!("addons.needsLink.{}", kind.id)));
                                }
                                ensure!(!label.stranger, say("addons.stranger"));
                            }
                            Ok(Arrived::Files(files))
                        })
                        .await?
                    };
                    let went = went.await;
                    Shelved::Came { ticket, hidden, going: Vec::new(), went }
                });
                Ok(false)
            }
        }
    }

    /// Windows lets nobody take away what a program has open.
    fn locked(&self, error: Error) -> Error {
        let is_locked = cfg!(windows) && !self.is_offline() && error.downcast_ref::<std::io::Error>().is_some();
        if is_locked { error.context(self.word("worlds.stopFirst", &[])) } else { error }
    }

    fn changed_addons(&mut self) {
        self.shelf.stale();
        self.shelf.changed |= !self.is_offline();
        self.known.news = true;
    }

    /// Whatever it has of the same add-ons goes.
    fn take_in(&mut self, new: Arrived, hidden: &Path) -> Result<()> {
        if self.backing().is_some() || self.is_busy() {
            bail!(self.word("backups.busy", &[]));
        }
        let addons = self.addons()?;
        let new = &match new {
            Arrived::Files(new) => new,
            Arrived::Link(link) => return self.set_for_next(addons.linked(Some(link))),
        };
        let software = self.saved.text("software");
        let mut olds = Vec::new();
        for own in new {
            let id = addons.label(own.kind, software, &own.at).map(|label| label.id).unwrap_or_default();
            let same = |old: &&Here| {
                let project = self.shelf.known.get(&old.sum).map(|known| &known.offer.project);
                let named = !id.is_empty() && old.label.as_ref().is_some_and(|label| label.id == id);
                old.kind == own.kind && (named || !own.project.is_empty() && project == Some(&own.project))
            };
            let is_there = |path: &PathBuf| path.symlink_metadata().is_ok();
            olds.extend(self.shelf.here.iter().filter(same).map(|old| own.to.join(&old.file)).filter(is_there));
        }
        put(new, &olds, hidden).map_err(|error| self.locked(error))
    }

    pub(super) fn shelved(&mut self, shelved: Shelved) {
        self.known.news = true;
        let shelf = &mut self.shelf;
        match shelved {
            Shelved::Read(went) => {
                shelf.reading = false;
                shelf.read = (!std::mem::take(&mut shelf.outdated)).then(Instant::now);
                match went {
                    Ok(here) => (shelf.here, shelf.trouble) = (here, None),
                    Err(error) => shelf.trouble = Some(format!("{error:#}")),
                }
            }
            Shelved::Known(sums, fits, went) => {
                (shelf.asking, shelf.asked) = (false, Some((Instant::now(), sums, fits)));
                shelf.landing.clear();
                match went {
                    Ok(known) => (shelf.known, shelf.unsure) = (known, None),
                    Err(error) => {
                        eprintln!("{}'s add-ons can't be looked up: {error:#}", self.saved.id);
                        shelf.unsure = Some(error);
                    }
                }
            }
            Shelved::Found(look, went) => {
                if let Some(finding) = shelf.finds.get_mut(&look) {
                    finding.found = Some(went);
                }
            }
            Shelved::Came { ticket, hidden, going, went } => {
                shelf.going.retain(|own| !going.contains(own));
                let went = went.and_then(|new| self.take_in(new, &hidden));
                if let Err(error) = fs::remove_dir_all(&hidden)
                    && error.kind() != ErrorKind::NotFound
                {
                    eprintln!("{} is left over: {error}", hidden.display());
                }
                if went.is_ok() {
                    self.shelf.landing.extend(going);
                    self.changed_addons();
                }
                self.answers.push((ticket, went.map(|()| Value::Null).map_err(|error| explain(&error, &self.lang))));
            }
        }
    }

    /// What its players get from a link.
    fn linked(&self, addons: &dyn Addons) -> Result<Option<Here>> {
        let Some(kind) = addons.kinds(self.saved.text("software")).into_iter().find(|kind| kind.linked) else { return Ok(None) };
        let options = self.options(self.runs().context("no such game")?)?;
        let here = |Link { url, sum }| Here { kind, file: url, size: 0, changed: None, sum, label: Some(Label::default()), packed: false };
        Ok(addons.link(&options).map(here))
    }

    /// Someone looks at them, or at the library. Returns when to do so again.
    pub fn watch_addons(&mut self, panel: &Panel, looks: &[&Look]) -> Option<Duration> {
        self.shelf.finds.retain(|look, _| looks.contains(&look));
        let addons = self.addons().ok().filter(|_| !looks.is_empty())?;
        for look in looks {
            if !matches!(look, Look::Addons { .. }) && !self.shelf.finds.contains_key(*look) {
                let finding = self.finding(addons, look, panel);
                self.shelf.finds.insert((*look).clone(), finding);
            }
        }
        let next = match self.shelf.read.map(|at| at.elapsed()) {
            _ if self.shelf.reading => return None,
            Some(ago) if ago < AGAIN => AGAIN - ago,
            _ => {
                self.shelf.reading = true;
                let (folder, world, before) = (self.folder.clone(), self.facts.world.clone(), self.shelf.here.clone());
                let (packs, saved) = (self.runs().and_then(|runs| runs.packs()), self.saved.clone());
                let linked = self.linked(addons);
                self.shelves(async move {
                    let went = spawn_blocking(move || read(addons, packs, &saved, &folder, &world, &before)).await;
                    Shelved::Read(went.map_err(Error::from).flatten().and_then(|here| Ok(here.into_iter().chain(linked?).collect())))
                });
                return None;
            }
        };
        let mut files: Vec<(&'static AddonKind, String)> =
            self.shelf.here.iter().filter(|own| !own.sum.is_empty()).map(|own| (own.kind, own.sum.clone())).collect();
        files.sort_by(|(_, a), (_, b)| a.cmp(b));
        let (sums, fits): (Vec<String>, _) = (files.iter().map(|(_, sum)| sum.clone()).collect(), self.fits());
        let good = if self.shelf.unsure.is_some() { TROUBLE } else { FRESH };
        let is_known = self.shelf.asked.as_ref().is_some_and(|(at, of, by)| at.elapsed() < good && (of, by) == (&sums, &fits));
        if is_known && !self.shelf.landing.is_empty() {
            self.shelf.landing.clear();
            self.known.news = true;
        } else if !is_known && !self.shelf.asking {
            self.shelf.asking = true;
            let asking = addons.known(fits.clone(), files, panel.endpoints().clone());
            self.shelves(async move { Shelved::Known(sums, fits, asking.await) });
        }
        let waits = self.shelf.waits().unwrap_or(next);
        Some(next.min(waits))
    }

    /// Asks the library.
    fn finding(&self, addons: &'static dyn Addons, look: &Look, panel: &Panel) -> Finding {
        let (fits, endpoints) = (self.fits(), panel.endpoints().clone());
        let work: Result<Pending<Hit>> = match look.clone() {
            Look::Library { kind, typed, many, .. } => self.kind(addons, &kind).map(|kind| -> Pending<Hit> {
                Box::pin(async move {
                    if !typed.is_empty() {
                        sleep(TYPING).await;
                    }
                    let (all, more) = addons.find(fits, kind, typed, many.min(MANY), endpoints).await?;
                    Ok(Hit::Library(all, more && many < MANY))
                })
            }),
            Look::Project { wanted, lang, .. } => {
                let mut has = self.projects();
                // What it needs is needed for a newer one too
                has.remove(&wanted.project);
                let about = addons.about(fits, wanted, has, endpoints, lang);
                Ok(Box::pin(async move { Ok(Hit::Project(Box::new(about.await?))) }))
            }
            _ => Err(Error::msg("that isn't in the library")),
        };
        let mut finding = Finding::default();
        match work {
            Err(error) => finding.found = Some(Err(error)),
            Ok(work) => {
                let (news, server, run, look) = (self.news.clone(), self.saved.id.clone(), self.run, look.clone());
                finding._work.spawn(async move {
                    let what = What::Addons(Shelved::Found(look, work.await));
                    // quiet: fails only when this program is ending
                    let _ = news.send(News { server, run, what }).await;
                });
            }
        }
        finding
    }

    fn offers(&self) -> impl Iterator<Item = &Offer> {
        let found = self.shelf.finds.values().filter_map(|own| own.found.as_ref()?.as_ref().ok()).flat_map(|hit| match hit {
            Hit::Library(all, _) => all.iter().collect::<Vec<_>>(),
            Hit::Project(own) => [&own.offer].into_iter().chain(&own.needs).chain(&own.likes).collect(),
        });
        self.shelf.known.values().map(|own| &own.offer).chain(found)
    }

    /// Where the pictures are of all that's looked at.
    pub fn icons(&self) -> impl Iterator<Item = &str> {
        self.offers().map(|own| own.icon.as_str()).filter(|own| !own.is_empty())
    }

    pub(super) fn seen_addons(&self, look: &Look, picture: impl Fn(&str) -> String) -> Option<Seen> {
        let shelf = &self.shelf;
        let drawn = |own: &Offer| Offer { icon: picture(&own.icon), ..own.clone() };
        if let Look::Addons { lang, .. } = look {
            if shelf.waits().is_some() {
                return None;
            }
            let addon = |own: &Here| {
                let label = own.label.clone().unwrap_or_default();
                let known = shelf.known.get(&own.sum).map(|known| Entry {
                    offer: drawn(&known.offer),
                    update: known.update.clone().filter(|_| !own.packed),
                    ..known.clone()
                });
                let file = if own.kind.linked { fetch::name_in(&own.file) } else { own.file.clone() };
                let stem = file.rsplit_once('.').map_or(file.as_str(), |(stem, _)| stem);
                let named = known.as_ref().map(|known| known.offer.name.clone()).filter(|name| !name.is_empty());
                let name = named.unwrap_or(if label.name.is_empty() { stem.into() } else { label.name });
                let version = known.as_ref().map_or(label.version, |known| known.version.clone());
                Addon { kind: own.kind.id.into(), file: own.file.clone(), name, version, damaged: own.label.is_none(), packed: own.packed, known }
            };
            let mut all: Vec<Addon> = shelf.here.iter().map(addon).collect();
            all.sort_by_cached_key(|own| own.name.to_lowercase());
            let unsure = shelf.unsure.as_ref().map(|error| explain(error, lang));
            let going = shelf.going.iter().chain(&shelf.landing).cloned().collect();
            let restart = shelf.changed && !self.is_offline();
            return Some(Seen::Addons(Shown { all, trouble: shelf.trouble.clone(), unsure, going, restart }));
        }
        let (Look::Library { lang, .. } | Look::Project { lang, .. }) = look else { return None };
        Some(match shelf.finds.get(look)?.found.as_ref()? {
            Ok(Hit::Library(all, more)) => Seen::Library { all: all.iter().map(drawn).collect(), more: *more, trouble: None },
            Ok(Hit::Project(own)) => {
                let all = |own: &[Offer]| own.iter().map(drawn).collect();
                Seen::Project(Ok(Box::new(Project { offer: drawn(&own.offer), needs: all(&own.needs), likes: all(&own.likes), ..(**own).clone() })))
            }
            Err(error) if matches!(look, Look::Library { .. }) => Seen::Library { all: Vec::new(), more: false, trouble: Some(explain(error, lang)) },
            Err(error) => Seen::Project(Err(explain(error, lang))),
        })
    }
}
