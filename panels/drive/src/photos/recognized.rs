//! What a window shows of recognizing photos: how far it is on every computer, turning it on and off, and the
//! people and pets that were found.
use paper::*;

use super::{
    Which,
    made::{Collection, Section},
    people::{Someone, others},
};
use crate::{
    WORDS,
    recognize::{SIZE, State, Step},
    window::{Act, Computer, Dialog, Menu, Window, quiet, row},
};

/// How far the computers are with it.
#[derive(Default)]
pub(super) struct Recognizing {
    pub on: bool,
    /// How far they are and in words, until each is done.
    pub progress: Option<(f32, String)>,
    /// Why it stopped.
    pub failed: Vec<String>,
}

/// What was last chosen on any computer. It counts on all of them.
pub fn setting(computers: &[Computer]) -> &State {
    let here = computers.iter().filter(|own| own.away.is_none()).map(|own| &own.state.recognition);
    here.max_by_key(|own| own.changed).unwrap_or(&computers[0].state.recognition)
}

pub(super) fn failure(lang: &str, computer: &Computer, why: &str) -> String {
    WORDS.get(lang, "common.computerFailed", &[("computer", &computer.info.name), ("error", &why)])
}

impl Recognizing {
    pub fn of(computers: &[Computer], lang: &str) -> Self {
        if !setting(computers).on {
            return Self::default();
        }
        let each = || computers.iter().filter(|own| own.away.is_none()).map(|own| (own, &own.state.recognition));
        let sum = |steps: &[Step]| each().filter(|own| steps.contains(&own.1.step)).fold((0, 0), |all, (_, own)| (all.0 + own.done, all.1 + own.total));
        let percent = |(done, total): (u64, u64)| (done * 100 / total.max(1)) as f32;
        let (coming, looked) = (sum(&[Step::Downloading]), sum(&[Step::Looking, Step::Ready]));
        let progress = if coming.1 > 0 {
            Some((percent(coming), WORDS.get(lang, "recognize.downloading", &[("percent", &percent(coming))])))
        } else if each().any(|own| own.1.step == Step::Looking) {
            let done = lang::grouped(lang, looked.0);
            Some((percent(looked), WORDS.get(lang, "recognize.looking", &[("done", &done), ("count", &looked.1)])))
        } else {
            None
        };
        let failed = each().filter(|own| own.1.step == Step::Failed).map(|(own, state)| failure(lang, own, state.error.as_deref().unwrap_or_default()));
        Self { on: true, progress, failed: failed.collect() }
    }
}

impl Window {
    /// What recognizing does, before it's on.
    pub(super) fn offer(&self) -> Node {
        let note = WORDS.get(&self.lang, "recognize.offerNote", &[("size", &lang::size(&self.lang, SIZE))]);
        let on = PaperButton { size: ControlSize::Small, ..self.button("turn on", PaperButtonVariant::Primary, "recognize.turnOn", Act::Recognize(true)) };
        let children = nodes![PaperText { preset: PaperTextPreset::Body, children: note, ..Default::default() }, on];
        let children = nodes![PaperFlex { align: Align::Start, gap: PaperSpacing::Threefourths, children, ..Default::default() }];
        PaperQuote { icon: "familiar_face_and_zone".into(), title: self.say("recognize.offer"), children, ..Default::default() }.into()
    }

    /// Why some photos aren't looked at, and these reasons too.
    pub(super) fn recognition_failed(&self, more: &[String]) -> Option<Node> {
        let failed = &self.photos.recognizing.failed;
        let line = |why: &String| Node::from(PaperText { preset: PaperTextPreset::Body, children: why.clone(), ..Default::default() });
        let mut children: Vec<_> = failed.iter().chain(more).map(line).collect();
        if children.is_empty() {
            return None;
        }
        if !failed.is_empty() {
            let again = self.button("again", PaperButtonVariant::default(), "common.tryAgain", Act::LookAgain);
            children.push(PaperButton { size: ControlSize::Small, ..again }.into());
        }
        let children = nodes![PaperFlex { align: Align::Start, gap: PaperSpacing::Half, children, ..Default::default() }];
        let title = self.say("recognize.failed");
        Some(PaperQuote { variant: Some(PaperRole::Warning), icon: "cloud_off".into(), title, children, ..Default::default() }.into())
    }

    /// The people and pets on the page of collections. There's something to say until everything is done.
    pub(super) fn people(&self, most: usize) -> Vec<Node> {
        let recognizing = &self.photos.recognizing;
        if !recognizing.on {
            return vec![self.offer()];
        }
        let mut children: Vec<_> = self.recognition_failed(&[]).into_iter().collect();
        let faces: Vec<_> = self.photos.all(Section::People).take(most).map(|own| self.person_card(own)).collect();
        if !faces.is_empty() {
            let gap = Some(PaperSpacing::Sixfourths);
            children.push(PaperGrid { key: "faces".into(), min: Some(PaperSize::FieldSmall), across: true, gap, children: faces, ..Default::default() }.into());
        }
        if let Some((percent, words)) = &recognizing.progress {
            let children_ = nodes![quiet(words.clone()), PaperProgress { value: Some(*percent), ..Default::default() }];
            children.push(PaperFlex { key: "progress".into(), gap: PaperSpacing::Half, children: children_, ..Default::default() }.into());
        }
        children
    }

