//! A bot's time online, whatever its platform: it logs in, and again when that's lost, until it's
//! turned off or its platform refuses it.
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use paper::{blocks::Inputs, problem::Problem};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio::{
    sync::{mpsc::UnboundedSender, oneshot},
    task::JoinHandle,
    time::{sleep, timeout},
};

use crate::{
    commands::Command,
    discord::{self, Discord},
    platform::Platform,
    slack::{self, Slack},
    telegram::{self, Telegram},
};

/// How long it waits when it was just there, and how long until it logs in again after that: twice
/// as long each time.
const PAUSE: Duration = Duration::from_secs(1);
const FIRST_WAIT: Duration = Duration::from_secs(5);
const LONGEST_WAIT: Duration = Duration::from_secs(5 * 60);
/// How long it may take to say goodbye.
pub const GOODBYE: Duration = Duration::from_secs(2);

/// In milliseconds since 1970.
pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// Why a bot isn't online anymore.
pub enum End {
    /// The platform doesn't take it, however often it's asked.
    Refused(Problem),
    Lost(Problem),
    /// The platform wants it to connect again, which is nothing that anyone has to know.
    Again(Problem),
}

/// Who a bot is on its platform.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Identity {
    /// A Discord application, a Telegram bot, a Slack app.
    pub id: String,
    pub name: String,
    /// Where its picture is. Empty when it has none.
    pub avatar: String,
    /// How others write its name, with the "@".
    pub tag: String,
}

/// A server that a bot is in, or a channel in Slack.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Place {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub members: u64,
    pub channels: usize,
    pub roles: usize,
}

/// Something that was written where the bot could read it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Recent {
    pub content: String,
    pub author: String,
    pub author_id: String,
    pub channel: String,
    pub server: Option<String>,
    pub id: String,
}

/// A command that someone used.
#[derive(Debug, PartialEq)]
pub struct Used {
    pub name: String,
    pub server: Option<String>,
    /// What its event tells, and then what was typed with it by name.
    pub values: Value,
    pub options: Map<String, Value>,
}

/// What the page says of a bot's connection.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Counts {
    /// How long its platform takes to answer, in milliseconds.
    pub latency: Option<u64>,
    /// Who it saw in Discord, or how many chats it heard from in Telegram.
    pub seen: usize,
    /// What waits for its answer.
    pub waiting: usize,
    pub updates: u64,
    /// The one it's in, in Slack.
    pub workspace: String,
}

#[derive(Debug, PartialEq)]
pub enum News {
    /// It's logging in.
    Connecting,
    /// It's there, and as who. Also when that changes.
    Online(Identity),
    Offline {
        why: Problem,
        /// Until it tries again, if it does.
        again: Option<Duration>,
        /// It isn't one of the same tries.
        is_new: bool,
    },
    Places(Vec<Place>),
    Heard(Recent),
    /// One of its events, with what it tells.
    Happened(&'static str, Value),
    Used(Used),
    /// Something that nobody waits for didn't work.
    Trouble(Problem),
}

/// Where a session's news go.
pub struct Tells {
    pub bot: String,
    /// Which of the bot's lives this is.
    pub life: u64,
    pub to: UnboundedSender<Told>,
    is_online: AtomicBool,
    /// It was online since this was last asked.
    arrived: AtomicBool,
}

pub struct Told {
    pub bot: String,
    pub life: u64,
    pub news: News,
}

impl Tells {
    pub fn new(bot: &str, life: u64, to: UnboundedSender<Told>) -> Self {
        Self { bot: bot.into(), life, to, is_online: AtomicBool::new(false), arrived: AtomicBool::new(false) }
    }

    pub fn say(&self, news: News) {
        match news {
            News::Online(_) => {
                self.is_online.store(true, Relaxed);
                self.arrived.store(true, Relaxed);
            }
            News::Offline { .. } => self.is_online.store(false, Relaxed),
            _ => {}
        }
        // quiet: nobody is left to hear it when the panel ends
        let _ = self.to.send(Told { bot: self.bot.clone(), life: self.life, news });
    }

    pub fn happened(&self, event: &'static str, values: Value) {
        self.say(News::Happened(event, values));
    }

    pub fn is_online(&self) -> bool {
        self.is_online.load(Relaxed)
    }
}

#[derive(Clone)]
pub enum Session {
    Discord(Arc<Discord>),
    Telegram(Arc<Telegram>),
    Slack(Arc<Slack>),
}

/// The same for each of them.
macro_rules! each {
    ($session:expr, $own:ident => $does:expr) => {
        match $session {
            Session::Discord($own) => $does,
            Session::Telegram($own) => $does,
            Session::Slack($own) => $does,
        }
    };
}

impl Session {
    pub fn new(platform: Platform, root: &str, token: &str, tells: Tells) -> Result<Self, Problem> {
        Ok(match platform {
            Platform::Discord => Self::Discord(Arc::new(Discord::new(root, token, tells))),
            Platform::Telegram => Self::Telegram(Arc::new(Telegram::new(root, token, tells))),
            Platform::Slack => Self::Slack(Arc::new(Slack::new(root, token, tells)?)),
        })
    }

