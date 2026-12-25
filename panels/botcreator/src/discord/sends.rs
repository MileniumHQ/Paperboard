//! What a flow puts in messages and windows, as Discord takes it. What one value can't say is checked
//! here, before anything is sent: which ones go together, and how many there can be.
use paper::{
    blocks::Inputs,
    problem::{Problem, Result},
};
use serde_json::{Value, json};

use super::{interactions::FIELDS, problem};

/// What a component is, in Discord's numbers.
const ROW: u64 = 1;
const BUTTON: u64 = 2;
const TEXT_MENU: u64 = 3;
const TEXT_FIELD: u64 = 4;
const MENUS: [u64; 4] = [TEXT_MENU, 5, 6, 8];
const LINK: u64 = 5;

const ROWS: usize = 5;
const BUTTONS: usize = 5;
const ANSWERS: usize = 10;
const LONGEST_ANSWER: usize = 55;

fn some<'a>(own: &'a Inputs, key: &str) -> Option<&'a str> {
    Some(own.text(key).trim()).filter(|text| !text.is_empty())
}

/// Leaves out what's null.
fn without_nothing(mut all: Value) -> Value {
    if let Value::Object(all) = &mut all {
        all.retain(|_, own| !own.is_null());
    }
    all
}

/// A thing that never reaches Discord by itself, or `None` for a block that isn't one.
pub fn build(block: &str, own: &Inputs) -> Option<Result<Value>> {
    Some(match block {
        "create-embed" => Ok(embed(own)),
        "create-button" => button(own),
        "create-select-menu" => menu(own),
        "create-interaction-row" => row(own.list("components")),
        "create-text-field" => text_field(own),
        _ => return None,
    })
}

/// `#rrggbb` as a number.
pub fn color(own: &Inputs, key: &str) -> Option<u32> {
    u32::from_str_radix(own.text(key).strip_prefix('#')?, 16).ok()
}

fn embed(own: &Inputs) -> Value {
    without_nothing(json!({
        "title": some(own, "title"),
        "description": some(own, "description"),
        "color": color(own, "color"),
        "url": some(own, "url"),
        "footer": some(own, "footer").map(|text| json!({ "text": text })),
        "image": some(own, "image").map(|url| json!({ "url": url })),
    }))
}

/// `<a:name:id>`, an ID, or the character itself.
fn emoji(written: &str) -> Value {
    let parts: Vec<&str> = written.trim_matches(['<', '>']).split(':').collect();
    match parts[..] {
        [animated, name, id] if written.starts_with('<') => json!({ "id": id, "name": name, "animated": animated == "a" }),
        _ if super::is_snowflake(written) => json!({ "id": written }),
        _ => json!({ "name": written }),
    }
}

fn component_id(own: &Inputs, of: Problem) -> Result<String> {
    let lacks = || problem("discord.needsASoAFlow").because("what", of).because("field", problem("discord.componentId"));
    some(own, "component-id").map(Into::into).ok_or_else(lacks)
}

fn button(own: &Inputs) -> Result<Value> {
    let label = some(own, "label").ok_or_else(|| problem("discord.aButtonNeedsALabel"))?;
    let style = own.text("style");
    let number = ["primary", "secondary", "success", "danger", "link"].iter().position(|own| *own == style).unwrap_or_default() as u64 + 1;
    let mut all = json!({ "type": BUTTON, "style": number, "label": label, "emoji": some(own, "emoji").map(emoji) });
    if own.flag("disabled") {
        all["disabled"] = true.into();
    }
    if number == LINK {
        all["url"] = some(own, "url").ok_or_else(|| problem("discord.theLinkButtonNeedsA").with("label", label))?.into();
    } else {
        all["custom_id"] = component_id(own, problem("discord.buttonSubject").with("style", style).with("label", label))?.into();
    }
    Ok(without_nothing(all))
}

fn menu(own: &Inputs) -> Result<Value> {
    let id = component_id(own, problem("discord.selectMenuSubject"))?;
    let (least, most) = (own.number("min-picks").unwrap_or(1.) as usize, own.number("max-picks").unwrap_or(1.) as usize);
    if least > most {
        return Err(problem("discord.minimumPicksCannotBeMore"));
    }
    let kind = ["text", "", "user", "role", "", "channel"].iter().position(|kind| *kind == own.text("menu")).unwrap_or_default() as u64 + TEXT_MENU;
    let mut all = json!({ "type": kind, "custom_id": id, "placeholder": some(own, "placeholder"), "min_values": least, "max_values": most });
    if kind == TEXT_MENU {
        let mut options = texts(own.list("options"));
        let count = options.len();
        if count == 0 {
            return Err(problem("discord.aTextSelectMenuNeeds"));
        }
        if most > count {
            return Err(problem("discord.maximumPicksIsMoreThan").with("maxValues", most).with("length", count));
        }
        all["options"] = options.iter().map(|own| json!({ "label": own, "value": own })).collect();
        options.sort_unstable();
        options.dedup();
        if options.len() < count {
            return Err(problem("discord.selectMenuOptionsMustBe"));
        }
    }
    Ok(without_nothing(all))
}

