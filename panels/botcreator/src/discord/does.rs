//! What flows do with a Discord bot, and what they read from Discord.
use std::cmp::Reverse;

use jiff::Timestamp;
use paper::{blocks::Inputs, problem::Result};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    Discord, explain, id, is_refusal, moment, permissions, problem,
    sends::{self, color, texts},
    servers::{Channel, Role},
    text,
};
use crate::{life::now, web::Ask};

/// How many members a search and a role show.
const FOUND: usize = 25;
const LISTED: usize = 100;
/// How many members Discord lists at once.
const PAGE: usize = 1000;
/// Larger files are only for servers that are boosted.
const LARGEST_FILE: usize = 10 << 20;

/// Something that Discord knows is like this, or it isn't there anymore.
const NO_MEMBER: u64 = 10007;

fn encoded(written: &str) -> String {
    utf8_percent_encode(written, NON_ALPHANUMERIC).to_string()
}

/// Which message, for blocks.
fn reference(message: &Value) -> Value {
    json!({ "id": message["id"], "channel": message["channel_id"] })
}

/// The path of a message that a block was given.
fn message_path(own: &Value) -> Result<String> {
    Ok(format!("/channels/{}/messages/{}", id(own["channel"].as_str().unwrap_or_default())?, id(own["id"].as_str().unwrap_or_default())?))
}

/// A time in milliseconds, as Discord writes them.
fn written(at: f64) -> Result<String> {
    Timestamp::from_millisecond(at as i64).map(|own| own.to_string()).map_err(|_| problem("discord.notATime"))
}

fn because(ask: Ask, own: &Inputs) -> Ask {
    let reason = own.text("reason").trim();
    if reason.is_empty() { ask } else { ask.header("X-Audit-Log-Reason", encoded(reason)) }
}

impl Discord {
    pub(super) async fn ask(&self, ask: Ask) -> Result<Value> {
        self.web.ask(ask).await.map_err(explain)
    }

    /// The server that's meant, or the only one there is.
    fn which_server(&self, own: &Inputs) -> Result<String> {
        if own.get("server").is_some() {
            return Ok(id(own.text("server"))?.into());
        }
        let state = self.state();
        let mut all = state.servers.keys();
        match (all.next(), all.next()) {
            (Some(only), None) => Ok(only.clone()),
            _ => Err(problem("discord.thisBotIsInMore")),
        }
    }

    /// One of its servers that has this.
    fn server_with(&self, has: impl Fn(&super::Server) -> bool) -> Option<String> {
        self.state().servers.iter().find(|(_, own)| has(own)).map(|(id, _)| id.clone())
    }

    fn server_of_role(&self, role: &str) -> Result<String> {
        self.server_with(|own| own.roles.contains_key(role)).ok_or_else(|| problem("discord.roleIsntInAnyServer").with("roleId", role))
    }

    async fn channel(&self, id: &str) -> Result<Channel> {
        let known = self.state().servers.values().find_map(|own| own.channels.get(id)).cloned();
        match known {
            Some(own) => Ok(own),
            None => {
                Channel::deserialize(self.ask(Ask::get(format!("/channels/{id}"))).await?).map_err(|_| problem("discord.channelNotFound").with("channelId", id))
            }
        }
    }

    /// Someone as a member of a server: the one that's meant, or any that they're in.
    async fn member(&self, own: &Inputs) -> Result<(String, Value)> {
        let user = id(own.text("user"))?;
        if own.get("server").is_some() {
            let server = self.which_server(own)?;
            let member = self.ask(Ask::get(format!("/guilds/{server}/members/{user}"))).await?;
            return Ok((server, member));
        }
        let all: Vec<String> = self.state().servers.keys().cloned().collect();
        for server in all {
            match self.web.ask(Ask::get(format!("/guilds/{server}/members/{user}"))).await {
                Ok(member) => return Ok((server, member)),
                Err(trouble) if is_refusal(&trouble, NO_MEMBER) => {}
                Err(trouble) => return Err(explain(trouble)),
            }
        }
        Err(problem("discord.userIsNotAMember").with("userId", user))
    }

