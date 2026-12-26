//! The people and pets in this computer's photos. The faces found in each photo are kept as numbers. From those,
//! and from the few faces of everyone who was given a name, it's worked out whose each is whenever either changes.
//! So a name holds for new photos, and for another computer's.
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    io,
    path::Path,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicUsize, Ordering::Relaxed},
    },
};

use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use serde::{Deserialize, Serialize};

use super::{
    faces::{Face, Part},
    groups::{KINDS, Kind, Known, One, Whose, examples, grouped},
    records::{Key, Records, hex},
};
use crate::{
    kept::{Entry, Kept},
    photos::Shot,
    problem::Result,
    saved::Saved,
};

/// How many numbers a person's face is described by, and a pet.
const PERSON: usize = 128;
const PET: usize = 512;
/// What a record has before those: which face of its photo it is, of what kind, how sure that is, and its part.
const HEAD: usize = 11;
/// So many faces are kept to know someone by. When two are the same, some of both are.
const EXAMPLES: usize = 16;
/// A group of fewer faces isn't told: together with another computer's, it still wouldn't be shown.
const LEAST: usize = 2;

/// Someone who has or had a name, as v0.5 keeps it with every part of it. The last change of any part counts, so
/// a computer that was off says nothing old.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Person {
    pub id: String,
    pub kind: Kind,
    pub name: String,
    pub hidden: bool,
    pub changed: u64,
    pub deleted: bool,
    /// A few of their faces, as text.
    pub examples: Vec<String>,
}

impl Person {
    /// With these too. Some of both are kept: a baby and a grown-up are far apart.
    pub fn joined(self, others: &[String]) -> Self {
        let half = others.iter().take(EXAMPLES / 2).cloned();
        Self { examples: half.chain(self.examples).take(EXAMPLES).collect(), ..self }
    }
}

/// Faces from text that may come from another computer: those that aren't any are left out.
pub fn read(kind: Kind, examples: &[String]) -> Vec<Vec<u8>> {
    let length = if kind == Kind::Person { PERSON } else { PET };
    examples.iter().filter_map(|own| BASE64.decode(own).ok()).filter(|own| own.len() == length).collect()
}

/// Someone who's in photos of a computer, for putting them together with those of the others.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Found {
    /// The first of their faces that was found: they go by it as long as they have no name.
    pub face: String,
    /// The ID of who it is.
    pub person: Option<String>,
    pub kind: Kind,
    pub examples: Vec<String>,
    /// How many photos they're in.
    pub count: usize,
    /// The face that shows them best, and how well.
    pub cover: String,
    pub shows: f32,
}

struct Own {
    face: u8,
    kind: Kind,
    sure: f32,
    part: Part,
    numbers: Vec<u8>,
}

fn record(own: &Face, nth: usize) -> Vec<u8> {
    let part = [own.part.left, own.part.top, own.part.width, own.part.height].map(|own| (own * 65535.).round() as u16);
    let kind = KINDS.iter().position(|kind| *kind == own.kind).unwrap_or_default();
    let head = [nth as u8, kind as u8, (own.sure * 255.).round() as u8];
    head.into_iter().chain(part.into_iter().flat_map(u16::to_le_bytes)).chain(own.numbers.iter().copied()).collect()
}

/// `None` for one that a newer Drive made of something else.
fn face_of(record: &[u8]) -> Option<Own> {
    let (head, numbers) = record.split_at(HEAD);
    let [left, top, width, height] = [3, 5, 7, 9].map(|at| f32::from(u16::from_le_bytes([head[at], head[at + 1]])) / 65535.);
    let part = Part { left, top, width, height };
    Some(Own { face: head[0], kind: *KINDS.get(usize::from(head[1]))?, sure: f32::from(head[2]) / 255., part, numbers: numbers.into() })
}

type Id = (Key, u8);

fn say((key, face): &Id) -> String {
    format!("{}-{face}", hex(key))
}

