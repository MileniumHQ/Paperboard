//! What Home shows of a server, with this test as Home.
#![cfg(unix)]
mod common;

use std::fs;

use common::*;
use serde_json::{Value, json};
use testkit::Window;

fn stat(own: &Window) -> Option<Value> {
    own.all("PaperWidgetStat").into_iter().next().map(|own| own["value"].clone())
}

#[tokio::test]
async fn its_widgets_say_how_it_is_and_run_it() {
    let a = host("a");
    let (mut status, mut tall, mut players, mut console, mut list, mut script) = (
        a.computer.window().await,
        a.computer.window().await,
        a.computer.window().await,
        a.computer.window().await,
        a.computer.window().await,
        a.computer.window().await,
    );
    let one = &[("server", "one")];
    status.open_widget("status", (2, 1), one);
    tall.open_widget("status", (2, 2), one);
    players.open_widget("players", (2, 2), one);
    console.open_widget("console", (4, 1), one);
    list.open_widget("motd", (4, 1), one);
    status.until(|own| stat(own) == Some("Offline".into()) && has(own, "Paper 1.21.4") && has(own, &format!(":{}", a.port))).await;
    players.until(|own| has(own, "The server is offline")).await;
    console.until(|own| has(own, "No server output yet")).await;
    list.until(|own| has(own, "Hi from a") && has(own, "\"Offline\"")).await;

    tall.until(|own| stat(own) == Some("Offline".into())).await;

    // Nobody accepts Mojang's terms here
    press(&status, "Start server");
    status.until(|own| has(own, "Couldn't start the server") && !has(own, "Mojang")).await;
    press(&tall, "Start");
    tall.until(|own| has(own, "Mojang")).await;
    press(&tall, "Open");
    tall.until(|own| own.opened.len() == 1).await;
    for own in [&mut status, &mut tall] {
        press(own, "Dismiss");
        own.until(|own| stat(own) == Some("Offline".into())).await;
    }
    fs::write(a.server.join("eula.txt"), "eula=true").unwrap();
    press(&status, "Start server");
    status.until(|own| stat(own) == Some("0 / 20".into()) && has(own, "players online")).await;
    tall.until(|own| has(own, "\"Online\"")).await;
    players.until(|own| has(own, "No one is online") && has(own, "\"0/20\"")).await;
    console.until(|own| own.all("PaperWidgetRows").iter().any(|own| own["rows"].as_array().unwrap().len() == 2)).await;

    run(&mut script, "run-command", json!({ "command": "Ash joined the game" })).await.unwrap();
    players.until(|own| own.all("PaperWidgetRows").iter().any(|own| own["rows"][0]["label"] == "Ash")).await;
    console
        .until(|own| own.all("PaperWidgetRows").iter().any(|own| own["rows"][1]["label"] == "Ash joined the game" && own["rows"][1]["detail"] == "12:00:00"))
        .await;
    list.until(|own| has(own, "\"1/20\"")).await;
    status.until(|own| stat(own) == Some("1 / 20".into())).await;

    // Stopping sends whoever plays away, so it asks
    press(&status, "Stop server");
    status.until(|own| has(own, "Stop Server a?") && has(own, "1 player is online")).await;
    press(&status, "Cancel");
    status.until(|own| stat(own).is_some()).await;
    press(&status, "Stop server");
    status.until(|own| has(own, "Stop Server a?")).await;
    press(&status, "Stop");
    for own in [&mut status, &mut tall] {
        own.until(|own| stat(own) == Some("Offline".into())).await;
    }
    players.until(|own| has(own, "The server is offline")).await;

    let mut gone = a.computer.window().await;
    gone.open_widget("status", (2, 1), &[("server", "two")]);
    gone.until(|own| has(own, "Choose a server in the widget options")).await;
}
