//! One Slack bot. Slack tells it what happens over a connection that the bot opens, and wants a new
//! one every few hours.
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use paper::problem::{Problem, Result};
use reqwest::Url;
use serde_json::{Map, Value, json};
use tokio::time::timeout;

use crate::{
    WORDS,
    life::{Counts, End, Identity, News, Place, Recent, Tells, Used, now},
    platform::{Platform, SlackTokens},
    web::{self, Ask, Ended, Socket, Trouble, Web},
};

mod does;

pub use does::{build, known};

/// Slack shows that it's there more often than this.
const SILENCE: Duration = Duration::from_secs(60);
/// How long something that someone did can be answered.
const LONGEST: u64 = 30 * 60_000;
const MOST: usize = 500;
const MOST_CHANNELS: usize = 1000;
/// How many fields a modal has at most.
pub const FIELDS: usize = 10;
/// Slack's own, which are nobody.
const NOBODY: [&str; 2] = ["USLACKBOT", "USLACK"];

/// What Slack says no with, and our words for it.
const REFUSALS: [(&str, &str); 26] = [
    ("invalid_auth", "slack.refusals.invalidAuth"),
    ("not_authed", "slack.refusals.notAuthed"),
    ("token_revoked", "slack.refusals.tokenRevoked"),
    ("token_expired", "slack.refusals.tokenExpired"),
    ("account_inactive", "slack.refusals.accountInactive"),
    ("not_in_channel", "slack.refusals.notInChannel"),
    ("channel_not_found", "slack.refusals.channelNotFound"),
    ("user_not_found", "slack.refusals.userNotFound"),
    ("message_not_found", "slack.refusals.messageNotFound"),
    ("is_archived", "slack.refusals.isArchived"),
    ("expired_trigger_id", "slack.refusals.expiredTriggerId"),
    ("invalid_trigger_id", "slack.refusals.invalidTriggerId"),
    ("name_taken", "slack.refusals.nameTaken"),
    ("invalid_name_specials", "slack.refusals.invalidNameSpecials"),
    ("invalid_name_maxlength", "slack.refusals.invalidNameMaxlength"),
    ("already_in_channel", "slack.refusals.alreadyInChannel"),
    ("cant_kick_self", "slack.refusals.cantKickSelf"),
    ("cant_update_message", "slack.refusals.cantUpdateMessage"),
    ("cant_delete_message", "slack.refusals.cantDeleteMessage"),
    ("already_reacted", "slack.refusals.alreadyReacted"),
    ("no_reaction", "slack.refusals.noReaction"),
    ("invalid_name", "slack.refusals.invalidName"),
    ("already_pinned", "slack.refusals.alreadyPinned"),
    ("no_pin", "slack.refusals.noPin"),
    ("time_in_past", "slack.refusals.timeInPast"),
    ("time_too_far", "slack.refusals.timeTooFar"),
];

#[derive(Default)]
struct State {
    me: Identity,
    /// The bot as someone in the workspace.
    user: String,
    workspace: String,
    workspace_id: String,
    /// What can still be answered, by the ID that Slack gave it: since when, and where.
    waiting: HashMap<String, (u64, Option<String>)>,
}

pub struct Slack {
    web: Web,
    /// What opens the connection has a token of its own.
    opens: Web,
    app: String,
    /// Where answers may go.
    answers: String,
    pub tells: Tells,
    state: Mutex<State>,
    socket: tokio::sync::Mutex<Option<Socket>>,
}

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// What Slack said, in words.
pub fn explain(trouble: Trouble) -> Problem {
    match trouble {
        Trouble::Unreachable(error) => problem("platforms.unreachable").with("platform", "Slack").with("error", error),
        Trouble::Refused { status, said } => match said["error"].as_str() {
            Some("missing_scope") => problem("slack.missingScope").with("scope", said["needed"].as_str().unwrap_or_default()),
            Some(code) => match REFUSALS.iter().find(|(own, _)| *own == code) {
                Some((_, key)) => problem(key),
                None => problem("slack.refused").with("code", code),
            },
            None => problem("platforms.answered").with("platform", "Slack").with("status", status),
        },
    }
}