/// Those with something in them.
pub fn texts(list: &[Value]) -> Vec<&str> {
    list.iter().filter_map(Value::as_str).map(str::trim).filter(|own| !own.is_empty()).collect()
}

fn row(items: &[Value]) -> Result<Value> {
    if items.is_empty() {
        return Err(problem("discord.aComponentRowNeedsAt"));
    }
    if items.iter().any(|own| own["type"] == ROW) {
        return Err(problem("discord.aComponentRowCannotHold"));
    }
    if !items.iter().all(is_component) {
        return Err(problem("discord.componentsMustComeFromThe"));
    }
    if items.len() > 1 && items.iter().any(is_menu) {
        return Err(problem("discord.aSelectMenuFillsIts"));
    }
    if items.len() > BUTTONS {
        return Err(problem("discord.aComponentRowHoldsAt").with("max", BUTTONS).with("length", items.len()));
    }
    Ok(json!({ "type": ROW, "components": items }))
}

fn is_menu(own: &Value) -> bool {
    own["type"].as_u64().is_some_and(|own| MENUS.contains(&own))
}

fn is_component(own: &Value) -> bool {
    own["type"] == BUTTON || is_menu(own)
}

/// Each row stays one, and so does a menu. Buttons beside each other share rows.
fn rows(items: &[Value]) -> Result<Vec<Value>> {
    let (mut rows, mut buttons) = (Vec::new(), Vec::new());
    for own in items {
        if own["type"] == BUTTON && buttons.len() < BUTTONS {
            buttons.push(own.clone());
            continue;
        }
        if !buttons.is_empty() {
            rows.push(row(&std::mem::take(&mut buttons))?);
        }
        match own["type"].as_u64() {
            Some(BUTTON) => buttons.push(own.clone()),
            // It may be from anywhere that a value can
            Some(ROW) => rows.push(row(own["components"].as_array().map_or(&[], Vec::as_slice))?),
            _ => rows.push(row(std::slice::from_ref(own))?),
        }
    }
    if !buttons.is_empty() {
        rows.push(row(&buttons)?);
    }
    if rows.len() > ROWS {
        return Err(problem("discord.aMessageHoldsAtMost").with("max", ROWS).with("length", rows.len()));
    }
    let mut ids: Vec<&str> =
        rows.iter().flat_map(|own| own["components"].as_array().into_iter().flatten()).filter_map(|own| own["custom_id"].as_str()).collect();
    ids.sort_unstable();
    match ids.windows(2).find(|own| own[0] == own[1]) {
        Some(own) => Err(problem("discord.twoComponentsInOneMessage").with("id", own[0])),
        None => Ok(rows),
    }
}

/// A message with whatever of its parts there is.
pub fn message(own: &Inputs) -> Result<Value> {
    let mut all = json!({});
    if let Some(content) = own.get("content") {
        all["content"] = content.clone();
    }
    if !own.list("embeds").is_empty() {
        all["embeds"] = own.list("embeds").into();
    }
    let rows = rows(own.list("components"))?;
    if !rows.is_empty() {
        all["components"] = rows.into();
    }
    Ok(all)
}

fn text_field(own: &Inputs) -> Result<Value> {
    let label = some(own, "label").ok_or_else(|| problem("discord.aTextFieldNeedsA"))?;
    // Zero is where a number begins, and means none here
    let length = |key: &str| own.number(key).map(|own| own as u64).filter(|own| *own > 0);
    let (least, most) = (length("min-length"), length("max-length"));
    if least.zip(most).is_some_and(|(least, most)| least > most) {
        return Err(problem("discord.minimumLengthCannotBeMore"));
    }
    Ok(without_nothing(json!({
        "type": TEXT_FIELD,
        "label": label,
        "style": if own.text("style") == "paragraph" { 2 } else { 1 },
        "required": own.flag("required"),
        "placeholder": some(own, "placeholder"),
        "value": some(own, "value"),
        "min_length": least,
        "max_length": most,
    })))
}

