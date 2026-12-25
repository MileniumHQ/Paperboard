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
        all.add("slash-commands", "terminal", &bot.id, bot.commands.iter().map(|own| used(bot.platform, own, lang)));
        let sets = vec![bot.platform.id().into(), bot.id.clone()];
        all.projects.push(Project { id: bot.id.clone(), name: bot.name.clone(), icon: "smart_toy".into(), image: String::new(), sets });
    }
    let choices = || bots.iter().map(|own| Choice { label: own.name.clone(), value: own.id.clone().into() });
    all.widgets = vec![widget(STATUS, &[(1, 1), (2, 1)]).asks(BOT, choices()), widget(ACTIVITY, &[(2, 2)]).asks(BOT, choices())];
    all.say(lang, &WORDS)
}

/// The event of one of a bot's commands.
fn used(platform: Platform, own_command: &Command, lang: &str) -> Block {
    let say = |key: &str| WORDS.get(lang, &format!("blocks.{}.used.{key}", platform.id()), &[("name", &own_command.name)]);
    let is_global = own_command.scope == GLOBAL;
    let (name, description) = match platform {
        Platform::Discord if !is_global => ("nameInServer", "descriptionOneServer"),
        Platform::Discord if own_command.user_install => ("name", "descriptionEverywhere"),
        Platform::Discord => ("name", "descriptionAnyServer"),
        _ => ("name", "description"),
    };
    let block = Block { name: say(name), description: say(description), ..event(&command_event(own_command)).icon("terminal") };
    let typed = || Field { description: WORDS.get(lang, "blocks.noArguments", &[]), ..text("arguments") };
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
                let description = if own.required { own.description.clone() } else { WORDS.get(lang, "blocks.notGiven", &[("description", &own.description)]) };
                Field { name: own.name.clone(), description, maybe: !own.required, ..field(&key, kind) }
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
        value("commands-last-day", "number").icon("bar_chart"),
        value("command-uses", "number").icon("tag").with([text("command").asks()]),
        value("command-last-used", "timestamp").icon("history").with([text("command").asks()]),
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
        "",
        "",
        [
            kind("bot", "text")
                .icon("smart_toy")
                .with([
                    text("name").asked(),
                    text("platform").asked(),
                    flag("online").asked(),
                    flag("turned-on").asked(),
                    text("status").asked(),
                    text("error").maybe().asked(),
                    own("user").maybe().asked(),
                    field("avatar", "url").maybe().asked(),
                    field("servers", "list<server>").asked(),
                    number("server-count").asked(),
                    field("slash-commands", "list<slash-command>").asked(),
                    field("uptime", "duration").asked(),
                    field("added", "timestamp").asked(),
                    field("user-install-link", "url").maybe().asked(),
                ])
                .listed(),
            kind("slash-command", "object").icon("terminal").with([
                text("name"),
                text("description"),
                own("bot"),
                own("server").maybe(),
                flag("usable-in-dms"),
            ]),
            kind("command-option", "object").icon("tune").with([text("name"), text("description"), text("type"), flag("required")]),
        ],
    );
    all.add(
        "bots",
        "smart_toy",
        "",
        [
            command("add-bot")
                .icon("add")
                .with([text("platform").one_of(["discord", "telegram", "slack"]), field("token", "secret"), field("app-token", "secret").maybe()])
                .gives("bot"),
            command("replace-bot-token").icon("key").with([own("bot"), field("token", "secret"), field("app-token", "secret").maybe()]),
            command("turn-on-bot").icon("power").with([own("bot")]),
            command("turn-off-bot").icon("power_settings_new").with([own("bot")]),
            command("restart-bot").icon("restart_alt").with([own("bot")]),
            command("delete-bot").icon("delete").with([own("bot")]).dangerous(),
            value("bots", "list<bot>").icon("smart_toy").changes(),
            value("bot", "bot").icon("smart_toy").with([own("bot")]),
            value("invite-link", "url").icon("link").with([own("bot"), field("permissions", "list<text>").maybe()]),
            event("bot-added").icon("add").tells([own("bot")]),
            event("bot-online").icon("wifi").tells([own("bot")]),
            event("bot-offline").icon("wifi_off").tells([own("bot"), text("error").maybe()]),
            event("bot-connection-failed").icon("error").tells([own("bot"), text("error")]),
            event("bot-deleted").icon("delete").tells([text("name")]),
        ],
    );
    all.add(
        "slash-commands",
        "terminal",
        "",
        [
            command("create-slash-command")
                .icon("terminal")
                .with([
                    text("name").longest(32),
                    own("bot"),
                    text("description").longest(100),
                    own("server").maybe(),
                    field("options", "list<command-option>").maybe(),
                    flag("dms").one_of([false, true]),
                ])
                .gives("slash-command"),
            command("delete-slash-command").icon("delete").with([field("command", "slash-command")]).dangerous(),
            value("create-command-option", "command-option").icon("tune").with([
                text("type").one_of(["string", "integer", "number", "boolean", "user", "channel", "role", "mentionable"]),
                text("name").longest(32),
                text("description").longest(100),
                flag("required").one_of([true, false]),
            ]),
        ],
    );
}

