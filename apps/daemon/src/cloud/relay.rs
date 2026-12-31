//! The connection to Cloud that browsers reach this computer through. Cloud passes on each browser's
//! messages, and this is where their sessions begin and end. A browser that signed in talks to the hub
//! the same way as one on this computer.
use std::{collections::HashMap, rc::Rc, sync::LazyLock, time::Duration};

use anyhow::{Context, Result, ensure};
use base64::{Engine, prelude::BASE64_STANDARD};
use fetch::Client;
use futures_util::{Sink, SinkExt, StreamExt};
use paper::link;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, DuplexStream, WriteHalf, duplex, split},
    sync::mpsc::{Sender, UnboundedSender, channel},
    task::{AbortHandle, spawn_local},
    time::{Instant, interval, sleep, timeout},
};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{
        self, Message,
        handshake::derive_accept_key,
        protocol::{Role, WebSocketConfig},
    },
};

use super::{
    codec::{Key, Refused, Untrusted},
    contract::Forward,
    door::Pending,
    grants::{Apps, Calls},
    lines::Link,
    session::{SILENCE, Session},
    trust::{Trust, now},
};
use crate::hub::{Event, Place};

/// The most that Cloud passes on at once.
const WIRE: usize = 2 * 1024 * 1024;
/// How much of what the hub says goes into one message, and how many of them wait.
const CHUNK: usize = 64 * 1024;
const WAITING: usize = 16;
const SESSIONS: usize = 64;
/// How many may be signing in at once, and for how long.
const SIGNING_IN: usize = 16;
const SIGN_IN: u64 = 30_000;
/// The longest that a session lasts before its browser signs in again.
const LONGEST: u64 = 12 * 60 * 60 * 1000;
const CONNECT: Duration = Duration::from_secs(15);
/// How often both ends of everything say that they're still there.
const BEAT: Duration = Duration::from_secs(15);
const FIRST_RETRY: Duration = Duration::from_secs(1);
const LAST_RETRY: Duration = Duration::from_secs(30);

static CLIENT: LazyLock<Client> = LazyLock::new(|| fetch::straight().build().expect("a web client"));

pub struct Relay {
    pub trust: Rc<Trust>,
    pub hub: UnboundedSender<Event>,
    pub apps: Apps,
}

/// A browser, by the name that Cloud gave it.
struct Browser {
    since: u64,
    state: State,
}

enum State {
    /// It heard this computer's hello.
    Asked(Pending),
    Open {
        session: Box<Session>,
        to_hub: WriteHalf<DuplexStream>,
        from_hub: FromHub,
    },
}

/// What reads the hub's end. The hub hears that the browser is gone once this is, and `to_hub`.
struct FromHub(AbortHandle);

impl Drop for FromHub {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// What the hub says to a browser, or that it says nothing more.
type Said = (String, Option<Vec<u8>>);

impl Relay {
    /// Keeps a connection for as long as the link is this one. `connected` hears when there is one.
    pub async fn run(&self, link: &Link, connected: impl Fn(bool)) {
        let mut wait = FIRST_RETRY;
        loop {
            let began = Instant::now();
            let went = self.connect(link, || connected(true)).await;
            connected(false);
            // Nothing that Cloud says when it lets go changes what's trusted here
            eprintln!("papercrane: Paperboard Cloud is away: {}", went.map_or_else(|error| format!("{error:#}"), |()| "it hung up".into()));
            if began.elapsed() > LAST_RETRY {
                wait = FIRST_RETRY;
            }
            let mut late = [0];
            // quiet: without it the computers would only all come back at the same moment
            let _ = getrandom::fill(&mut late);
            sleep(wait + wait / 4 * u32::from(late[0]) / 256).await;
            wait = (wait * 2).min(LAST_RETRY);
        }
    }

