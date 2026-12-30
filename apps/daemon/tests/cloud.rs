//! Paperboard Cloud as this daemon sees it: `cloud.ts` stands in for it and for a browser that comes
//! through it, with the code that Cloud's own site has, and it lies when it's told to.
mod common;

use std::{fs, path::PathBuf, process::Stdio, time::Duration};

use common::{Daemon, Peer, hello, pair, until};
use paper::{
    Control,
    cloud::{CloudNews, CloudWant},
    link,
};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines},
    net::TcpStream,
    process::{Child, ChildStdin, ChildStdout, Command},
    time::{sleep, timeout},
};

struct Cloud {
    _program: Child,
    tells: ChildStdin,
    hears: Lines<BufReader<ChildStdout>>,
    origin: String,
}

impl Cloud {
    async fn start(passkey: &str) -> Self {
        testkit::older::code();
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/cloud.ts");
        let mut command = Command::new("bun");
        command.args([script, passkey]).stdin(Stdio::piped()).stdout(Stdio::piped()).kill_on_drop(true);
        let mut program = command.spawn().expect("these tests need bun");
        let (tells, hears) = (program.stdin.take().unwrap(), BufReader::new(program.stdout.take().unwrap()).lines());
        let mut own = Self { _program: program, tells, hears, origin: String::new() };
        own.origin = own.does("origin", json!({})).await.as_str().unwrap().into();
        own
    }

    /// What it did, or why it couldn't.
    async fn tries(&mut self, what: &str, mut with: Value) -> Result<Value, String> {
        with["do"] = what.into();
        self.tells.write_all(format!("{with}\n").as_bytes()).await.unwrap();
        let line = timeout(Duration::from_secs(20), self.hears.next_line()).await.expect("Cloud hangs").unwrap().expect("Cloud ended");
        let said: Value = serde_json::from_str(&line).unwrap();
        said["error"].as_str().map_or_else(|| Ok(said["ok"].clone()), |error| Err(error.into()))
    }

    async fn does(&mut self, what: &str, with: Value) -> Value {
        self.tries(what, with).await.unwrap()
    }

    /// Links this daemon, with whatever `meanwhile` does to the answer before it's fetched.
    async fn link(&mut self, daemon: &Daemon, lie: Option<Value>) -> CloudNews {
        let (mut app, _) = daemon.app().await;
        app.say(&Control::Cloud { ask: 3, want: CloudWant::Link { cloud: self.origin.clone(), app: String::new(), stay: false } });
        let CloudNews::Page { address, code, .. } = about_cloud(&mut app).await else { panic!("no page") };
        assert_eq!(self.does("approve", json!({ "address": address })).await, code);
        if let Some(lie) = lie {
            self.does("swap", lie).await;
        }
        about_cloud(&mut app).await
    }

    async fn computers(&mut self, wanted: impl Fn(&[Value]) -> bool) -> Vec<Value> {
        for _ in 0..1000 {
            let all = self.does("computers", json!({})).await.as_array().unwrap().clone();
            if wanted(&all) {
                return all;
            }
            sleep(Duration::from_millis(20)).await;
        }
        panic!("Cloud lists {}", self.does("computers", json!({})).await);
    }

    /// The ID of the only one, once it's there.
    async fn computer(&mut self) -> String {
        let all = self.computers(|all| all.len() == 1 && all[0]["online"] == true).await;
        all[0]["computerId"].as_str().unwrap().into()
    }

    /// A browser that has come in, as the hub is to see it.
    async fn browser(&mut self, how: Value) -> Result<Peer, String> {
        let port = self.tries("open", how).await?["port"].as_u64().unwrap() as u16;
        let (read, write) = TcpStream::connect(("127.0.0.1", port)).await.unwrap().into_split();
        let (sender, reader) = link::open(read, write);
        Ok(Peer { sender, reader, views: 0, computers: None, told: Vec::new() })
    }
}

async fn about_cloud(app: &mut Peer) -> CloudNews {
    app.news(|news| if let Control::CloudSays { news, .. } = news { Some(news) } else { None }).await
}

/// Everything that a computer trusts, as it's kept.
fn trust(daemon: &Daemon) -> [String; 3] {
    ["cloud.json", "shared.json", "network.json"].map(|name| fs::read_to_string(daemon.dir.path().join("local").join(name)).unwrap_or_default())
}

