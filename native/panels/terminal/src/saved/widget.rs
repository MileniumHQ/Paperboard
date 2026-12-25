//! The widget of one saved command on Home.
use paper::{
    widget::{Shown, button, icon_button},
    *,
};
use serde::{Deserialize, Serialize};

use super::{
    Runs, Saved,
    run::{How, Run, Status},
};
use crate::WORDS;

pub const PINNED: &str = "pinned-command";
/// The option that says which.
pub const COMMAND: &str = "command";

#[derive(Serialize, Deserialize)]
pub enum Act {
    Run,
    Open,
}

pub struct Pinned {
    pub shown: Shown,
    /// Why the last press started nothing, which stands until there's another run than this one.
    pub refused: Option<(String, Option<Run>)>,
}

impl Pinned {
    pub fn draw(&self, list: &[Saved], runs: &Runs, now: u64) -> Node {
        let lang = &self.shown.lang;
        let say = |key: &str| WORDS.get(lang, &format!("widget.{key}"), &[]);
        let notice = |title: &str, hint, tone| {
            let open = button(say("open"), Action::new(Act::Open));
            let message = PaperWidgetMessage { title: say(title), hint, tone: Some(tone), children: nodes![open], ..Default::default() };
            PaperWidget { title: say("title"), icon: "terminal".into(), children: nodes![message], ..Default::default() }.into()
        };
        if let Some(why) = &runs.unreadable {
            return notice("unreadable", why.say(lang), PaperRole::Danger);
        }
        let Some(saved) = list.iter().find(|own| own.id == self.shown.option(COMMAND)) else {
            return notice("removed", say("removedDescription"), PaperRole::Warning);
        };
        let run = runs.of(&saved.id);
        let is_running = run.as_ref().is_some_and(|run| run.state == How::Running);
        let title = if is_running { say("running") } else { WORDS.get(lang, "common.runCommand", &[("command", &saved.command)]) };
        let start = PaperButton { disabled: is_running, ..icon_button("play_arrow", title, Action::new(Act::Run)) };
        let stat = match &self.refused {
            Some((why, from)) if *from == run => {
                PaperWidgetStat { value: say("notStarted"), caption: why.clone(), hint: why.clone(), tone: Some(PaperRole::Danger), ..Default::default() }
            }
            _ => {
                let Status { value, caption, detail, tone, .. } = Status::of(run.as_ref(), lang, now);
                PaperWidgetStat { value, caption, tone, hint: detail, ..Default::default() }
            }
        };
        PaperWidget { title: saved.label.clone(), icon: "terminal".into(), action: nodes![start], children: nodes![stat], ..Default::default() }.into()
    }
}
