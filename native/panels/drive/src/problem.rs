//! What went wrong with a file, to be said to whoever wanted it in their language.
use std::{fmt::Display, io};

use crate::WORDS;

#[derive(Debug, PartialEq)]
pub struct Problem {
    /// Of its words, in `errors`.
    pub key: &'static str,
    names: Vec<(&'static str, String)>,
}

pub type Result<T, E = Problem> = std::result::Result<T, E>;

impl Problem {
    pub fn new(key: &'static str) -> Self {
        Self { key, names: Vec::new() }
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
        WORDS.get(lang, &format!("errors.{}", self.key), &names)
    }
}

/// The system's own words only where there are none here.
impl From<io::Error> for Problem {
    fn from(error: io::Error) -> Self {
        Self::new(match error.kind() {
            io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => "gone",
            io::ErrorKind::PermissionDenied => "notAllowed",
            io::ErrorKind::ReadOnlyFilesystem => "readOnly",
            io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => "diskFull",
            _ => return Self::new("system").with("error", error),
        })
    }
}
