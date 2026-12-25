//! Discord, Telegram and Slack, all at one address on this computer.
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use axum::{
    Router,
    body::to_bytes,
    extract::{
        Request, State, WebSocketUpgrade,
        ws::{CloseFrame, Message, WebSocket},
    },
    http::{StatusCode, header::CONTENT_TYPE},
    response::{IntoResponse, Response},
    routing::any,
};
use serde_json::{Value, json};
use tokio::{net::TcpListener, sync::mpsc, time::timeout};

/// Discord's application and user, and the token that's theirs.
pub const BOT: &str = "123456789012345678";
pub const DISCORD: &str = "MTIzNDU2Nzg5MDEyMzQ1Njc4.abc.def";
pub const TELEGRAM: &str = "7654321:aaaaaaaaaabbbbbbbbbbccccccccccddddd";
pub const SLACK: &str = r#"{"app":"xapp-1-A0123456789-42-0123456789abcdef","bot":"xoxb-111111111111111111111111"}"#;

/// What a connection is made to say, or how it ends.
pub enum Say {
    This(Value),
    Close(u16),
}

#[derive(Default)]
pub struct Kept {
    /// What was asked: the method and path, and what came with it.
    pub asked: Vec<(String, Value)>,
    /// What's answered instead of the usual, by path.
    pub answers: HashMap<String, (u16, Value)>,
    /// What Telegram has to tell.
    updates: Vec<Value>,
    told: i64,
    /// The connection that's open now, and what bots said over it.
    socket: Option<mpsc::UnboundedSender<Say>>,
    pub heard: Vec<Value>,
}

#[derive(Clone)]
pub struct Platforms {
    pub address: String,
    kept: Arc<Mutex<Kept>>,
}

impl Platforms {
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let own = Self { address: format!("http://{}", listener.local_addr().unwrap()), kept: Arc::default() };
        let app = Router::new().route("/socket/{*which}", any(socket)).fallback(answer).with_state(own.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        own
    }

    pub fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Has the open connection say this.
    pub fn say(&self, what: Say) {
        self.kept().socket.as_ref().expect("nobody is connected").send(what).ok().unwrap();
    }

    /// Something happens in Discord.
    pub fn discord(&self, what: &str, with: Value) {
        self.say(Say::This(json!({ "op": 0, "s": 7, "t": what, "d": with })));
    }

    pub fn telegram(&self, update: Value) {
        self.kept().updates.push(update);
    }

    /// Something in Slack, in its envelope.
    pub fn slack(&self, kind: &str, payload: Value) {
        self.say(Say::This(json!({ "envelope_id": "e1", "type": kind, "payload": payload })));
    }

