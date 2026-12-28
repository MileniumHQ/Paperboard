//! What an agent makes a panel with (`mcp`): the guide, a small panel to begin from, and what a panel's page shows.
use std::{fmt::Write as _, fs, path::Path};

use anyhow::{Context, Result, ensure};
use paper::Node;
use serde_json::{Map, Value, json};

/// A page of PaperDocs, so that people and agents read the same.
pub const GUIDE: &str = include_str!("../../paperdocs/src/docs/developers/start/own-panel.md");

const STARTER: [(&str, &str); 5] = [
    ("manifest.json", include_str!("../starter/manifest.json")),
    ("panel.ts", include_str!("../starter/panel.ts")),
    ("paperboard.ts", include_str!("../starter/paperboard.ts")),
    ("components.ts", include_str!("../starter/components.ts")),
    ("tsconfig.json", include_str!("../starter/tsconfig.json")),
];

/// Writes a panel that works into a folder that has nothing yet.
pub fn start(folder: &Path, id: &str, name: &str, description: &str) -> Result<String> {
    ensure!(folder.is_absolute(), "{} isn't a full path.", folder.display());
    fs::create_dir_all(folder).with_context(|| format!("{} can't be made", folder.display()))?;
    ensure!(fs::read_dir(folder)?.next().is_none(), "{} isn't empty. Give a new folder.", folder.display());
    // As it stands between quotes, in JSON and in TypeScript
    let quoted = |text: &str| {
        let text = json!(text).to_string();
        text[1..text.len() - 1].to_string()
    };
    for (file, text) in STARTER {
        let text = text.replace("{{id}}", &quoted(id)).replace("{{name}}", &quoted(name)).replace("{{description}}", &quoted(description));
        fs::write(folder.join(file), text)?;
    }
    let files: Vec<_> = STARTER.iter().map(|(file, _)| *file).collect();
    Ok(format!("{} has {}. It's a panel that works: make panel.ts yours, then build and import it as panel_guide says.", folder.display(), files.join(", ")))
}

/// What a page shows, for someone who can't see it, and what's wrong with it.
pub fn told(root: &Value) -> String {
    let (mut out, mut wrong) = (String::new(), Vec::new());
    walk(root, 0, &mut out, &mut wrong);
    if wrong.is_empty() {
        return format!("Its page shows:\n{out}");
    }
    wrong.dedup();
    format!("These are wrong in its page, so they're left out or keep it from being drawn:\n- {}\n\nIts page shows:\n{out}", wrong.join("\n- "))
}

fn walk(node: &Value, depth: usize, out: &mut String, wrong: &mut Vec<String>) {
    let only = node.as_object().filter(|own| own.len() == 1).and_then(|own| own.iter().next());
    let Some((name, props)) = only else { return wrong.push(format!("{node} isn't a component")) };
    let space = "  ".repeat(depth);
    if let ("Text", Value::String(text)) = (name.as_str(), props) {
        _ = writeln!(out, "{space}{text:?}");
        return;
    }
    let Some(props) = props.as_object() else { return wrong.push(format!("{name} has no props")) };
    let read = |props: Map<String, Value>| serde_json::from_value::<Node>(json!({ name: props })).and_then(serde_json::to_value);
    if read(Map::new()).is_err() {
        return wrong.push(format!("there's no component {name}"));
    }
    let (mut words, mut inside) = (Vec::new(), Vec::new());
    for (prop, value) in props {
        let with = |value: Value| read([(prop.clone(), value)].into_iter().collect()).map(|mut own| own[name.as_str()].get_mut(prop).map(Value::take));
        let text = json!([{ "Text": "" }]);
        // What's in one that holds components is looked at by itself, for a mistake to be said where it is
        // A handler can hold anything
        let is_handler = prop.strip_prefix("on").is_some_and(|rest| rest.starts_with(|first: char| first.is_ascii_uppercase()));
        if !is_handler && with(text.clone()).is_ok_and(|own| own == Some(text)) {
            match value {
                Value::Array(children) => inside.push((prop, children)),
                _ => wrong.push(format!("`{prop}` of {name} has to be a list of components")),
            }
            continue;
        }
        match with(value.clone()) {
            Ok(None) => wrong.push(format!("{name} has no prop `{prop}`")),
            Err(error) => wrong.push(format!("`{prop}` of {name}: {error}")),
            Ok(Some(_)) if value.is_null() || *value == false || *value == "" => {}
            Ok(Some(_)) if is_handler => words.push(prop.clone()),
            Ok(Some(_)) => words.push(format!("{prop}={value}")),
        }
    }
    _ = writeln!(out, "{space}{name} {}", words.join(" "));
    for (prop, children) in inside {
        if prop != "children" && !children.is_empty() {
            _ = writeln!(out, "{space}  {prop}:");
        }
        let deeper = if prop == "children" { 1 } else { 2 };
        children.iter().for_each(|child| walk(child, depth + deeper, out, wrong));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mistake_in_a_page_is_told_where_it_is() {
        let button = json!({ "PaperButton": { "variant": "huge", "colour": "red", "onClick": 1, "children": [{ "Text": "Go" }] } });
        let page = json!({ "PaperPage": { "children": [button, { "PaperDiv": {} }, { "PaperBadge": { "children": "New" } }] } });
        let told = told(&page);
        for said in
            ["`variant` of PaperButton: unknown variant `huge`", "PaperButton has no prop `colour`", "no component PaperDiv", "    \"Go\"", "children=\"New\""]
        {
            assert!(told.contains(said), "{told}");
        }
        assert!(super::told(&json!({ "PaperPage": { "children": [{ "PaperText": { "children": "Hi" } }] } })).starts_with("Its page shows:"));
    }

    #[test]
    fn a_name_with_quotes_does_not_break_what_is_written() {
        let folder = tempfile::tempdir().unwrap();
        start(&folder.path().join("new"), "local.a", "A \"B\"", "").unwrap();
        let manifest: Value = serde_json::from_slice(&fs::read(folder.path().join("new/manifest.json")).unwrap()).unwrap();
        assert_eq!(manifest["name"], "A \"B\"");
        assert!(start(&folder.path().join("new"), "local.a", "A", "").unwrap_err().to_string().contains("isn't empty"));
    }
}
