//! `papercrane mcp`, as an AI app uses it.
mod common;

use std::{path::Path, process::Stdio, time::Duration};

use common::{Daemon, ID, Peer};
use paper::{
    Control, FrameKind, Opening,
    blocks::{self, Blocks, Choice, Does, Offer, Project, Said, field, text},
};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

struct Agent {
    program: Child,
    tells: ChildStdin,
    hears: Lines<BufReader<ChildStdout>>,
    asks: u32,
}

impl Agent {
    fn start(home: &Path) -> Self {
        let mut program = Command::new(env!("CARGO_BIN_EXE_papercrane"))
            .arg("mcp")
            .env("PAPERBOARD_DIR", home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let (tells, hears) = (program.stdin.take().unwrap(), program.stdout.take().unwrap());
        Self { program, tells, hears: BufReader::new(hears).lines(), asks: 0 }
    }

    async fn tell(&mut self, message: &str) {
        self.tells.write_all(format!("{message}\n").as_bytes()).await.unwrap();
    }

    async fn hear(&mut self) -> Value {
        let line = timeout(Duration::from_secs(20), self.hears.next_line()).await.expect("it said nothing").unwrap().unwrap();
        serde_json::from_str(&line).unwrap()
    }

    async fn ask(&mut self, method: &str, params: Value) {
        self.asks += 1;
        self.tell(&json!({ "jsonrpc": "2.0", "id": self.asks, "method": method, "params": params }).to_string()).await;
    }

    async fn answer(&mut self, method: &str, params: Value) -> Value {
        self.ask(method, params).await;
        let mut answer = self.hear().await;
        assert_eq!(answer["id"], self.asks);
        answer["result"].take()
    }

    /// What a tool says, or why it failed.
    async fn call(&mut self, tool: &str, arguments: Value) -> Result<String, String> {
        let answer = self.answer("tools/call", json!({ "name": tool, "arguments": arguments })).await;
        let text = answer["content"][0]["text"].as_str().unwrap().to_string();
        if answer["isError"] == true { Err(text) } else { Ok(text) }
    }
}

fn offer() -> Offer {
    let mut offer = Offer::default();
    offer.add(
        "all",
        "apps",
        "",
        [
            blocks::command("echo").with([text("said")]).gives("text"),
            blocks::command("wipe").dangerous(),
            blocks::command("long"),
            blocks::command("count").with([field("token", "secret")]).gives("number"),
            blocks::command("weigh").with([field("file", "file")]).gives("number"),
            blocks::value("token", "secret"),
            blocks::event("happened").tells([text("what")]),
            blocks::kind("room", "text").listed().with([text("topic").asked()]),
        ],
    );
    offer.add("all", "apps", "house", [blocks::command("knock").with([field("room", "room"), text("way").one_of(["softly", "loudly"]).default("softly")])]);
    for block in &mut offer.blocks {
        block.name = format!("The {}", block.id);
        for field in block.inputs.iter_mut().chain(&mut block.fields) {
            field.name = format!("Its {}", field.key);
            field.choices.iter_mut().for_each(|own| own.label = own.value.as_str().unwrap().into());
        }
    }
    // Nothing has it, so it isn't worth telling of
    offer.add("all", "apps", "castle", [blocks::command("siege")]);
    offer.projects = [("a", "Seaside"), ("b", "Hilltop")]
        .map(|(id, name)| Project { id: id.into(), name: name.into(), sets: vec!["house".into()], ..Default::default() })
        .into();
    offer
}

/// Answers as the panel, and says when `long` is stopped.
async fn serve(mut panel: Peer, stopped: tokio::sync::mpsc::UnboundedSender<()>) {
    let mut blocks = Blocks::default();
    while let Ok(Some(frame)) = panel.reader.next().await {
        let said = match frame.kind {
            FrameKind::View => Said::Asked(frame.view, panel.sender.clone(), frame.read_json().unwrap()),
            _ => match frame.read_json().unwrap() {
                Control::OpenView(Opening { view, .. }) => Said::Opened(view),
                Control::CloseView { view } => Said::Ended(view),
                _ => continue,
            },
        };
        let Some(mut call) = blocks.hear(said, |_| offer()) else { continue };
        let answer = match (&call.does, call.id.as_str()) {
            (Does::Run, "echo") => Ok(json!(format!("heard {}", call.inputs.text("said")))),
            (Does::Run, "count") => Ok(json!(call.inputs.get("token").unwrap()["secret"].as_str().unwrap().len())),
            (Does::Run, "weigh") => Ok(json!(call.inputs.file("file").unwrap().size)),
            (Does::Run, "knock") => Err(format!("Nobody's home in {}, {}.", call.project, call.inputs.text("way"))),
            (Does::Read, "token") => Ok(json!({ "secret": "tok-4242" })),
            (Does::Values, "room") => Ok(json!([Choice { label: "Kitchen".into(), value: "k".into() }])),
            (Does::Field(field, value), "room") => Ok(json!(format!("{field} of {value}"))),
            (Does::Run, "long") => {
                let stopped = stopped.clone();
                tokio::spawn(async move {
                    call.reply.progress(0.5);
                    call.reply.stopped().await;
                    stopped.send(()).unwrap();
                });
                continue;
            }
            _ => Ok(Value::Null),
        };
        call.reply.answer(answer);
    }
}

#[tokio::test]
async fn an_agent_finds_blocks_and_runs_them() {
    let daemon = Daemon::start(&[]);
    let mut agent = Agent::start(daemon.dir.path());
    let hello = agent.answer("initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": {} })).await;
    assert_eq!((&hello["protocolVersion"], &hello["serverInfo"]["name"]), (&json!("2025-06-18"), &json!("paperboard")));
    let begins: String = hello["instructions"].as_str().unwrap().chars().take(512).collect();
    assert!(["search_blocks", "run_block", "script_guide", "panel_guide"].iter().all(|own| begins.contains(own)), "{begins}");
    agent.tell(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).await;
    agent.tell("{").await;
    assert_eq!(agent.hear().await["error"]["code"], -32700);
    agent.ask("resources/list", Value::Null).await;
    assert_eq!(agent.hear().await["error"]["code"], -32601);
    // Agents carry all of it along, however many panels there are
    let tools = agent.answer("tools/list", Value::Null).await;
    assert!(tools.to_string().len() < 6000, "{}", tools.to_string().len());

    assert!(agent.call("script_guide", json!({})).await.unwrap().contains("./paperboard.ts"));

    // The panel starts for it
    agent.ask("tools/call", json!({ "name": "search_blocks", "arguments": {} })).await;
    let (stopped, mut stops) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(serve(daemon.panel().await, stopped));
    let all = agent.hear().await["result"]["content"][0]["text"].to_string();
    assert!(all.contains(&format!("{ID} — Test (9 blocks) [projects: a \\\"Seaside\\\", b \\\"Hilltop\\\"]")) && all.contains("dev.paperboard.self"), "{all}");

    let found = agent.call("search_blocks", json!({ "query": "knock hilltop" })).await.unwrap();
    assert!(
        found.starts_with(&format!(
            "{ID} — Test\n[projects: a \"Seaside\", b \"Hilltop\"]\n Run:\n  {{project}}/command.knock(room, way?: softly|loudly = \"softly\") — The knock\n"
        )),
        "{found}"
    );
    // By an input, and by what one can be
    for words in ["way", "loudly"] {
        assert!(agent.call("search_blocks", json!({ "query": words })).await.unwrap().contains("command.knock"));
    }
    assert!(!agent.call("search_blocks", json!({ "query": "echo said" })).await.unwrap().contains("knock"), "it has none of them");
    let listed = agent.call("search_blocks", json!({ "panel": "test" })).await.unwrap();
    assert!(listed.contains("command.wipe DANGEROUS — The wipe\n") && listed.contains(" Types:\n  type.room — ") && !listed.contains("siege"), "{listed}");
    let whole = agent.call("search_blocks", json!({ "block": "test:a/command.knock, test:room, test:event.happened, test:command.none" })).await.unwrap();
    for said in [
        "now one of: \"k\" (Kitchen)",
        "way: text \"Its way\"; \"softly\" when left out; one of: \"softly\", \"loudly\"",
        "topic: text — Its topic",
        "A script listens to it: see script_guide.",
        "happened tells:\n  what: text — Its what",
        "Test has no block command.none.",
    ] {
        assert!(whole.contains(said), "{whole}");
    }

    assert_eq!(agent.call("run_block", json!({ "block": "test:command.echo", "inputs": { "said": "hi" } })).await.unwrap(), "heard hi");
    // Some apps give the inputs as text, and a file here is known by its path
    let file = daemon.dir.path().join("a.txt");
    std::fs::write(&file, "seven b").unwrap();
    let weigh = |path: &Path| json!({ "block": "test:command.weigh", "inputs": json!({ "file": path }).to_string() });
    assert_eq!(agent.call("run_block", weigh(&file)).await.unwrap(), "7");
    for (wrong, why) in [("a.txt", "isn't a full path"), ("/no/such", "can't be read"), ("/", "isn't a file")] {
        assert!(agent.call("run_block", weigh(Path::new(wrong))).await.unwrap_err().contains(why));
    }
    let failed = agent.call("run_block", json!({ "block": "test:b/command.knock", "inputs": { "room": "k" } })).await;
    assert_eq!(failed.unwrap_err(), "Nobody's home in b, softly.");
    let field = json!({ "block": "test:room", "inputs": { "field": "topic", "value": "k" } });
    assert_eq!(agent.call("read_block", field).await.unwrap(), "topic of \"k\"");

    // What can't be undone has its own tool, and only that
    let wipe = json!({ "block": "test:command.wipe" });
    assert!(agent.call("run_block", wipe.clone()).await.unwrap_err().contains("run_dangerous_block"));
    assert!(agent.call("read_block", wipe.clone()).await.unwrap_err().contains("run_dangerous_block"));
    assert!(agent.call("run_dangerous_block", json!({ "block": "test:command.long" })).await.unwrap_err().contains("isn't dangerous"));
    assert_eq!(agent.call("run_dangerous_block", wipe.clone()).await.unwrap(), "Done.");

    // Several in order. What fails ends it, and what can't be run is told before anything is
    let steps = |all: Value| json!({ "steps": all });
    let echo = |said: &str| json!({ "block": "test:command.echo", "inputs": { "said": said } });
    let read = json!({ "block": "test:value.token" });
    let all =
        agent.call("run_block", steps(json!([echo("hi"), read, echo("$1"), { "block": "test:command.count", "inputs": { "token": "$2" } }]))).await.unwrap();
    let lines: Vec<_> = all.lines().collect();
    assert!(lines[0] == "1. test:command.echo: heard hi" && lines[2] == "3. test:command.echo: heard heard hi" && lines[3].ends_with(": 8"), "{all}");
    assert!(!all.contains("4242"), "{all}");
    let knock = json!({ "block": "test:b/command.knock", "inputs": { "room": "k" } });
    let failed = agent.call("run_block", steps(json!([echo("hi"), knock, echo("no")]))).await.unwrap_err();
    assert!(failed.starts_with("Step 2 (test:b/command.knock) failed: Nobody's home in b, softly.\nWhat's after it wasn't run."), "{failed}");
    assert!(failed.ends_with("1. test:command.echo: heard hi"), "{failed}");
    for wrong in [json!([echo("hi"), wipe]), json!([echo("hi"), { "block": "test:command.none" }]), json!([echo("$1"), echo("hi")])] {
        assert!(agent.call("run_block", steps(wrong)).await.unwrap_err().starts_with("Nothing was run, as step "));
    }
    assert!(agent.call("run_dangerous_block", steps(json!([echo("hi"), wipe]))).await.unwrap().ends_with("2. test:command.wipe: Done."));

    // A secret goes in, and never comes out
    assert_eq!(agent.call("run_block", json!({ "block": "test:command.count", "inputs": { "token": "abc12" } })).await.unwrap(), "5");
    assert!(!agent.call("read_block", json!({ "block": "test:value.token" })).await.unwrap().contains("4242"));

    agent.ask("tools/call", json!({ "name": "run_block", "arguments": { "block": "test:command.long" } })).await;
    let long = agent.asks;
    // It's under way once another one that was asked later is done
    agent.call("run_block", json!({ "block": "test:command.echo", "inputs": { "said": "hi" } })).await.unwrap();
    agent.tell(&json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": long } }).to_string()).await;
    timeout(Duration::from_secs(10), stops.recv()).await.expect("it goes on").unwrap();
    assert_eq!(agent.answer("ping", Value::Null).await, json!({}));

    let nowhere = agent.call("search_blocks", json!({ "computer": "nowhere" })).await.unwrap_err();
    assert!(nowhere.contains("There's no computer nowhere."), "{nowhere}");
}