    async fn change_member(&self, own: &Inputs, change: Value) -> Result<Value> {
        let (server, member) = self.member(own).await?;
        let user = &member["user"]["id"];
        let own_name = change.get("nick").is_some() && *user == self.state().user;
        let who = if own_name { "@me" } else { user.as_str().unwrap_or_default() };
        self.ask(because(Ask::patch(format!("/guilds/{server}/members/{who}")).with(change), own)).await
    }

    fn is_talking(&self, server: &str, user: &str) -> Result<()> {
        let is = self.state().servers.get(server).is_some_and(|own| own.talking.contains_key(user));
        if is { Ok(()) } else { Err(problem("discord.userIsNotConnectedTo").with("userId", user)) }
    }

    async fn post(&self, channel: &str, message: Value) -> Result<Value> {
        let sent = self.ask(Ask::post(format!("/channels/{channel}/messages")).with(message)).await?;
        Ok(reference(&sent))
    }

    /// Has a flow's command done, and returns what it gives.
    pub async fn does(&self, block: &str, own: &Inputs) -> Result<Value> {
        // Each is only asked for by blocks that have it
        let of = |key: &str| id(own.text(key)).map(String::from);
        let on = || message_path(own.get("message").unwrap_or(&Value::Null));
        let name = own.text("name").trim();
        match block {
            "send-message" => return self.post(&of("channel")?, sends::message(own)?).await,
            "send-poll" => return self.post(&of("channel")?, sends::poll(own)?).await,
            "send-file" => return self.send_from(own).await,
            "reply-to-message" => {
                let (path, mut message) = (on()?, sends::message(own)?);
                let to = &own.get("message").unwrap_or(&Value::Null)["id"];
                message["message_reference"] = json!({ "message_id": to });
                let sent = self.ask(Ask::post(path.rsplit_once('/').unwrap_or_default().0).with(message)).await?;
                return Ok(reference(&sent));
            }
            "send-dm" => {
                let message = sends::message(own)?;
                let with = self.ask(Ask::post("/users/@me/channels").with(json!({ "recipient_id": of("user")? }))).await?;
                return self.post(&text(&with, "id"), message).await;
            }
            "edit-message" => {
                let message = sends::message(own)?;
                if message.as_object().is_none_or(|own| own.is_empty()) {
                    return Err(problem("discord.editMessageNeedsNewContent"));
                }
                self.ask(Ask::patch(on()?).with(message)).await?;
            }
            "delete-message" => drop(self.ask(Ask::delete(on()?)).await?),
            "purge-messages" => {
                let path = format!("/channels/{}/messages", of("channel")?);
                let last = self.ask(Ask::get(&path).query("limit", own.number("count").unwrap_or(1.))).await?;
                let ids: Vec<&str> = last.as_array().into_iter().flatten().filter_map(|own| own["id"].as_str()).collect();
                match ids[..] {
                    [] => {}
                    [only] => drop(self.ask(Ask::delete(format!("{path}/{only}"))).await?),
                    _ => drop(self.ask(Ask::post(format!("{path}/bulk-delete")).with(json!({ "messages": ids }))).await?),
                }
                return Ok(ids.len().into());
            }
            "pin-message" | "unpin-message" => {
                let path = on()?.replace("/messages/", "/messages/pins/");
                self.ask(if block == "pin-message" { Ask::put(path) } else { Ask::delete(path) }).await?;
            }
            "crosspost-message" => drop(self.ask(Ask::post(format!("{}/crosspost", on()?))).await?),
            "show-typing" => drop(self.ask(Ask::post(format!("/channels/{}/typing", of("channel")?))).await?),
            "add-reaction" => {
                let emoji = own.text("emoji").trim();
                let bare = emoji.trim_start_matches("<a:").trim_start_matches("<:").trim_end_matches('>');
                self.ask(Ask::put(format!("{}/reactions/{}/@me", on()?, encoded(bare)))).await?;
            }
            "remove-reaction" => {
                let (path, emoji) = (on()?, own.text("emoji").trim());
                let message = self.ask(Ask::get(&path)).await?;
                let known = message["reactions"].as_array().into_iter().flatten().map(|own| reaction_name(&own["emoji"]));
                let known = known.into_iter().find(|(shown, named)| shown == emoji || named.split(':').any(|own| own == emoji));
                let (_, named) = known.ok_or_else(|| problem("discord.reactionNotFoundOnThat").with("emoji", emoji))?;
                let whose = if own.get("user").is_some() { format!("/{}", of("user")?) } else { String::new() };
                self.ask(Ask::delete(format!("{path}/reactions/{}{whose}", encoded(&named)))).await?;
            }
            "respond-to-interaction" | "follow-up-interaction" => {
                let is_after = block == "follow-up-interaction";
                let to = self.answers(own.text("interaction"))?;
                let sent = self.answer(&to, sends::message(own)?, own.flag("ephemeral"), is_after).await?;
                if is_after {
                    return Ok(json!({ "id": sent, "channel": to.channel }));
                }
            }
            "show-modal" => self.show_modal(&*self.answers(own.text("interaction"))?, sends::modal(own)?).await?,
            "create-channel" => {
                let kind = match own.text("kind") {
                    "voice" => 2,
                    "category" => 4,
                    "announcement" => 5,
                    _ => 0,
                };
                let topic = own.get("topic").filter(|_| kind == 0);
                let path = format!("/guilds/{}/channels", self.which_server(own)?);
                return Ok(self.ask(Ask::post(path).with(json!({ "name": name, "type": kind, "topic": topic }))).await?["id"].take());
            }
            "delete-channel" => drop(self.ask(Ask::delete(format!("/channels/{}", of("channel")?))).await?),
            "rename-channel" | "set-channel-topic" | "set-slowmode" => {
                let change = match block {
                    "rename-channel" => json!({ "name": name }),
                    "set-slowmode" => json!({ "rate_limit_per_user": own.number("seconds") }),
                    _ => json!({ "topic": own.get("topic") }),
                };
                self.ask(Ask::patch(format!("/channels/{}", of("channel")?)).with(change)).await?;
            }
            "set-channel-permissions" => self.set_permissions(&of("channel")?, own).await?,
            "create-invite" => {
                let ask =
                    Ask::post(format!("/channels/{}/invites", of("channel")?)).with(json!({ "max_uses": own.number("uses"), "max_age": 0, "unique": true }));
                return Ok(format!("https://discord.gg/{}", text(&self.ask(ask).await?, "code")).into());
            }
            "create-thread" => return Ok(self.ask(Ask::post(format!("{}/threads", on()?)).with(json!({ "name": name }))).await?["id"].take()),
            "edit-thread" => {
                let path = format!("/channels/{}", self.thread(own).await?);
                self.ask(Ask::patch(path).with(json!({ "archived": own.flag("archived"), "locked": own.flag("locked") }))).await?;
            }
            "start-channel-thread" => {
                let (channel, is_private) = (self.channel(&of("channel")?).await?, own.flag("visibility"));
                let kind = match channel.kind {
                    0 if is_private => 12,
                    0 => 11,
                    5 if is_private => return Err(problem("discord.onlyATextChannelHas")),
                    5 => 10,
                    _ => return Err(problem("discord.channelIsntATextOr").with("channelId", channel.id)),
                };
                let ask = Ask::post(format!("/channels/{}/threads", channel.id)).with(json!({ "name": name, "type": kind }));
                return Ok(self.ask(ask).await?["id"].take());
            }
            "create-forum-post" => {
                let forum = self.channel(&of("forum")?).await?;
                if !matches!(forum.kind, 15 | 16) {
                    return Err(problem("discord.channelIsntAForumOr").with("forumId", forum.id));
                }
                let post = json!({ "name": own.text("title").trim(), "message": sends::message(own)? });
                return Ok(self.ask(Ask::post(format!("/channels/{}/threads", forum.id)).with(post)).await?["id"].take());
            }
            "add-thread-member" | "remove-thread-member" => {
                let path = format!("/channels/{}/thread-members/{}", self.thread(own).await?, of("user")?);
                self.ask(if block == "add-thread-member" { Ask::put(path) } else { Ask::delete(path) }).await?;
            }
            "kick-member" => {
                let (server, member) = self.member(own).await?;
                self.ask(because(Ask::delete(format!("/guilds/{server}/members/{}", text(&member["user"], "id"))), own)).await?;
            }
            "ban-user" => {
                let ask = Ask::put(format!("/guilds/{}/bans/{}", self.which_server(own)?, of("user")?));
                let days = own.number("days").unwrap_or_default() as u64;
                self.ask(because(ask.with(json!({ "delete_message_seconds": days * 86_400 })), own)).await?;
            }
            "unban-user" => drop(self.ask(Ask::delete(format!("/guilds/{}/bans/{}", self.which_server(own)?, of("user")?))).await?),
            "timeout-member" => {
                let until = written(now() as f64 + own.number("minutes").unwrap_or_default() * 60_000.)?;
                self.change_member(own, json!({ "communication_disabled_until": until })).await?;
            }
            "remove-timeout" => drop(self.change_member(own, json!({ "communication_disabled_until": null })).await?),
            "set-nickname" => drop(self.change_member(own, json!({ "nick": own.get("nickname") })).await?),
            "move-member" => {
                let (user, to) = (of("user")?, self.channel(&of("channel")?).await?);
                if to.guild_id.is_empty() {
                    return Err(problem("discord.channelIsntInAServer2").with("channelId", to.id));
                }
                self.is_talking(&to.guild_id, &user)?;
                self.ask(Ask::patch(format!("/guilds/{}/members/{user}", to.guild_id)).with(json!({ "channel_id": to.id }))).await?;
            }
            "disconnect-member" => {
                let user = of("user")?;
                let server = match own.get("server") {
                    Some(_) => self.which_server(own)?,
                    None => self.server_with(|own| own.talking.contains_key(&user)).unwrap_or_default(),
                };
                self.is_talking(&server, &user)?;
                self.ask(Ask::patch(format!("/guilds/{server}/members/{user}")).with(json!({ "channel_id": null }))).await?;
            }
            "add-role" | "remove-role" => {
                let (role, user) = (of("role")?, of("user")?);
                let path = format!("/guilds/{}/members/{user}/roles/{role}", self.server_of_role(&role)?);
                self.ask(if block == "add-role" { Ask::put(path) } else { Ask::delete(path) }).await?;
            }
            "create-role" => {
                let ask = Ask::post(format!("/guilds/{}/roles", self.which_server(own)?));
                return Ok(self.ask(ask.with(json!({ "name": name, "color": color(own, "color").unwrap_or_default() }))).await?["id"].take());
            }
            "delete-role" | "rename-role" | "set-role-color" | "set-role-display" => {
                let role = of("role")?;
                let path = format!("/guilds/{}/roles/{role}", self.server_of_role(&role)?);
                let ask = match block {
                    "delete-role" => Ask::delete(path),
                    "rename-role" => Ask::patch(path).with(json!({ "name": name })),
                    "set-role-color" => Ask::patch(path).with(json!({ "color": color(own, "color") })),
                    _ => Ask::patch(path).with(json!({ "hoist": own.flag("hoist"), "mentionable": own.flag("mentionable") })),
                };
                self.ask(ask).await?;
            }
            "create-event" => return self.create_event(own).await,
            "leave-server" => {
                let server = of("server")?;
                let (user, known) = (self.state().user.clone(), self.state().servers.get(&server).cloned());
                let known = known.ok_or_else(|| problem("discord.theBotIsntInServer").with("server", &server))?;
                if known.owner == user {
                    return Err(problem("discord.theBotOwnsAndDiscord").with("name", known.name));
                }
                self.ask(Ask::delete(format!("/users/@me/guilds/{server}"))).await?;
            }
            "set-activity" => {
                let activity = json!({ "name": "Custom Status", "type": 4, "state": own.text("activity") });
                let presence = json!({ "since": null, "activities": [activity], "status": own.text("status"), "afk": false });
                let mut state = self.state();
                let to_gateway = state.to_gateway.as_ref().ok_or_else(|| problem("notConnected"))?;
                // quiet: it says so itself when it logs in again
                let _ = to_gateway.send(json!({ "op": 3, "d": presence }));
                state.presence = Some(presence);
            }
            _ => unreachable!("{block} isn't one of Discord's"),
        }
        Ok(Value::Null)
    }

