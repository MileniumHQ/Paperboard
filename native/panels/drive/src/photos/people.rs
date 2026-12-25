//! The people and pets in every computer's photos. Each computer puts its own faces together, and a window joins
//! what they found: whoever has a name by who that is, the others by how alike they are. Names are told to every
//! computer, and the last change counts, so one that was off catches up.
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap},
};

use paper::everywhere::key;

use super::{dates::fold, made::Sums, which::Which};
use crate::{
    WORDS, now,
    problem::Result,
    recognize::{Found, Kind, Person, is_same, read},
    words::FACE,
};

/// Someone without a name shows once they're in so many photos.
const LEAST: usize = 3;

/// Someone who's in photos of any computer, named or not.
#[derive(Clone, Debug, PartialEq)]
pub struct Someone {
    pub person: Option<Person>,
    pub kind: Kind,
    pub count: usize,
    /// The face that shows them, by what it's fetched by.
    pub cover: String,
    /// What they go by on each computer without a name.
    faces: Vec<String>,
    examples: Vec<String>,
}

impl Someone {
    /// Empty when they have none.
    pub fn name(&self) -> &str {
        self.person.as_ref().map_or("", |own| &own.name)
    }

    pub fn is_hidden(&self) -> bool {
        self.person.as_ref().is_some_and(|own| own.hidden)
    }

    pub fn which(&self) -> Which {
        match &self.person {
            Some(own) => Which::Person(own.id.clone()),
            None => Which::Faces(self.faces.clone()),
        }
    }

    /// Also by a face of theirs, as they went by before they had a name.
    pub fn is(&self, which: &Which) -> bool {
        match which {
            Which::Person(id) => self.person.as_ref().is_some_and(|own| own.id == *id),
            Which::Faces(faces) => self.faces.iter().any(|own| faces.contains(own)),
            _ => false,
        }
    }

    /// What they're called, those without a name too.
    pub fn called(&self, lang: &str) -> String {
        match (self.name(), self.kind) {
            ("", Kind::Person) => WORDS.get(lang, "people.someone", &[]),
            ("", _) => WORDS.get(lang, "people.aPet", &[]),
            (name, _) => name.into(),
        }
    }

    pub fn icon(&self) -> &'static str {
        if self.kind == Kind::Person { "person" } else { "pets" }
    }
}

/// What someone said in a window, until the computers say the same.
#[derive(Default)]
pub struct Said {
    persons: Vec<Person>,
    /// Who someone is now, by the ID or the faces they had.
    became: HashMap<String, String>,
}

impl Said {
    /// Keeps what a person is now. One without a name becomes a person with this.
    pub fn keep(&mut self, of: &Someone, change: impl FnOnce(Person) -> Person) -> Result<()> {
        let before = match &of.person {
            Some(own) => own.clone(),
            None => {
                let (id, examples) = (folders::random(16)?, of.examples.clone());
                let own = Person { id, kind: of.kind, name: String::new(), hidden: false, changed: 0, deleted: false, examples };
                self.become_(of, &own.id);
                own
            }
        };
        // The last change counts, also when a clock is behind
        let changed = now().max(before.changed + 1);
        let next = Person { changed, ..change(before) };
        self.persons.retain(|own| own.id != next.id);
        self.persons.push(next);
        Ok(())
    }

    /// They're the same as another, who has a name.
    pub fn merge(&mut self, of: &Someone, into: &Someone) -> Result<()> {
        let Some(person) = &into.person else { return Ok(()) };
        self.become_(of, &person.id);
        self.keep(into, |own| own.joined(&of.examples))?;
        if of.person.is_some() { self.keep(of, |own| Person { deleted: true, ..own }) } else { Ok(()) }
    }

    fn become_(&mut self, of: &Someone, id: &str) {
        let had = of.faces.iter().chain(of.person.as_ref().map(|own| &own.id));
        self.became.extend(had.map(|own| (own.clone(), id.into())));
    }

    /// Who this one is now, if they became someone else.
    pub fn now(&self, id: &str) -> Option<&String> {
        self.became.get(id)
    }
}

/// What's last known of everyone who has or had a name, by their ID.
pub type Persons<'a> = BTreeMap<&'a str, &'a Person>;

