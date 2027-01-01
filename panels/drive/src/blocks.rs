//! What agents and scripts can do with this computer's files. Paths are in Drive's own folder.
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    pin::Pin,
    slice,
    sync::Arc,
    time::Duration,
};

use folders::{Brought, Folder, Taken, pack, random, split};
use paper::{
    ComputerInfo, FileKind, FileRow,
    backups::{HOURS, MOST, kept_at},
    blocks::{BlockFile, Call, Choice, Does, Inputs, Offer, Reply, command, event, field, flag, kind, number, own, text, value, widget},
    everywhere::Asker,
    files::{Why, natural},
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::task::spawn_blocking;

use crate::{
    Drive, WORDS,
    found::{self, Found, Search, Titles},
    guard::guards,
    kept::{Entry, Kept},
    own::{Own, Ticket},
    problem::{Problem, Result, problem},
    window::Then,
    words::{Guarded, Guarding, Kind, OWN, Place, To, What},
};

/// The most text that a block reads from a file, in MB.
const TEXT: u64 = 4;
/// How long a zip is kept for whoever it was made for.
const GIVEN: Duration = Duration::from_secs(24 * 60 * 60);

/// `computers` begins with this one.
pub fn offer(lang: &str, places: &[Place], computers: &[ComputerInfo]) -> Offer {
    let item = [
        text("path").about("From the top of the drive"),
        flag("folder"),
        number("size").about("A file's, in bytes").maybe(),
        field("modified", "timestamp").maybe(),
    ];
    let place = [
        text("path").about("Its folder on this computer"),
        text("name"),
        text("kind").about("own, disk or folder"),
        number("free").about("In bytes").maybe(),
        number("total").maybe(),
    ];
    let folder = || text("folder").maybe();
    let backed_up = || field("folder", "backed-up-folder").maybe();
    let gone = || [text("file").about("Where it is, or was, on this computer"), text("name"), own("place")];
    let there = || own("item").about("When it's in Drive's own files").maybe();
    let blocks = [
        kind("item", "text").about("A file or folder in the drive, such as Photos/beach.jpg. An empty folder as an input is the top of the drive").with(item),
        kind("place", "text")
            .about("Drive's own files, a disk that's plugged in, or a linked folder")
            .with(place)
            .among(places.iter().map(|own| Choice::new(&own.name, own.location.clone()))),
        kind("computer", "text").with([text("id"), text("name")]).among(computers.iter().map(|own| Choice::new(&own.name, own.id.clone()))),
        kind("backed-up-folder", "text").with([text("folder"), number("hours"), number("keep"), field("next", "timestamp")]),
        value("files-in-folder", "list<item>").about("Folders first").with([folder()]),
        value("find-files", "list<item>").about("Those whose names have these words, in a folder and all it holds").with([text("words"), folder()]),
        value("starred-items", "list<item>").about("The last one starred first"),
        value("recent-files", "list<item>").about("Those opened or brought in lately, the last first"),
        value("trash", "list<item>").about("What was deleted, by the path it had, the last first"),
        value("text-of-file", "text").with([field("file", "item")]),
        value("file", "file").about("To hand to another block: a picture for a server's icon, or a world to import").with([field("file", "item")]),
        value("zip", "file").about("A file or folder packed into a zip, to hand to another block").with([own("item")]),
        command("write-text-file")
            .about("Replaces what the file held, and makes the folders on its path")
            .with([field("file", "item"), text("text")])
            .gives("item"),
        command("save-file")
            .about("Puts a file in the drive. It replaces what's at that path, which is the file's own name when left out, and makes the folders on it")
            .with([own("file"), text("path").maybe()])
            .gives("item"),
        command("create-folder").with([text("name"), folder()]).gives("item"),
        command("rename").with([own("item"), text("name")]).gives("item"),
        command("move").about("Moves something into another folder").with([own("item"), folder()]).gives("item"),
        command("copy")
            .about("Copies something into a folder, from this drive or another computer's. It's numbered when its name is taken")
            .with([own("item"), own("computer").maybe(), folder()])
            .gives("item"),
        command("star").with([own("item"), flag("on").default(true)]),
        command("delete").about("Moves it to the trash, where it stays for 30 days").with([own("item")]),
        command("put-back").about("Puts something from the trash back where it was. The newest, if several were there").with([own("item")]).gives("item"),
        command("delete-immediately").about("Deletes something in the trash for good. The newest, if several were there").with([own("item")]).dangerous(),
        command("empty-trash").about("Deletes everything in it for good").dangerous(),
        value("backed-up-folders", "list<backed-up-folder>").about("Those with a backup every so many hours, of which so many are kept"),
        command("back-up-folder")
            .about("Has a folder backed up from now on, or changes how. It's every 24 hours and 14 are kept, unless it was told otherwise")
            .with([folder(), number("hours").one_of(HOURS).maybe(), number("keep").whole().within(1., f64::from(MOST)).maybe()]),
        command("stop-backing-up").about("The backups there are stay").with([backed_up()]),
        command("back-up-now").about("Makes a backup now of a folder that's backed up").with([backed_up()]),
        command("restore")
            .about("Puts something of a backed-up folder back as its newest backup held it, or the newest by a time. What's there now goes to the trash")
            .with([own("item"), field("time", "timestamp").maybe()])
            .gives("item"),
        value("places", "list<place>"),
        command("link-folder")
            .about("Shows a folder of this computer in Drive, by its full path. Its files stay where they are")
            .with([text("folder")])
            .dangerous(),
        command("unlink-folder").about("Its files stay").with([own("place")]),
        command("eject-disk").about("Lets a disk go, so it can be pulled out").with([own("place")]),
        event("disk-plugged-in").tells([text("name"), text("folder").about("Where its files are on this computer")]),
        event("disk-unplugged").tells([text("name"), text("folder").about("Where its files were")]),
        event("file-added").about("Once it's whole. Each file of a folder is told").tells(gone()).tells([there()]),
        event("file-changed").tells(gone()).tells([there()]),
        event("file-removed").about("It was deleted, put in the trash or moved out").tells(gone()),
    ];
    let small = [(2, 1), (2, 2)];
    let widgets = vec![widget("storage", &small), widget("recents", &small), widget("starred", &small), widget("drop", &[(1, 1), (2, 1)])];
    Offer { blocks: blocks.into(), widgets, ..Default::default() }.say(lang, &WORDS)
}

fn item_value(path: &str, row: &FileRow) -> Value {
    json!({ "path": path, "folder": row.kind == FileKind::Folder, "size": row.size, "modified": row.modified })
}

/// Who hears how something went.
pub enum For {
    Page(Asker<Then>),
    Block(Reply, Answer),
}

/// What the block answers with it.
pub enum Answer {
    Done,
    /// Where it is, or where the first is.
    Path,
    /// This came, or what goes by this path.
    Came(Option<String>, String),
}

impl Answer {
    pub fn of(self, went: Result<Value, Why>, own: &mut Own, ticket: Ticket) -> Result<Value, Why> {
        let went = went?;
        Ok(match self {
            // What can't go to the trash stays
            Self::Done => return went["cannot"].as_str().map_or(Ok(Value::Null), |why| Err(why.into())),
            Self::Path => went.get(0).cloned().unwrap_or(went),
            Self::Came(at, lang) => match Brought::deserialize(went).map_err(|error| error.to_string())? {
                Brought::Here { paths, .. } => json!(at.or(paths.into_iter().next())),
                Brought::Taken(names) => return Err(folders::problem("taken").of(names.join(", ")).say(&lang)),
                Brought::Not => return Err(own.failed(ticket).unwrap_or_else(|| folders::problem("stopped").say(&lang))),
            },
        })
    }
}

/// What's left to do for a block.
pub enum Step {
    /// The same as when a page wants it.
    To(To),
    Done(Value),
}

type Work = Pin<Box<dyn Future<Output = Result<Step, Why>> + Send>>;
type Read = Box<dyn FnOnce(&Folder) -> Result<Value> + Send>;

enum Way {
    Now(Step),
    After(Work),
    /// It's done once there's a backup of the folder that goes by this.
    BackUp(String),
}

impl From<To> for Way {
    fn from(to: To) -> Self {
        Self::Now(Step::To(to))
    }
}

async fn aside<T: Send + 'static>(lang: String, work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T, Why> {
    spawn_blocking(work).await.map_err(|error| error.to_string())?.map_err(|why| why.say(&lang))
}

