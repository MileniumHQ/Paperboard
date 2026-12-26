//! The API that a server listens on. It's told everything there, as it reads nothing that's typed.
use std::{
    path::PathBuf,
    time::{Duration, Instant, SystemTime},
};

use anyhow::{Result, anyhow, bail};
use paper::ConsoleLineType;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::time::{MissedTickBehavior, interval, sleep};

use super::{DAYS, FPS, players};
use crate::{
    WORDS,
    games::{
        Said,
        accounts::Seen,
        talks::{PEOPLE, People, Talk, Word},
    },
};

const TIMEOUT: Duration = Duration::from_secs(15);
/// How often it's asked whether it's there yet, and then who's on it.
const COMES: Duration = Duration::from_secs(1);
const ASKS: Duration = Duration::from_secs(5);
/// How long it may take to write its world.
const SAVES: Duration = Duration::from_secs(60);
const LOOKS: Duration = Duration::from_millis(100);

/// What a server is told, each with what follows it.
pub const ANNOUNCE: &str = "announce";
pub const KICK: &str = "kick";
pub const BAN: &str = "ban";
pub const UNBAN: &str = "unban";
pub const SAVE: &str = "save";
/// It saves before that.
pub const STOP: &str = "shutdown";

/// Where one server is spoken to.
pub struct At {
    pub port: u16,
    pub password: String,
    /// Its own.
    pub folder: PathBuf,
    pub lang: String,
}

struct Rest {
    client: fetch::Client,
    at: At,
}

enum No {
    /// Nothing listens there yet.
    Nobody(String),
    Refused(String),
    /// It's there, and answered with something else.
    Other(String),
}

impl From<No> for anyhow::Error {
    fn from(no: No) -> Self {
        let (No::Nobody(why) | No::Refused(why) | No::Other(why)) = no;
        anyhow!(why)
    }
}

#[derive(Deserialize)]
struct Metrics {
    maxplayernum: u32,
    serverfps: f64,
    /// Less than nothing before it has seen enough.
    serverfpsaverage: f64,
    days: i64,
}

#[derive(Deserialize)]
struct Everyone {
    players: Vec<Player>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Player {
    name: String,
    user_id: String,
    #[serde(default)]
    account_name: String,
    #[serde(default)]
    level: f64,
    #[serde(default)]
    ping: f64,
}

impl Rest {
    fn say(&self, words: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
        WORDS.get(&self.at.lang, &format!("palworld.rest.{words}"), values)
    }

    /// `sent` is what it's told. Without that it's asked.
    async fn ask(&self, what: &str, sent: Option<Value>) -> Result<String, No> {
        let address = format!("http://127.0.0.1:{}/v1/api/{what}", self.at.port);
        let asks = match sent {
            Some(sent) => self.client.post(address).header("Content-Type", "application/json").body(sent.to_string()),
            None => self.client.get(address),
        };
        let answer = asks.basic_auth("admin", Some(&self.at.password)).timeout(TIMEOUT).send().await;
        let lost = |error: &fetch::Error| No::Nobody(self.say("noAnswer", &[("endpoint", &what), ("error", &fetch::why(error))]));
        let answer = answer.map_err(|error| lost(&error))?;
        let status = answer.status();
        let text = answer.text().await.map_err(|error| lost(&error))?;
        match status.as_u16() {
            200..300 => Ok(text),
            401 => Err(No::Refused(self.say("refusedPassword", &[]))),
            own if text.trim().is_empty() => Err(No::Other(self.say("answered", &[("status", &own), ("endpoint", &what)]))),
            own => Err(No::Other(self.say("answeredWith", &[("status", &own), ("endpoint", &what), ("text", &text.trim())]))),
        }
    }

    async fn read<T: for<'a> Deserialize<'a>>(&self, what: &str) -> Result<T> {
        let text = self.ask(what, None).await?;
        serde_json::from_str(&text).map_err(|error| anyhow!("{} ({error})", self.say("notJson", &[("endpoint", &what)])))
    }

    async fn tell(&self, what: &str, sent: Value) -> Result<()> {
        Ok(self.ask(what, Some(sent)).await.map(drop)?)
    }

