//! What the gateway says, as what's known of the servers and as the bot's events.
use std::sync::Arc;

use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    Discord, Resume,
    servers::{Channel, Role, Server},
    text,
};
use crate::life::{Identity, News, Place, Recent};

impl Discord {
    pub(super) fn hear(self: &Arc<Self>, what: &str, said: &Value) {
        let id = |key: &str| said[key].as_str().filter(|own| !own.is_empty());
        let (server, channel) = (id("guild_id"), id("channel_id"));
        let user = said["user"]["id"].as_str().or(id("user_id")).unwrap_or_default();
        let is_bot = self.note_user(said);
        let message = json!({ "id": id("message_id").or(id("id")), "channel": channel });
        let member = json!({ "user": user, "server": server });
        match what {
            "READY" => {
                {
                    let mut state = self.state();
                    state.application = text(&said["application"], "id");
                    state.user = text(&said["user"], "id");
                    state.resume = Some(Resume { session: text(said, "session_id"), address: text(said, "resume_gateway_url") });
                    // Each is told of next
                    state.servers.clear();
                    state.away = said["guilds"].as_array().into_iter().flatten().map(|own| text(own, "id")).collect();
                }
                self.is(&said["user"]);
                self.tells.happened("bot-ready", json!({ "bot": user }));
            }
            "RESUMED" => {
                let me = self.state().me.clone();
                self.tells.say(News::Online(me));
            }
            "USER_UPDATE" => self.is(said),
            "GUILD_CREATE" => {
                let id = text(said, "id");
                let is_new = {
                    let mut state = self.state();
                    for member in said["members"].as_array().into_iter().flatten() {
                        state.note(&member["user"]);
                    }
                    state.servers.insert(id.clone(), Server::read(said)).is_none() && !state.away.remove(&id)
                };
                self.places();
                if is_new {
                    self.tells.happened("bot-joined-server", json!({ "server": id, "name": said["name"] }));
                }
            }
            "GUILD_UPDATE" => {
                if let Some(own) = self.state().servers.get_mut(said["id"].as_str().unwrap_or_default()) {
                    own.update(said);
                }
                self.places();
            }
            // It comes back by itself
            "GUILD_DELETE" if said["unavailable"] == true => {
                let id = text(said, "id");
                let mut state = self.state();
                state.servers.remove(&id);
                state.away.insert(id);
            }
            "GUILD_DELETE" => {
                let id = text(said, "id");
                let was = self.state().servers.remove(&id);
                self.places();
                self.tells.happened("bot-left-server", json!({ "server": id, "name": was.map(|own| own.name) }));
            }
            "CHANNEL_CREATE" | "CHANNEL_UPDATE" | "CHANNEL_DELETE" => self.on_channel(what, said),
            "GUILD_ROLE_CREATE" | "GUILD_ROLE_UPDATE" => {
                let Ok(role) = Role::deserialize(&said["role"]) else { return };
                let (id, name) = (role.id.clone(), role.name.clone());
                self.server(server, |own| own.roles.insert(id.clone(), role));
                if what == "GUILD_ROLE_CREATE" {
                    self.places();
                    self.tells.happened("role-created", json!({ "role": id, "name": name, "server": server }));
                }
            }
            "GUILD_ROLE_DELETE" => {
                let role = text(said, "role_id");
                let was = self.server(server, |own| own.roles.remove(&role)).flatten().unwrap_or_default();
                self.places();
                self.tells.happened("role-deleted", json!({ "role": role, "name": was.name, "server": server }));
            }
            "GUILD_MEMBER_ADD" => {
                self.server(server, |own| {
                    own.members += 1;
                    own.know(said);
                });
                self.places();
                self.tells.happened("member-joined", json!({ "member": member, "user": user, "server": server }));
            }
            "GUILD_MEMBER_REMOVE" => {
                self.server(server, |own| {
                    own.members = own.members.saturating_sub(1);
                    own.known.remove(user);
                });
                self.places();
                self.tells.happened("member-left", json!({ "user": user, "server": server }));
            }
            "GUILD_MEMBER_UPDATE" => self.on_member(said, server, user),
            "GUILD_MEMBERS_CHUNK" => {
                let found: Vec<Value> = said["members"].as_array().cloned().unwrap_or_default();
                let mut state = self.state();
                for own in &found {
                    state.note(&own["user"]);
                    if let Some(server) = server.and_then(|id| state.servers.get_mut(id)) {
                        server.know(own);
                    }
                }
                if let Some(waits) = said["nonce"].as_str().and_then(|own| state.searches.remove(own)) {
                    // quiet: whoever searched doesn't wait for it anymore
                    let _ = waits.send(found);
                }
            }
            "GUILD_BAN_ADD" => {
                // Why is only known to those who look in the server's log
                self.tells.happened("member-banned", json!({ "user": user, "server": server, "reason": null }));
            }
            "GUILD_BAN_REMOVE" => self.tells.happened("member-unbanned", json!({ "user": user, "server": server })),
            "MESSAGE_CREATE" if !is_bot => {
                let author = &said["author"];
                self.tells.say(News::Heard(Recent {
                    content: text(said, "content"),
                    author: text(author, "username"),
                    author_id: text(author, "id"),
                    channel: text(said, "channel_id"),
                    server: server.map(Into::into),
                    id: text(said, "id"),
                }));
                self.on_message("message-received", said, &message, server);
            }
            // A link's preview arriving isn't an edit
            "MESSAGE_UPDATE" if !is_bot && !said["edited_timestamp"].is_null() => self.on_message("message-edited", said, &message, server),
            "MESSAGE_DELETE" => self.tells.happened("message-deleted", json!({ "message": message, "channel": channel, "server": server })),
            "MESSAGE_REACTION_ADD" | "MESSAGE_REACTION_REMOVE" if !is_bot => {
                let emoji = said["emoji"]["name"].as_str().or(said["emoji"]["id"].as_str());
                let event = if what == "MESSAGE_REACTION_ADD" { "reaction-added" } else { "reaction-removed" };
                self.tells.happened(event, json!({ "emoji": emoji, "user": user, "message": message, "channel": channel }));
            }
            "THREAD_CREATE" if said["newly_created"] == true => {
                let own = json!({ "thread": said["id"], "name": said["name"], "channel": said["parent_id"], "owner": said["owner_id"], "server": server });
                self.tells.happened("thread-created", own);
            }
            "VOICE_STATE_UPDATE" => {
                let was = self.server(server, |own| match channel {
                    Some(channel) => own.talking.insert(user.into(), channel.into()),
                    None => own.talking.remove(user),
                });
                let own = json!({ "member": member, "user": user, "channel": channel, "previous-channel": was.flatten(), "server": server });
                self.tells.happened("voice-changed", own);
            }
            "INTERACTION_CREATE" => self.on_interaction(said),
            _ => {}
        }
    }

