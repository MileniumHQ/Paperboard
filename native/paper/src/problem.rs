//! What went wrong, to be said to whoever wanted it in their language.
use std::{
    fmt::{self, Display},
    io,
    sync::LazyLock,
};

use crate::{lang::Strings, message::WORDS};

#[derive(Clone)]
pub struct Problem {
    /// Of its words, in `errors`.
    pub key: &'static str,
    words: &'static LazyLock<Strings>,
    names: Vec<(&'static str, String)>,
}

pub type Result<T, E = Problem> = std::result::Result<T, E>;

impl Problem {
    /// In the words of the program it's from.
    pub fn new(words: &'static LazyLock<Strings>, key: &'static str) -> Self {
        Self { key, words, names: Vec::new() }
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

    /// The same about this file.
    pub fn of(self, name: impl Display) -> Self {
        self.with("name", name)
    }

    pub fn say(&self, lang: &str) -> String {
        let names: Vec<_> = self.names.iter().map(|(name, value)| (*name, value as &dyn Display)).collect();
        self.words.get(lang, &format!("errors.{}", self.key), &names)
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
        (self.key, &self.names) == (other.key, &other.names)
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
