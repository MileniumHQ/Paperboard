//! One Telegram bot, which asks for what's new over and over.
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use paper::problem::{Problem, Result};
use serde_json::{Map, Value, json};
use tokio::time::sleep;

use crate::{
    WORDS,
    commands::Command,
    life::{Counts, End, Identity, News, Recent, Tells, Used, now},
    web::{Ask, Trouble, Web},
};

mod does;

pub use does::{build, known};

/// How long Telegram waits until it says that there's nothing.
const POLL: Duration = Duration::from_secs(30);
/// What else than messages it's asked for, which it doesn't tell of by itself.
const UPDATES: [&str; 7] = ["message", "edited_message", "callback_query", "poll_answer", "my_chat_member", "chat_join_request", "message_reaction"];
/// After this a press is answered that no flow did, so that its button stops spinning.
pub const HEARD: Duration = Duration::from_millis(2500);
/// How long a press can be answered.
const LONGEST: u64 = 15 * 60_000;
/// More than so many presses, chats and polls aren't kept.
const MOST: usize = 500;
/// Pictures are never drawn wider.
const PICTURE: u64 = 128;

/// These say that something happened in a chat. Nobody wrote them.
const NOTICES: [&str; 28] = [
    "new_chat_members",
    "left_chat_member",
    "new_chat_title",
    "new_chat_photo",
    "delete_chat_photo",
    "group_chat_created",
    "supergroup_chat_created",
    "channel_chat_created",
    "migrate_to_chat_id",
    "migrate_from_chat_id",
    "pinned_message",
    "forum_topic_created",
    "forum_topic_edited",
    "forum_topic_closed",
    "forum_topic_reopened",
    "general_forum_topic_hidden",
    "general_forum_topic_unhidden",
    "video_chat_started",
    "video_chat_ended",
    "video_chat_scheduled",
    "video_chat_participants_invited",
    "message_auto_delete_timer_changed",
    "users_shared",
    "chat_shared",
    "write_access_allowed",
    "boost_added",
    "chat_background_set",
    "giveaway_created",
];

#[derive(Default)]
struct State {
    me: Identity,
    /// Telegram forgets every update before this one.
    next: i64,
    /// The chats that it heard from, the last at the end. Telegram has no list of them.
    chats: Vec<(String, String)>,
    /// The polls that it sent: which message each is, and what can be answered.
    polls: Vec<(String, Value, Vec<String>)>,
    /// When a button was pressed, and whether that was answered.
    presses: HashMap<String, (u64, bool)>,
    updates: u64,
    latency: Option<Duration>,
}

pub struct Telegram {
    web: Web,
    files: Web,
    pub tells: Tells,
    state: Mutex<State>,
}

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// What Telegram said, as it says it.
pub fn explain(trouble: Trouble) -> Problem {
    match trouble {
        Trouble::Unreachable(error) => problem("platforms.unreachable").with("platform", "Telegram").with("error", error),
        Trouble::Refused { status: 401 | 404, .. } => problem("telegram.revoked"),
        Trouble::Refused { status, said } => {
            let said = said["description"].as_str().unwrap_or_default();
            if status == 409 {
                return problem(if said.to_lowercase().contains("webhook") { "telegram.webhook" } else { "telegram.conflict" });
            }
            let said = ["Bad Request: ", "Forbidden: ", "Conflict: ", "Too Many Requests: "].iter().fold(said, |said, own| said.trim_start_matches(own));
            if said.is_empty() {
                return problem("telegram.refused").with("code", status);
            }
            // Some are only a name for it, such as TOPIC_ID_INVALID
            let is_name = said.contains('_') && said.bytes().all(|own| own.is_ascii_uppercase() || own == b'_');
            let said = if is_name { said.replace('_', " ").to_lowercase().replace(" id ", " ID ") } else { said.into() };
            let mut letters = said.chars();
            problem("platforms.said").with("said", letters.next().map(|first| first.to_uppercase().chain(letters).collect::<String>()).unwrap_or_default())
        }
    }
}

/// Whether no other try could go better.
fn end(trouble: Trouble) -> End {
    match trouble {
        Trouble::Refused { status: 401 | 404 | 409, .. } => End::Refused(explain(trouble)),
        _ => End::Lost(explain(trouble)),
    }
}

