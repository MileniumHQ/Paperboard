//! A bot's slash commands, as they're saved and as their platform takes them. The same rules hold for
//! one that's typed and one that's read from the file.
use std::collections::{HashMap, HashSet};

use paper::problem::{Problem, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::{
    WORDS,
    platform::{Platform, is_snowflake},
};

/// The scope of a command that's in every server.
pub const GLOBAL: &str = "global";
/// What Discord takes for all servers, and for each one.
pub const MOST_COMMANDS: usize = 100;
pub const MOST_OPTIONS: usize = 25;
pub const LONGEST_NAME: usize = 32;
pub const LONGEST_DESCRIPTION: usize = 100;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OptionType {
    #[default]
    String,
    Integer,
    Number,
    Boolean,
    User,
    Channel,
    Role,
    Mentionable,
}

impl OptionType {
    pub const ALL: [Self; 8] = [Self::String, Self::Integer, Self::Number, Self::Boolean, Self::User, Self::Channel, Self::Role, Self::Mentionable];
}

/// Something that's typed with a command, in Discord.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CommandOption {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub r#type: OptionType,
    #[serde(default)]
    pub required: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Command {
    pub id: String,
    pub name: String,
    pub description: String,
    /// Every server, or the ID of the one it's in.
    pub scope: String,
    pub options: Vec<CommandOption>,
    /// People can add it to their own account and use it anywhere.
    pub user_install: bool,
    /// What another version saved with it.
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// A name as it's typed there: without the slash, and in small letters.
pub fn plain(name: &str) -> String {
    name.trim().trim_start_matches('/').to_lowercase()
}

fn is_name(name: &str, platform: Platform) -> bool {
    let fits = |own: u8| own.is_ascii_lowercase() || own.is_ascii_digit() || own == b'_' || (own == b'-' && platform != Platform::Telegram);
    (1..=LONGEST_NAME).contains(&name.len()) && name.bytes().all(fits)
}

pub fn check_name(name: &str, platform: Platform) -> Result<()> {
    let name = plain(name);
    match platform {
        _ if name.is_empty() => Err(problem("command.nameRequired")),
        _ if is_name(&name, platform) => Ok(()),
        Platform::Telegram => Err(problem("command.nameShapeTelegram")),
        _ => Err(problem("command.nameShape")),
    }
}

fn check_words(description: &str, none: &'static str) -> Result<()> {
    match description.trim().chars().count() {
        0 => Err(problem(none)),
        1..=LONGEST_DESCRIPTION => Ok(()),
        _ => Err(problem("command.descriptionTooLong").with("max", LONGEST_DESCRIPTION)),
    }
}

pub fn check_description(description: &str) -> Result<()> {
    check_words(description, "command.descriptionRequired")
}

pub fn check_option_name(options: &[CommandOption], at: usize) -> Result<()> {
    let name = plain(&options[at].name);
    if name.is_empty() {
        return Err(problem("command.optionNameRequired"));
    }
    if !is_name(&name, Platform::Discord) {
        return Err(problem("command.optionNameShape"));
    }
    let same = options.iter().filter(|own| plain(&own.name) == name).count();
    if same > 1 { Err(problem("command.optionNameUnique")) } else { Ok(()) }
}

pub fn check_option_description(option: &CommandOption) -> Result<()> {
    check_words(&option.description, "command.optionDescriptionRequired")
}

pub fn check_option(options: &[CommandOption], at: usize) -> Result<()> {
    check_option_name(options, at)?;
    check_option_description(&options[at])?;
    // Discord refuses a required one after one that isn't
    let is_late = options[at].required && options[..at].iter().any(|own| !own.required);
    if is_late { Err(problem("command.requiredFirst")) } else { Ok(()) }
}

/// Checks one that someone made, and puts it with the others.
pub fn add(commands: &mut Vec<Command>, mut new: Command, platform: Platform) -> Result<Command> {
    new.name = plain(&new.name);
    new.description = new.description.trim().into();
    new.scope = Some(new.scope.trim()).filter(|scope| !scope.is_empty()).unwrap_or(GLOBAL).into();
    check_name(&new.name, platform)?;
    check_description(&new.description)?;
    if platform != Platform::Discord && (new.scope != GLOBAL || new.user_install || !new.options.is_empty()) {
        return Err(problem("command.noServerFeatures").with("platform", platform.name()));
    }
    if new.scope != GLOBAL && !is_snowflake(&new.scope) {
        return Err(problem("command.unknownScope").with("scope", new.scope));
    }
    if new.user_install && new.scope != GLOBAL {
        return Err(problem("command.userAppGlobalOnly"));
    }
    if new.options.len() > MOST_OPTIONS {
        return Err(problem("command.tooManyParameters").with("max", MOST_OPTIONS));
    }
    for own in &mut new.options {
        own.id = new_id()?;
        own.name = plain(&own.name);
        own.description = own.description.trim().into();
    }
    for at in 0..new.options.len() {
        check_option(&new.options, at).map_err(|why| problem("command.parameterProblem").with("number", at + 1).because("problem", why))?;
    }
    let mut beside = commands.iter().filter(|own| own.scope == new.scope);
    if beside.clone().any(|own| own.name == new.name) {
        return Err(problem("command.alreadyExists").with("name", new.name));
    }
    if beside.nth(MOST_COMMANDS - 1).is_some() {
        let key = if platform == Platform::Discord { "command.limitDiscord" } else { "command.limit" };
        return Err(problem(key).with("platform", platform.name()).with("max", MOST_COMMANDS));
    }
    new.id = new_id()?;
    commands.push(new.clone());
    Ok(new)
}

/// One that nothing else has.
pub fn new_id() -> Result<String> {
    let mut random = [0; 8];
    getrandom::fill(&mut random).map_err(Problem::system)?;
    Ok(random.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// The command that's meant by one used in a server: Discord takes the server's own over one of the
/// same name that's everywhere.
pub fn used<'a>(commands: &'a [Command], name: &str, server: Option<&str>) -> Option<&'a Command> {
    let named = |scope: &str| commands.iter().find(|own| own.name == name && own.scope == scope);
    server.and_then(named).or_else(|| named(GLOBAL))
}

/// How commands are in the file, where any of it can be missing or something else.
fn text<'a>(from: &'a Value, name: &str) -> Option<&'a str> {
    from.get(name)?.as_str()
}