    pub fn tells(&self) -> &Tells {
        each!(self, own => &own.tells)
    }

    /// Logs in and stays there until it can't.
    async fn run(&self) -> End {
        each!(self, own => own.run().await)
    }

    async fn leave(&self) {
        each!(self, own => own.leave().await);
    }

    pub fn counts(&self) -> Counts {
        each!(self, own => own.counts())
    }

    /// The message's ID.
    pub async fn send(&self, place: &str, content: &str) -> Result<String, Problem> {
        each!(self, own => own.send(place, content).await)
    }

    /// Has what a flow wants done.
    pub async fn does(&self, block: &str, inputs: &Inputs) -> Result<Value, Problem> {
        each!(self, own => own.does(block, inputs).await)
    }

    /// What a flow reads. Slack's values are all known here.
    pub async fn read(&self, block: &str, inputs: &Inputs) -> Result<Value, Problem> {
        match self {
            Self::Discord(own) => own.read(block, inputs).await,
            Self::Telegram(own) => own.read(block, inputs).await,
            Self::Slack(own) => Ok(own.workspace().into()),
        }
    }

    /// What the platform says of a value of one of its types.
    pub async fn field(&self, kind: &str, field: &str, of: &Value) -> Result<Value, Problem> {
        each!(self, own => own.field(kind, field, of).await)
    }

    /// Has the platform know these commands, and none in the servers `without`.
    pub async fn set_commands(&self, commands: &[Command], without: &[String]) -> Result<(), Vec<Problem>> {
        match self {
            Self::Discord(own) => own.set_commands(commands, without).await,
            Self::Telegram(own) => own.set_commands(commands).await.map_err(|why| vec![why]),
            // Slack only takes them from its own settings
            Self::Slack(_) => Ok(()),
        }
    }
}

pub struct Life {
    pub session: Session,
    /// Dropped to end it.
    stop: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

impl Life {
    /// Logs in once `before` has ended: a platform may not take the same bot twice.
    pub fn start(session: Session, before: Option<JoinHandle<()>>) -> Self {
        let (stop, stopped) = oneshot::channel();
        let own = session.clone();
        let task = tokio::spawn(async move {
            if let Some(before) = before {
                // quiet: it ended either way
                let _ = before.await;
            }
            tokio::select! {
                () = live(&own) => {}
                _ = stopped => {
                    // quiet: its platform notices by itself when it's gone
                    let _ = timeout(GOODBYE, own.leave()).await;
                }
            }
        });
        Self { session, stop, task }
    }

    /// Ends it. What's returned is done when it's gone.
    pub fn end(self) -> JoinHandle<()> {
        drop(self.stop);
        self.task
    }
}

async fn live(session: &Session) {
    let tells = session.tells();
    // Since it was last there
    let mut failures = 0;
    loop {
        if !tells.is_online() {
            tells.say(News::Connecting);
        }
        tells.arrived.store(false, Relaxed);
        let end = session.run().await;
        let arrived = tells.arrived.load(Relaxed);
        if arrived {
            failures = 0;
        }
        let (why, wait) = match end {
            End::Refused(why) => return tells.say(News::Offline { why, again: None, is_new: failures == 0 }),
            End::Again(_) if arrived => {
                sleep(PAUSE).await;
                continue;
            }
            End::Lost(why) if arrived => (why, PAUSE),
            End::Again(why) | End::Lost(why) => (why, (FIRST_WAIT * 2_u32.pow(failures.min(10))).min(LONGEST_WAIT)),
        };
        tells.say(News::Offline { why, again: Some(wait).filter(|wait| *wait > PAUSE), is_new: failures == 0 });
        failures += 1;
        sleep(wait).await;
    }
}

/// Asks a platform with a token alone who it's for, so that a bot that runs with another one isn't touched.
pub async fn check(platform: Platform, root: &str, token: &str) -> Result<String, Problem> {
    match platform {
        Platform::Discord => discord::check(root, token).await,
        Platform::Telegram => telegram::check(root, token).await,
        Platform::Slack => slack::check(root, token).await,
    }
}

/// What a flow makes to be sent later, such as a button, or `None` for a block that has something done.
pub fn build(platform: Platform, block: &str, inputs: &Inputs) -> Option<Result<Value, Problem>> {
    match platform {
        Platform::Discord => discord::build(block, inputs),
        Platform::Telegram => telegram::build(block, inputs),
        Platform::Slack => slack::build(block, inputs),
    }
}

/// What a value says about itself, or `None` when its platform has to be asked.
pub fn known(kind: &str, field: &str, of: &Value) -> Option<Result<Value, Problem>> {
    discord::known(kind, field, of).or_else(|| telegram::known(kind, field, of)).or_else(|| slack::known(kind, field, of))
}

/// The same as `Session::set_commands`, for a bot that's off.
pub async fn set_commands(platform: Platform, root: &str, token: &str, commands: &[Command], without: &[String]) -> Result<(), Vec<Problem>> {
    match platform {
        Platform::Discord => discord::set_commands(root, token, commands, without).await,
        Platform::Telegram => telegram::set_commands(root, token, commands).await.map_err(|why| vec![why]),
        Platform::Slack => Ok(()),
    }
}
