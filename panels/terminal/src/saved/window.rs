//! The saved commands in a window: its menu, and the dialog they're kept in. They run on the computer in front.
use paper::{problem::Problem, *};

use super::{
    LONGEST_NAME, Saved,
    list::MOST,
    run::{How, Status},
};
use crate::{
    WORDS,
    window::{Act, Computer, Window},
};

/// What's known of them for all windows.
pub struct Shown<'a> {
    pub list: &'a [Saved],
    pub unreadable: Option<&'a Problem>,
    pub now: u64,
}

/// One that someone is writing.
#[derive(Default)]
pub struct Draft {
    pub name: String,
    pub command: String,
}

impl Window {
    fn status(&self, shown: &Shown, there: &Computer, saved: &Saved) -> (Status, bool) {
        let run = there.state.runs.get(&saved.id);
        let can_run = there.away.is_none() && run.is_none_or(|run| run.state != How::Running);
        (Status::of(run, &self.lang, shown.now), can_run)
    }

    /// `several` when they could run on another computer.
    pub fn saved_items(&self, shown: &Shown, there: &Computer, several: bool) -> Vec<Node> {
        let title = match several {
            true => WORDS.get(&self.lang, "savedCommands.runOn", &[("computer", &there.info.name)]),
            false => self.say("common.savedCommands"),
        };
        let mut children = nodes![PaperContextMenuHeader { children: title }];
        let note = |icon: &str, words: &str, description| {
            Node::from(PaperContextMenuItem { icon: icon.into(), disabled: true, description, children: self.say(words), ..Default::default() })
        };
        match shown.unreadable {
            Some(why) => children.push(note("error", "savedCommands.unreadable", why.say(&self.lang))),
            None if shown.list.is_empty() => children.push(note("bookmarks", "savedCommands.none", String::new())),
            None => children.extend(shown.list.iter().map(|saved| {
                let (status, can_run) = self.status(shown, there, saved);
                Node::from(PaperContextMenuItem {
                    icon: "play_arrow".into(),
                    description: saved.command.clone(),
                    keybind: status.value,
                    disabled: !can_run,
                    on_click: Action::new(Act::RunSaved(saved.id.clone())),
                    children: saved.label.clone(),
                    ..Default::default()
                })
            })),
        }
        children.push(self.item("edit", "savedCommands.manage", false, Act::ManageSaved));
        children
    }

    /// What's in the dialog, and what's under that.
    pub fn saved_dialog(&self, shown: &Shown, there: &Computer, several: bool, draft: &Draft) -> (Vec<Node>, Vec<Node>) {
        let intro = match several {
            true => WORDS.get(&self.lang, "savedCommands.introOn", &[("computer", &there.info.name)]),
            false => self.say("savedCommands.intro"),
        };
        let all: Node = match shown.unreadable {
            Some(why) => PaperError {
                title: self.say("savedCommands.readFailed"),
                error: why.say(&self.lang),
                action: self.say("common.tryAgain"),
                on_action: Action::new(Act::ReadSaved),
                ..Default::default()
            }
            .into(),
            None if shown.list.is_empty() => PaperEmptyState {
                icon: "bookmarks".into(),
                title: self.say("savedCommands.none"),
                description: self.say("savedCommands.noneDescription"),
                children: vec![],
            }
            .into(),
            None => {
                let children = shown.list.iter().map(|saved| self.saved_row(shown, there, saved).into()).collect();
                PaperList { key: "saved".into(), standalone: true, children, ..Default::default() }.into()
            }
        };
        let is_full = shown.list.len() >= MOST;
        let input = |key: &str, words: &str, value: &String, on_input: Act| PaperInput {
            key: key.into(),
            label: self.say(words),
            value: value.clone(),
            full_width: true,
            on_input: Action::new(on_input),
            ..Default::default()
        };
        let name =
            PaperInput { auto_focus: true, max_length: Some(LONGEST_NAME as u32), ..input("saved name", "savedCommands.name", &draft.name, Act::NameSaved) };
        let command = PaperInput { on_submit: Action::new(Act::KeepSaved), ..input("saved command", "savedCommands.command", &draft.command, Act::WriteSaved) };
        let save = PaperButton {
            variant: PaperButtonVariant::Primary,
            disabled: is_full || shown.unreadable.is_some() || draft.command.trim().is_empty(),
            on_click: Action::new(Act::KeepSaved),
            children: nodes![PaperIcon { symbol: "bookmark_add".into(), ..Default::default() }, self.say("common.save")],
            ..Default::default()
        };
        let row = PaperFlex {
            direction: FlexDirection::Row,
            align: Align::End,
            gap: PaperSpacing::Half,
            children: nodes![PaperFlex { grow: true, children: nodes![command], ..Default::default() }, save],
            ..Default::default()
        };
        let mut form = nodes![name, row];
        if is_full {
            let children = WORDS.get(&self.lang, "savedCommands.full", &[("max", &MOST)]);
            form.push(PaperText { preset: PaperTextPreset::Hint, children, ..Default::default() }.into());
        }
        (
            nodes![PaperText { children: intro, ..Default::default() }, all],
            nodes![PaperFlex { gap: PaperSpacing::Half, grow: true, children: form, ..Default::default() }],
        )
    }

    fn saved_row(&self, shown: &Shown, there: &Computer, saved: &Saved) -> PaperListItem {
        let (status, can_run) = self.status(shown, there, saved);
        let line = |children, color| PaperText { size: Some(1), color: Some(color), children, ..Default::default() };
        let code = |children, color| PaperText { family: TextFamily::Code, ..line(children, color) };
        let mut about = Vec::new();
        // One without a name is called what it runs, which is said once
        if saved.label != saved.command {
            about.push(PaperText { truncate: true, ..code(saved.command.clone(), PaperColor::Text) }.into());
        }
        let tone = match status.tone {
            Some(PaperRole::Success) => PaperColor::Success,
            Some(PaperRole::Danger) => PaperColor::Danger,
            Some(_) => PaperColor::Warning,
            None => PaperColor::TextSubtle,
        };
        about.push(line(status.text, tone).into());
        let run = there.state.runs.get(&saved.id);
        let output = run.map_or("", |run| &run.output).lines().map(|own| styled::Styled::read(own).text);
        about.extend(output.map(|own| PaperText { break_word: true, ..code(own, PaperColor::TextSubtle) }.into()));
        let action = |icon: &str, title, variant, disabled, act| PaperButton {
            size: ControlSize::Small,
            icon: true,
            title,
            variant,
            disabled,
            on_click: Action::new(act),
            children: nodes![PaperIcon { symbol: icon.into(), ..Default::default() }],
            ..Default::default()
        };
        let about_it = |key: &str, name: &String| WORDS.get(&self.lang, key, &[("command", name)]);
        let (run, remove) = (Act::RunSaved(saved.id.clone()), Act::RemoveSaved(saved.id.clone()));
        PaperListItem {
            value: saved.id.clone(),
            icon: "terminal".into(),
            about,
            children: saved.label.clone(),
            actions: nodes![
                action("play_arrow", about_it("common.runCommand", &saved.command), PaperButtonVariant::default(), !can_run, run),
                action("delete", about_it("savedCommands.remove", &saved.label), PaperButtonVariant::Text, false, remove),
            ],
            ..Default::default()
        }
    }
}
