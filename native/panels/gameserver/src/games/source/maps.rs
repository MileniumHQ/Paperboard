//! The maps that a server has.
use std::{collections::BTreeSet, fs, io, path::Path};

use anyhow::{Context, Result, ensure};
use tokio::task::spawn_blocking;

use super::{Source, files, options::MAP, people::Game, vpk};
use crate::{
    WORDS,
    games::{Endpoints, Its, Levels, Pending},
    words::{Level, Live},
};

/// Those that nobody plays: one is behind the menu, and the other for looking at things.
const HIDDEN: [&str; 2] = ["background01", "itemtest"];
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
const PICTURE_MOST: usize = 4 << 20;

/// Whether a map can be called this, so that it's safe in a command and leads nowhere else.
pub fn is_name(name: &str) -> bool {
    (1..=64).contains(&name.len()) && name.bytes().all(|own| own.is_ascii_alphanumeric() || b"_-".contains(&own))
}

impl Source {
    /// By their files, those of the game and those that someone added.
    pub fn names(&self, its: &Its) -> Result<BTreeSet<String>> {
        let game = self.game(its.folder);
        let mut folders = vec![game.clone()];
        for own in self.adds {
            folders.extend(files::folders_in(&game.join(own))?);
        }
        let (mut all, mut found) = (BTreeSet::new(), false);
        for own in folders {
            let own = own.join("maps");
            let files = match fs::read_dir(&own) {
                Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => continue,
                files => files.with_context(|| own.display().to_string())?,
            };
            found = true;
            for file in files {
                let file = file?.file_name();
                let name = file.to_str().and_then(|own| own.strip_suffix(".bsp")).filter(|own| is_name(own) && !HIDDEN.contains(own));
                all.extend(name.map(String::from));
            }
        }
        ensure!(found, WORDS.get(its.lang, "source.noMaps", &[]));
        Ok(all)
    }
}

impl Levels for Source {
    fn option(&self) -> &'static str {
        MAP
    }

    fn playing(&self, live: &Live) -> Option<String> {
        Some(Game::of(live).map).filter(|own| !own.is_empty())
    }

    fn is_name(&self, name: &str) -> bool {
        is_name(name)
    }

    fn read(&self, its: &Its) -> Result<Vec<Level>> {
        Ok(self.names(its)?.into_iter().map(|name| self.about(&name)).collect())
    }

    fn about(&self, name: &str) -> Level {
        Level { name: name.into(), ..Default::default() }
    }

    fn picture(&self, folder: &Path, name: &str, _endpoints: &Endpoints) -> Option<Pending<Option<Vec<u8>>>> {
        let (own, game, name) = (self.pictures?, self.game(folder), name.to_string());
        Some(Box::pin(async move {
            spawn_blocking(move || {
                let loose = game.join(own.loose.replace("{map}", &name));
                let file = match fs::read(&loose) {
                    Err(error) if error.kind() == io::ErrorKind::NotFound => vpk::open(&game.join(own.archive))?.file(&own.path.replace("{map}", &name))?,
                    file => Some(file.with_context(|| loose.display().to_string())?),
                };
                let is_one = |own: &Vec<u8>| own.starts_with(PNG) && own.len() <= PICTURE_MOST;
                ensure!(file.as_ref().is_none_or(is_one), "{name}'s picture isn't one");
                Ok(file)
            })
            .await?
        }))
    }
}
