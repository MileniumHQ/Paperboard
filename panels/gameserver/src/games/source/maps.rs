//! The maps that a server has.
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::Path,
};

use anyhow::{Context, Result, ensure};
use tokio::task::spawn_blocking;

use super::{Pictures, Source, cycle, files, options::MAP, people::Game, second, vpk, wiki};
use crate::{
    WORDS,
    games::{Cycles, Endpoints, Its, Levels, Pending, Stock, steam::workshop::is_id},
    words::{Level, Live},
};

/// What one is called that players made, before the number that it has in the Workshop.
pub const SHARED: &str = "workshop/";

/// Those that nobody plays: one is behind the menu, and the other for looking at things.
const HIDDEN: [&str; 2] = ["background01", "itemtest"];

fn is_hidden(map: &str) -> bool {
    HIDDEN.contains(&map) || second::is_hidden(map)
}
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
const PICTURE_MOST: usize = 4 << 20;

/// Whether a map can be called this, so that it's safe in a command and leads nowhere else.
pub fn is_name(name: &str) -> bool {
    name.strip_prefix(SHARED).is_some_and(is_id) || is_file(name)
}

fn is_file(name: &str) -> bool {
    (1..=64).contains(&name.len()) && name.bytes().all(|own| own.is_ascii_alphanumeric() || b"_-".contains(&own))
}

/// What it's called here: a server that plays one of the Workshop's says `workshop/<file>.ugc<item>`.
pub fn plain(name: &str) -> String {
    let item = name.strip_prefix(SHARED).and_then(|own| own.rsplit_once(".ugc")).filter(|(_, item)| is_id(item));
    item.map_or_else(|| name.into(), |(_, item)| format!("{SHARED}{item}"))
}

impl Source {
    /// How it's played, by its name among the words.
    pub fn mode_of(&self, map: &str) -> Option<&'static str> {
        let (start, _) = map.split_once('_')?;
        self.modes.iter().find(|(own, _)| own.eq_ignore_ascii_case(start)).map(|(_, mode)| *mode)
    }

    /// All that it can play.
    pub fn names(&self, its: &Its) -> Result<BTreeSet<String>> {
        let mut all = self.files(its)?;
        if self.workshop.is_some() {
            all.extend(cycle::shared(its.saved, its.lang)?.iter().map(|own| own.name()));
        }
        Ok(all)
    }

    /// Those that have a file here, of the game and that someone added.
    fn files(&self, its: &Its) -> Result<BTreeSet<String>> {
        let (game, ending) = (self.game(its.folder), if self.second { ".vpk" } else { ".bsp" });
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
                let name = file.to_str().and_then(|own| own.strip_suffix(ending)).filter(|own| is_file(own) && !is_hidden(own));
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
        Some(plain(&Game::of(live).map)).filter(|own| !own.is_empty())
    }

    fn is_name(&self, name: &str) -> bool {
        is_name(name)
    }

    fn read(&self, its: &Its) -> Result<Stock> {
        let mut own = Stock { all: self.files(its)?.into_iter().map(|name| self.about(&name)).collect(), cycle: None };
        if self.workshop.is_some() {
            own.all.extend(cycle::shared(its.saved, its.lang)?.into_iter().map(cycle::Shared::level));
            own.cycle = Some(cycle::read(self, its)?);
        }
        Ok(own)
    }

    fn about(&self, name: &str) -> Level {
        let shared = name.starts_with(SHARED);
        let mode = if shared { cycle::SHARED_MODE } else { self.mode_of(name).unwrap_or_default() };
        Level { name: name.into(), mode: mode.into(), shared, ..Default::default() }
    }

    fn titles(&self, endpoints: &Endpoints) -> Option<Pending<BTreeMap<String, String>>> {
        let own = self.whole();
        let Some(Pictures::Wiki(wiki)) = &own.pictures else { return None };
        let endpoints = endpoints.clone();
        Some(Box::pin(async move {
            let mut titles = wiki::listed(wiki, &endpoints).await?.titles.clone();
            // It says how they're played where two have one name, which is said beside it here
            for (name, title) in &mut titles {
                let mode = own.mode_of(name).map(|own| WORDS.get("en", &format!("levels.source.modes.{own}"), &[]));
                if let Some(short) = mode.and_then(|mode| title.strip_suffix(&format!(" ({mode})"))) {
                    *title = short.into();
                }
            }
            Ok(titles)
        }))
    }

    fn credit(&self) -> Option<&'static str> {
        if let Some(Pictures::Wiki(own)) = &self.pictures { Some(own.link) } else { None }
    }

    fn cycles(&self) -> Option<&'static dyn Cycles> {
        self.workshop.map(|_| self.whole() as &dyn Cycles)
    }

    fn picture(&self, folder: &Path, name: &str, endpoints: &Endpoints) -> Option<Pending<Option<Vec<u8>>>> {
        let (game, name) = (self.game(folder), name.to_string());
        let (archive, path, loose) = match self.whole().pictures.as_ref()? {
            &Pictures::Its { archive, path, loose } => (archive, path, loose),
            Pictures::Wiki(wiki) => {
                let endpoints = endpoints.clone();
                return Some(Box::pin(async move {
                    match wiki::listed(wiki, &endpoints).await?.pictures.get(&name.to_lowercase()) {
                        Some(address) => Ok(Some(fetch::bytes(address).await?)),
                        None => Ok(None),
                    }
                }));
            }
        };
        Some(Box::pin(async move {
            spawn_blocking(move || {
                let loose = loose.map(|own| game.join(own.replace("{map}", &name)));
                let mut file = match loose.filter(|own| own.is_file()) {
                    Some(own) => Some(fs::read(&own).with_context(|| own.display().to_string())?),
                    None => vpk::open(&game.join(archive))?.file(&path.replace("{map}", &name))?,
                };
                if path.ends_with(second::COMPILED) {
                    file = file.map(|own| second::picture(&own).map(<[u8]>::to_vec).with_context(|| format!("{name}'s picture isn't one"))).transpose()?;
                }
                let is_one = |own: &Vec<u8>| own.starts_with(PNG) && own.len() <= PICTURE_MOST;
                ensure!(file.as_ref().is_none_or(is_one), "{name}'s picture isn't one");
                Ok(file)
            })
            .await?
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_leads_nowhere_else() {
        for own in ["ctf_2fort", "workshop/454118349"] {
            assert!(is_name(own), "{own}");
        }
        for own in ["", "../x", "workshop/", "workshop/0", "workshop/../x", "workshop/cp_a.ugc5", "a;quit"] {
            assert!(!is_name(own), "{own}");
        }
        assert_eq!(plain("workshop/cp_glassworks_rc7a.ugc454118349"), "workshop/454118349");
        assert_eq!((plain("workshop/cp_a"), plain("koth_a.ugc5")), ("workshop/cp_a".into(), "koth_a.ugc5".into()));
    }
}
