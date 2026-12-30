//! Bots as flows and agents use them, with stand-ins for their platforms.
#[expect(dead_code, reason = "the other tests use the rest of it")]
mod platforms;

use std::fs;

use platforms::{BOT, DISCORD, Platforms, SLACK, TELEGRAM};
use serde_json::{Value, json};
use testkit::{Computer, Window};

const ID: &str = "dev.paperboard.botcreator";
const SERVER: &str = "200000000000000001";
const CHANNEL: &str = "300000000000000001";
const PERSON: &str = "400000000000000001";

async fn start() -> (Platforms, Computer, Window) {
    let platforms = Platforms::start().await;
    let computer = Computer::start("one", env!("CARGO_BIN_EXE_botcreator"));
    let urls = json!({ ID: { "discord": format!("{}/api", platforms.address), "telegram": platforms.address, "slack": platforms.address } });
    fs::write(computer.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
    let window = computer.window().await;
    (platforms, computer, window)
}

/// Listens, and goes on once it's heard: what a platform says comes another way.
async fn listen(app: &mut Window, block: &str, inputs: Value) -> u32 {
    let ask = app.listen(block, inputs);
    app.read("value.bots", json!({})).await.unwrap();
    ask
}

fn secrets(computer: &Computer) -> String {
    fs::read_to_string(computer.dir.path().join("local/secrets.json")).unwrap_or_default()
}

#[tokio::test]
async fn a_discord_bot_is_added_works_comes_back_and_is_deleted() {
    let (platforms, mut computer, mut app) = start().await;
    let refused = app.run("command.add-bot", json!({ "platform": "discord", "token": "a.b.c" })).await;
    assert_eq!(refused, Err("That isn't a Discord bot token.".into()));
    let (added, online) = (app.listen("event.bot-added", json!({})), app.listen("event.bot-online", json!({})));
    let bot = app.run("command.add-bot", json!({ "platform": "discord", "token": { "secret": DISCORD } })).await.unwrap();
    assert_eq!((&app.told(added).await.unwrap()["bot"], &app.told(online).await.unwrap()["bot"]), (&bot, &bot));
    assert_eq!(app.read("value.bots", json!({})).await, Ok(json!([bot])));
    for (field, is) in [("name", json!("Helper")), ("platform", json!("Discord")), ("status", json!("online")), ("error", Value::Null), ("user", json!(BOT))] {
        assert_eq!(app.field("type.bot", field, &bot).await, Ok(is), "{field}");
    }
    let twin = app.run("command.add-bot", json!({ "platform": "discord", "token": DISCORD })).await;
    assert!(twin.unwrap_err().contains("Helper"));
    let link = app.read("value.invite-link", json!({ "bot": bot, "permissions": ["KickMembers"] })).await.unwrap();
    assert!(link.as_str().unwrap().contains(BOT) && link.as_str().unwrap().ends_with("permissions=2"), "{link}");
    let name = bot.as_str().unwrap();
    let own = |block: &str| format!("{name}/{block}");

    let servers = listen(&mut app, &own("value.servers"), json!({})).await;
    let user = json!({ "id": PERSON, "username": "tworpian" });
    let made = json!({
        "id": SERVER, "name": "Tworple", "owner_id": PERSON, "member_count": 3, "channels": [{ "id": CHANNEL, "type": 0, "name": "general", "position": 1 }],
        "roles": [], "members": [{ "user": user, "roles": [] }], "voice_states": [],
    });
    platforms.discord("GUILD_CREATE", made);
    app.told(servers).await.unwrap();
    assert_eq!(app.read(&own("value.servers"), json!({})).await, Ok(json!([SERVER])));
    assert_eq!(app.field("type.channel", "name", &json!(CHANNEL)).await, Ok(json!("general")));
    assert_eq!(app.field("type.user", "username", &json!(PERSON)).await, Ok(json!("tworpian")));
    assert_eq!(app.field("type.user", "mention", &json!(PERSON)).await, Ok(json!(format!("<@{PERSON}>"))));
    let gone = app.field("type.server", "name", &json!("200000000000000009")).await.unwrap_err();
    assert!(gone.starts_with("None of the connected bots can see server 200000000000000009"), "{gone}");
    let values = app.want(json!({ "is": "values", "block": own("type.channel") }));
    assert_eq!(app.told(values).await, Ok(json!([{ "label": "#general", "value": CHANNEL }])));

    let embed = app.read(&own("value.create-embed"), json!({ "title": "News", "color": "#ff0000" })).await.unwrap();
    let sent = app.run(&own("command.send-message"), json!({ "content": "hi", "channel": CHANNEL, "embeds": [embed] })).await.unwrap();
    assert_eq!(sent, json!({ "id": "901", "channel": CHANNEL }));
    let asked = platforms.asked("/messages").await;
    assert_eq!((&asked["content"], &asked["embeds"][0]["color"]), (&json!("hi"), &json!(0xff_0000)));

    // A command, from being made to being answered
    let option = app.read("value.create-command-option", json!({ "type": "integer", "name": "times", "description": "How often", "required": false })).await;
    let inputs = json!({ "name": "/Ping", "bot": bot, "description": "Says pong", "options": [option.unwrap()], "dms": true });
    let command = app.run("command.create-slash-command", inputs).await.unwrap();
    assert_eq!((&command["name"], &command["server"], &command["usable-in-dms"]), (&json!("ping"), &Value::Null, &json!(true)));
    assert_eq!(platforms.asked("/commands").await[0]["options"][0]["name"], "times");
    let list = app.want(json!({ "is": "list" }));
    let offer = app.told(list).await.unwrap();
    let event = offer["blocks"].as_array().unwrap().iter().find(|own| own["set"] == bot).unwrap();
    assert!(event["description"].as_str().unwrap().starts_with("When someone uses /ping, in "), "{event}");
    assert_eq!(event["fields"][4]["key"], "option-times");
    let id = event["id"].as_str().unwrap();
    let used = listen(&mut app, &own(&format!("event.{id}")), json!({})).await;
    let now = botcreator::life::now();
    platforms.discord(
        "INTERACTION_CREATE",
        json!({
            "id": ((now - 1_420_070_400_000) << 22).to_string(), "application_id": BOT, "type": 2, "token": "secret", "channel_id": CHANNEL, "guild_id": SERVER,
            "member": { "user": user }, "data": { "name": "ping", "type": 1, "options": [{ "name": "times", "type": 4, "value": 3 }] },
        }),
    );
    let told = app.told(used).await.unwrap();
    assert_eq!((&told["user"], &told["option-times"]), (&json!(PERSON), &json!(3)));
    app.run(&own("command.respond-to-interaction"), json!({ "interaction": told["interaction"], "content": "pong", "ephemeral": false })).await.unwrap();
    assert_eq!(app.read(&own("value.command-uses"), json!({ "command": id })).await, Ok(json!(1)));

    // It comes back by itself, and its token is nowhere but in the vault
    assert!(secrets(&computer).contains(DISCORD));
    drop(app);
    computer.stop();
    computer.again();
    let mut app = computer.window().await;
    let status = app.listen(&own("value.status"), json!({}));
    while app.field("type.bot", "status", &bot).await != Ok(json!("online")) {
        app.told(status).await.unwrap();
    }
    app.run("command.turn-off-bot", json!({ "bot": bot })).await.unwrap();
    assert_eq!(app.read(&own("value.status"), json!({})).await, Ok(json!("turned off")));
    let off = app.run(&own("command.send-message"), json!({ "content": "hi", "channel": CHANNEL })).await;
    assert_eq!(off, Err("This bot is not connected. Turn it on in Bot Creator.".into()));
    assert_eq!(app.run("command.restart-bot", json!({ "bot": bot })).await, Err("Helper is turned off. Turn it on instead.".into()));
    platforms.kept().asked.clear();
    let deleted = app.listen("event.bot-deleted", json!({}));
    app.run("command.delete-bot", json!({ "bot": bot })).await.unwrap();
    assert_eq!(app.told(deleted).await, Ok(json!({ "name": "Helper" })));
    assert_eq!(platforms.asked("/commands").await, json!([]));
    assert!(!secrets(&computer).contains(DISCORD));
    assert_eq!(app.read("value.bots", json!({})).await, Ok(json!([])));
    assert!(app.run("command.turn-on-bot", json!({ "bot": bot })).await.is_err());
}

#[tokio::test]
async fn bots_for_telegram_and_slack_work_beside_each_other() {
    let (platforms, _computer, mut app) = start().await;
    let telegram = app.run("command.add-bot", json!({ "platform": "telegram", "token": TELEGRAM })).await.unwrap();
    let tokens: Value = serde_json::from_str(SLACK).unwrap();
    assert!(app.run("command.add-bot", json!({ "platform": "slack", "token": tokens["bot"] })).await.unwrap_err().contains("xapp-"));
    let slack = app.run("command.add-bot", json!({ "platform": "slack", "token": tokens["bot"], "app-token": tokens["app"] })).await.unwrap();
    assert_eq!(app.read("value.bots", json!({})).await, Ok(json!([telegram, slack])));
    let own = |bot: &Value, block: &str| format!("{}/{block}", bot.as_str().unwrap());

    let heard = listen(&mut app, &own(&telegram, "event.message-received"), json!({ "chat": "9" })).await;
    for chat in [8, 9] {
        let from = json!({ "id": 5, "first_name": "Tworpian" });
        platforms.telegram(json!({ "message": { "message_id": chat, "chat": { "id": chat, "type": "private" }, "from": from, "text": "hi" } }));
    }
    assert_eq!(app.told(heard).await.unwrap()["message"], json!({ "id": "9", "chat": "9" }));
    let button = app.read(&own(&telegram, "value.create-button"), json!({ "label": "Go", "button-id": "go" })).await.unwrap();
    let message = json!({ "text": "Well?", "chat": "9", "format": "plain", "buttons": [button] });
    app.run(&own(&telegram, "command.send-message"), message).await.unwrap();
    assert_eq!(platforms.asked("/sendMessage").await["reply_markup"]["inline_keyboard"][0][0]["callback_data"], "go");

    app.run(&own(&slack, "command.send-message"), json!({ "text": "hi", "channel": "C1234567" })).await.unwrap();
    assert!(platforms.asked("/chat.postMessage").await.to_string().contains("text=hi"));
    assert_eq!(app.read(&own(&slack, "value.workspace"), json!({})).await, Ok(json!("Tworple")));
    // Each has the blocks of its own platform
    assert!(app.run(&own(&slack, "command.send-dice"), json!({ "emoji": "🎲", "chat": "9" })).await.unwrap_err().contains("There's no block"));
    let link = app.read("value.invite-link", json!({ "bot": slack })).await;
    assert!(link.unwrap_err().contains("is a Slack bot"));
}

#[tokio::test]
async fn its_widgets_say_how_it_is_and_connect_it() {
    let (platforms, computer, mut app) = start().await;
    let bot = app.run("command.add-bot", json!({ "platform": "discord", "token": DISCORD })).await.unwrap();
    let telegram = app.run("command.add-bot", json!({ "platform": "telegram", "token": TELEGRAM })).await.unwrap();
    let (mut wide, mut small, mut other, mut activity) = (computer.window().await, computer.window().await, computer.window().await, computer.window().await);
    let of = |own: &Value| own.as_str().unwrap().to_string();
    wide.open_widget("bot-status", (2, 1), &[("bot", &of(&bot))]);
    small.open_widget("bot-status", (1, 1), &[("bot", &of(&bot))]);
    other.open_widget("bot-status", (2, 1), &[("bot", &of(&telegram))]);
    activity.open_widget("command-activity", (2, 2), &[("bot", &of(&bot))]);
    let is = |own: &Window, words: &str| own.shown.to_string().contains(words);
    let stat = |own: &Window| own.all("PaperWidgetStat").into_iter().next();
    wide.until(|own| stat(own).is_some_and(|own| own["value"] == "0" && own["caption"] == "servers ·" && own["dotLabel"] == "Online")).await;
    let server =
        json!({ "id": SERVER, "name": "Tworple", "owner_id": PERSON, "member_count": 3, "channels": [], "roles": [], "members": [], "voice_states": [] });
    platforms.discord("GUILD_CREATE", server);
    small.until(|own| stat(own).is_some_and(|own| own["value"] == "1" && own["caption"] == "server")).await;
    small.until(|own| own.all("PaperWidget")[0]["onPress"] != Value::Null).await;
    other.until(|own| is(own, " is running")).await;

    activity.until(|own| own.all("PaperWidgetTrend").iter().any(|own| own["lines"][0]["values"] == json!([0.0]))).await;
    app.run("command.create-slash-command", json!({ "name": "ping", "bot": bot, "description": "Says pong", "dms": true })).await.unwrap();
    let id = ((botcreator::life::now() - 1_420_070_400_000) << 22).to_string();
    let user = json!({ "id": PERSON, "username": "tworpian" });
    let used = json!({ "id": id, "application_id": BOT, "type": 2, "token": "secret", "channel_id": CHANNEL, "guild_id": SERVER, "member": { "user": user }, "data": { "name": "ping", "type": 1 } });
    platforms.discord("INTERACTION_CREATE", used);
    activity.until(|own| own.all("PaperWidgetTrend").iter().any(|own| own["lines"][0]["detail"] == "1 command")).await;

    app.run("command.turn-off-bot", json!({ "bot": bot })).await.unwrap();
    wide.until(|own| is(own, "Not connected") && is(own, "Connect to bring the bot online")).await;
    platforms.kept().answers.insert("/api/v10/gateway/bot".into(), (401, json!({ "message": "401: Unauthorized" })));
    small.until(|own| is(own, "\"Offline\"")).await;
    wide.act("PaperButton", |own| own["title"] == "Connect bot", "onClick", Value::Null);
    wide.until(|own| is(own, "Couldn't connect")).await;
    // Whoever didn't press it sees only that it's off
    small.until(|own| is(own, "\"Offline\"") && own.all("PaperButton")[0]["disabled"] == false).await;
    platforms.kept().answers.clear();
    small.act("PaperButton", |_| true, "onClick", Value::Null);
    for own in [&mut wide, &mut small] {
        own.until(|own| stat(own).is_some()).await;
    }
    app.run("command.delete-bot", json!({ "bot": bot })).await.unwrap();
    wide.until(|own| is(own, "Couldn't load status")).await;
    wide.act("PaperButton", |_| true, "onClick", Value::Null);
    wide.until(|own| own.opened.len() == 1).await;
}
