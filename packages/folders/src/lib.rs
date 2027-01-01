//! A folder on this computer that people see through a window, for any panel that has one: Drive's places, or
//! where a server's files are.
mod bring;
mod folder;
mod listing;
pub mod sync;
mod window;
mod zip;

use std::sync::LazyLock;

use paper::{
    lang::Strings,
    problem::{Problem, Result},
    strings,
};

pub use bring::*;
pub use folder::*;
pub use listing::*;
pub use window::*;
pub use zip::{pack, zip};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// One in the words for folders.
pub fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}
