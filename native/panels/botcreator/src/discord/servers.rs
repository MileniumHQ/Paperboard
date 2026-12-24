//! The servers that a Discord bot is in, as it was told of them.
use std::collections::HashMap;

use serde::Deserialize;
use serde_json::Value;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Channel {
    pub id: String,
    pub guild_id: String,
    pub name: Option<String>,
    #[serde(rename = "type")]
    pub kind: u8,
    pub parent_id: Option<String>,
    pub position: i64,
    pub topic: Option<String>,
}

impl Channel {
    pub fn kind(&self) -> &'static str {
        match self.kind {
            0 => "text",
            2 => "voice",
            4 => "category",
            5 => "announcement",
            13 => "stage",
            15 => "forum",
            16 => "media",
            _ => "other",
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Role {
    pub id: String,
    pub name: String,
    pub color: u32,
    pub position: i64,
    pub managed: bool,
}

/// Someone that it saw.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct User {
    pub username: String,
    pub global_name: Option<String>,
    pub avatar: Option<String>,
    pub bot: bool,
}

/// What's known of a member, to tell what's different later.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Member {
    pub roles: Vec<String>,
    pub nick: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct Server {
    pub name: String,
    pub icon: Option<String>,
    pub owner: String,
    pub members: u64,
    /// How far its members boost it, up to 3.
    pub boosts: u64,
    pub channels: HashMap<String, Channel>,
    pub roles: HashMap<String, Role>,
    /// Those it was told of, by user.
    pub known: HashMap<String, Member>,
    /// Which channel someone is in to talk.
    pub talking: HashMap<String, String>,
}

/// Those of a list that are what they should be, by their ID.
fn by_id<T: for<'a> Deserialize<'a>>(list: &Value) -> HashMap<String, T> {
    let own = list.as_array().into_iter().flatten();
    own.filter_map(|own| Some((own["id"].as_str()?.into(), T::deserialize(own).ok()?))).collect()
}

impl Server {
    /// Everything about it, as it's told when the bot connects or joins.
    pub fn read(all: &Value) -> Self {
        let mut own = Self { members: all["member_count"].as_u64().unwrap_or_default(), channels: by_id(&all["channels"]), ..Self::default() };
        own.update(all);
        // They're told of without it here
        let id = all["id"].as_str().unwrap_or_default();
        own.channels.values_mut().for_each(|own| own.guild_id = id.into());
        for member in all["members"].as_array().into_iter().flatten() {
            own.know(member);
        }
        for state in all["voice_states"].as_array().into_iter().flatten() {
            if let (Some(user), Some(channel)) = (state["user_id"].as_str(), state["channel_id"].as_str()) {
                own.talking.insert(user.into(), channel.into());
            }
        }
        own
    }

    /// What can change about the server itself.
    pub fn update(&mut self, all: &Value) {
        self.name = all["name"].as_str().unwrap_or_default().into();
        self.icon = all["icon"].as_str().map(Into::into);
        self.boosts = all["premium_tier"].as_u64().unwrap_or_default();
        self.owner = all["owner_id"].as_str().unwrap_or_default().into();
        self.roles = by_id(&all["roles"]);
    }

    /// Someone is like this now, and was like that before, if it's known.
    pub fn know(&mut self, member: &Value) -> Option<Member> {
        self.known.insert(member["user"]["id"].as_str()?.into(), Member::deserialize(member).ok()?)
    }
}