pub fn persons<'a>(sums: &'a Sums, said: &'a Said) -> Persons<'a> {
    let mut all = Persons::new();
    for own in sums.iter().flat_map(|(_, sum)| &sum.persons).chain(&said.persons) {
        let known = all.entry(&own.id).or_insert(own);
        if own.changed > known.changed {
            *known = own;
        }
    }
    all
}

/// The computers that don't know the last of someone. Each finds a person among its own faces, so it has to.
pub fn behind(sums: &Sums, persons: &Persons) -> Vec<(String, Person)> {
    let of = |(id, sum): &(String, super::Sum)| {
        let known: HashMap<_, _> = sum.persons.iter().map(|own| (own.id.as_str(), own.changed)).collect();
        let untold = persons.values().filter(|own| known.get(own.id.as_str()).is_none_or(|changed| *changed < own.changed));
        untold.map(|own| (id.clone(), Person::clone(own))).collect::<Vec<_>>()
    };
    sums.iter().flat_map(of).collect()
}

struct Joined<'a> {
    person: Option<&'a Person>,
    parts: Vec<(&'a str, &'a Found)>,
    examples: Vec<Vec<u8>>,
}

/// Everyone in the photos, those with a name first.
pub fn everyone(sums: &Sums, said: &Said, persons: &Persons) -> Vec<Someone> {
    let mut parts: Vec<_> = sums.iter().flat_map(|(id, sum)| sum.found.iter().map(move |own| (id.as_str(), own))).collect();
    // The biggest first: the others join them
    parts.sort_by_key(|own| Reverse(own.1.count));
    let mut all: Vec<Joined> = Vec::new();
    for part in parts {
        let (computer, own) = part;
        let id = own.person.as_ref().unwrap_or(&own.face);
        let person = persons.get(said.now(id).unwrap_or(id).as_str()).copied().filter(|own| !own.deleted);
        let examples = if person.is_some() { Vec::new() } else { read(own.kind, &own.examples) };
        let same = all.iter_mut().find(|one| match (one.person, person) {
            (Some(one), Some(person)) => one.id == person.id,
            (None, None) => {
                let first = one.parts[0].1;
                first.kind == own.kind && one.parts.iter().all(|part| part.0 != computer) && is_same(own.kind, &one.examples, &examples)
            }
            _ => false,
        });
        match same {
            Some(one) => one.parts.push(part),
            None => all.push(Joined { person, parts: vec![part], examples }),
        }
    }
    let someone = |own: Joined| {
        let cover = own.parts.iter().max_by(|a, b| a.1.shows.total_cmp(&b.1.shows))?;
        let one = Someone {
            person: own.person.cloned(),
            kind: own.person.map_or(own.parts[0].1.kind, |own| own.kind),
            count: own.parts.iter().map(|own| own.1.count).sum(),
            cover: key(cover.0, &format!("{FACE}/{}", cover.1.cover)),
            faces: own.parts.iter().map(|own| own.1.face.clone()).collect(),
            examples: own.parts.iter().flat_map(|own| &own.1.examples).cloned().collect(),
        };
        (one.person.is_some() || one.count >= LEAST).then_some(one)
    };
    let mut all: Vec<_> = all.into_iter().filter_map(someone).collect();
    all.sort_by(|a, b| {
        let order = |own: &Someone| (own.name().is_empty(), Reverse(own.count));
        order(a).cmp(&order(b)).then_with(|| a.faces.cmp(&b.faces))
    });
    all
}

/// Whoever else has this name already.
pub fn with_name<'a>(all: &'a [Someone], of: &Someone, name: &str) -> Option<&'a Someone> {
    others(all, of, name).into_iter().find(|own| fold(own.name()) == fold(name))
}

/// Those of the same kind who have a name that has this in it. The name they have themselves is in all.
pub fn others<'a>(all: &'a [Someone], of: &Someone, typed: &str) -> Vec<&'a Someone> {
    let typed = if typed == of.name() { String::new() } else { fold(typed) };
    let is_other = |own: &&Someone| !own.is_hidden() && !own.name().is_empty() && own.kind == of.kind && own.which() != of.which();
    all.iter().filter(is_other).filter(|own| fold(own.name()).contains(&typed)).collect()
}