/// Drive's own folder has no name in a sentence of its own.
fn called(path: &str, lang: &str) -> String {
    if path.is_empty() { WORDS.get(lang, "places.own", &[]) } else { split(path).1.into() }
}

/// What's in the trash, by where it was. The last that went there is first.
fn trashed(place: &Folder) -> Result<Vec<(String, FileRow)>> {
    let mut rows = place.list_trash("")?;
    rows.sort_by_key(|row| std::cmp::Reverse(row.modified));
    Ok(rows.into_iter().map(|row| ([&row.place, row.name()].join("/").trim_matches('/').to_string(), row)).collect())
}

fn text_of(place: &Folder, path: &str) -> Result<String> {
    let full = place.at(path)?;
    let about = full.metadata().map_err(|error| Problem::from(error).of(path))?;
    if !about.is_file() {
        return Err(folders::problem("notFile").of(path));
    }
    if about.len() > TEXT * 1024 * 1024 {
        return Err(problem("tooMuchText").with("size", TEXT).of(path));
    }
    let bytes = fs::read(&full).map_err(|error| Problem::from(error).of(path))?;
    String::from_utf8(bytes).ok().filter(|text| !text.contains('\0')).ok_or_else(|| problem("notText").of(path))
}

/// Packs it where whoever gets it can read it for a while.
fn zipped(given: &Path, place: &Folder, path: &str) -> Result<PathBuf> {
    fs::create_dir_all(given)?;
    for old in fs::read_dir(given)?.flatten() {
        if old.metadata().and_then(|about| about.modified()).is_ok_and(|made| made.elapsed().is_ok_and(|since| since > GIVEN)) {
            fs::remove_dir_all(old.path())?;
        }
    }
    let folder = given.join(random(8)?);
    fs::create_dir(&folder)?;
    let file = folder.join(format!("{}.zip", split(path).1));
    let packed = fs::File::create_new(&file).map_err(Problem::from).and_then(|out| pack(place, &[path.into()], std::io::BufWriter::new(out)));
    if let Err(why) = packed {
        fs::remove_dir_all(&folder)?;
        return Err(why);
    }
    Ok(file)
}