fn is_on(from: &Value, name: &str) -> bool {
    from.get(name).and_then(Value::as_bool).unwrap_or_default()
}

fn read_options(saved: Option<&Value>) -> Result<Vec<CommandOption>> {
    let options = match saved {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(own)) if own.len() > MOST_OPTIONS => return Err(problem("stored.tooManyOptions").with("max", MOST_OPTIONS)),
        Some(Value::Array(own)) => own,
        Some(_) => return Err(problem("stored.optionsNotList")),
    };
    let read = |(at, own): (usize, &Value)| {
        let id = text(own, "id").filter(|id| !id.is_empty()).ok_or_else(|| problem("stored.optionNoId").with("number", at + 1))?;
        let kind = own.get("type").cloned().unwrap_or_default();
        let said = kind.as_str().map_or_else(|| kind.to_string(), Into::into);
        Ok(CommandOption {
            id: id.into(),
            name: plain(text(own, "name").unwrap_or_default()),
            description: text(own, "description").unwrap_or_default().trim().into(),
            r#type: serde_json::from_value(kind).map_err(|_| problem("stored.optionUnknownType").with("number", at + 1).with("type", said))?,
            required: is_on(own, "required"),
        })
    };
    let options = options.iter().enumerate().map(read).collect::<Result<Vec<_>>>()?;
    for (at, own) in options.iter().enumerate() {
        check_option(&options, at).map_err(|why| {
            let whole = problem("stored.optionProblem").with("number", at + 1).because("problem", why);
            if own.name.is_empty() { whole.because("name", problem("stored.optionUnnamed")) } else { whole.with("name", &own.name) }
        })?;
    }
    Ok(options)
}

