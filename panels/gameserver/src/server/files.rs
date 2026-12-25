//! The files of a server, for whoever does something about them by hand.
use std::sync::atomic::Ordering::Relaxed;

use folders::{Bring, Folder, From, Going, Kept};
use paper::{
    FilesOffered, WRITTEN_MOST,
    everywhere::offered,
    files::{Fetcher, Why},
    problem::Problem,
};
use serde_json::json;
use tokio::time::interval;

use super::*;
use crate::{
    words::{Filing, Stuff},
    world_files::has_deleted,
};

/// How often it's said how far something is.
const NEWS: Duration = Duration::from_millis(250);

impl Server {
    /// Its folder, as people see it.
    pub fn files(&self) -> Result<Arc<Folder>, Problem> {
        let data = Panel::data();
        let place = Folder::open(&self.folder, data.ancestors().nth(2).unwrap_or(&data))?.without_trash();
        let kept = self.runs().map(|runs| runs.kept(!self.is_offline())).unwrap_or_default();
        let game = games::find(&self.saved.game).map_or("", |own| own.name);
        let kept = kept.into_iter().map(|(path, hides, why)| Kept { path, hides, why: Problem::new(&WORDS, why).with("game", game) }).collect();
        let (others, folder) = (self.not_its_own(), self.folder.clone());
        let worlds = self.runs().and_then(|runs| runs.worlds());
        let is_apart = move |name: &str| others.iter().any(|own| own == name) || worlds.is_some_and(|worlds| has_deleted(worlds, &folder, name));
        Ok(Arc::new(place.without(is_apart).keeping(kept)))
    }

    /// Does this. `answers` has the ticket once it's done.
    pub fn file(&mut self, panel: &Panel, filing: Filing, ticket: u64) -> Result<()> {
        if self.backing().is_some() || self.is_busy() {
            bail!(self.word("backups.busy", &[]));
        }
        let lang = self.lang.clone();
        let place = self.files().map_err(|why| Error::msg(why.say(&lang)))?;
        match filing {
            Filing::Make { folder, name } => self.files_do(ticket, at(place, lang, move |own| own.make(&folder, &name).map(Value::from))),
            Filing::Rename { path, name } => self.files_do(ticket, at(place, lang, move |own| own.rename(&path, &name).map(Value::from))),
            Filing::Delete(paths) => self.files_do(ticket, at(place, lang, move |own| own.delete(&paths).map(|()| Value::Null))),
            Filing::Write { path, text } => self.files_do(
                ticket,
                at(place, lang, move |own| {
                    let was = text_in(own, &path)?;
                    own.write(&path, text.as_bytes(), was.as_bytes()).map(|()| Value::Null)
                }),
            ),
            Filing::Save { path, computer, view, what } => {
                let fetcher = panel.fetcher();
                self.files_do(ticket, async move {
                    let [now, was] = contents(&fetcher, &computer, view, &what, &lang).await?;
                    at(place, lang, move |own| own.write(&path, &now, &was).map(|()| Value::Null)).await
                });
            }
            Filing::Bring { folder, what, taken } => {
                let (from, keep) = match what {
                    Stuff::Own { paths, keep } => (From::Here { place: place.clone(), paths }, keep),
                    Stuff::Offered { computer, view, what } => (From::Window { computer, view, offered: what }, true),
                };
                if taken.is_none() {
                    let names = place.taken(&folder, &from.names()).map_err(|why| Error::msg(why.say(&lang)))?;
                    if !names.is_empty() {
                        self.answers.push((ticket, Ok(json!(folders::Brought::Taken(names)))));
                        return Ok(());
                    }
                }
                let going = Arc::new(Going::default());
                let bring = Bring {
                    from,
                    keep,
                    into: place,
                    folder,
                    taken: taken.unwrap_or_default(),
                    lang,
                    fetcher: panel.fetcher(),
                    going: going.clone(),
                    moved: Arc::new(|_, _| {}),
                };
                self.begin_bringing(ticket);
                self.work(|tell| async move {
                    let mut tick = interval(NEWS);
                    let run = bring.run();
                    tokio::pin!(run);
                    let went = loop {
                        tokio::select! {
                            went = &mut run => break went,
                            _ = tick.tick() => {
                                let total = going.total.load(Relaxed);
                                // quiet: nobody wants it anymore
                                let _ = tell.send(Backed::Share(games::share(going.done.load(Relaxed), (total > 0).then_some(total))));
                            }
                        }
                    };
                    // quiet: the same
                    let _ = tell.send(Backed::Passed(went.map(|brought| json!(brought))));
                });
            }
        }
        Ok(())
    }

    fn files_do(&self, ticket: u64, work: impl Future<Output = Result<Value, Why>> + Send + 'static) {
        self.hear_of(async move { What::Files(ticket, work.await) });
    }
}

/// What a file has in it, when that's text.
pub fn text_in(place: &Folder, path: &str) -> Result<String, Problem> {
    let other = || Problem::new(&WORDS, "notTextFile").with("path", path);
    let own = place.at(path)?;
    if !own.is_file() || own.metadata()?.len() > WRITTEN_MOST {
        return Err(other());
    }
    let text = std::fs::read(&own).map_err(|error| Problem::from(error).of(path))?;
    String::from_utf8(text).ok().filter(|text| !text.contains('\0')).ok_or_else(other)
}

/// Does this with the files there.
async fn at(place: Arc<Folder>, lang: String, work: impl FnOnce(&Folder) -> Result<Value, Problem> + Send + 'static) -> Result<Value, Why> {
    spawn_blocking(move || work(&place).map_err(|why| why.say(&lang))).await.map_err(|error| error.to_string())?
}

/// What's to be in a file, and what was in it.
async fn contents(fetcher: &Fetcher, computer: &str, view: u64, what: &FilesOffered, lang: &str) -> Result<[Vec<u8>; 2], Why> {
    let mut all = [Vec::new(), Vec::new()];
    for (own, file) in all.iter_mut().zip(&what.files) {
        let mut incoming = fetcher.get(offered(computer, view, &file.file), lang).await?;
        while let Some(bytes) = incoming.next().await? {
            own.extend(bytes);
            if own.len() as u64 > 2 * WRITTEN_MOST {
                return Err(WORDS.get(lang, "files.tooLong", &[]));
            }
        }
        if own.len() as u64 != file.size {
            return Err(WORDS.get(lang, "files.notAll", &[]));
        }
    }
    if what.files.len() == 2 { Ok(all) } else { Err(WORDS.get(lang, "files.notAll", &[])) }
}
