//! What went wrong with a file.
pub use paper::problem::{Problem, Result};

use crate::WORDS;

/// One in Drive's own words.
pub fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}
