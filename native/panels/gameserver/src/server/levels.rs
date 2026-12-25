//! The maps that a server can play, while someone looks at them.
use super::*;
use crate::{
    games::{Cycles, Endpoints, Levels, Stock},
    words::{Pictured, Seen, Shop, Staging},
};

/// How often its files are looked at again.
const AGAIN: Duration = Duration::from_secs(10);

/// Those that someone looks for among what players made. It ends when nobody does.
struct Finding {
    _work: JoinSet<()>,
    found: Option<Result<Shop, String>>,
}

#[derive(Default)]
pub struct Stage {
    stock: Stock,
    /// What people call them, where someone else knows that.
    titles: BTreeMap<String, String>,
    trouble: Option<String>,
    /// They were read at all.
    known: bool,
    read: Option<Instant>,
    reading: bool,
    /// Something changed since that began.
    outdated: bool,
    pictures: Pictured,
    finds: HashMap<Look, Finding>,
}

impl Stage {
    pub fn stale(&mut self) {
        (self.read, self.outdated) = (None, self.reading);
    }

    pub fn is_fresh(&self) -> bool {
        self.read.is_some() && !self.reading
    }

    /// Those of which someone sees a picture. One of each way to play comes first.
    fn pictured(&self) -> Vec<&Level> {
        let cycle = self.stock.cycle.as_ref().map(|own| own.maps.as_slice()).unwrap_or_default();
        let is_seen = |own: &&Level| match self.pictures {
            Pictured::Nothing => false,
            Pictured::Cycle => !own.web.is_empty() || cycle.contains(&own.name),
            Pictured::All => true,
        };
        let mut many = HashMap::<&str, usize>::new();
        let mut all: Vec<(usize, &Level)> = Vec::new();
        for own in self.stock.all.iter().filter(is_seen) {
            let which = many.entry(&own.mode).or_default();
            all.push((*which, own));
            *which += 1;
        }
        all.sort_by_key(|(which, _)| *which);
        all.into_iter().map(|(_, own)| own).chain(self.finds.values().filter_map(|own| own.found.as_ref()?.as_ref().ok()).flat_map(|own| &own.all)).collect()
    }
}

/// What the picture of one is called among those of all servers.
fn key(server: &str, own: &Level) -> String {
    if own.web.is_empty() { format!("level {server} {}", own.name) } else { own.web.clone() }
}

