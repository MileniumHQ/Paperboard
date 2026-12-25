//! What flows do with a Slack bot, and what they read from Slack.
use paper::{blocks::Inputs, problem::Result};
use serde_json::{Value, json};

use super::{FIELDS, Slack, problem, some, text};

/// How much Slack takes in one message with buttons.
const LONGEST_SECTION: usize = 3000;
const BUTTONS: usize = 25;

/// An ID as Slack writes them, or a mention that has one.
fn id<'a>(own: &'a str, mark: char, kinds: &str, wrong: &'static str) -> Result<&'a str> {
    let own = own.trim();
    let id = own.strip_prefix('<').and_then(|own| own.strip_prefix(mark)?.strip_suffix('>')).map_or(own, |own| own.split('|').next().unwrap_or_default());
    let fits = id.len() > 6 && id.starts_with(|own| kinds.contains(own)) && id.bytes().all(|own| own.is_ascii_uppercase() || own.is_ascii_digit());
    if fits { Ok(id) } else { Err(problem(wrong).with("text", own)) }
}

fn channel(own: &str) -> Result<&str> {
    id(own, '#', "CGD", "slack.isntASlackChannelId")
}

fn user(own: &str) -> Result<&str> {
    id(own, '@', "UWB", "slack.isntASlackUserId")
}

/// A message, which Slack knows by when it was written, and its channel.
fn message(own: &Value) -> Result<(&str, &str)> {
    let id = own["id"].as_str().unwrap_or_default().trim();
    let is_number = |own: &str, length: std::ops::RangeInclusive<usize>| length.contains(&own.len()) && own.bytes().all(|own| own.is_ascii_digit());
    let fits = id.split_once('.').is_some_and(|(whole, part)| is_number(whole, 9..=11) && is_number(part, 1..=6));
    if fits { Ok((id, channel(own["channel"].as_str().unwrap_or_default())?)) } else { Err(problem("slack.isntASlackMessageId").with("id", id)) }
}

/// A thing that never reaches Slack by itself, or `None` for a block that isn't one.
pub fn build(block: &str, own: &Inputs) -> Option<Result<Value>> {
    match block {
        "create-button" => Some(button(own)),
        "create-text-field" => Some(text_field(own)),
        _ => None,
    }
}

fn written<'a>(own: &'a Inputs, key: &str) -> Option<&'a str> {
    Some(own.text(key).trim()).filter(|text| !text.is_empty())
}

fn plain(words: &str) -> Value {
    json!({ "type": "plain_text", "text": words })
}

fn button(own: &Inputs) -> Result<Value> {
    let label = written(own, "label").ok_or_else(|| problem("slack.aButtonNeedsALabel"))?;
    let action = written(own, "action-id").ok_or_else(|| problem("slack.theButtonNeedsAnAction").with("label", label))?;
    let mut all = json!({ "type": "button", "text": plain(label), "action_id": action });
    if let Some(url) = written(own, "url") {
        if !["https://", "http://"].iter().any(|start| url.to_lowercase().starts_with(start)) {
            return Err(problem("slack.isntALinkASlack").with("url", url));
        }
        all["url"] = url.into();
    }
    if own.text("style") != "default" {
        all["style"] = own.text("style").into();
    }
    Ok(all)
}

/// A field without the name that its place gives it.
fn text_field(own: &Inputs) -> Result<Value> {
    let label = written(own, "label").ok_or_else(|| problem("slack.aTextFieldNeedsA"))?;
    let mut element = json!({ "type": "plain_text_input", "action_id": "value", "multiline": own.flag("style") });
    if let Some(hint) = written(own, "hint") {
        element["placeholder"] = plain(hint);
    }
    Ok(json!({ "type": "input", "optional": !own.flag("required"), "label": plain(label), "element": element }))
}

/// A message's text, and its buttons under it. Slack shows those instead of the text, which is
/// among them then.
fn body(own: &Inputs) -> Result<Value> {
    let (words, buttons) = (own.text("text"), own.list("buttons"));
    if buttons.iter().any(|own| own["type"] != "button") {
        return Err(problem("slack.buttonsOnlyTakesSlacksButton"));
    }
    if buttons.len() > BUTTONS {
        return Err(problem("slack.aMessageHasAtMost").with("max", BUTTONS));
    }
    if buttons.is_empty() {
        return Ok(json!({ "text": words }));
    }
    if words.chars().count() > LONGEST_SECTION {
        return Err(problem("slack.aMessageWithButtonsHas").with("max", LONGEST_SECTION));
    }
    let mut blocks = vec![json!({ "type": "actions", "elements": buttons })];
    if !words.is_empty() {
        blocks.insert(0, json!({ "type": "section", "text": { "type": "mrkdwn", "text": words } }));
    }
    Ok(json!({ "text": words, "blocks": blocks }))
}

