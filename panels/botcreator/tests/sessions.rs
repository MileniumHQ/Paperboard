//! Bots log in, hear, answer and come back, with stand-ins for their platforms.
mod platforms;

use std::{sync::Arc, time::Duration};

use botcreator::{
    commands::{Command, CommandOption, GLOBAL, OptionType},
    discord::Discord,
    life::{Life, News, Session, Tells, Told},
    slack::Slack,
    telegram::Telegram,
};
use platforms::{BOT, DISCORD, Platforms, SLACK, Say, TELEGRAM, soon};
use serde_json::{Value, json};
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

const SERVER: &str = "200000000000000001";
const CHANNEL: &str = "300000000000000001";
const PERSON: &str = "400000000000000001";

struct Bot {
    life: Life,
    heard: UnboundedReceiver<Told>,
}

impl Bot {
    fn start(make: impl FnOnce(Tells) -> Session) -> Self {
        let (to, heard) = unbounded_channel();
        Self { life: Life::start(make(Tells::new("b-1", 1, to)), None), heard }
    }

    /// The next news that this finds something in.
    async fn until<T>(&mut self, mut finds: impl FnMut(News) -> Option<T>) -> T {
        soon(async {
            loop {
                if let Some(found) = finds(self.heard.recv().await.expect("it ended").news) {
                    return found;
                }
            }
        })
        .await
    }

    async fn event(&mut self, name: &str) -> Value {
        self.until(|news| match news {
            News::Happened(own, values) if own == name => Some(values),
            _ => None,
        })
        .await
    }

    async fn online(&mut self) -> botcreator::life::Identity {
        self.until(|news| if let News::Online(own) = news { Some(own) } else { None }).await
    }

    async fn offline(&mut self) -> (String, Option<Duration>, bool) {
        self.until(|news| if let News::Offline { why, again, is_new } = news { Some((why.say("en"), again, is_new)) } else { None }).await
    }
}

fn discord(platforms: &Platforms) -> (Bot, Arc<Discord>) {
    let mut own = None;
    let bot = Bot::start(|tells| {
        let session = Arc::new(Discord::new(&format!("{}/api", platforms.address), DISCORD, tells));
        own = Some(session.clone());
        Session::Discord(session)
    });
    (bot, own.unwrap())
}

fn server() -> Value {
    json!({
        "id": SERVER, "name": "Tworple", "icon": null, "owner_id": PERSON, "member_count": 3,
        "channels": [{ "id": CHANNEL, "type": 0, "name": "general", "position": 1 }],
        "roles": [{ "id": SERVER, "name": "@everyone" }],
        "members": [{ "user": { "id": PERSON, "username": "tworpian" }, "roles": [], "nick": null }],
        "voice_states": [],
    })
}

/// An ID that Discord made just now.
fn new_id() -> String {
    ((botcreator::life::now() - 1_420_070_400_000) << 22).to_string()
}

#[tokio::test]
async fn a_discord_bot_hears_what_happens_in_its_servers() {
    let platforms = Platforms::start().await;
    let (mut bot, _) = discord(&platforms);
    let me = bot.online().await;
    assert_eq!((me.id.as_str(), me.name.as_str(), me.tag.as_str()), (BOT, "Helper", "@Helper"));
    assert_eq!(me.avatar, format!("{}/cdn/avatars/{BOT}/a1.webp?size=128", platforms.address));

    platforms.discord("GUILD_CREATE", server());
    let places = bot.until(|news| if let News::Places(own) = news { Some(own) } else { None }).await;
    assert_eq!((places[0].name.as_str(), places[0].members, places[0].channels), ("Tworple", 3, 1));
    // It was there already. This one is new
    let mut other = server();
    other["id"] = json!("200000000000000002");
    platforms.discord("GUILD_CREATE", other);
    assert_eq!(bot.event("bot-joined-server").await["server"], "200000000000000002");

    let mut message =
        json!({ "id": "5", "channel_id": CHANNEL, "guild_id": SERVER, "content": "hi", "author": { "id": BOT, "username": "Helper", "bot": true } });
    platforms.discord("MESSAGE_CREATE", message.clone());
    message["author"] = json!({ "id": PERSON, "username": "tworpian" });
    platforms.discord("MESSAGE_CREATE", message.clone());
    let heard = bot.event("message-received").await;
    assert_eq!(heard, json!({ "message": { "id": "5", "channel": CHANNEL }, "content": "hi", "author": PERSON, "channel": CHANNEL, "server": SERVER }));
    // A preview of a link, and then an edit
    platforms.discord("MESSAGE_UPDATE", message.clone());
    message["edited_timestamp"] = json!("2026-12-24T10:00:00Z");
    message["content"] = json!("hello");
    platforms.discord("MESSAGE_UPDATE", message);
    assert_eq!(bot.event("message-edited").await["content"], "hello");

    platforms.discord("GUILD_MEMBER_UPDATE", json!({ "guild_id": SERVER, "user": { "id": PERSON }, "roles": ["7"], "nick": "Twor" }));
    let changed = bot.event("member-roles-changed").await;
    assert_eq!((&changed["added"], &changed["removed"], &changed["member"]["server"]), (&json!(["7"]), &json!([]), &json!(SERVER)));
    assert_eq!(bot.event("nickname-changed").await["nickname"], "Twor");
    assert_eq!(bot.event("role-added").await["role"], "7");
    let joined = |channel: Value| json!({ "guild_id": SERVER, "user_id": PERSON, "channel_id": channel });
    platforms.discord("VOICE_STATE_UPDATE", joined(json!(CHANNEL)));
    platforms.discord("VOICE_STATE_UPDATE", joined(Value::Null));
    assert_eq!(bot.event("voice-changed").await["channel"], CHANNEL);
    assert_eq!(bot.event("voice-changed").await["previous-channel"], CHANNEL);

    // Turned off, it says goodbye, so that it isn't shown online for a while
    soon(bot.life.end()).await.unwrap();
    platforms.heard(|own| own["closed"] == 1000).await;
}

