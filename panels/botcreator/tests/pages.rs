//! Bots as people use them in a window, with stand-ins for their platforms.
#[expect(dead_code, reason = "the other tests use the rest of it")]
mod platforms;

use std::fs;

use paper::{Action, ViewMessage};
use platforms::{BOT, DISCORD, Platforms, SLACK, soon};
use serde_json::{Value, json};
use testkit::{Computer, Window};

const SERVER: &str = "200000000000000001";
const CHANNEL: &str = "300000000000000000";
const PERSON: &str = "400000000000000001";

async fn start() -> (Platforms, Computer, Window) {
    let platforms = Platforms::start().await;
    let computer = Computer::start("one", env!("CARGO_BIN_EXE_botcreator"));
    let urls = json!({ "discord": format!("{}/api", platforms.address), "telegram": platforms.address, "slack": platforms.address });
    let urls = json!({ "dev.paperboard.botcreator": urls });
    fs::write(computer.dir.path().join("local/endpoints.json"), urls.to_string()).unwrap();
    let window = computer.window().await;
    window.open();
    (platforms, computer, window)
}

fn says(window: &Window, words: &str) -> bool {
    window.shown.to_string().contains(words)
}

async fn until_says(window: &mut Window, words: &str) {
    soon(window.until(|window| says(window, words))).await;
}

fn is_there(window: &Window, component: &str, key: &str) -> bool {
    window.all(component).iter().any(|own| own["key"] == key)
}

/// Clicks a button once it's there and can be.
async fn click(window: &mut Window, key: &str) {
    soon(window.until(|window| window.all("PaperButton").iter().any(|own| own["key"] == key && own["disabled"] != true))).await;
    window.act("PaperButton", |own| own["key"] == key, "onClick", Value::Null);
}

async fn write(window: &mut Window, key: &str, words: &str) {
    soon(window.until(|window| is_there(window, "PaperInput", key))).await;
    window.act("PaperInput", |own| own["key"] == key, "onInput", words.into());
}

async fn show(window: &mut Window, page: &str) {
    window.act("PaperList", |own| own["key"] == "pages", "onValueChange", page.into());
    soon(window.until(|window| window.all("PaperList").iter().any(|own| own["key"] == "pages" && own["value"] == page))).await;
}

/// Chooses a platform, and goes on past the steps that only say what to do.
async fn to_the_step(window: &mut Window, platform: &str, steps: usize) {
    click(window, "new").await;
    soon(window.until(|window| is_there(window, "PaperMediaCard", platform))).await;
    window.act("PaperMediaCard", |own| own["key"] == platform, "onClick", Value::Null);
    for step in 0..steps {
        soon(window.until(|window| is_there(window, "PaperWizardStep", &format!("step {step}")))).await;
        window.act("PaperButton", |own| own["key"] == "on", "onClick", Value::Null);
    }
    soon(window.until(|window| is_there(window, "PaperWizardStep", &format!("step {steps}")))).await;
}