impl Drive {
    pub fn answer(&mut self, call: Call) {
        let Call { does, id, inputs, lang, reply, .. } = call;
        match does {
            Does::Run => {
                let way = match self.way(&id, &inputs, &lang) {
                    Ok(way) => way,
                    Err(why) => return reply.fail(why.say(&lang)),
                };
                let answer = match id.as_str() {
                    "create-folder" | "rename" | "put-back" | "write-text-file" | "save-file" => Answer::Path,
                    "copy" | "move" => Answer::Came(None, lang.clone()),
                    "restore" => Answer::Came(Some(inputs.text("item").into()), lang.clone()),
                    _ => Answer::Done,
                };
                let ticket = self.ticket(For::Block(reply, answer));
                match way {
                    Way::Now(step) => self.own.take(step, lang, &self.all.computers()[0].info.id, ticket),
                    Way::After(work) => self.own.after(work, lang, ticket),
                    Way::BackUp(id) => self.own.back_up_now(id, lang, ticket),
                }
            }
            Does::Read => self.read(&id, inputs, lang, reply),
            // Its types say what there is, and nothing asks
            _ => {}
        }
    }

    fn way(&mut self, id: &str, inputs: &Inputs, lang: &str) -> Result<Way> {
        let (place, item, folder) = (OWN.to_string(), inputs.text("item").to_string(), inputs.text("folder").to_string());
        let (own, guard, asked) = (self.own.place(OWN)?, &self.own.guard, lang.to_string());
        let own_id = self.all.computers()[0].info.id.clone();
        let guarded = || guard.of(OWN, &folder)?.map(|own| own.id).ok_or_else(|| problem("notBackedUp").of(called(&folder, lang)));
        let after = |find: Box<dyn FnOnce() -> Result<Step> + Send>| Way::After(Box::pin(aside(asked.clone(), find)));
        Ok(match id {
            "create-folder" => {
                let name = inputs.text("name").trim().to_string();
                after(Box::new(move || {
                    if !own.taken(&folder, slice::from_ref(&name))?.is_empty() {
                        return Err(folders::problem("taken").of(name));
                    }
                    Ok(Step::To(To::Make { place, folder, name }))
                }))
            }
            "rename" => To::Rename { place, path: item, name: inputs.text("name").trim().into() }.into(),
            "move" => {
                let what = What::Files { computer: own_id, place: place.clone(), paths: vec![item], keep: false };
                To::Bring { place, folder, what, taken: None }.into()
            }
            "copy" => {
                let computer = Some(inputs.text("computer")).filter(|id| !id.is_empty()).map_or(own_id, String::from);
                let what = What::Files { computer, place: place.clone(), paths: vec![item], keep: true };
                To::Bring { place, folder, what, taken: Some(Taken::Both) }.into()
            }
            "restore" => {
                let own = guards(&guard.all()?, OWN, &item).cloned().ok_or_else(|| problem("notInBackedUp").of(&item))?;
                let time = inputs.number("time").filter(|time| *time > 0.);
                let (backups, places) = (self.own.past.backups.clone(), self.panel.backup_places().to_vec());
                Way::After(Box::pin(async move {
                    let versions = backups.versions(Some(own.id.clone()), &own.kept, &asked).await;
                    // One that can't be seen may be newer
                    if let Some((at, why)) = versions.unread.into_iter().next() {
                        let Some(at) = places.into_iter().find(|own| own.id == at) else { return Err(why) };
                        return Err(problem("locationUnreadable").with("location", at.name).with("error", why).say(&asked));
                    }
                    let then = versions.all.iter().find(|own| !own.info.damaged && time.is_none_or(|time| own.info.made as f64 <= time));
                    let none = problem(if time.is_some() { "noBackupThen" } else { "noBackupsYet" });
                    let at = then.ok_or_else(|| none.of(called(&own.path, &asked)).say(&asked))?.at();
                    let inside = own.inside(&item);
                    // All that was in it, when it's the folder itself
                    let (folder, paths) = if inside.is_empty() { (item, Vec::new()) } else { (split(&item).0.into(), vec![inside]) };
                    let what = What::Was { at, folder: String::new(), paths };
                    Ok(Step::To(To::Bring { place, folder, what, taken: Some(Taken::Replace) }))
                }))
            }
            "delete" => To::Trash { place, paths: vec![item] }.into(),
            "star" => {
                let on = inputs.flag("on");
                after(Box::new(move || {
                    if on {
                        own.row(&item)?;
                    }
                    Ok(Step::To(To::Star { place, paths: vec![item], on }))
                }))
            }
            "put-back" | "delete-immediately" => {
                let back = id == "put-back";
                after(Box::new(move || {
                    let id = trashed(&own)?.into_iter().find(|(path, _)| *path == item).ok_or_else(|| problem("itemNotInTrash").of(item))?.1.path;
                    Ok(Step::To(if back { To::PutBack { place, ids: vec![id] } } else { To::Empty { place, ids: Some(vec![id]) } }))
                }))
            }
            "empty-trash" => To::Empty { place, ids: None }.into(),
            "back-up-folder" => {
                let (hours, keep) = (inputs.number("hours").map(|own| own as u32), inputs.number("keep").map(|own| own as u32));
                if let Some(known) = guard.of(OWN, &folder)? {
                    guard.schedule(&known.id, hours.unwrap_or(known.every_hours), keep.unwrap_or(known.keep), asked)?;
                    return Ok(Way::Now(Step::Done(Value::Null)));
                }
                let at = kept_at(self.panel.backup_places(), self.panel.backups_at(), "", |_| true).to_string();
                if at.is_empty() {
                    return Err(problem("noLocation"));
                }
                let (every_hours, keep) = (hours.unwrap_or(24), keep.unwrap_or(14));
                after(Box::new(move || {
                    if !own.at(&folder)?.is_dir() {
                        return Err(folders::problem("notFolder").of(folder));
                    }
                    Ok(Step::To(To::Guard { place, path: folder, every_hours, keep, at }))
                }))
            }
            "stop-backing-up" => To::Change { id: guarded()?, what: Guarding::Stop }.into(),
            "back-up-now" => Way::BackUp(guarded()?),
            "link-folder" if !Path::new(&folder).is_absolute() => return Err(folders::problem("notFolder").of(folder)),
            "link-folder" => To::Link { folder, sync: None }.into(),
            "unlink-folder" | "eject-disk" => {
                let kind = if id == "eject-disk" { Kind::Disk } else { Kind::Folder };
                let path = inputs.text("place");
                let found = self.own.state().places.into_iter().find(|own| own.kind == kind && own.location == path);
                let none = || problem(if kind == Kind::Disk { "notDisk" } else { "folderNotLinked" }).of(path);
                let place = found.ok_or_else(none)?.id;
                if kind == Kind::Disk { To::Eject { place } } else { To::Unlink { place } }.into()
            }
            "write-text-file" => {
                let (path, text) = (inputs.text("file").to_string(), inputs.text("text").to_string());
                after(Box::new(move || {
                    let anew = own.save(&path)?;
                    fs::write(&anew.new, text)?;
                    anew.land()?;
                    Ok(Step::Done(path.into()))
                }))
            }
            // The last one is "save-file"
            _ => {
                let file = inputs.file("file").ok_or(Problem::gone())?;
                let path = Some(inputs.text("path")).filter(|path| !path.is_empty()).unwrap_or(&file.name).to_string();
                let fetcher = self.own.fetcher.clone();
                Way::After(Box::pin(async move {
                    let (to, size) = (path.clone(), file.size);
                    let room = move || if own.has_room(size)? { own.save(&to) } else { Err(folders::problem("noRoom")) };
                    let anew = aside(asked.clone(), room).await?;
                    file.save(&own_id, &fetcher, &anew.new, &asked).await?;
                    aside(asked, move || anew.land()).await?;
                    Ok(Step::Done(path.into()))
                }))
            }
        })
    }