#[tokio::test]
async fn it_reaches_other_computers_and_says_when_one_is_away() {
    let (a, mut b) = (Daemon::start(&[]), Daemon::start(&[]));
    let ((mut at_a, _), (mut at_b, _)) = (a.app().await, b.app().await);
    at_b.say(&Control::ShowCode);
    let code = at_b.news(|news| if let Control::Pairing { code: Some(code), .. } = news { Some(code) } else { None }).await;
    at_a.say(&Control::AddComputer { address: code.address, code: code.digits });
    let other = at_a.news(|news| if let Control::Computers { others, .. } = news { others.into_iter().next() } else { None }).await.id;

    let mut agent = Agent::start(a.dir.path());
    let there = json!({ "block": "self:value.this-computer", "computer": other });
    assert_eq!(agent.call("read_block", there.clone()).await.unwrap(), other);
    b.process.kill().unwrap();
    b.process.wait().unwrap();
    let away = agent.call("read_block", there.clone()).await.unwrap_err();
    assert!(away.contains("can't be reached") && away.contains("Nothing was done there."), "{away}");
}

#[tokio::test]
async fn it_waits_for_paperboard_and_ends_with_its_app() {
    let dir = tempfile::tempdir().unwrap();
    let mut agent = Agent::start(dir.path());
    let read = json!({ "block": "self:value.paperboard-version" });
    assert!(agent.call("read_block", read.clone()).await.unwrap_err().contains("isn't running"));
    let daemon = Daemon::start_in(dir, &[]);
    daemon.connect().await;
    assert_eq!(agent.call("read_block", read).await.unwrap(), env!("CARGO_PKG_VERSION"));
    drop(agent.tells);
    assert!(timeout(Duration::from_secs(10), agent.program.wait()).await.expect("it goes on").unwrap().success());
}