    pub(super) fn person_card(&self, own: &Collection) -> Node {
        let who = self.photos.someone(&own.which);
        PaperMediaCard {
            key: super::shown::json(&own.which),
            round: true,
            tiles: own.covers.clone(),
            symbol: own.icon.into(),
            title: own.name.clone(),
            banner_alt: who.map(|who| who.called(&self.lang)).unwrap_or_default(),
            subtitle: WORDS.get(&self.lang, "photos.count", &[("count", &own.count)]),
            on_click: Action::new(Act::Photos(own.which.clone())),
            on_context_menu: Action::new(Act::Menu(Menu::Person(own.which.clone(), false))),
            ..Default::default()
        }
        .into()
    }

    /// What's under the name of someone in their menu.
    pub fn person_menu(&self, who: &Someone) -> Vec<Node> {
        let (which, is_named) = (who.which(), !who.name().is_empty());
        let mut items = nodes![self.item("edit", if is_named { "files.rename" } else { "people.addName" }, "", Act::AskWho(which.clone()))];
        if is_named {
            items.push(self.item("label_off", "people.unname", "", Act::Unname(which.clone())).into());
        }
        items.push(self.item("visibility_off", "people.hide", "", Act::Hide(which, true)).into());
        items
    }

    pub fn recognition_menu(&self) -> Vec<Node> {
        let hidden = self.photos.people.iter().any(Someone::is_hidden).then(|| self.item("visibility_off", "people.hiddenItem", "", Act::AskHidden));
        let off = self.item("no_photography", "recognize.turnOff", "", Act::AskTurnOff);
        hidden.into_iter().chain([off]).map(Node::from).collect()
    }

    fn person_row(&self, who: &Someone) -> PaperListItem {
        let face = PaperAvatar { tile: who.cover.clone(), fallback_icon: who.icon().into(), size: AvatarSize::Medium, ..Default::default() };
        PaperListItem {
            value: super::shown::json(&who.which()),
            front: nodes![face],
            description: WORDS.get(&self.lang, "photos.count", &[("count", &who.count)]),
            children: who.called(&self.lang),
            ..Default::default()
        }
    }

    /// Who someone is: a new name, or someone who has one already, which makes the two the same.
    pub fn who_dialog(&self, which: &Which, name: &str) -> Option<Node> {
        let who = self.photos.someone(which)?;
        let title = match (who.name(), who.icon()) {
            ("", "person") => "people.nameTitle",
            ("", _) => "people.namePetTitle",
            _ => "people.renameTitle",
        };
        let field = PaperInput {
            key: "name".into(),
            placeholder: self.say("people.name"),
            value: name.into(),
            full_width: true,
            auto_focus: true,
            on_input: Action::new(Act::WhoName),
            on_submit: Action::new(Act::SaveWho),
            ..Default::default()
        };
        let save = PaperButton { disabled: name.trim().is_empty(), ..self.button("save", PaperButtonVariant::Primary, "people.save", Act::SaveWho) };
        let mut children = nodes![row(PaperSpacing::Half, nodes![field, save])];
        let same = |own: &Someone| Node::from(PaperListItem { on_click: Action::new(Act::SameAs(own.which())), ..self.person_row(own) });
        let rows: Vec<_> = others(&self.photos.people, who, name.trim()).into_iter().map(same).collect();
        if !rows.is_empty() {
            children.push(PaperList { key: "others".into(), standalone: true, full_width: true, children: rows, ..Default::default() }.into());
        }
        let children = nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }];
        let on_close = Action::new(Act::CloseDialog);
        Some(PaperModal { key: "who".into(), title: self.say(title), size: ModalSize::Small, on_close, children, ..Default::default() }.into())
    }

    pub fn hidden_dialog(&self) -> Option<Node> {
        let shown = |own: &Someone| {
            let show = self.button("show", PaperButtonVariant::default(), "people.show", Act::Hide(own.which(), false));
            Node::from(PaperListItem { actions: nodes![PaperButton { size: ControlSize::Small, ..show }], ..self.person_row(own) })
        };
        let rows: Vec<_> = self.photos.people.iter().filter(|own| own.is_hidden()).map(shown).collect();
        if rows.is_empty() {
            return None;
        }
        let children = nodes![PaperList { standalone: true, full_width: true, children: rows, ..Default::default() }];
        let (title, on_close) = (self.say("people.hiddenTitle"), Action::new(Act::CloseDialog));
        Some(PaperModal { key: "hidden".into(), title, size: ModalSize::Small, on_close, children, ..Default::default() }.into())
    }

    /// Whether a dialog has nothing to ask about anymore, as whoever it's about is gone, or none are hidden.
    pub fn drop_empty_dialogs(&mut self) {
        let photos = &self.photos;
        self.dialogs.retain(|own| match own {
            Dialog::Who { which, .. } => photos.someone(which).is_some(),
            Dialog::Hidden => photos.people.iter().any(Someone::is_hidden),
            _ => true,
        });
    }
}