    fn read(&self, id: &str, inputs: Inputs, lang: String, reply: Reply) {
        if id == "places" {
            let one = |own: Place| json!({ "path": own.location, "name": own.name, "kind": own.kind, "free": own.free, "total": own.total });
            return reply.done(self.own.state().places.into_iter().map(one).collect::<Value>());
        }
        let place = match self.own.place(OWN) {
            Ok(place) => place,
            Err(why) => return reply.fail(why.say(&lang)),
        };
        let own_id = self.all.computers()[0].info.id.clone();
        let (item, file, folder) = (inputs.text("item").to_string(), inputs.text("file").to_string(), inputs.text("folder").to_string());
        let kept = |kept: &Arc<Kept>, only: Option<FileKind>| {
            let kept = kept.clone();
            move |place: &Folder| -> Result<Value> {
                let all = kept.all()?.into_iter().filter(|own| own.trash.is_none() && own.place == OWN);
                // One that's gone may come back, on a disk or by hand
                let there = |own: Entry| place.row(&own.path).ok().filter(|row| only.is_none_or(|kind| row.kind == kind));
                Ok(all.filter_map(there).map(|row| item_value(&row.path, &row)).collect())
            }
        };
        let work: Read = match id {
            "files-in-folder" => Box::new(move |place| {
                let mut rows = place.list(&folder)?;
                rows.sort_by_cached_key(|row| (row.kind != FileKind::Folder, natural(row.name())));
                Ok(rows.iter().map(|row| item_value(&row.path, row)).collect())
            }),
            "find-files" => {
                let search = Search { words: inputs.text("words").into(), within: Some((OWN.into(), folder.clone())) };
                let here = Found { here: Arc::new(HashMap::from([(OWN.into(), (String::new(), place.clone()))]).into()), titles: Titles::default() };
                Box::new(move |place| {
                    // Nothing is found in one that isn't there
                    place.at(&folder)?;
                    let mut all = Vec::new();
                    let more = found::look(&here, &search, |row| {
                        all.extend(row.and_then(|row| Some(item_value(row.path.split_once('/')?.1, &row))));
                        true
                    });
                    // Some of them would pass for all
                    if more { Err(problem("foundTooMany").with("max", found::MOST)) } else { Ok(json!(all)) }
                })
            }
            "backed-up-folders" => {
                let all = self.own.guard.saved();
                Box::new(move |_| {
                    let one = |own: Guarded| json!({ "folder": own.path, "hours": own.every_hours, "keep": own.keep, "next": own.next });
                    Ok(all.all()?.into_iter().filter(|own| own.place == OWN && !own.stopped).map(one).collect())
                })
            }
            "starred-items" => Box::new(kept(&self.own.noted.stars, None)),
            "recent-files" => Box::new(kept(&self.own.recent, Some(FileKind::File))),
            "trash" => Box::new(|place| Ok(trashed(place)?.iter().map(|(path, row)| item_value(path, row)).collect())),
            "text-of-file" => Box::new(move |place| Ok(text_of(place, &file)?.into())),
            "file" => Box::new(move |place| {
                let full = place.at(&file)?;
                let about = full.metadata()?;
                if about.is_file() { Ok(json!(BlockFile::of(&full, about.len(), &own_id))) } else { Err(folders::problem("notFile").of(file)) }
            }),
            // The last one is "zip"
            _ => {
                let given = self.own.given.clone();
                Box::new(move |place| {
                    let zip = zipped(&given, place, &item)?;
                    Ok(json!(BlockFile::of(&zip, zip.metadata()?.len(), &own_id)))
                })
            }
        };
        reply.with(aside(lang, move || work(&place)));
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn every_block_is_whole() {
        assert_eq!(super::offer("en", &[], &[]).mistakes(), Vec::<String>::new());
    }
}
