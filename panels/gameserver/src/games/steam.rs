//! Servers that come from Steam. Its SteamCMD gets them, changes them where they are, knows the newest there is, and
//! gets what players made from a game's Workshop.
//!
//! In a server's folder, `install` has what it got, as v0.5 has it.
mod run;
mod said;
pub mod workshop;

use std::{
    fs, io,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail, ensure};
use fetch::Trouble;
use paper::panel::Packages;
use serde_json::{Map, Value, json};

use self::run::Program;
pub use self::run::client;
use super::{Endpoints, Job, Pending, release::FOLDER};
use crate::{
    WORDS,
    words::{Newest, Setup, Step},
};

/// What anyone gets who asks for nothing else.
pub const PUBLIC: &str = "public";
/// The setting that says which build a server has.
pub const BUILD: &str = "build";
/// What the services are called that know people's pictures.
const COMMUNITY: &str = "steam-community";
/// The number of an account is this and which one it is.
const FIRST_ACCOUNT: u64 = 76_561_197_960_265_728;
/// The largest page about someone, and the largest picture.
const PAGE_MOST: usize = 256 << 10;
const PICTURE_MOST: usize = 4 << 20;

/// A server that Steam has for whoever asks.
pub struct App {
    pub id: u32,
    pub name: &'static str,
    pub branch: &'static str,
    /// What `install` has once it's all there.
    pub program: &'static str,
}

/// How a server's `install` is.
#[derive(Clone, Debug, PartialEq)]
pub struct Installed {
    pub build: String,
    /// It's all there. Something that ended halfway leaves files of two builds.
    pub whole: bool,
}

/// What Steam says is in a server's folder. `None` before there's anything.
pub fn installed(app: &App, folder: &Path) -> Result<Option<Installed>> {
    let path = folder.join(FOLDER).join(format!("steamapps/appmanifest_{}.acf", app.id));
    let text = match fs::read_to_string(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        text => text.with_context(|| path.display().to_string())?,
    };
    // One that was cut short says nothing, and Steam writes it anew
    Ok(Some(said::manifest(&text).unwrap_or(Installed { build: String::new(), whole: false })))
}

/// SteamCMD, once it's here.
pub struct Steam {
    program: Program,
    lang: String,
}

impl Steam {
    pub async fn get(packages: &Packages, lang: &str) -> Result<Self> {
        Ok(Self { program: Program::get(packages, lang).await?, lang: lang.into() })
    }

    fn say(&self, words: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
        WORDS.get(&self.lang, &format!("steam.{words}"), values)
    }

    /// The newest build there is, and how large all of it is.
    pub async fn newest(&self, app: &App) -> Result<Newest> {
        let id = app.id.to_string();
        let mut lines = Vec::new();
        let words = ["+login", "anonymous", "+app_info_update", "1", "+app_info_print", &id, "+quit"].map(String::from);
        let ended = self.program.run(&words, run::ASKING, |line| lines.push(line.to_string())).await?;
        let found = said::newest(&lines, app.id, app.branch, if cfg!(target_os = "macos") { "linux" } else { std::env::consts::OS });
        found.with_context(|| ended.with(self.say("noInfo", &[("app", &app.id), ("branch", &app.branch)])))
    }

    /// Gets the newest build, or makes this one that. Returns which one it is.
    pub async fn install(&self, app: &App, into: &Path, news: &(dyn Fn(Setup) + Send + Sync)) -> Result<String> {
        fs::create_dir_all(into)?;
        let id = app.id.to_string();
        let folder = into.to_str().context("its folder has a name that can't be read")?;
        // Naming the branch is also the way back from another one
        let words = ["+force_install_dir", folder, "+login", "anonymous", "+app_update", &id, "-beta", app.branch, "validate", "+quit"].map(String::from);
        let mut tried = false;
        loop {
            let mut went = None;
            let ended = self.program.run(&words, run::GETTING, |line| {
                if let Some(setup) = said::going(line) {
                    news(setup);
                }
                went = said::went(line, app.id).or(went.take());
            });
            let ended = ended.await?;
            match went {
                Some(Ok(())) => break,
                // The first time, it may not know the app before it was asked for
                Some(Err(why)) if !tried && why.contains("Missing configuration") => tried = true,
                Some(Err(why)) => bail!(ended.with(self.say("failed", &[("name", &app.name), ("reason", &why)]))),
                None => bail!(ended.with(self.say("failed", &[("name", &app.name), ("reason", &self.say("notConfirmed", &[]))]))),
            }
        }
        news(Setup::Going { step: Step::Installing, share: None, of: None });
        let parent = into.parent().context("it's in no folder")?;
        let own = installed(app, parent)?.filter(|own| own.whole);
        ensure!(into.join(app.program).is_file(), self.say("noProgram", &[("program", &app.program)]));
        own.map(|own| own.build).with_context(|| self.say("notConfirmed", &[]))
    }

