//! What flows do with a Telegram bot, and what they read from Telegram.
use paper::{
    blocks::Inputs,
    problem::{Problem, Result},
};
use serde_json::{Value, json};

use super::{Telegram, full_name, problem, reference};
use crate::life::now;

const BUTTONS: usize = 100;
const BUTTONS_IN_ROW: usize = 8;
/// In bytes, for a button's ID.
const LONGEST_ID: usize = 64;
/// What members may do when nothing is kept from them.
const MAY: [&str; 14] = [
    "can_send_messages",
    "can_send_audios",
    "can_send_documents",
    "can_send_photos",
    "can_send_videos",
    "can_send_video_notes",
    "can_send_voice_notes",
    "can_send_polls",
    "can_send_other_messages",
    "can_add_web_page_previews",
    "can_change_info",
    "can_invite_users",
    "can_pin_messages",
    "can_manage_topics",
];
/// What an admin may that a bot makes: everything from day to day, but neither change what the chat is
/// nor make more admins.
const RIGHTS: [&str; 7] =
    ["can_manage_chat", "can_delete_messages", "can_restrict_members", "can_invite_users", "can_pin_messages", "can_manage_topics", "can_manage_video_chats"];

fn all_of(names: &[&str], are: bool) -> Value {
    names.iter().map(|own| (own.to_string(), are.into())).collect::<serde_json::Map<_, _>>().into()
}

fn is_number(text: &str, longest: usize) -> bool {
    (1..=longest).contains(&text.len()) && text.bytes().all(|own| own.is_ascii_digit())
}

/// A chat's number, which a group has below zero, or the name of a public one.
fn chat(own: &str) -> Result<&str> {
    let own = own.trim();
    let is_name = own.strip_prefix('@').is_some_and(|own| {
        (4..=32).contains(&own.len())
            && own.starts_with(|own: char| own.is_ascii_alphabetic())
            && own.bytes().all(|own| own.is_ascii_alphanumeric() || own == b'_')
    });
    if is_name || is_number(own.strip_prefix('-').unwrap_or(own), 20) { Ok(own) } else { Err(problem("telegram.isntATelegramChatId").with("text", own)) }
}

fn user(own: &str) -> Result<u64> {
    let own = own.trim();
    own.parse().ok().filter(|_| is_number(own, 20)).ok_or_else(|| problem("telegram.isntATelegramUserId").with("text", own))
}

/// The message that a block was given, as its number and chat.
fn message(own: &Value) -> Result<(u64, &str)> {
    let id = own["id"].as_str().unwrap_or_default().trim();
    let id = id.parse().ok().filter(|_| is_number(id, 12)).ok_or_else(|| problem("telegram.isntATelegramMessageId").with("text", id))?;
    Ok((id, chat(own["chat"].as_str().unwrap_or_default())?))
}

fn some<'a>(own: &'a Inputs, key: &str) -> Option<&'a str> {
    Some(own.text(key).trim()).filter(|text| !text.is_empty())
}

/// A thing that never reaches Telegram by itself, or `None` for a block that isn't one.
pub fn build(block: &str, own: &Inputs) -> Option<Result<Value>> {
    match block {
        "create-button" => Some(button(own)),
        "create-button-row" => Some(row(own.list("buttons"))),
        _ => None,
    }
}

fn button(own: &Inputs) -> Result<Value> {
    let label = some(own, "label").ok_or_else(|| problem("telegram.aButtonNeedsALabel"))?;
    let of = |key| problem(key).with("shown", label);
    match (own.text("button-id"), some(own, "url")) {
        ("", None) => Err(of("telegram.theButtonNeedsAButton")),
        ("", Some(link)) => {
            let opens = ["https://", "http://", "tg://"].iter().any(|start| link.to_lowercase().starts_with(start));
            if opens { Ok(json!({ "text": label, "url": link })) } else { Err(problem("telegram.isntALinkATelegram").with("link", link)) }
        }
        (_, Some(_)) => Err(of("telegram.theButtonHasAButton")),
        (id, None) if id.len() > LONGEST_ID => Err(problem("telegram.theButtonIdIsLonger").with("id", id)),
        (id, None) => Ok(json!({ "text": label, "callback_data": id })),
    }
}

fn row(buttons: &[Value]) -> Result<Value> {
    if buttons.is_empty() {
        return Err(problem("telegram.aButtonRowNeedsAt"));
    }
    if buttons.iter().any(|own| !own["text"].is_string()) {
        return Err(problem("telegram.aButtonRowHoldsButtons"));
    }
    if buttons.len() > BUTTONS_IN_ROW {
        return Err(problem("telegram.aRowHasAtMost"));
    }
    Ok(json!({ "row": buttons }))
}

