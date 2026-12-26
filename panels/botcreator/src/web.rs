//! Asking the platforms things over the web, and the connections that they tell things over.
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::{SinkExt, StreamExt};
use reqwest::{
    Client, Method, RequestBuilder, StatusCode, Upgraded, Url,
    header::{AUTHORIZATION, CONNECTION, CONTENT_TYPE, HeaderMap, HeaderValue, SEC_WEBSOCKET_ACCEPT, SEC_WEBSOCKET_KEY, SEC_WEBSOCKET_VERSION, UPGRADE},
    multipart::{Form, Part},
};
use serde_json::Value;
use tokio::time::{Instant, sleep_until, timeout};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{Message, handshake::derive_accept_key, protocol::Role},
};

/// How long an answer may take, unless it's one that waits on purpose.
const ANSWER: Duration = Duration::from_secs(30);
/// How often one that has too much to do is asked again, and how long that may wait.
const TRIES: usize = 4;
const LONGEST_WAIT: Duration = Duration::from_secs(5 * 60);

/// How large a picture may be.
const LARGEST_PICTURE: usize = 1 << 20;

static CLIENT: LazyLock<Client> = LazyLock::new(|| fetch::client().http1_only().build().expect("a web client"));

/// Why something wasn't answered as it should be. No address is in it: some have a token.
#[derive(Debug, PartialEq)]
pub enum Trouble {
    Unreachable(String),
    /// The platform said no, in its own way.
    Refused {
        status: u16,
        said: Value,
    },
}

impl From<reqwest::Error> for Trouble {
    fn from(error: reqwest::Error) -> Self {
        Self::Unreachable(fetch::why(&error.without_url()))
    }
}