#[tokio::test]
async fn a_dropped_discord_bot_goes_on_where_it_was() {
    let platforms = Platforms::start().await;
    let (mut bot, _) = discord(&platforms);
    bot.online().await;
    platforms.discord("GUILD_CREATE", server());
    bot.until(|news| matches!(news, News::Places(_)).then_some(())).await;
    // Nobody hears of a drop that it comes back from at once
    platforms.say(Say::Close(1006 - 6));
    bot.until(|news| match news {
        News::Offline { why, .. } => panic!("{why}"),
        News::Online(_) => Some(()),
        _ => None,
    })
    .await;
    platforms.say(Say::Close(4000));
    bot.online().await;
    let who: Vec<u64> = platforms.kept().heard.iter().filter_map(|own| own["op"].as_u64()).filter(|op| *op != 1).collect();
    // The first ended the session, and the second didn't
    assert_eq!(who, [2, 2, 6]);
    assert!(platforms.kept().heard.iter().any(|own| own["op"] == 6 && own["d"]["session_id"] == "s1" && own["d"]["seq"].is_u64()));

    platforms.say(Say::Close(4014));
    let (why, again, is_new) = bot.offline().await;
    assert!(why.contains("privileged intent") && again.is_none() && is_new, "{why}");
}

#[tokio::test]
async fn a_login_that_did_not_work_is_tried_again_unless_it_was_refused() {
    let platforms = Platforms::start().await;
    let gateway = "/api/v10/gateway/bot";
    platforms.kept().answers.insert(gateway.into(), (503, Value::Null));
    let (mut bot, _) = discord(&platforms);
    let (why, again, is_new) = bot.offline().await;
    assert_eq!((why.as_str(), again, is_new), ("Discord answered 503", Some(Duration::from_secs(5)), true));

    platforms.kept().answers.insert(gateway.into(), (401, json!({ "message": "401: Unauthorized" })));
    let (mut bot, _) = discord(&platforms);
    let (why, again, _) = bot.offline().await;
    assert!(why.contains("token") && again.is_none(), "{why}");
}

fn interaction(id: &str, kind: u8, data: Value) -> Value {
    json!({
        "id": id, "type": kind, "token": "tok", "application_id": BOT, "guild_id": SERVER, "channel_id": CHANNEL,
        "member": { "user": { "id": PERSON, "username": "tworpian" } }, "data": data,
    })
}