fn id_of(text: &str) -> Option<Id> {
    let (key, face) = text.split_once('-')?;
    let key: Option<Vec<u8>> = (0..key.len() / 2).map(|at| u8::from_str_radix(key.get(at * 2..at * 2 + 2)?, 16).ok()).collect();
    Some((key?.try_into().ok()?, face.parse().ok()?))
}

/// What whose they are is worked out of.
#[derive(Default, PartialEq)]
struct Of {
    shots: Vec<Shot>,
    persons: Vec<Person>,
    nots: Vec<Entry>,
    /// Of the faces.
    version: usize,
}

struct Group {
    found: Found,
    faces: Vec<Id>,
}

/// Whose the faces are.
#[derive(Default)]
pub struct Everyone {
    of: Of,
    groups: Vec<Group>,
    /// The place of its photo in `of`, and where it is in that.
    at: HashMap<Id, (usize, Part)>,
}

impl Everyone {
    fn new(of: Of, faces: Vec<(usize, Own)>) -> Self {
        let mut nots: HashMap<(&str, &str, u32), Vec<&str>> = HashMap::new();
        for own in of.nots.iter().filter(|own| own.trash.is_none()) {
            if let (Some(face), Some(person)) = (own.face, &own.person) {
                nots.entry((&own.place, &own.path, face)).or_default().push(person);
            }
        }
        let who: Vec<_> = of.persons.iter().filter(|own| !own.deleted).collect();
        let known: Vec<_> = who.iter().map(|own| Known { id: &own.id, kind: own.kind, examples: read(own.kind, &own.examples) }).collect();
        let one = |(shot, own): &(usize, Own)| {
            let shot = &of.shots[*shot];
            nots.get(&(shot.place.as_str(), shot.path.as_str(), own.face.into())).cloned().unwrap_or_default()
        };
        let all: Vec<_> = faces.iter().map(|own| One { kind: own.1.kind, numbers: &own.1.numbers, not: one(own) }).collect();
        // In the order that the first face of each was found
        let (mut order, mut groups) = (Vec::new(), HashMap::<Whose, Vec<_>>::new());
        for (own, whose) in faces.iter().zip(grouped(&all, &known)) {
            let Some(whose) = whose else { continue };
            groups.entry(whose).or_insert_with(|| {
                order.push(whose);
                Vec::new()
            });
            groups.entry(whose).or_default().push(own);
        }
        let id = |own: &(usize, Own)| (of.shots[own.0].key, own.1.face);
        let group = |whose: &Whose| {
            let some = &groups[whose];
            let person = if let Whose::Known(at) = whose { Some(who[*at].id.clone()) } else { None };
            if person.is_none() && some.len() < LEAST {
                return None;
            }
            // A sure one that fills a fair part of its photo shows whose it is
            let shows = |own: &Own| own.sure * ((own.part.width * own.part.height).sqrt() * 4.).min(1.);
            let cover = some.iter().rev().max_by(|a, b| shows(&a.1).total_cmp(&shows(&b.1)))?;
            let numbers: Vec<_> = some.iter().map(|own| own.1.numbers.as_slice()).collect();
            let found = Found {
                face: say(&id(some[0])),
                person,
                kind: some[0].1.kind,
                examples: examples(&numbers).into_iter().map(|at| BASE64.encode(numbers[at])).collect(),
                count: some.iter().map(|own| own.0).collect::<HashSet<_>>().len(),
                cover: say(&id(cover)),
                shows: shows(&cover.1),
            };
            Some(Group { found, faces: some.iter().map(|own| id(own)).collect() })
        };
        let groups = order.iter().filter_map(group).collect();
        let at = faces.iter().map(|own| (id(own), (own.0, own.1.part))).collect();
        Self { groups, at, of }
    }

    pub fn found(&self) -> Vec<Found> {
        self.groups.iter().map(|own| own.found.clone()).collect()
    }

    pub fn persons(&self) -> Vec<Person> {
        self.of.persons.clone()
    }

    /// The photos that someone with a name is in.
    pub fn of_person(&self, id: &str) -> HashSet<Key> {
        self.of(|own| own.found.person.as_deref() == Some(id))
    }

