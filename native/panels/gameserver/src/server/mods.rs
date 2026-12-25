//! What a server loads beside its game: whether it does, and the plugins of that.
use super::*;
use crate::{
    games::Mods,
    list::new_name,
    words::{Modding, Plugin, Seen},
    world_files,
};

/// How often its files are looked at again.
const AGAIN: Duration = Duration::from_secs(3);
/// How long a server may take to load one.
const ANSWER: Duration = Duration::from_secs(15);

#[derive(Default)]
pub struct Rack {
    here: bool,
    all: Vec<Plugin>,
    trouble: Option<String>,
    read: Option<Instant>,
    /// Something is on its way.
    busy: bool,
    loading: Vec<Loading>,
}

/// A running server loads these. Then that's `done`.
struct Loading {
    ticket: u64,
    files: Vec<String>,
    done: Value,
}

impl Rack {
    pub fn stale(&mut self) {
        self.read = None;
    }

    pub(super) fn over(&mut self) -> impl Iterator<Item = u64> {
        self.loading.drain(..).map(|own| own.ticket)
    }
}

impl Server {
    fn mods(&self) -> Option<&'static dyn Mods> {
        self.runs().filter(|_| self.saved.is_set_up())?.mods()
    }

    fn of_mods(&self, words: &str, values: &[(&str, &dyn Display)]) -> String {
        games::words(&self.lang, "mods", &self.saved.game, words, values).unwrap_or_else(|| words.into())
    }

    /// Someone looks at them. Returns when to do so again.
    pub fn watch_mods(&mut self) -> Option<Duration> {
        let mods = self.mods()?;
        if let Some(ago) = self.rack.read.map(|at| at.elapsed()).filter(|ago| *ago < AGAIN) {
            return Some(AGAIN - ago);
        }
        let own = &mut self.rack;
        let (all, trouble) = match mods.plugins(&self.folder) {
            Ok(all) => (all, None),
            Err(error) => (std::mem::take(&mut own.all), Some(format!("{error:#}"))),
        };
        let here = mods.is_here(&self.folder);
        self.known.news |= own.read.is_none() || (here, &all, &trouble) != (own.here, &own.all, &own.trouble);
        (own.here, own.all, own.trouble, own.read) = (here, all, trouble, Some(Instant::now()));
        Some(AGAIN)
    }

    pub(super) fn seen_mods(&self) -> Option<Seen> {
        let own = &self.rack;
        own.read.map(|_| Seen::Mods { here: own.here, all: own.all.clone(), trouble: own.trouble.clone() })
    }

    /// Returns whether that's done by now. If it isn't, `answers` has this ticket once it is.
    pub fn modify(&mut self, panel: &mut Panel, modding: Modding, ticket: u64) -> Result<bool> {
        let mods = self.mods().context("it loads nothing beside its game")?;
        ensure!(!self.is_busy() && !self.is_held(), self.word("backups.busy", &[]));
        ensure!(!self.rack.busy, self.of_mods("changeInProgress", &[]));
        self.rack.stale();
        let (folder, lang) = (self.folder.clone(), self.lang.clone());
        match modding {
            Modding::Switch(true) if !mods.is_here(&folder) => {
                let packages = panel.packages();
                self.brings(ticket, async move {
                    let mut all = Vec::new();
                    for own in mods.packages() {
                        all.push(packages.get(own, &lang, |_| {}).await.map_err(Error::msg)?);
                    }
                    spawn_blocking(move || mods.install(&folder, &all, &lang)).await??;
                    Ok(None)
                });
                Ok(false)
            }
            Modding::Switch(on) => self.switch(panel, mods, on).map(|()| true),
            Modding::Turn { file, on } => {
                let is_new = mods.turn(&folder, &file, on, &lang)?;
                if is_new && on {
                    return Ok(!self.loads(mods, vec![file], ticket, Value::Null));
                }
                if is_new {
                    self.unload(mods, &file);
                }
                Ok(true)
            }
            Modding::Remove(file) => {
                mods.remove(&folder, &file, &lang)?;
                self.unload(mods, &file);
                Ok(true)
            }
            Modding::Add(given) => {
                ensure!(mods.is_on(&self.facts), self.of_mods("turnOnBeforeAdding", &[]));
                let all = given.files();
                ensure!(!all.is_empty(), self.of_mods("nothingUploaded", &[]));
                let hidden = world_files::folder_of(&self.saved.id).join(new_name());
                let mut new = BTreeMap::new();
                for own in &all {
                    mods.accepts(&own.path, &lang)?;
                    new.insert(own.path.clone(), hidden.join(new_name()));
                }
                let places = all.iter().enumerate().map(|(place, own)| (place, new[&own.path].clone())).collect();
                let (fetcher, offered) = (panel.fetcher(), Upload { name: String::new(), given, here: panel.own().id.clone(), lang: lang.clone() });
                self.brings(ticket, async move {
                    let went = async {
                        fs::create_dir_all(&hidden)?;
                        world_files::has_room(&hidden, all.iter().map(|file| file.size).sum(), &lang)?;
                        world_files::fetch(&fetcher, &offered, places, &(Arc::new(|_, _| {}) as world_files::Going)).await?;
                        spawn_blocking(move || mods.add(&folder, &new, &lang).map(|()| Some(new.into_keys().collect()))).await?
                    };
                    let went = went.await;
                    if let Err(error) = fs::remove_dir_all(&hidden) {
                        eprintln!("{} is left over: {error}", hidden.display());
                    }
                    went
                });
                Ok(false)
            }
        }
    }

    fn brings(&mut self, ticket: u64, work: impl Future<Output = Result<Option<Vec<String>>>> + Send + 'static) {
        self.rack.busy = true;
        self.hear_of(async move { What::Mods(ticket, work.await) });
    }

    /// All of it is here, or these plugins are.
    pub(super) fn brought(&mut self, panel: &mut Panel, ticket: u64, went: Result<Option<Vec<String>>>) {
        self.rack.busy = false;
        self.rack.stale();
        let Some(mods) = self.mods() else { return };
        let went = went.and_then(|new| {
            let Some(new) = new else { return self.switch(panel, mods, true).map(|()| Some(Value::Null)) };
            // One of the same name may run
            new.iter().for_each(|file| self.unload(mods, file));
            let on = mods.plugins(&self.folder)?.into_iter().filter(|own| own.on && new.contains(&own.file)).map(|own| own.file).collect();
            let done = Value::from(new);
            Ok((!self.loads(mods, on, ticket, done.clone())).then_some(done))
        });
        self.answers.extend(went.transpose().map(|went| (ticket, went.map_err(|error| explain(&error, &self.lang)))));
    }

    /// A running server keeps what it started with.
    fn switch(&mut self, panel: &mut Panel, mods: &dyn Mods, on: bool) -> Result<()> {
        self.saved.settings.insert(mods.setting().into(), on.into());
        self.look(panel);
        if self.is_offline() { mods.place(&self.its()) } else { Ok(()) }
    }

    fn has_loaded(&self, mods: &dyn Mods) -> bool {
        self.live.status == Status::Online && mods.runs(&self.live)
    }

    fn unload(&mut self, mods: &dyn Mods, file: &str) {
        if self.has_loaded(mods) {
            self.say_to_it(&mods.command(file, false));
        }
    }

    /// Has a running server load these. Returns whether there's an answer to wait for.
    fn loads(&mut self, mods: &dyn Mods, files: Vec<String>, ticket: u64, done: Value) -> bool {
        if files.is_empty() || !self.has_loaded(mods) {
            return false;
        }
        files.iter().for_each(|file| self.say_to_it(&mods.command(file, true)));
        self.rack.loading.push(Loading { ticket, files, done });
        self.later(ANSWER, What::Unloaded(ticket));
        true
    }

    /// Whether a line says that one was loaded, or why not.
    pub(super) fn loaded(&mut self, line: &str) {
        let Some(mods) = self.mods() else { return };
        let answers = |own: &Loading| own.files.iter().enumerate().find_map(|(which, file)| Some((which, mods.answer(file, line)?)));
        let found = self.rack.loading.iter().enumerate().find_map(|(place, own)| Some((place, answers(own)?)));
        let Some((place, (which, went))) = found else { return };
        let own = &mut self.rack.loading[place];
        let file = own.files.remove(which);
        if went.is_ok() && !own.files.is_empty() {
            return;
        }
        let own = self.rack.loading.remove(place);
        let went = went.map(|()| own.done).map_err(|why| self.of_mods("loadFailed", &[("file", &file), ("reply", &why)]));
        self.answers.push((own.ticket, went));
    }

    pub(super) fn not_loaded(&mut self, ticket: u64) {
        if self.rack.loading.extract_if(.., |own| own.ticket == ticket).count() > 0 {
            self.answers.push((ticket, Err(self.word("players.noAnswer", &[]))));
        }
    }
}
