//! Files that something is kept of, as v0.5 keeps it: those that were opened last, those with a star, and the
//! photos in albums.
use std::{collections::HashSet, path::PathBuf, sync::Arc, time::SystemTime};

use folders::{Folder, milliseconds};
use serde::{Deserialize, Serialize};

use crate::{problem::Result, saved::Saved};

/// How many of the last ones are kept.
const LAST: usize = 100;

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Entry {
    pub place: String,
    pub path: String,
    /// When it was opened, in milliseconds since 1970.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<u64>,
    /// The album it's in, among those that are for albums.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    /// Which face of a photo isn't this person's, among those that are for that.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person: Option<String>,
    /// It's in the trash.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trash: Option<InTrash>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct InTrash {
    /// What went there: this one, or a folder it's in.
    id: String,
    /// Where that was.
    from: String,
}

impl Entry {
    fn new(place: &str, path: &str) -> Self {
        Self { place: place.into(), path: path.into(), at: None, album: None, face: None, person: None, trash: None }
    }
}

/// The last one is first.
pub struct Kept(Saved<Entry>);

/// What comes after `top` when this is `top` or in it.
pub fn under<'a>(path: &'a str, top: &str) -> Option<&'a str> {
    path.strip_prefix(top).filter(|rest| rest.is_empty() || rest.starts_with('/'))
}

impl Kept {
    pub fn new(file: PathBuf) -> Self {
        Self(Saved::new(file))
    }

    /// The same for one that can be done without, so one that can't be read begins anew.
    pub fn or_none(file: PathBuf) -> Self {
        let own = Self::new(file);
        if let Err(why) = own.all() {
            eprintln!("{} begins anew: {}", own.0.file().display(), why.say("en"));
            own.0.begin_anew();
        }
        own
    }

    pub fn all(&self) -> Result<Vec<Entry>> {
        self.0.all()
    }

    fn change(&self, how: impl FnOnce(&mut Vec<Entry>)) -> Result<()> {
        self.0.change(|all| {
            how(all);
            let mut seen = HashSet::new();
            all.retain(|own| seen.insert(Entry { at: None, trash: own.trash.clone().map(|trash| InTrash { from: String::new(), ..trash }), ..own.clone() }));
        })
    }

    /// These were opened, or came in.
    pub fn opened(&self, place: &str, paths: &[String]) -> Result<()> {
        let at = Some(milliseconds(SystemTime::now()));
        self.change(|all| {
            all.retain(|own| own.place != place || !paths.contains(&own.path));
            all.splice(0..0, paths.iter().map(|path| Entry { at, ..Entry::new(place, path) }));
            all.truncate(LAST);
        })
    }

    /// Puts these in, or takes them out. Those of an album are apart from the others.
    pub fn set(&self, album: Option<&str>, place: &str, paths: &[String], on: bool) -> Result<()> {
        self.change(|all| {
            all.retain(|own| own.trash.is_some() || own.album.as_deref() != album || own.place != place || !paths.contains(&own.path));
            if on {
                all.splice(0..0, paths.iter().map(|path| Entry { album: album.map(String::from), ..Entry::new(place, path) }));
            }
        })
    }

    /// These faces, each in the photo at its path, aren't this person's.
    pub fn not(&self, place: &str, faces: Vec<(String, u8)>, person: &str) -> Result<()> {
        let entry = |(path, face): (String, u8)| Entry { face: Some(face.into()), person: Some(person.into()), ..Entry::new(place, &path) };
        self.change(|all| drop(all.splice(0..0, faces.into_iter().map(entry))))
    }

    pub fn clear(&self) -> Result<()> {
        self.change(Vec::clear)
    }

    /// This album is gone, and what was in it is in the trash or not.
    pub fn end_album(&self, album: &str) -> Result<()> {
        self.change(|all| all.retain(|own| own.album.as_deref() != Some(album)))
    }

    /// This is somewhere else now, with all that's in it.
    pub fn moved(&self, from: (&str, &str), to: (&str, &str)) -> Result<()> {
        self.change(|all| {
            for own in all.iter_mut().filter(|own| own.trash.is_none() && own.place == from.0) {
                if let Some(rest) = under(&own.path, from.1) {
                    (own.path, own.place) = (format!("{}{rest}", to.1), to.0.into());
                }
            }
        })
    }

    /// These went to the trash. Each has what it goes by there.
    pub fn trashed(&self, place: &str, items: &[(&str, &String)]) -> Result<()> {
        self.change(|all| {
            for own in all.iter_mut().filter(|own| own.trash.is_none() && own.place == place) {
                if let Some((from, id)) = items.iter().find(|(path, _)| under(&own.path, path).is_some()) {
                    own.trash = Some(InTrash { id: (*id).clone(), from: (*from).into() });
                }
            }
        })
    }

    /// Those that are any of these, or in one.
    pub fn under(&self, place: &str, paths: &[String]) -> Result<Vec<Entry>> {
        let is_in = |own: &Entry| own.trash.is_none() && own.place == place && paths.iter().any(|path| under(&own.path, path).is_some());
        Ok(self.all()?.into_iter().filter(is_in).collect())
    }