    /// Those that whoever has any of these faces is in.
    pub fn of_faces(&self, faces: &[String]) -> HashSet<Key> {
        let faces: Vec<_> = faces.iter().filter_map(|own| id_of(own)).collect();
        self.of(|own| faces.iter().any(|face| own.faces.contains(face)))
    }

    fn of(&self, is: impl Fn(&Group) -> bool) -> HashSet<Key> {
        self.groups.iter().filter(|own| is(own)).flat_map(|own| &own.faces).map(|own| own.0).collect()
    }

    /// Who's in this photo, whoever is in the most photos first.
    pub fn names(&self, place: &str, path: &str) -> Vec<String> {
        let Some(key) = self.of.shots.iter().find(|own| own.place == place && own.path == path).map(|own| own.key) else { return Vec::new() };
        let mut some: Vec<_> = self.groups.iter().filter(|own| own.faces.iter().any(|own| own.0 == key)).collect();
        some.sort_by_key(|own| std::cmp::Reverse(own.found.count));
        let person = |own: &Group| self.of.persons.iter().find(|person| Some(&person.id) == own.found.person.as_ref());
        some.into_iter().filter_map(person).filter(|own| !own.hidden && !own.name.is_empty()).map(|own| own.name.clone()).collect()
    }

    /// The photo that a face is in, where, and which of its faces that is.
    pub fn face(&self, id: &str) -> Option<(&Shot, Part, u8)> {
        let id = id_of(id)?;
        self.at.get(&id).map(|own| (&self.of.shots[own.0], own.1, id.1))
    }

    /// Their faces in one photo.
    fn faces_in(&self, person: &str, place: &str, path: &str) -> Vec<u8> {
        let own = self.groups.iter().filter(|own| own.found.person.as_deref() == Some(person)).flat_map(|own| &own.faces);
        let is_there = |id: &&Id| self.at.get(id).is_some_and(|own| (self.of.shots[own.0].place.as_str(), self.of.shots[own.0].path.as_str()) == (place, path));
        own.filter(is_there).map(|own| own.1).collect()
    }
}

pub struct People {
    people: Records,
    pets: Records,
    persons: Saved<Person>,
    /// The faces that aren't who they look like, as someone said.
    pub nots: Arc<Kept>,
    /// It goes up when faces come or go.
    version: AtomicUsize,
    /// As they were last.
    everyone: Mutex<Arc<Everyone>>,
}

impl People {
    pub fn new(data: &Path) -> Self {
        let faces = data.join("photo-faces");
        Self {
            people: Records::new(faces.join("people"), HEAD + PERSON),
            pets: Records::new(faces.join("pets"), HEAD + PET),
            persons: Saved::new(data.join("people.json")),
            nots: Arc::new(Kept::new(data.join("not-people.json"))),
            version: AtomicUsize::new(1),
            everyone: Mutex::default(),
        }
    }

    pub fn add(&self, place: &str, key: Key, faces: &[Face]) -> io::Result<()> {
        let records = |is_person: bool| {
            let some = faces.iter().enumerate().filter(|own| (own.1.kind == Kind::Person) == is_person);
            some.map(|(nth, own)| record(own, nth)).collect::<Vec<_>>()
        };
        self.people.add(place, key, records(true).iter().map(Vec::as_slice))?;
        self.pets.add(place, key, records(false).iter().map(Vec::as_slice))?;
        self.version.fetch_add(1, Relaxed);
        Ok(())
    }

    /// Lets go of the faces of other photos of this place.
    pub fn keep(&self, place: &str, keys: &HashSet<Key>) -> io::Result<()> {
        self.version.fetch_add(1, Relaxed);
        self.people.keep(place, keys)?;
        self.pets.keep(place, keys)
    }

    /// The same for other places.
    pub fn keep_places(&self, places: &[String]) -> io::Result<()> {
        self.people.keep_places(places)?;
        self.pets.keep_places(places)
    }