/// The buttons under a message: each in a row of its own, unless they're in one.
fn keyboard(own: &Inputs) -> Result<Value> {
    let rows = own.list("buttons").iter().map(|own| match own["row"].as_array() {
        Some(buttons) => row(buttons).map(|mut own| own["row"].take()),
        None if own["text"].is_string() => Ok(json!([own])),
        None => Err(problem("telegram.buttonsOnlyTakesTelegramsButton")),
    });
    let rows = rows.collect::<Result<Vec<Value>>>()?;
    if rows.iter().filter_map(Value::as_array).map(Vec::len).sum::<usize>() > BUTTONS {
        return Err(problem("telegram.aMessageHasAtMost"));
    }
    Ok(if rows.is_empty() { Value::Null } else { json!({ "inline_keyboard": rows }) })
}

/// The text of a message, with what's around it.
fn text(own: &Inputs) -> Result<Value> {
    let format = Some(own.text("format")).filter(|own| matches!(*own, "Markdown" | "HTML"));
    let topic = own.number("topic").map(|own| own as u64).filter(|own| *own > 0);
    Ok(json!({ "text": own.text("text"), "parse_mode": format, "reply_markup": keyboard(own)?, "message_thread_id": topic }))
}

fn poll(own: &Inputs) -> Result<(Value, Vec<String>)> {
    let answers = own.list("answers").iter().filter_map(Value::as_str).map(str::trim).filter(|own| !own.is_empty());
    let answers: Vec<String> = answers.map(Into::into).collect();
    if !(2..=10).contains(&answers.len()) {
        return Err(problem("telegram.aPollHas2To").with("length", answers.len()));
    }
    let mut poll = json!({
        "question": own.text("question"),
        "options": answers.iter().map(|own| json!({ "text": own })).collect::<Vec<_>>(),
        "is_anonymous": own.flag("anonymous"),
    });
    match own.number("correct").map(|own| own as usize) {
        None => poll["allows_multiple_answers"] = own.flag("multiple").into(),
        Some(right) if right > answers.len() => {
            return Err(problem("telegram.theRightAnswerIsBut").with("correct", right).with("length", answers.len()));
        }
        Some(right) => {
            poll["type"] = "quiz".into();
            poll["correct_option_id"] = (right - 1).into();
            poll["explanation"] = json!(some(own, "explanation"));
        }
    }
    Ok((poll, answers))
}