/// It says what it is, and Paperboard keeps what it wrote. Scripts themselves are tested with Settings.
#[cfg(unix)]
#[tokio::test]
async fn an_agent_adds_a_script() {
    let daemon = Daemon::start(&[]);
    daemon.connect().await;
    let mut agent = Agent::start(daemon.dir.path());
    let mut script = json!({ "title": "Greeter", "icon": "waving_hand", "description": "Greets", "file": "greet.sh", "code": "while true; do sleep 0.1; done", "agent": "Test Agent" });
    assert_eq!(agent.call("add_script", script.clone()).await, Err("Say its model.".into()));
    script["model"] = "Tester 1".into();
    let added = agent.call("add_script", script).await.unwrap();
    let folder = daemon.dir.path().join("files/settings/scripts/greeter");
    assert!(added.starts_with("Added greeter, which is off.") && added.contains(folder.to_str().unwrap()), "{added}");
    let own = json!({ "script": "greeter" });
    let by = json!({ "field": "made-by", "value": "greeter" });
    assert_eq!(agent.call("read_block", json!({ "block": "settings:type.script", "inputs": by })).await.unwrap(), "Tester 1 · Test Agent");
    assert_eq!(agent.call("run_block", json!({ "block": "settings:command.start-script", "inputs": own })).await.unwrap(), "Done.");

    // The same from a shell, which has to say that it means it
    let shell = |more: &'static [&'static str]| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_papercrane"));
        command.args(["run", "settings:command.delete-script", r#"{"script":"greeter"}"#]).args(more).env("PAPERBOARD_DIR", daemon.dir.path());
        async move { command.output().await.unwrap() }
    };
    let refused = shell(&[]).await;
    assert!(!refused.status.success() && String::from_utf8_lossy(&refused.stderr).contains("--dangerous"), "{refused:?}");
    assert!(folder.exists());
    assert!(shell(&["--dangerous"]).await.status.success());
    for _ in 0..100 {
        if !folder.exists() {
            return;
        }
        // quiet: it ends first, and nothing says when it has
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("it's still there");
}

/// From nothing to a panel that runs, with what the guide says to do.
#[tokio::test]
async fn an_agent_makes_a_panel() {
    let daemon = Daemon::start(&[]);
    daemon.connect().await;
    let mut agent = Agent::start(daemon.dir.path());
    assert!(agent.call("panel_guide", json!({})).await.unwrap().contains("import_panel"));
    let folder = daemon.dir.path().join("work");
    agent.call("start_panel", json!({ "folder": folder, "id": "local.notes", "name": "Notes" })).await.unwrap();
    // What isn't built has no program
    assert!(agent.call("import_panel", json!({ "path": folder })).await.is_err());
    // What draws it comes from npm, and tests have no network
    std::fs::remove_file(folder.join("icon.svg")).unwrap();
    let built = Command::new("bun").arg("build.ts").current_dir(&folder).output().await.unwrap();
    assert!(built.status.success(), "{}", String::from_utf8_lossy(&built.stderr));
    let shown = agent.call("import_panel", json!({ "path": folder.join("build") })).await.unwrap();
    assert!(shown.starts_with("local.notes is in Paperboard. Its page shows:\n") && shown.contains("No notes yet"), "{shown}");

    let steps = json!([{ "on": "New note", "value": "Buy milk" }, { "on": "New note", "value": "Call Ada" }, { "on": "Delete", "in": "Buy milk" }, { "on": "New note", "value": " " }]);
    let used = agent.call("use_panel", json!({ "panel": "local.notes", "steps": steps })).await.unwrap();
    assert!(used.contains("Call Ada") && !used.contains("Buy milk") && used.contains("a danger note: Write something first"), "{used}");
    let missing = agent.call("use_panel", json!({ "panel": "local.notes", "steps": [{ "on": "Rename" }] })).await.unwrap_err();
    assert!(missing.contains("nothing to use") && missing.contains("New note"), "{missing}");
    // One that Paperboard reviewed has blocks for that, which say what can't be undone
    assert!(agent.call("use_panel", json!({ "panel": ID, "steps": [] })).await.unwrap_err().contains("only for panels that were uploaded"));
}