async fn linked(passkey: &str) -> (Daemon, Cloud, String) {
    let (daemon, mut cloud) = (Daemon::start(&[]), Cloud::start(passkey).await);
    assert_eq!(cloud.link(&daemon, None).await, CloudNews::Linked { trouble: None });
    let computer = cloud.computer().await;
    (daemon, cloud, computer)
}

async fn is_welcome(mut browser: Peer) -> Peer {
    browser.say(&hello(""));
    assert!(matches!(browser.hear().await, Control::Welcome { .. }));
    browser
}

#[tokio::test]
async fn a_browser_comes_in_with_a_passkey_and_then_with_its_pass() {
    for passkey in ["ES256", "Ed25519"] {
        let (daemon, mut cloud, computer) = linked(passkey).await;
        let first = is_welcome(cloud.browser(json!({ "computer": computer, "how": "touch" })).await.unwrap()).await;
        let second = is_welcome(cloud.browser(json!({ "computer": computer, "how": "pass" })).await.unwrap()).await;
        // It may take part, but not in what's only for programs of this computer
        let (mut second, _first) = (second, first);
        second.say(&Control::ShowCode);
        second.news(|news| if let Control::Refused { .. } = news { Some(()) } else { None }).await;

        // All of it ends with the link, whatever Cloud says to that
        cloud.does("lie", json!({ "route": "DELETE", "status": 500, "body": {} })).await;
        let (mut app, _) = daemon.app().await;
        app.say(&Control::Cloud { ask: 3, want: CloudWant::Unlink });
        assert_eq!(about_cloud(&mut app).await, CloudNews::Done { body: Value::Null });
        cloud.computers(|all| all[0]["online"] == false).await;
        cloud.does("honest", json!({})).await;
        cloud.computers(<[Value]>::is_empty).await;
    }
}

#[tokio::test]
async fn nothing_that_cloud_says_changes_what_is_trusted() {
    let (daemon, mut cloud, computer) = linked("ES256").await;
    let before = trust(&daemon);
    let touch = json!({ "computer": computer, "how": "touch" });
    is_welcome(cloud.browser(touch.clone()).await.unwrap()).await;

    // A passkey that isn't trusted here, and one that Cloud says is
    let mut wrong = touch.clone();
    wrong["wrong"] = true.into();
    assert_eq!(cloud.browser(wrong).await.err().unwrap(), "wrong_target");
    // The same message twice ends the session, as does one that nobody sealed
    for how in [json!({ "twice": 1 }), json!({ "twice": 2 })] {
        let mut twice = touch.clone();
        twice["twice"] = how["twice"].clone();
        if let Ok(mut browser) = cloud.browser(twice).await {
            browser.say(&hello(""));
            while let Ok(Some(_)) = timeout(Duration::from_secs(10), browser.reader.next()).await.expect("the session goes on") {}
        }
    }
    let nonsense = [
        json!({ "type": "session:frame", "clientId": "x", "seq": 0, "ciphertext": "AAAA" }),
        json!({ "type": "session:auth", "clientId": "x", "assertion": {}, "browserKey": "" }),
        json!({ "type": "session:hello", "clientId": "x", "computerId": computer }),
        json!({ "type": "relay:passes", "notBefore": -1 }),
        json!({ "type": "unlink" }),
        json!({ "kind": "mcp_request", "id": "x" }),
        json!([1, 2]),
    ];
    for message in nonsense {
        cloud.does("say", json!({ "computer": computer, "message": message })).await;
    }
    // It still listens
    is_welcome(cloud.browser(json!({ "computer": computer, "how": "pass" })).await.unwrap()).await;

    // Passes from before now are over. Those from later on aren't, whatever it says
    cloud.does("heard", json!({})).await;
    cloud.does("say", json!({ "computer": computer, "message": { "type": "relay:passes", "notBefore": 9_000_000_000_000_000_u64 } })).await;
    sleep(Duration::from_millis(100)).await;
    assert_eq!(cloud.browser(json!({ "computer": computer, "how": "pass" })).await.err().unwrap(), "expired");
    is_welcome(cloud.browser(touch.clone()).await.unwrap()).await;

    // Not knowing it, or anything else that isn't so
    for lie in [json!({ "status": 401, "body": { "error": "invalid_daemon_token" } }), json!({ "status": 200, "body": { "removed": true } })] {
        cloud.does("lie", json!({ "route": ".", "status": lie["status"], "body": lie["body"] })).await;
        cloud.does("drop", json!({ "computer": computer })).await;
        sleep(Duration::from_millis(1500)).await;
    }
    cloud.does("honest", json!({})).await;
    assert_eq!(trust(&daemon), before);
    is_welcome(cloud.browser(touch).await.unwrap()).await;
}

