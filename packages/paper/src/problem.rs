//! What went wrong, to be said to whoever wanted it in their language.
use std::{
    fmt::{self, Display},
    io,
    sync::LazyLock,
};

use crate::{
    lang::Strings,
    message::{WORDS, Words},
};

#[derive(Clone)]
pub struct Problem {
    /// Of its words, in `errors`.
    pub key: &'static str,
    words: &'static LazyLock<Strings>,
    names: Vec<(&'static str, String)>,
    /// What's behind it, said in the same language.
    why: Vec<(&'static str, Self)>,
}

pub type Result<T, E = Problem> = std::result::Result<T, E>;

impl Problem {
    /// In the words of the program it's from.
    pub fn new(words: &'static LazyLock<Strings>, key: &'static str) -> Self {
        Self { key, words, names: Vec::new(), why: Vec::new() }
    }

    /// In the words of something that has none here.
    pub fn system(error: impl Display) -> Self {
        Self::new(&WORDS, "system").with("error", error)
    }

    pub fn gone() -> Self {
        Self::new(&WORDS, "gone")
    }

    /// With what goes in its words.
    pub fn with(mut self, name: &'static str, value: impl Display) -> Self {
        self.names.push((name, value.to_string()));
        self
    }

    /// With another problem that goes in its words.
    pub fn because(mut self, name: &'static str, why: Self) -> Self {
        self.why.push((name, why));
        self
    }

    /// The same about this file.
    pub fn of(self, name: impl Display) -> Self {
        let key = if self.key == "gone" && std::ptr::eq(self.words, &raw const WORDS) { "goneNamed" } else { self.key };
        Self { key, ..self }.with("name", name)
    }

    /// What it was given for this, when that's the same in every language.
    pub fn named(&self, name: &str) -> Option<&str> {
        self.names.iter().find(|(own, _)| *own == name).map(|(_, value)| value.as_str())
    }

    pub fn say(&self, lang: &str) -> String {
        let why: Vec<_> = self.why.iter().map(|(name, why)| (*name, why.say(lang))).collect();
        let names: Vec<_> = self.names.iter().chain(&why).map(|(name, value)| (*name, value as &dyn Display)).collect();
        self.words.get(lang, &format!("errors.{}", self.key), &names)
    }
}

impl From<&Problem> for Words {
    fn from(problem: &Problem) -> Self {
        problem.words.langs().map(|lang| (lang.into(), problem.say(lang))).collect()
    }
}

/// The system's own words only where there are none here.
impl From<io::Error> for Problem {
    fn from(error: io::Error) -> Self {
        Self::new(
            &WORDS,
            match error.kind() {
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => "gone",
                io::ErrorKind::PermissionDenied => "notAllowed",
                io::ErrorKind::ReadOnlyFilesystem => "readOnly",
                io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => "diskFull",
                _ => return Self::system(error),
            },
        )
    }
}

impl PartialEq for Problem {
    fn eq(&self, other: &Self) -> bool {
        (self.key, &self.names, &self.why) == (other.key, &other.names, &other.why)
    }
}

/// For the log.
impl Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.say("en"))
    }
}

impl fmt::Debug for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {self}", self.key)
    }
}

impl std::error::Error for Problem {}
