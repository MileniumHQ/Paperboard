//! What Paperboard's programs say to each other. A program in any language can say it too: nothing
//! here may depend on Rust, only on JSON and PaperUI's names.
pub mod backups;
pub mod blocks;
mod change;
pub mod cloud;
mod component;
pub mod console;
pub mod everywhere;
pub mod files;
mod frame;
pub mod history;
pub mod images;
pub mod keep;
pub mod lang;
pub mod link;
pub mod local;
mod message;
mod mistakes;
mod names;
pub mod panel;
pub mod place;
pub mod problem;
pub mod store;
pub mod styled;
pub mod widget;

pub use component::*;
pub use frame::*;
pub use message::*;
pub use mistakes::*;
pub use names::*;

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    #[test]
    fn components_travel_with_paperui_names_and_props() {
        let button = PaperButton { variant: PaperButtonVariant::Text, on_click: Action::new("close"), children: nodes!["Close"], ..Default::default() };
        let sent = ViewMessage::Show { root: PaperFlex { gap: PaperSpacing::Onefourth, children: nodes![button], ..Default::default() }.into() };
        let text = serde_json::to_string(&sent).unwrap();
        assert!(text.contains(r#""PaperButton":{"#) && text.contains(r#""onClick":"close","children":[{"Text":"Close"}]"#), "{text}");
        assert_eq!(serde_json::from_str::<ViewMessage>(&text).unwrap(), sent);
    }

    /// The page in a browser fills those in by itself.
    #[test]
    fn the_page_has_the_same_defaults() {
        let written = std::fs::read_to_string("../../apps/web/src/defaults.ts").unwrap().replace("\r\n", "\n");
        let part = |start: &str| -> Value { serde_json::from_str(written.split_once(start).unwrap().1.split_once(";\n").unwrap().0).unwrap() };
        let defaults = part("DEFAULTS: Record<string, Record<string, unknown>> = ");
        let mut count = 0;
        for (name, props) in defaults.as_object().unwrap() {
            let Ok(node) = serde_json::from_value::<Node>(json!({ name: {} })) else { continue };
            let there = serde_json::from_value::<Node>(json!({ name: props })).unwrap();
            let has = |own: &Value| own.as_object().unwrap().keys().cloned().collect::<Vec<_>>();
            let whole = &serde_json::to_value(&node).unwrap()[name];
            assert!(there == node && has(whole) == has(props), "{name} has changed: run `bun scripts/dev/panel-types.ts`");
            count += 1;
        }
        assert!(count > 70, "{count}");
    }

    #[test]
    fn what_a_component_leaves_out_has_paperui_defaults() {
        let node = serde_json::from_str::<Node>(r#"{"PaperButton":{"color":"from 2030","children":[{"Text":"Go"}]}}"#).unwrap();
        assert_eq!(node, PaperButton { children: nodes!["Go"], ..Default::default() }.into());
    }
}