impl Telegram {
    /// Has a flow's command done, and returns what it gives.
    pub async fn does(&self, block: &str, own: &Inputs) -> Result<Value> {
        let to = || chat(own.text("chat"));
        let with = |mut all: Value| {
            all["chat_id"] = to()?.into();
            Ok::<Value, Problem>(all)
        };
        let on = |mut all: Value| {
            let (id, chat) = message(own.get("message").unwrap_or(&Value::Null))?;
            (all["message_id"], all["chat_id"]) = (id.into(), chat.into());
            Ok::<Value, Problem>(all)
        };
        let of_user = |mut all: Value| {
            all["user_id"] = user(own.text("user"))?.into();
            with(all)
        };
        let topic = own.number("topic").map(|own| own as u64);
        let (method, asks) = match block {
            "send-message" => ("sendMessage", with(text(own)?)?),
            "reply-to-message" => {
                let (id, chat) = message(own.get("message").unwrap_or(&Value::Null))?;
                let mut asks = text(own)?;
                (asks["chat_id"], asks["reply_parameters"]) = (chat.into(), json!({ "message_id": id }));
                ("sendMessage", asks)
            }
            "edit-message" => ("editMessageText", on(text(own)?)?),
            "delete-message" => ("deleteMessage", on(json!({}))?),
            "forward-message" => {
                let (id, from) = message(own.get("message").unwrap_or(&Value::Null))?;
                ("forwardMessage", with(json!({ "from_chat_id": from, "message_id": id }))?)
            }
            "pin-message" => ("pinChatMessage", on(json!({ "disable_notification": !own.flag("notify") }))?),
            "unpin-message" => ("unpinChatMessage", on(json!({}))?),
            // Telegram gets these itself
            "send-photo" => ("sendPhoto", with(json!({ "photo": own.text("url"), "caption": some(own, "caption") }))?),
            "send-file" => ("sendDocument", with(json!({ "document": own.text("url"), "caption": some(own, "caption") }))?),
            "send-location" => ("sendLocation", with(json!({ "latitude": own.number("latitude"), "longitude": own.number("longitude") }))?),
            "send-dice" => ("sendDice", with(json!({ "emoji": own.text("emoji") }))?),
            "show-typing" => ("sendChatAction", with(json!({ "action": "typing" }))?),
            "send-poll" | "send-quiz" => {
                let (asks, answers) = poll(own)?;
                let sent = self.call("sendPoll", with(asks)?).await?;
                self.note_poll(&sent, answers);
                return Ok(reference(&sent));
            }
            "add-reaction" => {
                let emoji = own.text("emoji").trim();
                let went = self.call("setMessageReaction", on(json!({ "reaction": [{ "type": "emoji", "emoji": emoji }] }))?).await;
                return went.map(|_| Value::Null).map_err(|why| match why.named("said") {
                    Some("REACTION_INVALID" | "Reaction invalid") => problem("telegram.reactionNotAllowed").with("emoji", emoji),
                    _ => why,
                });
            }
            "answer-button-press" => return self.answer_press(own.text("press"), own.text("text"), own.flag("alert")).await.map(|()| Value::Null),
            "ask-for-reply" => {
                let markup = json!({ "force_reply": true, "input_field_placeholder": some(own, "hint") });
                ("sendMessage", with(json!({ "text": own.text("text"), "reply_markup": markup }))?)
            }
            "show-reply-keyboard" => {
                let keys = own.list("keys").iter().filter_map(Value::as_str).filter(|own| !own.trim().is_empty());
                let keys: Vec<Value> = keys.map(|own| json!([{ "text": own }])).collect();
                if keys.is_empty() {
                    return Err(problem("telegram.aReplyKeyboardNeedsAt"));
                }
                let markup = json!({ "keyboard": keys, "one_time_keyboard": own.flag("one-time"), "resize_keyboard": true });
                ("sendMessage", with(json!({ "text": own.text("text"), "reply_markup": markup }))?)
            }
            "hide-reply-keyboard" => ("sendMessage", with(json!({ "text": own.text("text"), "reply_markup": { "remove_keyboard": true } }))?),
            "ban-user" => ("banChatMember", of_user(json!({}))?),
            "unban-user" => ("unbanChatMember", of_user(json!({ "only_if_banned": true }))?),
            "restrict-user" => {
                let until = now() / 1000 + own.number("minutes").unwrap_or_default() as u64 * 60;
                ("restrictChatMember", of_user(json!({ "permissions": all_of(&MAY, false), "until_date": until }))?)
            }
            "unrestrict-user" => ("restrictChatMember", of_user(json!({ "permissions": all_of(&MAY, true) }))?),
            "promote-user" => {
                self.call("promoteChatMember", of_user(all_of(&RIGHTS, true))?).await?;
                let Some(title) = some(own, "title") else { return Ok(Value::Null) };
                ("setChatAdministratorCustomTitle", of_user(json!({ "custom_title": title }))?)
            }
            "approve-join-request" => ("approveChatJoinRequest", of_user(json!({}))?),
            "decline-join-request" => ("declineChatJoinRequest", of_user(json!({}))?),
            "set-chat-title" => ("setChatTitle", with(json!({ "title": own.text("title") }))?),
            "set-chat-description" => ("setChatDescription", with(json!({ "description": own.text("description") }))?),
            "create-invite-link" => {
                let least = |key: &str| own.number(key).map(|own| own as u64).filter(|own| *own > 0);
                let until = least("hours").map(|own| now() / 1000 + own * 3600);
                ("createChatInviteLink", with(json!({ "name": some(own, "name"), "member_limit": least("limit"), "expire_date": until }))?)
            }
            "leave-chat" => ("leaveChat", with(json!({}))?),
            "create-topic" => ("createForumTopic", with(json!({ "name": own.text("name") }))?),
            "close-topic" => ("closeForumTopic", with(json!({ "message_thread_id": topic }))?),
            "rename-topic" => ("editForumTopic", with(json!({ "message_thread_id": topic, "name": own.text("name") }))?),
            _ => unreachable!("{block} isn't one of Telegram's"),
        };
        let mut said = self.call(method, asks).await?;
        Ok(match method {
            "createChatInviteLink" => said["invite_link"].take(),
            "createForumTopic" => said["message_thread_id"].take(),
            "sendDice" => said["dice"]["value"].take(),
            "sendMessage" | "forwardMessage" | "sendPhoto" | "sendDocument" | "sendLocation" => reference(&said),
            _ => Value::Null,
        })
    }