    /// Gets these from an app's Workshop, or what's new of them, for as long as `into` is kept. `going` hears how many
    /// are here. Returns where each is, in the same order.
    pub async fn download(&self, app: u32, items: &[u64], into: &Path, going: impl Fn(usize)) -> Result<Vec<PathBuf>> {
        if items.is_empty() {
            return Ok(Vec::new());
        }
        fs::create_dir_all(into)?;
        let folder = into.to_str().context("its folder has a name that can't be read")?;
        let mut words = ["+force_install_dir", folder, "+login", "anonymous"].map(String::from).to_vec();
        words.extend(items.iter().flat_map(|item| ["+workshop_download_item".into(), app.to_string(), item.to_string()]));
        words.push("+quit".into());
        let mut all: Map<String, Value> = Map::new();
        going(0);
        let ended = self.program.run(&words, run::GETTING, |line| {
            if let Some((item, went)) = said::item(line) {
                all.insert(item, went.map_or_else(Value::from, |()| Value::Null));
                going(all.values().filter(|own| own.is_null()).count());
            }
        });
        let ended = ended.await?;
        let (mut there, mut problems) = (Vec::new(), Vec::new());
        for item in items {
            let own = into.join(format!("steamapps/workshop/content/{app}/{item}"));
            match all.get(&item.to_string()) {
                Some(Value::Null) if own.is_dir() => there.push(own),
                Some(Value::String(why)) => problems.push(format!("{item}: {why}")),
                _ => problems.push(format!("{item}: {}", self.say("notConfirmed", &[]))),
            }
        }
        ensure!(problems.is_empty(), ended.with(self.say("itemsFailed", &[("problems", &problems.join("; "))])));
        Ok(there)
    }
}

/// What games load to be on Steam, where SteamCMD doesn't bring it.
static REDIST: App = App {
    id: 1007,
    name: "Steamworks SDK Redistributables",
    branch: PUBLIC,
    program: if cfg!(windows) { "steamclient64.dll" } else { "linux64/steamclient.so" },
};

/// As `install`, for a game that loads what `run::client` says.
pub fn install_with_client(app: &'static App, job: Job) -> Pending<Map<String, Value>> {
    Box::pin(async move {
        if !cfg!(target_os = "linux") && !run::client().iter().all(|own| own.is_file()) {
            Steam::get(&job.packages, &job.lang).await?.install(&REDIST, &run::redist(), &*job.news).await?;
        }
        install(app, job).await
    })
}

/// Gets a server what its game has on Steam.
pub fn install(app: &'static App, job: Job) -> Pending<Map<String, Value>> {
    Box::pin(async move {
        let steam = Steam::get(&job.packages, &job.lang).await?;
        let build = steam.install(app, &job.folder.join(FOLDER), &*job.news).await?;
        let settings = json!({BUILD: build, "configured": true});
        Ok(settings.as_object().cloned().unwrap_or_default())
    })
}

/// The way from the folder that a link is in.
pub fn way(link: &Path, to: &Path) -> PathBuf {
    let from: Vec<_> = link.parent().into_iter().flat_map(Path::components).collect();
    let to: Vec<_> = to.components().collect();
    let same = from.iter().zip(&to).take_while(|(one, other)| one == other).count();
    (same..from.len()).map(|_| Path::new("..").as_os_str()).chain(to[same..].iter().map(|own| own.as_os_str())).collect()
}

/// Has the game find `target` where it looks for `link`, which is in its own folder. Whatever is there already moves.
pub fn lead(link: &Path, target: &Path, lang: &str) -> Result<()> {
    let name = |own: &Path| own.file_name().map(|own| own.to_string_lossy().into_owned()).unwrap_or_default();
    fs::create_dir_all(target)?;
    let within = link.parent().context("it's nowhere")?;
    fs::create_dir_all(within)?;
    let back = way(link, target);
    match fs::symlink_metadata(link) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error).with_context(|| link.display().to_string()),
        Ok(own) if own.is_symlink() => {
            let leads = fs::read_link(link)?;
            if leads == back || leads == target {
                return Ok(());
            }
            // Windows has one that leads to a folder as a folder
            if cfg!(windows) { fs::remove_dir(link) } else { fs::remove_file(link) }?;
        }
        Ok(own) if own.is_dir() => {
            for entry in fs::read_dir(link)? {
                let entry = entry?;
                let into = target.join(entry.file_name());
                if into.symlink_metadata().is_ok() {
                    bail!(WORDS.get(lang, "launch.inBoth", &[("entry", &entry.file_name().display()), ("link", &name(link)), ("target", &name(target))]));
                }
                fs::rename(entry.path(), into)?;
            }
            fs::remove_dir(link)?;
        }
        Ok(_) => bail!(WORDS.get(lang, "launch.isFile", &[("link", &name(link))])),
    }
    folders::link(link, if cfg!(windows) { target } else { &back }).with_context(|| link.display().to_string())
}

