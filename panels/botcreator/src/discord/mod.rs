//! One Discord bot: its connection to the gateway, which tells it what happens in its servers.
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use jiff::Timestamp;
use paper::problem::{Problem, Result};
use reqwest::Url;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    sync::{mpsc, oneshot},
    time::{interval_at, timeout},
};
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, frame::coding::CloseCode};

use crate::{
    WORDS,
    commands::{Command, GLOBAL},
    life::{Counts, End, Identity, News, Tells},
    platform::{Platform, is_snowflake},
    web::{self, Ask, Ended, Socket, Trouble, Web},
};

mod does;
mod happenings;
mod interactions;
pub mod permissions;
mod sends;
mod servers;

pub use does::known;
pub use interactions::Answers;
pub use sends::build;
use servers::User;
pub use servers::{Channel, Role, Server};

/// Servers, members, bans, reactions in them, who's in voice, messages with their text, and direct
/// messages. Those that Discord only gives when they're on in its portal are members and text.
const INTENTS: u32 = 1 | 1 << 1 | 1 << 2 | 1 << 7 | 1 << 9 | 1 << 10 | 1 << 12 | 1 << 15;
/// Pictures are never drawn bigger.
const PICTURE: u32 = 128;
const MEMBERS: Duration = Duration::from_secs(10);

/// Where a connection that was lost goes on.
#[derive(Clone)]
struct Resume {
    session: String,
    address: String,
}

/// What it knows while it's connected, and until it's turned off.
#[derive(Default)]
struct State {
    /// The bot's application, and its user, which have the same ID except for very old ones.
    application: String,
    user: String,
    me: Identity,
    resume: Option<Resume>,
    /// The number of the last thing that the gateway said.
    last: Option<u64>,
    servers: HashMap<String, Server>,
    /// Those that it's in and wasn't told of yet, or that Discord can't show now.
    away: HashSet<String>,
    /// Everyone it saw.
    users: HashMap<u64, User>,
    latency: Option<Duration>,
    /// Who waits for members, by number.
    searches: HashMap<String, oneshot::Sender<Vec<Value>>>,
    searched: u64,
    answers: HashMap<String, Arc<Answers>>,
    /// What its profile says that it does.
    presence: Option<Value>,
    /// The way to the gateway, while there's one.
    to_gateway: Option<mpsc::UnboundedSender<Value>>,
}

impl State {
    /// Someone was seen. Whether it's a bot.
    fn note(&mut self, user: &Value) -> bool {
        let is_bot = user["bot"] == true;
        if let (Some(id), Ok(user)) = (user["id"].as_str().and_then(|id| id.parse().ok()), User::deserialize(user)) {
            self.users.insert(id, user);
        }
        is_bot
    }
}

pub struct Discord {
    pub web: Web,
    pub tells: Tells,
    token: String,
    /// Where pictures are.
    pictures: String,
    state: Mutex<State>,
    /// Held by whoever listens to it.
    socket: tokio::sync::Mutex<Option<Socket>>,
}

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// What Discord says is wrong with each part of what it was sent.
fn wrong(errors: &Value, at: &str, to: &mut Vec<String>) {
    let Value::Object(errors) = errors else { return };
    for (key, own) in errors {
        if key == "_errors" {
            let each = own.as_array().into_iter().flatten().filter_map(|own| own["message"].as_str());
            to.extend(each.map(|own| if at.is_empty() { own.into() } else { format!("{at}: {own}") }));
        } else {
            wrong(own, &if at.is_empty() { key.clone() } else { format!("{at}.{key}") }, to);
        }
    }
}

/// What Discord said, as it says it.
pub fn explain(trouble: Trouble) -> Problem {
    match trouble {
        Trouble::Unreachable(error) => problem("platforms.unreachable").with("platform", "Discord").with("error", error),
        Trouble::Refused { status: 401, .. } => problem("discord.tokenRefused"),
        Trouble::Refused { status, said } => match said["message"].as_str() {
            Some(message) => {
                let mut all = Vec::new();
                wrong(&said["errors"], "", &mut all);
                problem("platforms.said").with("said", if all.is_empty() { message.into() } else { all.join(". ") })
            }
            None => problem("platforms.answered").with("platform", "Discord").with("status", status),
        },
    }
}

/// Whether Discord said this about it: numbers are at
/// <https://discord.com/developers/docs/topics/opcodes-and-status-codes>.
pub fn is_refusal(trouble: &Trouble, code: u64) -> bool {
    matches!(trouble, Trouble::Refused { said, .. } if said["code"] == code)
}

fn end(trouble: Trouble) -> End {
    match trouble {
        Trouble::Refused { status: 401, .. } => End::Refused(explain(trouble)),
        _ => End::Lost(explain(trouble)),
    }
}

