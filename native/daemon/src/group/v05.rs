//! What v0.5 computers say to each other, which is how the group is kept: one JSON message with a
//! question and one with its answer, over a WebSocket.
use std::{
    io,
    pin::Pin,
    task::{Context as Task, Poll, ready},
    time::Duration,
};

use anyhow::{Context, Result, anyhow};
use futures_util::{SinkExt, StreamExt};
use paper::Trouble;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    time::timeout,
};
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async_with_config, client_async_with_config,
    tungstenite::{
        Message,
        client::IntoClientRequest,
        handshake::server::{ErrorResponse, Request, Response},
        http::{HeaderValue, StatusCode},
        protocol::WebSocketConfig,
    },
};

use super::tls::{ANSWER, Called, Secure};

const VERSION: u32 = 2;
const TOKEN: &str = "x-paperboard-token";
const LARGEST: usize = 20 * 1024 * 1024;
/// What a computer may send before it has signed in. v0.5 keeps what it brings to a pairing below
/// this.
const UNKNOWN: usize = 1024 * 1024;

/// It doesn't know who's asking.
pub const UNAUTHORIZED: &str = "AUTH_REQUIRED";

fn config() -> WebSocketConfig {
    WebSocketConfig::default().max_message_size(Some(LARGEST)).max_frame_size(Some(LARGEST))
}

/// The answer was no.
#[derive(Debug)]
pub struct Refused {
    pub code: String,
    pub why: String,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.why)
    }
}

impl std::error::Error for Refused {}

/// Asks another computer.
pub struct Asking {
    socket: WebSocketStream<Secure>,
    token: String,
    asked: u32,
}

impl Asking {
    pub async fn open(called: Called, token: &str) -> Result<Self> {
        let host = if called.host.contains(':') { format!("[{}]", called.host) } else { called.host };
        let mut request = format!("wss://{host}:{}/", called.port).into_client_request()?;
        if !token.is_empty() {
            request.headers_mut().insert(TOKEN, HeaderValue::from_str(token)?);
        }
        let opened = timeout(ANSWER, client_async_with_config(request, called.connection, Some(config()))).await;
        Ok(Self { socket: opened.context("no answer")??.0, token: token.into(), asked: 0 })
    }

    pub async fn ask(&mut self, action: &str, mut with: Value) -> Result<Value> {
        self.asked += 1;
        with["v"] = VERSION.into();
        if !self.token.is_empty() {
            with["token"] = self.token.clone().into();
        }
        let id = self.asked.to_string();
        self.socket.send(Message::text(json!({ "id": id, "action": action, "params": with }).to_string())).await?;
        let answered = async {
            while let Some(message) = self.socket.next().await {
                let Message::Text(text) = message? else { continue };
                let mut said: Value = serde_json::from_str(&text)?;
                // It may say other things too, which nobody here asked for
                if said["id"] != id {
                    continue;
                }
                return match said["error"].as_str() {
                    Some(why) => Err(Refused { code: said["code"].as_str().unwrap_or_default().into(), why: why.chars().take(500).collect() }.into()),
                    None => Ok(said["result"].take()),
                };
            }
            Err(anyhow!("it closed the connection"))
        };
        timeout(ANSWER, answered).await.context("it didn't answer")?
    }
}

/// A computer that asks here.
pub struct Asked {
    socket: WebSocketStream<Limited>,
    /// What it signed in with as it connected.
    pub token: String,
}

pub struct Question {
    id: Value,
    pub action: String,
    pub with: Value,
}

impl Asked {
    pub async fn open(connection: Secure) -> Result<Self> {
        let mut token = String::new();
        let greet = |request: &Request, response: Response| {
            // Only browsers say where they come from, and none belongs here
            if request.headers().contains_key("origin") {
                let mut refused = ErrorResponse::new(None);
                *refused.status_mut() = StatusCode::FORBIDDEN;
                return Err(refused);
            }
            token = request.headers().get(TOKEN).and_then(|token| token.to_str().ok()).unwrap_or_default().into();
            Ok(response)
        };
        let limited = Limited { connection, left: Some(UNKNOWN) };
        let socket = timeout(ANSWER, accept_hdr_async_with_config(limited, greet, Some(config()))).await.context("no answer")??;
        Ok(Self { socket, token })
    }

    /// It has signed in, so it may send as much as it likes.
    pub fn trust(&mut self) {
        self.socket.get_mut().left = None;
    }

    /// `None` once the connection has ended in any way, or it said nothing for so long.
    pub async fn next(&mut self, within: Duration) -> Result<Option<Question>> {
        loop {
            let text = match timeout(within, self.socket.next()).await {
                Ok(Some(Ok(Message::Text(text)))) => text,
                Ok(Some(Ok(Message::Close(_)) | Err(_)) | None) | Err(_) => return Ok(None),
                Ok(Some(Ok(_))) => continue,
            };
            let mut said: Value = serde_json::from_str(&text)?;
            let action = said["action"].as_str().unwrap_or_default().to_string();
            let with = if said["params"].is_object() { said["params"].take() } else { json!({}) };
            return Ok(Some(Question { id: said["id"].take(), action, with }));
        }
    }

    pub async fn answer(&mut self, question: Question, answer: Result<Value>) -> Result<()> {
        let mut said = json!({ "type": "response", "id": question.id });
        match answer {
            Ok(result) => said["result"] = result,
            Err(error) => {
                let refused = error.downcast_ref::<Refused>();
                said["result"] = Value::Null;
                said["error"] = format!("{error:#}").into();
                said["code"] = refused.map_or("INVALID_PARAMS", |refused| &refused.code).into();
            }
        }
        Ok(timeout(ANSWER, self.socket.send(Message::text(said.to_string()))).await.context("it takes no answer")??)
    }
}

/// What went wrong, for people.
pub fn trouble(error: &anyhow::Error) -> Trouble {
    if let Some(trouble) = error.downcast_ref::<Trouble>() {
        return trouble.clone();
    }
    match error.downcast_ref::<Refused>() {
        Some(refused) if refused.code == UNAUTHORIZED => Trouble::NotHeardOf,
        Some(refused) if refused.why.starts_with("Unknown action") => Trouble::OtherVersion,
        Some(refused) => Trouble::Said { text: refused.why.clone() },
        None => Trouble::Unreachable { detail: format!("{error:#}") },
    }
}

/// A connection that may bring only so much.
struct Limited {
    connection: Secure,
    left: Option<usize>,
}

impl AsyncRead for Limited {
    fn poll_read(mut self: Pin<&mut Self>, task: &mut Task<'_>, into: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let before = into.filled().len();
        ready!(Pin::new(&mut self.connection).poll_read(task, into))?;
        let came = into.filled().len() - before;
        if let Some(left) = &mut self.left {
            *left = left.checked_sub(came).ok_or_else(|| io::Error::other("it sent too much before signing in"))?;
        }
        Poll::Ready(Ok(()))
    }
}

impl AsyncWrite for Limited {
    fn poll_write(mut self: Pin<&mut Self>, task: &mut Task<'_>, bytes: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.connection).poll_write(task, bytes)
    }

    fn poll_flush(mut self: Pin<&mut Self>, task: &mut Task<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.connection).poll_flush(task)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, task: &mut Task<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.connection).poll_shutdown(task)
    }
}
