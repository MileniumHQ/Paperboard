//! What flows and agents have done with bots, and what they hear of them. All that there is is in `offer.rs`.
use std::collections::HashSet;

use botcreator::{
    WORDS,
    commands::{Command, CommandOption, GLOBAL, new_id},
    discord::{self, permissions},
    life::{self, Session, Used, now},
    platform::{Platform, SlackTokens},
};
use paper::{
    blocks::{Call, Choice, Does, Inputs},
    problem::{Problem, Result},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{
    BotCreator, Who,
    words::{Change, Shown, Standing, State, Token},
};

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

pub fn command_value(bot: &str, own: &Command) -> Value {
    let server = Some(&own.scope).filter(|scope| *scope != GLOBAL);
    json!({ "id": own.id, "bot": bot, "name": own.name, "description": own.description, "server": server, "usable-in-dms": own.user_install })
}

/// The ID of a command's event. One that's made again has the same.
pub fn command_event(own: &Command) -> String {
    let hash = Sha256::digest(format!("{}:{}", own.scope, own.name));
    let hash: String = hash.iter().take(5).map(|byte| format!("{byte:02x}")).collect();
    format!("slash-{}-{hash}", own.name.replace('_', "-"))
}

/// What each of its options is called in its event.
pub fn option_keys(own: &Command) -> Vec<String> {
    let mut taken = HashSet::new();
    let key = |option: &CommandOption| {
        let first = format!("option-{}", option.name.replace('_', "-"));
        let mut key = first.clone();
        for number in 2.. {
            if taken.insert(key.clone()) {
                break;
            }
            key = format!("{first}-{number}");
        }
        key
    };
    own.options.iter().map(key).collect()
}

/// What a command's event tells once it was used.
pub fn command_values(own: &Command, mut used: Used) -> Value {
    for (key, option) in option_keys(own).into_iter().zip(&own.options) {
        used.values[key] = used.options.remove(&option.name).unwrap_or_default();
    }
    used.values
}

fn status(standing: Standing, is_on: bool) -> &'static str {
    match standing {
        Standing::Online => "online",
        Standing::Connecting => "connecting",
        Standing::Offline if is_on => "offline",
        Standing::Offline => "turned off",
    }
}

/// The platform that a type is of.
fn platform_of(kind: &str) -> Platform {
    match kind.split_once('-') {
        Some(("telegram", _)) => Platform::Telegram,
        Some(("slack", _)) => Platform::Slack,
        _ => Platform::Discord,
    }
}

/// What's looked for to know something of a value of this type.
fn sought(kind: &str, of: &Value) -> Problem {
    let (key, id) = match kind {
        "member" => ("discord.lookups.server", &of["server"]),
        "message" => ("discord.lookups.channel", &of["channel"]),
        "server" => ("discord.lookups.server", of),
        "channel" => ("discord.lookups.channel", of),
        "role" => ("discord.lookups.role", of),
        "telegram-chat" => ("telegram.lookups.chat", of),
        "telegram-message" => ("telegram.lookups.chat", &of["chat"]),
        "telegram-user" => ("telegram.lookups.user", of),
        "slack-channel" => ("slack.lookups.channel", of),
        "slack-message" => ("slack.lookups.message", &of["id"]),
        "slack-user" => ("slack.lookups.user", of),
        _ => ("discord.lookups.user", of),
    };
    problem(key).with("id", id.as_str().unwrap_or_default())
}

/// What a new token is, as it's kept.
fn credential(platform: Platform, own: &Inputs) -> Result<String> {
    let (token, app) = (own.secret("token").trim(), own.secret("app-token").trim());
    match platform {
        Platform::Slack if app.is_empty() => Err(problem("life.needsAppToken")),
        Platform::Slack => {
            let both = json!({ "app": app, "bot": token }).to_string();
            SlackTokens::read(&both).map(|_| both)
        }
        _ if !app.is_empty() => Err(problem("life.noAppToken").with("platform", platform.name())),
        _ => Ok(token.into()),
    }
}