fn modal(own: &Inputs) -> Result<Value> {
    let fields = own.list("fields");
    if fields.is_empty() || fields.len() > FIELDS {
        return Err(problem("slack.aModalHas1To").with("max", FIELDS).with("length", fields.len()));
    }
    if fields.iter().any(|own| own["type"] != "input") {
        return Err(problem("slack.textFieldsOnlyTakesSlacks"));
    }
    let fields = fields.iter().enumerate().map(|(at, own)| {
        let mut own = own.clone();
        own["block_id"] = format!("field-{}", at + 1).into();
        own
    });
    Ok(json!({
        "type": "modal",
        "callback_id": own.text("callback-id"),
        "title": plain(own.text("title")),
        "submit": plain("Submit"),
        "blocks": fields.collect::<Vec<_>>(),
    }))
}

impl Slack {
    async fn post(&self, to: &str, mut message: Value) -> Result<Value> {
        message["channel"] = to.into();
        let sent = self.call("chat.postMessage", message).await?;
        let id = some(&sent["ts"]).ok_or_else(|| problem("slack.slackDidntSayWhichMessage"))?;
        Ok(json!({ "id": id, "channel": some(&sent["channel"]).unwrap_or(to) }))
    }

    /// Has a flow's command done, and returns what it gives.
    pub async fn does(&self, block: &str, own: &Inputs) -> Result<Value> {
        let to = || channel(own.text("channel"));
        let whom = || user(own.text("user"));
        let on = || message(own.get("message").unwrap_or(&Value::Null));
        // Slack names an emoji without its colons
        let emoji = own.text("emoji").trim().trim_matches(':');
        let (method, asks) = match block {
            "send-message" => return self.post(to()?, body(own)?).await,
            "reply-in-thread" => {
                let (id, channel) = on()?;
                return self.post(channel, json!({ "thread_ts": id, "text": own.text("text"), "reply_broadcast": own.flag("broadcast") })).await;
            }
            "send-ephemeral" => ("chat.postEphemeral", json!({ "channel": to()?, "user": whom()?, "text": own.text("text") })),
            "send-dm" => {
                let message = body(own)?;
                let opened = self.call("conversations.open", json!({ "users": whom()? })).await?;
                let to = some(&opened["channel"]["id"]).ok_or_else(|| problem("slack.slackDidntOpenADirect"))?;
                return self.post(to, message).await;
            }
            "edit-message" => {
                let ((id, channel), mut asks) = (on()?, body(own)?);
                (asks["channel"], asks["ts"]) = (channel.into(), id.into());
                // Without buttons, those that were there go
                if asks.get("blocks").is_none() {
                    asks["blocks"] = json!([]);
                }
                ("chat.update", asks)
            }
            "delete-message" => {
                let (id, channel) = on()?;
                ("chat.delete", json!({ "channel": channel, "ts": id }))
            }
            "schedule-message" => {
                let at = (own.number("at").unwrap_or_default() / 1000.) as u64;
                let said = self.call("chat.scheduleMessage", json!({ "channel": to()?, "text": own.text("text"), "post_at": at })).await?;
                let id = some(&said["scheduled_message_id"]).ok_or_else(|| problem("slack.slackDidntSayItScheduled"))?;
                return Ok(id.into());
            }
            "pin-message" | "unpin-message" => {
                let (id, channel) = on()?;
                (if block == "pin-message" { "pins.add" } else { "pins.remove" }, json!({ "channel": channel, "timestamp": id }))
            }
            "add-reaction" | "remove-reaction" => {
                let (id, channel) = on()?;
                (if block == "add-reaction" { "reactions.add" } else { "reactions.remove" }, json!({ "channel": channel, "timestamp": id, "name": emoji }))
            }
            "respond-to-interaction" => {
                let mut answer = body(own)?;
                answer["response_type"] = if own.flag("ephemeral") { "ephemeral" } else { "in_channel" }.into();
                answer["replace_original"] = own.flag("replace").into();
                return self.respond(own.text("interaction"), &answer).await.map(|()| Value::Null);
            }
            "open-modal" => ("views.open", json!({ "trigger_id": self.trigger(own.text("interaction"))?, "view": modal(own)? })),
            "create-channel" => {
                let made = self.call("conversations.create", json!({ "name": own.text("name"), "is_private": own.flag("kind") })).await?;
                return Ok(some(&made["channel"]["id"]).ok_or_else(|| problem("slack.slackDidntSayWhichChannel"))?.into());
            }
            "archive-channel" => ("conversations.archive", json!({ "channel": to()? })),
            "invite-to-channel" => ("conversations.invite", json!({ "channel": to()?, "users": whom()? })),
            "remove-from-channel" => ("conversations.kick", json!({ "channel": to()?, "user": whom()? })),
            "set-channel-topic" => ("conversations.setTopic", json!({ "channel": to()?, "topic": own.text("topic") })),
            "set-channel-purpose" => ("conversations.setPurpose", json!({ "channel": to()?, "purpose": own.text("purpose") })),
            _ => unreachable!("{block} isn't one of Slack's"),
        };
        self.call(method, asks).await.map(|_| Value::Null)
    }