    /// A thread, which is a channel of its own.
    async fn thread(&self, own: &Inputs) -> Result<String> {
        let channel = self.channel(id(own.text("thread"))?).await?;
        if matches!(channel.kind, 10..=12) { Ok(channel.id) } else { Err(problem("discord.channelIsntAThread").with("threadId", channel.id)) }
    }

    /// Sends what's at an address, which may be anyone's.
    async fn send_from(&self, own: &Inputs) -> Result<Value> {
        let channel = self.channel(id(own.text("channel"))?).await?;
        let boosts = self.state().servers.get(&channel.guild_id).map_or(0, |own| own.boosts);
        let largest = match boosts {
            0 | 1 => LARGEST_FILE,
            2 => LARGEST_FILE * 5,
            _ => LARGEST_FILE * 10,
        };
        let (from, bytes) =
            fetch::public(own.text("url"), largest).await.map_err(|why| problem("discord.couldntGetTheFileTo").because("error", (&why).into()))?;
        let name = Some(own.text("name").trim()).filter(|own| !own.is_empty()).map_or_else(|| fetch::name_in(&from), Into::into);
        self.send_file(&channel.id, name, bytes, own.text("content")).await
    }

    pub async fn send_file(&self, channel: &str, name: String, bytes: Vec<u8>, content: &str) -> Result<Value> {
        let ask = Ask::post(format!("/channels/{channel}/messages")).field("payload_json", json!({ "content": content })).file("files[0]", name, bytes);
        Ok(reference(&self.ask(ask).await?))
    }

