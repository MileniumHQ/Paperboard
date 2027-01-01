//! Players of another edition of the game: whether the add-ons that let them in are here, and how those are set.
use super::{addons::is_one, *};
use crate::{
    games::{AddonKind, Addons, Crossplay},
    words::{self, Naming, Seen},
    world_files,
};

/// The parts that are here, each with its file.
type Parts = Vec<(&'static str, PathBuf)>;

/// Those of its parts that are in this folder of a server's.
fn parts(own: &dyn Crossplay, addons: &dyn Addons, kind: &AddonKind, software: &str, server: &Path, place: &Path) -> Result<Parts> {
    let entries = match fs::read_dir(server.join(place)) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries.with_context(|| place.display().to_string())?,
    };
    let mut all = Vec::new();
    for entry in entries {
        let entry = entry?;
        let Some(file) = entry.file_name().to_str().filter(|file| is_one(kind, file)).map(|file| place.join(file)) else { continue };
        // quiet: one that can't be read is none of these, and is shown as such among the add-ons
        let Ok(label) = addons.label(kind, software, &entry.path()) else { continue };
        all.extend(own.parts().iter().find(|id| **id == label.id).map(|id| (*id, file)));
    }
    Ok(all)
}

impl Server {
    pub(super) fn crossplay(&self) -> Option<&'static dyn Crossplay> {
        self.runs().filter(|_| self.saved.is_set_up())?.crossplay(self.saved.text("software"), self.saved.text("version"))
    }

    /// The add-ons that it's made of are of this kind.
    pub(super) fn kind_of_parts(&self, addons: &dyn Addons) -> Result<&'static AddonKind> {
        addons.kinds(self.saved.text("software"), self.saved.text("version")).into_iter().next().context("it takes no add-ons")
    }

    fn parts(&self, own: &dyn Crossplay) -> Result<Parts> {
        let addons = self.addons()?;
        let kind = self.kind_of_parts(addons)?;
        parts(own, addons, kind, self.saved.text("software"), &self.folder, &addons.folder(kind, &self.facts.world))
    }

    /// What finds out how the names of those players are made here. There's `None` when they aren't let in.
    pub(super) fn naming(&self) -> impl FnOnce() -> Result<Option<Naming>> + Send + use<> {
        let own = self.crossplay().and_then(|own| Some((own, self.addons().ok()?)));
        let own = own.and_then(|(own, addons)| {
            let kind = self.kind_of_parts(addons).ok()?;
            Some((own, addons, kind, addons.folder(kind, &self.facts.world)))
        });
        let (software, server) = (self.saved.text("software").to_string(), self.folder.clone());
        move || {
            let Some((own, addons, kind, place)) = own else { return Ok(None) };
            let here = parts(own, addons, kind, &software, &server, &place)?;
            let is_here = here.iter().any(|(id, _)| Some(id) == own.parts().last());
            is_here.then(|| own.naming(&server)).transpose()
        }
    }

    pub(super) fn lacks(&self, own: &dyn Crossplay) -> Result<Vec<&'static str>> {
        let here = self.parts(own)?;
        Ok(own.parts().iter().copied().filter(|id| here.iter().all(|(own, _)| own != id)).collect())
    }

    /// Sets up everything for them to join, but for what `lacks`.
    pub(super) fn let_in(&mut self, own: &dyn Crossplay) -> Result<()> {
        let options = own.prepare(&self.folder, &self.lang)?;
        self.set_for_next(options)
    }

    /// Takes away what lets them in. How that was set stays.
    pub(super) fn shut_out(&mut self, own: &dyn Crossplay) -> Result<()> {
        let files: Vec<PathBuf> = self.parts(own)?.into_iter().map(|(_, file)| file).collect();
        if !files.is_empty() {
            world_files::throw_away(&self.folder, &files).map_err(|error| self.locked(error))?;
        }
        Ok(())
    }

    /// What it's about to listen on for them. `taken` are the ports of others that may not have opened them yet.
    pub(super) fn listens(&self, taken: &HashSet<u16>) -> Result<Vec<u16>> {
        let Some(own) = self.crossplay() else { return Ok(Vec::new()) };
        if self.lacks(own)?.contains(&own.parts()[0]) {
            return Ok(Vec::new());
        }
        let all = own.listens(&self.folder, &self.lang)?;
        for own in &all {
            if taken.contains(&own.port) || !is_free(own.port, udp) || own.tcp && !is_free(own.port, tcp) {
                bail!(self.word("crossplay.taken", &[("label", &own.name), ("port", &own.port)]));
            }
        }
        Ok(all.iter().map(|own| own.port).collect())
    }

    /// Someone looks at it. Returns when to do so again.
    pub fn watch_crossplay(&mut self) -> Option<Duration> {
        let (next, news) = self.crossing.watch(self.crossplay()?.files(), &self.folder, &self.facts.world);
        self.known.news |= news;
        Some(next)
    }

    pub(super) fn seen_crossplay(&self) -> Option<Seen> {
        let own = self.crossplay()?;
        let has = self.shelf.labelled(self.kind_of_parts(self.addons().ok()?).ok()?)?;
        let here = own.parts().iter().filter(|id| has.contains(*id)).count();
        let on = here == own.parts().len();
        Some(Seen::Crossplay(words::Crossplay { on, half: here > 0 && !on, files: self.crossing.all.clone(), trouble: self.shelf.trouble(&self.lang) }))
    }
}