    /// This user is the bot.
    fn is(&self, user: &Value) {
        let mut state = self.state();
        state.me = Identity { id: state.application.clone(), ..self.identity(user) };
        self.tells.say(News::Online(state.me.clone()));
    }

    /// Whoever this is about was seen. Whether it's a bot.
    fn note_user(&self, said: &Value) -> bool {
        let mut state = self.state();
        let user = [&said["author"], &said["user"], &said["member"]["user"]].into_iter().find(|own| own["id"].is_string());
        match user {
            Some(user) => state.note(user),
            None => said["user_id"].as_str().and_then(|id| id.parse().ok()).is_some_and(|id: u64| state.users.get(&id).is_some_and(|own| own.bot)),
        }
    }

    fn server<T>(&self, id: Option<&str>, change: impl FnOnce(&mut Server) -> T) -> Option<T> {
        self.state().servers.get_mut(id?).map(change)
    }

    /// The servers it's in, or how large they are, aren't what they were.
    fn places(&self) {
        let state = self.state();
        let each = state.servers.iter().map(|(id, own)| Place {
            id: id.clone(),
            name: own.name.clone(),
            icon: self.icon(id, own.icon.as_deref()),
            members: own.members,
            channels: own.channels.len(),
            roles: own.roles.len(),
        });
        let mut places: Vec<Place> = each.collect();
        drop(state);
        // The first that it joined stays first
        places.sort_by_key(|own| own.id.parse::<u64>().unwrap_or_default());
        self.tells.say(News::Places(places));
    }

    fn on_message(&self, event: &'static str, said: &Value, message: &Value, server: Option<&str>) {
        let own =
            json!({ "message": message, "content": text(said, "content"), "author": said["author"]["id"], "channel": message["channel"], "server": server });
        self.tells.happened(event, own);
    }

    fn on_channel(&self, what: &str, said: &Value) {
        let Ok(channel) = Channel::deserialize(said) else { return };
        // A direct message has no server
        let server = channel.guild_id.clone();
        if server.is_empty() {
            return;
        }
        let event = if what == "CHANNEL_CREATE" { "channel-created" } else { "channel-deleted" };
        let own = json!({ "channel": channel.id, "name": channel.name, "kind": channel.kind(), "server": server });
        self.server(Some(&server), |own| {
            own.channels.remove(&channel.id);
            if what != "CHANNEL_DELETE" {
                own.channels.insert(channel.id.clone(), channel);
            }
        });
        self.places();
        if what != "CHANNEL_UPDATE" {
            self.tells.happened(event, own);
        }
    }

    fn on_member(&self, said: &Value, server: Option<&str>, user: &str) {
        let changed = self.server(server, |own| {
            let was = own.know(said)?;
            Some((was, own.known.get(user)?.clone()))
        });
        // What it was isn't known the first time
        let Some(Some((was, now))) = changed else { return };
        let who = json!({ "member": { "user": user, "server": server }, "user": user, "server": server });
        let with = |key: &str, value: Value| {
            let mut own = who.clone();
            own[key] = value;
            own
        };
        let added: Vec<&String> = now.roles.iter().filter(|own| !was.roles.contains(own)).collect();
        let removed: Vec<&String> = was.roles.iter().filter(|own| !now.roles.contains(own)).collect();
        if !added.is_empty() || !removed.is_empty() {
            let mut own = with("added", json!(added));
            own["removed"] = json!(removed);
            self.tells.happened("member-roles-changed", own);
        }
        if was.nick != now.nick {
            let mut own = with("nickname", json!(now.nick));
            own["previous-nickname"] = json!(was.nick);
            self.tells.happened("nickname-changed", own);
        }
        added.into_iter().for_each(|role| self.tells.happened("role-added", with("role", json!(role))));
        removed.into_iter().for_each(|role| self.tells.happened("role-removed", with("role", json!(role))));
    }
}
