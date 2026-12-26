//! What the Bot Creators of all computers know of each other's, and ask of each other.
use std::fmt;

use botcreator::{
    commands::Command,
    life::{Counts, Place, Recent},
    platform::Platform,
};
use paper::everywhere;
use serde::{Deserialize, Serialize};

/// One computer's bots.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct State {
    /// The oldest first.
    pub bots: Vec<Shown>,
    /// Why they can't be read.
    pub unreadable: Option<String>,
}

impl everywhere::State for State {
    type Look = Look;
    type Seen = Seen;

    fn streams(&self) -> impl Iterator<Item = &str> {
        std::iter::empty()
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Standing {
    #[default]
    Offline,
    Connecting,
    Online,
}

/// A bot, as its card shows it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Shown {
    pub id: String,
    pub platform: Platform,
    pub name: String,
    /// It has one, and the name of it as a picture once that's here.
    pub has_picture: bool,
    pub picture: String,
    /// It has one that can't be had.
    pub picture_lost: bool,
    pub application_id: String,
    pub enabled: bool,
    pub has_token: bool,
    pub standing: Standing,
    /// Why it isn't online.
    pub trouble: Option<String>,
    /// How many servers or channels it's in.
    pub places: usize,
    pub commands: Vec<Command>,
    /// Why its platform doesn't have all of them.
    pub commands_trouble: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase")]
pub enum Look {
    Bot {
        bot: String,
    },
    Server {
        bot: String,
        server: String,
    },
    /// Those whose names begin with this. It's looked for again when the number is another one.
    Members {
        bot: String,
        server: String,
        name: String,
        time: u32,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase")]
pub enum Seen {
    Bot(Overview),
    Server(ServerPage),
    Members(Members),
    /// It isn't there, or can't be seen while the bot is offline.
    Nothing,
}

/// What a bot's pages show besides its card.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Overview {
    /// How others write its name.
    pub tag: String,
    /// In milliseconds since 1970, while it's online.
    pub since: Option<u64>,
    /// How many commands were used since then.
    pub used: u64,
    pub counts: Counts,
    /// The oldest first.
    pub recent: Vec<Recent>,
    pub places: Vec<Place>,
}

/// One of a Discord bot's servers.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ServerPage {
    pub place: Place,
    pub made: u64,
    pub channels: Vec<Channel>,
    pub roles: Vec<Role>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Channel {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub parent: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Role {
    pub id: String,
    pub name: String,
    pub color: u32,
    /// An integration has it, so nobody else gives it.
    pub managed: bool,
}

/// What a search for members came to so far.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Members {
    pub found: Option<Vec<Member>>,
    pub trouble: Option<String>,
}

/// Someone in a server.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Member {
    pub id: String,
    pub username: String,
    pub name: String,
    pub picture: String,
    pub joined: Option<u64>,
    pub is_bot: bool,
}

/// What a bot logs in with. It isn't written anywhere but in the vault.
#[derive(Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Token(pub String);

impl fmt::Debug for Token {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a token")
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "to", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Change {
    /// What's answered is a `Refusal` when the bot can't log in.
    Add {
        bot: String,
        platform: Platform,
        token: Token,
    },
    /// The same.
    ReplaceToken {
        bot: String,
        token: Token,
    },
    SetEnabled {
        bot: String,
        on: bool,
    },
    Restart {
        bot: String,
    },
    /// What's answered is a `Refusal` when its platform doesn't take its commands away, unless that's `anyway`.
    Delete {
        bot: String,
        anyway: bool,
    },
    /// Without an ID.
    AddCommand {
        bot: String,
        command: Command,
    },
    /// What's answered is a `Refusal` when it stays on its platform.
    RemoveCommand {
        bot: String,
        id: String,
    },
    Send {
        bot: String,
        channel: String,
        content: String,
    },
    ReadAgain,
}

/// Why someone who asked for something has to do more.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Refusal {
    pub refused: String,
}
