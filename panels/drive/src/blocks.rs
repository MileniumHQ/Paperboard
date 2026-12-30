//! What flows and agents can do with this computer's files. Paths are in Drive's own folder.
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
    FileKind, FileRow,
    backups::kept_at,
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
    kept::Kept,
    own::{Own, Ticket},
    problem::{Problem, Result, problem},
    window::Then,
    words::{Guarding, Kind, OWN, To, What},
};

/// The most text that a block reads from a file, in MB.
const TEXT: u64 = 4;
/// How long a zip is kept for whoever it was made for.
const GIVEN: Duration = Duration::from_secs(24 * 60 * 60);

pub fn offer(lang: &str) -> Offer {
    let mut all = Offer::default();
    all.add(
        "",
        [
            kind("item", "text").about("A file or folder in the drive, by its path from the drive's top, such as Photos/beach.jpg").with([
                text("name").asked(),
                flag("folder").asked(),
                number("size").about("A file's size in bytes; 0 for a folder").asked(),
                field("modified", "timestamp").asked(),
                text("parent").about("The folder it's in; empty at the drive's top").asked(),
            ]),
            kind("place", "text")
                .about("A place Drive shows, by its folder on this computer: Drive's own files, a disk plugged in, or a linked folder")
                .with([text("name").asked()])
                .listed(),
            kind("computer", "text").about("One of the computers paired with this one, or this one").with([text("name").asked()]).listed(),
        ],
    );
    all.add(
        "",
        [
            command("create-folder")
                .about("Makes a folder; leave the folder it goes in empty for the drive's top")
                .with([text("name"), text("folder").maybe()])
                .gives("item"),
            command("copy")
                .about("Copies a file or folder into a folder, from this computer's drive or another's; one of the same name stays, and the copy is numbered")
                .with([own("item"), own("computer").about("Whose drive it's in; this computer's when left out").maybe(), text("folder").maybe()])
                .gives("item"),
            command("restore")
                .about("Puts a file or folder of a backed-up folder back as its newest backup by that time held it, and moves what is there now to the trash; the newest backup when the time is 0 or left out")
                .with([own("item"), field("time", "timestamp").maybe()])
                .gives("item"),
            command("rename").about("Gives a file or folder a new name, in the folder it's in").with([own("item"), text("name")]).gives("item"),
            command("move")
                .about("Moves a file or folder into another folder; leave the folder empty for the drive's top")
                .with([own("item"), text("folder").maybe()])
                .gives("item"),
            command("delete").about("Moves a file or a folder to the trash, where it stays for 30 days").with([own("item")]),
            command("star").about("Gives a file or folder a star, so it shows in Starred").with([own("item")]),
            command("unstar").about("Takes the star away from a file or folder").with([own("item")]),
            command("put-back")
                .about("Puts a deleted file or folder back where it was; the newest, when the trash has several from there")
                .with([text("item")])
                .gives("item"),
            command("delete-immediately")
                .about("Deletes something in the trash for good; the newest, when the trash has several from there")
                .with([text("item")])
                .dangerous(),
            command("empty-trash").about("Deletes everything in the drive's trash for good").dangerous(),
            command("protect-folder")
                .about("Backs a folder up every so many hours (1, 3, 6, 12, 24 or 168) and keeps the newest backups; leave the folder empty for the whole drive")
                .with([text("folder").maybe(), number("hours").default(24), number("keep").default(14)]),
            command("unprotect-folder").about("Makes no more backups of a folder; the ones it has stay").with([text("folder").maybe()]),
            command("change-backup-schedule")
                .about("Backs a folder that is backed up on a schedule up every so many hours (1, 3, 6, 12, 24 or 168) and keeps that many of the newest")
                .with([text("folder").maybe(), number("hours").default(24), number("keep").default(14)]),
            command("back-up-now").about("Makes a backup now of a folder that is backed up on a schedule").with([text("folder").maybe()]),
            command("link-folder")
                .about("Shows a folder of this computer in Drive's sidebar, by its full path; its files stay where they are")
                .with([text("folder")])
                .dangerous(),
            command("unlink-folder")
                .about("Stops showing a linked folder in Drive, by its full path; its files stay where they are")
                .with([text("folder")]),
            command("eject-disk")
                .about("Lets a disk go so it can be pulled out, by the folder its files are in, as When a Disk Is Plugged In gives it")
                .with([text("folder")]),
            command("write-text-file")
                .about("Writes text to a file, replacing what it held, and makes the folders on its path")
                .with([text("text"), text("file")])
                .gives("item"),
            command("save-file")
                .about("Saves a file another block gave, such as a world's export, replacing what was there, and makes the folders on its path")
                .with([own("file"), text("path").about("Where it goes, with its name; the drive's top, under the file's own name, when left out").maybe()])
                .gives("item"),
            value("files-in-folder", "list<item>")
                .about("The files and folders in a folder of the drive, folders first; leave the folder empty for the drive's top")
                .with([text("folder").maybe()]),
            value("find-files", "list<item>")
                .about("The files and folders whose names have these words, in a folder and all it holds; leave the folder empty for the whole drive")
                .with([text("words"), text("folder").maybe()]),
            value("backed-up-folders", "list<text>").about("The folders of the drive that are backed up on a schedule"),
            value("starred-items", "list<item>").about("The files and folders of the drive with a star, the last one starred first"),
            value("recent-files", "list<item>").about("The files of the drive opened or brought in lately, the last first"),
            value("trash", "list<text>").about("What is in the drive's trash, by where each was, the last deleted first"),
            value("zip", "file").about("A file or folder of the drive packed into one zip, to hand to another block or save").with([own("item")]),
            value("file", "file")
                .about("A file in the drive, to hand to another block: a picture for a server's icon, or a world to import")
                .with([field("file", "item")]),
            value("text-of-file", "text").about("What a text file in the drive says").with([field("file", "item")]),
            event("disk-plugged-in")
                .about("Fires when a disk is plugged into this computer, such as a USB drive or an SD card")
                .tells([text("name"), text("folder").about("Where its files are on this computer")]),
            event("disk-unplugged")
                .about("Fires when a disk leaves this computer, ejected or pulled out")
                .tells([text("name"), text("folder").about("Where its files were on this computer")]),
            event("file-added")
                .about("Fires when a file is added to Drive's own files, a disk or a linked folder: saved, copied or moved in, once it's whole; each file of a folder moved in fires")
                .with([own("place").narrows("place")])
                .tells([text("file").about("Where it is on this computer"), text("name"), own("place"), own("item").about("The file, when it's in Drive's own files").maybe()]),
            event("file-changed")
                .about("Fires when a file in Drive's own files, a disk or a linked folder is saved again")
                .with([own("place").narrows("place")])
                .tells([
                text("file").about("Where it is on this computer"),
                text("name"),
                own("place"),
                own("item").about("The file, when it's in Drive's own files").maybe(),
            ]),
            event("file-removed")
                .about("Fires when a file leaves Drive's own files, a disk or a linked folder: deleted, put in the trash, or moved out; each file of a folder that goes fires")
                .with([own("place").narrows("place")])
                .tells([text("file").about("Where it was on this computer"), text("name"), own("place")]),
        ],
    );
    let small = [(2, 1), (2, 2)];
    all.widgets = vec![widget("storage", &small), widget("recents", &small), widget("starred", &small), widget("drop", &[(1, 1), (2, 1)])];
    all.say(lang, &WORDS)
}