    async fn set_permissions(&self, channel: &str, own: &Inputs) -> Result<()> {
        let bits = |key: &str| permissions::bits(texts(own.list(key)));
        let (allow, deny, reset) = (bits("allow")?, bits("deny")?, bits("reset")?);
        let twice = (allow & deny) | (allow & reset) | (deny & reset);
        if twice != 0 {
            return Err(problem("discord.isNamedInMoreThan").with("name", permissions::first(twice)));
        }
        if allow | deny | reset == 0 {
            return Err(problem("discord.nameAtLeastOnePermission"));
        }
        let all = self.ask(Ask::get(format!("/channels/{channel}"))).await?;
        let server = all["guild_id"].as_str().ok_or_else(|| problem("discord.channelIsntAServerChannel").with("channel", channel))?;
        let given = own.text("target").trim();
        let whose = if given.trim_start_matches('@').eq_ignore_ascii_case("everyone") { server } else { id(given)? };
        let overwrites = all["permission_overwrites"].as_array().into_iter().flatten();
        let known = overwrites.into_iter().find(|own| own["id"] == whose).cloned().unwrap_or_default();
        let is_role = whose == server || self.server_of_role(whose).is_ok();
        let kind = known["type"].as_u64().unwrap_or(if is_role { 0 } else { 1 });
        let (allow, deny) = permissions::change(&known, allow, deny, reset);
        let change = json!({ "type": kind, "allow": allow.to_string(), "deny": deny.to_string() });
        self.ask(because(Ask::put(format!("/channels/{channel}/permissions/{whose}")).with(change), own)).await.map(|_| ())
    }