/// An ID, which Telegram has as a number.
fn id(of: &Value) -> String {
    of["id"].as_i64().map(|own| own.to_string()).unwrap_or_default()
}

fn full_name(of: &Value) -> String {
    let own = [&of["title"], &of["first_name"], &of["last_name"]].into_iter().filter_map(Value::as_str);
    own.filter(|own| !own.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Which message this is, for blocks.
pub fn reference(message: &Value) -> Value {
    json!({ "id": message["message_id"].as_i64().map(|own| own.to_string()), "chat": id(&message["chat"]) })
}

fn web(root: &str, token: &str) -> Web {
    Web::new(format!("{root}/bot{}/", token.trim()), None)
}

/// Which bot a token is for. What runs with another one isn't touched.
pub async fn check(root: &str, token: &str) -> Result<String> {
    let me = web(root, token).ask(Ask::get("getMe")).await.map_err(explain)?;
    Ok(id(&me["result"]))
}

/// Has Telegram list these commands. With its token alone, for one that's off.
pub async fn set_commands(root: &str, token: &str, commands: &[Command]) -> Result<()> {
    set_all(&web(root, token), commands).await
}

async fn set_all(web: &Web, commands: &[Command]) -> Result<()> {
    let own: Vec<Value> = commands.iter().map(|own| json!({ "command": own.name, "description": own.description })).collect();
    let ask = if own.is_empty() { Ask::post("deleteMyCommands") } else { Ask::post("setMyCommands").with(json!({ "commands": own })) };
    web.ask(ask).await.map(|_| ()).map_err(explain)
}

impl Telegram {
    /// `root` is where its API is.
    pub fn new(root: &str, token: &str, tells: Tells) -> Self {
        let files = Web::new(format!("{root}/file/bot{}/", token.trim()), None);
        Self { web: web(root, token), files, tells, state: Mutex::default() }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn trouble(&self, why: Problem) {
        self.tells.say(News::Trouble(why));
    }

    /// Has Telegram do this, and returns what it says of it.
    pub async fn ask(&self, ask: Ask) -> Result<Value, Trouble> {
        let asked = Instant::now();
        let mut said = self.web.ask(ask).await?;
        self.state().latency = Some(asked.elapsed());
        Ok(said["result"].take())
    }

    /// The same, for whoever wants to know why it didn't.
    pub async fn call(&self, method: &str, with: Value) -> Result<Value> {
        self.ask(Ask::post(method).with(with)).await.map_err(explain)
    }

    pub async fn run(self: &Arc<Self>) -> End {
        let first = async {
            let user = self.ask(Ask::get("getMe")).await?;
            // Another program with the same token makes Telegram refuse this. Only the newest is
            // asked for, and skipped: a bot hears what happens while it runs
            let mut newest = Vec::new();
            if self.state().next == 0 {
                newest = self.ask(poll(-1, Duration::ZERO)).await?.as_array().cloned().unwrap_or_default();
            }
            Ok::<_, Trouble>((user, newest))
        };
        let (user, newest) = match first.await {
            Ok(own) => own,
            Err(trouble) => return end(trouble),
        };
        self.heard(&newest);
        let name = user["username"].as_str().unwrap_or_default();
        let shown = Some(full_name(&user)).filter(|own| !own.is_empty()).unwrap_or_else(|| name.into());
        let known = self.me();
        let is_first = known.id.is_empty();
        let avatar = if is_first { self.picture(&user).await } else { known.avatar };
        let me = Identity { id: id(&user), name: shown, avatar, tag: format!("@{name}") };
        self.state().me = me.clone();
        self.tells.say(News::Online(me));
        if is_first {
            self.tells.happened("bot-ready", json!({ "username": name }));
        }
        loop {
            let next = self.state().next;
            let updates = match self.web.ask(poll(next, POLL)).await {
                Ok(said) => said["result"].as_array().cloned().unwrap_or_default(),
                Err(trouble) => return end(trouble),
            };
            self.heard(&updates);
            for update in &updates {
                self.state().updates += 1;
                self.hear(update);
            }
        }
    }

    /// Telegram needs to be told of them no more.
    fn heard(&self, updates: &[Value]) {
        let last = updates.iter().filter_map(|own| own["update_id"].as_i64()).max();
        let mut state = self.state();
        state.next = last.map_or(state.next, |last| state.next.max(last + 1));
    }

    /// Nothing is held open.
    pub async fn leave(&self) {}

    pub fn counts(&self) -> Counts {
        let state = self.state();
        Counts {
            latency: state.latency.map(|own| own.as_millis() as u64),
            seen: state.chats.len(),
            waiting: state.presses.values().filter(|(_, is_answered)| !is_answered).count(),
            updates: state.updates,
            ..Default::default()
        }
    }

    pub async fn send(&self, chat: &str, content: &str) -> Result<String> {
        let sent = self.call("sendMessage", json!({ "chat_id": chat, "text": content })).await?;
        Ok(reference(&sent)["id"].as_str().unwrap_or_default().into())
    }

    pub async fn set_commands(&self, commands: &[Command]) -> Result<()> {
        set_all(&self.web, commands).await
    }

    /// Its picture, as an address that holds it: where it's from holds the token.
    async fn picture(&self, user: &Value) -> String {
        let own = async {
            let photos = self.call("getUserProfilePhotos", json!({ "user_id": user["id"], "limit": 1 })).await?;
            let sizes = photos["photos"][0].as_array().cloned().unwrap_or_default();
            let Some(size) = sizes.iter().find(|own| own["width"].as_u64() >= Some(PICTURE)).or(sizes.last()) else { return Ok(String::new()) };
            let file = self.call("getFile", json!({ "file_id": size["file_id"] })).await?;
            let path = file["file_path"].as_str().ok_or_else(|| problem("telegram.telegramDidntSayWhereThe"))?;
            let (kind, bytes) = self.files.picture(path).await.map_err(explain)?;
            Ok::<_, Problem>(format!("data:{kind};base64,{}", STANDARD.encode(bytes)))
        };
        own.await.unwrap_or_else(|why| {
            self.trouble(problem("telegram.itsProfilePictureCouldntBe").because("error", why));
            String::new()
        })
    }

    /// The chats that it heard from, with their names.
    pub fn chats(&self) -> Vec<(String, String)> {
        self.state().chats.clone()
    }

    pub fn me(&self) -> Identity {
        self.state().me.clone()
    }

    fn note_chat(&self, chat: &Value) {
        let id = id(chat);
        let user = chat["username"].as_str().map(|own| format!("@{own}"));
        let name = Some(full_name(chat)).filter(|own| !own.is_empty()).or(user).unwrap_or_else(|| id.clone());
        let name = if chat["type"] == "private" { format!("{name} (private)") } else { name };
        let mut state = self.state();
        state.chats.retain(|(own, _)| *own != id);
        state.chats.push((id, name));
        let extra = state.chats.len().saturating_sub(MOST);
        state.chats.drain(..extra);
    }

    /// The bot sent this poll. Whoever answers it only says which one.
    pub fn note_poll(&self, sent: &Value, answers: Vec<String>) {
        let mut state = self.state();
        state.polls.push((sent["poll"]["id"].as_str().unwrap_or_default().into(), reference(sent), answers));
        let extra = state.polls.len().saturating_sub(MOST);
        state.polls.drain(..extra);
    }

    /// Answers a press with a note, or with one that has to be closed. It can be done once.
    pub async fn answer_press(&self, press: &str, text: &str, is_alert: bool) -> Result<()> {
        match self.state().presses.get_mut(press) {
            None => return Err(problem("telegram.buttonPressIsntWaitingFor").with("id", press)),
            Some((_, true)) => return Err(problem("telegram.buttonPressWasAlreadyAnswered").with("id", press).with("seconds", HEARD.as_secs_f32())),
            Some((_, is_answered)) => *is_answered = true,
        }
        self.call("answerCallbackQuery", json!({ "callback_query_id": press, "text": text, "show_alert": is_alert })).await.map(|_| ())
    }

    fn note_press(self: &Arc<Self>, press: String) {
        {
            let mut state = self.state();
            let oldest = now().saturating_sub(LONGEST);
            state.presses.retain(|_, (at, _)| *at > oldest);
            if state.presses.len() >= MOST
                && let Some(first) = state.presses.iter().min_by_key(|(_, own)| own.0).map(|(id, _)| id.clone())
            {
                state.presses.remove(&first);
            }
            state.presses.insert(press.clone(), (now(), false));
        }
        let own = Arc::downgrade(self);
        tokio::spawn(async move {
            sleep(HEARD).await;
            let Some(own) = own.upgrade() else { return };
            let waits = own.state().presses.get(&press).is_some_and(|(_, is_answered)| !is_answered);
            if waits && let Err(why) = own.answer_press(&press, "", false).await {
                own.trouble(problem("telegram.aButtonPressNoFlow").because("error", why));
            }
        });
    }

    fn hear(self: &Arc<Self>, update: &Value) {
        let user = |of: &Value| id(&of["from"]);
        if update["message"].is_object() {
            self.on_message(&update["message"], "message-received");
        } else if update["edited_message"].is_object() {
            self.on_message(&update["edited_message"], "message-edited");
        } else if let press @ Value::Object(_) = &update["callback_query"] {
            let id_of = press["id"].as_str().unwrap_or_default();
            self.note_press(id_of.into());
            let message = Some(&press["message"]).filter(|own| own.is_object());
            if let Some(message) = message {
                self.note_chat(&message["chat"]);
            }
            let own = json!({
                "button-id": press["data"].as_str().unwrap_or_default(),
                "press": id_of,
                "user": user(press),
                "chat": message.map(|own| id(&own["chat"])),
                "message": message.map(reference),
            });
            self.tells.happened("button-pressed", own);
        } else if let answer @ Value::Object(_) = &update["poll_answer"] {
            // One without a name is a chat's
            if answer["user"].is_null() {
                return;
            }
            let chosen: Vec<usize> = answer["option_ids"].as_array().into_iter().flatten().filter_map(|own| Some(own.as_u64()? as usize)).collect();
            let poll = answer["poll_id"].as_str().unwrap_or_default();
            let known = self.state().polls.iter().find(|(id, ..)| id == poll).map(|(_, message, answers)| (message.clone(), answers.clone()));
            let texts = known.as_ref().map(|(_, all)| chosen.iter().map(|at| all.get(*at).cloned().unwrap_or_default()).collect::<Vec<_>>());
            let own = json!({
                "user": id(&answer["user"]),
                "poll": known.map(|(message, _)| message),
                "choices": chosen.iter().map(|at| at + 1).collect::<Vec<_>>(),
                "answers": texts.unwrap_or_default(),
            });
            self.tells.happened("poll-answered", own);
        } else if let asks @ Value::Object(_) = &update["chat_join_request"] {
            self.note_chat(&asks["chat"]);
            self.tells.happened("join-requested", json!({ "user": user(asks), "chat": id(&asks["chat"]), "bio": asks["bio"] }));
        } else if let reaction @ Value::Object(_) = &update["message_reaction"] {
            if reaction["user"].is_null() {
                return;
            }
            self.note_chat(&reaction["chat"]);
            let emoji = |of: &Value| -> Vec<String> {
                let own = of.as_array().into_iter().flatten().map(|own| match own["type"].as_str() {
                    Some("emoji") => own["emoji"].as_str().unwrap_or_default(),
                    Some("custom_emoji") => own["custom_emoji_id"].as_str().unwrap_or_default(),
                    _ => "⭐",
                });
                own.map(Into::into).collect()
            };
            let (was, is) = (emoji(&reaction["old_reaction"]), emoji(&reaction["new_reaction"]));
            let own = |emoji: &str| json!({ "emoji": emoji, "user": id(&reaction["user"]), "message": reference(reaction), "chat": id(&reaction["chat"]) });
            is.iter().filter(|own| !was.contains(own)).for_each(|emoji| self.tells.happened("reaction-added", own(emoji)));
            was.iter().filter(|own| !is.contains(own)).for_each(|emoji| self.tells.happened("reaction-removed", own(emoji)));
        } else if let change @ Value::Object(_) = &update["my_chat_member"] {
            let is_in = |of: &Value| matches!(of["status"].as_str(), Some("member" | "administrator" | "creator" | "restricted"));
            let own = json!({ "chat": id(&change["chat"]), "by": user(change) });
            match (is_in(&change["old_chat_member"]), is_in(&change["new_chat_member"])) {
                (false, true) => {
                    self.note_chat(&change["chat"]);
                    self.tells.happened("bot-added", own);
                }
                (true, false) => {
                    let chat = id(&change["chat"]);
                    self.state().chats.retain(|(own, _)| *own != chat);
                    self.tells.happened("bot-removed", own);
                }
                _ => {}
            }
        }
    }

    fn on_message(&self, message: &Value, event: &'static str) {
        self.note_chat(&message["chat"]);
        let chat = id(&message["chat"]);
        let me = self.state().me.clone();
        for member in message["new_chat_members"].as_array().into_iter().flatten().filter(|own| id(own) != me.id) {
            self.tells.happened("member-joined", json!({ "user": id(member), "chat": chat }));
        }
        if message["left_chat_member"].is_object() && id(&message["left_chat_member"]) != me.id {
            self.tells.happened("member-left", json!({ "user": id(&message["left_chat_member"]), "chat": chat }));
        }
        let from = &message["from"];
        // A channel's own post has nobody
        if NOTICES.iter().any(|own| !message[*own].is_null()) || from.is_null() || from["is_bot"] == true {
            return;
        }
        let (at, user) = (reference(message), id(from));
        let text = message["text"].as_str().or(message["caption"].as_str());
        let is_new = event == "message-received";
        if is_new {
            self.tells.say(News::Heard(Recent {
                content: text.unwrap_or_default().into(),
                author: from["username"].as_str().map_or_else(|| full_name(from), |own| format!("@{own}")),
                author_id: user.clone(),
                channel: chat.clone(),
                server: None,
                id: at["id"].as_str().unwrap_or_default().into(),
            }));
        }
        let replied = Some(&message["reply_to_message"]).filter(|own| own.is_object()).map(reference);
        // A reply has one too, which isn't a topic
        let topic = (message["is_topic_message"] == true).then_some(&message["message_thread_id"]);
        let own = json!({ "message": at, "text": text, "author": user, "chat": chat, "replying-to": replied, "topic": topic });
        self.tells.happened(event, own);
        if is_new && let Some((name, typed)) = message["text"].as_str().and_then(|text| command_in(text, &me.tag)) {
            if name == "start" {
                let payload = Some(&typed).filter(|own| !own.is_empty());
                self.tells.happened("bot-started", json!({ "user": user, "chat": chat, "payload": payload }));
            }
            let values = json!({ "user": user, "chat": chat, "message": at, "arguments": typed });
            self.tells.say(News::Used(Used { name, server: None, values, options: Map::new() }));
        }
    }
}

/// `/name@bot what follows` as the name and what follows, unless it's for another bot in the chat.
fn command_in(text: &str, tag: &str) -> Option<(String, String)> {
    let text = text.strip_prefix('/')?;
    let (name, typed) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
    let name = match name.split_once('@') {
        Some((name, bot)) if tag.strip_prefix('@').is_some_and(|own| own.eq_ignore_ascii_case(bot)) => name,
        Some(_) => return None,
        None => name,
    };
    let is_name = (1..=32).contains(&name.len()) && name.bytes().all(|own| own.is_ascii_alphanumeric() || own == b'_');
    is_name.then(|| (name.to_lowercase(), typed.trim().into()))
}

fn poll(from: i64, wait: Duration) -> Ask {
    let own = json!({ "offset": from, "timeout": wait.as_secs(), "limit": if from < 0 { 1 } else { 100 }, "allowed_updates": UPDATES });
    // One that says nothing for longer isn't there anymore
    Ask::post("getUpdates").with(own).within(wait + Duration::from_secs(15))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_is_for_the_bot_that_it_names() {
        let own = |text| command_in(text, "@HelperBot");
        assert_eq!(own("/Echo  hello there "), Some(("echo".into(), "hello there".into())));
        assert_eq!(own("/echo@helperbot\nhi"), Some(("echo".into(), "hi".into())));
        assert_eq!(own("/echo"), Some(("echo".into(), String::new())));
        assert_eq!((own("/echo@other hi"), own("echo"), own("/a-b"), own("/")), (None, None, None, None));
    }

    #[test]
    fn what_telegram_refuses_is_a_sentence() {
        let say = |status, said: &str| explain(Trouble::Refused { status, said: json!({ "description": said }) }).say("en");
        assert_eq!(say(400, "Bad Request: chat not found"), "Chat not found");
        assert_eq!(say(400, "Bad Request: TOPIC_ID_INVALID"), "Topic ID invalid");
        assert!(say(409, "Conflict: can't use getUpdates while webhook is active").contains("webhook"));
        assert!(say(409, "Conflict: terminated by other getUpdates request").contains("Another program"));
        assert!(say(500, "").contains("500"));
    }
}
