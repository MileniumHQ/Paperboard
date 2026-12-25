//! The add-ons of a server: what's in their folders, and what its library knows of that. Nothing about them is
//! written down.
use std::{
    collections::BTreeMap,
    fs,
    io::ErrorKind,
    path::{Component, Path},
};

use anyhow::ensure;
use fetch::Check;

use super::*;
use crate::{
    games::{AddonKind, Addons, Download, Label, Link, Packs},
    list::new_name,
    words::{Addon, Errand, Known as Entry, Offer, Plan, Project, Seen, Shelf as Shown, Updated, Wanted},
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
/// The most that one that's a folder can have in it.
const MOST: usize = 20_000;
/// The largest picture on a page of the library.
const LARGEST_PICTURE: usize = 8 << 20;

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
    /// Or why it can't be read.
    label: Result<Label, String>,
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
    Library(Vec<Offer>),
    Project(Box<Project>),
    Plan(Plan),
}

#[derive(Default)]
pub struct Shelf {
    here: Vec<Here>,
    /// How many files its modpack brought.
    packed: usize,
    pub trouble: Option<String>,
    read: Option<Instant>,
    /// It was read at least once.
    known_here: bool,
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
    /// These are on their way, by their project.
    going: Vec<String>,
    /// How often someone let players of another edition in, or not anymore. Only the last one counts.
    let_in: u32,
}

impl Shelf {
    pub fn stale(&mut self) {
        (self.read, self.outdated) = (None, self.reading);
    }

    /// The library may take a while to say what it knows of them, so that isn't waited for forever.
    pub fn is_fresh(&self) -> bool {
        self.is_read() && self.waits().is_none()
    }

    pub fn is_read(&self) -> bool {
        self.read.is_some() && !self.reading
    }

    /// The IDs on the labels of this kind, once anything's known.
    pub fn labelled(&self, kind: &AddonKind) -> Option<Vec<&str>> {
        let all = self.here.iter().filter(|own| own.kind == kind).filter_map(|own| Some(own.label.as_ref().ok()?.id.as_str()));
        self.known_here.then(|| all.collect())
    }