/// A token that Slack refuses once, it refuses always. So it does with what the app isn't allowed.
fn end(trouble: Trouble) -> End {
    let is_no = matches!(&trouble, Trouble::Refused { said, .. } if said["error"].as_str().is_some_and(|own| !matches!(own, "internal_error" | "fatal_error" | "service_unavailable" | "ratelimited" | "request_timeout")));
    if is_no { End::Refused(explain(trouble)) } else { End::Lost(explain(trouble)) }
}

fn some(of: &Value) -> Option<&str> {
    of.as_str().filter(|own| !own.is_empty())
}

fn text(of: &Value) -> String {
    of.as_str().unwrap_or_default().into()
}

/// Has Slack do this. It takes fields, of which those that aren't text are JSON.
async fn call(web: &Web, method: &str, with: Value) -> Result<Value, Trouble> {
    let Value::Object(with) = with else { unreachable!("they're always fields") };
    let ask = with.into_iter().filter(|(_, own)| !own.is_null()).fold(Ask::post(method), |ask, (name, own)| match own {
        Value::String(own) => ask.field(name, own),
        own => ask.field(name, own),
    });
    let said = web.ask(ask).await?;
    if said["ok"] == true { Ok(said) } else { Err(Trouble::Refused { status: 200, said }) }
}

fn webs(root: &str, tokens: &SlackTokens) -> (Web, Web) {
    let own = |token: &str| Web::new(format!("{root}/"), Some(&format!("Bearer {}", token.trim())));
    (own(&tokens.bot), own(&tokens.app))
}

/// The app that both tokens are for. What runs with others isn't touched.
pub async fn check(root: &str, credential: &str) -> Result<String> {
    let app = Platform::Slack.bot_of(credential).unwrap_or_default();
    let (web, opens) = webs(root, &SlackTokens::read(credential)?);
    let auth = call(&web, "auth.test", json!({})).await.map_err(explain)?;
    is_app(&web, &auth, &app).await.map_err(|own| own.unwrap_or_else(explain))?;
    // An address that nobody uses proves that this token opens connections
    call(&opens, "apps.connections.open", json!({})).await.map_err(explain)?;
    Ok(app)
}

/// Both tokens have to be the same app's.
async fn is_app(web: &Web, auth: &Value, app: &str) -> Result<(), Result<Problem, Trouble>> {
    let Some(bot) = some(&auth["bot_id"]) else { return Err(Ok(problem("slack.thatSlackTokenIsntA"))) };
    let bot = call(web, "bots.info", json!({ "bot": bot })).await.map_err(Err)?;
    match some(&bot["bot"]["app_id"]) {
        Some(own) if own == app => Ok(()),
        Some(_) => Err(Ok(problem("slack.theBotTokenAndThe"))),
        None => Err(Ok(problem("slack.slackDidntSayWhichApp"))),
    }
}

