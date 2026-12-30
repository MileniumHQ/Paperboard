//! All that flows and agents can do with bots. What each one does is in `blocks.rs` and with its platform.
use botcreator::{
    WORDS,
    bots::Bot,
    commands::{Command, GLOBAL, OptionType},
    platform::Platform,
};
use paper::blocks::{Block, Choice, Field, Offer, Project, command, event, field, flag, kind, number, own, text, value, widget};

use crate::{
    blocks::{command_event, option_keys},
    widgets::{ACTIVITY, BOT, STATUS},
};

/// What there is with these bots, in a language.
pub fn offer(bots: &[Bot], lang: &str) -> Offer {
    let mut all = Offer::default();
    panel(&mut all);
    discord(&mut all);
    telegram(&mut all);
    slack(&mut all);
    for bot in bots {
        all.add(&bot.id, bot.commands.iter().map(|own| used(bot.platform, own)));
        let sets = vec![bot.platform.id().into(), bot.id.clone()];
        all.projects.push(Project { id: bot.id.clone(), name: bot.name.clone(), sets });
    }
    let choices = || bots.iter().map(|own| Choice { label: own.name.clone(), value: own.id.clone().into() });
    all.widgets = vec![widget(STATUS, &[(1, 1), (2, 1)]).asks(BOT, choices()), widget(ACTIVITY, &[(2, 2)]).asks(BOT, choices())];
    all.say(lang, &WORDS)
}

/// The event of one of a bot's commands.
fn used(platform: Platform, own_command: &Command) -> Block {
    let place = match platform {
        Platform::Telegram => "in any chat with the bot",
        Platform::Slack => "once the command is added in the Slack app's settings. Answer it with respond-to-interaction",
        Platform::Discord if own_command.scope != GLOBAL => "in the server it's registered to. Answer it with respond-to-interaction",
        Platform::Discord if own_command.user_install => "in servers, DMs and group chats. Answer it with respond-to-interaction",
        Platform::Discord => "in any server. Answer it with respond-to-interaction",
    };
    let block = event(&command_event(own_command)).about(format!("When someone uses /{}, {place}", own_command.name));
    let typed = || text("arguments").about("What was typed after the command");
    match platform {
        Platform::Telegram => block.tells([telegram_own("user"), telegram_own("chat"), telegram_own("message"), typed()]),
        Platform::Slack => block.tells([slack_own("interaction"), slack_own("user"), slack_own("channel"), typed()]),
        Platform::Discord => {
            let options = option_keys(own_command).into_iter().zip(&own_command.options).map(|(key, own)| {
                let kind = match own.r#type {
                    OptionType::String | OptionType::Mentionable => "text",
                    OptionType::Integer | OptionType::Number => "number",
                    OptionType::Boolean => "boolean",
                    OptionType::User => "user",
                    OptionType::Channel => "channel",
                    OptionType::Role => "role",
                };
                Field { maybe: !own.required, ..field(&key, kind).about(&own.description) }
            });
            block.tells([own("interaction"), own("user"), own("channel"), own("server").maybe()]).tells(options)
        }
    }
}

/// What a message of Discord's can have besides its text.
fn parts() -> [Field; 2] {
    [field("embeds", "list<embed>").maybe(), field("components", "list<component>").maybe()]
}

/// What was filled in, in a window with so many of them at most.
fn fields(most: usize) -> impl Iterator<Item = Field> {
    (1..=most).map(|at| text(&format!("field-{at}")).maybe())
}

/// How often commands are used is counted here, so it's the same for all.
fn uses() -> [Block; 3] {
    [
        value("commands-last-day", "number")
            .about("Slash commands used in the last 24 hours. Counted since Bot Creator started, so it starts again from 0 after a restart"),
        value("command-uses", "number").about("Counted since Bot Creator started").with([text("command").asks()]),
        value("command-last-used", "timestamp").about("Since Bot Creator started").with([text("command").asks()]),
    ]
}

/// One whose type is Telegram's of the same name.
fn telegram_own(key: &str) -> Field {
    field(key, &format!("telegram-{key}"))
}

fn slack_own(key: &str) -> Field {
    field(key, &format!("slack-{key}"))
}