    async fn create_event(&self, own: &Inputs) -> Result<Value> {
        let (start, end) = (own.number("start").unwrap_or_default(), own.number("end"));
        if start <= now() as f64 {
            return Err(problem("discord.anEventStartsInThe"));
        }
        if end.is_some_and(|end| end <= start) {
            return Err(problem("discord.anEventEndsAfterIt"));
        }
        let mut event = json!({
            "name": own.text("name").trim(),
            "description": own.get("description"),
            "scheduled_start_time": written(start)?,
            "scheduled_end_time": end.map(written).transpose()?,
            "privacy_level": 2,
        });
        if own.get("channel").is_some() {
            let channel = self.channel(id(own.text("channel"))?).await?;
            event["entity_type"] = match channel.kind {
                13 => 1,
                2 => 2,
                _ => return Err(problem("discord.channelIsntAVoiceOr").with("channel", channel.id)),
            }
            .into();
            event["channel_id"] = channel.id.into();
        } else {
            if own.get("location").is_none() {
                return Err(problem("discord.anEventOutsideAVoice"));
            }
            if end.is_none() {
                return Err(problem("discord.anEventOutsideAVoice2"));
            }
            event["entity_type"] = 3.into();
            event["entity_metadata"] = json!({ "location": own.get("location") });
        }
        let server = self.which_server(own)?;
        let made = self.ask(Ask::post(format!("/guilds/{server}/scheduled-events")).with(event)).await?;
        Ok(format!("https://discord.com/events/{server}/{}", text(&made, "id")).into())
    }