/// Who hears how something went.
pub enum For {
    Page(Asker<Then>),
    Flow(Reply, Answer),
}

/// What a flow makes of it.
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

fn whole(number: Option<f64>) -> u32 {
    number.filter(|own| own.fract() == 0.).unwrap_or_default() as u32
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
                let ticket = self.ticket(For::Flow(reply, answer));
                match way {
                    Way::Now(step) => self.own.take(step, lang, &self.all.computers()[0].info.id, ticket),
                    Way::After(work) => self.own.after(work, lang, ticket),
                    Way::BackUp(id) => self.own.back_up_now(id, lang, ticket),
                }
            }
            Does::Read => self.read(&id, inputs, lang, reply),
            Does::Values => {
                let choice = |label: &str, value: &str| json!(Choice { label: label.into(), value: value.into() });
                reply.done(match id.as_str() {
                    "place" => self.own.state().places.iter().map(|own| choice(&own.name, &own.location)).collect::<Value>(),
                    _ => self.all.computers().iter().map(|own| choice(&own.info.name, &own.info.id)).collect(),
                });
            }
            Does::Field(field, value) => {
                let value = value.as_str().unwrap_or_default().to_string();
                let say = |why: Option<String>, no: Problem| why.map(Value::from).ok_or_else(|| no.say(&lang));
                match id.as_str() {
                    "place" => {
                        let place = self.own.state().places.into_iter().find(|own| own.location == value);
                        reply.answer(say(place.map(|own| own.name), problem("notPlace").of(value)));
                    }
                    "computer" => {
                        let computer = self.all.computers().iter().find(|own| own.info.id == value);
                        reply.answer(say(computer.map(|own| own.info.name.clone()), problem("notPaired")));
                    }
                    _ => match self.own.place(OWN) {
                        Err(why) => reply.fail(why.say(&lang)),
                        Ok(place) => reply.with(aside(lang, move || {
                            let row = place.row(&value)?;
                            Ok(match field.as_str() {
                                "name" => json!(row.name()),
                                "folder" => json!(row.kind == FileKind::Folder),
                                "size" => json!(row.size.unwrap_or_default()),
                                "modified" => json!(row.modified.unwrap_or_default()),
                                _ => json!(split(&value).0),
                            })
                        })),
                    },
                }
            }
            // None of them asks
            Does::Choices(_) => {}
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
                if !self.all.computers().iter().any(|own| own.info.id == computer) {
                    return Err(problem("notPaired"));
                }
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
            "star" => after(Box::new(move || {
                own.row(&item)?;
                Ok(Step::To(To::Star { place, paths: vec![item], on: true }))
            })),
            "unstar" => To::Star { place, paths: vec![item], on: false }.into(),
            "put-back" | "delete-immediately" => {
                let back = id == "put-back";
                after(Box::new(move || {
                    let id = trashed(&own)?.into_iter().find(|(path, _)| *path == item).ok_or_else(|| problem("itemNotInTrash").of(item))?.1.path;
                    Ok(Step::To(if back { To::PutBack { place, ids: vec![id] } } else { To::Empty { place, ids: Some(vec![id]) } }))
                }))
            }
            "empty-trash" => To::Empty { place, ids: None }.into(),
            "protect-folder" => {
                let at = kept_at(self.panel.backup_places(), self.panel.backups_at(), "", |_| true).to_string();
                if at.is_empty() {
                    return Err(problem("noLocation"));
                }
                let (every_hours, keep) = (whole(inputs.number("hours")), whole(inputs.number("keep")));
                after(Box::new(move || {
                    if !own.at(&folder)?.is_dir() {
                        return Err(folders::problem("notFolder").of(folder));
                    }
                    Ok(Step::To(To::Guard { place, path: folder, every_hours, keep, at }))
                }))
            }
            "unprotect-folder" => To::Change { id: guarded()?, what: Guarding::Stop }.into(),
            "change-backup-schedule" => {
                guard.schedule(&guarded()?, whole(inputs.number("hours")), whole(inputs.number("keep")), asked)?;
                Way::Now(Step::Done(Value::Null))
            }
            "back-up-now" => Way::BackUp(guarded()?),
            "link-folder" if !Path::new(&folder).is_absolute() => return Err(folders::problem("notFolder").of(folder)),
            "link-folder" => To::Link { folder }.into(),
            "unlink-folder" | "eject-disk" => {
                let kind = if id == "eject-disk" { Kind::Disk } else { Kind::Folder };
                let none = || if kind == Kind::Disk { problem("noDiskAt").with("folder", &folder) } else { problem("folderNotLinked").of(&folder) };
                // quiet: one that isn't here now goes by its path alone
                let real = folders::real(Path::new(&folder)).map(|real| folders::shown(&real)).unwrap_or_default();
                let found = self.own.state().places.into_iter().find(|own| own.kind == kind && [&folder, &real].contains(&&own.location));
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
                let is_there = |path: &String| place.row(path).is_ok_and(|row| only.is_none_or(|kind| row.kind == kind));
                Ok(all.map(|own| own.path).filter(is_there).collect())
            }
        };
        let work: Read = match id {
            "files-in-folder" => Box::new(move |place| {
                let mut rows = place.list(&folder)?;
                rows.sort_by_cached_key(|row| (row.kind != FileKind::Folder, natural(row.name())));
                Ok(rows.into_iter().map(|row| row.path).collect())
            }),
            "find-files" => {
                let search = Search { words: inputs.text("words").into(), within: Some((OWN.into(), folder.clone())) };
                let here = Found { here: Arc::new(HashMap::from([(OWN.into(), (String::new(), place.clone()))]).into()), titles: Titles::default() };
                Box::new(move |place| {
                    // Nothing is found in one that isn't there
                    place.at(&folder)?;
                    let mut paths = Vec::new();
                    let more = found::look(&here, &search, |row| {
                        paths.extend(row.and_then(|row| Some(row.path.split_once('/')?.1.to_string())));
                        true
                    });
                    // Some of them would pass for all
                    if more { Err(problem("foundTooMany").with("max", found::MOST)) } else { Ok(json!(paths)) }
                })
            }
            "backed-up-folders" => {
                let all = self.own.guard.saved();
                Box::new(move |_| Ok(all.all()?.into_iter().filter(|own| own.place == OWN && !own.stopped).map(|own| own.path).collect()))
            }
            "starred-items" => Box::new(kept(&self.own.noted.stars, None)),
            "recent-files" => Box::new(kept(&self.own.recent, Some(FileKind::File))),
            "trash" => Box::new(|place| Ok(trashed(place)?.into_iter().map(|(path, _)| path).collect())),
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
        assert_eq!(super::offer("en").mistakes(), Vec::<String>::new());
    }
}
