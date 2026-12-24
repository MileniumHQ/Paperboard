//! A text that's written in where it's shown.
use std::time::Duration;

use futures_channel::oneshot;
use gpui::*;
use paper::{
    Action, Align, ControlSize, ModalSize, Node, PaperButton, PaperButtonVariant, PaperFlex, PaperIcon, PaperModal, PaperQuote, PaperRole, PaperSpacing,
    PaperText, nodes,
};
use serde::{Deserialize, Serialize};

use super::{Does, Preview, Shown};
use crate::input::{Input, Typed};

/// A file that something writes to all the time is read no more often than this.
const AGAIN: Duration = Duration::from_secs(1);

/// Where someone goes from a file.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub enum Leave {
    Close,
    /// To one before or after it.
    Step(isize),
}

pub struct Writing {
    pub input: Entity<Input>,
    /// What's in the file, as far as that's known, and what that says.
    was: Vec<u8>,
    text: String,
    /// It begins with what some programs of Windows put there.
    marked: bool,
    /// Its lines end as on Windows.
    returns: bool,
    /// Someone else changed it since.
    pub changed: bool,
    /// Its buttons are for one with changes.
    dirty: bool,
    saving: bool,
    /// Where someone goes once it's saved.
    then: Option<Leave>,
    /// It's read again, or was just now.
    checking: Option<Task<()>>,
    /// It's different from what's read now.
    again: bool,
    _hears: Subscription,
}

/// What a file says, if it's one that can be written in, and whether it's marked and has the returns of Windows.
fn read(file: &[u8]) -> Option<(String, bool, bool)> {
    let text = str::from_utf8(file).ok().filter(|text| !text.contains('\0'))?;
    let (marked, text) = text.strip_prefix('\u{feff}').map_or((false, text), |text| (true, text));
    Some((text.replace("\r\n", "\n"), marked, text.contains("\r\n")))
}

impl Writing {
    fn is_dirty(&self, cx: &App) -> bool {
        self.input.read(cx).text != self.text
    }

    fn bytes(&self, text: &str) -> Vec<u8> {
        let text = if self.returns { text.replace('\n', "\r\n") } else { text.into() };
        if self.marked { format!("\u{feff}{text}") } else { text }.into_bytes()
    }

    /// This is in the file now.
    fn has(&mut self, file: Vec<u8>) -> bool {
        let Some((text, marked, returns)) = read(&file) else { return false };
        (self.was, self.text, self.marked, self.returns, self.changed) = (file, text, marked, returns, false);
        true
    }
}

impl Preview {
    /// Shows a file to be written in. False when it isn't text.
    pub(super) fn write_in(&mut self, file: Vec<u8>, cx: &mut Context<Self>) -> bool {
        let Some((text, marked, returns)) = read(&file) else { return false };
        let name = self.row.name().to_string();
        let input = cx.new(|cx| Input::code(&name, text.clone(), cx));
        let hears = cx.subscribe(&input, |own, _, typed, cx| {
            if matches!(typed, Typed::Changed) {
                own.settle_tools(cx);
            }
        });
        self.shown = Shown::Writing(Writing {
            input,
            was: file,
            text,
            marked,
            returns,
            changed: false,
            dirty: false,
            saving: false,
            then: None,
            checking: None,
            again: false,
            _hears: hears,
        });
        self.set_tools(cx);
        cx.notify();
        true
    }

    /// Its button to save.
    pub(super) fn save_tool(&self, cx: &App) -> Option<Node> {
        let Shown::Writing(own) = &self.shown else { return None };
        let button = PaperButton {
            size: ControlSize::Small,
            variant: PaperButtonVariant::Primary,
            disabled: own.saving || !own.is_dirty(cx),
            on_click: Action::new(Does::Save),
            children: nodes![PaperIcon { symbol: "save".into(), ..Default::default() }, self.say("save")],
            ..Default::default()
        };
        Some(button.into())
    }

    fn settle_tools(&mut self, cx: &mut Context<Self>) {
        let Shown::Writing(own) = &mut self.shown else { return };
        let dirty = own.is_dirty(cx);
        if std::mem::replace(&mut own.dirty, dirty) != dirty {
            self.set_tools(cx);
        }
    }

    pub fn save(&mut self, then: Option<Leave>, cx: &mut Context<Self>) {
        let Shown::Writing(own) = &mut self.shown else { return };
        own.then = then.or(own.then.take());
        if own.saving || !own.is_dirty(cx) {
            return;
        }
        own.saving = true;
        let text = own.input.read(cx).text.clone();
        let (now, was) = (own.bytes(&text), own.was.clone());
        let (done, went) = oneshot::channel();
        let (owner, of, sent) = (self.owner.clone(), self.of.clone(), now.clone());
        // Later, as it can be the owner who asks for it. quiet: the files aren't in view anymore
        cx.defer(move |cx| drop(owner.update(cx, |own, cx| own.save(of, sent, was, done, cx))));
        self.saving = cx.spawn(async move |own, cx| {
            // Nobody says anything once the panel is gone
            let saved = went.await.unwrap_or(false);
            // quiet: it was closed
            let _ = own.update(cx, |own, cx| {
                let Shown::Writing(writing) = &mut own.shown else { return };
                writing.saving = false;
                let then = writing.then.take().filter(|_| saved);
                if saved {
                    writing.has(now);
                }
                writing.dirty = writing.is_dirty(cx);
                if let Some(then) = then {
                    own.go(then, cx);
                }
                own.set_tools(cx);
                cx.notify();
            });
        });
        self.set_tools(cx);
    }