    /// What went by `id` in the trash is here again.
    pub fn put_back(&self, place: &str, id: &str, path: &str) -> Result<()> {
        self.change(|all| {
            for own in all.iter_mut().filter(|own| own.place == place) {
                if let Some(trash) = own.trash.take_if(|trash| trash.id == id) {
                    own.path = format!("{path}{}", under(&own.path, &trash.from).unwrap_or_default());
                }
            }
        })
    }

    /// Only these are left in the trash.
    pub fn left_in_trash(&self, place: &str, ids: &[String]) -> Result<()> {
        self.change(|all| all.retain(|own| own.place != place || own.trash.as_ref().is_none_or(|trash| ids.contains(&trash.id))))
    }

    /// These were deleted for good, without the trash.
    pub fn deleted(&self, place: &str, paths: &[String]) -> Result<()> {
        self.change(|all| all.retain(|own| own.trash.is_some() || own.place != place || !paths.iter().any(|path| under(&own.path, path).is_some())))
    }
}

/// All that follows files.
#[derive(Clone)]
pub struct Noted {
    pub stars: Arc<Kept>,
    pub albums: Arc<Kept>,
    /// Faces that aren't who they look like.
    pub nots: Arc<Kept>,
}

impl Noted {
    pub fn follow(&self, how: impl Fn(&Kept) -> Result<()>) {
        [&self.stars, &self.albums, &self.nots].into_iter().for_each(|own| follows(how(own)));
    }

    /// Some of the trash of this place may be gone for good.
    pub fn left_in_trash(&self, id: &str, place: &Folder) {
        match place.in_trash() {
            Ok(left) => self.follow(|own| own.left_in_trash(id, &left)),
            Err(why) => follows(Err(why)),
        }
    }
}

/// What's kept follows what was done, which is done either way.
pub fn follows(went: Result<()>) {
    if let Err(why) = went {
        eprintln!("what's kept of a file stays where that was: {}", why.say("en"));
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::Kept;

    fn paths(kept: &Kept) -> Vec<String> {
        kept.all().unwrap().into_iter().filter(|own| own.trash.is_none()).map(|own| format!("{}/{}", own.place, own.path)).collect()
    }

    fn list(paths: &[&str]) -> Vec<String> {
        paths.iter().map(|path| (*path).into()).collect()
    }

    #[test]
    fn a_star_follows_its_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("starred.json");
        // As v0.5 left it
        fs::write(&file, r#"[{"place":"drive","path":"Photos/beach.jpg"},{"place":"disk:x","path":"far.txt"}]"#).unwrap();
        let stars = Kept::new(file.clone());
        stars.set(None, "drive", &list(&["Photos", "Photos-old/x"]), true).unwrap();
        assert_eq!(paths(&stars), ["drive/Photos", "drive/Photos-old/x", "drive/Photos/beach.jpg", "disk:x/far.txt"]);
        // A name that only begins the same isn't in it
        stars.moved(("drive", "Photos"), ("other", "Pictures")).unwrap();
        assert_eq!(paths(&stars), ["other/Pictures", "drive/Photos-old/x", "other/Pictures/beach.jpg", "disk:x/far.txt"]);

        // A new file of the same name has none, and it's back wherever the old one lands
        stars.trashed("other", &[("Pictures", &"1".into())]).unwrap();
        assert_eq!(paths(&stars), ["drive/Photos-old/x", "disk:x/far.txt"]);
        let again = Kept::new(file);
        again.left_in_trash("other", &list(&["1"])).unwrap();
        again.put_back("other", "1", "Pictures 2").unwrap();
        assert_eq!(paths(&again), ["other/Pictures 2", "drive/Photos-old/x", "other/Pictures 2/beach.jpg", "disk:x/far.txt"]);

        again.trashed("other", &[("Pictures 2/beach.jpg", &"2".into())]).unwrap();
        again.left_in_trash("other", &[]).unwrap();
        again.put_back("other", "2", "beach.jpg").unwrap();
        again.deleted("drive", &list(&["Photos-old"])).unwrap();
        assert_eq!(paths(&again), ["other/Pictures 2", "disk:x/far.txt"]);
    }

    #[test]
    fn one_that_cannot_be_read_is_never_saved_over() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("starred.json");
        fs::write(&file, "{ not json").unwrap();
        let stars = Kept::new(file.clone());
        assert_eq!(stars.set(None, "drive", &list(&["a"]), true).unwrap_err().key, "keptUnreadable");
        assert_eq!(fs::read_to_string(&file).unwrap(), "{ not json");
        // Once it's mended it's used again
        fs::write(&file, r#"[{"place":"drive","path":"b"}]"#).unwrap();
        stars.set(None, "drive", &list(&["a"]), true).unwrap();
        assert_eq!(paths(&stars), ["drive/a", "drive/b"]);
    }

    #[test]
    fn the_last_hundred_are_kept_once_each() {
        let dir = tempfile::tempdir().unwrap();
        let recent = Kept::or_none(dir.path().join("recents.json"));
        recent.opened("drive", &(0..101).map(|number| number.to_string()).collect::<Vec<_>>()).unwrap();
        recent.opened("drive", &list(&["5"])).unwrap();
        let all = paths(&recent);
        assert_eq!((all.len(), all[0].as_str(), all[1].as_str()), (100, "drive/5", "drive/0"));
    }
}
