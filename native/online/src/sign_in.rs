//! Signing in to a service with a browser on this computer, and staying signed in.
use std::{
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};

use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD as BASE64};
use paper::problem::{Problem, Result};
use reqwest::{Method, Url};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    time::timeout,
};

use crate::{
    Hosts, Secrets, Service, WORDS, host,
    web::{Ask, Failed, Sends, Web, until},
    word,
};

/// How long someone may take.
const LONGEST: Duration = Duration::from_secs(15 * 60);
/// The most a browser says to ask for a page.
const ASKED: usize = 64 << 10;
/// A token isn't used anymore this long before it ends.
const EARLY: Duration = Duration::from_secs(60);

/// What Paperboard is known as at a service.
#[derive(Clone)]
pub struct Client {
    pub id: String,
    /// Google wants it, and knows that it's in every copy of the program. Empty for others.
    pub secret: String,
}

impl Client {
    /// `None` in a build that wasn't given one.
    pub fn of(service: Service) -> Option<Self> {
        let (id, secret) = match service {
            Service::Google => (env!("GOOGLE_CLIENT_ID"), env!("GOOGLE_CLIENT_SECRET")),
            Service::Dropbox => (env!("DROPBOX_CLIENT_ID"), ""),
        };
        let is_whole = !id.is_empty() && (service != Service::Google || !secret.is_empty());
        is_whole.then(|| Self { id: id.into(), secret: secret.into() })
    }
}

/// What a service gave to stay signed in with.
pub struct SignedIn {
    pub service: Service,
    pub client: Client,
    pub token: String,
}

/// The browser's tab, which waits for how it went.
pub struct Tab(TcpStream);

fn query(fields: &[(&str, &str)]) -> String {
    let url = Url::parse_with_params("http://localhost/", fields).expect("an address");
    url.query().unwrap_or_default().into()
}

/// What a service says to a token request.
#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: Option<String>,
    #[serde(default = "hour")]
    expires_in: u64,
}

fn hour() -> u64 {
    3600
}

fn tokens(web: &Web, url: String, form: &[(&str, &str)]) -> Result<Tokens, Failed> {
    let headers = vec![("content-type", "application/x-www-form-urlencoded".to_string())];
    let ask = Ask { method: Method::POST, url, headers, sends: Sends::Text(query(form)) };
    Ok(web.ask(&ask, &mut |_| Ok(()))?.json()?)
}

/// Lets requests to a service in.
pub struct Session {
    url: String,
    client: Client,
    refresh: String,
    token: Mutex<Option<(String, Instant)>>,
}

impl Session {
    pub fn new(url: String, client: String, secrets: &Secrets) -> Self {
        let secret = |name| secrets.get(name).cloned().unwrap_or_default();
        Self { url, client: Client { id: client, secret: secret("client-secret") }, refresh: secret("refresh-token"), token: Mutex::default() }
    }

    pub fn header(&self, web: &Web) -> Result<(&'static str, String)> {
        // Whoever else needs one meanwhile waits for this one
        let mut token = self.token.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((token, until)) = &*token
            && *until > Instant::now()
        {
            return Ok(("authorization", format!("Bearer {token}")));
        }
        let mut form = vec![("grant_type", "refresh_token"), ("client_id", &self.client.id), ("refresh_token", &self.refresh)];
        form.extend((!self.client.secret.is_empty()).then_some(("client_secret", self.client.secret.as_str())));
        let new = tokens(web, self.url.clone(), &form).map_err(|failed| match failed {
            Failed::Refused { status: 400 | 401, text, .. } => {
                eprintln!("{} doesn't take the sign-in anymore: {text}", web.0);
                word("signInEnded").of(&web.0)
            }
            failed => failed.into(),
        })?;
        let until = Instant::now() + Duration::from_secs(new.expires_in).saturating_sub(EARLY);
        let (own, _) = token.insert((new.access_token, until));
        Ok(("authorization", format!("Bearer {own}")))
    }
}

fn random() -> Result<String> {
    let mut random = [0; 32];
    getrandom::fill(&mut random).map_err(Problem::system)?;
    Ok(BASE64.encode(random))
}

