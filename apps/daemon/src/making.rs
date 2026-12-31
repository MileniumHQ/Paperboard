//! What an agent makes a panel with (`mcp`): the guide, a small panel to begin from, and what a panel's page shows.
use std::{fmt::Write as _, fs, path::Path};

use anyhow::{Context, Result, ensure};
use paper::Node;
use serde::Deserialize;
use serde_json::{Map, Value, json};

/// A page of PaperDocs, so that people and agents read the same.
pub const GUIDE: &str = include_str!("../../paperdocs/src/docs/developers/start/own-panel.md");
/// And one for what goes on without an agent.
pub const SCRIPTS: &str = include_str!("../../paperdocs/src/docs/developers/start/scripts.md");

const STARTER: [(&str, &str); 8] = [
    ("manifest.json", include_str!("../starter/manifest.json")),
    ("panel.ts", include_str!("../starter/panel.ts")),
    ("paperboard.ts", include_str!("../starter/paperboard.ts")),
    ("components.ts", include_str!("../starter/components.ts")),
    ("icon.svg", include_str!("../starter/icon.svg")),
    ("build.ts", include_str!("../starter/build.ts")),
    ("package.json", include_str!("../starter/package.json")),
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
    format!("These are wrong in its page:\n- {}\n\nIts page shows:\n{out}", wrong.join("\n- "))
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
        let handles = is_handler(prop);
        if !handles && with(text.clone()).is_ok_and(|own| own == Some(text)) {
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
            Ok(Some(_)) if handles => words.push(prop.clone()),
            Ok(Some(_)) if prop == "value" && props.get("type") == Some(&json!("password")) => words.push("value=(not shown)".into()),
            Ok(Some(_)) => words.push(format!("{prop}={value}")),
        }
    }
    let has =
        |prop: &str| props.get(prop).is_some_and(|own| own.as_str().is_some_and(|own| !own.is_empty()) || own.as_array().is_some_and(|own| !own.is_empty()));
    // Nothing keeps these from being drawn, but nobody could tell what they are
    match name.as_str() {
        "PaperListItem" if !has("children") => wrong.push("PaperListItem has no name: that's its `children`, and `title` is only said on hover".into()),
        "PaperButton" if props.get("icon") == Some(&json!(true)) && !has("title") => wrong.push("PaperButton with only an icon has no `title`".into()),
        "PaperInput" if !has("label") && !has("placeholder") => wrong.push("PaperInput has no `label`".into()),
        _ => {}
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

/// One thing that's done on a page.
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Step {
    on: String,
    r#in: String,
    value: Option<Value>,
}

/// The handlers in a tree that a step could mean, each with the words of what it's on and the text that's around it.
struct Usable<'a> {
    words: Vec<&'a str>,
    around: Vec<&'a Value>,
    handlers: Vec<(&'a str, &'a Value)>,
}

fn usable<'a>(node: &'a Value, around: &[&'a Value], found: &mut Vec<Usable<'a>>) {
    let Some(props) = node.as_object().and_then(|own| own.values().next()?.as_object()) else { return };
    let around = [around, &[node]].concat();
    let handlers: Vec<_> = props.iter().filter(|(prop, on)| is_handler(prop) && !on.is_null()).map(|(prop, on)| (prop.as_str(), on)).collect();
    if !handlers.is_empty() {
        let own = ["children", "label", "title", "placeholder", "key", "value"].iter().filter_map(|prop| props.get(*prop)?.as_str());
        let inside = props.get("children").and_then(Value::as_array).into_iter().flatten().filter_map(|child| child["Text"].as_str());
        found.push(Usable { words: own.chain(inside).filter(|word| !word.is_empty()).collect(), around: around.clone(), handlers });
    }
    props.values().filter_map(Value::as_array).flatten().for_each(|child| usable(child, &around, found));
}

/// What the window says for this step: the handler that's used, and with what.
pub fn used(root: &Value, step: &Step) -> Result<(Value, Value)> {
    let mut all = Vec::new();
    usable(root, &[], &mut all);
    let is = |own: &&Usable, like: fn(&str, &str) -> bool| own.words.iter().any(|word| like(&word.to_lowercase(), &step.on.to_lowercase()));
    // The smallest thing that has the other words in it too: a button in a row, and not all rows
    let depth = |own: &Usable| own.around.iter().rposition(|node| node.to_string().to_lowercase().contains(&step.r#in.to_lowercase()));
    let pick = |like| {
        all.iter()
            .filter(|own| is(own, like))
            .filter_map(|own| Some((depth(own)?, own)))
            .max_by_key(|(depth, own)| (*depth, usize::MAX - own.around.len()))
            .map(|(_, own)| own)
    };
    let Some(own) = pick(|word, on| word == on).or_else(|| pick(|word, on| word.contains(on))) else {
        let names: Vec<_> = all.iter().filter_map(|own| Some(format!("{:?}", own.words.first()?))).collect();
        anyhow::bail!("There's nothing to use with the words {:?}. There are: {}.", step.on, names.join(", "));
    };
    // Those that end what someone does, before what's said on the way
    let order = ["onClick", "onSubmit", "onValueChange", "onChange", "onInput"];
    let first = order.iter().find_map(|name| own.handlers.iter().find(|(own, _)| own == name)).unwrap_or(&own.handlers[0]);
    Ok((first.1.clone(), step.value.clone().unwrap_or_default()))
}

fn is_handler(prop: &str) -> bool {
    prop.strip_prefix("on").is_some_and(|rest| rest.starts_with(|first: char| first.is_ascii_uppercase()))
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
        let key = super::told(&json!({ "PaperInput": { "type": "password", "label": "Key", "value": "tok-4242" } }));
        assert!(!key.contains("4242"), "{key}");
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
