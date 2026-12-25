//! What the Bot Creator panel runs and keeps: bots for Discord, Telegram and Slack.
use std::sync::LazyLock;

use paper::{lang::Strings, strings};

pub mod bots;
pub mod commands;
pub mod discord;
pub mod life;
pub mod platform;
pub mod slack;
pub mod telegram;
pub mod uses;
pub mod web;

pub static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));
