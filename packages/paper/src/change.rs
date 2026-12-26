//! What's different in a view, so that only that is sent.
use serde_json::Value;

use crate::{Node, ViewMessage};

/// The smallest part with everything that's different in it, and its place as a JSON pointer.
fn between<'a>(old: &Value, new: &'a Value) -> (String, &'a Value) {
    let (mut old, mut new, mut at) = (old, new, String::new());
    loop {
        let pairs: Vec<(String, &Value, &'a Value)> = match (old, new) {
            (Value::Object(own), Value::Object(others)) if own.keys().eq(others.keys()) => {
                own.iter().zip(others).map(|((key, own), (_, other))| (key.replace('~', "~0").replace('/', "~1"), own, other)).collect()
            }
            (Value::Array(own), Value::Array(others)) if own.len() == others.len() => {
                own.iter().zip(others).enumerate().map(|(place, (own, other))| (place.to_string(), own, other)).collect()
            }
            _ => return (at, new),
        };
        let mut differ = pairs.into_iter().filter(|(_, own, other)| own != other);
        let (Some((step, own, other)), None) = (differ.next(), differ.next()) else { return (at, new) };
        at = format!("{at}/{step}");
        (old, new) = (own, other);
    }
}

impl Node {
    /// What makes this one the new one.
    pub fn until(&self, new: &Self) -> ViewMessage {
        let value = |node| serde_json::to_value(node).expect("a view has nothing that JSON can't have");
        let (own, new_own) = (value(self), value(new));
        match between(&own, &new_own) {
            (at, _) if at.is_empty() => ViewMessage::Show { root: new.clone() },
            (at, to) => ViewMessage::Change { at, to: to.clone() },
        }
    }

    pub fn change(&mut self, at: &str, to: Value) -> Result<(), String> {
        let mut own = serde_json::to_value(&*self).map_err(|error| error.to_string())?;
        *own.pointer_mut(at).ok_or_else(|| format!("nothing is at {at}"))? = to;
        *self = serde_json::from_value(own).map_err(|error| error.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::*;

    fn page(typed: &str, disabled: bool, lines: &[&str]) -> Node {
        let field = PaperInput { value: typed.into(), ..Default::default() };
        let send = PaperButton { disabled, children: nodes!["Say"], ..Default::default() };
        let below = PaperFlex { children: nodes![field, send], ..Default::default() };
        let lines = lines.iter().map(|own| PaperText { children: (*own).into(), ..Default::default() }.into()).collect();
        PaperFlex { children: nodes![PaperFlex { children: lines, ..Default::default() }, below], ..Default::default() }.into()
    }

    #[test]
    fn only_what_is_different_is_sent_and_a_window_ends_up_with_all_of_it() {
        let old = page("", true, &["one"]);
        for (new, place) in [
            (page("h", true, &["one"]), "/PaperFlex/children/1/PaperFlex/children/0/PaperInput/value"),
            (page("h", false, &["one"]), "/PaperFlex/children/1/PaperFlex/children"),
            (page("", true, &["one", "two"]), "/PaperFlex/children/0/PaperFlex/children"),
        ] {
            let ViewMessage::Change { at, to } = old.until(&new) else { panic!("it's shown anew") };
            assert_eq!(at, place);
            let mut own = old.clone();
            own.change(&at, to).unwrap();
            assert_eq!(own, new);
        }
        let other = PaperText { children: "Gone".into(), ..Default::default() }.into();
        assert_eq!(old.until(&other), ViewMessage::Show { root: other });
    }
}