    async fn connect(&self, link: &Link, connected: impl FnOnce()) -> Result<()> {
        let key = BASE64_STANDARD.encode({
            let mut key = [0; 16];
            getrandom::fill(&mut key)?;
            key
        });
        let asked = CLIENT.get(format!("{}/v1/relay/daemon/{}", link.at.cloud_origin, self.trust.keys.id)).bearer_auth(self.trust.token());
        let asked = asked.header("Connection", "Upgrade").header("Upgrade", "websocket");
        let answer = timeout(CONNECT, asked.header("Sec-WebSocket-Version", "13").header("Sec-WebSocket-Key", &key).send()).await.context("no answer")??;
        ensure!(answer.status() == 101, "it answered {}", answer.status());
        let accepted = answer.headers().get("Sec-WebSocket-Accept");
        ensure!(accepted.is_some_and(|said| *said == derive_accept_key(key.as_bytes())), "it doesn't speak WebSocket");
        let limits = WebSocketConfig::default().max_message_size(Some(WIRE)).max_frame_size(Some(WIRE));
        let socket = WebSocketStream::from_raw_socket(answer.upgrade().await?, Role::Client, Some(limits)).await;
        connected();
        let (mut out, mut heard) = socket.split();
        let (own, mut said) = channel(WAITING);
        let mut on = On { relay: self, link, own, calls: Calls::new(self.trust.clone(), self.apps.clone()), browsers: HashMap::new(), not_before: 0 };
        let mut beat = interval(BEAT);
        beat.tick().await;
        let mut is_there = true;
        loop {
            let answers = tokio::select! {
                message = heard.next() => {
                    is_there = true;
                    match message {
                        Some(Ok(Message::Text(text))) => on.hear(text.as_bytes()).await,
                        Some(Ok(Message::Close(_))) | None => return Ok(()),
                        Some(Ok(_)) => Vec::new(),
                        Some(Err(error)) => return Err(error.into()),
                    }
                }
                Some((name, said)) = said.recv() => on.pass_on(&name, said),
                (id, payload) = on.calls.next() => vec![answered(&id, &payload)],
                _ = beat.tick() => {
                    ensure!(std::mem::take(&mut is_there), "it says nothing anymore");
                    send(&mut out, Message::Ping(tungstenite::Bytes::new())).await?;
                    on.beat()
                }
            };
            for answer in answers {
                send(&mut out, Message::text(answer.to_string())).await?;
            }
        }
    }
}

/// To an AI app, by what Cloud named its message.
fn answered(id: &Key, payload: &Value) -> Value {
    json!({ "kind": "mcp_response", "id": id, "payload": payload })
}

/// A connection that takes nothing for so long is as good as gone.
async fn send(out: &mut (impl Sink<Message, Error = tungstenite::Error> + Unpin), message: Message) -> Result<()> {
    Ok(timeout(CONNECT, out.send(message)).await.context("it takes nothing anymore")??)
}

/// What goes on over one connection.
struct On<'a> {
    relay: &'a Relay,
    link: &'a Link,
    own: Sender<Said>,
    calls: Calls,
    browsers: HashMap<String, Browser>,
    /// Passes from before this don't count: their owner ended them. Cloud says so again at each
    /// connection. The worst it does by lying is that people have to touch their passkey again.
    not_before: u64,
}

