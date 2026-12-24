//! What the Bot Creator panel runs and keeps: bots for Discord, Telegram and Slack.
use std::sync::LazyLock;

use paper::{lang::Strings, strings};

pub mod bots;
pub mod commands;
pub mod platform;

pub static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));