impl Server {
    fn levels(&self) -> Option<&'static dyn Levels> {
        self.runs().filter(|_| self.saved.is_set_up())?.levels()
    }

    fn cycles(&self) -> Result<&'static dyn Cycles> {
        self.levels().and_then(|own| own.cycles()).context("it goes through no maps")
    }

    /// What's needed for those who look at these. Returns when to do so again.
    pub fn watch_levels(&mut self, looks: &[&Look], endpoints: &Endpoints) -> Option<Duration> {
        self.stage.finds.retain(|look, _| looks.contains(&look));
        for look in looks {
            if let Look::Shop { typed, lang, .. } = look
                && !self.stage.finds.contains_key(*look)
                && let Ok(cycles) = self.cycles()
            {
                let (found, look, lang) = (cycles.find(typed.clone(), endpoints), (*look).clone(), lang.clone());
                let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
                let mut work = JoinSet::new();
                let of = look.clone();
                work.spawn(async move {
                    let went = found.await.map_err(|error| explain(&error, &lang));
                    // quiet: fails only when this program is ending
                    let _ = news.send(News { server, run, what: What::Shop(of, went) }).await;
                });
                self.stage.finds.insert(look, Finding { _work: work, found: None });
            }
        }
        let pictures = looks.iter().filter_map(|look| if let Look::Levels { pictures, .. } = look { Some(*pictures) } else { None }).max();
        let more = pictures.unwrap_or_default() > self.stage.pictures;
        self.stage.pictures = pictures.unwrap_or_default();
        // Those are wanted now, and it's shown that they're on their way
        self.known.news |= more;
        let levels = pictures.and_then(|_| self.levels())?;
        if self.stage.reading {
            return None;
        }
        if let Some(ago) = self.stage.read.map(|at| at.elapsed()).filter(|ago| *ago < AGAIN) {
            return Some(AGAIN - ago);
        }
        (self.stage.reading, self.stage.outdated) = (true, false);
        let titles = self.stage.titles.is_empty().then(|| levels.titles(endpoints)).flatten();
        let (saved, folder, secrets, lang) = (self.saved.clone(), self.folder.clone(), self.secrets.clone(), self.lang.clone());
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        tokio::spawn(async move {
            let tell = |what| news.send(News { server: server.clone(), run, what });
            let read = move || levels.read(&Its { saved: &saved, folder: &folder, secrets: &secrets, lang: &lang });
            let went = spawn_blocking(read).await.map_err(Error::from).flatten();
            // quiet: fails only when this program is ending
            let _ = tell(What::Levels(went)).await;
            // quiet: their pictures come from there too, and say what's wrong
            if let Some(Ok(titles)) = async { Some(titles?.await) }.await {
                // quiet: fails only when this program is ending
                let _ = tell(What::Titled(titles)).await;
            }
        });
        None
    }

    pub(super) fn staged(&mut self, went: Result<Stock>) {
        let own = &mut self.stage;
        let (stock, trouble) = match went {
            Ok(stock) => (stock, None),
            Err(error) => (std::mem::take(&mut own.stock), Some(format!("{error:#}"))),
        };
        self.known.news |= !own.known || (&stock, &trouble) != (&own.stock, &own.trouble);
        own.read = (!own.outdated).then(Instant::now);
        (own.stock, own.trouble, own.known, own.reading, own.outdated) = (stock, trouble, true, false, false);
    }

    pub(super) fn titled(&mut self, titles: BTreeMap<String, String>) {
        self.known.news |= self.stage.titles != titles;
        self.stage.titles = titles;
    }

    pub(super) fn found_levels(&mut self, look: &Look, went: Result<Shop, String>) {
        if let Some(own) = self.stage.finds.get_mut(look) {
            own.found = Some(went);
            self.known.news = true;
        }
    }

    /// Looks again for what couldn't be found.
    pub fn find_levels_again(&mut self) {
        self.stage.finds.retain(|_, own| !matches!(own.found, Some(Err(_))));
    }

    /// Their pictures, by what each is called, with what looks it up.
    pub fn stills(&self, endpoints: &Endpoints) -> impl Iterator<Item = (String, impl FnOnce() -> Option<Pending<Option<Vec<u8>>>>)> {
        let levels = self.levels();
        self.stage.pictured().into_iter().map(move |own| {
            let look = move || if own.web.is_empty() { levels?.picture(&self.folder, &own.name, endpoints) } else { Some(icon(own.web.clone())) };
            (key(&self.saved.id, own), look)
        })
    }

    /// What those are called.
    pub fn stills_named(&self) -> impl Iterator<Item = String> {
        self.stage.pictured().into_iter().map(|own| key(&self.saved.id, own))
    }

    pub(super) fn seen_levels(&self, images: &Images) -> Option<Seen> {
        let Stage { stock, titles, trouble, known, .. } = &self.stage;
        let all = stock.all.iter().map(|own| {
            let own = self.with_picture(own, images);
            let title = Some(&own.title).filter(|own| !own.is_empty()).or(titles.get(&own.name.to_lowercase())).cloned();
            Level { title: title.unwrap_or_default(), ..own }
        });
        known.then(|| Seen::Levels { all: all.collect(), trouble: trouble.clone(), cycle: stock.cycle.clone() })
    }

    fn with_picture(&self, own: &Level, images: &Images) -> Level {
        let key = key(&self.saved.id, own);
        Level { picture: images.of(&key), waits: images.waits(&key), lost: images.lost(&key).map(String::from), ..own.clone() }
    }

    pub(super) fn seen_shop(&self, look: &Look, images: &Images) -> Option<Seen> {
        let own = self.stage.finds.get(look)?.found.clone()?;
        Some(Seen::Shop(own.map(|own| Shop { all: own.all.iter().map(|own| self.with_picture(own, images)).collect(), ..own })))
    }

    /// Returns whether that's done by now. If it isn't, `answers` has this ticket once it is.
    pub fn arrange(&mut self, panel: &mut Panel, staging: Staging, ticket: u64) -> Result<bool> {
        let cycles = self.cycles()?;
        ensure!(!self.is_busy(), self.word("backups.busy", &[]));
        if let Staging::Add { item, .. } = &staging {
            let found = cycles.look_up(item.clone(), panel.endpoints(), &self.lang);
            self.hear_of(async move { What::Item(ticket, staging, found.await) });
            return Ok(false);
        }
        self.rearrange(panel, &staging, None)?;
        Ok(true)
    }

    fn rearrange(&mut self, panel: &mut Panel, staging: &Staging, found: Option<&Value>) -> Result<()> {
        let (cycles, before) = (self.cycles()?, self.saved.settings.clone());
        let mut new = cycles.plan(&self.its(), &self.live, staging, found)?;
        // An option is set the way that all of them are
        if let Some((option, map)) = self.levels().and_then(|own| new.remove_entry(own.option())) {
            self.set_for_next(Map::from_iter([(option, map)]))?;
        }
        let command = cycles.tells(&self.saved);
        self.saved.settings.extend(new);
        self.stage.stale();
        self.look(panel);
        if self.is_offline() || self.saved.settings == before {
            return Ok(());
        }
        if let Some(runs) = self.runs() {
            runs.rewrite(&self.its(), &self.options(runs)?)?;
        }
        // It reads the same file again by itself
        if cycles.tells(&self.saved) != command && self.live.status == Status::Online {
            self.say_to_it(&cycles.tells(&self.saved));
        }
        Ok(())
    }

    /// One that's to be added was looked up. Its title is the answer.
    pub(super) fn looked_up(&mut self, panel: &mut Panel, ticket: u64, staging: &Staging, went: Result<Value>) {
        let went = went.and_then(|own| {
            self.rearrange(panel, staging, Some(&own))?;
            Ok(own["title"].clone())
        });
        self.answers.push((ticket, went.map_err(|error| explain(&error, &self.lang))));
    }
}