/// What a computer heard from others through Cloud: how often, by each.
fn heard(daemon: &Daemon) -> Value {
    serde_json::from_str::<Value>(&trust(daemon)[0]).unwrap()["heard"].take()
}

async fn until_left(cloud: &mut Cloud, wanted: usize) {
    while cloud.does("envelopes", json!({})).await.as_array().unwrap().len() < wanted {
        sleep(Duration::from_millis(50)).await;
    }
}

/// Has each ask what others left, which is done once they all did.
async fn look_again(cloud: &mut Cloud, computers: &[&str]) {
    cloud.does("requests", json!({})).await;
    for computer in computers {
        cloud.does("drop", json!({ "computer": computer })).await;
    }
    let mut looks = 0;
    while looks < computers.len() {
        sleep(Duration::from_millis(50)).await;
        let requests = cloud.does("requests", json!({})).await;
        looks += requests.as_array().unwrap().iter().filter(|request| request.as_str().unwrap().starts_with("GET /v1/mesh/")).count();
    }
}

#[tokio::test]
async fn every_computer_of_the_group_is_linked_and_hears_the_others() {
    let (a, mut cloud, first) = linked("ES256").await;
    // One that's paired after the link has it too, and the browser believes the first about it
    let b = Daemon::start(&[]);
    let ((mut at_a, _), (mut at_b, _)) = (a.app().await, b.app().await);
    pair(&mut at_b, &a, &mut at_a).await;
    let all = cloud.computers(|all| all.len() == 2 && all.iter().all(|own| own["online"] == true && own["certs"][0].is_object())).await;
    let second = all.iter().map(|own| own["computerId"].as_str().unwrap()).find(|id| *id != first).unwrap();
    for computer in [&*first, second] {
        is_welcome(cloud.browser(json!({ "computer": computer, "how": "touch" })).await.unwrap()).await;
    }
    // They look each minute, and when Cloud is back
    until_left(&mut cloud, 2).await;
    look_again(&mut cloud, &[&first, second]).await;
    until(|| heard(&a)[second].is_u64() && heard(&b)[&first].is_u64()).await;

    // Something older, or that another wrote, is left out
    let envelopes = cloud.does("envelopes", json!({})).await;
    let from = |id: &str| envelopes.as_array().unwrap().iter().find(|own| own["computerId"] == id).unwrap().clone();
    let mut newer = from(second);
    newer["version"] = (newer["version"].as_u64().unwrap() + 1_000_000).into();
    let mut swapped = from(second);
    swapped["computerId"] = first.clone().into();
    let before = (trust(&b)[1].clone(), heard(&a));
    for envelope in [newer, swapped, json!({ "computerId": second })] {
        cloud.does("leave", json!({ "envelope": envelope })).await;
    }
    look_again(&mut cloud, &[&first, second]).await;
    sleep(Duration::from_millis(200)).await;
    assert_eq!((trust(&b)[1].clone(), heard(&a)), before);

    // Unlinking one unlinks both, wherever the other hears of it
    at_b.say(&Control::Cloud { ask: 3, want: CloudWant::Unlink });
    cloud.computers(<[Value]>::is_empty).await;
}

#[tokio::test]
async fn a_link_is_only_what_the_page_answered() {
    let (daemon, mut cloud) = (Daemon::start(&[]), Cloud::start("ES256").await);
    drop(daemon.app().await);
    let before = trust(&daemon);
    let other = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    let lies = [
        json!({ "field": "publicKeyCose" }),
        json!({ "field": "credentialId" }),
        json!({ "field": "approvalId", "value": other }),
        json!({ "field": "nonce", "value": other }),
        json!({ "field": "proof", "value": other }),
        json!({ "field": "more", "value": true }),
    ];
    for lie in lies {
        let said = cloud.link(&daemon, Some(lie.clone())).await;
        assert!(matches!(&said, CloudNews::Failed { code, .. } if code.is_empty()), "{lie}: {said:?}");
    }
    assert_eq!(trust(&daemon), before);
}