/// When something with this ID was made.
pub fn made(id: &str) -> u64 {
    (id.parse::<u64>().unwrap_or_default() >> 22) + 1_420_070_400_000
}

/// A moment as Discord writes it, in milliseconds since 1970.
pub fn moment(written: &str) -> Option<u64> {
    written.parse::<Timestamp>().ok()?.as_millisecond().try_into().ok()
}

fn text(from: &Value, key: &str) -> String {
    from[key].as_str().unwrap_or_default().into()
}

/// Asks Discord with a token alone, so that a bot that's off can be asked for too.
pub fn web(root: &str, token: &str) -> Web {
    Web::new(format!("{root}/v10"), Some(&format!("Bot {}", plain_token(token))))
}

fn plain_token(token: &str) -> &str {
    let token = token.trim();
    match token.get(..4) {
        Some(before) if before.eq_ignore_ascii_case("bot ") => token[4..].trim_start(),
        _ => token,
    }
}

/// Which bot a token is for. What runs with another one isn't touched.
pub async fn check(root: &str, token: &str) -> Result<String> {
    let user = web(root, token).ask(Ask::get("/users/@me")).await.map_err(explain)?;
    user["id"].as_str().map(Into::into).ok_or_else(|| problem("discord.noBotForToken"))
}

impl Discord {
    /// `root` is where its API is.
    pub fn new(root: &str, token: &str, tells: Tells) -> Self {
        // Another one than Discord's own keeps its pictures beside it
        let pictures = match Url::parse(root) {
            Ok(url) if url.host_str() != Some("discord.com") => format!("{}/cdn", url.origin().ascii_serialization()),
            _ => "https://cdn.discordapp.com".into(),
        };
        Self { web: web(root, token), tells, token: plain_token(token).into(), pictures, state: Mutex::default(), socket: tokio::sync::Mutex::default() }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn trouble(&self, why: Problem) {
        self.tells.say(News::Trouble(why));
    }

    /// Everyone has a picture, if only one of Discord's.
    pub fn avatar(&self, user: &Value) -> String {
        self.picture(&text(user, "id"), user["avatar"].as_str())
    }

    fn picture(&self, id: &str, avatar: Option<&str>) -> String {
        match avatar {
            Some(own) => format!("{}/avatars/{id}/{own}.webp?size={PICTURE}", self.pictures),
            None => format!("{}/embed/avatars/{}.png", self.pictures, (id.parse::<u64>().unwrap_or_default() >> 22) % 6),
        }
    }

    fn icon(&self, server: &str, icon: Option<&str>) -> String {
        icon.map(|own| format!("{}/icons/{server}/{own}.webp?size={PICTURE}", self.pictures)).unwrap_or_default()
    }

    /// All but its application, which is known otherwise.
    fn identity(&self, user: &Value) -> Identity {
        let name = text(user, "username");
        let tag = match user["discriminator"].as_str() {
            Some(own) if own != "0" => format!("@{name}#{own}"),
            _ => format!("@{name}"),
        };
        Identity { id: String::new(), avatar: self.avatar(user), name, tag }
    }

    pub async fn run(self: &Arc<Self>) -> End {
        let mut held = self.socket.lock().await;
        *held = None;
        match self.login(&mut held).await {
            Ok(beats) => self.listen(held.as_mut().expect("it just logged in"), beats).await,
            Err(end) => end,
        }
    }

    /// Opens the connection, says who it is, and returns how often it has to say that it's there.
    async fn login(&self, held: &mut Option<Socket>) -> Result<Duration, End> {
        let (resume, last) = {
            let state = self.state();
            (state.resume.clone(), state.last)
        };
        let address = match &resume {
            Some(own) => own.address.clone(),
            None => {
                let gateway = self.web.ask(Ask::get("/gateway/bot")).await.map_err(end)?;
                let limit = &gateway["session_start_limit"];
                if limit["remaining"] == 0 {
                    let minutes = limit["reset_after"].as_u64().unwrap_or_default().div_ceil(60_000);
                    return Err(End::Lost(problem("discord.tooManyLogins").with("minutes", minutes)));
                }
                text(&gateway, "url")
            }
        };
        let lost = |ended: Ended| self.ended(ended);
        let mut socket = web::connect(&format!("{}/?v=10&encoding=json", address.trim_end_matches('/'))).await.map_err(|trouble| {
            // It may be only this address
            self.state().resume = None;
            end(trouble)
        })?;
        let hello = timeout(MEMBERS, web::next(&mut socket)).await.map_err(|_| lost(Ended::default()))?.map_err(lost)?;
        let beats = Duration::from_millis(hello["d"]["heartbeat_interval"].as_u64().unwrap_or(45_000));
        let who = match resume {
            Some(own) => json!({ "op": 6, "d": { "token": self.token, "session_id": own.session, "seq": last } }),
            None => json!({ "op": 2, "d": {
                "token": self.token,
                "intents": INTENTS,
                "properties": { "os": std::env::consts::OS, "browser": "Paperboard", "device": "Paperboard" },
                "presence": self.state().presence.clone(),
            } }),
        };
        web::say(&mut socket, &who).await.map_err(lost)?;
        *held = Some(socket);
        Ok(beats)
    }

    async fn listen(self: &Arc<Self>, socket: &mut Socket, beats: Duration) -> End {
        let (to_gateway, mut to_say) = mpsc::unbounded_channel();
        self.state().to_gateway = Some(to_gateway);
        // Not all of those that were lost at once come back at once
        let mut share = [0];
        // quiet: any share is as good
        let _ = getrandom::fill(&mut share);
        let first = tokio::time::Instant::now() + beats * u32::from(share[0]) / 256;
        let mut beat = interval_at(first, beats);
        let mut unanswered: Option<Instant> = None;
        loop {
            let said = tokio::select! {
                said = web::next(socket) => said,
                Some(message) = to_say.recv() => web::say(socket, &message).await.map(|()| Value::Null),
                _ = beat.tick() => {
                    // It's only there in name
                    if unanswered.replace(Instant::now()).is_some() {
                        return self.ended(Ended::default());
                    }
                    let last = self.state().last;
                    web::say(socket, &json!({ "op": 1, "d": last })).await.map(|()| Value::Null)
                }
            };
            let said = match said {
                Ok(said) => said,
                Err(ended) => return self.ended(ended),
            };
            if let Some(number) = said["s"].as_u64() {
                self.state().last = Some(number);
            }
            match said["op"].as_u64() {
                Some(0) => self.hear(said["t"].as_str().unwrap_or_default(), &said["d"]),
                Some(1) => {
                    let last = self.state().last;
                    if let Err(ended) = web::say(socket, &json!({ "op": 1, "d": last })).await {
                        return self.ended(ended);
                    }
                }
                Some(7) => return self.ended(Ended::default()),
                Some(9) => {
                    if said["d"] != true {
                        self.forget_session();
                    }
                    return self.ended(Ended::default());
                }
                Some(11) => {
                    if let Some(asked) = unanswered.take() {
                        self.state().latency = Some(asked.elapsed());
                    }
                }
                _ => {}
            }
        }
    }

    fn forget_session(&self) {
        let mut state = self.state();
        (state.resume, state.last) = (None, None);
    }

    /// What it means that the connection ended like this.
    fn ended(&self, ended: Ended) -> End {
        {
            let mut state = self.state();
            (state.to_gateway, state.latency) = (None, None);
            state.searches.clear();
        }
        let why = |key: Option<&'static str>| match (key, ended.code) {
            (Some(key), Some(code)) => problem(key).with("code", code),
            (None, Some(code)) => problem("discord.closed").with("code", code),
            _ if ended.said.is_empty() => problem("discord.lost"),
            _ => problem("platforms.unreachable").with("platform", "Discord").with("error", &ended.said),
        };
        match ended.code {
            Some(4004) => End::Refused(why(Some("discord.tokenRejected"))),
            Some(4010) => End::Refused(why(Some("discord.invalidShard"))),
            Some(4011) => End::Refused(why(Some("discord.shardingRequired"))),
            Some(4012) => End::Refused(why(Some("discord.versionNotSupported"))),
            Some(4013) => End::Refused(why(Some("discord.invalidIntents"))),
            Some(4014) => End::Refused(why(Some("discord.disallowedIntents"))),
            // The session is over, and another can begin
            Some(1000 | 1001 | 4007 | 4009) => {
                self.forget_session();
                End::Again(why(None))
            }
            _ => End::Again(why(None)),
        }
    }