fn discord(all: &mut Offer) {
    all.add(
        "",
        "",
        "discord",
        [
            kind("server", "text")
                .icon("dns")
                .with([
                    text("name").asked(),
                    number("member-count").asked(),
                    field("owner", "user").asked(),
                    field("channels", "list<channel>").asked(),
                    field("roles", "list<role>").asked(),
                ])
                .listed(),
            kind("channel", "text")
                .icon("tag")
                .with([
                    text("name").asked(),
                    text("kind").asked(),
                    text("topic").maybe().asked(),
                    own("server").asked(),
                    text("mention").asked(),
                    field("pinned-messages", "list<message>").asked(),
                ])
                .listed(),
            kind("user", "text").icon("person").with([
                text("username").asked(),
                text("display-name").asked(),
                flag("is-bot").asked(),
                field("avatar", "url").asked(),
                text("mention").asked(),
            ]),
            kind("member", "object").icon("badge").with([
                own("user"),
                own("server"),
                text("nickname").maybe().asked(),
                text("display-name").asked(),
                field("roles", "list<role>").asked(),
                field("joined-at", "timestamp").asked(),
                flag("timed-out").asked(),
                flag("in-voice").asked(),
                field("voice-channel", "channel").asked(),
            ]),
            kind("role", "text")
                .icon("workspace_premium")
                .with([
                    text("name").asked(),
                    own("color").asked(),
                    own("server").asked(),
                    text("mention").asked(),
                    number("member-count").asked(),
                    field("members", "list<user>").asked(),
                ])
                .listed(),
            kind("message", "object").icon("chat").with([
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
            kind("reaction", "object").icon("add_reaction").with([text("emoji"), number("count"), field("users", "list<user>")]),
            kind("poll", "object").icon("ballot").with([text("question"), flag("closed"), field("answers", "list<poll-answer>")]),
            kind("poll-answer", "object").icon("how_to_vote").with([text("text"), number("votes")]),
            kind("interaction", "text").icon("reply"),
            kind("embed", "object").icon("article"),
            kind("component", "object").icon("smart_button"),
            kind("text-field", "object").icon("text_fields"),
        ],
    );
    all.add(
        "messages",
        "chat",
        "discord",
        [
            command("send-message").icon("send").with([text("content").longest(2000), own("channel")]).with(parts()).gives("message"),
            command("reply-to-message").icon("reply").with([own("message"), text("content").longest(2000)]).with(parts()).gives("message"),
            command("send-dm").icon("person").with([text("content").longest(2000), own("user")]).with(parts()).gives("message"),
            command("edit-message").icon("edit").with([own("message"), text("content").maybe().longest(2000)]).with(parts()),
            command("delete-message").icon("delete").with([own("message")]),
            command("purge-messages").icon("delete_sweep").with([number("count").whole().within(1., 100.), own("channel")]).gives("number"),
            command("pin-message").icon("push_pin").with([own("message")]),
            command("unpin-message").icon("keep_off").with([own("message")]),
            command("crosspost-message").icon("podcasts").with([own("message")]),
            command("send-poll")
                .icon("ballot")
                .with([
                    text("question").longest(300),
                    own("channel"),
                    field("answers", "list<text>"),
                    number("hours").whole().within(1., 768.),
                    flag("multiple").one_of([false, true]),
                ])
                .gives("message"),
            command("send-file")
                .icon("attach_file")
                .with([own("url"), own("channel"), text("name").maybe(), text("content").maybe().longest(2000)])
                .gives("message"),
            command("show-typing").icon("more_horiz").with([own("channel")]),
            value("message", "message").icon("chat").with([text("id"), own("channel")]),
            value("recent-messages", "list<message>").icon("forum").with([number("count").whole().within(1., 50.), own("channel")]),
            event("message-received").icon("chat").with([own("channel").narrows("channel")]).tells([
                own("message"),
                text("content"),
                field("author", "user"),
                own("channel"),
                own("server").maybe(),
            ]),
            event("message-edited").icon("edit_note").with([own("channel").narrows("channel")]).tells([
                own("message"),
                text("content"),
                field("author", "user"),
                own("channel"),
                own("server").maybe(),
            ]),
            event("message-deleted").icon("delete").with([own("channel").narrows("channel")]).tells([own("message"), own("channel"), own("server").maybe()]),
        ],
    );
    all.add(
        "reactions",
        "add_reaction",
        "discord",
        [
            command("add-reaction").icon("add_reaction").with([own("message"), text("emoji")]),
            command("remove-reaction").icon("heart_broken").with([text("emoji"), own("message"), own("user").maybe()]),
            event("reaction-added").icon("add_reaction").with([text("emoji").narrows("emoji")]).tells([
                text("emoji"),
                own("user"),
                own("message"),
                own("channel"),
            ]),
            event("reaction-removed").icon("heart_broken").with([text("emoji").narrows("emoji")]).tells([
                text("emoji"),
                own("user"),
                own("message"),
                own("channel"),
            ]),
        ],
    );
    all.add(
        "responses",
        "reply",
        "discord",
        [
            command("respond-to-interaction")
                .icon("reply")
                .with([own("interaction"), text("content").maybe().longest(2000)])
                .with(parts())
                .with([flag("ephemeral").one_of([false, true])]),
            command("follow-up-interaction")
                .icon("forward")
                .with([own("interaction"), text("content").maybe().longest(2000)])
                .with(parts())
                .with([flag("ephemeral").one_of([false, true])])
                .gives("message"),
        ],
    );
    all.add(
        "modals",
        "dialogs",
        "discord",
        [
            command("show-modal").icon("dynamic_form").with([
                text("title").longest(45),
                text("modal-id").longest(100),
                field("fields", "list<text-field>"),
                own("interaction"),
            ]),
            value("create-text-field", "text-field").icon("text_fields").with([
                text("style").one_of(["short", "paragraph"]),
                text("label").longest(45),
                text("placeholder").maybe().longest(100),
                text("value").maybe().longest(4000),
                flag("required").one_of([true, false]),
                number("min-length").maybe().whole().within(0., 4000.),
                number("max-length").maybe().whole().within(0., 4000.),
            ]),
            event("modal-submitted")
                .icon("dynamic_form")
                .with([text("modal-id").narrows("modal-id")])
                .tells([text("modal-id"), own("interaction"), own("user"), own("channel"), own("server").maybe()])
                .tells(fields(5)),
        ],
    );
    all.add(
        "channels",
        "tag",
        "discord",
        [
            command("create-channel")
                .icon("add_comment")
                .with([
                    text("kind").one_of(["text", "voice", "announcement", "category"]),
                    text("name").longest(100),
                    own("server").maybe(),
                    text("topic").maybe().longest(1024),
                ])
                .gives("channel"),
            command("delete-channel").icon("delete_forever").with([own("channel")]).dangerous(),
            command("rename-channel").icon("edit").with([own("channel"), text("name").longest(100)]),
            command("set-channel-topic").icon("subject").with([own("channel"), text("topic").maybe().longest(1024)]),
            command("set-slowmode").icon("hourglass").with([own("channel"), number("seconds").whole().within(0., 21600.)]),
            command("set-channel-permissions").icon("lock").with([
                own("channel"),
                field("allow", "list<text>").maybe(),
                field("deny", "list<text>").maybe(),
                field("reset", "list<text>").maybe(),
                text("target"),
                text("reason").maybe().longest(512),
            ]),
            command("create-invite").icon("link").with([own("channel"), number("uses").whole().within(0., 100.)]).gives("url"),
            event("channel-created").icon("add_comment").with([own("server").narrows("server")]).tells([
                own("channel"),
                text("name"),
                text("kind"),
                own("server"),
            ]),
            event("channel-deleted").icon("delete_forever").with([own("server").narrows("server")]).tells([
                own("channel"),
                text("name"),
                text("kind"),
                own("server"),
            ]),
        ],
    );
    all.add(
        "threads",
        "forum",
        "discord",
        [
            command("create-thread").icon("forum").with([text("name").longest(100), own("message")]).gives("channel"),
            command("edit-thread").icon("forum").with([
                field("thread", "channel"),
                flag("archived").one_of([true, false]),
                flag("locked").one_of([false, true]),
            ]),
            command("start-channel-thread")
                .icon("add_comment")
                .with([flag("visibility").one_of([false, true]), text("name").longest(100), own("channel")])
                .gives("channel"),
            command("create-forum-post")
                .icon("forum")
                .with([text("title").longest(100), field("forum", "channel"), text("content").longest(2000)])
                .with(parts())
                .gives("channel"),
            command("add-thread-member").icon("person_add").with([own("user"), field("thread", "channel")]),
            command("remove-thread-member").icon("person_remove").with([own("user"), field("thread", "channel")]),
            event("thread-created").icon("forum").with([own("channel").narrows("channel")]).tells([
                field("thread", "channel"),
                text("name"),
                own("channel"),
                field("owner", "user"),
                own("server"),
            ]),
        ],
    );
    all.add(
        "members",
        "group",
        "discord",
        [
            command("kick-member").icon("logout").with([own("user"), own("server").maybe(), text("reason").maybe().longest(512)]),
            command("ban-user")
                .icon("block")
                .with([own("user"), own("server").maybe(), number("days").whole().within(0., 7.), text("reason").maybe().longest(512)])
                .dangerous(),
            command("unban-user").icon("person_remove").with([own("user"), own("server").maybe()]),
            command("timeout-member").icon("timer").with([
                own("user"),
                own("server").maybe(),
                number("minutes").whole().within(1., 40320.),
                text("reason").maybe().longest(512),
            ]),
            command("remove-timeout").icon("timer_off").with([own("user"), own("server").maybe(), text("reason").maybe().longest(512)]),
            command("set-nickname").icon("edit").with([
                own("user"),
                own("server").maybe(),
                text("nickname").maybe().longest(32),
                text("reason").maybe().longest(512),
            ]),
            command("move-member").icon("swap_horiz").with([own("user"), own("channel")]),
            command("disconnect-member").icon("voice_over_off").with([own("user"), own("server").maybe()]),
            value("member", "member").icon("badge").with([own("user"), own("server").maybe()]),
            value("find-members", "list<member>").icon("person_search").with([text("name"), own("server").maybe()]),
            event("member-joined").icon("person_add").with([own("server").narrows("server")]).tells([own("member"), own("user"), own("server")]),
            event("member-left").icon("person_remove").with([own("server").narrows("server")]).tells([own("user"), own("server")]),
            event("member-banned").icon("block").with([own("server").narrows("server")]).tells([own("user"), own("server"), text("reason").maybe()]),
            event("voice-changed").icon("spatial_audio").tells([
                own("member"),
                own("user"),
                own("channel").maybe(),
                field("previous-channel", "channel").maybe(),
                own("server"),
            ]),
            event("member-unbanned").icon("lock_open").with([own("server").narrows("server")]).tells([own("user"), own("server")]),
            event("nickname-changed").icon("badge").with([own("server").narrows("server")]).tells([
                own("member"),
                own("user"),
                own("server"),
                text("nickname").maybe(),
                text("previous-nickname").maybe(),
            ]),
        ],
    );
    all.add(
        "roles",
        "shield_person",
        "discord",
        [
            command("add-role").icon("how_to_reg").with([own("role"), own("user")]),
            command("remove-role").icon("do_not_disturb_on").with([own("role"), own("user")]),
            command("create-role").icon("add_moderator").with([text("name").longest(100), own("color").maybe(), own("server").maybe()]).gives("role"),
            command("delete-role").icon("remove_moderator").with([own("role")]).dangerous(),
            command("rename-role").icon("edit").with([own("role"), text("name").longest(100)]),
            command("set-role-color").icon("palette").with([own("role"), own("color")]),
            command("set-role-display").icon("workspace_premium").with([
                own("role"),
                flag("hoist").one_of([true, false]),
                flag("mentionable").one_of([true, false]),
            ]),
            event("role-added").icon("how_to_reg").with([own("role").narrows("role")]).tells([own("member"), own("user"), own("role"), own("server")]),
            event("role-removed").icon("do_not_disturb_on").with([own("role").narrows("role")]).tells([own("member"), own("user"), own("role"), own("server")]),
            event("member-roles-changed").icon("manage_accounts").with([own("server").narrows("server")]).tells([
                own("member"),
                own("user"),
                own("server"),
                field("added", "list<role>"),
                field("removed", "list<role>"),
            ]),
            event("role-created").icon("add_moderator").with([own("server").narrows("server")]).tells([own("role"), text("name"), own("server")]),
            event("role-deleted").icon("remove_moderator").with([own("server").narrows("server")]).tells([own("role"), text("name"), own("server")]),
        ],
    );
    all.add(
        "server",
        "dns",
        "discord",
        [
            command("create-event")
                .icon("event")
                .with([
                    text("name").longest(100),
                    field("start", "timestamp"),
                    field("end", "timestamp").maybe(),
                    own("channel").maybe(),
                    text("location").maybe().longest(100),
                    own("server").maybe(),
                    text("description").maybe().longest(1000),
                ])
                .gives("url"),
            command("leave-server").icon("domain_disabled").with([own("server")]).dangerous(),
        ],
    );
    all.add(
        "bot",
        "settings",
        "discord",
        [
            command("set-activity").icon("tune").with([text("activity").longest(128), text("status").one_of(["online", "idle", "dnd", "invisible"])]),
            value("connected", "boolean").icon("wifi").changes(),
            value("servers", "list<server>").icon("dns").changes(),
            value("server-count", "number").icon("tag").changes(),
            value("bot-user", "user").icon("smart_toy"),
            value("latency", "duration").icon("speed"),
            value("status", "text").icon("radio_button_checked").changes(),
            value("uptime", "duration").icon("timer"),
            event("bot-joined-server").icon("domain_add").tells([own("server"), text("name")]),
            event("bot-left-server").icon("domain_disabled").tells([own("server"), text("name").maybe()]),
            event("bot-ready").icon("verified").tells([field("bot", "user")]),
            event("connection-failed").icon("error").tells([text("error")]),
        ],
    );
    all.add("slash-commands", "terminal", "discord", uses());
    all.add(
        "embeds",
        "featured_play_list",
        "discord",
        [value("create-embed", "embed").icon("article").with([
            text("title").longest(256),
            text("description").maybe().longest(4096),
            own("color").maybe(),
            own("url").maybe(),
            text("footer").maybe().longest(2048),
            field("image", "url").maybe(),
        ])],
    );
    all.add(
        "buttons-menus",
        "smart_button",
        "discord",
        [
            value("create-button", "component").icon("smart_button").with([
                text("style").one_of(["primary", "secondary", "success", "danger", "link"]),
                text("label").longest(80),
                text("component-id").maybe().longest(100),
                own("url").maybe(),
                text("emoji").maybe(),
                flag("disabled").one_of([false, true]),
            ]),
            value("create-select-menu", "component").icon("arrow_drop_down_circle").with([
                text("menu").one_of(["text", "user", "role", "channel"]),
                text("component-id").longest(100),
                field("options", "list<text>").maybe(),
                number("min-picks").one_of((1..=25).chain([0])),
                number("max-picks").one_of(1..=25),
                text("placeholder").maybe().longest(150),
            ]),
            value("create-interaction-row", "component").icon("view_week").with([field("components", "list<component>")]),
            event("component-used").icon("touch_app").with([text("component-id").narrows("component-id")]).tells([
                text("component-id"),
                own("interaction"),
                own("user"),
                own("channel"),
                own("server").maybe(),
                own("message"),
                text("pick").maybe(),
                field("picks", "list<text>"),
            ]),
        ],
    );
}

fn telegram(all: &mut Offer) {
    all.add(
        "",
        "",
        "telegram",
        [
            kind("telegram-chat", "text")
                .icon("forum")
                .with([
                    text("name").asked(),
                    text("kind").asked(),
                    text("username").maybe().asked(),
                    text("description").maybe().asked(),
                    number("member-count").asked(),
                    field("link", "url").maybe().asked(),
                ])
                .listed(),
            kind("telegram-user", "text").icon("person").with([text("name").asked(), text("username").maybe().asked(), field("link", "url").asked()]),
            kind("telegram-message", "object").icon("chat").with([text("id"), telegram_own("chat"), field("link", "url").maybe().asked()]),
            kind("telegram-press", "text").icon("touch_app"),
            kind("telegram-button", "object").icon("smart_button"),
        ],
    );
    all.add(
        "messages",
        "chat",
        "telegram",
        [
            command("send-message")
                .icon("send")
                .with([
                    text("text").longest(4096),
                    telegram_own("chat"),
                    text("format").one_of(["plain", "Markdown", "HTML"]),
                    field("buttons", "list<telegram-button>").maybe(),
                    number("topic").maybe().whole().least(0.),
                ])
                .gives("telegram-message"),
            command("reply-to-message")
                .icon("reply")
                .with([
                    telegram_own("message"),
                    text("text").longest(4096),
                    text("format").one_of(["plain", "Markdown", "HTML"]),
                    field("buttons", "list<telegram-button>").maybe(),
                ])
                .gives("telegram-message"),
            command("edit-message").icon("edit").with([
                telegram_own("message"),
                text("text").longest(4096),
                text("format").one_of(["plain", "Markdown", "HTML"]),
                field("buttons", "list<telegram-button>").maybe(),
            ]),
            command("delete-message").icon("delete").with([telegram_own("message")]),
            command("forward-message").icon("forward").with([telegram_own("message"), telegram_own("chat")]).gives("telegram-message"),
            command("pin-message").icon("push_pin").with([telegram_own("message"), flag("notify").one_of([true, false])]),
            command("unpin-message").icon("keep_off").with([telegram_own("message")]),
            command("send-photo").icon("image").with([own("url"), telegram_own("chat"), text("caption").maybe().longest(1024)]).gives("telegram-message"),
            command("send-file").icon("attach_file").with([own("url"), telegram_own("chat"), text("caption").maybe().longest(1024)]).gives("telegram-message"),
            command("send-location")
                .icon("location_on")
                .with([number("latitude").within(-90., 90.), number("longitude").within(-180., 180.), telegram_own("chat")])
                .gives("telegram-message"),
            command("send-dice").icon("casino").with([text("emoji").one_of(["🎲", "🎯", "🏀", "⚽", "🎳", "🎰"]), telegram_own("chat")]).gives("number"),
            command("show-typing").icon("more_horiz").with([telegram_own("chat")]),
            command("send-poll")
                .icon("ballot")
                .with([
                    text("question").longest(300),
                    telegram_own("chat"),
                    field("answers", "list<text>"),
                    flag("anonymous").one_of([true, false]),
                    flag("multiple").one_of([false, true]),
                ])
                .gives("telegram-message"),
            command("send-quiz")
                .icon("quiz")
                .with([
                    text("question").longest(300),
                    telegram_own("chat"),
                    field("answers", "list<text>"),
                    number("correct").whole().within(1., 10.),
                    text("explanation").maybe().longest(200),
                    flag("anonymous").one_of([true, false]),
                ])
                .gives("telegram-message"),
            event("message-received").icon("chat").with([telegram_own("chat").narrows("chat")]).tells([
                telegram_own("message"),
                text("text").maybe(),
                field("author", "telegram-user"),
                telegram_own("chat"),
                field("replying-to", "telegram-message").maybe(),
                number("topic").maybe(),
            ]),
            event("message-edited").icon("edit_note").with([telegram_own("chat").narrows("chat")]).tells([
                telegram_own("message"),
                text("text").maybe(),
                field("author", "telegram-user"),
                telegram_own("chat"),
                field("replying-to", "telegram-message").maybe(),
                number("topic").maybe(),
            ]),
            event("poll-answered").icon("how_to_vote").tells([
                telegram_own("user"),
                field("poll", "telegram-message").maybe(),
                field("choices", "list<number>"),
                field("answers", "list<text>"),
            ]),
        ],
    );
    all.add(
        "reactions",
        "add_reaction",
        "telegram",
        [
            command("add-reaction").icon("add_reaction").with([telegram_own("message"), text("emoji")]),
            event("reaction-added").icon("add_reaction").with([text("emoji").narrows("emoji")]).tells([
                text("emoji"),
                telegram_own("user"),
                telegram_own("message"),
                telegram_own("chat"),
            ]),
            event("reaction-removed").icon("heart_broken").with([text("emoji").narrows("emoji")]).tells([
                text("emoji"),
                telegram_own("user"),
                telegram_own("message"),
                telegram_own("chat"),
            ]),
        ],
    );
    all.add(
        "buttons-menus",
        "smart_button",
        "telegram",
        [
            command("answer-button-press").icon("reply").with([telegram_own("press"), text("text").maybe().longest(200), flag("alert").one_of([false, true])]),
            command("ask-for-reply")
                .icon("quickreply")
                .with([text("text").longest(4096), telegram_own("chat"), text("hint").maybe().longest(64)])
                .gives("telegram-message"),
            command("show-reply-keyboard")
                .icon("keyboard")
                .with([text("text").longest(4096), telegram_own("chat"), field("keys", "list<text>"), flag("one-time").one_of([true, false])])
                .gives("telegram-message"),
            command("hide-reply-keyboard").icon("keyboard_hide").with([text("text").longest(4096), telegram_own("chat")]).gives("telegram-message"),
            value("create-button", "telegram-button").icon("smart_button").with([
                text("label").longest(64),
                text("button-id").maybe().longest(64),
                own("url").maybe(),
            ]),
            value("create-button-row", "telegram-button").icon("view_week").with([field("buttons", "list<telegram-button>")]),
            event("button-pressed").icon("touch_app").with([text("button-id").narrows("button-id")]).tells([
                text("button-id"),
                telegram_own("press"),
                telegram_own("user"),
                telegram_own("chat").maybe(),
                telegram_own("message").maybe(),
            ]),
        ],
    );
    all.add(
        "members",
        "group",
        "telegram",
        [
            command("ban-user").icon("block").with([telegram_own("user"), telegram_own("chat")]),
            command("unban-user").icon("lock_open").with([telegram_own("user"), telegram_own("chat")]),
            command("restrict-user").icon("timer").with([telegram_own("user"), telegram_own("chat"), number("minutes").whole().within(1., 525600.)]),
            command("unrestrict-user").icon("timer_off").with([telegram_own("user"), telegram_own("chat")]),
            command("promote-user").icon("shield_person").with([telegram_own("user"), telegram_own("chat"), text("title").maybe().longest(16)]),
            command("approve-join-request").icon("how_to_reg").with([telegram_own("user"), telegram_own("chat")]),
            command("decline-join-request").icon("person_off").with([telegram_own("user"), telegram_own("chat")]),
            event("member-joined").icon("person_add").with([telegram_own("chat").narrows("chat")]).tells([telegram_own("user"), telegram_own("chat")]),
            event("member-left").icon("person_remove").with([telegram_own("chat").narrows("chat")]).tells([telegram_own("user"), telegram_own("chat")]),
            event("join-requested").icon("how_to_reg").with([telegram_own("chat").narrows("chat")]).tells([
                telegram_own("user"),
                telegram_own("chat"),
                text("bio").maybe(),
            ]),
        ],
    );
    all.add(
        "chats",
        "chat_bubble",
        "telegram",
        [
            command("set-chat-title").icon("edit").with([telegram_own("chat"), text("title").longest(128)]),
            command("set-chat-description").icon("subject").with([telegram_own("chat"), text("description").maybe().longest(255)]),
            command("create-invite-link")
                .icon("link")
                .with([
                    text("name").maybe().longest(32),
                    telegram_own("chat"),
                    number("limit").whole().within(0., 99999.),
                    number("hours").whole().within(0., 8760.),
                ])
                .gives("url"),
            command("leave-chat").icon("logout").with([telegram_own("chat")]).dangerous(),
            command("create-topic").icon("add_comment").with([text("name").longest(128), telegram_own("chat")]).gives("number"),
            command("close-topic").icon("lock").with([number("topic").whole().least(1.), telegram_own("chat")]),
            command("rename-topic").icon("edit").with([number("topic").whole().least(1.), telegram_own("chat"), text("name").longest(128)]),
            value("chat-member-count", "number").icon("group").with([telegram_own("chat")]),
        ],
    );
    all.add(
        "bot",
        "settings",
        "telegram",
        [
            value("username", "text").icon("alternate_email"),
            value("start-link", "url").icon("link").with([text("payload").longest(64)]),
            value("add-to-group-link", "url").icon("group_add"),
            value("status", "text").icon("radio_button_checked").changes(),
            value("uptime", "duration").icon("timer"),
            event("bot-started").icon("play_circle").tells([telegram_own("user"), telegram_own("chat"), text("payload").maybe()]),
            event("bot-added").icon("group_add").tells([telegram_own("chat"), field("by", "telegram-user")]),
            event("bot-removed").icon("group_remove").tells([telegram_own("chat"), field("by", "telegram-user")]),
            event("bot-ready").icon("verified").tells([text("username")]),
            event("connection-failed").icon("error").tells([text("error")]),
        ],
    );
    all.add("slash-commands", "terminal", "telegram", uses());
}

fn slack(all: &mut Offer) {
    all.add(
        "",
        "",
        "slack",
        [
            kind("slack-channel", "text")
                .icon("tag")
                .with([
                    text("name").maybe().asked(),
                    text("topic").maybe().asked(),
                    text("purpose").maybe().asked(),
                    number("member-count").asked(),
                    flag("private").asked(),
                    text("mention").asked(),
                ])
                .listed(),
            kind("slack-user", "text").icon("person").with([
                text("name").asked(),
                text("display-name").asked(),
                flag("is-bot").asked(),
                field("avatar", "url").maybe().asked(),
                text("mention").asked(),
            ]),
            kind("slack-message", "object").icon("chat").with([
                text("id"),
                slack_own("channel"),
                text("text").asked(),
                field("author", "slack-user").maybe().asked(),
                field("link", "url").asked(),
            ]),
            kind("slack-interaction", "text").icon("reply"),
            kind("slack-button", "object").icon("smart_button"),
            kind("slack-text-field", "object").icon("text_fields"),
        ],
    );
    all.add(
        "messages",
        "chat",
        "slack",
        [
            command("send-message")
                .icon("send")
                .with([text("text").longest(4000), slack_own("channel"), field("buttons", "list<slack-button>").maybe()])
                .gives("slack-message"),
            command("reply-in-thread")
                .icon("reply")
                .with([slack_own("message"), text("text").longest(4000), flag("broadcast").one_of([false, true])])
                .gives("slack-message"),
            command("send-ephemeral").icon("visibility").with([text("text").longest(4000), slack_own("user"), slack_own("channel")]),
            command("send-dm")
                .icon("person")
                .with([text("text").longest(4000), slack_own("user"), field("buttons", "list<slack-button>").maybe()])
                .gives("slack-message"),
            command("edit-message").icon("edit").with([slack_own("message"), text("text").longest(4000), field("buttons", "list<slack-button>").maybe()]),
            command("delete-message").icon("delete").with([slack_own("message")]),
            command("schedule-message").icon("schedule_send").with([text("text").longest(4000), slack_own("channel"), field("at", "timestamp")]).gives("text"),
            command("pin-message").icon("push_pin").with([slack_own("message")]),
            command("unpin-message").icon("keep_off").with([slack_own("message")]),
            event("message-received").icon("chat").with([slack_own("channel").narrows("channel")]).tells([
                slack_own("message"),
                text("text"),
                field("author", "slack-user"),
                slack_own("channel"),
                field("thread", "slack-message").maybe(),
            ]),
            event("message-edited").icon("edit_note").with([slack_own("channel").narrows("channel")]).tells([
                slack_own("message"),
                text("text"),
                field("author", "slack-user"),
                slack_own("channel"),
                field("thread", "slack-message").maybe(),
            ]),
            event("message-deleted").icon("delete").with([slack_own("channel").narrows("channel")]).tells([slack_own("message"), slack_own("channel")]),
            event("bot-mentioned").icon("alternate_email").with([slack_own("channel").narrows("channel")]).tells([
                slack_own("message"),
                text("text"),
                field("author", "slack-user"),
                slack_own("channel"),
                field("thread", "slack-message").maybe(),
            ]),
        ],
    );
    all.add(
        "reactions",
        "add_reaction",
        "slack",
        [
            command("add-reaction").icon("add_reaction").with([slack_own("message"), text("emoji")]),
            command("remove-reaction").icon("heart_broken").with([text("emoji"), slack_own("message")]),
            event("reaction-added").icon("add_reaction").with([text("emoji").narrows("emoji")]).tells([
                text("emoji"),
                slack_own("user"),
                slack_own("message"),
                slack_own("channel"),
            ]),
            event("reaction-removed").icon("heart_broken").with([text("emoji").narrows("emoji")]).tells([
                text("emoji"),
                slack_own("user"),
                slack_own("message"),
                slack_own("channel"),
            ]),
        ],
    );
    all.add(
        "responses",
        "reply",
        "slack",
        [command("respond-to-interaction").icon("reply").with([
            slack_own("interaction"),
            text("text").longest(4000),
            field("buttons", "list<slack-button>").maybe(),
            flag("ephemeral").one_of([false, true]),
            flag("replace").one_of([false, true]),
        ])],
    );
    all.add(
        "modals",
        "dialogs",
        "slack",
        [
            command("open-modal").icon("dynamic_form").with([
                text("title").longest(24),
                text("callback-id").longest(255),
                field("fields", "list<slack-text-field>"),
                slack_own("interaction"),
            ]),
            value("create-text-field", "slack-text-field").icon("text_fields").with([
                flag("style").one_of([false, true]),
                text("label").longest(2000),
                text("hint").maybe().longest(150),
                flag("required").one_of([true, false]),
            ]),
            event("modal-submitted")
                .icon("dynamic_form")
                .with([text("callback-id").narrows("callback-id")])
                .tells([text("callback-id"), slack_own("interaction"), slack_own("user")])
                .tells(fields(10)),
        ],
    );
    all.add(
        "channels",
        "tag",
        "slack",
        [
            command("create-channel").icon("add_comment").with([flag("kind").one_of([false, true]), text("name").longest(80)]).gives("slack-channel"),
            command("archive-channel").icon("archive").with([slack_own("channel")]),
            command("invite-to-channel").icon("person_add").with([slack_own("user"), slack_own("channel")]),
            command("remove-from-channel").icon("person_remove").with([slack_own("user"), slack_own("channel")]),
            command("set-channel-topic").icon("subject").with([slack_own("channel"), text("topic").maybe().longest(250)]),
            command("set-channel-purpose").icon("description").with([slack_own("channel"), text("purpose").maybe().longest(250)]),
            event("channel-created").icon("add_comment").tells([slack_own("channel"), text("name"), field("creator", "slack-user")]),
        ],
    );
    all.add(
        "bot",
        "settings",
        "slack",
        [
            value("status", "text").icon("radio_button_checked").changes(),
            value("uptime", "duration").icon("timer"),
            value("workspace", "text").icon("workspaces"),
            event("bot-added").icon("group_add").tells([slack_own("channel"), field("by", "slack-user").maybe()]),
            event("bot-removed").icon("group_remove").tells([slack_own("channel")]),
            event("bot-ready").icon("verified").tells([field("bot", "slack-user")]),
            event("connection-failed").icon("error").tells([text("error")]),
        ],
    );
    all.add("slash-commands", "terminal", "slack", uses());
    all.add(
        "slash-commands",
        "terminal",
        "slack",
        [
            event("shortcut-used").icon("bolt").with([text("callback-id").narrows("callback-id")]).tells([
                text("callback-id"),
                slack_own("interaction"),
                slack_own("user"),
            ]),
            event("message-shortcut-used").icon("more_vert").with([text("callback-id").narrows("callback-id")]).tells([
                text("callback-id"),
                slack_own("interaction"),
                slack_own("user"),
                slack_own("message"),
                slack_own("channel"),
            ]),
        ],
    );
    all.add(
        "buttons-menus",
        "smart_button",
        "slack",
        [
            value("create-button", "slack-button").icon("smart_button").with([
                text("style").one_of(["default", "primary", "danger"]),
                text("label").longest(75),
                text("action-id").longest(255),
                own("url").maybe(),
            ]),
            event("button-used").icon("touch_app").with([text("action-id").narrows("action-id")]).tells([
                text("action-id"),
                slack_own("interaction"),
                slack_own("user"),
                slack_own("channel").maybe(),
                slack_own("message").maybe(),
            ]),
        ],
    );
    all.add(
        "members",
        "group",
        "slack",
        [
            event("member-joined").icon("person_add").with([slack_own("channel").narrows("channel")]).tells([slack_own("user"), slack_own("channel")]),
            event("member-left").icon("person_remove").with([slack_own("channel").narrows("channel")]).tells([slack_own("user"), slack_own("channel")]),
        ],
    );
}

#[cfg(test)]
mod tests {
    use botcreator::commands::CommandOption;

    use super::*;

    #[test]
    fn they_are_whole_and_have_words() {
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
        for lang in ["en", "es", "fr"] {
            let all = offer(std::slice::from_ref(&bot), lang);
            assert_eq!(all.mistakes(), Vec::<String>::new());
            let own = all.blocks.iter().find(|own| own.set == "b-1").unwrap();
            // Flows made with v0.5 know it by this
            assert_eq!((own.id.as_str(), own.fields[4].key.as_str(), own.fields[4].maybe), ("slash-roll-dice-1b8ce6d725", "option-who-else", true));
        }
    }
}