/// Reads a bot's saved commands. One that's damaged refuses them all, and which it is and why is said:
/// leaving it out would lose it for good at the next save.
pub fn read(saved: Option<&Value>, platform: Platform) -> Result<Vec<Command>> {
    let all = match saved {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(own)) => own,
        Some(_) => return Err(problem("stored.commandsNotList")),
    };
    let (mut seen, mut counts) = (HashSet::new(), HashMap::new());
    let mut read = |own: &Value| -> Result<Command> {
        let id = text(own, "id").filter(|id| !id.is_empty()).ok_or_else(|| problem("stored.noId"))?;
        let (Some(name), Some(description)) = (text(own, "name"), text(own, "description")) else { return Err(problem("stored.noNameOrDescription")) };
        let scope = text(own, "scope").filter(|scope| !scope.is_empty()).unwrap_or(GLOBAL);
        if scope != GLOBAL && !is_snowflake(scope) {
            return Err(problem("stored.notServer").with("scope", scope));
        }
        check_name(name, platform)?;
        check_description(description)?;
        let user_install = is_on(own, "userInstall");
        let has_options = own.get("options").and_then(Value::as_array).is_some_and(|own| !own.is_empty());
        if platform != Platform::Discord && (scope != GLOBAL || user_install || has_options) {
            return Err(problem("stored.noServerFeatures").with("platform", platform.name()));
        }
        let name = plain(name);
        if !seen.insert((scope.to_string(), name.clone())) {
            return Err(problem(if scope == GLOBAL { "stored.savedTwiceScope" } else { "stored.savedTwiceServer" }).with("name", name));
        }
        let count = counts.entry(scope.to_string()).or_insert(0);
        *count += 1;
        if *count > MOST_COMMANDS {
            return Err(problem("stored.pastLimit").with("max", MOST_COMMANDS));
        }
        if user_install && scope != GLOBAL {
            return Err(problem("stored.userInstallGlobalOnly"));
        }
        let known = ["id", "name", "description", "scope", "options", "userInstall"];
        let rest = own.as_object().into_iter().flatten().filter(|(key, _)| !known.contains(&key.as_str()));
        Ok(Command {
            id: id.into(),
            name,
            description: description.into(),
            scope: scope.into(),
            options: read_options(own.get("options"))?,
            user_install,
            rest: rest.map(|(key, value)| (key.clone(), value.clone())).collect(),
        })
    };
    let whole = |(at, own): (usize, &Value)| {
        read(own).map_err(|why| {
            let which = match text(own, "name").filter(|name| !name.is_empty()) {
                Some(name) => problem("stored.commandLabelNamed").with("name", name),
                None => problem("stored.commandLabel"),
            };
            problem("stored.damaged").because("label", which.with("number", at + 1)).because("why", why)
        })
    };
    all.iter().enumerate().map(whole).collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn command(name: &str, scope: &str) -> Value {
        json!({ "id": format!("{scope} {name}"), "name": name, "description": "Says so", "scope": scope })
    }

    fn why(saved: Value, platform: Platform) -> String {
        read(Some(&saved), platform).unwrap_err().say("en")
    }

    const SERVER: &str = "123456789012345678";

    #[test]
    fn saved_commands_are_read_and_a_damaged_one_refuses_them_all() {
        let mut own = command("/Ping", "");
        own["options"] = json!([{ "id": "o1", "name": "Times ", "description": "How many", "type": "integer", "required": true }]);
        own["userInstall"] = json!(true);
        own["later"] = json!(7);
        let read_back = read(Some(&json!([own, command("ping", SERVER)])), Platform::Discord).unwrap();
        assert_eq!((read_back[0].name.as_str(), read_back[0].scope.as_str(), read_back[0].user_install), ("ping", GLOBAL, true));
        assert_eq!((read_back[0].options[0].name.as_str(), read_back[0].options[0].r#type), ("times", OptionType::Integer));
        // What this version doesn't know is saved again
        assert_eq!(serde_json::to_value(&read_back[0]).unwrap()["later"], 7);
        assert_eq!(used(&read_back, "ping", Some(SERVER)).unwrap().scope, SERVER);
        assert_eq!(used(&read_back, "ping", Some("1")).unwrap().scope, GLOBAL);
        assert!(used(&read_back, "pong", None).is_none());

        assert_eq!(why(json!({}), Platform::Discord), "its commands are not a list");
        let twice = json!([command("ping", GLOBAL), command("Ping", GLOBAL)]);
        assert_eq!(why(twice, Platform::Discord), "saved command 2 (/Ping) is damaged: /ping is saved twice for the same scope");
        assert!(why(json!([command("a-b", GLOBAL)]), Platform::Telegram).contains("letters, numbers and underscores"));
        assert!(why(json!([command("ping", SERVER)]), Platform::Slack).contains("Slack commands have no server"));
        assert!(why(json!([command("ping", "here")]), Platform::Discord).contains("\"here\" is not a server"));
        let many: Vec<Value> = (0..=MOST_COMMANDS).map(|at| command(&format!("c{at}"), GLOBAL)).collect();
        assert!(why(json!(many), Platform::Discord).starts_with("saved command 101"));
        let mut own = command("ping", GLOBAL);
        own["options"] = json!([{ "id": "o1", "name": "x", "description": "X", "type": "color" }]);
        assert!(why(json!([own]), Platform::Discord).contains("option 1 has the unknown type \"color\""));
    }

    #[test]
    fn an_option_is_refused_with_what_is_wrong_with_it() {
        let option =
            |name: &str, description: &str, required| CommandOption { name: name.into(), description: description.into(), required, ..Default::default() };
        let key = |options: &[CommandOption], at| check_option(options, at).err().map(|why| why.key);
        assert_eq!(key(&[option("a", "A", true), option("b", "B", false)], 1), None);
        assert_eq!(key(&[option("a", "A", false), option("b", "B", true)], 1), Some("command.requiredFirst"));
        assert_eq!(key(&[option("a", "A", false), option("A", "B", false)], 1), Some("command.optionNameUnique"));
        assert_eq!(key(&[option("a b", "A", false)], 0), Some("command.optionNameShape"));
        assert_eq!(key(&[option("a", &"é".repeat(100), false)], 0), None);
        assert_eq!(key(&[option("a", &"é".repeat(101), false)], 0), Some("command.descriptionTooLong"));
    }
}
