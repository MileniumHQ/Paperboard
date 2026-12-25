//! What windows say of files, the same in every panel.
use paper::{Action, Crumb, ModalSize, Node, PaperButton, PaperButtonVariant, PaperModal, PaperText, PaperTextPreset, nodes};

use crate::{Taken, WORDS, short, split};

/// "photo.jpg", in quotes.
pub fn named(lang: &str, name: &str) -> String {
    WORDS.get(lang, "named", &[("name", &name)])
}

pub fn items(lang: &str, count: usize) -> String {
    WORDS.get(lang, "items", &[("count", &count)])
}

/// The name of one, or how many they are.
pub fn what(lang: &str, paths: &[String]) -> String {
    if let [path] = paths { named(lang, &short(split(path).1)) } else { items(lang, paths.len()) }
}

/// The way to a folder from the top, which is called `top`.
pub fn crumbs(top: String, folder: &str) -> Vec<Crumb> {
    let ends = folder.match_indices('/').map(|(end, _)| &folder[..end]).chain([folder]).filter(|path| !path.is_empty());
    let steps = ends.map(|path| Crumb { value: path.into(), label: split(path).1.into() });
    [Crumb { value: String::new(), label: top }].into_iter().chain(steps).collect()
}

/// Asks what to do with these names that are taken where something goes.
pub fn taken_dialog(lang: &str, names: &[String], close: Action, answer: impl Fn(Taken) -> Action) -> Node {
    let say = |key: &str| WORDS.get(lang, key, &[("count", &names.len())]);
    let button =
        |key: &str, variant, on_click| PaperButton { key: key.into(), variant, on_click, children: nodes![say(&format!("taken.{key}"))], ..Default::default() };
    PaperModal {
        key: "taken".into(),
        title: if let [name] = names { WORDS.get(lang, "taken.titleNamed", &[("name", &short(name))]) } else { say("taken.title") },
        size: ModalSize::Small,
        on_close: close.clone(),
        children: nodes![PaperText { preset: PaperTextPreset::Body, children: say("taken.body"), ..Default::default() }],
        footer: nodes![
            button("cancel", PaperButtonVariant::Text, close),
            button("replace", PaperButtonVariant::Danger, answer(Taken::Replace)),
            PaperButton { auto_focus: true, ..button("keepBoth", PaperButtonVariant::Primary, answer(Taken::Both)) }
        ],
        ..Default::default()
    }
    .into()
}