#[tokio::test]
async fn a_discord_command_is_answered_in_the_way_that_discord_takes() {
    let platforms = Platforms::start().await;
    let (mut bot, session) = discord(&platforms);
    bot.online().await;
    let ping = json!({ "type": 1, "name": "ping", "options": [{ "name": "times", "type": 4, "value": 3 }] });
    let id = new_id();
    platforms.discord("INTERACTION_CREATE", interaction(&id, 2, ping.clone()));
    let used = bot.until(|news| if let News::Used(own) = news { Some(own) } else { None }).await;
    assert_eq!((used.name.as_str(), used.server.as_deref(), &used.options["times"]), ("ping", Some(SERVER), &json!(3)));
    assert_eq!(used.values, json!({ "interaction": id, "user": PERSON, "channel": CHANNEL, "server": SERVER }));
    assert_eq!(bot.life.session.counts().waiting, 1);

    let own = session.answers(&id).unwrap();
    let say = |content: &str| json!({ "content": content });
    let callback = format!("/interactions/{id}/tok/callback");
    assert_eq!(session.answer(&own, say("pong"), true, false).await.unwrap(), "900");
    assert_eq!(platforms.asked(&callback).await, json!({ "type": 4, "data": { "content": "pong", "flags": 64 } }));
    assert_eq!(bot.life.session.counts().waiting, 0);
    // Answering again changes that, and what follows is its own message
    session.answer(&own, say("pong!"), true, false).await.unwrap();
    assert_eq!(platforms.asked("PATCH /api/v10/webhooks/123456789012345678/tok/messages/@original").await["content"], "pong!");
    assert_eq!(session.answer(&own, say("more"), false, true).await.unwrap(), "901");
    assert_eq!(platforms.asked("POST /api/v10/webhooks/123456789012345678/tok").await, say("more"));
    assert!(session.show_modal(&own, json!({})).await.is_err());

    // What no flow answers is acknowledged: a command shows that the bot thinks, a click shows nothing
    let (slow, click) = (new_id(), (new_id().parse::<u64>().unwrap() + 1).to_string());
    platforms.discord("INTERACTION_CREATE", interaction(&slow, 2, ping));
    let mut clicked = interaction(&click, 3, json!({ "custom_id": "go", "values": ["a", "b"] }));
    clicked["message"] = json!({ "id": "5" });
    platforms.discord("INTERACTION_CREATE", clicked);
    let used = bot.event("component-used").await;
    assert_eq!((&used["component-id"], &used["pick"], &used["picks"]), (&json!("go"), &json!("a"), &json!(["a", "b"])));
    assert_eq!(platforms.asked(&format!("/{slow}/tok/callback")).await["type"], 5);
    assert_eq!(platforms.asked(&format!("/{click}/tok/callback")).await["type"], 6);
    // A flow that was slow still fills it in, and one that wants to be seen by one person starts over
    let own = session.answers(&slow).unwrap();
    soon(async { while session.answer(&own, say("late"), true, false).await.unwrap() != "901" {} }).await;
    assert_eq!(platforms.times("DELETE /api/v10/webhooks/123456789012345678/tok/messages/@original"), 1);
    assert_eq!(platforms.asked("POST /api/v10/webhooks/123456789012345678/tok").await["flags"], 64);
}