    /// Discord shows it offline at once when it's told so.
    pub async fn leave(&self) {
        if let Some(mut socket) = self.socket.lock().await.take() {
            // quiet: it's gone either way
            let _ = socket.close(Some(CloseFrame { code: CloseCode::Normal, reason: "".into() })).await;
        }
    }

    pub fn counts(&self) -> Counts {
        let state = self.state();
        Counts {
            latency: state.latency.map(|own| own.as_millis() as u64),
            seen: state.users.len(),
            waiting: state.answers.values().filter(|own| own.is_awaited()).count(),
            ..Default::default()
        }
    }

    pub async fn send(&self, channel: &str, content: &str) -> Result<String> {
        let sent = self.web.ask(Ask::post(format!("/channels/{}/messages", id(channel)?)).with(json!({ "content": content }))).await.map_err(explain)?;
        Ok(text(&sent, "id"))
    }

    /// One that it's in, as it was last told of it.
    pub fn known_server(&self, id: &str) -> Option<(Server, String)> {
        let own = self.state().servers.get(id)?.clone();
        let icon = self.icon(id, own.icon.as_deref());
        Some((own, icon))
    }

    /// Up to so many members whose name begins with this, or any.
    pub async fn members(&self, server: &str, name: &str, most: usize) -> Result<Vec<Value>> {
        let found = {
            let mut state = self.state();
            let Some(to_gateway) = state.to_gateway.clone() else { return Err(problem("notConnected")) };
            state.searched += 1;
            let (tell, found) = oneshot::channel();
            let number = state.searched.to_string();
            let asks = json!({ "op": 8, "d": { "guild_id": server, "query": name, "limit": most, "nonce": number } });
            state.searches.insert(number, tell);
            // quiet: then nothing is found in time, and that's said
            let _ = to_gateway.send(asks);
            found
        };
        match timeout(MEMBERS, found).await {
            Ok(Ok(found)) => Ok(found),
            _ => Err(problem("discord.discordDidntSendTheMembers").with("seconds", MEMBERS.as_secs())),
        }
    }