impl On<'_> {
    /// What to answer to something that Cloud said or passed on.
    async fn hear(&mut self, text: &[u8]) -> Vec<Value> {
        let went = async {
            let mut message = Untrusted::parse(text, WIRE)?.fields()?;
            if message.take("kind").as_deref() == Some("mcp_request") {
                let Forward { id, grant, payload } = message.rest().read()?;
                return Ok(self.calls.hear(id.clone(), grant, payload).map(|payload| answered(&id, &payload)).into_iter().collect());
            }
            let what = message.take("type").unwrap_or_default();
            let browser = message.take("clientId");
            match (what.as_str(), browser) {
                ("relay:ping", browser) => {
                    let mut answer = json!({ "type": "relay:pong", "ts": now() });
                    if let Some(browser) = browser {
                        answer["clientId"] = browser.into();
                    }
                    Ok(vec![answer])
                }
                ("relay:passes", _) => Ok(self.end_passes(message.rest().read()?)),
                (_, Some(browser)) => Ok(self.hear_browser(browser, &what, message.rest()).await),
                _ => Ok(Vec::new()),
            }
        };
        went.await.unwrap_or_else(|why: Refused| {
            eprintln!("papercrane: Paperboard Cloud said something that makes no sense: {why}");
            Vec::new()
        })
    }

    async fn hear_browser(&mut self, name: String, what: &str, message: Untrusted) -> Vec<Value> {
        let said = match what {
            "session:hello" => self.greet(&name, message),
            "session:auth" => self.sign_in(&name, message),
            "session:frame" => match self.carry(&name, message).await {
                Ok(()) => return Vec::new(),
                Err(why) => Err(why),
            },
            "session:refused" | "relay:client_left" => {
                self.browsers.remove(&name);
                return Vec::new();
            }
            _ => return Vec::new(),
        };
        match said {
            Ok(said) => vec![to(&name, said)],
            Err(why) => {
                self.browsers.remove(&name);
                vec![refusal(&name, why.code)]
            }
        }
    }

    fn greet(&mut self, name: &str, hello: Untrusted) -> Result<Value, Refused> {
        // One that begins again has nothing left of before
        self.browsers.remove(name);
        let signing_in = self.browsers.values().filter(|browser| matches!(browser.state, State::Asked(_))).count();
        if self.browsers.len() >= SESSIONS || signing_in >= SIGNING_IN {
            return Err(Refused::new("busy", "too many browsers"));
        }
        let trust = &self.relay.trust;
        let (pending, said) = Pending::answer(hello, &trust.keys, &trust.members(), &self.link.trusted)?;
        self.browsers.insert(name.into(), Browser { since: now(), state: State::Asked(pending) });
        Ok(said)
    }

    fn sign_in(&mut self, name: &str, auth: Untrusted) -> Result<Value, Refused> {
        let early = || Refused::new("unexpected_message", "it didn't say hello first");
        let Some(Browser { since, state: State::Asked(pending) }) = self.browsers.remove(name) else { return Err(early()) };
        let trust = &self.relay.trust;
        let signed_in = pending.sign_in(auth, &trust.keys, &self.link.trusted, &|id| trust.key_of(id), self.not_before, now())?;
        let (session, ready) = Session::start(signed_in, now());
        let (ours, theirs) = duplex(CHUNK);
        let (read, write) = split(theirs);
        let (sender, reader) = link::open(read, write);
        // quiet: fails only when the daemon itself is ending
        let _ = self.relay.hub.send(Event::Connected(sender, reader, Place::Cloud));
        let (mut from_hub, to_hub) = split(ours);
        let (own, browser) = (self.own.clone(), name.to_string());
        let reads = spawn_local(async move {
            let mut chunk = vec![0; CHUNK];
            while let Ok(length @ 1..) = from_hub.read(&mut chunk).await {
                if own.send((browser.clone(), Some(chunk[..length].into()))).await.is_err() {
                    return;
                }
            }
            // quiet: the connection is gone, and all its browsers with it
            let _ = own.send((browser, None)).await;
        });
        let state = State::Open { session: Box::new(session), to_hub, from_hub: FromHub(reads.abort_handle()) };
        self.browsers.insert(name.into(), Browser { since, state });
        Ok(ready)
    }

    async fn carry(&mut self, name: &str, frame: Untrusted) -> Result<(), Refused> {
        let state = self.browsers.get_mut(name).map(|browser| &mut browser.state);
        let Some(State::Open { session, to_hub, .. }) = state else { return Err(Refused::new("unexpected_message", "it hasn't signed in")) };
        if let Some(bytes) = session.hear(frame, now())? {
            to_hub.write_all(&bytes).await.map_err(|_| Refused::new("closed", "the hub is gone"))?;
        }
        Ok(())
    }

    fn pass_on(&mut self, name: &str, said: Option<Vec<u8>>) -> Vec<Value> {
        let Some(State::Open { session, from_hub, .. }) = self.browsers.get_mut(name).map(|browser| &mut browser.state) else { return Vec::new() };
        if let Some(bytes) = said {
            return vec![to(name, session.send(&bytes))];
        }
        // The same name may be another session's by now, which has a hub of its own
        if !from_hub.0.is_finished() {
            return Vec::new();
        }
        self.browsers.remove(name);
        vec![refusal(name, "closed")]
    }

    /// Says that this computer is still there, and lets go of browsers that aren't.
    fn beat(&mut self) -> Vec<Value> {
        let now = now();
        let mut said = Vec::new();
        self.browsers.retain(|name, browser| {
            let age = now.saturating_sub(browser.since);
            let over = match &mut browser.state {
                State::Open { session, .. } if session.is_ready() => {
                    said.push(to(name, session.heartbeat(now)));
                    if now.saturating_sub(session.last_heard) > SILENCE { Some("idle") } else { (age > LONGEST).then_some("over") }
                }
                _ => (age > SIGN_IN).then_some("handshake_timeout"),
            };
            said.extend(over.map(|code| refusal(name, code)));
            over.is_none()
        });
        said
    }

    fn end_passes(&mut self, EndPasses { not_before }: EndPasses) -> Vec<Value> {
        // One from the future would end passes that are yet to be given
        let at = not_before.min(now());
        if at <= self.not_before {
            return Vec::new();
        }
        self.not_before = at;
        let ended: Vec<String> = self.browsers.iter().filter(|(_, browser)| browser.since <= at).map(|(name, _)| name.clone()).collect();
        for name in &ended {
            self.browsers.remove(name);
        }
        ended.iter().map(|name| refusal(name, "access_ended")).collect()
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EndPasses {
    #[serde(deserialize_with = "super::codec::whole::<_, 0>")]
    not_before: u64,
}

fn to(browser: &str, mut said: Value) -> Value {
    said["clientId"] = browser.into();
    said
}

/// Only a hint for the browser: it isn't sealed.
fn refusal(browser: &str, code: &str) -> Value {
    to(browser, json!({ "type": "session:refused", "code": code }))
}
