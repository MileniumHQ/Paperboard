//! What people start and press in Discord. Each has to be answered within three seconds, and can be
//! for a quarter of an hour after that, in the one way that Discord takes then.
use std::{
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use paper::problem::Result;
use serde_json::{Map, Value, json};
use tokio::time::sleep;

use super::{Discord, explain, made, problem, text};
use crate::{
    life::{News, Used, now},
    web::{Ask, Trouble},
};

/// After this the bot says itself that it heard, when no flow answered.
const HEARD: Duration = Duration::from_millis(2500);
/// How long Discord waits for a first answer.
const FIRST: u64 = 3000;
/// How long it can be answered at all.
const LONGEST: u64 = 15 * 60_000;
/// More than this aren't kept.
const MOST: usize = 500;
/// Only the person who asked sees it.
const HIDDEN: u64 = 1 << 6;
/// How many fields a modal has at most.
pub const FIELDS: usize = 5;

/// What was said to it so far.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Said {
    #[default]
    Nothing,
    /// "Thinking…", which the answer replaces.
    Thinking,
    /// Only that it was heard, which nobody sees. An answer is a message of its own.
    Heard,
    Answered,
}

#[derive(Default)]
struct Answered {
    said: Said,
    /// The message that is the answer, when it was sent as one of its own.
    message: Option<String>,
}

/// Something that someone did, and what it was answered.
pub struct Answers {
    id: String,
    token: String,
    application: String,
    pub channel: String,
    /// A click, or a modal that a click opened.
    is_click: bool,
    is_modal: bool,
    so_far: Mutex<Answered>,
    /// Held by whoever answers: only one can be first.
    turn: tokio::sync::Mutex<()>,
}

impl Answers {
    fn so_far(&self) -> MutexGuard<'_, Answered> {
        self.so_far.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Someone still looks at it without an answer.
    pub fn is_awaited(&self) -> bool {
        match self.so_far().said {
            Said::Nothing => now().saturating_sub(made(&self.id)) < FIRST,
            Said::Thinking => true,
            Said::Heard | Said::Answered => false,
        }
    }

    fn of_its_messages(&self, message: &str) -> String {
        format!("/webhooks/{}/{}/messages/{message}", self.application, self.token)
    }
}

impl Discord {
    pub(super) fn on_interaction(self: &Arc<Self>, said: &Value) {
        let data = &said["data"];
        let id = text(said, "id");
        // In a server it's a member who did it
        let user = if said["member"].is_null() { &said["user"] } else { &said["member"]["user"] };
        let who = json!({ "interaction": id, "user": user["id"], "channel": said["channel_id"], "server": said["guild_id"] });
        let with = |more: Value| {
            let mut all = who.clone();
            if let (Value::Object(all), Value::Object(more)) = (&mut all, more) {
                all.extend(more);
            }
            all
        };
        let kind = said["type"].as_u64();
        match kind {
            Some(2) if data["type"] == 1 => {}
            Some(3 | 5) => {}
            _ => return,
        }
        let answers = Arc::new(Answers {
            id: id.clone(),
            token: text(said, "token"),
            application: text(said, "application_id"),
            channel: text(said, "channel_id"),
            is_click: said["message"].is_object(),
            is_modal: kind == Some(5),
            so_far: Mutex::default(),
            turn: tokio::sync::Mutex::default(),
        });
        {
            let mut state = self.state();
            let oldest = now().saturating_sub(LONGEST);
            state.answers.retain(|id, _| made(id) > oldest);
            if state.answers.len() >= MOST
                && let Some(first) = state.answers.keys().min_by_key(|id| made(id)).cloned()
            {
                state.answers.remove(&first);
            }
            state.answers.insert(id.clone(), answers.clone());
        }
        // It's there for as long as it can be answered, but it doesn't keep the bot
        let own = Arc::downgrade(self);
        tokio::spawn(async move {
            sleep(HEARD).await;
            let Some(own) = own.upgrade() else { return };
            // One that isn't for this bot was let go of
            if !own.state().answers.contains_key(&answers.id) {
                return;
            }
            if let Err(trouble) = own.say_heard(&answers).await {
                let late = now().saturating_sub(made(&answers.id));
                own.trouble(problem("discord.anInteractionNoFlowAnswered").with("ms", late).because("error", explain(trouble)));
            }
        });
        match kind {
            Some(2) => {
                let options = data["options"].as_array().into_iter().flatten();
                let options: Map<String, Value> = options.map(|own| (text(own, "name"), own["value"].clone())).collect();
                let server = said["guild_id"].as_str().map(Into::into);
                self.tells.say(News::Used(Used { name: text(data, "name"), server, values: who, options }));
            }
            Some(3) => {
                let picks = data["values"].as_array().cloned().unwrap_or_default();
                let message = json!({ "id": said["message"]["id"], "channel": said["channel_id"] });
                let own = json!({ "component-id": data["custom_id"], "message": message, "pick": picks.first(), "picks": picks });
                self.tells.happened("component-used", with(own));
            }
            _ => {
                let mut own = json!({ "modal-id": data["custom_id"] });
                (1..=FIELDS).for_each(|at| own[format!("field-{at}")] = Value::Null);
                // Each is in a row of its own, or has a label around it
                let rows = data["components"].as_array().into_iter().flatten();
                for field in rows.flat_map(|row| row["components"].as_array().into_iter().flatten().chain([&row["component"]])) {
                    if let Some(id) = field["custom_id"].as_str().filter(|id| own.get(*id).is_some()) {
                        own[id] = field["value"].clone();
                    }
                }
                self.tells.happened("modal-submitted", with(own));
            }
        }
    }