/// The bots themselves.
fn panel(all: &mut Offer) {
    all.add(
        "",
        [
            kind("bot", "text")
                .about("One of Bot Creator's bots")
                .with([
                    text("name").about("Its username, as of its last login").asked(),
                    text("platform").about("Discord, Telegram, Slack").asked(),
                    flag("online").about("Connected to its platform right now").asked(),
                    flag("turned-on").about("Goes online whenever Paperboard runs, until it's turned off").asked(),
                    text("status").about("online, connecting, offline or turned off").asked(),
                    text("error").about("Why it last failed to connect or run; none when nothing failed").maybe().asked(),
                    own("user").about("None until it has logged in once, and none for a Telegram or Slack bot").maybe().asked(),
                    field("avatar", "url").about("None for its platform's default avatar").maybe().asked(),
                    field("servers", "list<server>").about("The Discord servers it is in; none while it's offline").asked(),
                    number("server-count").asked(),
                    field("slash-commands", "list<slash-command>").asked(),
                    field("uptime", "duration").about("0 while it's offline").asked(),
                    field("added", "timestamp").about("When it was added to Bot Creator").asked(),
                    field("user-install-link", "url").about("Adds a Discord bot's slash commands to someone's own account. User Install must be on in Discord's developer portal. None for a Telegram or Slack bot").maybe().asked(),
                ])
                .listed(),
            kind("slash-command", "object").about("One of a bot's slash commands").with([
                text("name"),
                text("description"),
                own("bot"),
                own("server").about("None when it's in every server").maybe(),
                flag("usable-in-dms"),
            ]),
            kind("command-option", "object")
                .about("Something a slash command asks for")
                .with([text("name"), text("description"), text("type"), flag("required")]),
        ],
    );
    all.add(
        "",
        [
            command("add-bot")
                .about("Adds a bot with its token, once it logs in with it. It's turned on, and stays on whenever Paperboard runs")
                .with([text("platform").one_of(["discord", "telegram", "slack"]), field("token", "secret"), field("app-token", "secret").about("A Slack bot's app-level token (xapp-…), beside its bot token (xoxb-…). Only Slack bots have one").maybe()])
                .gives("bot"),
            command("replace-bot-token")
                .about("Gives the bot a new token for the same bot. The saved one is kept unless its platform takes the new one. A bot that's on logs in with it")
                .with([own("bot"), field("token", "secret"), field("app-token", "secret").about("A Slack bot's app-level token (xapp-…), beside its bot token (xoxb-…). Only Slack bots have one").maybe()]),
            command("turn-on-bot").about("Logs the bot in. It stays on whenever Paperboard runs, until it's turned off").with([own("bot")]),
            command("turn-off-bot").about("Logs the bot out. It stays off until it's turned on again").with([own("bot")]),
            command("restart-bot").about("Logs a bot that's on out and back in").with([own("bot")]),
            command("delete-bot")
                .about("Removes the bot's commands from its platform, stops it, and removes it and its token from Bot Creator. Its flows stop working. If its platform won't take its commands off, the bot is kept")
                .with([own("bot")])
                .dangerous(),
            value("bots", "list<bot>").about("Every bot in Bot Creator, oldest first").changes(),
            value("bot", "bot").with([own("bot")]),
            value("invite-link", "url")
                .about("Adds a Discord bot to a server, asking for these permissions by Discord's names (SendMessages, ManageRoles...). Left out, it asks for the ones Bot Creator's Invite page starts with")
                .with([own("bot"), field("permissions", "list<text>").maybe()]),
            event("bot-added").tells([own("bot")]),
            event("bot-online").tells([own("bot")]),
            event("bot-offline").tells([own("bot"), text("error").about("None when it was turned off").maybe()]),
            event("bot-connection-failed").tells([own("bot"), text("error")]),
            event("bot-deleted").tells([text("name").about("What the bot was called")]),
        ],
    );
    all.add(
        "",
        [
            command("create-slash-command")
                .about("Adds a command to a bot and registers it with its platform. Its name is lowercase; required options come first. Server, options and DMs are Discord's. The bot's When /name Is Used starts a flow from it")
                .with([
                    text("name").longest(32),
                    own("bot"),
                    text("description").longest(100),
                    own("server").about("Left empty, it's in every server").maybe(),
                    field("options", "list<command-option>").maybe(),
                    flag("dms").about("Also usable by people who added the bot to their own account. Only for a command in every server"),
                ])
                .gives("slash-command"),
            command("delete-slash-command")
                .about("Removes the command from its bot and from its platform. Flows that start from it stop firing")
                .with([field("command", "slash-command")])
                .dangerous(),
            value("create-command-option", "command-option").about("Something Add Slash Command asks for. Its name is lowercase").with([
                text("type").one_of(["string", "integer", "number", "boolean", "user", "channel", "role", "mentionable"]),
                text("name").longest(32),
                text("description").longest(100),
                flag("required"),
            ]),
        ],
    );
}

