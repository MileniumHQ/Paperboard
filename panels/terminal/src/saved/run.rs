//! One run of a saved command, and how that's said.
use std::fmt::Display;

use paper::PaperRole;
use serde::{Deserialize, Serialize};

use crate::WORDS;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum How {
    #[default]
    Running,
    Exited,
    TimedOut,
    Stopped,
    Failed,
}

/// Times are milliseconds since 1970.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub state: How,
    pub started_at: u64,
    #[serde(default)]
    pub ended_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
    /// Why it failed.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub error: String,
    /// The last lines that it printed.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub output: String,
}

/// How a last run reads.
pub struct Status {
    /// "Exit 0 · 2m ago".
    pub text: String,
    /// "Exit 0".
    pub value: String,
    /// "2m ago", or why it failed.
    pub caption: String,
    /// All of it in words.
    pub detail: String,
    pub tone: Option<PaperRole>,
}

fn ago(lang: &str, time: u64) -> String {
    let seconds = time / 1000;
    let (key, name, count) = match seconds {
        ..10 => ("justNow", "", 0),
        10..60 => ("secondsAgo", "seconds", seconds),
        60..3600 => ("minutesAgo", "minutes", seconds / 60),
        3600..86400 => ("hoursAgo", "hours", seconds / 3600),
        _ => ("daysAgo", "days", seconds / 86400),
    };
    WORDS.get(lang, &format!("runStatus.{key}"), &[(name, &count)])
}

impl Status {
    /// Nothing but an exit with code 0 counts as a success.
    pub fn of(run: Option<&Run>, lang: &str, now: u64) -> Self {
        let say = |key: &str| WORDS.get(lang, &format!("runStatus.{key}"), &[]);
        let Some(run) = run else {
            let text = say("notRunYet");
            return Self { value: text.clone(), text, caption: say("pressRun"), detail: say("notRunYetDetail"), tone: None };
        };
        let ago = ago(lang, now.saturating_sub(if run.state == How::Running { run.started_at } else { run.ended_at }));
        let code = run.exit_code.unwrap_or_default();
        let with = |key: &str| WORDS.get(lang, &format!("runStatus.{key}"), &[("ago", &ago), ("code", &code as &dyn Display)]);
        let of = |key: &str, tone| Self {
            text: with(&format!("{key}Line")),
            value: with(key),
            caption: ago.clone(),
            detail: if run.state == How::Failed { run.error.clone() } else { with(&format!("{key}Detail")) },
            tone: Some(tone),
        };
        match run.state {
            How::Running => Self { text: say("running"), value: say("running"), caption: with("startedCaption"), detail: with("startedDetail"), tone: None },
            How::Exited => of("exit", if code == 0 { PaperRole::Success } else { PaperRole::Danger }),
            How::TimedOut => of("timedOut", PaperRole::Warning),
            How::Stopped => of("stopped", PaperRole::Warning),
            How::Failed => Self { caption: run.error.clone(), ..of("failed", PaperRole::Danger) },
        }
    }
}

impl Run {
    /// What scripts compare, so it's the same in every language.
    pub fn result(&self) -> String {
        match self.state {
            How::Running => "Running".into(),
            How::Exited => format!("Exit {}", self.exit_code.unwrap_or_default()),
            How::TimedOut => "Timed out".into(),
            How::Stopped => "Stopped".into(),
            How::Failed => self.error.clone(),
        }
    }
}