    /// What was asked of this path, once it was.
    pub async fn asked(&self, path: &str) -> Value {
        soon(async {
            loop {
                if let Some((_, own)) = self.kept().asked.iter().rev().find(|(own, _)| own.ends_with(path)) {
                    return own.clone();
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
    }

    /// Waits until a bot said something like this over its connection.
    pub async fn heard(&self, is: impl Fn(&Value) -> bool) {
        soon(async {
            while !self.kept().heard.iter().any(&is) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await;
    }

    pub fn times(&self, path: &str) -> usize {
        self.kept().asked.iter().filter(|(own, _)| own.ends_with(path)).count()
    }
}

pub async fn soon<T>(what: impl Future<Output = T>) -> T {
    timeout(Duration::from_secs(20), what).await.expect("it never came")
}

async fn answer(State(own): State<Platforms>, request: Request) -> Response {
    let path = request.uri().path().to_string();
    let method = request.method().to_string();
    let kind = request.headers().get(CONTENT_TYPE).and_then(|own| own.to_str().ok()).unwrap_or_default().to_string();
    let body = to_bytes(request.into_body(), 1 << 20).await.unwrap();
    let body = if kind.contains("json") { serde_json::from_slice(&body).unwrap() } else { json!(String::from_utf8_lossy(&body)) };
    let is_poll = path.ends_with("getUpdates");
    let offset = body["offset"].as_i64().unwrap_or_default();
    let said = {
        let mut kept = own.kept();
        kept.asked.push((format!("{method} {path}"), body));
        kept.answers.get(&path).cloned()
    };
    if let Some((status, said)) = said {
        return (StatusCode::from_u16(status).unwrap(), said.to_string()).into_response();
    }
    if is_poll {
        return (StatusCode::OK, json!({ "ok": true, "result": updates(&own, offset).await }).to_string()).into_response();
    }
    let socket = own.address.replace("http", "ws");
    let said = match path.rsplit('/').next().unwrap() {
        "bot" => json!({ "url": format!("{socket}/socket/discord"), "session_start_limit": { "remaining": 9 } }),
        "@me" => json!({ "id": BOT, "username": "Helper" }),
        "getMe" => json!({ "ok": true, "result": { "id": 7_654_321, "username": "HelperBot", "first_name": "Helper" } }),
        "getUserProfilePhotos" => json!({ "ok": true, "result": { "photos": [[{ "file_id": "p1", "width": 160 }]] } }),
        "getFile" => json!({ "ok": true, "result": { "file_path": "photos/p1.jpg" } }),
        "p1.jpg" => return "a picture".into_response(),
        "auth.test" => json!({ "ok": true, "user_id": "U1", "user": "helper", "bot_id": "B1", "team": "Tworple", "team_id": "T1" }),
        "bots.info" => json!({ "ok": true, "bot": { "app_id": "A0123456789" } }),
        "users.info" => json!({ "ok": true, "user": { "name": "helper", "profile": { "display_name": "Helper" } } }),
        "apps.connections.open" => json!({ "ok": true, "url": format!("{socket}/socket/slack") }),
        "users.conversations" => json!({ "ok": true, "channels": [{ "id": "C1", "name": "general", "num_members": 4 }] }),
        "callback" => json!({ "resource": { "message": { "id": "900" } } }),
        _ => json!({ "ok": true, "result": { "message_id": 5, "chat": { "id": 9 } }, "id": "901", "channel_id": "300000000000000001", "ts": "5.5" }),
    };
    said.to_string().into_response()
}

/// What's new since then, once something is.
async fn updates(own: &Platforms, offset: i64) -> Vec<Value> {
    loop {
        {
            let mut kept = own.kept();
            // Those before are known
            let skip = (offset - kept.told).max(0) as usize;
            let skip = skip.min(kept.updates.len());
            kept.updates.drain(..skip);
            kept.told += skip as i64;
            if !kept.updates.is_empty() || offset < 0 {
                let first = kept.told;
                let all = kept.updates.iter().enumerate().map(|(at, update)| {
                    let mut update = update.clone();
                    update["update_id"] = json!(first + at as i64);
                    update
                });
                return all.collect();
            }
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

async fn socket(State(own): State<Platforms>, asks: WebSocketUpgrade, request: Request) -> Response {
    let is_discord = request.uri().path().contains("discord");
    asks.on_upgrade(move |socket| hold(own, socket, is_discord))
}

async fn hold(own: Platforms, mut socket: WebSocket, is_discord: bool) {
    let (say, mut to_say) = mpsc::unbounded_channel();
    let hello = if is_discord { json!({ "op": 10, "d": { "heartbeat_interval": 500 } }) } else { json!({ "type": "hello" }) };
    let _ = say.send(Say::This(hello));
    if !is_discord {
        own.kept().socket = Some(say.clone());
    }
    loop {
        tokio::select! {
            Some(what) = to_say.recv() => {
                let message = match what {
                    Say::This(own) => Message::text(own.to_string()),
                    Say::Close(code) => Message::Close(Some(CloseFrame { code, reason: "".into() })),
                };
                if socket.send(message).await.is_err() {
                    return;
                }
            }
            heard = socket.recv() => {
                let heard = match heard {
                    Some(Ok(Message::Text(text))) => serde_json::from_str::<Value>(&text).unwrap(),
                    Some(Ok(Message::Close(why))) => json!({ "closed": why.map(|own| own.code) }),
                    Some(Ok(_)) => continue,
                    _ => return,
                };
                if is_discord {
                    let answer = match heard["op"].as_u64() {
                        Some(1) => Some(json!({ "op": 11 })),
                        Some(2) => Some(json!({ "op": 0, "s": 1, "t": "READY", "d": {
                            "application": { "id": BOT },
                            "user": { "id": BOT, "username": "Helper", "avatar": "a1", "bot": true },
                            "session_id": "s1",
                            "resume_gateway_url": format!("{}/socket/discord", own.address.replace("http", "ws")),
                            "guilds": [{ "id": "200000000000000001", "unavailable": true }],
                        } })),
                        Some(6) => Some(json!({ "op": 0, "s": 9, "t": "RESUMED", "d": {} })),
                        _ => None,
                    };
                    if matches!(heard["op"].as_u64(), Some(2 | 6)) {
                        own.kept().socket = Some(say.clone());
                    }
                    if let Some(answer) = answer {
                        let _ = say.send(Say::This(answer));
                    }
                }
                own.kept().heard.push(heard);
            }
        }
    }
}