    /// Nobody here answers this, so Discord says that nothing did.
    pub fn let_go(&self, interaction: &str) {
        self.state().answers.remove(interaction);
    }

    /// The one with this ID, while it can be answered.
    pub fn answers(&self, interaction: &str) -> Result<Arc<Answers>> {
        let id = interaction.trim();
        let own = self.state().answers.get(id).filter(|own| now().saturating_sub(made(&own.id)) < LONGEST).cloned();
        own.ok_or_else(|| problem("discord.interactionIsNotPendingIt").with("interactionId", id))
    }

    async fn first(&self, to: &Answers, kind: u8, data: Value) -> Result<Value, Trouble> {
        let path = format!("/interactions/{}/{}/callback", to.id, to.token);
        self.web.ask(Ask::post(path).query("with_response", true).with(json!({ "type": kind, "data": data }))).await
    }

    /// Discord hears that the bot did, unless it was answered.
    async fn say_heard(&self, to: &Answers) -> Result<(), Trouble> {
        let _turn = to.turn.lock().await;
        if to.so_far().said != Said::Nothing {
            return Ok(());
        }
        let (kind, said) = if to.is_click { (6, Said::Heard) } else { (5, Said::Thinking) };
        self.first(to, kind, Value::Null).await?;
        to.so_far().said = said;
        Ok(())
    }

    /// Answers with a message, or changes the answer when there's one already. With `another` it's a
    /// message after that. Returns the message's ID.
    pub async fn answer(&self, to: &Answers, mut message: Value, is_hidden: bool, another: bool) -> Result<String> {
        let _turn = to.turn.lock().await;
        let (said, sent) = {
            let so_far = to.so_far();
            (so_far.said, so_far.message.clone())
        };
        if let Some(sent) = sent.filter(|_| !another) {
            self.web.ask(Ask::patch(to.of_its_messages(&sent)).with(message)).await.map_err(explain)?;
            return Ok(sent);
        }
        let original = to.of_its_messages("@original");
        let is_after = match said {
            Said::Nothing => false,
            // Who sees an answer is decided with the first word of it, and that was for everyone
            Said::Thinking if is_hidden => {
                self.web.ask(Ask::delete(&original)).await.map_err(explain)?;
                to.so_far().said = Said::Heard;
                true
            }
            Said::Thinking => false,
            Said::Heard => true,
            Said::Answered => another,
        };
        if said != Said::Nothing && !is_after {
            let edited = self.web.ask(Ask::patch(&original).with(message)).await.map_err(explain)?;
            to.so_far().said = Said::Answered;
            return Ok(text(&edited, "id"));
        }
        if is_hidden {
            message["flags"] = HIDDEN.into();
        }
        if !is_after {
            let answer = self.first(to, 4, message).await.map_err(explain)?;
            to.so_far().said = Said::Answered;
            return Ok(text(&answer["resource"]["message"], "id"));
        }
        let sent = self.web.ask(Ask::post(format!("/webhooks/{}/{}", to.application, to.token)).with(message)).await.map_err(explain)?;
        let id = text(&sent, "id");
        if !another {
            to.so_far().message = Some(id.clone());
        }
        Ok(id)
    }

    /// Asks more in a window over Discord, which only a first answer can.
    pub async fn show_modal(&self, to: &Answers, modal: Value) -> Result<()> {
        if to.is_modal {
            return Err(problem("discord.aModalCanOnlyAnswer"));
        }
        let _turn = to.turn.lock().await;
        if to.so_far().said != Said::Nothing {
            return Err(problem("discord.showModalMustBeThe"));
        }
        self.first(to, 9, modal).await.map_err(explain)?;
        to.so_far().said = Said::Answered;
        Ok(())
    }
}