#[tokio::test]
async fn a_bot_is_made_used_and_deleted() {
    let (platforms, _computer, mut app) = start().await;
    until_says(&mut app, "No bots yet").await;
    to_the_step(&mut app, "discord", 8).await;
    click(&mut app, "on").await;
    until_says(&mut app, "Paste the bot token to go on.").await;
    write(&mut app, "credentials.botToken", "a.b.c").await;
    until_says(&mut app, "That isn't a bot token. A Discord").await;

    // What its platform says about a token is shown by its field
    platforms.kept().answers.insert("/api/v10/gateway/bot".into(), (401, json!({ "message": "401: Unauthorized" })));
    write(&mut app, "credentials.botToken", DISCORD).await;
    soon(app.until(|app| !says(app, "That isn't a bot token"))).await;
    click(&mut app, "on").await;
    soon(app.until(|app| app.all("PaperInput").iter().any(|own| own["error"].as_str().is_some_and(|own| !own.is_empty())))).await;
    platforms.kept().answers.clear();
    click(&mut app, "on").await;
    soon(app.until(|app| app.all("PaperPlaces").iter().any(|own| own["places"][0]["title"] == "Helper"))).await;
    until_says(&mut app, "Online").await;

    // A server, what's in it, and a message there
    let user = json!({ "id": PERSON, "username": "tworpian" });
    let kinds = [0, 2, 4, 5, 13, 15, 16, 99];
    let channels: Vec<Value> =
        kinds.iter().map(|kind| json!({ "id": format!("30000000000000000{}", kind % 90), "type": kind, "name": format!("c{kind}") })).collect();
    let made = json!({
        "id": SERVER, "name": "Tworple", "owner_id": PERSON, "member_count": 3, "channels": channels,
        "roles": [{ "id": "500000000000000001", "name": "Builders", "color": 0x00_ff00, "position": 1, "permissions": "0" }],
        "members": [{ "user": user, "roles": [] }], "voice_states": [],
    });
    platforms.discord("GUILD_CREATE", made);
    show(&mut app, "servers").await;
    soon(app.until(|app| is_there(app, "PaperMediaCard", SERVER))).await;
    app.act("PaperMediaCard", |own| own["key"] == SERVER, "onClick", Value::Null);
    until_says(&mut app, "#00ff00").await;
    assert!(says(&app, "Stage") && says(&app, "Announcement"));
    click(&mut app, "send").await;
    until_says(&mut app, "Write a message first.").await;
    write(&mut app, "message", " hi ").await;
    soon(app.until(|app| !says(app, "Write a message first."))).await;
    click(&mut app, "send").await;
    assert_eq!(platforms.asked(&format!("/channels/{CHANNEL}/messages")).await["content"], "hi");
    soon(app.until(|app| app.toasts.iter().any(|own| own.contains("Message sent")))).await;

    // A command, which starts out in the only server
    show(&mut app, "commands").await;
    click(&mut app, "create").await;
    soon(app.until(|app| is_there(app, "PaperInput", "Name"))).await;
    assert!(!says(&app, "Global commands"));
    app.act("PaperInput", |own| own["key"] == "Name", "onBlur", Value::Null);
    soon(app.until(|app| app.all("PaperInput").iter().any(|own| own["key"] == "Name" && own["error"] != ""))).await;
    write(&mut app, "Name", "/Ping").await;
    write(&mut app, "Description", "Says pong").await;
    click(&mut app, "add").await;
    write(&mut app, "OptionName(\"1\")", "times").await;
    write(&mut app, "OptionDescription(\"1\")", "How often").await;
    platforms.kept().answers.insert(format!("/api/v10/applications/{BOT}/guilds/{SERVER}/commands"), (200, json!([])));
    click(&mut app, "make").await;
    soon(app.until(|app| app.all("PaperModal").is_empty() && says(app, "/ping"))).await;
    assert_eq!(platforms.asked(&format!("/guilds/{SERVER}/commands")).await[0]["options"][0]["name"], "times");
    show(&mut app, "invite").await;
    until_says(&mut app, "permissions=").await;
    show(&mut app, "configuration").await;
    until_says(&mut app, BOT).await;

    // Its platform doesn't take its commands away, so that's asked again
    window_home(&mut app).await;
    platforms.kept().answers.insert(format!("/api/v10/applications/{BOT}/guilds/{SERVER}/commands"), (500, json!({})));
    let more = app.all("PaperMediaCard")[0]["key"].as_str().unwrap().to_string();
    click(&mut app, &format!("more {more}")).await;
    soon(app.until(|app| !app.all("PaperContextMenu").is_empty())).await;
    app.act("PaperContextMenuItem", |own| own["danger"] == true, "onClick", Value::Null);
    click(&mut app, "delete").await;
    until_says(&mut app, "Delete anyway").await;
    click(&mut app, "delete").await;
    until_says(&mut app, "No bots yet").await;
}

/// Back to all bots.
async fn window_home(window: &mut Window) {
    let back = window.all("PaperPlaces").iter().find_map(|own| own["places"][0].get("onBack").cloned()).unwrap();
    window.say(&ViewMessage::Act { on: Action::new(back), value: Value::Null });
    soon(window.until(|window| !window.all("PaperMediaCard").is_empty())).await;
}

#[tokio::test]
async fn slack_wants_a_name_and_two_tokens() {
    let (platforms, _computer, mut app) = start().await;
    to_the_step(&mut app, "slack", 0).await;
    click(&mut app, "on").await;
    soon(app.until(|app| app.all("PaperInput")[0]["error"] != "")).await;
    write(&mut app, "name", "Helper").await;
    soon(app.until(|app| app.all("PaperInput")[0]["error"] == "")).await;
    for step in 0..3 {
        click(&mut app, "on").await;
        soon(app.until(|app| is_there(app, "PaperWizardStep", &format!("step {}", step + 1)))).await;
    }
    let tokens: Value = serde_json::from_str(SLACK).unwrap();
    write(&mut app, "credentials.appToken", tokens["bot"].as_str().unwrap()).await;
    until_says(&mut app, "That isn't an app-level token.").await;
    write(&mut app, "credentials.appToken", tokens["app"].as_str().unwrap()).await;
    for step in 3..5 {
        click(&mut app, "on").await;
        soon(app.until(|app| is_there(app, "PaperWizardStep", &format!("step {}", step + 1)))).await;
    }
    write(&mut app, "credentials.botToken", tokens["bot"].as_str().unwrap()).await;
    click(&mut app, "on").await;
    soon(app.until(|app| app.all("PaperPlaces").iter().any(|own| own["places"][0]["title"] == "Helper"))).await;
    drop(platforms);
}