/// Has someone sign in. `open` gets the address for their browser, on this computer: it comes back to here.
/// `waits` is called all the while, and can end it.
pub fn sign_in(
    service: Service,
    client: Client,
    hosts: &Hosts,
    lang: &str,
    open: impl FnOnce(String),
    mut waits: impl FnMut() -> Result<()>,
) -> Result<(SignedIn, Tab)> {
    let web = Web(service.name().into());
    let (verifier, state) = (random()?, random()?);
    // Google takes any port. Dropbox comes back only to the address it was told once and for all
    let (own, port, auth, token, asks): (_, _, _, _, &[(&str, &str)]) = match service {
        Service::Google => (
            "127.0.0.1",
            0,
            format!("{}/o/oauth2/v2/auth", host(hosts, "google-accounts")?),
            format!("{}/token", host(hosts, "google-sign-in")?),
            &[("scope", "https://www.googleapis.com/auth/drive.file"), ("access_type", "offline"), ("prompt", "consent")],
        ),
        Service::Dropbox => (
            "localhost",
            45471,
            format!("{}/oauth2/authorize", host(hosts, "dropbox")?),
            format!("{}/oauth2/token", host(hosts, "dropbox-api")?),
            &[
                ("scope", "account_info.read files.metadata.read files.content.read files.content.write"),
                ("token_access_type", "offline"),
                ("force_reapprove", "true"),
            ],
        ),
    };
    let path = if service == Service::Google { "/callback" } else { "/" };
    let (to, mut came) = mpsc::unbounded_channel();
    let port = until(listen(port, path, state.clone(), to), || Ok(()))??;
    let back = format!("http://{own}:{port}{path}");
    let challenge = BASE64.encode(Sha256::digest(&verifier));
    let fields = [
        ("client_id", client.id.as_str()),
        ("redirect_uri", &back),
        ("response_type", "code"),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ];
    open(format!("{auth}?{}", query(&[&fields[..], asks].concat())));

    let came = until(async { timeout(LONGEST, came.recv()).await }, &mut waits)?;
    let (said, tab) = came.ok().flatten().ok_or_else(|| word("tooLate"))?;
    let told = |name: &str| said.query_pairs().find(|(own, _)| own == name).map(|(_, value)| value.into_owned());
    let got = match told("code") {
        Some(code) => {
            let form = [
                ("grant_type", "authorization_code"),
                ("code", code.as_str()),
                ("client_id", &client.id),
                ("redirect_uri", &back),
                ("code_verifier", &verifier),
                ("client_secret", &client.secret),
            ];
            let form = &form[..form.len() - usize::from(client.secret.is_empty())];
            tokens(&web, token, form).map_err(Problem::from).and_then(|new| new.refresh_token.ok_or_else(|| web.odd("no lasting sign-in")))
        }
        None if told("error").as_deref() == Some("access_denied") => Err(word("denied")),
        None => Err(web.odd(told("error").unwrap_or_else(|| "no code".into()))),
    };
    match got {
        Ok(token) => Ok((SignedIn { service, client, token }, Tab(tab))),
        Err(problem) => {
            Tab(tab).say(service, Some(&problem), lang);
            Err(problem)
        }
    }
}

type Came = (Url, TcpStream);

/// Waits for a browser on this computer. Returns the port.
async fn listen(port: u16, path: &'static str, state: String, to: mpsc::UnboundedSender<Came>) -> Result<u16> {
    let busy = |error: std::io::Error| if error.kind() == std::io::ErrorKind::AddrInUse { word("busy") } else { error.into() };
    let listener = TcpListener::bind(("127.0.0.1", port)).await.map_err(busy)?;
    let own = listener.local_addr()?.port();
    // A browser may take localhost for either. Not every computer has the second
    let second = if port > 0 { TcpListener::bind(("::1", port)).await.ok() } else { None };
    for listener in [Some(listener), second].into_iter().flatten() {
        let (state, to) = (state.clone(), to.clone());
        tokio::spawn(async move {
            loop {
                let caller = tokio::select! {
                    caller = listener.accept() => caller,
                    () = to.closed() => return,
                };
                let Ok((caller, _)) = caller else { continue };
                let (state, to) = (state.clone(), to.clone());
                tokio::spawn(async move {
                    // quiet: a browser may open one and say nothing, and may leave
                    if let Ok(Ok(Some(came))) = timeout(Duration::from_secs(30), answer(caller, path, &state)).await {
                        let _ = to.send(came);
                    }
                });
            }
        });
    }
    Ok(own)
}

/// What a browser came back with. Nothing when it asks for anything else.
async fn answer(mut caller: TcpStream, path: &str, state: &str) -> std::io::Result<Option<Came>> {
    let mut asked = Vec::new();
    while !asked.windows(4).any(|end| end == b"\r\n\r\n") {
        let mut more = [0; 4096];
        let length = caller.read(&mut more).await?;
        if length == 0 || asked.len() > ASKED {
            return Ok(None);
        }
        asked.extend_from_slice(&more[..length]);
    }
    let asked = String::from_utf8_lossy(&asked);
    let url = asked.strip_prefix("GET /").and_then(|rest| Url::parse(&format!("http://localhost/{}", rest.split(' ').next()?)).ok());
    match url.filter(|url| url.path() == path && url.query_pairs().any(|(name, value)| name == "state" && value == state)) {
        Some(url) => Ok(Some((url, caller))),
        None => {
            caller.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").await?;
            Ok(None)
        }
    }
}

impl Tab {
    /// Says how it went, which may be a while after the browser came back.
    pub fn say(self, service: Service, problem: Option<&Problem>, lang: &str) {
        let say = |key: &str| WORDS.get(lang, &format!("page.{key}"), &[("name", &service.name())]);
        let (tone, icon, title, mut texts) = match problem {
            None => ("done", "M7.5 12.5l3 3 6-6.5", say("done"), vec![say("doneNote")]),
            Some(problem) => ("failed", "M12 7v6M12 16.5v.5", say("failed"), vec![problem.say(lang), say("failedNote")]),
        };
        let safe = |text: &str| text.replace('&', "&amp;").replace('<', "&lt;");
        texts.iter_mut().for_each(|text| *text = format!("<p>{}</p>", safe(text)));
        let page = [
            ("{lang}", lang),
            ("{colors}", include_str!("../../../packages/paperui/src/styles/colors.css")),
            ("{font}", &base64::prelude::BASE64_STANDARD.encode(include_bytes!("../../../packages/paperui/src/font/NunitoSans.woff2"))),
            ("{tone}", tone),
            ("{icon}", icon),
            ("{title}", &safe(&title)),
            ("{text}", &texts.concat()),
        ];
        let page = page.iter().fold(include_str!("page.html").to_string(), |page, (name, value)| page.replacen(name, value, 1));
        let kind = "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store";
        let answer = format!("HTTP/1.1 200 OK\r\nConnection: close\r\n{kind}\r\nContent-Length: {}\r\n\r\n{page}", page.len());
        let Self(mut browser) = self;
        // quiet: the tab may be closed already
        let _ = until(async move { timeout(Duration::from_secs(5), browser.write_all(answer.as_bytes())).await }, || Ok(()));
    }
}