/// Something to ask.
pub struct Ask {
    method: Method,
    path: String,
    query: Vec<(&'static str, String)>,
    body: Option<Value>,
    fields: Vec<(String, String)>,
    file: Option<(&'static str, String, Vec<u8>)>,
    header: Option<(&'static str, String)>,
    timeout: Duration,
}

impl Ask {
    pub fn new(method: Method, path: impl Into<String>) -> Self {
        Self { method, path: path.into(), query: Vec::new(), body: None, fields: Vec::new(), file: None, header: None, timeout: ANSWER }
    }

    pub fn get(path: impl Into<String>) -> Self {
        Self::new(Method::GET, path)
    }

    pub fn post(path: impl Into<String>) -> Self {
        Self::new(Method::POST, path)
    }

    pub fn put(path: impl Into<String>) -> Self {
        Self::new(Method::PUT, path)
    }

    pub fn patch(path: impl Into<String>) -> Self {
        Self::new(Method::PATCH, path)
    }

    pub fn delete(path: impl Into<String>) -> Self {
        Self::new(Method::DELETE, path)
    }

    pub fn with(mut self, body: Value) -> Self {
        self.body = Some(body);
        self
    }

    pub fn query(mut self, name: &'static str, value: impl ToString) -> Self {
        self.query.push((name, value.to_string()));
        self
    }

    /// A form's field, instead of a body.
    pub fn field(mut self, name: impl Into<String>, value: impl ToString) -> Self {
        self.fields.push((name.into(), value.to_string()));
        self
    }

    /// A file in that form.
    pub fn file(mut self, part: &'static str, name: String, bytes: Vec<u8>) -> Self {
        self.file = Some((part, name, bytes));
        self
    }

    pub fn header(mut self, name: &'static str, value: String) -> Self {
        self.header = Some((name, value));
        self
    }

    pub fn within(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// What has a limit of its own: the same thing of the same place.
    fn route(&self) -> String {
        let mut parts = Vec::new();
        let mut before = "";
        for part in self.path.split('/') {
            let is_id = part.len() >= 17 && part.bytes().all(|own| own.is_ascii_digit());
            parts.push(if is_id && !matches!(before, "channels" | "guilds" | "webhooks") { "" } else { part });
            before = part;
        }
        // Telegram and Slack say it beside what they're asked
        let own = |key: &str| self.body.as_ref().map(|body| body[key].to_string()).filter(|own| own != "null");
        let field = || self.fields.iter().find(|(name, _)| matches!(name.as_str(), "chat_id" | "channel")).map(|(_, place)| place.clone());
        format!("{} {} {}", self.method, parts.join("/"), own("chat_id").or_else(field).unwrap_or_default())
    }
}

/// When a route may be asked again, which one waits for at a time.
type Turn = Arc<tokio::sync::Mutex<Instant>>;

/// One bot's way to its platform.
pub struct Web {
    root: String,
    authorization: Option<HeaderValue>,
    turns: Mutex<HashMap<String, Turn>>,
}

impl Web {
    /// `authorization` is what each request says, where it isn't in the address.
    pub fn new(root: String, authorization: Option<&str>) -> Self {
        let authorization = authorization.and_then(|own| HeaderValue::from_str(own).ok()).map(|mut own| {
            own.set_sensitive(true);
            own
        });
        Self { root, authorization, turns: Mutex::default() }
    }

    /// The JSON that answers, or nothing. What's asked of one route goes one after the other, in the
    /// order that it was asked, and waits when its platform says that it was too much.
    pub async fn ask(&self, ask: Ask) -> Result<Value, Trouble> {
        let route = ask.route();
        let turn = self.turns().entry(route.clone()).or_insert_with(|| Arc::new(Instant::now().into())).clone();
        let mut open = turn.lock().await;
        let mut tries = 1;
        let answer = loop {
            sleep_until(*open).await;
            let answer = self.request(&ask).send().await?;
            let (status, headers) = (answer.status(), answer.headers().clone());
            let said: Value = serde_json::from_slice(&answer.bytes().await?).unwrap_or_default();
            if number(&headers, "x-ratelimit-remaining") == Some(0.) {
                *open = Instant::now() + seconds(number(&headers, "x-ratelimit-reset-after"));
            }
            if status.is_success() {
                break Ok(said);
            }
            if status == StatusCode::TOO_MANY_REQUESTS && tries < TRIES {
                let wait = [&said["retry_after"], &said["parameters"]["retry_after"]].into_iter().find_map(Value::as_f64);
                let wait = seconds(wait.or_else(|| number(&headers, "retry-after")).or(Some(1.)));
                if wait <= LONGEST_WAIT {
                    *open = Instant::now() + wait;
                    tries += 1;
                    continue;
                }
            }
            break Err(Trouble::Refused { status: status.as_u16(), said });
        };
        // Nobody else waits for it, and there's nothing to wait for
        let mut turns = self.turns();
        if *open <= Instant::now() && Arc::strong_count(&turn) == 2 {
            turns.remove(&route);
        }
        answer
    }

    /// A picture, with what kind it is.
    pub async fn picture(&self, path: &str) -> Result<(String, Vec<u8>), Trouble> {
        let mut answer = self.request(&Ask::get(path)).send().await?;
        if !answer.status().is_success() {
            return Err(Trouble::Refused { status: answer.status().as_u16(), said: Value::Null });
        }
        let kind = answer.headers().get(CONTENT_TYPE).and_then(|own| own.to_str().ok()).filter(|own| own.starts_with("image/"));
        let kind = kind.unwrap_or("image/jpeg").to_string();
        let mut bytes = Vec::new();
        while let Some(more) = answer.chunk().await? {
            bytes.extend(more);
            if bytes.len() > LARGEST_PICTURE {
                return Err(Trouble::Unreachable("it's too large".into()));
            }
        }
        Ok((kind, bytes))
    }

    fn turns(&self) -> MutexGuard<'_, HashMap<String, Turn>> {
        self.turns.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn request(&self, ask: &Ask) -> RequestBuilder {
        let mut asks = CLIENT.request(ask.method.clone(), format!("{}{}", self.root, ask.path)).timeout(ask.timeout).query(&ask.query);
        if let Some(own) = &self.authorization {
            asks = asks.header(AUTHORIZATION, own.clone());
        }
        if let Some((name, value)) = &ask.header {
            asks = asks.header(*name, value);
        }
        if let Some(body) = &ask.body {
            asks = asks.header(CONTENT_TYPE, "application/json").body(body.to_string());
        }
        if let Some((part, name, bytes)) = &ask.file {
            let form = ask.fields.iter().fold(Form::new(), |form, (name, value)| form.text(name.clone(), value.clone()));
            asks = asks.multipart(form.part(*part, Part::bytes(bytes.clone()).file_name(name.clone())));
        } else if !ask.fields.is_empty() {
            asks = asks.form(&ask.fields);
        }
        asks
    }
}

/// Sends this to an address that a platform gave for it.
pub async fn post(address: Url, body: &Value) -> Result<(), Trouble> {
    let answer = CLIENT.post(address).timeout(ANSWER).header(CONTENT_TYPE, "application/json").body(body.to_string()).send().await?;
    let status = answer.status();
    if status.is_success() {
        return Ok(());
    }
    Err(Trouble::Refused { status: status.as_u16(), said: answer.text().await?.into() })
}

fn number(headers: &HeaderMap, name: &str) -> Option<f64> {
    headers.get(name)?.to_str().ok()?.parse().ok()
}

fn seconds(number: Option<f64>) -> Duration {
    Duration::try_from_secs_f64(number.unwrap_or_default()).unwrap_or_default()
}

/// A connection that both sides can say something over at any time.
pub type Socket = WebSocketStream<Upgraded>;

/// Opens one.
pub async fn connect(address: &str) -> Result<Socket, Trouble> {
    let address = address.replacen("ws", "http", 1);
    let strange = |why: &str| Trouble::Unreachable(why.into());
    let url = Url::parse(&address).ok().filter(fetch::is_safe).ok_or_else(|| strange("not an address"))?;
    let mut key = [0; 16];
    getrandom::fill(&mut key).map_err(|error| strange(&error.to_string()))?;
    let key = STANDARD.encode(key);
    let asks = CLIENT.get(url).header(CONNECTION, "Upgrade").header(UPGRADE, "websocket").header(SEC_WEBSOCKET_VERSION, "13").header(SEC_WEBSOCKET_KEY, &key);
    let opened = async {
        let answer = asks.send().await?;
        if answer.status() != StatusCode::SWITCHING_PROTOCOLS {
            return Err(Trouble::Refused { status: answer.status().as_u16(), said: Value::Null });
        }
        if answer.headers().get(SEC_WEBSOCKET_ACCEPT).is_none_or(|own| own != derive_accept_key(key.as_bytes()).as_str()) {
            return Err(strange("it isn't a connection for this"));
        }
        Ok(WebSocketStream::from_raw_socket(answer.upgrade().await?, Role::Client, None).await)
    };
    timeout(ANSWER, opened).await.unwrap_or_else(|_| Err(strange("it took too long")))
}

/// Why a connection ended, with the platform's own number and words for it.
#[derive(Debug, Default)]
pub struct Ended {
    pub code: Option<u16>,
    pub said: String,
}

impl Ended {
    fn why(said: impl ToString) -> Self {
        Self { code: None, said: said.to_string() }
    }
}

/// What's said next, as JSON. It's null when that only shows that the connection is there.
pub async fn next(socket: &mut Socket) -> Result<Value, Ended> {
    match socket.next().await {
        Some(Ok(Message::Text(text))) => serde_json::from_str(&text).map_err(Ended::why),
        Some(Ok(Message::Close(why))) => Err(why.map_or_else(Ended::default, |why| Ended { code: Some(why.code.into()), said: why.reason.to_string() })),
        Some(Ok(_)) => Ok(Value::Null),
        Some(Err(error)) => Err(Ended::why(error)),
        None => Err(Ended::default()),
    }
}

pub async fn say(socket: &mut Socket, message: &Value) -> Result<(), Ended> {
    socket.send(Message::text(message.to_string())).await.map_err(Ended::why)
}