/// A window with fields, whose answers are told by where each one is.
pub fn modal(own: &Inputs) -> Result<Value> {
    let lacks = || problem("discord.needsASoAFlow").because("what", problem("discord.modalSubject")).because("field", problem("discord.modalId"));
    let id = some(own, "modal-id").ok_or_else(lacks)?;
    let title = some(own, "title").ok_or_else(|| problem("discord.aModalNeedsATitle"))?;
    let fields = own.list("fields");
    if fields.is_empty() {
        return Err(problem("discord.aModalNeedsAtLeast"));
    }
    if fields.iter().any(|own| own["type"] != TEXT_FIELD) {
        return Err(problem("discord.aModalsTextFieldsMust"));
    }
    if fields.len() > FIELDS {
        return Err(problem("discord.aModalHasAtMost").with("max", FIELDS).with("length", fields.len()));
    }
    let rows = fields.iter().enumerate().map(|(at, own)| {
        let mut own = own.clone();
        own["custom_id"] = format!("field-{}", at + 1).into();
        json!({ "type": ROW, "components": [own] })
    });
    Ok(json!({ "custom_id": id, "title": title, "components": rows.collect::<Vec<_>>() }))
}

pub fn poll(own: &Inputs) -> Result<Value> {
    let question = some(own, "question").ok_or_else(|| problem("discord.aPollNeedsAQuestion"))?;
    let answers = texts(own.list("answers"));
    if answers.is_empty() {
        return Err(problem("discord.aPollNeedsAtLeast"));
    }
    if answers.len() > ANSWERS {
        return Err(problem("discord.aPollHasAtMost").with("max", ANSWERS));
    }
    if let Some(long) = answers.iter().find(|own| own.chars().count() > LONGEST_ANSWER) {
        return Err(problem("discord.isLongerThanThe55").with("answer", long.chars().take(20).collect::<String>()));
    }
    Ok(json!({ "poll": {
        "question": { "text": question },
        "answers": answers.iter().map(|own| json!({ "poll_media": { "text": own } })).collect::<Vec<_>>(),
        "duration": own.number("hours").unwrap_or(24.) as u64,
        "allow_multiselect": own.flag("multiple"),
    } }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(all: Value) -> Inputs {
        match all {
            Value::Object(own) => Inputs(own),
            _ => unreachable!(),
        }
    }

    fn a_button(id: &str) -> Value {
        build("create-button", &of(json!({ "style": "danger", "label": " Go ", "component-id": id, "emoji": "<a:wave:1>" }))).unwrap().unwrap()
    }

    fn a_menu(id: &str) -> Result<Value> {
        build("create-select-menu", &of(json!({ "menu": "text", "component-id": id, "options": ["a", "b"], "min-picks": 1, "max-picks": 2 }))).unwrap()
    }

    #[test]
    fn components_are_laid_out_in_rows() {
        assert_eq!(a_button("x"), json!({ "type": 2, "style": 4, "label": "Go", "custom_id": "x", "emoji": { "id": "1", "name": "wave", "animated": true } }));
        let mut items: Vec<Value> = (0..6).map(|at| a_button(&at.to_string())).collect();
        items.insert(1, a_menu("m").unwrap());
        items.push(build("create-interaction-row", &of(json!({ "components": [a_button("r")] }))).unwrap().unwrap());
        let sent = message(&of(json!({ "content": "hi", "components": items }))).unwrap();
        let sizes: Vec<usize> = sent["components"].as_array().unwrap().iter().map(|own| own["components"].as_array().unwrap().len()).collect();
        assert_eq!(sizes, [1, 1, 5, 1]);
        let why = |items: Vec<Value>| message(&of(json!({ "components": items }))).err().unwrap().key;
        assert_eq!(why(vec![a_button("x"), a_button("x")]), "discord.twoComponentsInOneMessage");
        assert_eq!(why((0..6).map(|at| a_menu(&at.to_string()).unwrap()).collect()), "discord.aMessageHoldsAtMost");
        assert_eq!(why(vec![json!({ "type": 1, "components": [a_button("x"), a_menu("m").unwrap()] })]), "discord.aSelectMenuFillsIts");
        assert_eq!(why(vec![json!({ "a": 1 })]), "discord.componentsMustComeFromThe");
        assert_eq!(a_menu(" ").err().unwrap().say("en"), "A select menu needs a Component ID, so a flow can react to it");
    }

    #[test]
    fn a_modals_fields_are_named_by_their_place() {
        let field =
            build("create-text-field", &of(json!({ "style": "paragraph", "label": "Why", "required": false, "min-length": 0, "max-length": 9 }))).unwrap();
        let modal = modal(&of(json!({ "modal-id": "m", "title": "T", "fields": [field.unwrap()] }))).unwrap();
        let own = json!({ "type": 4, "label": "Why", "style": 2, "required": false, "max_length": 9, "custom_id": "field-1" });
        assert_eq!(modal["components"], json!([{ "type": 1, "components": [own] }]));
    }
}