    /// Forgets every face, and everyone's name with them.
    pub fn clear(&self) -> Result<()> {
        self.version.fetch_add(1, Relaxed);
        self.people.clear()?;
        self.pets.clear()?;
        self.persons.change(Vec::clear)?;
        self.nots.clear()
    }

    /// Whose the faces in these photos are now. With tens of thousands of them it takes seconds when anything is
    /// different.
    pub fn everyone(&self, mut shots: Vec<Shot>) -> Result<Arc<Everyone>> {
        shots.sort_by(|a, b| (&a.place, &a.path).cmp(&(&b.place, &b.path)));
        let mut last = self.everyone.lock().unwrap_or_else(PoisonError::into_inner);
        let of = Of { shots, persons: self.persons.all()?, nots: self.nots.all()?, version: self.version.load(Relaxed) };
        if last.of != of {
            let faces = self.faces(&of.shots)?;
            *last = Arc::new(Everyone::new(of, faces));
        }
        Ok(last.clone())
    }

    /// Those in these photos, by the place of the photo in the list. They're in the order they were found.
    fn faces(&self, shots: &[Shot]) -> io::Result<Vec<(usize, Own)>> {
        let (mut all, mut seen) = (Vec::new(), HashSet::new());
        for place in shots.iter().map(|own| own.place.as_str()).collect::<BTreeSet<_>>() {
            let here: HashMap<_, _> = shots.iter().enumerate().filter(|own| own.1.place == place).map(|(at, own)| (own.key, at)).collect();
            for records in [&self.people, &self.pets] {
                for (key, record) in records.all(place)?.iter() {
                    // A photo that a stop had looked at again has its faces twice
                    if let (Some(shot), Some(own)) = (here.get(&key), face_of(record))
                        && seen.insert((*shot, own.face))
                    {
                        all.push((*shot, own));
                    }
                }
            }
        }
        Ok(all)
    }

    /// What a person is now, unless a later change is known.
    pub fn set(&self, person: &Person) -> Result<()> {
        self.persons.change(|all| match all.iter_mut().find(|own| own.id == person.id) {
            Some(own) if own.changed >= person.changed => {}
            Some(own) => own.clone_from(person),
            None => all.push(person.clone()),
        })
    }

