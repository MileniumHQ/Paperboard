//! What Paperboard's programs say to each other. A program in any language can say it too: nothing
//! here may depend on Rust, only on JSON and PaperUI's names.
pub mod backups;
pub mod blocks;
mod change;
pub mod cloud;
mod component;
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
    use super::*;

    #[test]
    fn components_travel_with_paperui_names_and_props() {
        let button = PaperButton { variant: PaperButtonVariant::Text, on_click: Action::new("close"), children: nodes!["Close"], ..Default::default() };
        let sent = ViewMessage::Show { root: PaperFlex { gap: PaperSpacing::Onefourth, children: nodes![button], ..Default::default() }.into() };
        let text = serde_json::to_string(&sent).unwrap();
        assert!(text.contains(r#""PaperButton":{"#) && text.contains(r#""onClick":"close","children":[{"Text":"Close"}]"#), "{text}");
        assert_eq!(serde_json::from_str::<ViewMessage>(&text).unwrap(), sent);
    }

    #[test]
    fn what_a_component_leaves_out_has_paperui_defaults() {
        let node = serde_json::from_str::<Node>(r#"{"PaperButton":{"color":"from 2030","children":[{"Text":"Go"}]}}"#).unwrap();
        assert_eq!(node, PaperButton { children: nodes!["Go"], ..Default::default() }.into());
    }
}
