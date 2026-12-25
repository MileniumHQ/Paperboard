//! The web client: its files, and the same frames as on the daemon's socket, over a WebSocket.
use std::{env, fs, net::TcpListener as StdListener, path::PathBuf};

use anyhow::{Context, Result};
use axum::{
    Router,
    body::Bytes,
    extract::{
        State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, HeaderValue, Request, StatusCode, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::get,
    serve::ListenerExt,
};
use futures_util::{SinkExt, StreamExt};
use paper::{MAX_FRAME, ThemeChoice, link};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::mpsc::UnboundedSender,
};
use tower_http::services::ServeDir;

use crate::{
    hub::{Event, Place},
    panels::keep_from_panels,
    preferences,
};

/// How much goes into one message, and how much waits for a slow connection.
const CHUNK: usize = 64 * 1024;

/// Only what the page itself comes with may run or load.
const POLICY: &str = "default-src 'self'; connect-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

#[derive(Clone)]
struct Web {
    events: UnboundedSender<Event>,
    /// `127.0.0.1` and the port.
    host: String,
    home: PathBuf,
    page: PathBuf,
}

/// Listens on this computer only, and returns the address.
pub fn listen(events: UnboundedSender<Event>, home: PathBuf) -> Result<String> {
    let folder = match env::var_os("PAPERBOARD_WEB") {
        Some(folder) => PathBuf::from(folder),
        None => env::current_exe()?.parent().context("this program has no folder")?.join("web"),
    };
    let page = folder.join("index.html");
    anyhow::ensure!(page.is_file(), "the web client isn't in {}", folder.display());
    let listener = StdListener::bind(("127.0.0.1", 0)).context("no port is free")?;
    listener.set_nonblocking(true)?;
    let web = Web { events, host: listener.local_addr()?.to_string(), home, page };
    let address = format!("http://{}", web.host);
    let router = Router::new()
        .route("/", get(first))
        .route("/connect", get(connect))
        .fallback_service(ServeDir::new(folder))
        .layer(middleware::from_fn_with_state(web.clone(), guard))
        .with_state(web);
    let listener = TcpListener::from_std(listener)?.tap_io(|connection| {
        if let Err(error) = keep_from_panels(connection) {
            eprintln!("papercrane: a browser's connection may stay open too long: {error}");
        }
    });
    tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, router).await {
            eprintln!("papercrane: the web client can't be reached anymore: {error}");
        }
    });
    Ok(address)
}

/// Another site's page can't talk to this one, by its own address or by one that points here.
async fn guard(State(web): State<Web>, request: Request<axum::body::Body>, next: Next) -> Response {
    if !is_ours(request.headers(), web.host.as_bytes()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(POLICY));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

fn is_ours(headers: &HeaderMap, host: &[u8]) -> bool {
    let said = |name| headers.get(name).map(HeaderValue::as_bytes);
    said(header::HOST) == Some(host) && said(header::ORIGIN).is_none_or(|origin| origin.strip_prefix(b"http://") == Some(host))
}

/// The page, with how it should look from its first moment.
async fn first(State(web): State<Web>) -> Response {
    let page = match fs::read_to_string(&web.page) {
        Ok(page) => page,
        Err(error) => return (StatusCode::INTERNAL_SERVER_ERROR, format!("{}: {error}", web.page.display())).into_response(),
    };
    // quiet: Settings says that they can't be read
    let look = preferences::load(&web.home).unwrap_or_default();
    let lang = look.language.filter(|tag| tag.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'));
    let theme = match look.theme {
        ThemeChoice::System => None,
        ThemeChoice::Light => Some("light"),
        ThemeChoice::Dark => Some("dark"),
    };
    let on = |on: Option<bool>, value: &'static str| on.unwrap_or_default().then_some(value);
    let all = [
        ("lang", lang.as_deref()),
        ("data-paperui-theme", theme),
        ("data-paperui-motion", on(look.disable_animations, "reduced")),
        ("data-paperui-blur", on(look.disable_blur, "off")),
    ];
    let said: String = all.iter().filter_map(|(name, value)| Some(format!(" {name}=\"{}\"", (*value)?))).collect();
    Html(page.replacen("<html", &format!("<html{said}"), 1)).into_response()
}

async fn connect(State(web): State<Web>, upgrade: WebSocketUpgrade) -> Response {
    upgrade.max_message_size(MAX_FRAME + CHUNK).on_upgrade(move |socket| carry(socket, web.events))
}

/// Makes a WebSocket carry bytes, wherever its messages begin and end.
async fn carry(socket: WebSocket, events: UnboundedSender<Event>) {
    let (ours, theirs) = tokio::io::duplex(CHUNK);
    let (read, write) = tokio::io::split(theirs);
    let (sender, reader) = link::open(read, write);
    if events.send(Event::Connected(sender, reader, Place::Afar)).is_err() {
        return;
    }
    let (mut from_hub, mut to_hub) = tokio::io::split(ours);
    let (mut out, mut heard) = socket.split();
    let hear = async {
        while let Some(Ok(message)) = heard.next().await {
            match message {
                Message::Binary(bytes) => {
                    if to_hub.write_all(&bytes).await.is_err() {
                        break;
                    }
                }
                Message::Close(_) | Message::Text(_) => break,
                Message::Ping(_) | Message::Pong(_) => {}
            }
        }
    };
    let say = async {
        let mut chunk = vec![0; CHUNK];
        while let Ok(length @ 1..) = from_hub.read(&mut chunk).await {
            if out.send(Message::Binary(Bytes::copy_from_slice(&chunk[..length]))).await.is_err() {
                return;
            }
        }
        // quiet: it may have closed already
        let _ = out.close().await;
    };
    tokio::select! { () = hear => {}, () = say => {} }
}