    /// What Slack says of something, as one of the fields of its type.
    pub async fn field(&self, kind: &str, field: &str, of: &Value) -> Result<Value> {
        let own = of.as_str().unwrap_or_default();
        match kind {
            "slack-channel" => {
                let id = channel(own)?;
                let known = &self.call("conversations.info", json!({ "channel": id, "include_num_members": true })).await?["channel"];
                Ok(match field {
                    "name" => json!(some(&known["name"])),
                    "private" => (known["is_private"] == true).into(),
                    "member-count" => known["num_members"].as_u64().ok_or_else(|| problem("slack.slackDoesntCountTheMembers").with("id", id))?.into(),
                    _ => json!(some(&known[field]["value"])),
                })
            }
            "slack-user" => {
                let known = &self.call("users.info", json!({ "user": user(own)? })).await?["user"];
                let profile = &known["profile"];
                Ok(match field {
                    "name" => text(&known["name"]).into(),
                    "is-bot" => (known["is_bot"] == true).into(),
                    "avatar" => json!(some(&profile["image_72"])),
                    _ => [&profile["display_name"], &known["real_name"], &known["name"]].into_iter().find_map(some).unwrap_or_default().into(),
                })
            }
            _ => {
                let (id, channel) = message(of)?;
                if field == "link" {
                    let said = self.call("chat.getPermalink", json!({ "channel": channel, "message_ts": id })).await?;
                    return Ok(some(&said["permalink"]).ok_or_else(|| problem("slack.slackHasNoLinkFor").with("id", id))?.into());
                }
                let known = self.message(id, channel).await?;
                Ok(if field == "author" { json!(some(&known["user"])) } else { text(&known["text"]).into() })
            }
        }
    }

    /// Reads one again. Those in a thread aren't with the channel's.
    async fn message(&self, id: &str, channel: &str) -> Result<Value> {
        let find = |all: &Value| all["messages"].as_array().into_iter().flatten().find(|own| own["ts"] == id).cloned();
        let asks = json!({ "channel": channel, "latest": id, "inclusive": true, "limit": 1 });
        if let Some(own) = find(&self.call("conversations.history", asks).await?) {
            return Ok(own);
        }
        let asks = json!({ "channel": channel, "ts": id, "oldest": id, "latest": id, "inclusive": true, "limit": 2 });
        find(&self.call("conversations.replies", asks).await?).ok_or_else(|| problem("slack.slackCantFindMessageIn").with("id", id).with("channel", channel))
    }
}

/// What needs nobody to be asked, or `None`.
pub fn known(kind: &str, field: &str, of: &Value) -> Option<Result<Value>> {
    let own = of.as_str().unwrap_or_default();
    match (kind, field) {
        ("slack-channel", "mention") => Some(channel(own).map(|own| format!("<#{own}>").into())),
        ("slack-user", "mention") => Some(user(own).map(|own| format!("<@{own}>").into())),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(all: Value) -> Inputs {
        match all {
            Value::Object(own) => Inputs(own),
            _ => unreachable!(),
        }
    }

    #[test]
    fn ids_can_be_mentions() {
        assert_eq!((channel("<#C0123456|general>").unwrap(), user(" <@U0123456> ").unwrap()), ("C0123456", "U0123456"));
        assert!(channel("U0123456").is_err() && user("general").is_err() && channel("<@C0123456>").is_err());
        assert!(message(&json!({ "id": "1700000000.1234", "channel": "C0123456" })).is_ok());
        assert!(message(&json!({ "id": "17", "channel": "C0123456" })).is_err());
    }

    #[test]
    fn a_message_with_buttons_says_its_text_too() {
        let go = button(&of(json!({ "style": "danger", "label": "Go", "action-id": "go", "url": null }))).unwrap();
        let sent = body(&of(json!({ "text": "hi", "buttons": [go] }))).unwrap();
        assert_eq!((&sent["blocks"][0]["text"]["text"], &sent["blocks"][1]["elements"][0]["style"]), (&json!("hi"), &json!("danger")));
        assert_eq!(body(&of(json!({ "text": "hi", "buttons": [{ "type": 2 }] }))).err().unwrap().key, "slack.buttonsOnlyTakesSlacksButton");
        let field = text_field(&of(json!({ "style": true, "label": "Why", "required": false }))).unwrap();
        let modal = modal(&of(json!({ "title": "T", "callback-id": "m", "fields": [field, field] }))).unwrap();
        assert_eq!((&modal["blocks"][1]["block_id"], &modal["blocks"][1]["optional"]), (&json!("field-2"), &json!(true)));
    }
}
