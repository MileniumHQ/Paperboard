//! What a server is told everything by: one line to it, on which each command has a number that its answers have too.
//! What's said in the game comes on it unasked. A command that it doesn't know gets no answer.
use std::{collections::BTreeMap, path::PathBuf, time::Duration};

use anyhow::{Context, Result, anyhow, bail};
use futures_util::{SinkExt, StreamExt};
use paper::ConsoleLineType;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::{
    net::TcpStream,
    task::spawn_blocking,
    time::{Instant, MissedTickBehavior, interval, sleep, sleep_until, timeout},
};
use tokio_tungstenite::{
    WebSocketStream, client_async_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};

use super::{ENTITIES, FPS, VERSION, output, players, terrain};
use crate::{
    WORDS,
    games::{
        Said,
        accounts::Seen,
        talks::{PEOPLE, People, Talk, Word},
    },
};

/// How long an answer may take, and one to something that someone typed.
const ANSWERS: Duration = Duration::from_secs(15);
const KNOWS: Duration = Duration::from_secs(5);
const SAVES: Duration = Duration::from_secs(120);
const DRAWS: Duration = Duration::from_secs(300);
const ASKS: Duration = Duration::from_secs(5);
/// It takes another line from the same computer only after a second.
const AGAIN: Duration = Duration::from_secs(2);
/// More than it ever has to say at once.
const LONGEST: usize = 4 << 20;

pub const SAVE: &str = "server.save";
pub const STOP: &str = "quit";
pub const SAY: &str = "say";
pub const KICK: &str = "kick";
pub const BAN: &str = "banid";
pub const UNBAN: &str = "unban";
pub const DRAW: &str = "world.rendermap";
/// Those it banned are only in its file once it's told this, or ends.
const WRITE: &str = "server.writecfg";
/// Before what someone typed. All it says to that is for them.
pub const TYPED: char = '/';

/// Where one server is spoken to.
pub struct At {
    pub port: u16,
    pub password: String,
    /// Its own.
    pub folder: PathBuf,
    pub lang: String,
    /// The one it said last that it is.
    pub version: String,
}

/// What was asked for.
enum Asked {
    Info,
    Players,
    Bans,
    /// So that whoever it banned is written down.
    Written,
    Told(String),
    /// Whoever waits for this hears that it's done once this is answered.
    After(String),
}

struct Waits {
    what: Asked,
    got: Vec<String>,
    until: Instant,
}

