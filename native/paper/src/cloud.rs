//! What Settings and the command line say with a computer about Paperboard Cloud.
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::message::Words;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CloudWant {
    /// Links this computer and those paired with it, once someone approves that on Cloud's page.
    Link {
        /// Where Cloud is, and its pages: those that Paperboard was built with when empty.
        #[serde(default)]
        cloud: String,
        #[serde(default)]
        app: String,
        /// Whoever approves stays signed in here.
        stay: bool,
    },
    /// Doesn't wait for that anymore.
    StopLink,
    SignOut,
    /// Every computer of the group at once.
    Unlink,
    RemovePasskey {
        id: String,
    },
    /// Takes back what an AI app may do.
    RemoveApp {
        id: String,
    },
    /// Something of the account that's signed in here.
    Ask {
        ask: u32,
        method: String,
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        body: Option<Value>,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CloudNews {
    /// To Settings, at first and whenever something of it changes.
    State {
        cloud: Box<CloudHere>,
    },
    /// Where to approve the link, and the code that this shows.
    Page {
        address: String,
        code: String,
        until: u64,
    },
    /// With why the computers aren't linked, when only that didn't work.
    Linked {
        trouble: Option<Words>,
    },
    NotLinked {
        /// Whether that may just have taken too long.
        late: bool,
        why: Words,
    },
    /// The answer to `Unlink`. That holds whatever Cloud says to it, which is told once it's there.
    Unlinked,
    /// Something else that was wanted didn't work.
    Failed {
        why: Words,
    },
    Answer {
        ask: u32,
        body: Value,
    },
    NoAnswer {
        ask: u32,
        /// Cloud's own word for it, or nothing.
        code: String,
        why: Words,
    },
}

/// What a computer has of Cloud.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudHere {
    /// Cloud's pages. Without them this Paperboard has nothing of Cloud.
    pub app: String,
    /// Why it stays off.
    pub trouble: Option<Words>,
    pub signed_in: bool,
    /// The group's name there, once it's linked.
    pub mesh: Option<String>,
    /// Whether Cloud can be reached now.
    pub connected: bool,
    /// The passkeys that this computer trusts.
    pub passkeys: Vec<String>,
    pub apps: Vec<CloudApp>,
}

/// An AI app that may use this computer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudApp {
    pub id: String,
    pub name: String,
    pub until: u64,
}