    /// These photos aren't of this person.
    pub fn not(&self, shots: Vec<Shot>, place: &str, paths: &[String], person: &str) -> Result<()> {
        let everyone = self.everyone(shots)?;
        let faces = paths.iter().flat_map(|path| everyone.faces_in(person, place, path).into_iter().map(move |face| (path.clone(), face)));
        self.nots.not(place, faces.collect(), person)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    fn shot(path: &str) -> Shot {
        Shot { place: "drive".into(), path: path.into(), key: super::super::records::key_of(path, 10, 1.), taken: 1 }
    }

    fn shots(paths: &[&str]) -> Vec<Shot> {
        paths.iter().map(|own| shot(own)).collect()
    }

    /// What someone looks like: each is as far from the others as can be.
    fn looks(who: usize) -> Vec<u8> {
        (0..PERSON).map(|at| if at == who { 127 } else { 0 }).collect()
    }

    fn face(who: usize, width: f32) -> Face {
        Face { kind: Kind::Person, part: Part { left: 0.1, top: 0.2, width, height: 0.3 }, sure: 0.9, numbers: looks(who) }
    }

    fn mia(changed: u64) -> Person {
        let examples = vec![BASE64.encode(looks(1))];
        Person { id: "mia".into(), kind: Kind::Person, name: "Mia".into(), hidden: false, changed, deleted: false, examples }
    }

    fn found(people: &People, paths: &[&str]) -> Vec<(Option<String>, usize)> {
        people.everyone(shots(paths)).unwrap().found().into_iter().map(|own| (own.person, own.count)).collect()
    }

    #[test]
    fn a_name_finds_its_faces_in_new_photos_too() {
        let dir = tempfile::tempdir().unwrap();
        let people = People::new(dir.path());
        people.add("drive", shot("a").key, &[face(2, 0.2), face(1, 0.2)]).unwrap();
        people.add("drive", shot("b").key, &[face(1, 0.5)]).unwrap();
        assert_eq!(found(&people, &["a", "b"]), [(None, 2)]);
        people.set(&mia(5)).unwrap();
        people.add("drive", shot("c").key, &[face(1, 0.2)]).unwrap();
        let again = People::new(dir.path());
        assert_eq!(found(&again, &["a", "b", "c"]), [(Some("mia".into()), 3)]);
        // The largest face shows her, and says where it is
        let all = again.everyone(shots(&["a", "b", "c"])).unwrap();
        let (own, part, _) = all.face(&all.found()[0].cover).unwrap();
        assert!(own.path == "b" && (part.width - 0.5).abs() < 0.001);
        assert_eq!((all.names("drive", "a"), all.of_person("mia").len()), (vec!["Mia".to_string()], 3));
        assert_eq!(all.of_faces(&[all.found()[0].face.clone()]).len(), 3);
        assert!(all.face("7-7").is_none());
    }

    #[test]
    fn the_last_change_counts_and_one_without_a_name_is_nobody_again() {
        let dir = tempfile::tempdir().unwrap();
        let people = People::new(dir.path());
        people.add("drive", shot("a").key, &[face(1, 0.2)]).unwrap();
        people.add("drive", shot("b").key, &[face(1, 0.2)]).unwrap();
        people.set(&Person { deleted: true, ..mia(9) }).unwrap();
        // A computer that was off says what was true before
        people.set(&mia(5)).unwrap();
        assert_eq!(found(&people, &["a", "b"]), [(None, 2)]);
        // Photos that went take their faces along
        people.keep("drive", &[shot("a").key].into()).unwrap();
        assert_eq!(people.faces(&shots(&["a", "b"])).unwrap().len(), 1);
        people.clear().unwrap();
        assert!(people.everyone(shots(&["a"])).unwrap().persons().is_empty());
    }

    #[test]
    fn a_photo_that_isnt_theirs_stays_away_from_them_wherever_it_goes() {
        let dir = tempfile::tempdir().unwrap();
        // As v0.5 left it
        fs::write(dir.path().join("not-people.json"), r#"[{"place":"drive","path":"b","face":0,"person":"mia"}]"#).unwrap();
        fs::write(dir.path().join("people.json"), serde_json::to_string(&[mia(5)]).unwrap()).unwrap();
        let people = People::new(dir.path());
        for path in ["a", "b", "c", "d"] {
            people.add("drive", shot(path).key, &[face(1, 0.2)]).unwrap();
        }
        let hers = |paths: &[&str]| {
            let all = people.everyone(shots(paths)).unwrap();
            paths.iter().filter(|own| all.of_person("mia").contains(&shot(own).key)).map(|own| (*own).to_string()).collect::<Vec<_>>()
        };
        assert_eq!(hers(&["a", "b", "c"]), ["a", "c"]);
        people.nots.moved(("drive", "b"), ("drive", "d")).unwrap();
        assert_eq!(hers(&["a", "c", "d"]), ["a", "c"]);
        people.not(shots(&["a", "c", "d"]), "drive", &["c".into()], "mia").unwrap();
        assert_eq!(hers(&["a", "c", "d"]), ["a"]);
        let said: serde_json::Value = serde_json::from_str(&fs::read_to_string(dir.path().join("not-people.json")).unwrap()).unwrap();
        assert_eq!(said[0], serde_json::json!({"place": "drive", "path": "c", "face": 0, "person": "mia"}));
    }

    #[test]
    fn some_faces_of_both_are_kept_when_two_are_the_same() {
        let named = |from: usize, count: usize| (from..from + count).map(|own| own.to_string()).collect::<Vec<_>>();
        let both = Person { examples: named(0, 10), ..mia(1) }.joined(&named(20, 12));
        assert_eq!(both.examples, [named(20, 8), named(0, 8)].concat());
    }
}