struct Line {
    socket: WebSocketStream<TcpStream>,
    last: i32,
    waits: BTreeMap<i32, Waits>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Frame {
    identifier: i32,
    #[serde(default)]
    message: String,
    #[serde(rename = "Type")]
    kind: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Chat {
    #[serde(default)]
    channel: i32,
    message: String,
    #[serde(default)]
    user_id: String,
    username: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Info {
    max_players: u32,
    entity_count: u64,
    framerate: f64,
    protocol: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Player {
    #[serde(rename = "SteamID")]
    steam_id: String,
    display_name: String,
    #[serde(default)]
    ping: f64,
    #[serde(default)]
    connected_seconds: f64,
}

impl Line {
    async fn open(at: &At) -> Result<Self> {
        let closed = || anyhow!(WORDS.get(&at.lang, "rust.rcon.unreachable", &[("port", &at.port)]));
        let open = async {
            let line = TcpStream::connect(("127.0.0.1", at.port)).await?;
            // The password is in there, so whatever goes wrong isn't told as it is
            let address = format!("ws://127.0.0.1:{}/{}", at.port, at.password);
            let config = WebSocketConfig::default().max_message_size(Some(LONGEST)).max_frame_size(Some(LONGEST));
            let (socket, _) = client_async_with_config(address, line, Some(config)).await?;
            anyhow::Ok(socket)
        };
        let socket = timeout(ANSWERS, open).await.map_err(|_| closed())?.map_err(|_| closed())?;
        Ok(Self { socket, last: 0, waits: BTreeMap::new() })
    }

    async fn ask(&mut self, command: &str, what: Asked, within: Duration) -> Result<()> {
        // 0 and those below it are its own
        self.last = self.last.checked_add(1).unwrap_or(1);
        self.waits.insert(self.last, Waits { what, got: Vec::new(), until: Instant::now() + within });
        let frame = json!({ "Identifier": self.last, "Message": command, "Name": "Paperboard" });
        Ok(self.socket.send(Message::text(frame.to_string())).await?)
    }

    async fn tell(&mut self, line: String) -> Result<()> {
        let (command, within) = match (line.strip_prefix(TYPED), line.split(' ').next()) {
            (Some(typed), _) => (typed, KNOWS),
            (_, Some(SAVE | STOP)) => (line.as_str(), SAVES),
            (_, Some(DRAW)) => (line.as_str(), DRAWS),
            _ => (line.as_str(), ANSWERS),
        };
        let command = command.to_string();
        self.ask(&command, Asked::Told(line), within).await
    }

    /// Asks how it is, unless it still has to say that.
    async fn look(&mut self) -> Result<()> {
        if self.waits.values().any(|own| matches!(own.what, Asked::Info | Asked::Players | Asked::Bans)) {
            return Ok(());
        }
        self.ask("serverinfo", Asked::Info, ANSWERS).await?;
        self.ask("playerlist", Asked::Players, ANSWERS).await?;
        self.ask("banlistex", Asked::Bans, ANSWERS).await
    }
}

/// Whether that's all it says to this.
fn is_all(what: &Asked, message: &str) -> bool {
    match what {
        Asked::Told(line) if line == SAVE => message.starts_with("Saving complete"),
        // It ends, and the line with it
        Asked::Told(line) if line == STOP => false,
        Asked::Told(line) if line.starts_with(DRAW) => message.starts_with(terrain::DRAWN) || message.starts_with(terrain::NOT_DRAWN),
        _ => true,
    }
}

struct Speaks {
    at: At,
    talk: Talk,
    people: People,
    info: Option<Info>,
    /// How many times in a row nothing came of it.
    lost: u32,
}

/// Speaks with a server for as long as that runs.
pub async fn talk(at: At, mut talk: Talk) {
    // It would answer long before players can join, and takes whatever it's told then while it makes its world. It's told
    // something as soon as they can
    let Some(first) = talk.told.recv().await else { return };
    let people = People::new(&players::BOOK, talk.again);
    let mut own = Speaks { at, talk, people, info: None, lost: 0 };
    let mut held = vec![first];
    loop {
        let went = match Line::open(&own.at).await {
            Ok(line) => own.speak(line, std::mem::take(&mut held)).await,
            Err(why) => Err(why),
        };
        let Err(why) = went else { return };
        let why = format!("{why:#}");
        held.drain(..).filter(|line| !line.is_empty()).for_each(|line| (own.talk.tells)(Word::Did(line, Err(why.clone()))));
        own.fails(why);
        tokio::select! {
            told = own.talk.told.recv() => match told {
                Some(line) => held.push(line),
                None => return,
            },
            () = sleep(AGAIN) => {}
        }
    }
}

impl Speaks {
    fn say(&self, words: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
        WORDS.get(&self.at.lang, &format!("rust.rcon.{words}"), values)
    }

    fn tells(&self, word: Word) {
        (self.talk.tells)(word);
    }

    /// Not once, as it may just be ending.
    fn fails(&mut self, why: String) {
        self.lost += 1;
        if self.lost == 2 {
            let words = WORDS.get(&self.at.lang, "players.listFailed", &[("game", &"Rust"), ("error", &why)]);
            self.tells(Word::Printed(ConsoleLineType::Error, words));
            self.tells(Word::Measured(Err(why)));
        }
    }

    /// Goes on until the run is over. Fails once the server ends the line.
    async fn speak(&mut self, mut line: Line, held: Vec<String>) -> Result<()> {
        let went = self.go_on(&mut line, held).await;
        let Err(error) = went else { return Ok(()) };
        for own in std::mem::take(&mut line.waits).into_values() {
            match own.what {
                Asked::Told(line) if line == STOP => {
                    self.tells(Word::Did(line, Ok(())));
                    // There's nothing to do but wait for its end
                    while self.talk.told.recv().await.is_some() {}
                    return Ok(());
                }
                Asked::Told(line) => self.tells(Word::Did(line, Err(self.say("closed", &[])))),
                Asked::After(line) => self.tells(Word::Did(line, Ok(()))),
                Asked::Info | Asked::Players | Asked::Bans | Asked::Written => {}
            }
        }
        Err(error)
    }

    async fn go_on(&mut self, line: &mut Line, held: Vec<String>) -> Result<()> {
        for own in held.into_iter().filter(|own| !own.is_empty()) {
            line.tell(own).await?;
        }
        let mut tick = interval(ASKS);
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            let late = line.waits.iter().map(|(number, own)| (own.until, *number)).min();
            let is_late = async {
                match late {
                    Some((until, number)) => {
                        sleep_until(until).await;
                        number
                    }
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                heard = line.socket.next() => match heard {
                    Some(Ok(Message::Text(text))) => self.hears(line, &text).await?,
                    Some(Ok(Message::Close(_)) | Err(_)) | None => bail!(self.say("closed", &[])),
                    Some(Ok(_)) => {}
                },
                told = self.talk.told.recv() => match told {
                    None => return Ok(()),
                    Some(own) if own.is_empty() => line.look().await?,
                    Some(own) => line.tell(own).await?,
                },
                _ = tick.tick() => line.look().await?,
                number = is_late => {
                    let Some(own) = line.waits.remove(&number) else { continue };
                    let silent = |command: &str| self.say("silent", &[("command", &command.split(' ').next().unwrap_or_default())]);
                    match own.what {
                        Asked::Told(command) => {
                            let why = match command.strip_prefix(TYPED) {
                                Some(typed) => WORDS.get(&self.at.lang, "rust.unknownCommand", &[("error", &silent(typed))]),
                                None => silent(&command),
                            };
                            self.tells(Word::Did(command, Err(why)));
                        }
                        Asked::After(command) => self.tells(Word::Did(command, Err(silent(WRITE)))),
                        Asked::Info => self.fails(silent("serverinfo")),
                        Asked::Players | Asked::Bans | Asked::Written => {}
                    }
                }
            }
        }
    }

    async fn hears(&mut self, line: &mut Line, text: &str) -> Result<()> {
        let frame: Frame = serde_json::from_str(text).with_context(|| self.say("unreadable", &[]))?;
        if frame.kind == "Chat" {
            let own: Chat = serde_json::from_str(&frame.message).with_context(|| self.say("unreadable", &[]))?;
            self.tells(Word::Said(match own.channel {
                _ if own.user_id == "0" => Said::Server(own.message),
                // What only their team reads
                1 => Said::Chat { who: own.username, words: WORDS.get(&self.at.lang, "rust.teamSays", &[("text", &own.message)]) },
                _ => Said::Chat { who: own.username, words: own.message },
            }));
            return Ok(());
        }
        let Some(own) = line.waits.get_mut(&frame.identifier) else { return Ok(()) };
        let done = is_all(&own.what, &frame.message);
        own.got.push(frame.message);
        if !done {
            return Ok(());
        }
        let Some(Waits { what, got, .. }) = line.waits.remove(&frame.identifier) else { return Ok(()) };
        let answer = got.join("\n");
        match what {
            Asked::Info => match serde_json::from_str::<Info>(&answer) {
                Ok(own) => {
                    self.tells(Word::Said(Said::Players { most: Some(own.max_players), names: None }));
                    if self.at.version != own.protocol {
                        self.at.version.clone_from(&own.protocol);
                        self.tells(Word::Said(Said::Settled(VERSION, json!(own.protocol))));
                    }
                    self.info = Some(own);
                }
                Err(error) => self.fails(format!("{} ({error})", self.say("infoNotJson", &[]))),
            },
            Asked::Players => match self.players(&answer) {
                Ok(()) => self.lost = 0,
                Err(error) => self.fails(format!("{error:#}")),
            },
            // Someone in the game, or whatever was typed, can ban too
            Asked::Bans => {
                let ids = |all: Vec<players::Ban>| {
                    let mut all: Vec<String> = all.into_iter().map(|own| own.0).collect();
                    all.sort();
                    all
                };
                let now = ids(players::bans(&answer, |own| own.bytes().all(|own| own.is_ascii_digit())));
                if players::banned(&self.at.folder).is_ok_and(|own| ids(own) != now) {
                    line.ask(WRITE, Asked::Written, ANSWERS).await?;
                }
            }
            Asked::Written => self.tells(Word::Said(Said::Lists)),
            Asked::After(command) => self.tells(Word::Did(command, Ok(()))),
            Asked::Told(command) => self.did(line, command, &answer).await?,
        }
        Ok(())
    }

    /// Everyone who's on.
    fn players(&mut self, answer: &str) -> Result<()> {
        let all: Vec<Player> = serde_json::from_str(answer).with_context(|| self.say("playersNotJson", &[]))?;
        let theirs: Map<String, Value> =
            all.iter().map(|own| (own.steam_id.clone(), json!({ "ping": own.ping, "connected": own.connected_seconds }))).collect();
        let seen = |own: Player| Seen { id: own.steam_id, name: own.display_name, last: 0., rest: Map::new() };
        self.people.are(&self.at.folder, all.into_iter().map(seen).collect(), &self.talk.tells)?;
        if let Some(own) = &self.info {
            self.tells(Word::Measured(Ok(json!({ FPS: own.framerate, ENTITIES: own.entity_count, PEOPLE: theirs }))));
        }
        Ok(())
    }

    async fn did(&mut self, line: &mut Line, command: String, answer: &str) -> Result<()> {
        let refused = |words: &str, name: &str| {
            let why = if answer.trim().is_empty() { self.say("noReason", &[]) } else { answer.trim().into() };
            Err(self.say(words, &[(name, &why)]))
        };
        if command.starts_with(TYPED) {
            for own in answer.lines().filter(|own| !own.trim().is_empty()) {
                self.tells(Word::Printed(output::kind(own), own.into()));
            }
            self.tells(Word::Did(command, Ok(())));
            return Ok(());
        }
        let went = match command.split(' ').next().unwrap_or_default() {
            KICK if answer.to_lowercase().contains("not found") => refused("notFound", "reply"),
            BAN if !answer.starts_with("Banned User") => refused("notBanned", "reason"),
            UNBAN if !answer.starts_with("Unbanned User") => refused("notUnbanned", "reason"),
            what @ (BAN | UNBAN) => {
                if let Some((id, rest)) = command.split_once(' ').and_then(|(_, own)| own.split_once(' ')).filter(|_| what == BAN)
                    && let Some((_, why)) = rest.rsplit_once(" \"")
                {
                    // They may play on otherwise. It says so when they aren't there
                    line.ask(&format!("{KICK} {id} \"{why}"), Asked::Written, ANSWERS).await?;
                }
                return line.ask(WRITE, Asked::After(command), ANSWERS).await;
            }
            DRAW => {
                let (folder, lang, answer) = (self.at.folder.clone(), self.at.lang.clone(), answer.to_string());
                let went = spawn_blocking(move || terrain::keep(&folder, &answer, &lang)).await.map_err(anyhow::Error::from).flatten();
                went.map_err(|error| format!("{error:#}"))
            }
            SAVE => {
                self.tells(Word::Said(Said::Answered));
                Ok(())
            }
            _ => Ok(()),
        };
        self.tells(Word::Did(command, went));
        Ok(())
    }
}