fn discord(all: &mut Offer) {
    all.add(
        "discord",
        [
            kind("server", "text")
                .about("A Discord server, by its ID")
                .with([
                    text("name").asked(),
                    number("member-count").asked(),
                    field("owner", "user").asked(),
                    field("channels", "list<channel>").asked(),
                    field("roles", "list<role>").about("Highest first, without the everyone role").asked(),
                ])
                .listed(),
            kind("channel", "text")
                .about("A Discord channel or thread, by its ID")
                .with([
                    text("name").asked(),
                    text("kind").about("text, voice, category, announcement, stage, forum, media or other").asked(),
                    text("topic").about("None when it has none").maybe().asked(),
                    own("server").asked(),
                    text("mention").asked(),
                    field("pinned-messages", "list<message>").about("Newest pin first").asked(),
                ])
                .listed(),
            kind("user", "text").about("A Discord user, by their ID").with([
                text("username").asked(),
                text("display-name").asked(),
                flag("is-bot").asked(),
                field("avatar", "url").asked(),
                text("mention").asked(),
            ]),
            kind("member", "object").about("A user as a member of one server").with([
                own("user"),
                own("server"),
                text("nickname").about("None when they have none").maybe().asked(),
                text("display-name").asked(),
                field("roles", "list<role>").about("Highest first, without the everyone role").asked(),
                field("joined-at", "timestamp").asked(),
                flag("timed-out").asked(),
                flag("in-voice").asked(),
                field("voice-channel", "channel").asked(),
            ]),
            kind("role", "text")
                .about("A role in a Discord server, by its ID")
                .with([
                    text("name").asked(),
                    own("color").asked(),
                    own("server").asked(),
                    text("mention").asked(),
                    number("member-count").asked(),
                    field("members", "list<user>").about("The first 100").asked(),
                ])
                .listed(),
            kind("message", "object").about("A Discord message, by its ID and its channel").with([
                text("id"),
                own("channel"),
                text("content").asked(),
                field("author", "user").asked(),
                field("sent-at", "timestamp").asked(),
                field("link", "url").asked(),
                flag("pinned").asked(),
                field("reactions", "list<reaction>").asked(),
                own("poll").asked(),
            ]),
            kind("reaction", "object").about("One emoji on a message, how many reacted with it, and who (the first 100)").with([
                text("emoji"),
                number("count"),
                field("users", "list<user>"),
            ]),
            kind("poll", "object").with([text("question"), flag("closed"), field("answers", "list<poll-answer>")]),
            kind("poll-answer", "object").with([text("text"), number("votes")]),
            kind("interaction", "text").about("A slash command, click or form waiting for the bot's answer"),
            kind("embed", "object").about("A rich box of text for a message"),
            kind("component", "object").about("A button, a menu, or a row of them, for a message"),
            kind("text-field", "object").about("A question in a modal"),
        ],
    );
    all.add(
        "discord",
        [
            command("send-message").with([text("content").longest(2000), own("channel")]).with(parts()).gives("message"),
            command("reply-to-message").with([own("message"), text("content").longest(2000)]).with(parts()).gives("message"),
            command("send-dm")
                .about("Discord only lets a bot message people who share a server with it, or who installed it")
                .with([text("content").longest(2000), own("user")])
                .with(parts())
                .gives("message"),
            command("edit-message")
                .about("Edits a message the bot sent. What is left empty stays as it was")
                .with([own("message"), text("content").maybe().longest(2000)])
                .with(parts()),
            command("delete-message").with([own("message")]),
            command("purge-messages")
                .about("Deletes a channel's newest messages and gives how many went. Discord only bulk-deletes messages under two weeks old")
                .with([number("count").whole().within(1., 100.), own("channel")])
                .gives("number"),
            command("pin-message").with([own("message")]),
            command("unpin-message").with([own("message")]),
            command("crosspost-message").about("Publishes a message in an announcement channel to every server following it").with([own("message")]),
            command("send-poll")
                .with([
                    text("question").longest(300),
                    own("channel"),
                    field("answers", "list<text>"),
                    number("hours").whole().within(1., 768.),
                    flag("multiple").about("Each can give several answers"),
                ])
                .gives("message"),
            command("send-file")
                .about("Bot Creator downloads the file from its web address, which must be on the public internet, and uploads it to Discord; at most 10 MB unless the server is boosted")
                .with([own("url"), own("channel"), text("name").maybe(), text("content").maybe().longest(2000)])
                .gives("message"),
            command("show-typing").about("For about ten seconds, or until the bot sends a message").with([own("channel")]),
            value("message", "message").with([text("id"), own("channel")]),
            value("recent-messages", "list<message>").about("Oldest first").with([number("count").whole().within(1., 50.), own("channel")]),
            event("message-received").with([own("channel").narrows("channel")]).tells([
                own("message"),
                text("content"),
                field("author", "user"),
                own("channel"),
                own("server").about("None in a direct message").maybe(),
            ]),
            event("message-edited").with([own("channel").narrows("channel")]).tells([
                own("message"),
                text("content"),
                field("author", "user"),
                own("channel"),
                own("server").about("None in a direct message").maybe(),
            ]),
            event("message-deleted")
                .with([own("channel").narrows("channel")])
                .tells([own("message"), own("channel"), own("server").about("None in a direct message").maybe()]),
        ],
    );
    all.add(
        "discord",
        [
            command("add-reaction").with([own("message"), text("emoji")]),
            command("remove-reaction").about("Without a user, the emoji goes for everyone").with([text("emoji"), own("message"), own("user").maybe()]),
            event("reaction-added").with([text("emoji").narrows("emoji")]).tells([text("emoji"), own("user"), own("message"), own("channel")]),
            event("reaction-removed").with([text("emoji").narrows("emoji")]).tells([text("emoji"), own("user"), own("message"), own("channel")]),
        ],
    );
    all.add(
        "discord",
        [
            command("respond-to-interaction")
                .about("Answers a slash command, button, menu or modal. Responding again edits the answer")
                .with([own("interaction"), text("content").maybe().longest(2000)])
                .with(parts())
                .with([flag("ephemeral")]),
            command("follow-up-interaction")
                .about("Sends another message after the answer to an interaction")
                .with([own("interaction"), text("content").maybe().longest(2000)])
                .with(parts())
                .with([flag("ephemeral")])
                .gives("message"),
        ],
    );
    all.add(
        "discord",
        [
            command("show-modal")
                .about("Opens a form for whoever used a slash command, button or menu. It must be the first answer; the reply starts When a Modal Is Submitted")
                .with([
                text("title").longest(45),
                text("modal-id").longest(100),
                field("fields", "list<text-field>"),
                own("interaction"),
            ]),
            value("create-text-field", "text-field")
                .about("A question for Show Modal. Answers arrive in order as Answer to Field 1 to Answer to Field 5 of When a Modal Is Submitted. A length of 0 is no limit")
                .with([
                text("style").one_of(["short", "paragraph"]),
                text("label").longest(45),
                text("placeholder").maybe().longest(100),
                text("value").maybe().longest(4000),
                flag("required"),
                number("min-length").maybe().whole().within(0., 4000.),
                number("max-length").maybe().whole().within(0., 4000.),
            ]),
            event("modal-submitted")
                .about("Answer to Field 1 is the first text field's answer, and so on")
                .with([text("modal-id").narrows("modal-id")])
                .tells([text("modal-id"), own("interaction"), own("user"), own("channel"), own("server").about("None in a direct message").maybe()])
                .tells(fields(5)),
        ],
    );
    all.add(
        "discord",
        [
            command("create-channel").about("A topic is only for a text channel")
                .with([
                    text("kind").one_of(["text", "voice", "announcement", "category"]),
                    text("name").longest(100),
                    own("server").about("Needed only when the bot is in more than one server").maybe(),
                    text("topic").maybe().longest(1024),
                ])
                .gives("channel"),
            command("delete-channel").with([own("channel")]).dangerous(),
            command("rename-channel").about("Threads too").with([own("channel"), text("name").longest(100)]),
            command("set-channel-topic").about("An empty topic clears it").with([own("channel"), text("topic").maybe().longest(1024)]),
            command("set-slowmode")
                .about("How long each person waits between messages; 0 turns it off")
                .with([own("channel"), number("seconds").whole().within(0., 21600.)]),
            command("set-channel-permissions")
                .about("Discord's permission names, like ViewChannel, SendMessages or Connect. Role or User is a role, a user, or everyone (denying everyone SendMessages locks the channel). Permissions in no list stay as they are; Reset ones go back to the server's")
                .with([
                own("channel"),
                field("allow", "list<text>").maybe(),
                field("deny", "list<text>").maybe(),
                field("reset", "list<text>").maybe(),
                text("target"),
                text("reason").maybe().longest(512),
            ]),
            command("create-invite")
                .about("An invite that never expires; 0 uses is no limit")
                .with([own("channel"), number("uses").whole().within(0., 100.)])
                .gives("url"),
            event("channel-created").about("Threads start When a Thread Is Started").with([own("server").narrows("server")]).tells([
                own("channel"),
                text("name"),
                text("kind").about("text, voice, category, announcement, stage, forum, media or other"),
                own("server"),
            ]),
            event("channel-deleted")
                .about("The channel is gone, so only its name, kind and server can be read")
                .with([own("server").narrows("server")])
                .tells([
                own("channel"),
                text("name"),
                text("kind").about("text, voice, category, announcement, stage, forum, media or other"),
                own("server"),
            ]),
        ],
    );
    all.add(
        "discord",
        [
            command("create-thread").with([text("name").longest(100), own("message")]).gives("channel"),
            command("edit-thread").about("A locked thread only moderators can reopen").with([field("thread", "channel"), flag("archived"), flag("locked")]),
            command("start-channel-thread")
                .about("A thread with no message above it. Anyone in the channel can join a public one; a private one only has who's added")
                .with([flag("visibility").about("Whether it's private"), text("name").longest(100), own("channel")])
                .gives("channel"),
            command("create-forum-post")
                .about("A post in a forum or media channel: a thread that starts with this message")
                .with([text("title").longest(100), field("forum", "channel"), text("content").longest(2000)])
                .with(parts())
                .gives("channel"),
            command("add-thread-member").with([own("user"), field("thread", "channel")]),
            command("remove-thread-member").with([own("user"), field("thread", "channel")]),
            event("thread-created").with([own("channel").narrows("channel")]).tells([
                field("thread", "channel"),
                text("name"),
                own("channel").about("The channel it was started in"),
                field("owner", "user"),
                own("server"),
            ]),
        ],
    );
    all.add(
        "discord",
        [
            command("kick-member").with([
                own("user"),
                own("server").about("Needed only when the bot is in more than one server").maybe(),
                text("reason").maybe().longest(512),
            ]),
            command("ban-user")
                .with([
                    own("user"),
                    own("server").about("Needed only when the bot is in more than one server").maybe(),
                    number("days").whole().within(0., 7.),
                    text("reason").maybe().longest(512),
                ])
                .dangerous(),
            command("unban-user").with([own("user"), own("server").about("Needed only when the bot is in more than one server").maybe()]),
            command("timeout-member").about("At most 28 days (40320 minutes)").with([
                own("user"),
                own("server").about("Needed only when the bot is in more than one server").maybe(),
                number("minutes").whole().within(1., 40320.),
                text("reason").maybe().longest(512),
            ]),
            command("remove-timeout").with([
                own("user"),
                own("server").about("Needed only when the bot is in more than one server").maybe(),
                text("reason").maybe().longest(512),
            ]),
            command("set-nickname").about("An empty nickname clears it. The bot's own user renames the bot in that server").with([
                own("user"),
                own("server").about("Needed only when the bot is in more than one server").maybe(),
                text("nickname").maybe().longest(32),
                text("reason").maybe().longest(512),
            ]),
            command("move-member").about("Moves someone already in voice to another voice channel").with([own("user"), own("channel")]),
            command("disconnect-member").with([own("user"), own("server").about("Needed only when the bot is in more than one server").maybe()]),
            value("member", "member").with([own("user"), own("server").about("Needed only when the bot is in more than one server").maybe()]),
            value("find-members", "list<member>")
                .about("People whose username or nickname starts with the name, exact names first, at most 25. Without a server, every server the bot is in")
                .with([text("name"), own("server").about("Every server the bot is in, when left empty").maybe()]),
            event("member-joined").with([own("server").narrows("server")]).tells([own("member"), own("user"), own("server")]),
            event("member-left").with([own("server").narrows("server")]).tells([own("user"), own("server")]),
            event("member-banned").with([own("server").narrows("server")]).tells([
                own("user"),
                own("server"),
                text("reason").about("None when none was given").maybe(),
            ]),
            event("voice-changed").tells([
                own("member"),
                own("user"),
                own("channel").about("None when they left voice").maybe(),
                field("previous-channel", "channel").about("None when they just joined").maybe(),
                own("server"),
            ]),
            event("member-unbanned").with([own("server").narrows("server")]).tells([own("user"), own("server")]),
            event("nickname-changed").with([own("server").narrows("server")]).tells([
                own("member"),
                own("user"),
                own("server"),
                text("nickname").about("None when it was cleared").maybe(),
                text("previous-nickname").about("None when they had none").maybe(),
            ]),
        ],
    );
    all.add(
        "discord",
        [
            command("add-role").with([own("role"), own("user")]),
            command("remove-role").with([own("role"), own("user")]),
            command("create-role")
                .with([text("name").longest(100), own("color").maybe(), own("server").about("Needed only when the bot is in more than one server").maybe()])
                .gives("role"),
            command("delete-role").with([own("role")]).dangerous(),
            command("rename-role").with([own("role"), text("name").longest(100)]),
            command("set-role-color").with([own("role"), own("color")]),
            command("set-role-display").with([own("role"), flag("hoist").about("Shown apart from the others"), flag("mentionable")]),
            event("role-added").with([own("role").narrows("role")]).tells([own("member"), own("user"), own("role"), own("server")]),
            event("role-removed").with([own("role").narrows("role")]).tells([own("member"), own("user"), own("role"), own("server")]),
            event("member-roles-changed").about("Once for each change, however many roles it gave and took").with([own("server").narrows("server")]).tells([
                own("member"),
                own("user"),
                own("server"),
                field("added", "list<role>"),
                field("removed", "list<role>"),
            ]),
            event("role-created").with([own("server").narrows("server")]).tells([own("role"), text("name"), own("server")]),
            event("role-deleted").about("The role is gone, so only its name and server can be read").with([own("server").narrows("server")]).tells([
                own("role"),
                text("name"),
                own("server"),
            ]),
        ],
    );
    all.add(
        "discord",
        [
            command("create-event")
                .about("A server event people can say they're going to. In a voice or stage channel it needs only a start; anywhere else a location and an end. An end of 0 is none. Gives the event's link")
                .with([
                    text("name").longest(100),
                    field("start", "timestamp"),
                    field("end", "timestamp").maybe(),
                    own("channel").maybe(),
                    text("location").maybe().longest(100),
                    own("server").about("Needed only when the bot is in more than one server").maybe(),
                    text("description").maybe().longest(1000),
                ])
                .gives("url"),
            command("leave-server").about("The bot leaves the server. It can only come back through an invite link").with([own("server")]).dangerous(),
        ],
    );
    all.add(
        "discord",
        [
            command("set-activity").with([text("activity").longest(128), text("status").one_of(["online", "idle", "dnd", "invisible"])]),
            value("connected", "boolean").about("Whether the bot is online in Discord").changes(),
            value("servers", "list<server>").about("The servers the bot is in; none while it's offline").changes(),
            value("server-count", "number").changes(),
            value("bot-user", "user").about("The bot's own Discord user"),
            value("latency", "duration").about("How long Discord takes to answer the bot's heartbeat"),
            value("status", "text").about("online, connecting, offline or turned off").changes(),
            value("uptime", "duration").about("How long the bot has been online; 0 while it's offline"),
            event("bot-joined-server")
                .about("Someone added the bot to a server while it was online")
                .tells([own("server"), text("name").about("The server's name")]),
            event("bot-left-server")
                .about("It left, was removed, or the server was deleted. The bot can't see the server any more, so only its ID and name can be read")
                .tells([own("server"), text("name").about("The server's name; none when Discord didn't say").maybe()]),
            event("bot-ready").about("Each time the bot's connection to Discord goes live").tells([field("bot", "user")]),
            event("connection-failed").tells([text("error")]),
        ],
    );
    all.add("discord", uses());
    all.add(
        "discord",
        [value("create-embed", "embed").about("A rich box of text for Send, Reply, Respond or Follow Up").with([
            text("title").longest(256),
            text("description").maybe().longest(4096),
            own("color").maybe(),
            own("url").maybe(),
            text("footer").maybe().longest(2048),
            field("image", "url").maybe(),
        ])],
    );
    all.add(
        "discord",
        [
            value("create-button", "component")
                .about("A button for a message's Components. A click starts When a Button or Menu Is Used with its Component ID; a link button opens its link instead")
                .with([
                text("style").one_of(["primary", "secondary", "success", "danger", "link"]),
                text("label").longest(80),
                text("component-id").maybe().longest(100),
                own("url").maybe(),
                text("emoji").maybe(),
                flag("disabled"),
            ]),
            value("create-select-menu", "component")
                .about("A dropdown for a message's Components. It fills a row of its own; a pick starts When a Button or Menu Is Used with its Component ID. Options are only for a menu of options")
                .with([
                text("menu").one_of(["text", "user", "role", "channel"]),
                text("component-id").longest(100),
                field("options", "list<text>").maybe(),
                number("min-picks").one_of((1..=25).chain([0])),
                number("max-picks").one_of(1..=25),
                text("placeholder").maybe().longest(150),
            ]),
            value("create-interaction-row", "component")
                .about("Up to five buttons, or one select menu, on one row. Components before or after it go on their own rows")
                .with([field("components", "list<component>")]),
            event("component-used")
                .about("A click on a button, or a pick from a menu, of a message this bot sent. Answer it with Respond to Interaction")
                .with([text("component-id").narrows("component-id")])
                .tells([
                text("component-id"),
                own("interaction"),
                own("user"),
                own("channel"),
                own("server").about("None in a direct message").maybe(),
                own("message"),
                text("pick").about("The first pick; none for a button").maybe(),
                field("picks", "list<text>").about("Every pick; none for a button"),
            ]),
        ],
    );
}