    /// What a flow's value is now.
    pub async fn read(&self, block: &str, own: &Inputs) -> Result<Value> {
        Ok(match block {
            "servers" => self.in_order().into(),
            "server-count" => self.state().servers.len().into(),
            "bot-user" => self.state().user.clone().into(),
            "latency" => self.counts().latency.ok_or_else(|| problem("discord.discordHasntAnsweredTheBots"))?.into(),
            "message" => reference(&self.ask(Ask::get(message_path(&json!({ "id": own.text("id"), "channel": own.text("channel") }))?)).await?),
            "recent-messages" => {
                let ask = Ask::get(format!("/channels/{}/messages", id(own.text("channel"))?)).query("limit", own.number("count").unwrap_or(1.));
                // The oldest first
                self.ask(ask).await?.as_array().into_iter().flatten().rev().map(reference).collect()
            }
            "member" => {
                let (server, member) = self.member(own).await?;
                json!({ "user": member["user"]["id"], "server": server })
            }
            "find-members" => self.find(own).await?,
            _ => unreachable!("{block} isn't one of Discord's"),
        })
    }

    /// Its servers, the first that it joined first.
    fn in_order(&self) -> Vec<String> {
        let mut all: Vec<String> = self.state().servers.keys().cloned().collect();
        all.sort_by_key(|own| own.parse::<u64>().unwrap_or_default());
        all
    }

    async fn find(&self, own: &Inputs) -> Result<Value> {
        let name = own.text("name").trim().trim_start_matches('@');
        if name.is_empty() {
            return Err(problem("discord.sayWhoseNameToLook"));
        }
        let servers = if own.get("server").is_some() { vec![self.which_server(own)?] } else { self.in_order() };
        if servers.is_empty() {
            return Err(problem("discord.thisBotIsntInAny"));
        }
        let mut found: Vec<(bool, String, String)> = Vec::new();
        for server in servers {
            for member in self.members(&server, name, FOUND).await? {
                let user = text(&member["user"], "id");
                if found.iter().any(|(_, own, _)| *own == user) {
                    continue;
                }
                let names = [&member["nick"], &member["user"]["global_name"], &member["user"]["username"]];
                let is_exact = names.into_iter().filter_map(Value::as_str).any(|own| own.to_lowercase() == name.to_lowercase());
                found.push((is_exact, user, server.clone()));
            }
            if found.len() >= FOUND {
                break;
            }
        }
        // Whoever is called exactly that comes first
        found.sort_by_key(|own| !own.0);
        Ok(found.into_iter().take(FOUND).map(|(_, user, server)| json!({ "user": user, "server": server })).collect())
    }

    /// What there is to pick from, with its names.
    pub fn choices(&self, kind: &str) -> Vec<(String, String)> {
        let state = self.state();
        let is_only = state.servers.len() < 2;
        let mut all = Vec::new();
        for id in self.sorted(&state.servers) {
            let own = &state.servers[id];
            let named = |name: String| if is_only { name } else { format!("{name} ({})", own.name) };
            match kind {
                "server" => all.push((own.name.clone(), id.clone())),
                "channel" => {
                    // Nothing is sent to what only holds others
                    let mut channels: Vec<&Channel> = own.channels.values().filter(|own| own.kind != 4).collect();
                    channels.sort_by_key(|own| (own.position, &own.id));
                    all.extend(channels.iter().map(|own| (named(format!("#{}", own.name.as_deref().unwrap_or(&own.id))), own.id.clone())));
                }
                _ => all.extend(roles(own, id).into_iter().map(|own| (named(format!("@{}", own.name)), own.id.clone()))),
            }
        }
        all
    }