impl Slack {
    /// `root` is where its API is.
    pub fn new(root: &str, credential: &str, tells: Tells) -> Result<Self> {
        let tokens = SlackTokens::read(credential)?;
        let (web, opens) = webs(root, &tokens);
        let answers = match Url::parse(root) {
            Ok(url) if url.host_str() != Some("slack.com") => url.origin().ascii_serialization(),
            _ => "https://hooks.slack.com".into(),
        };
        let app = Platform::Slack.bot_of(credential).unwrap_or_default();
        Ok(Self { web, opens, app, answers, tells, state: Mutex::default(), socket: tokio::sync::Mutex::default() })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn trouble(&self, why: Problem) {
        self.tells.say(News::Trouble(why));
    }

    pub async fn call(&self, method: &str, with: Value) -> Result<Value> {
        call(&self.web, method, with).await.map_err(explain)
    }

    pub fn workspace(&self) -> String {
        self.state().workspace.clone()
    }

    pub async fn run(self: &Arc<Self>) -> End {
        let mut held = self.socket.lock().await;
        *held = None;
        let is_first = self.state().user.is_empty();
        if is_first && let Err(why) = self.introduce().await {
            return match why {
                Ok(why) => End::Refused(why),
                Err(trouble) => end(trouble),
            };
        }
        let opened = match call(&self.opens, "apps.connections.open", json!({})).await {
            Ok(own) => web::connect(some(&own["url"]).unwrap_or_default()).await,
            Err(trouble) => return end(trouble),
        };
        let socket = match opened {
            Ok(own) => held.insert(own),
            Err(trouble) => return End::Lost(explain(trouble)),
        };
        loop {
            let said = match timeout(SILENCE, web::next(socket)).await {
                Ok(Ok(said)) => said,
                Ok(Err(ended)) => return End::Lost(self.dropped(&ended)),
                Err(_) => return End::Lost(self.dropped(&Ended::default())),
            };
            // Slack sends again what isn't acknowledged within three seconds. A flow answers on its own
            if let Some(envelope) = some(&said["envelope_id"])
                && let Err(ended) = web::say(socket, &json!({ "envelope_id": envelope })).await
            {
                return End::Lost(self.dropped(&ended));
            }
            let body = &said["payload"];
            match said["type"].as_str() {
                Some("hello") => {
                    let (me, user) = {
                        let state = self.state();
                        (state.me.clone(), state.user.clone())
                    };
                    self.tells.say(News::Online(me));
                    if is_first {
                        self.tells.happened("bot-ready", json!({ "bot": user }));
                    }
                    self.list_channels();
                }
                Some("disconnect") if said["reason"] == "link_disabled" => return End::Lost(self.dropped(&Ended::default())),
                Some("disconnect") => return End::Again(self.dropped(&Ended::default())),
                Some("events_api") => {
                    if let Some(why) = self.on_event(&body["event"]) {
                        return End::Refused(problem(why));
                    }
                }
                Some("slash_commands") => self.on_command(body),
                Some("interactive") => self.on_interaction(body),
                _ => {}
            }
        }
    }

    /// Asks Slack who the bot is.
    async fn introduce(&self) -> Result<(), Result<Problem, Trouble>> {
        let auth = call(&self.web, "auth.test", json!({})).await.map_err(Err)?;
        is_app(&self.web, &auth, &self.app).await?;
        let Some(user) = some(&auth["user_id"]) else { return Err(Ok(problem("slack.slackDidntSayWhoThe"))) };
        let own = call(&self.web, "users.info", json!({ "user": user })).await.map_err(Err)?;
        let (own, profile) = (&own["user"], &own["user"]["profile"]);
        let handle = some(&own["name"]).or(some(&auth["user"])).unwrap_or_default();
        let name = some(&profile["display_name"]).or(some(&own["real_name"])).unwrap_or(handle);
        let me = Identity { id: self.app.clone(), name: name.into(), avatar: text(&profile["image_72"]), tag: format!("@{handle}") };
        let mut state = self.state();
        (state.me, state.user) = (me, user.into());
        (state.workspace, state.workspace_id) = (text(&auth["team"]), text(&auth["team_id"]));
        Ok(())
    }

    fn dropped(&self, ended: &Ended) -> Problem {
        let key = |why, plain| if ended.said.is_empty() { problem(plain) } else { problem(why).with("why", &ended.said) };
        if self.tells.is_online() { key("slack.droppedWhy", "slack.dropped") } else { key("slack.closedBeforeReadyWhy", "slack.closedBeforeReady") }
    }

    pub async fn leave(&self) {
        if let Some(mut socket) = self.socket.lock().await.take() {
            // quiet: it's gone either way
            let _ = socket.close(None).await;
        }
    }

    pub fn counts(&self) -> Counts {
        let state = self.state();
        Counts { waiting: state.waiting.len(), workspace: state.workspace.clone(), ..Default::default() }
    }

    pub async fn send(&self, channel: &str, content: &str) -> Result<String> {
        let sent = self.call("chat.postMessage", json!({ "channel": channel, "text": content })).await?;
        some(&sent["ts"]).map(Into::into).ok_or_else(|| problem("slack.slackDidntSayWhichMessage"))
    }

    /// Asks Slack for the channels that the bot is in.
    fn list_channels(self: &Arc<Self>) {
        let own = self.clone();
        tokio::spawn(async move {
            let (mut found, mut next) = (Vec::new(), String::new());
            loop {
                let asks = json!({ "types": "public_channel,private_channel", "exclude_archived": true, "limit": 200, "cursor": some(&json!(next)) });
                let page = match own.call("users.conversations", asks).await {
                    Ok(page) => page,
                    Err(why) => return own.trouble(problem("slack.theChannelsItsInCouldnt").because("error", why)),
                };
                found.extend(page["channels"].as_array().into_iter().flatten().filter_map(|own| {
                    let id = some(&own["id"])?;
                    let name = some(&own["name"]).unwrap_or(id);
                    Some(Place { id: id.into(), name: name.into(), members: own["num_members"].as_u64().unwrap_or_default(), ..Default::default() })
                }));
                next = text(&page["response_metadata"]["next_cursor"]);
                if next.is_empty() || found.len() >= MOST_CHANNELS {
                    break;
                }
            }
            found.truncate(MOST_CHANNELS);
            own.tells.say(News::Places(found));
        });
    }

    fn is_me(&self, user: &Value) -> bool {
        some(user).is_some_and(|own| own == self.state().user)
    }

    /// Whether a bot wrote it, or nobody did.
    fn is_no_person(&self, message: &Value) -> bool {
        let user = message["user"].as_str().unwrap_or_default();
        some(&message["bot_id"]).is_some() || message["subtype"] == "bot_message" || NOBODY.contains(&user) || self.is_me(&message["user"])
    }

    /// Returns why Slack lets the bot go, when it does.
    fn on_event(self: &Arc<Self>, event: &Value) -> Option<&'static str> {
        let channel = text(&event["channel"]);
        let message = |of: &Value| {
            let thread = some(&of["thread_ts"]).filter(|own| of["ts"] != *own);
            json!({
                "message": { "id": of["ts"], "channel": channel },
                "text": text(&of["text"]),
                "author": text(&of["user"]),
                "channel": channel,
                "thread": thread.map(|own| json!({ "id": own, "channel": channel })),
            })
        };
        match event["type"].as_str()? {
            "message" => match event["subtype"].as_str() {
                Some("message_changed") => {
                    let now = &event["message"];
                    // A link's preview arriving isn't an edit
                    if !self.is_no_person(now) && now["text"] != event["previous_message"]["text"] {
                        self.tells.happened("message-edited", message(now));
                    }
                }
                Some("message_deleted") => {
                    if !self.is_no_person(&event["previous_message"]) && some(&event["deleted_ts"]).is_some() {
                        let own = json!({ "message": { "id": event["deleted_ts"], "channel": channel }, "channel": channel });
                        self.tells.happened("message-deleted", own);
                    }
                }
                // Joins and the like are told of on their own
                None | Some("thread_broadcast" | "file_share" | "me_message") => {
                    let (Some(user), Some(id), false) = (some(&event["user"]), some(&event["ts"]), self.is_no_person(event)) else { return None };
                    self.tells.say(News::Heard(Recent {
                        content: text(&event["text"]),
                        author: user.into(),
                        author_id: user.into(),
                        channel: channel.clone(),
                        server: some(&event["team"]).map_or_else(|| Some(self.state().workspace_id.clone()), |own| Some(own.into())),
                        id: id.into(),
                    }));
                    self.tells.happened("message-received", message(event));
                }
                _ => {}
            },
            "app_mention" if !self.is_no_person(event) => self.tells.happened("bot-mentioned", message(event)),
            "app_uninstalled" => return Some("slack.uninstalled"),
            "tokens_revoked" if event["tokens"]["bot"].as_array().is_some_and(|own| !own.is_empty()) => return Some("slack.revoked"),
            kind @ ("reaction_added" | "reaction_removed") => {
                let on = &event["item"];
                if on["type"] == "message" && !self.is_me(&event["user"]) {
                    let own = json!({
                        "emoji": event["reaction"],
                        "user": event["user"],
                        "message": { "id": on["ts"], "channel": on["channel"] },
                        "channel": on["channel"],
                    });
                    self.tells.happened(if kind == "reaction_added" { "reaction-added" } else { "reaction-removed" }, own);
                }
            }
            kind @ ("member_joined_channel" | "member_left_channel") => {
                let has_joined = kind == "member_joined_channel";
                if !self.is_me(&event["user"]) {
                    let own = json!({ "user": event["user"], "channel": channel });
                    self.tells.happened(if has_joined { "member-joined" } else { "member-left" }, own);
                    return None;
                }
                // That the bot left is said in another way too
                if has_joined {
                    self.tells.happened("bot-added", json!({ "channel": channel, "by": some(&event["inviter"]) }));
                }
                self.list_channels();
            }
            "channel_left" | "group_left" => {
                self.tells.happened("bot-removed", json!({ "channel": channel }));
                self.list_channels();
            }
            "channel_created" => {
                let own = &event["channel"];
                self.tells.happened("channel-created", json!({ "channel": own["id"], "name": own["name"], "creator": own["creator"] }));
            }
            _ => {}
        }
        None
    }