fn telegram(all: &mut Offer) {
    all.add(
        "telegram",
        [
            kind("telegram-chat", "text")
                .about("A Telegram chat (private, group, supergroup or channel), by its ID")
                .with([
                    text("name").about("A group's title, or the person's name in a private chat").asked(),
                    text("kind").about("private, group, supergroup or channel").asked(),
                    text("username").about("None when it has none").maybe().asked(),
                    text("description").about("None when it has none").maybe().asked(),
                    number("member-count").asked(),
                    field("link", "url").about("None for a chat without a public username").maybe().asked(),
                ])
                .listed(),
            kind("telegram-user", "text").about("A Telegram user, by their ID. The bot can look up only people who have talked to it").with([
                text("name").asked(),
                text("username").about("None when they have none").maybe().asked(),
                field("link", "url").about("Opens their profile in Telegram").asked(),
            ]),
            kind("telegram-message", "object")
                .about("A Telegram message, by its ID and its chat. Telegram doesn't let a bot read a message again, so only these can be read")
                .with([text("id"), telegram_own("chat"), field("link", "url").about("Only supergroups and channels have message links").maybe().asked()]),
            kind("telegram-press", "text").about("A press on one of the bot's buttons, waiting for its answer"),
            kind("telegram-button", "object").about("A button, or a row of them, under a Telegram message"),
        ],
    );
    all.add(
        "telegram",
        [
            command("send-message")
                .with([
                    text("text").longest(4096),
                    telegram_own("chat"),
                    text("format").one_of(["plain", "Markdown", "HTML"]),
                    field("buttons", "list<telegram-button>").maybe(),
                    number("topic").about("A forum topic's ID; none for the chat itself").maybe().whole().least(0.),
                ])
                .gives("telegram-message"),
            command("reply-to-message")
                .with([
                    telegram_own("message"),
                    text("text").longest(4096),
                    text("format").one_of(["plain", "Markdown", "HTML"]),
                    field("buttons", "list<telegram-button>").maybe(),
                ])
                .gives("telegram-message"),
            command("edit-message").about("Edits a message the bot sent. Without buttons, its buttons go").with([
                telegram_own("message"),
                text("text").longest(4096),
                text("format").one_of(["plain", "Markdown", "HTML"]),
                field("buttons", "list<telegram-button>").maybe(),
            ]),
            command("delete-message")
                .about("The bot's own messages, or anyone's where it's an admin. Telegram only deletes messages under two days old")
                .with([telegram_own("message")]),
            command("forward-message").with([telegram_own("message"), telegram_own("chat")]).gives("telegram-message"),
            command("pin-message")
                .about("In a group the bot must be an admin that can pin")
                .with([telegram_own("message"), flag("notify").about("Telling everyone")]),
            command("unpin-message").with([telegram_own("message")]),
            command("send-photo")
                .about("Telegram downloads the photo from its web address itself: at most 5 MB, on the public internet")
                .with([own("url"), telegram_own("chat"), text("caption").maybe().longest(1024)])
                .gives("telegram-message"),
            command("send-file")
                .about("Telegram downloads the file from its web address itself: at most 20 MB, on the public internet")
                .with([own("url"), telegram_own("chat"), text("caption").maybe().longest(1024)])
                .gives("telegram-message"),
            command("send-location")
                .with([number("latitude").within(-90., 90.), number("longitude").within(-180., 180.), telegram_own("chat")])
                .gives("telegram-message"),
            command("send-dice")
                .about("Telegram rolls it, animated, and gives what it landed on: 1 to 6, or 1 to 64 for the slot machine")
                .with([text("emoji").one_of(["🎲", "🎯", "🏀", "⚽", "🎳", "🎰"]), telegram_own("chat")])
                .gives("number"),
            command("show-typing").about("For about five seconds, or until the bot sends a message").with([telegram_own("chat")]),
            command("send-poll")
                .with([
                    text("question").longest(300),
                    telegram_own("chat"),
                    field("answers", "list<text>").about("2 to 10"),
                    flag("anonymous"),
                    flag("multiple").about("Each can give several answers"),
                ])
                .gives("telegram-message"),
            command("send-quiz")
                .about("A poll with one right answer, counted from 1. The explanation shows to whoever picks a wrong one")
                .with([
                    text("question").longest(300),
                    telegram_own("chat"),
                    field("answers", "list<text>").about("2 to 10"),
                    number("correct").whole().within(1., 10.),
                    text("explanation").maybe().longest(200),
                    flag("anonymous"),
                ])
                .gives("telegram-message"),
            event("message-received").with([telegram_own("chat").narrows("chat")]).tells([
                telegram_own("message"),
                text("text").about("A photo's or file's caption; none for a message with neither").maybe(),
                field("author", "telegram-user"),
                telegram_own("chat"),
                field("replying-to", "telegram-message").about("None when it isn't a reply").maybe(),
                number("topic").about("The forum topic it's in; none outside a forum's topics").maybe(),
            ]),
            event("message-edited").with([telegram_own("chat").narrows("chat")]).tells([
                telegram_own("message"),
                text("text").about("A photo's or file's caption; none for a message with neither").maybe(),
                field("author", "telegram-user"),
                telegram_own("chat"),
                field("replying-to", "telegram-message").about("None when it isn't a reply").maybe(),
                number("topic").about("The forum topic it's in; none outside a forum's topics").maybe(),
            ]),
            event("poll-answered")
                .about("Telegram only tells the bot about polls that aren't anonymous. Chosen numbers count from 1; none when the answer was taken back")
                .tells([
                    telegram_own("user"),
                    field("poll", "telegram-message").about("None for a poll the bot didn't send since Bot Creator started").maybe(),
                    field("choices", "list<number>"),
                    field("answers", "list<text>").about("The choices' text; none for a poll the bot didn't send since Bot Creator started"),
                ]),
        ],
    );
    all.add(
        "telegram",
        [
            command("add-reaction")
                .about("One of the emoji Telegram allows as a reaction. It replaces the bot's earlier reaction")
                .with([telegram_own("message"), text("emoji")]),
            event("reaction-added").about("Telegram only tells a bot that is an admin of the chat").with([text("emoji").narrows("emoji")]).tells([
                text("emoji"),
                telegram_own("user"),
                telegram_own("message"),
                telegram_own("chat"),
            ]),
            event("reaction-removed").about("Telegram only tells a bot that is an admin of the chat").with([text("emoji").narrows("emoji")]).tells([
                text("emoji"),
                telegram_own("user"),
                telegram_own("message"),
                telegram_own("chat"),
            ]),
        ],
    );
    all.add(
        "telegram",
        [
            command("answer-button-press")
                .about("Shows a short note, or an alert they close, to whoever pressed. A press no flow answers in 2.5 seconds is answered for it")
                .with([telegram_own("press"), text("text").maybe().longest(200), flag("alert").about("As an alert, not a note")]),
            command("ask-for-reply")
                .about("Opens a reply to this message on their keyboard; their answer arrives as a message replying to it")
                .with([text("text").longest(4096), telegram_own("chat"), text("hint").maybe().longest(64)])
                .gives("telegram-message"),
            command("show-reply-keyboard")
                .about("Buttons in place of their keyboard, one per row; pressing one sends its text as a message")
                .with([text("text").longest(4096), telegram_own("chat"), field("keys", "list<text>"), flag("one-time").about("Hidden once used")])
                .gives("telegram-message"),
            command("hide-reply-keyboard")
                .about("Telegram hides it with a message")
                .with([text("text").longest(4096), telegram_own("chat")])
                .gives("telegram-message"),
            value("create-button", "telegram-button")
                .about("A button under a message. A press starts When a Button Is Pressed with its Button ID; a link button opens its link instead")
                .with([text("label").longest(64), text("button-id").maybe().longest(64), own("url").maybe()]),
            value("create-button-row", "telegram-button")
                .about("Buttons side by side on one row. Any other button goes on a row of its own")
                .with([field("buttons", "list<telegram-button>")]),
            event("button-pressed")
                .about("A press on a button of a message this bot sent. Answer it with Answer Button Press; one no flow answers is answered for it")
                .with([text("button-id").narrows("button-id")])
                .tells([
                    text("button-id"),
                    telegram_own("press"),
                    telegram_own("user"),
                    telegram_own("chat").about("None for a button on an inline message").maybe(),
                    telegram_own("message").about("None for a button on an inline message").maybe(),
                ]),
        ],
    );
    all.add(
        "telegram",
        [
            command("ban-user")
                .about("They leave the group and can't come back until they're unbanned. The bot must be an admin")
                .with([telegram_own("user"), telegram_own("chat")]),
            command("unban-user").about("They can join again by a link; they aren't added back").with([telegram_own("user"), telegram_own("chat")]),
            command("restrict-user")
                .about("They can read but not send anything, for at most a year (525600 minutes). Only in supergroups")
                .with([telegram_own("user"), telegram_own("chat"), number("minutes").whole().within(1., 525600.)]),
            command("unrestrict-user")
                .about("Lifts every restriction on them; the group's own rules still apply")
                .with([telegram_own("user"), telegram_own("chat")]),
            command("promote-user")
                .about("They can manage the chat, delete messages, restrict members, invite, pin and manage topics, but not change the chat's info or make admins. A title shows only in supergroups")
                .with([telegram_own("user"), telegram_own("chat"), text("title").maybe().longest(16)]),
            command("approve-join-request").with([telegram_own("user"), telegram_own("chat")]),
            command("decline-join-request").with([telegram_own("user"), telegram_own("chat")]),
            event("member-joined").with([telegram_own("chat").narrows("chat")]).tells([telegram_own("user"), telegram_own("chat")]),
            event("member-left").with([telegram_own("chat").narrows("chat")]).tells([telegram_own("user"), telegram_own("chat")]),
            event("join-requested")
                .about("For a chat whose invite link needs approval. Answer with Approve or Decline Join Request; the bot must be an admin")
                .with([telegram_own("chat").narrows("chat")])
                .tells([
                telegram_own("user"),
                telegram_own("chat"),
                text("bio").about("None when they have none").maybe(),
            ]),
        ],
    );
    all.add(
        "telegram",
        [
            command("set-chat-title").with([telegram_own("chat"), text("title").longest(128)]),
            command("set-chat-description").about("An empty description clears it").with([telegram_own("chat"), text("description").maybe().longest(255)]),
            command("create-invite-link")
                .about("A limit of 0 is no limit, and 0 hours never expires. The bot must be an admin that can invite")
                .with([
                    text("name").maybe().longest(32),
                    telegram_own("chat"),
                    number("limit").whole().within(0., 99999.),
                    number("hours").whole().within(0., 8760.),
                ])
                .gives("url"),
            command("leave-chat").with([telegram_own("chat")]).dangerous(),
            command("create-topic")
                .about("In a forum supergroup, where the bot is an admin that can manage topics. Gives the topic's ID")
                .with([text("name").longest(128), telegram_own("chat")])
                .gives("number"),
            command("close-topic").with([number("topic").whole().least(1.), telegram_own("chat")]),
            command("rename-topic").with([number("topic").whole().least(1.), telegram_own("chat"), text("name").longest(128)]),
            value("chat-member-count", "number").with([telegram_own("chat")]),
        ],
    );
    all.add(
        "telegram",
        [
            value("username", "text").about("Without the @"),
            value("start-link", "url")
                .about("Opens a chat with the bot and starts it with the payload: When Someone Starts the Bot gets it. 1 to 64 letters, digits, _ and -")
                .with([text("payload").longest(64)]),
            value("add-to-group-link", "url").about("Opens Telegram's group picker to add the bot"),
            value("status", "text").about("online, connecting, offline or turned off").changes(),
            value("uptime", "duration").about("How long the bot has been online; 0 while it's offline"),
            event("bot-started").about("Someone pressed Start, or opened the bot's start link. Payload is what the link carried").tells([
                telegram_own("user"),
                telegram_own("chat"),
                text("payload").about("The text after /start; none when there was none").maybe(),
            ]),
            event("bot-added").tells([telegram_own("chat"), field("by", "telegram-user")]),
            event("bot-removed").about("It left, was removed, or was blocked in a private chat").tells([telegram_own("chat"), field("by", "telegram-user")]),
            event("bot-ready").about("Each time the bot logs in to Telegram").tells([text("username")]),
            event("connection-failed").tells([text("error")]),
        ],
    );
    all.add("telegram", uses());
}