    fn sorted<'a, T>(&self, all: &'a std::collections::HashMap<String, T>) -> Vec<&'a String> {
        let mut all: Vec<&String> = all.keys().collect();
        all.sort_by_key(|own| own.parse::<u64>().unwrap_or_default());
        all
    }

    /// What Discord says of something, as one of the fields of its type.
    pub async fn field(&self, kind: &str, field: &str, of: &Value) -> Result<Value> {
        let named = id(of.as_str().unwrap_or_default());
        match kind {
            "server" => {
                let server = named?;
                let Some(own) = self.state().servers.get(server).cloned() else { return Err(problem("discord.theBotIsntInServer").with("server", server)) };
                Ok(match field {
                    "name" => own.name.into(),
                    "member-count" => own.members.into(),
                    "owner" => own.owner.into(),
                    "channels" => json!(self.sorted(&own.channels)),
                    _ => roles(&own, server).into_iter().map(|own| own.id.as_str()).collect(),
                })
            }
            "channel" => {
                if field == "pinned-messages" {
                    let pins = self.ask(Ask::get(format!("/channels/{}/messages/pins", named?))).await?;
                    return Ok(pins["items"].as_array().into_iter().flatten().map(|own| reference(&own["message"])).collect());
                }
                let own = self.channel(named?).await?;
                Ok(match field {
                    "name" => own.name.ok_or_else(|| problem("discord.channelHasNoNameIts").with("id", own.id))?.into(),
                    "kind" => own.kind().into(),
                    "topic" => json!(own.topic.filter(|own| !own.is_empty())),
                    _ if own.guild_id.is_empty() => return Err(problem("discord.channelIsntInAServer").with("id", own.id)),
                    _ => own.guild_id.into(),
                })
            }
            "user" => {
                let user = named?;
                let known = user.parse().ok().and_then(|id: u64| self.state().users.get(&id).cloned());
                let own = match known {
                    Some(own) => own,
                    None => {
                        let own = self.ask(Ask::get(format!("/users/{user}"))).await?;
                        self.state().note(&own);
                        super::servers::User::deserialize(own).unwrap_or_default()
                    }
                };
                Ok(match field {
                    "username" => own.username.into(),
                    "display-name" => own.global_name.unwrap_or(own.username).into(),
                    "is-bot" => own.bot.into(),
                    _ => self.picture(user, own.avatar.as_deref()).into(),
                })
            }
            "role" => {
                let role = named?;
                let server = self.server_of_role(role)?;
                let Some(own) = self.state().servers.get(&server).and_then(|own| own.roles.get(role)).cloned() else { return Ok(Value::Null) };
                Ok(match field {
                    "name" => own.name.into(),
                    "color" => format!("#{:06x}", own.color).into(),
                    "server" => server.into(),
                    _ => {
                        let who = self.with_role(&server, role).await?;
                        if field == "member-count" { who.len().into() } else { who.into_iter().take(LISTED).collect() }
                    }
                })
            }
            "member" => self.member_field(field, of).await,
            _ => self.message_field(field, of).await,
        }
    }

    async fn with_role(&self, server: &str, role: &str) -> Result<Vec<String>> {
        let (mut who, mut last) = (Vec::new(), "0".to_string());
        loop {
            let page = self.ask(Ask::get(format!("/guilds/{server}/members")).query("limit", PAGE).query("after", &last)).await?;
            let page = page.as_array().map_or(&[][..], Vec::as_slice);
            let has = |own: &&Value| own["roles"].as_array().is_some_and(|own| own.iter().any(|own| own == role));
            who.extend(page.iter().filter(has).map(|own| text(&own["user"], "id")));
            match page.last() {
                Some(own) if page.len() == PAGE => last = text(&own["user"], "id"),
                _ => return Ok(who),
            }
        }
    }

    async fn member_field(&self, field: &str, of: &Value) -> Result<Value> {
        let (server, user) = (id(of["server"].as_str().unwrap_or_default())?, id(of["user"].as_str().unwrap_or_default())?);
        let own = self.ask(Ask::get(format!("/guilds/{server}/members/{user}"))).await?;
        let username = text(&own["user"], "username");
        let talks = self.state().servers.get(server).and_then(|own| own.talking.get(user).cloned());
        Ok(match field {
            "nickname" => own["nick"].clone(),
            "display-name" => [&own["nick"], &own["user"]["global_name"]].into_iter().find(|own| own.is_string()).cloned().unwrap_or(username.into()),
            "roles" => {
                let known = self.state().servers.get(server).cloned().unwrap_or_default();
                let has = |role: &&Role| own["roles"].as_array().is_some_and(|own| own.contains(&json!(role.id)));
                roles(&known, server).into_iter().filter(has).map(|own| own.id.as_str()).collect()
            }
            "joined-at" => {
                let joined = own["joined_at"].as_str().and_then(moment);
                joined.ok_or_else(|| problem("discord.discordDidntSayWhenJoined").with("username", username))?.into()
            }
            "timed-out" => own["communication_disabled_until"].as_str().and_then(moment).is_some_and(|until| until > now()).into(),
            "in-voice" => talks.is_some().into(),
            _ => talks.ok_or_else(|| problem("discord.isntInAVoiceChannel").with("username", username))?.into(),
        })
    }

    async fn message_field(&self, field: &str, of: &Value) -> Result<Value> {
        let path = message_path(of)?;
        let own = self.ask(Ask::get(&path)).await?;
        Ok(match field {
            "content" => own["content"].clone(),
            "author" => own["author"]["id"].clone(),
            "sent-at" => own["timestamp"].as_str().and_then(moment).ok_or_else(|| problem("discord.notATime"))?.into(),
            "link" => {
                let channel = self.channel(&text(&own, "channel_id")).await?;
                let server = if channel.guild_id.is_empty() { "@me" } else { &channel.guild_id };
                format!("https://discord.com/channels/{server}/{}/{}", channel.id, text(&own, "id")).into()
            }
            "pinned" => (own["pinned"] == true).into(),
            "reactions" => {
                let mut all = Vec::new();
                for reaction in own["reactions"].as_array().into_iter().flatten() {
                    let (shown, named) = reaction_name(&reaction["emoji"]);
                    let users = self.ask(Ask::get(format!("{path}/reactions/{}", encoded(&named))).query("limit", LISTED)).await?;
                    let users: Vec<&Value> = users.as_array().into_iter().flatten().map(|own| &own["id"]).collect();
                    all.push(json!({ "emoji": shown, "count": reaction["count"], "users": users }));
                }
                all.into()
            }
            _ => {
                let poll = &own["poll"];
                if poll.is_null() {
                    return Err(problem("discord.messageIsntAPoll").with("messageId", text(&own, "id")));
                }
                let results = &poll["results"];
                let is_over = poll["expiry"].as_str().and_then(moment).is_some_and(|end| end <= now());
                let answers = poll["answers"].as_array().into_iter().flatten().map(|own| {
                    let counts = results["answer_counts"].as_array().into_iter().flatten();
                    let votes = counts.into_iter().find(|count| count["id"] == own["answer_id"]).and_then(|own| own["count"].as_u64());
                    json!({ "text": text(&own["poll_media"], "text"), "votes": votes.unwrap_or_default() })
                });
                json!({ "question": text(&poll["question"], "text"), "closed": is_over || results["is_finalized"] == true, "answers": answers.collect::<Vec<_>>() })
            }
        })
    }
}

/// How it's written in a message, and in an address.
fn reaction_name(emoji: &Value) -> (String, String) {
    let name = text(emoji, "name");
    match emoji["id"].as_str() {
        Some(id) => (format!("<{}:{name}:{id}>", if emoji["animated"] == true { "a" } else { "" }), format!("{name}:{id}")),
        None => (name.clone(), name),
    }
}

/// A server's roles without the one that everyone has, the highest first.
fn roles<'a>(own: &'a super::Server, id: &str) -> Vec<&'a Role> {
    let mut all: Vec<&Role> = own.roles.values().filter(|own| own.id != id).collect();
    all.sort_by_key(|own| (Reverse(own.position), &own.id));
    all
}

/// What needs nobody to be asked, or `None`.
pub fn known(kind: &str, field: &str, of: &Value) -> Option<Result<Value>> {
    let before = match (kind, field) {
        ("channel", "mention") => "#",
        ("user", "mention") => "@",
        ("role", "mention") => "@&",
        _ => return None,
    };
    Some(id(of.as_str().unwrap_or_default()).map(|own| format!("<{before}{own}>").into()))
}