#[tokio::test]
async fn an_ai_app_may_only_do_what_the_passkey_allowed() {
    let (daemon, mut cloud, computer) = linked("ES256").await;
    let call = |method: &str, params: Value| json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params });
    let grant = cloud.does("grant", json!({ "computer": computer, "scopes": ["discover", "read"] })).await;
    let ask =
        async |cloud: &mut Cloud, grant: &Value, payload: Value| cloud.does("mcp", json!({ "computer": computer, "grant": grant, "payload": payload })).await;
    let tools = ask(&mut cloud, &grant, call("tools/list", json!({}))).await;
    let names: Vec<_> = tools["result"]["tools"].as_array().unwrap().iter().map(|tool| tool["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["search_blocks", "read_block"]);
    let found = ask(&mut cloud, &grant, call("tools/call", json!({ "name": "search_blocks", "arguments": { "panel": "dev.paperboard.self" } }))).await;
    assert_eq!(found["result"]["isError"], false, "{found}");
    assert_eq!(ask(&mut cloud, &grant, json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).await, Value::Null);

    // More than that, or not from someone who may allow it
    for payload in [call("tools/call", json!({ "name": "run_block" })), call("tools/call", json!({ "name": "made_up" })), call("resources/list", json!({}))] {
        assert_eq!(ask(&mut cloud, &grant, payload).await["error"]["code"], -32003);
    }
    let mut wider = grant.clone();
    wider["grant"]["scopes"] = json!(["discover", "read", "run"]);
    let wrong = cloud.does("grant", json!({ "computer": computer, "scopes": ["run"], "wrong": true })).await;
    let over = cloud.does("grant", json!({ "computer": computer, "scopes": ["run"], "until": 1000 })).await;
    let forever = cloud.does("grant", json!({ "computer": computer, "scopes": ["run"], "until": 9_000_000_000_000_u64 })).await;
    for grant in [wider, wrong, over, forever] {
        assert_eq!(ask(&mut cloud, &grant, call("ping", json!({}))).await["error"]["code"], -32001);
    }

    // Neither several steps nor a path is a way around that
    let runs = cloud.does("grant", json!({ "computer": computer, "scopes": ["run"] })).await;
    let names = ask(&mut cloud, &runs, call("tools/list", json!({}))).await["result"]["tools"].to_string();
    assert!(names.contains("wait_for_run") && !names.contains("\"name\":\"read_block\""), "{names}");
    let read = json!({ "block": "self:value.paperboard-version" });
    let file = json!({ "name": "key", "type": "text/plain", "size": 9, "path": "/etc/hostname", "computer": computer });
    let gives = json!({ "block": "self:command.update-all", "inputs": { "any": [file] } });
    for (steps, why) in [(json!([read, read]), "didn't allow"), (json!([gives]), "No block gave you the file key")] {
        let refused = ask(&mut cloud, &runs, call("tools/call", json!({ "name": "run_block", "arguments": { "steps": steps } }))).await;
        assert!(refused["result"]["isError"] == true && refused["result"]["content"][0]["text"].as_str().unwrap().contains(why), "{refused}");
    }

    // Taken back
    let id = grant["grant"]["grantId"].as_str().unwrap().to_string();
    let (app, _) = daemon.app().await;
    app.say(&Control::Cloud { ask: 3, want: CloudWant::RemoveApp { id: id.clone() } });
    until(|| trust(&daemon)[1].contains(&format!("cloud/revoked/{id}"))).await;
    assert_eq!(ask(&mut cloud, &grant, call("ping", json!({}))).await["error"]["code"], -32001);
}

#[tokio::test]
async fn whoever_links_here_can_stay_signed_in() {
    let (daemon, mut cloud) = (Daemon::start(&[]), Cloud::start("ES256").await);
    let (mut app, _) = daemon.app().await;
    let link = |cloud: &Cloud| CloudWant::Link { cloud: cloud.origin.clone(), app: String::new(), stay: true };
    let ask = |method: &str, path: &str, body: Option<Value>| CloudWant::Ask { method: method.into(), path: path.into(), body };
    let mut last = 0;
    let mut want = async |app: &mut Peer, want: CloudWant| {
        last += 1;
        app.say(&Control::Cloud { ask: last, want });
        app.news(|news| if let Control::CloudSays { ask, news } = news { Some((ask, news)) } else { None }).await
    };
    let failed = |(_, news): (u32, CloudNews)| if let CloudNews::Failed { code, .. } = news { code } else { panic!("{news:?}") };
    let account = || ask("GET", "/v1/account", None);
    assert_eq!(failed(want(&mut app, account()).await), "unauthenticated");

    // A newer one takes its place, and someone may say no to it
    assert!(matches!(want(&mut app, link(&cloud)).await, (2, CloudNews::Page { .. })));
    let (asked, news) = want(&mut app, link(&cloud)).await;
    assert_eq!((asked, failed((asked, news))), (2, "late".into()));
    let CloudNews::Page { address, .. } = about_cloud(&mut app).await else { panic!("no page") };
    cloud.does("approve", json!({ "address": address, "deny": true })).await;
    assert_eq!(failed((3, about_cloud(&mut app).await)), "denied");

    let (_, CloudNews::Page { address, .. }) = want(&mut app, link(&cloud)).await else { panic!("no page") };
    cloud.does("approve", json!({ "address": address })).await;
    assert_eq!(about_cloud(&mut app).await, CloudNews::Linked { trouble: None });
    let (_, CloudNews::Done { body }) = want(&mut app, account()).await else { panic!("no account") };
    assert_eq!(body["account"]["email"], "someone@example.com");
    // Only what's of the account can be asked
    assert_eq!(failed(want(&mut app, ask("GET", "/v1/../x", None)).await), "");
    let (_, CloudNews::Done { body }) = want(&mut app, ask("POST", "/v1/billing/quote", Some(json!({ "planId": "plus" })))).await else { panic!("no quote") };
    assert!(body["immediateChargeCents"].is_u64() && body["recurringCents"].is_u64() && body["revision"].is_u64(), "{body}");
    let old = json!({ "planId": "plus", "revision": 7 });
    assert_eq!(failed(want(&mut app, ask("POST", "/v1/billing/subscribe", Some(old))).await), "stale_revision");

    // The session is only where secrets are, and not for longer than that
    let session = cloud.does("session", json!({})).await["token"].as_str().unwrap().to_string();
    let holding = || {
        let files = fs::read_dir(daemon.dir.path().join("local")).unwrap().flatten().filter(|own| own.path().is_file());
        let holds = files.filter(|own| String::from_utf8_lossy(&fs::read(own.path()).unwrap()).contains(&session));
        holds.map(|own| own.file_name().into_string().unwrap()).collect::<Vec<_>>()
    };
    assert_eq!(holding(), ["secrets.json"]);
    let (_, went) = want(&mut app, CloudWant::SignOut).await;
    assert_eq!(went, CloudNews::Done { body: Value::Null });
    assert!(holding().is_empty());
    assert_eq!(failed(want(&mut app, account()).await), "unauthenticated");
    // It's still linked
    cloud.computer().await;
}

#[tokio::test]
async fn the_command_line_links_and_unlinks() {
    let (daemon, mut cloud) = (Daemon::start(&[]), Cloud::start("ES256").await);
    drop(daemon.app().await);
    let papercrane = |args: &[&str]| {
        let mut command = Command::new(PathBuf::from(env!("CARGO_BIN_EXE_papercrane")));
        command.args(args).env("PAPERBOARD_DIR", daemon.dir.path()).stdout(Stdio::piped()).kill_on_drop(true).spawn().unwrap()
    };
    let mut link = papercrane(&["cloud", "link", "--cloud", &cloud.origin]);
    let mut lines = BufReader::new(link.stdout.take().unwrap()).lines();
    let mut page = String::new();
    while page.is_empty() {
        page = lines.next_line().await.unwrap().unwrap().trim().strip_prefix("http").map(|rest| format!("http{rest}")).unwrap_or_default();
    }
    let code = cloud.does("approve", json!({ "address": page })).await;
    let mut rest = String::new();
    lines.into_inner().read_to_string(&mut rest).await.unwrap();
    assert!(rest.contains(code.as_str().unwrap()) && rest.ends_with("Linked. Every computer paired with this one is linked too.\n"), "{rest}");
    assert!(link.wait().await.unwrap().success());
    cloud.computer().await;
    assert!(papercrane(&["cloud", "unlink"]).wait().await.unwrap().success());
    cloud.computers(<[Value]>::is_empty).await;
}