fn new_command(own: &Inputs) -> Result<Command> {
    let option = |(at, own): (usize, &Value)| {
        let kind = own["type"].clone();
        let unknown = || problem("stored.optionUnknownType").with("number", at + 1).with("type", kind.as_str().unwrap_or_default());
        let text = |key: &str| own[key].as_str().unwrap_or_default().to_string();
        let r#type = Deserialize::deserialize(&kind).map_err(|_| unknown())?;
        Ok(CommandOption { id: String::new(), name: text("name"), description: text("description"), r#type, required: own["required"] == true })
    };
    let scope = match own.text("server") {
        "" => GLOBAL,
        server => discord::id(server)?,
    };
    Ok(Command {
        name: own.text("name").into(),
        description: own.text("description").into(),
        scope: scope.into(),
        options: own.list("options").iter().enumerate().map(option).collect::<Result<_>>()?,
        user_install: own.flag("dms"),
        ..Default::default()
    })
}

impl BotCreator {
    pub fn answer(&mut self, call: Call) {
        let Call { does, project, id, inputs, lang, reply } = call;
        let answer = match does {
            Does::Run if project.is_empty() => match self.wanted(&id, &inputs) {
                Ok(change) => return self.change(Who::Flow(reply, lang), change),
                Err(why) => Err(why),
            },
            Does::Read if project.is_empty() => self.read(&id, &inputs),
            Does::Choices(_) => self.bot(&project).map(|bot| {
                let label = |own: &Command| match own.scope == GLOBAL {
                    true => format!("/{}", own.name),
                    false => WORDS.get(&lang, "blocks.commandInServer", &[("name", &own.name)]),
                };
                bot.commands.iter().map(|own| json!(Choice { label: label(own), value: command_event(own).into() })).collect()
            }),
            Does::Values => Ok(self.values(&project, &id)),
            Does::Field(field, of) => match self.field(&id, &field, &of, &lang) {
                Some(known) => known,
                None => return reply.with(self.ask_each(id, field, of, lang)),
            },
            does => match self.of_bot(&project, &id, &inputs, &does) {
                Ok(Some(known)) => Ok(known),
                Ok(None) => match self.live(&project).session().cloned() {
                    Ok(session) => {
                        return reply.with(async move {
                            let went = if does == Does::Run { session.does(&id, &inputs).await } else { session.read(&id, &inputs).await };
                            went.map_err(|why| why.say(&lang))
                        });
                    }
                    Err(why) => Err(why),
                },
                Err(why) => Err(why),
            },
        };
        reply.answer(answer.map_err(|why| why.say(&lang)));
    }

    /// What one of the panel's own commands is.
    fn wanted(&self, id: &str, own: &Inputs) -> Result<Change> {
        let bot = || self.bot(own.text("bot")).map(|own| own.id.clone());
        Ok(match id {
            "add-bot" => {
                let platform = Platform::ALL.into_iter().find(|one| one.id() == own.text("platform")).unwrap_or_default();
                Change::Add { bot: new_id()?, platform, token: Token(credential(platform, own)?) }
            }
            "replace-bot-token" => {
                let bot = self.bot(own.text("bot"))?;
                Change::ReplaceToken { bot: bot.id.clone(), token: Token(credential(bot.platform, own)?) }
            }
            "turn-on-bot" => Change::SetEnabled { bot: bot()?, on: true },
            "turn-off-bot" => Change::SetEnabled { bot: bot()?, on: false },
            "restart-bot" => Change::Restart { bot: bot()? },
            "delete-bot" => Change::Delete { bot: bot()?, anyway: false },
            "create-slash-command" => Change::AddCommand { bot: bot()?, command: new_command(own)? },
            "delete-slash-command" => {
                let command = own.get("command").cloned().unwrap_or_default();
                let bot = self.bot(command["bot"].as_str().unwrap_or_default())?;
                Change::RemoveCommand { bot: bot.id.clone(), id: command["id"].as_str().unwrap_or_default().into() }
            }
            _ => unreachable!("{id} isn't one of the panel's"),
        })
    }

    /// One of the panel's own values.
    fn read(&self, id: &str, own: &Inputs) -> Result<Value> {
        Ok(match id {
            "bots" => self.in_order().iter().map(|bot| bot.id.as_str()).collect(),
            "bot" => self.bot(own.text("bot"))?.id.as_str().into(),
            "invite-link" => {
                let bot = self.bot(own.text("bot"))?;
                if bot.platform != Platform::Discord {
                    return Err(problem("life.discordOnly").with("name", &bot.name).with("platform", bot.platform.name()));
                }
                if bot.application_id.is_empty() {
                    return Err(problem("life.noAppIdInvite"));
                }
                let wanted: Vec<&str> = own.list("permissions").iter().filter_map(Value::as_str).collect();
                let wanted = if own.get("permissions").is_some() { &wanted } else { &permissions::USUAL[..] };
                permissions::invite_link(&bot.application_id, permissions::bits(wanted.iter().copied())?)?.into()
            }
            // An option for a command
            _ => Value::Object(own.0.clone()),
        })
    }

    /// What a bot's block does or reads without its platform, if it's one of those.
    fn of_bot(&self, bot: &str, id: &str, own: &Inputs, does: &Does) -> Result<Option<Value>> {
        let bot = self.bot(bot)?;
        let live = self.live(&bot.id);
        if *does == Does::Run {
            return Ok(None);
        }
        if let Some(built) = life::build(bot.platform, id, own) {
            return built.map(Some);
        }
        let command = || {
            let gone = || problem(if bot.platform == Platform::Discord { "discord.theBotHasNoSuch" } else { "slack.theBotHasNoSuch" });
            bot.commands.iter().find(|one| command_event(one) == own.text("command")).ok_or_else(gone)
        };
        Ok(Some(match id {
            "connected" => live.session().is_ok().into(),
            "status" => status(live.standing, bot.enabled).into(),
            "uptime" => live.uptime().into(),
            "commands-last-day" => live.uses.last_day(now()).into(),
            "command-uses" => live.uses.of(command()?).map_or(0, |(count, _)| count).into(),
            "command-last-used" => {
                let command = command()?;
                let (_, last) = live.uses.of(command).ok_or_else(|| problem("discord.hasntBeenUsedSinceBot").with("name", &command.name))?;
                last.into()
            }
            _ => return Ok(None),
        }))
    }

    /// The values there are of a type now: a bot's own for its flows, and all bots' otherwise.
    fn values(&self, project: &str, kind: &str) -> Value {
        let bots = self.in_order();
        let mut all: Vec<Choice> = Vec::new();
        for bot in bots {
            let own = match (kind, self.live(&bot.id).session()) {
                ("bot", _) => vec![(bot.name.clone(), bot.id.clone())],
                _ if bot.platform != platform_of(kind) || (!project.is_empty() && bot.id != project) => continue,
                (_, Ok(Session::Discord(own))) => own.choices(kind),
                (_, Ok(Session::Telegram(own))) => own.chats().into_iter().map(|(id, name)| (name, id)).collect(),
                (_, Ok(Session::Slack(_))) => self.live(&bot.id).places.iter().map(|own| (format!("#{}", own.name), own.id.clone())).collect(),
                (_, Err(_)) => continue,
            };
            for (label, id) in own {
                if all.iter().all(|known| known.value != id) {
                    all.push(Choice { label, value: id.into() });
                }
            }
        }
        json!(all)
    }

    /// What's known here of a value, or `None` when its platform has to be asked.
    fn field(&self, kind: &str, field: &str, of: &Value, lang: &str) -> Option<Result<Value>> {
        if kind == "bot" { Some(self.bot_field(field, of.as_str().unwrap_or_default(), lang)) } else { life::known(kind, field, of) }
    }

    fn bot_field(&self, field: &str, id: &str, lang: &str) -> Result<Value> {
        let bot = self.bot(id)?;
        let live = self.live(id);
        let is_discord = bot.platform == Platform::Discord;
        let servers = || live.places.iter().filter(|_| is_discord).map(|own| own.id.as_str());
        let some = |text: &str| Some(text.to_string()).filter(|text| !text.is_empty());
        Ok(match field {
            "name" => bot.name.as_str().into(),
            "platform" => bot.platform.name().into(),
            "online" => live.session().is_ok().into(),
            "turned-on" => bot.enabled.into(),
            "status" => status(live.standing, bot.enabled).into(),
            "error" => live.trouble(bot.platform, lang).into(),
            "user" => some(&bot.application_id).filter(|_| is_discord).into(),
            "avatar" => some(&bot.avatar).into(),
            "servers" => servers().collect(),
            "server-count" => servers().count().into(),
            "slash-commands" => bot.commands.iter().map(|own| command_value(id, own)).collect(),
            "uptime" => live.uptime().into(),
            "added" => bot.created_at.into(),
            _ if !is_discord => Value::Null,
            _ if bot.application_id.is_empty() => return Err(problem("life.noAppIdInstall")),
            _ => permissions::own_link(&bot.application_id)?.into(),
        })
    }

    /// Asks a platform through each bot that's there, until one of them can see it: a value doesn't say whose it is.
    fn ask_each(&self, kind: String, field: String, of: Value, lang: String) -> impl Future<Output = Result<Value, String>> + Send + 'static {
        let platform = platform_of(&kind);
        let bots = self.in_order().into_iter().filter(|own| own.platform == platform);
        let sessions: Vec<Session> = bots.filter_map(|own| self.live(&own.id).session().ok().cloned()).collect();
        async move {
            let mut whys: Vec<String> = Vec::new();
            for session in &sessions {
                match session.field(&kind, &field, &of).await {
                    Ok(value) => return Ok(value),
                    Err(why) => whys.push(why.say(&lang)),
                }
            }
            let (none, all) = match platform {
                Platform::Discord => ("discord.noBotIsConnectedTo", "discord.noneOfTheConnectedBots2"),
                Platform::Telegram => ("telegram.noTelegramBotIsConnected", "telegram.noneOfTheConnectedTelegram"),
                Platform::Slack => ("slack.noSlackBotIsConnected", "slack.noneOfTheConnectedSlack"),
            };
            whys.dedup();
            let why = if whys.is_empty() { problem(none) } else { problem(all).with("problems", whys.join("; ")) };
            Err(why.because("what", sought(&kind, &of)).say(&lang))
        }
    }

    /// Tells what isn't as it `was`.
    pub fn note_changes(&self, was: &State) {
        for now in &self.all.computers()[0].state.bots {
            let before = was.bots.iter().find(|own| own.id == now.id);
            let status = |own: &Shown| status(own.standing, own.enabled);
            if before.map(status) != Some(status(now)) {
                self.blocks.changed(&now.id, "status");
            }
            if before.is_some_and(|own| own.standing == Standing::Online) != (now.standing == Standing::Online) {
                ["connected", "servers", "server-count"].iter().for_each(|value| self.blocks.changed(&now.id, value));
            }
        }
    }
}