/// The number of someone's account, from what a game calls them, such as `Steam_76561198000000001`, `STEAM_0:1:7` or
/// `[U:1:15]`.
fn account(id: &str) -> Option<u64> {
    let small = |own: &str| own.parse::<u32>().ok().filter(|_| own.bytes().all(|byte| byte.is_ascii_digit()));
    let which = if let Some(own) = id.strip_prefix("[U:1:").and_then(|own| own.strip_suffix(']')) {
        small(own).map(u64::from)
    } else {
        // Which half it's in, and where in that
        let parts = id.strip_prefix("STEAM_").and_then(|own| own.split_once(':')).and_then(|(_, own)| own.split_once(':'));
        parts.and_then(|(half, own)| Some(u64::from(small(own)?) * 2 + u64::from(small(half).filter(|half| *half < 2)?)))
    };
    if let Some(which) = which {
        return (1..1 << 32).contains(&which).then_some(FIRST_ACCOUNT + which);
    }
    let own = if id.get(..6).is_some_and(|own| own.eq_ignore_ascii_case("steam_")) { &id[6..] } else { id };
    let number = own.parse().ok().filter(|_| own.len() == 17 && own.bytes().all(|byte| byte.is_ascii_digit()))?;
    (FIRST_ACCOUNT + 1..FIRST_ACCOUNT + (1 << 32)).contains(&number).then_some(number)
}

/// The picture that someone has on Steam. `None` for whom isn't from there.
pub fn face(id: &str, endpoints: &Endpoints) -> Option<Pending<Option<Vec<u8>>>> {
    let (account, service) = (account(id)?, endpoints.get(COMMUNITY).cloned());
    Some(Box::pin(async move {
        let service = service.with_context(|| format!("no address for {COMMUNITY}"))?;
        let page = fetch::text(&format!("{service}/profiles/{account}/?xml=1")).await?;
        ensure!(page.len() <= PAGE_MOST, "a page about someone is too long");
        let Some(picture) = said::picture(&page, account)? else { return Ok(None) };
        ensure!(is_from_steam(&picture, &service), "{picture} isn't one of Steam's pictures");
        match fetch::bytes(&picture).await {
            Ok(file) => {
                ensure!(file.len() <= PICTURE_MOST, "a picture is too large");
                Ok(Some(file))
            }
            // Some accounts are so old that theirs is gone
            Err(Trouble::Refused { status: 404, .. }) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }))
}

/// Whether Steam keeps pictures there. A stand-in for all of it has them itself.
fn is_from_steam(picture: &str, service: &str) -> bool {
    ["fastly", "akamai", "cloudflare"].iter().any(|own| picture.starts_with(&format!("https://avatars.{own}.steamstatic.com/")))
        || !service.starts_with("https://") && picture.starts_with(&format!("{service}/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_game_finds_the_folder_that_its_server_keeps() {
        let folder = tempfile::tempdir().unwrap();
        let (link, target) = (folder.path().join("install/Pal/Saved"), folder.path().join("saved"));
        fs::create_dir_all(link.join("SaveGames")).unwrap();
        fs::write(link.join("SaveGames/world"), "mine").unwrap();
        for _ in 0..2 {
            lead(&link, &target, "en").unwrap();
            assert_eq!(fs::read_to_string(target.join("SaveGames/world")).unwrap(), "mine");
            assert!(link.symlink_metadata().unwrap().is_symlink());
            assert_eq!(fs::canonicalize(&link).unwrap(), fs::canonicalize(&target).unwrap());
        }
        // One with the same name in both is somebody's, so neither goes
        let other = folder.path().join("install/Saved");
        fs::create_dir_all(other.join("SaveGames")).unwrap();
        assert!(lead(&other, &target, "en").is_err());
        assert!(other.join("SaveGames").is_dir());
    }

    #[test]
    fn only_people_on_steam_have_an_account_there() {
        assert_eq!(account("Steam_76561198000000001"), Some(76_561_198_000_000_001));
        assert_eq!(account("76561198000000001"), Some(76_561_198_000_000_001));
        assert_eq!((account("STEAM_0:1:7"), account("[U:1:15]")), (Some(76_561_197_960_265_743), Some(76_561_197_960_265_743)));
        for own in [
            "STEAM_0:2:7",
            "STEAM_0:0:0",
            "STEAM_0:1:4294967295",
            "[U:1:x]",
            "BOT",
            "Xbox_76561198000000001",
            "Steam_1",
            "Steam_76561197960265728",
            "Steam_99999999999999999",
            "Steam_+6561198000000001",
            "Éric_x",
        ] {
            assert_eq!(account(own), None, "{own}");
        }
    }
}