    /// Its answer doesn't say whether it wrote its world, which it hasn't at all before the first time.
    async fn save(&self) -> Result<()> {
        let how = || -> Result<Option<(SystemTime, u64)>> {
            let Some(level) = super::level(&self.at.folder)? else { return Ok(None) };
            Ok(level.metadata().ok().and_then(|own| Some((own.modified().ok()?, own.len()))))
        };
        let was = how()?;
        self.tell("save", json!({})).await?;
        let begun = Instant::now();
        while matches!(how()?, now if now.is_none() || now == was) {
            if begun.elapsed() > SAVES {
                bail!(self.say("notSaved", &[]));
            }
            sleep(LOOKS).await;
        }
        Ok(())
    }
}

/// Speaks with a server for as long as that runs.
pub async fn talk(at: At, mut talk: Talk) {
    // Nothing between here and there may hear the password, such as a proxy that's set for this account
    let client = fetch::client().no_proxy().build().expect("a web client");
    let rest = Rest { client, at };
    let tells = &talk.tells;
    // It listens once it has its world
    loop {
        match rest.ask("info", None).await {
            Ok(_) => break,
            Err(No::Nobody(_)) => {}
            // Whatever that is, it isn't this server
            Err(No::Refused(why) | No::Other(why)) => {
                tells(Word::Printed(ConsoleLineType::Error, why));
                return tells(Word::Said(Said::Stuck("palworld.notOurs")));
            }
        }
        tokio::select! {
            told = talk.told.recv() => if told.is_none() { return },
            () = sleep(COMES) => {}
        }
    }
    let mut people = People::new(&players::BOOK, talk.again);
    let mut tick = interval(ASKS);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    // Not once, as it may just be ending
    let (mut lost, mut ready) = (0, false);
    loop {
        match look(&rest, &mut people, tells).await {
            Ok(()) => {
                lost = 0;
                if !std::mem::replace(&mut ready, true) {
                    tells(Word::Said(Said::Ready));
                }
            }
            Err(error) => {
                lost += 1;
                if lost == 2 {
                    let why = WORDS.get(&rest.at.lang, "players.listFailed", &[("game", &"Palworld"), ("error", &error)]);
                    tells(Word::Printed(ConsoleLineType::Error, why));
                    tells(Word::Measured(Err(error.to_string())));
                }
            }
        }
        let told = tokio::select! {
            told = talk.told.recv() => told,
            _ = tick.tick() => continue,
        };
        let Some(line) = told else { return };
        if line.is_empty() {
            lost = lost.min(1);
            continue;
        }
        let went = does(&rest, &line, tells).await.map_err(|error| error.to_string());
        let ends = line == STOP && went.is_ok();
        tells(Word::Did(line, went));
        if ends {
            // It answers nothing anymore, so there's nothing to do but wait for its end
            while talk.told.recv().await.is_some() {}
            return;
        }
    }
}

/// How everything is now.
async fn look(rest: &Rest, people: &mut People, tells: &crate::games::talks::Tells) -> Result<()> {
    let (own, Everyone { players }) = tokio::try_join!(rest.read::<Metrics>("metrics"), rest.read("players"))?;
    tells(Word::Said(Said::Players { most: Some(own.maxplayernum), names: None }));
    let theirs: Map<String, Value> = players.iter().map(|own| (own.user_id.clone(), json!({ "level": own.level, "ping": own.ping }))).collect();
    let seen = |own: Player| {
        let rest = [("accountName", own.account_name.into()), ("level", json!(own.level))].map(|(key, value): (_, Value)| (key.to_string(), value));
        Seen { id: own.user_id, name: own.name, last: 0., rest: rest.into_iter().collect() }
    };
    // One who's still choosing where to start may have no account yet
    let now = players.into_iter().filter(|own| players::is_id(&own.user_id)).map(seen).collect();
    people.are(&rest.at.folder, now, tells)?;
    let fps = if own.serverfpsaverage < 0. { own.serverfps } else { own.serverfpsaverage };
    tells(Word::Measured(Ok(json!({ FPS: fps, DAYS: own.days, PEOPLE: theirs }))));
    Ok(())
}

async fn does(rest: &Rest, line: &str, tells: &crate::games::talks::Tells) -> Result<()> {
    let (what, about) = line.split_once(' ').unwrap_or((line, ""));
    match what {
        ANNOUNCE => {
            rest.tell(what, json!({ "message": about })).await?;
            // It writes nothing of that itself
            tells(Word::Printed(ConsoleLineType::Info, WORDS.get(&rest.at.lang, "palworld.announcement", &[("text", &about)])));
            tells(Word::Said(Said::Server(about.into())));
        }
        KICK | BAN | UNBAN => rest.tell(what, json!({ "userid": about })).await?,
        SAVE => {
            rest.save().await?;
            tells(Word::Said(Said::Answered));
        }
        STOP => rest.tell(what, json!({ "waittime": 1, "message": WORDS.get(&rest.at.lang, "palworld.stopping", &[]) })).await?,
        _ => bail!("it can't be told to {what}"),
    }
    Ok(())
}
