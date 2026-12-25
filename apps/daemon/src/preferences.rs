//! How Paperboard looks and starts on this computer.
use std::{io, path::Path};

use paper::{Preferences, store};
use serde::Deserialize;

/// v0.5's, which it reads again if someone goes back to it.
const FILE: &str = "local/app-settings.json";

#[derive(Deserialize)]
struct Kept {
    #[serde(flatten)]
    own: Preferences,
    /// Before v0.5 it was one for both of what it became.
    #[serde(default, rename = "reducedMotion")]
    still: bool,
}

pub fn load(home: &Path) -> io::Result<Preferences> {
    let Some(Kept { mut own, still }) = store::load(&home.join(FILE))? else { return Ok(Preferences::default()) };
    if still {
        own.disable_animations.get_or_insert(true);
        own.disable_blur.get_or_insert(true);
    }
    Ok(own)
}

pub fn save(home: &Path, preferences: &Preferences) -> io::Result<()> {
    store::save(&home.join(FILE), preferences)
}