fn slack(all: &mut Offer) {
    all.add(
        "slack",
        [
            kind("slack-channel", "text")
                .about("A Slack channel or direct message, by its ID")
                .with([
                    text("name").about("None for a direct message").maybe().asked(),
                    text("topic").about("None when it has none").maybe().asked(),
                    text("purpose").about("None when it has none").maybe().asked(),
                    number("member-count").asked(),
                    flag("private").asked(),
                    text("mention").asked(),
                ])
                .listed(),
            kind("slack-user", "text").about("A Slack user, by their ID").with([
                text("name").asked(),
                text("display-name").about("Their display name, or their full name when they set none").asked(),
                flag("is-bot").asked(),
                field("avatar", "url").about("None when Slack has none").maybe().asked(),
                text("mention").asked(),
            ]),
            kind("slack-message", "object").about("A Slack message, by its timestamp ID and its channel").with([
                text("id"),
                slack_own("channel"),
                text("text").asked(),
                field("author", "slack-user").about("None for a message an app posted without a user").maybe().asked(),
                field("link", "url").asked(),
            ]),
            kind("slack-interaction", "text").about("A command, button, shortcut or modal waiting for the bot's answer"),
            kind("slack-button", "object").about("A button under a Slack message"),
            kind("slack-text-field", "object").about("A question in a Slack modal"),
        ],
    );
    all.add(
        "slack",
        [
            command("send-message")
                .about("The bot must be in the channel, or the channel public")
                .with([text("text").longest(4000), slack_own("channel"), field("buttons", "list<slack-button>").maybe()])
                .gives("slack-message"),
            command("reply-in-thread")
                .with([slack_own("message"), text("text").longest(4000), flag("broadcast").about("Also sent to the channel")])
                .gives("slack-message"),
            command("send-ephemeral").about("Only they see it, until they reload Slack. It can't be edited or deleted afterwards").with([
                text("text").longest(4000),
                slack_own("user"),
                slack_own("channel"),
            ]),
            command("send-dm").with([text("text").longest(4000), slack_own("user"), field("buttons", "list<slack-button>").maybe()]).gives("slack-message"),
            command("edit-message").about("Edits a message the bot sent. Without buttons, its buttons go").with([
                slack_own("message"),
                text("text").longest(4000),
                field("buttons", "list<slack-button>").maybe(),
            ]),
            command("delete-message").about("A message the bot sent").with([slack_own("message")]),
            command("schedule-message")
                .about("Slack sends it at the time, even while Paperboard is off: at most 120 days ahead. Gives its scheduled ID")
                .with([text("text").longest(4000), slack_own("channel"), field("at", "timestamp")])
                .gives("text"),
            command("pin-message").with([slack_own("message")]),
            command("unpin-message").with([slack_own("message")]),
            event("message-received").with([slack_own("channel").narrows("channel")]).tells([
                slack_own("message"),
                text("text"),
                field("author", "slack-user"),
                slack_own("channel"),
                field("thread", "slack-message").about("The message the thread started from; none outside a thread").maybe(),
            ]),
            event("message-edited").with([slack_own("channel").narrows("channel")]).tells([
                slack_own("message"),
                text("text"),
                field("author", "slack-user"),
                slack_own("channel"),
                field("thread", "slack-message").about("The message the thread started from; none outside a thread").maybe(),
            ]),
            event("message-deleted").with([slack_own("channel").narrows("channel")]).tells([slack_own("message"), slack_own("channel")]),
            event("bot-mentioned").with([slack_own("channel").narrows("channel")]).tells([
                slack_own("message"),
                text("text"),
                field("author", "slack-user"),
                slack_own("channel"),
                field("thread", "slack-message").about("The message the thread started from; none outside a thread").maybe(),
            ]),
        ],
    );
    all.add(
        "slack",
        [
            command("add-reaction").with([slack_own("message"), text("emoji").about("Its name, as thumbsup")]),
            command("remove-reaction").about("The bot's own reaction").with([text("emoji").about("Its name, as thumbsup"), slack_own("message")]),
            event("reaction-added").with([text("emoji").narrows("emoji")]).tells([
                text("emoji").about("Its name, as thumbsup"),
                slack_own("user"),
                slack_own("message"),
                slack_own("channel"),
            ]),
            event("reaction-removed").with([text("emoji").narrows("emoji")]).tells([
                text("emoji").about("Its name, as thumbsup"),
                slack_own("user"),
                slack_own("message"),
                slack_own("channel"),
            ]),
        ],
    );
    all.add(
        "slack",
        [command("respond-to-interaction")
            .about("Answers a command, button or message shortcut, for 30 minutes after it, at most five times. Replacing edits the message the button was on")
            .with([
                slack_own("interaction"),
                text("text").longest(4000),
                field("buttons", "list<slack-button>").maybe(),
                flag("ephemeral"),
                flag("replace").about("In place of the original"),
            ])],
    );
    all.add(
        "slack",
        [
            command("open-modal")
                .about("Opens a form for whoever used a command, button or shortcut, within 3 seconds of it. Up to 10 text fields; the answer starts When a Modal Is Submitted")
                .with([
                text("title").longest(24),
                text("callback-id").longest(255),
                field("fields", "list<slack-text-field>"),
                slack_own("interaction"),
            ]),
            value("create-text-field", "slack-text-field")
                .about("A question for Open Modal. Answers arrive in order as Answer to Field 1 to Answer to Field 10 of When a Modal Is Submitted")
                .with([
                flag("style").about("A paragraph, not one line"),
                text("label").longest(2000),
                text("hint").maybe().longest(150),
                flag("required"),
            ]),
            event("modal-submitted").about("Answer to Field 1 is the first text field's answer, and so on")
                .with([text("callback-id").narrows("callback-id")])
                .tells([text("callback-id"), slack_own("interaction"), slack_own("user")])
                .tells(fields(10)),
        ],
    );
    all.add(
        "slack",
        [
            command("create-channel")
                .about("Lowercase letters, numbers, hyphens and underscores, at most 80")
                .with([flag("kind").about("Whether it's private"), text("name").longest(80)])
                .gives("slack-channel"),
            command("archive-channel").with([slack_own("channel")]),
            command("invite-to-channel").about("The bot must be in the channel").with([slack_own("user"), slack_own("channel")]),
            command("remove-from-channel").with([slack_own("user"), slack_own("channel")]),
            command("set-channel-topic").about("An empty topic clears it").with([slack_own("channel"), text("topic").maybe().longest(250)]),
            command("set-channel-purpose")
                .about("Slack calls it the channel's purpose. An empty one clears it")
                .with([slack_own("channel"), text("purpose").maybe().longest(250)]),
            event("channel-created").tells([slack_own("channel"), text("name"), field("creator", "slack-user")]),
        ],
    );
    all.add(
        "slack",
        [
            value("status", "text").about("online, connecting, offline or turned off").changes(),
            value("uptime", "duration").about("How long the bot has been online; 0 while it's offline"),
            value("workspace", "text").about("The Slack workspace the bot is in"),
            event("bot-added").tells([slack_own("channel"), field("by", "slack-user").about("None when it joined by itself").maybe()]),
            event("bot-removed").about("It left, or was removed").tells([slack_own("channel")]),
            event("bot-ready").about("Each time the bot logs in to Slack").tells([field("bot", "slack-user")]),
            event("connection-failed").tells([text("error")]),
        ],
    );
    all.add("slack", uses());
    all.add(
        "slack",
        [
            event("shortcut-used")
                .about("A global shortcut, from Slack's shortcut menu. Add it with its Callback ID in the app's Interactivity settings")
                .with([text("callback-id").narrows("callback-id")])
                .tells([text("callback-id"), slack_own("interaction"), slack_own("user")]),
            event("message-shortcut-used")
                .about("A shortcut from a message's menu. Add it with its Callback ID in the app's Interactivity settings")
                .with([text("callback-id").narrows("callback-id")])
                .tells([text("callback-id"), slack_own("interaction"), slack_own("user"), slack_own("message"), slack_own("channel")]),
        ],
    );
    all.add(
        "slack",
        [
            value("create-button", "slack-button")
                .about("A button under a message. A click starts When a Button Is Used with its Action ID; a link button opens its link too")
                .with([text("style").one_of(["default", "primary", "danger"]), text("label").longest(75), text("action-id").longest(255), own("url").maybe()]),
            event("button-used")
                .about("A click on a button of a message this bot sent. Answer it with Respond to Interaction")
                .with([text("action-id").narrows("action-id")])
                .tells([
                    text("action-id"),
                    slack_own("interaction"),
                    slack_own("user"),
                    slack_own("channel").about("None for a button in a modal").maybe(),
                    slack_own("message").about("None for a button in a modal").maybe(),
                ]),
        ],
    );
    all.add(
        "slack",
        [
            event("member-joined").with([slack_own("channel").narrows("channel")]).tells([slack_own("user"), slack_own("channel")]),
            event("member-left").with([slack_own("channel").narrows("channel")]).tells([slack_own("user"), slack_own("channel")]),
        ],
    );
}

#[cfg(test)]
mod tests {
    use botcreator::commands::CommandOption;

    use super::*;

    #[test]
    fn they_are_whole() {
        let option = CommandOption { name: "who_else".into(), description: "Who".into(), r#type: OptionType::User, ..Default::default() };
        let command = Command { name: "roll_dice".into(), scope: GLOBAL.into(), options: vec![option], ..Default::default() };
        let bot = Bot {
            id: "b-1".into(),
            platform: Platform::Discord,
            name: "Helper".into(),
            avatar: String::new(),
            application_id: String::new(),
            enabled: true,
            commands: vec![command],
            created_at: 0,
        };
        let all = offer(std::slice::from_ref(&bot), "en");
        assert_eq!(all.mistakes(), Vec::<String>::new());
        let own = all.blocks.iter().find(|own| own.set == "b-1").unwrap();
        assert_eq!((own.id.as_str(), own.fields[4].key.as_str(), own.fields[4].maybe), ("slash-roll-dice-1b8ce6d725", "option-who-else", true));
    }
}