    pub async fn set_commands(&self, commands: &[Command], without: &[String]) -> Result<(), Vec<Problem>> {
        let (application, names) = {
            let state = self.state();
            (state.application.clone(), state.servers.iter().map(|(id, own)| (id.clone(), own.name.clone())).collect())
        };
        set_all(&self.web, &application, &names, commands, without).await
    }
}

/// The same with its token alone, for one that's off.
pub async fn set_commands(root: &str, token: &str, commands: &[Command], without: &[String]) -> Result<(), Vec<Problem>> {
    let application = Platform::Discord.bot_of(token).ok_or_else(|| vec![problem("sync.noApplicationId")])?;
    set_all(&web(root, token), &application, &HashMap::new(), commands, without).await
}

/// Each server has exactly these commands afterwards, and so has the list for all of them. `names`
/// are of the servers that it's in.
async fn set_all(web: &Web, application: &str, names: &HashMap<String, String>, commands: &[Command], without: &[String]) -> Result<(), Vec<Problem>> {
    let mut scopes: Vec<&str> = commands.iter().map(|own| own.scope.as_str()).chain(without.iter().map(String::as_str)).collect();
    scopes.push(GLOBAL);
    scopes.sort_unstable();
    scopes.dedup();
    let mut wrong = Vec::new();
    for scope in scopes {
        let own = commands.iter().filter(|own| own.scope == scope).map(definition).collect();
        let path = match scope {
            GLOBAL => format!("/applications/{application}/commands"),
            server => format!("/applications/{application}/guilds/{server}/commands"),
        };
        let Err(trouble) = web.ask(Ask::put(path).with(Value::Array(own))).await else { continue };
        wrong.push(match (scope, names.get(scope)) {
            (GLOBAL, _) => problem("sync.globalFailed").because("error", explain(trouble)),
            // It isn't there, or may not have commands
            (_, None) if is_refusal(&trouble, 50001) => problem("sync.notInServers").with("scope", scope),
            (_, name) => problem("sync.guildFailed").with("guild", name.map_or(scope, String::as_str)).because("error", explain(trouble)),
        });
    }
    if wrong.is_empty() { Ok(()) } else { Err(wrong) }
}

fn definition(command: &Command) -> Value {
    use crate::commands::OptionType::*;
    let options = command.options.iter().map(|own| {
        let kind = match own.r#type {
            String => 3,
            Integer => 4,
            Boolean => 5,
            User => 6,
            Channel => 7,
            Role => 8,
            Mentionable => 9,
            Number => 10,
        };
        json!({ "type": kind, "name": own.name, "description": own.description, "required": own.required })
    });
    let mut all = json!({ "type": 1, "name": command.name, "description": command.description, "options": options.collect::<Vec<_>>() });
    if command.scope == GLOBAL {
        // Left out, it would be wherever the application's own settings say
        all["integration_types"] = if command.user_install { json!([0, 1]) } else { json!([0]) };
    }
    all
}

/// Something's ID, which goes in an address. It can be written as a mention too.
pub fn id(id: &str) -> Result<&str> {
    let id = id.trim();
    let id = id.strip_prefix('<').and_then(|own| own.strip_suffix('>')).map_or(id, |own| own.trim_start_matches(['#', '@', '!', '&']));
    if is_snowflake(id) { Ok(id) } else { Err(problem("discord.notAnId").with("text", id)) }
}