    /// How much longer until they're shown, the first time that someone looks.
    fn waits(&self) -> Option<Duration> {
        if self.asked.is_some() || self.trouble.is_some() {
            return None;
        }
        let since = self.read.map(|at| at.elapsed()).unwrap_or_default();
        WAIT.checked_sub(since).filter(|left| !left.is_zero())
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
    /// With what there is to say of that.
    Files(Vec<New>, Value),
    /// Nothing came: it's players who get it.
    Link(Link),
    /// What lets players of another edition in, for whoever wanted that by this number.
    Crossplay(Vec<New>, u32),
}

/// What came of what took a while.
pub enum Shelved {
    /// What's here, and how many files its modpack brought.
    Read(Result<(Vec<Here>, usize)>),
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

/// A picture on a page of the library, wherever whoever made that has it.
pub fn picture(url: String) -> Pending<Option<Vec<u8>>> {
    Box::pin(async move {
        let file = fetch::public(&url, LARGEST_PICTURE).await?.1;
        Ok(Some(if is_drawing(&file) { crate::listing::drawn(&file)? } else { file }))
    })
}

/// Badges are SVGs, whatever their address ends with.
fn is_drawing(file: &[u8]) -> bool {
    let start = String::from_utf8_lossy(&file[..file.len().min(1024)]).trim_start_matches('\u{feff}').trim_start().to_lowercase();
    start.starts_with('<') && start.contains("<svg")
}

fn name_of(own: &Here, known: Option<&Entry>) -> String {
    let named = known.map(|known| known.offer.name.clone()).filter(|name| !name.is_empty());
    let labelled = own.label.as_ref().ok().map(|label| label.name.clone()).filter(|name| !name.is_empty() && !own.kind.linked);
    let whole = if own.kind.linked { String::new() } else { own.file.strip_suffix(&format!(".{}", own.kind.ending)).unwrap_or(&own.file).into() };
    named.or(labelled).unwrap_or(whole)
}

/// Gets these files into `hidden`.
async fn download(all: Vec<Download>, hidden: &Path, to: impl Fn(&AddonKind) -> PathBuf) -> Result<Vec<New>> {
    fs::create_dir_all(hidden)?;
    let mut files = Vec::new();
    for own in all {
        let at = hidden.join(new_name());
        fetch::file(&own.url, &at, &own.check, |_| {}).await?;
        files.push(New { to: to(own.kind), kind: own.kind, file: own.file, project: own.project, at });
    }
    Ok(files)
}

pub fn is_one(kind: &AddonKind, file: &str) -> bool {
    !kind.linked && file.to_lowercase().ends_with(&format!(".{}", kind.ending))
}

fn sum_of(path: &Path) -> Result<String> {
    if path.is_dir() { Ok(String::new()) } else { fetch::sha512(path).with_context(|| path.display().to_string()) }
}

/// All that's in the folders, and how many files its modpack brought. Those that were read before aren't again.
fn read(addons: &dyn Addons, packs: Option<&dyn Packs>, saved: &Saved, folder: &Path, world: &str, before: &[Here]) -> Result<(Vec<Here>, usize)> {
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
            let label = addons.label(kind, software, &path).map_err(|error| format!("{error:#}"));
            // Add-ons have folders for their settings here too
            if about.is_dir() && label.as_ref().map_or(true, |own| own.stranger) {
                continue;
            }
            all.push(Here { kind, sum: sum_of(&path)?, label, file, size, changed, packed });
        }
    }
    Ok((all, brought.len()))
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
    pub(super) fn addons(&self) -> Result<&'static dyn Addons> {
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
            Errand::Again => {
                if self.shelf.unsure.is_some() {
                    self.shelf.asked = None;
                }
                self.shelf.finds.retain(|_, own| !matches!(own.found, Some(Err(_))));
                self.changed_addons();
                Ok(true)
            }
            Errand::Remove { kind, files } => {
                let kind = self.kind(addons, &kind)?;
                // One that's gone already is gone
                if kind.linked {
                    self.set_for_next(addons.linked(None))?;
                } else {
                    let folder = addons.folder(kind, &self.facts.world);
                    let of = |own: &&Here| own.kind == kind && files.contains(&own.file);
                    let paths: Vec<PathBuf> = self.shelf.here.iter().filter(of).map(|own| folder.join(&own.file)).collect();
                    if !paths.is_empty() {
                        world_files::throw_away(&self.folder, &paths).map_err(|error| self.locked(error))?;
                    }
                    self.shelf.here.retain(|own| !of(&own));
                }
                self.changed_addons();
                Ok(true)
            }
            Errand::RemoveAll => {
                let mut all = Vec::new();
                for kind in addons.mods() {
                    let place = addons.folder(kind, "");
                    let entries = match fs::read_dir(self.folder.join(&place)) {
                        Err(error) if error.kind() == ErrorKind::NotFound => continue,
                        entries => entries.with_context(|| place.display().to_string())?,
                    };
                    for entry in entries {
                        let name = entry?.file_name();
                        all.extend(name.to_str().filter(|file| is_one(kind, file)).map(|file| place.join(file)));
                    }
                }
                world_files::throw_away(&self.folder, &all).map_err(|error| self.locked(error))?;
                self.shelf.here.retain(|own| !addons.mods().contains(&own.kind));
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
                        // The one that's wanted, and then what it needs
                        let file = all.first().map(|own| own.file.clone());
                        Ok(Arrived::Files(download(all, &hidden, to).await?, file.into()))
                    };
                    let went = went.await;
                    Shelved::Came { ticket, hidden, going, went }
                });
                Ok(false)
            }
            Errand::Update(kind) => {
                let kind = self.kind(addons, &kind)?;
                let (packs, saved, folder, place) =
                    (self.runs().and_then(|runs| runs.packs()), self.saved.clone(), self.folder.clone(), self.facts.world.clone());
                let (fits, before, endpoints) = (self.fits(), self.shelf.here.clone(), panel.endpoints().clone());
                self.shelves(async move {
                    let went = async {
                        let (mut here, _) = spawn_blocking(move || read(addons, packs, &saved, &folder, &place, &before)).await??;
                        here.retain(|own| own.kind == kind);
                        here.sort_by_cached_key(|own| own.file.to_lowercase());
                        let sums = here.iter().map(|own| (own.kind, own.sum.clone())).collect::<Vec<_>>();
                        let known = if sums.is_empty() { BTreeMap::new() } else { addons.known(fits.clone(), sums, endpoints.clone()).await? };
                        let mut has: HashSet<String> = here.iter().filter_map(|own| known.get(&own.sum)).map(|own| own.offer.project.clone()).collect();
                        let (mut said, mut files) = (Updated { all: here.len(), ..Default::default() }, Vec::new());
                        for own in &here {
                            let name = name_of(own, known.get(&own.sum));
                            let Some(known) = known.get(&own.sum) else {
                                said.unknown.push(name);
                                continue;
                            };
                            if let Some(versions) = &known.stranded {
                                said.stranded.push((own.file.clone(), name, versions.clone()));
                            } else if let Some(release) = known.update.clone().filter(|_| !own.packed) {
                                let wanted = vec![Wanted { kind: kind.id.into(), project: known.offer.project.clone(), release }];
                                let getting = async {
                                    download(addons.get(fits.clone(), wanted, has.clone(), endpoints.clone(), lang.clone()).await?, &hidden, &to).await
                                };
                                match getting.await {
                                    Ok(new) => {
                                        has.extend(new.iter().map(|own| own.project.clone()));
                                        files.extend(new);
                                        said.done += 1;
                                    }
                                    Err(error) => said.failed.push((name, explain(&error, &lang))),
                                }
                            }
                        }
                        Ok(Arrived::Files(files, serde_json::to_value(said)?))
                    };
                    let went = went.await;
                    Shelved::Came { ticket, hidden, going: Vec::new(), went }
                });
                Ok(false)
            }
            Errand::Crossplay(on) => {
                let own = self.crossplay().with_context(|| self.word("crossplay.none", &[("software", &self.facts.software)]))?;
                self.shelf.let_in += 1;
                let lacks = if on { self.lacks(own)? } else { Vec::new() };
                if lacks.is_empty() {
                    if on {
                        self.let_in(own)?
                    } else {
                        self.shut_out(own)?
                    }
                    self.changed_addons();
                    return Ok(true);
                }
                let (packs, saved, folder, place) =
                    (self.runs().and_then(|runs| runs.packs()), self.saved.clone(), self.folder.clone(), self.facts.world.clone());
                let (fits, before, endpoints, number) = (self.fits(), self.shelf.here.clone(), panel.endpoints().clone(), self.shelf.let_in);
                let kind = self.kind_of_parts(addons)?;
                self.shelves(async move {
                    let went = async {
                        let (here, _) = spawn_blocking(move || read(addons, packs, &saved, &folder, &place, &before)).await??;
                        // What those need may be here already
                        let sums = here.iter().filter(|own| own.kind == kind).map(|own| (own.kind, own.sum.clone())).collect::<Vec<_>>();
                        let known = if sums.is_empty() { BTreeMap::new() } else { addons.known(fits.clone(), sums, endpoints.clone()).await? };
                        let has = known.into_values().map(|own| own.offer.project).collect();
                        Ok(Arrived::Crossplay(download(own.get(fits, lacks, has, endpoints, lang).await?, &hidden, to).await?, number))
                    };
                    let went = went.await;
                    Shelved::Came { ticket, hidden, going: Vec::new(), went }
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
            Errand::Add { kind, given } => {
                let (kind, kinds) = (self.kind(addons, &kind)?, addons.kinds(self.saved.text("software")));
                let all = given.files();
                ensure!(all.len() <= MOST, "too many files");
                // A folder is one of them, with all that's in it
                let (mut files, mut places): (Vec<New>, _) = (Vec::new(), Vec::new());
                for (place, own) in all.iter().enumerate() {
                    let (file, inside) = own.path.split_once('/').map_or((own.path.as_str(), None), |(file, inside)| (file, Some(inside)));
                    let is_plain = !file.starts_with('.') && !own.path.contains(['\\', ':', '\0']);
                    let is_inside = |path: &str| Path::new(path).components().all(|part| matches!(part, Component::Normal(_)));
                    let fits = is_plain && inside.map_or_else(|| is_one(kind, file), |path| kind.folders && is_inside(path));
                    ensure!(fits, self.word("addons.noFile", &[("file", &own.path)]));
                    let at = match files.iter().find(|own| own.file == file) {
                        Some(own) => own.at.clone(),
                        None => {
                            let at = hidden.join(new_name());
                            files.push(New { to: to(kind), kind, file: file.into(), project: String::new(), at: at.clone() });
                            at
                        }
                    };
                    places.push((place, inside.map_or(at.clone(), |path| at.join(path))));
                }
                let offered = Upload { name: String::new(), given, here: panel.own().id.clone(), lang: lang.clone() };
                let (fetcher, software) = (panel.fetcher(), self.saved.text("software").to_string());
                self.shelves(async move {
                    let went = async {
                        fs::create_dir_all(&hidden)?;
                        world_files::has_room(&hidden, all.iter().map(|file| file.size).sum(), &lang)?;
                        world_files::fetch(&fetcher, &offered, places, &(Arc::new(|_, _| {}) as world_files::Going)).await?;
                        spawn_blocking(move || {
                            for own in &files {
                                let say = |words: &str| WORDS.get(&lang, words, &[("file", &own.file)]);
                                let label = addons.label(own.kind, &software, &own.at).ok().with_context(|| say("addons.damagedFile"))?;
                                let is = |kind: &&&AddonKind| kind.linked && addons.label(kind, &software, &own.at).is_ok_and(|label| !label.stranger);
                                if let Some(kind) = kinds.iter().find(is).filter(|_| label.stranger) {
                                    bail!(say(&format!("addons.needsLink.{}", kind.id)));
                                }
                                ensure!(!label.stranger, say("addons.stranger"));
                            }
                            let names: Vec<_> = files.iter().map(|own| own.file.clone()).collect();
                            Ok(Arrived::Files(files, serde_json::to_value(names)?))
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
    pub(super) fn locked(&self, error: Error) -> Error {
        let is_locked = cfg!(windows) && !self.is_offline() && error.downcast_ref::<std::io::Error>().is_some();
        if is_locked { error.context(self.word("worlds.stopFirst", &[])) } else { error }
    }

    fn changed_addons(&mut self) {
        self.shelf.stale();
        self.known.news = true;
    }

    /// Whatever it has of the same add-ons goes.
    fn take_in(&mut self, new: Arrived, hidden: &Path) -> Result<Value> {
        if self.backing().is_some() || self.is_busy() {
            bail!(self.word("backups.busy", &[]));
        }
        let addons = self.addons()?;
        let (new, said) = &match new {
            Arrived::Files(new, said) => (new, said),
            Arrived::Crossplay(_, number) if number != self.shelf.let_in => return Ok(Value::Null),
            Arrived::Crossplay(new, _) => {
                self.let_in(self.crossplay().context("it's other software by now")?)?;
                (new, Value::Null)
            }
            Arrived::Link(link) => return self.set_for_next(addons.linked(Some(link))).map(|()| Value::Null),
        };
        let software = self.saved.text("software");
        let mut olds = Vec::new();
        for own in new {
            let id = addons.label(own.kind, software, &own.at).map(|label| label.id).unwrap_or_default();
            let same = |old: &&Here| {
                let project = self.shelf.known.get(&old.sum).map(|known| &known.offer.project);
                let named = !id.is_empty() && old.label.as_ref().is_ok_and(|label| label.id == id);
                old.kind == own.kind && (named || !own.project.is_empty() && project == Some(&own.project))
            };
            let is_there = |path: &PathBuf| path.symlink_metadata().is_ok();
            olds.extend(self.shelf.here.iter().filter(same).map(|old| own.to.join(&old.file)).filter(is_there));
        }
        put(new, &olds, hidden).map_err(|error| self.locked(error))?;
        Ok(said.clone())
    }

    pub(super) fn shelved(&mut self, shelved: Shelved) {
        self.known.news = true;
        let shelf = &mut self.shelf;
        match shelved {
            Shelved::Read(went) => {
                shelf.reading = false;
                shelf.read = (!std::mem::take(&mut shelf.outdated)).then(Instant::now);
                match went {
                    Ok((here, packed)) => (shelf.here, shelf.packed, shelf.trouble, shelf.known_here) = (here, packed, None, true),
                    Err(error) => shelf.trouble = Some(format!("{error:#}")),
                }
            }
            Shelved::Known(sums, fits, went) => {
                (shelf.asking, shelf.asked) = (false, Some((Instant::now(), sums, fits)));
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
                    self.changed_addons();
                }
                self.answers.push((ticket, went.map_err(|error| explain(&error, &self.lang))));
            }
        }
    }

    /// What its players get from a link.
    fn linked(&self, addons: &dyn Addons) -> Result<Option<Here>> {
        let Some(kind) = addons.kinds(self.saved.text("software")).into_iter().find(|kind| kind.linked) else { return Ok(None) };
        let options = self.options(self.runs().context("no such game")?)?;
        let here = |Link { url, sum }| Here { kind, file: url, size: 0, changed: None, sum, label: Ok(Label::default()), packed: false };
        Ok(addons.link(&options).map(here))
    }

    /// Someone looks at them, or at the library. Returns when to do so again.
    pub fn watch_addons(&mut self, panel: &Panel, looks: &[&Look]) -> Option<Duration> {
        self.shelf.finds.retain(|look, _| looks.contains(&look));
        let addons = self.addons().ok().filter(|_| !looks.is_empty())?;
        for look in looks {
            if !matches!(look, Look::Addons { .. } | Look::Crossplay { .. }) && !self.shelf.finds.contains_key(*look) {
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
                    Shelved::Read(went.map_err(Error::from).flatten().and_then(|(here, packed)| Ok((here.into_iter().chain(linked?).collect(), packed))))
                });
                return None;
            }
        };
        if looks.iter().all(|look| matches!(look, Look::Crossplay { .. })) {
            // The library isn't needed for that
            return Some(next);
        }
        let mut files: Vec<(&'static AddonKind, String)> =
            self.shelf.here.iter().filter(|own| !own.sum.is_empty()).map(|own| (own.kind, own.sum.clone())).collect();
        files.sort_by(|(_, a), (_, b)| a.cmp(b));
        let (sums, fits): (Vec<String>, _) = (files.iter().map(|(_, sum)| sum.clone()).collect(), self.fits());
        let good = if self.shelf.unsure.is_some() { TROUBLE } else { FRESH };
        let is_known = self.shelf.asked.as_ref().is_some_and(|(at, of, by)| at.elapsed() < good && (of, by) == (&sums, &fits));
        if !is_known && !self.shelf.asking {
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
            Look::Library { kind, typed, .. } => self.kind(addons, &kind).map(|kind| -> Pending<Hit> {
                Box::pin(async move {
                    if !typed.is_empty() {
                        sleep(TYPING).await;
                    }
                    Ok(Hit::Library(addons.find(fits, kind, typed, endpoints).await?))
                })
            }),
            Look::Project { kind, project, lang, .. } => self.kind(addons, &kind).map(|kind| -> Pending<Hit> {
                let about = addons.about(fits, kind, project, endpoints, lang);
                Box::pin(async move { Ok(Hit::Project(Box::new(about.await?))) })
            }),
            Look::Plan { wanted, lang, .. } => {
                let mut has = self.projects();
                // What it needs is needed for a newer one too
                has.retain(|own| wanted.iter().all(|wanted| wanted.project != *own));
                let plan = addons.plan(fits, wanted, has, endpoints, lang);
                Ok(Box::pin(async move { Ok(Hit::Plan(plan.await?)) }))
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

    fn hits(&self) -> impl Iterator<Item = &Hit> {
        self.shelf.finds.values().filter_map(|own| own.found.as_ref()?.as_ref().ok())
    }

    fn offers(&self) -> impl Iterator<Item = &Offer> {
        let found = self.hits().flat_map(|hit| match hit {
            Hit::Library(all) => &all[..],
            Hit::Project(own) => std::slice::from_ref(&own.offer),
            Hit::Plan(_) => &[],
        });
        self.shelf.known.values().map(|own| &own.offer).chain(found)
    }

    /// Where the pictures are of all that's looked at.
    pub fn icons(&self) -> impl Iterator<Item = &str> {
        self.offers().map(|own| own.icon.as_str()).filter(|own| !own.is_empty())
    }

    /// Those on the pages of the library that are looked at.
    pub fn pictures(&self) -> impl Iterator<Item = &str> {
        let projects = self.hits().filter_map(|hit| if let Hit::Project(own) = hit { Some(own) } else { None });
        projects.flat_map(|own| own.pictures.keys().map(String::as_str))
    }

    pub(super) fn seen_addons(&self, look: &Look, picture: impl Fn(&str) -> String) -> Option<Seen> {
        let shelf = &self.shelf;
        let drawn = |own: &Offer| Offer { icon: picture(&own.icon), ..own.clone() };
        if let Look::Addons { lang, .. } = look {
            if shelf.waits().is_some() {
                return None;
            }
            let addon = |own: &Here| {
                let known = shelf.known.get(&own.sum).map(|known| Entry { offer: drawn(&known.offer), ..known.clone() });
                let labelled = own.label.as_ref().map(|label| label.version.clone()).unwrap_or_default();
                Addon {
                    kind: own.kind.id.into(),
                    file: own.file.clone(),
                    name: name_of(own, known.as_ref()),
                    version: known.as_ref().map_or(labelled, |known| known.version.clone()),
                    folder: !own.kind.linked && own.sum.is_empty(),
                    damaged: own.label.as_ref().err().cloned(),
                    sure: !own.sum.is_empty(),
                    known,
                }
            };
            let mut all: Vec<Addon> = shelf.here.iter().map(addon).collect();
            all.sort_by_cached_key(|own| own.name.to_lowercase());
            let unsure = shelf.unsure.as_ref().map(|error| explain(error, lang));
            let worlds = self.runs().and_then(|runs| runs.worlds());
            let made = worlds.is_some_and(|own| own.names(&self.folder).is_ok_and(|all| all.contains(&self.facts.world)));
            return Some(Seen::Addons(Shown { all, trouble: shelf.trouble.clone(), unsure, made, packed: shelf.packed }));
        }
        let (Look::Library { lang, .. } | Look::Project { lang, .. } | Look::Plan { lang, .. }) = look else { return None };
        Some(match shelf.finds.get(look)?.found.as_ref()? {
            Ok(Hit::Library(all)) => Seen::Library { all: all.iter().map(drawn).collect(), trouble: None },
            Ok(Hit::Project(own)) => {
                let pictures = own.pictures.keys().map(|address| (address.clone(), picture(address))).collect();
                Seen::Project(Ok(Box::new(Project { offer: drawn(&own.offer), pictures, ..(**own).clone() })))
            }
            Ok(Hit::Plan(own)) => Seen::Plan(Ok(own.clone())),
            Err(error) => match look {
                Look::Library { .. } => Seen::Library { all: Vec::new(), trouble: Some(explain(error, lang)) },
                Look::Plan { .. } => Seen::Plan(Err(explain(error, lang))),
                _ => Seen::Project(Err(explain(error, lang))),
            },
        })
    }
}