    /// Whether it may be left now. If there are changes, that's asked first.
    pub fn may_leave(&mut self, to: Leave, cx: &mut Context<Self>) -> bool {
        let Shown::Writing(own) = &mut self.shown else { return true };
        if !own.is_dirty(cx) {
            return true;
        }
        if own.saving {
            own.then = Some(to);
            return false;
        }
        self.ask = true;
        let name: &dyn std::fmt::Display = &self.row.name();
        let button = |words: &str, does| PaperButton { on_click: Action::new(does), children: nodes![self.say(words)], ..Default::default() };
        let modal = PaperModal {
            key: "unsaved".into(),
            title: self.say("unsaved"),
            icon: "save".into(),
            size: ModalSize::Small,
            on_close: Action::new(Does::Stay),
            children: nodes![PaperText { children: self.say_of("willBeLost", &[("name", name)]), ..Default::default() }],
            footer: nodes![
                PaperButton { variant: PaperButtonVariant::Danger, ..button("dontSave", Does::Leave(to)) },
                PaperButton { variant: PaperButtonVariant::Primary, ..button("save", Does::SaveAnd(to)) },
            ],
            ..Default::default()
        };
        self.asking.update(cx, |own, cx| own.show(modal.into(), cx));
        cx.notify();
        false
    }

    /// Whatever someone answered, nothing is asked anymore.
    pub fn answered(&mut self, cx: &mut Context<Self>) {
        (self.ask, self.answered) = (false, true);
        cx.notify();
    }

    /// Where the keyboard goes to.
    pub fn keyboard(&self, cx: &App) -> FocusHandle {
        if let Shown::Writing(own) = &self.shown { own.input.focus_handle(cx) } else { self.focus.clone() }
    }

    fn go(&self, to: Leave, cx: &mut Context<Self>) {
        let owner = self.owner.clone();
        // quiet: the files aren't in view anymore
        cx.defer(move |cx| drop(owner.update(cx, |own, cx| own.leave_preview(to, cx))));
    }

    /// The list says something else of the file.
    pub fn renew(&mut self, cx: &mut Context<Self>) {
        let Shown::Writing(own) = &mut self.shown else { return };
        if own.checking.is_some() {
            own.again = true;
            return;
        }
        let got = self.fetches.whole(self.file.clone(), None, cx);
        own.checking = Some(cx.spawn(async move |own, cx| {
            // quiet: saving it says what's wrong
            if let Ok(file) = got.await {
                // quiet: it was closed
                let _ = own.update(cx, |own, cx| own.is_now(file, cx));
            }
            cx.background_executor().timer(AGAIN).await;
            // quiet: the same
            let _ = own.update(cx, |own, cx| {
                let Shown::Writing(writing) = &mut own.shown else { return };
                writing.checking = None;
                if std::mem::take(&mut writing.again) {
                    own.renew(cx);
                }
            });
        }));
    }

    fn is_now(&mut self, file: Vec<u8>, cx: &mut Context<Self>) {
        let Shown::Writing(own) = &mut self.shown else { return };
        if own.saving || own.was == file {
            return;
        }
        let dirty = own.is_dirty(cx);
        // Something that isn't text anymore can only be replaced
        let known = own.has(file.clone());
        let now = own.text.clone();
        if !known || dirty && own.is_dirty(cx) {
            (own.was, own.changed) = (file, true);
            let button = PaperButton {
                size: ControlSize::Small,
                variant: PaperButtonVariant::Warning,
                on_click: Action::new(Does::Again),
                children: nodes![PaperIcon { symbol: "refresh".into(), ..Default::default() }, self.say("loadAgain")],
                ..Default::default()
            };
            let children = nodes![PaperFlex {
                gap: PaperSpacing::Half,
                align: Align::Start,
                children: nodes![PaperText { children: self.say("changed"), ..Default::default() }, button],
                ..Default::default()
            }];
            let note = PaperQuote { variant: Some(PaperRole::Warning), children, ..Default::default() };
            self.note.update(cx, |own, cx| own.show(note.into(), cx));
        } else if !dirty {
            own.input.update(cx, |own, cx| own.renew(now, cx));
        }
        self.settle_tools(cx);
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use core::prelude::rust_2021::test;

    use super::*;

    #[test]
    fn only_text_is_written_in() {
        assert_eq!(read("\u{feff}a: ü\r\nb\r\n".as_bytes()), Some(("a: ü\nb\n".into(), true, true)));
        assert_eq!(read(b""), Some((String::new(), false, false)));
        assert_eq!((read(b"a\0b"), read(b"\xff\xfe")), (None, None));
    }
}