    /// Keeps where something can be answered.
    fn note(&self, id: &str, address: Option<&str>) {
        let mut state = self.state();
        let oldest = now().saturating_sub(LONGEST);
        state.waiting.retain(|_, (at, _)| *at > oldest);
        if state.waiting.len() >= MOST
            && let Some(first) = state.waiting.iter().min_by_key(|(_, own)| own.0).map(|(id, _)| id.clone())
        {
            state.waiting.remove(&first);
        }
        state.waiting.insert(id.into(), (now(), address.map(Into::into)));
    }

    /// What Slack knows this by, while it can be answered.
    pub fn trigger<'a>(&self, interaction: &'a str) -> Result<&'a str> {
        self.address(interaction).map(|_| interaction)
    }

    fn address(&self, interaction: &str) -> Result<Option<String>> {
        let own = self.state().waiting.get(interaction).filter(|(at, _)| now().saturating_sub(*at) < LONGEST).map(|(_, address)| address.clone());
        own.ok_or_else(|| problem("slack.interactionCantBeAnsweredIt").with("id", interaction))
    }

    /// Answers where Slack said to, which has to be Slack's.
    pub async fn respond(&self, interaction: &str, message: &Value) -> Result<()> {
        let address = self.address(interaction)?.ok_or_else(|| problem("slack.aGlobalShortcutOrA"))?;
        let url = Url::parse(&address).ok().filter(|own| own.origin().ascii_serialization() == self.answers);
        let url = url.ok_or_else(|| problem("slack.slacksAnswerAddressForThis"))?;
        web::post(url, message).await.map_err(|trouble| match trouble {
            Trouble::Refused { status, said } => {
                problem("slack.slackDidntTakeTheAnswer").with("status", status).with("reason", said.as_str().unwrap_or_default())
            }
            other => explain(other),
        })
    }

    fn on_command(&self, body: &Value) {
        let name = text(&body["command"]).trim_start_matches('/').to_lowercase();
        let Some(trigger) = some(&body["trigger_id"]) else { return self.trouble(problem("slack.slackSentWithoutATrigger").with("name", name)) };
        self.note(trigger, some(&body["response_url"]));
        let values = json!({ "interaction": trigger, "user": body["user_id"], "channel": body["channel_id"], "arguments": text(&body["text"]).trim() });
        self.tells.say(News::Used(Used { name, server: None, values, options: Map::new() }));
    }

    fn on_interaction(&self, body: &Value) {
        let Some(trigger) = some(&body["trigger_id"]) else { return };
        let user = &body["user"]["id"];
        self.note(trigger, some(&body["response_url"]).or(some(&body["response_urls"][0]["response_url"])));
        let own = json!({ "callback-id": text(&body["callback_id"]), "interaction": trigger, "user": user });
        match body["type"].as_str() {
            Some("block_actions") => {
                let channel = some(&body["channel"]["id"]).or(some(&body["container"]["channel_id"]));
                let message = some(&body["message"]["ts"]).or(some(&body["container"]["message_ts"]));
                let message = channel.zip(message).map(|(channel, id)| json!({ "id": id, "channel": channel }));
                for action in body["actions"].as_array().into_iter().flatten() {
                    let own = json!({ "action-id": text(&action["action_id"]), "interaction": trigger, "user": user, "channel": channel, "message": message });
                    self.tells.happened("button-used", own);
                }
            }
            Some("view_submission") => {
                let mut own = json!({ "callback-id": text(&body["view"]["callback_id"]), "interaction": trigger, "user": user });
                for at in 1..=FIELDS {
                    let field = format!("field-{at}");
                    own[&field] = json!(some(&body["view"]["state"]["values"][&field]["value"]["value"]));
                }
                self.tells.happened("modal-submitted", own);
            }
            Some("shortcut") => self.tells.happened("shortcut-used", own),
            Some("message_action") => {
                let mut own = own;
                own["message"] = json!({ "id": body["message"]["ts"], "channel": body["channel"]["id"] });
                own["channel"] = body["channel"]["id"].clone();
                self.tells.happened("message-shortcut-used", own);
            }
            _ => {}
        }
    }
}