    /// What a flow's value is now.
    pub async fn read(&self, block: &str, own: &Inputs) -> Result<Value> {
        let tag = self.me().tag;
        let name = tag.trim_start_matches('@');
        Ok(match block {
            "username" => name.into(),
            "start-link" => {
                let payload = own.text("payload");
                let fits = (1..=64).contains(&payload.len()) && payload.bytes().all(|own| own.is_ascii_alphanumeric() || matches!(own, b'_' | b'-'));
                if !fits {
                    return Err(problem("telegram.cantBeAStartLinks").with("payload", payload));
                }
                format!("https://t.me/{name}?start={payload}").into()
            }
            "add-to-group-link" => format!("https://t.me/{name}?startgroup=true").into(),
            "chat-member-count" => self.call("getChatMemberCount", json!({ "chat_id": chat(own.text("chat"))? })).await?,
            _ => unreachable!("{block} isn't one of Telegram's"),
        })
    }

    /// What Telegram says of something, as one of the fields of its type.
    pub async fn field(&self, kind: &str, field: &str, of: &Value) -> Result<Value> {
        let own = of.as_str().unwrap_or_default();
        let id = match kind {
            "telegram-chat" => chat(own)?.to_string(),
            "telegram-user" => user(own)?.to_string(),
            _ => message(of)?.1.to_string(),
        };
        if field == "member-count" {
            return self.call("getChatMemberCount", json!({ "chat_id": id })).await;
        }
        let known = self.call("getChat", json!({ "chat_id": id })).await?;
        Ok(match (kind, field) {
            ("telegram-message", _) => json!(link(&known, message(of)?.0)),
            (_, "name") => full_name(&known).into(),
            (_, "kind") => known["type"].clone(),
            (_, "link") => json!(known["username"].as_str().map(|own| format!("https://t.me/{own}"))),
            _ => known[field].clone(),
        })
    }
}

/// Where a message can be opened. Those in small groups and private chats can't.
fn link(chat: &Value, id: u64) -> Option<String> {
    if let Some(name) = chat["username"].as_str() {
        return Some(format!("https://t.me/{name}/{id}"));
    }
    let number = chat["id"].as_i64()?.to_string();
    matches!(chat["type"].as_str(), Some("supergroup" | "channel")).then(|| Some(format!("https://t.me/c/{}/{id}", number.strip_prefix("-100")?))).flatten()
}

/// What needs nobody to be asked, or `None`.
pub fn known(kind: &str, field: &str, of: &Value) -> Option<Result<Value>> {
    let is = (kind, field) == ("telegram-user", "link");
    is.then(|| user(of.as_str().unwrap_or_default()).map(|own| format!("tg://user?id={own}").into()))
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
    fn a_button_does_one_thing() {
        let own = |id: &str, url: &str| button(&of(json!({ "label": "Go", "button-id": id, "url": url })));
        assert_eq!(own("a", "").unwrap(), json!({ "text": "Go", "callback_data": "a" }));
        assert_eq!(own("", "TG://x").unwrap(), json!({ "text": "Go", "url": "TG://x" }));
        for (id, url, why) in [
            ("", "", "theButtonNeedsAButton"),
            ("a", "https://a", "theButtonHasAButton"),
            ("", "ftp://a", "isntALinkATelegram"),
            (&"é".repeat(33), "", "theButtonIdIsLonger"),
        ] {
            assert_eq!(own(id, url).err().unwrap().key, format!("telegram.{why}"));
        }
        let (a, b) = (own("a", "").unwrap(), own("b", "").unwrap());
        let both = row(&[a.clone(), b.clone()]).unwrap();
        assert_eq!(keyboard(&of(json!({ "buttons": [a, both] }))).unwrap(), json!({ "inline_keyboard": [[a], [a, b]] }));
        assert_eq!(keyboard(&of(json!({ "buttons": [{ "type": 2 }] }))).err().unwrap().key, "telegram.buttonsOnlyTakesTelegramsButton");
    }

    #[test]
    fn chats_have_numbers_or_names() {
        for own in ["-1001234", "42", "@paperboard"] {
            assert_eq!(chat(own).unwrap(), own);
        }
        for own in ["", "-", "paperboard", "@a", "1; drop", "@1abcd"] {
            assert!(chat(own).is_err(), "{own}");
        }
        let own = |id: i64, kind: &str| link(&json!({ "id": id, "type": kind }), 7);
        assert_eq!(own(-100_555, "supergroup").as_deref(), Some("https://t.me/c/555/7"));
        assert_eq!((own(-555, "group"), own(5, "private")), (None, None));
    }
}