#[tokio::test]
async fn discord_has_exactly_the_saved_commands() {
    let platforms = Platforms::start().await;
    let (mut bot, session) = discord(&platforms);
    bot.online().await;
    let option = CommandOption { id: "o".into(), name: "who".into(), description: "Who".into(), r#type: OptionType::User, required: true };
    let own = Command { name: "hug".into(), description: "Hugs".into(), scope: GLOBAL.into(), options: vec![option], ..Default::default() };
    let there = Command { scope: SERVER.into(), ..own.clone() };
    let gone = "200000000000000009";
    platforms.kept().answers.insert(
        format!("/api/v10/applications/{BOT}/guilds/{SERVER}/commands"),
        (
            400,
            json!({
                "message": "Invalid Form Body", "code": 50035,
                "errors": { "0": { "name": { "_errors": [{ "code": "X", "message": "Too rude" }] } } },
            }),
        ),
    );
    let wrong = session.set_commands(&[own, there], &[gone.into()]).await.unwrap_err();
    assert_eq!(wrong.iter().map(|own| own.say("en")).collect::<Vec<_>>(), [format!("Guild {SERVER}: 0.name: Too rude")]);
    let all = platforms.asked(&format!("PUT /api/v10/applications/{BOT}/commands")).await;
    assert_eq!((&all[0]["name"], &all[0]["integration_types"], &all[0]["options"][0]["type"]), (&json!("hug"), &json!([0]), &json!(6)));
    assert_eq!(platforms.asked(&format!("/guilds/{gone}/commands")).await, json!([]));
}

#[tokio::test]
async fn a_telegram_bot_hears_what_is_new_and_answers_presses() {
    let platforms = Platforms::start().await;
    let person = json!({ "id": 42, "first_name": "Twor", "username": "tworpian" });
    let message =
        |text: &str| json!({ "message": { "message_id": 3, "from": person, "chat": { "id": -9, "type": "group", "title": "Tworple" }, "text": text } });
    // This was yesterday
    platforms.telegram(message("/old"));
    let root = platforms.address.clone();
    let mut own = None;
    let mut bot = Bot::start(|tells| {
        let session = Arc::new(Telegram::new(&root, TELEGRAM, tells));
        own = Some(session.clone());
        Session::Telegram(session)
    });
    let session = own.unwrap();
    let me = bot.online().await;
    assert_eq!((me.id.as_str(), me.name.as_str(), me.tag.as_str()), ("7654321", "Helper", "@HelperBot"));
    // Never where it's from, which holds the token
    assert_eq!(me.avatar, "data:image/jpeg;base64,YSBwaWN0dXJl");

    platforms.telegram(message("/echo@HelperBot  hi there"));
    let heard = bot.until(|news| if let News::Heard(own) = news { Some(own) } else { None }).await;
    assert_eq!((heard.author.as_str(), heard.channel.as_str()), ("@tworpian", "-9"));
    let used = bot.until(|news| if let News::Used(own) = news { Some(own) } else { None }).await;
    assert_eq!((used.name.as_str(), &used.values["arguments"], &used.values["chat"]), ("echo", &json!("hi there"), &json!("-9")));
    assert_eq!(session.chats(), [("-9".to_string(), "Tworple".to_string())]);

    let press = |id: &str| json!({ "callback_query": { "id": id, "from": person, "data": "go" } });
    platforms.telegram(press("p1"));
    let pressed = bot.event("button-pressed").await;
    assert_eq!((&pressed["button-id"], &pressed["press"], &pressed["chat"]), (&json!("go"), &json!("p1"), &Value::Null));
    session.answer_press("p1", "Done", false).await.unwrap();
    assert!(session.answer_press("p1", "Done", false).await.is_err());
    // One that no flow answers doesn't spin for ever
    platforms.telegram(press("p2"));
    bot.event("button-pressed").await;
    soon(async {
        while platforms.times("/answerCallbackQuery") < 2 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;

    // Another program runs it too
    let conflict = json!({ "ok": false, "description": "Conflict: terminated by other getUpdates request" });
    platforms.kept().answers.insert(format!("/bot{TELEGRAM}/getUpdates"), (409, conflict));
    platforms.telegram(press("p3"));
    let (why, again, _) = bot.offline().await;
    assert!(why.contains("Another program") && again.is_none() && !why.contains(TELEGRAM), "{why}");
}

#[tokio::test]
async fn a_slack_bot_hears_answers_and_changes_its_connection_quietly() {
    let platforms = Platforms::start().await;
    let root = format!("{}/api", platforms.address);
    let mut own = None;
    let mut bot = Bot::start(|tells| {
        let session = Arc::new(Slack::new(&root, SLACK, tells).unwrap());
        own = Some(session.clone());
        Session::Slack(session)
    });
    let session = own.unwrap();
    let me = bot.online().await;
    assert_eq!((me.id.as_str(), me.name.as_str(), me.tag.as_str()), ("A0123456789", "Helper", "@helper"));
    assert_eq!(session.workspace(), "Tworple");
    let places = bot.until(|news| if let News::Places(own) = news { Some(own) } else { None }).await;
    assert_eq!((places[0].id.as_str(), places[0].name.as_str(), places[0].members), ("C1", "general", 4));

    let event = |own: Value| json!({ "event": own });
    platforms.slack("events_api", event(json!({ "type": "message", "channel": "C1", "user": "U1", "ts": "1.1", "text": "mine" })));
    platforms.slack("events_api", event(json!({ "type": "message", "channel": "C1", "user": "U2", "ts": "1.2", "thread_ts": "1.0", "text": "hi" })));
    let heard = bot.event("message-received").await;
    assert_eq!((&heard["text"], &heard["message"]["id"], &heard["thread"]["id"]), (&json!("hi"), &json!("1.2"), &json!("1.0")));
    platforms.heard(|own| own["envelope_id"] == "e1").await;

    let address = format!("{}/answers/1", platforms.address);
    let command =
        |address: &str| json!({ "command": "/Echo", "text": " hi ", "trigger_id": "t1", "response_url": address, "user_id": "U2", "channel_id": "C1" });
    platforms.slack("slash_commands", command(&address));
    let used = bot.until(|news| if let News::Used(own) = news { Some(own) } else { None }).await;
    assert_eq!((used.name.as_str(), &used.values["arguments"]), ("echo", &json!("hi")));
    session.respond("t1", &json!({ "text": "hi" })).await.unwrap();
    assert_eq!(platforms.asked("POST /answers/1").await["text"], "hi");
    // An answer goes nowhere but to Slack
    platforms.slack("slash_commands", command("https://example.com/1"));
    bot.until(|news| matches!(news, News::Used(_)).then_some(())).await;
    assert_eq!(session.respond("t1", &json!({})).await.unwrap_err().key, "slack.slacksAnswerAddressForThis");

    platforms.say(Say::This(json!({ "type": "disconnect", "reason": "refresh_requested" })));
    bot.until(|news| match news {
        News::Offline { why, .. } => panic!("{why}"),
        News::Online(_) => Some(()),
        _ => None,
    })
    .await;
    platforms.slack("events_api", event(json!({ "type": "tokens_revoked", "tokens": { "bot": ["U1"] } })));
    let (why, again, _) = bot.offline().await;
    assert_eq!((why.as_str(), again), ("The bot's Slack token was revoked", None));
}
