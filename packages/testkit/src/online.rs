//! Stand-ins for the services that keep backups: a bucket, Google Drive and Dropbox, all at one address.
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use axum::{
    Router,
    body::{Bytes, to_bytes},
    extract::{Request, State},
    http::{Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use tokio::net::TcpListener;

/// What a bucket is asked with. Any other key is refused.
pub const KEY: &str = "AKIDTEST";
pub const BUCKET: &str = "photos";
/// Where the bucket is, and it says so when it's asked as if it were elsewhere.
pub const REGION: &str = "garage";
/// What signs in to both others, and the code that a browser brings.
pub const REFRESH: &str = "refresh-1";
pub const CODE: &str = "code-1";
/// How many files are listed at once.
const PAGE: usize = 2;

/// What's in them.
#[derive(Default)]
pub struct Kept {
    /// By path.
    pub bucket: BTreeMap<String, Vec<u8>>,
    pub dropbox: BTreeMap<String, Vec<u8>>,
    /// By ID.
    pub google: BTreeMap<String, OnGoogle>,
    /// Refuses the next requests so often, as one that has too much to do.
    pub busy: u32,
    /// Nobody is signed in anymore.
    pub signed_out: bool,
    /// Whose Dropbox it is.
    pub account: String,
    /// Parts of files on their way to Dropbox.
    session: Vec<u8>,
    next: u32,
    asked: Vec<String>,
}

#[derive(Clone, Default)]
pub struct OnGoogle {
    pub name: String,
    pub parent: String,
    pub properties: Value,
    pub description: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone)]
pub struct Online {
    pub address: String,
    kept: Arc<Mutex<Kept>>,
}

impl Online {
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let own = Self { address, kept: Arc::new(Mutex::new(Kept { account: "someone".into(), ..Default::default() })) };
        let router = Router::new().fallback(answer).with_state(own.clone());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        own
    }

    pub fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The methods and paths that were asked for since the last time.
    pub fn asked(&self) -> Vec<String> {
        std::mem::take(&mut self.kept().asked)
    }
}

fn query(uri: &Uri, name: &str) -> Option<String> {
    let all = uri.query()?.split('&').find_map(|field| field.strip_prefix(name)?.strip_prefix('='))?;
    Some(plain(&all.replace('+', " ")))
}

fn plain(text: &str) -> String {
    let (mut bytes, mut rest) = (Vec::new(), text.bytes());
    while let Some(byte) = rest.next() {
        let mut digit = || char::from(rest.next().unwrap()).to_digit(16).unwrap() as u8;
        bytes.push(if byte == b'%' { digit() << 4 | digit() } else { byte });
    }
    String::from_utf8(bytes).unwrap()
}

type Answer = Result<Response, (StatusCode, String)>;

fn no(status: u16, why: impl Into<String>) -> Answer {
    Err((StatusCode::from_u16(status).unwrap(), why.into()))
}

fn say(value: &Value) -> Answer {
    Ok(value.to_string().into_response())
}

async fn answer(State(own): State<Online>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let body = to_bytes(body, usize::MAX).await.unwrap();
    let header = |name: &str| parts.headers.get(name).and_then(|value| value.to_str().ok()).unwrap_or_default().to_string();
    let path = plain(parts.uri.path());
    let mut kept = own.kept();
    kept.asked.push(format!("{} {path}", parts.method));
    if kept.busy > 0 {
        kept.busy -= 1;
        return (StatusCode::TOO_MANY_REQUESTS, [("retry-after", "0")]).into_response();
    }
    let asked = Asked { own: &own, method: parts.method.clone(), uri: &parts.uri, body };
    let authorization = header("authorization");
    let may = authorization == "Bearer access-1" && !kept.signed_out;
    let answer = match &path[..] {
        "/token" | "/oauth2/token" => asked.token(&kept),
        path if path.starts_with("/drive/v3/") || path.starts_with("/upload/drive/v3/") => match may || path.ends_with("/session") {
            true => asked.google(&mut kept, path),
            false => no(401, json!({ "error": { "message": "Invalid Credentials" } }).to_string()),
        },
        path if path.starts_with("/2/") => match may {
            true => asked.dropbox(&mut kept, path, &header("dropbox-api-arg")),
            false => no(401, json!({ "error_summary": "expired_access_token/" }).to_string()),
        },
        path => asked.bucket(&mut kept, path, &authorization),
    };
    answer.into_response()
}

struct Asked<'a> {
    own: &'a Online,
    method: Method,
    uri: &'a Uri,
    body: Bytes,
}

impl Asked<'_> {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_default()
    }

    fn token(&self, kept: &Kept) -> Answer {
        let form: Uri = format!("/?{}", String::from_utf8_lossy(&self.body)).parse().unwrap();
        let field = |name| query(&form, name).unwrap_or_default();
        if field("grant_type") == "authorization_code" {
            assert!(field("code_verifier").len() > 40 && !field("redirect_uri").is_empty());
            return if field("code") == CODE { say(&json!({ "access_token": "access-1", "refresh_token": REFRESH })) } else { no(400, "{}") };
        }
        if kept.signed_out || field("refresh_token") != REFRESH {
            return no(400, json!({ "error": "invalid_grant" }).to_string());
        }
        say(&json!({ "access_token": "access-1", "expires_in": 3600 }))
    }

    fn bucket(&self, kept: &mut Kept, path: &str, authorization: &str) -> Answer {
        let error = |status, code: &str, more: &str| {
            no(status, format!("<?xml version=\"1.0\"?><Error><Code>{code}</Code><Message>{code} &amp; more</Message>{more}</Error>"))
        };
        let Some(name) = path.strip_prefix(&format!("/{BUCKET}/")) else { return error(404, "NoSuchBucket", "") };
        if !authorization.contains(&format!("Credential={KEY}/")) {
            return error(403, "InvalidAccessKeyId", "");
        }
        if !authorization.contains(&format!("/{REGION}/s3/")) {
            return error(400, "AuthorizationHeaderMalformed", &format!("<Region>{REGION}</Region>"));
        }
        match self.method {
            Method::PUT => drop(kept.bucket.insert(name.into(), self.body.to_vec())),
            Method::DELETE => drop(kept.bucket.remove(name)),
            _ if name.is_empty() => {
                let (start, after) = (query(self.uri, "prefix").unwrap(), query(self.uri, "continuation-token").unwrap_or_default());
                let found: Vec<_> = kept.bucket.iter().filter(|(name, _)| name.starts_with(&start) && **name > after).collect();
                let safe = |text: &str| text.replace('&', "&amp;");
                let files: String = found
                    .iter()
                    .take(PAGE)
                    .map(|(name, bytes)| format!("<Contents><Key>{}</Key><Size>{}</Size></Contents>", safe(name), bytes.len()))
                    .collect();
                let more = found.len() > PAGE;
                let next = if more { format!("<NextContinuationToken>{}</NextContinuationToken>", safe(found[PAGE - 1].0)) } else { String::new() };
                return Ok(format!("<ListBucketResult><IsTruncated>{more}</IsTruncated>{files}{next}</ListBucketResult>").into_response());
            }
            _ => match kept.bucket.get(name) {
                Some(bytes) => return Ok(bytes.clone().into_response()),
                None => return error(404, "NoSuchKey", ""),
            },
        }
        Ok(StatusCode::NO_CONTENT.into_response())
    }

    fn google(&self, kept: &mut Kept, path: &str) -> Answer {
        let id = path.strip_prefix("/drive/v3/files/").unwrap_or_default();
        match (&self.method, path) {
            (_, "/drive/v3/about") => say(&json!({ "storageQuota": { "limit": "1000", "usage": "400" } })),
            (&Method::POST, "/drive/v3/files" | "/upload/drive/v3/files") => {
                let what = self.json();
                let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
                kept.next += 1;
                let id = format!("g{}", kept.next);
                kept.google.insert(id.clone(), OnGoogle { name: text(&what["name"]), parent: text(&what["parents"][0]), ..Default::default() });
                let session = format!("{}/upload/drive/v3/{id}/session", self.own.address);
                Ok(([("location", session)], json!({ "id": id }).to_string()).into_response())
            }
            (&Method::PUT, path) => {
                let id = path.split('/').nth(4).unwrap();
                kept.google.get_mut(id).unwrap().bytes = self.body.to_vec();
                say(&json!({}))
            }
            (_, "/drive/v3/files") => {
                let asked = query(self.uri, "q").unwrap();
                let quoted = |after: &str| asked.split_once(after).map(|(_, rest)| rest.split('\'').next().unwrap());
                let parent = asked.strip_prefix('\'').map_or("", |rest| rest.split('\'').next().unwrap());
                let name = quoted("name = '");
                let is_wanted = |file: &OnGoogle| {
                    file.parent == parent
                        && name.is_none_or(|name| file.name == name)
                        && (!asked.contains("appProperties") || file.properties["pbFormat"] == "2")
                };
                let after = query(self.uri, "pageToken").unwrap_or_default();
                let found: Vec<_> = kept.google.iter().filter(|(id, file)| is_wanted(file) && **id > after).collect();
                let shown = |(id, file): &(&String, &OnGoogle)| {
                    let mut shown = json!({ "id": id, "name": file.name, "size": file.bytes.len().to_string() });
                    if !file.properties.is_null() {
                        (shown["appProperties"], shown["description"]) = (file.properties.clone(), file.description.clone().into());
                    }
                    shown
                };
                let mut page = json!({ "files": found.iter().take(PAGE).map(shown).collect::<Vec<_>>() });
                if found.len() > PAGE {
                    page["nextPageToken"] = found[PAGE - 1].0.as_str().into();
                }
                say(&page)
            }
            (&Method::DELETE, _) if kept.google.remove(id).is_some() => Ok(StatusCode::NO_CONTENT.into_response()),
            (&Method::GET, _) if kept.google.contains_key(id) => match query(self.uri, "alt") {
                Some(_) => Ok(kept.google[id].bytes.clone().into_response()),
                None => say(&json!({ "id": id, "trashed": false })),
            },
            _ => no(404, json!({ "error": { "message": "File not found" } }).to_string()),
        }
    }

    fn dropbox(&self, kept: &mut Kept, path: &str, with: &str) -> Answer {
        let with = serde_json::from_str(with).unwrap_or_else(|_| self.json());
        let own = |what: &Value| what["path"].as_str().unwrap_or_default().to_string();
        let missing = || no(409, json!({ "error_summary": "path/not_found/.." }).to_string());
        let page = |kept: &Kept, folder: &str, from: usize| {
            let found: Vec<_> = kept.dropbox.iter().filter(|(path, _)| path.starts_with(&format!("{folder}/"))).collect();
            let files: Vec<_> =
                found.iter().skip(from).take(PAGE).map(|(path, bytes)| json!({ ".tag": "file", "path_display": path, "size": bytes.len() })).collect();
            let folders = [json!({ ".tag": "folder", "path_display": folder })];
            let entries: Vec<_> = folders.into_iter().chain(files).collect();
            say(&json!({ "entries": entries, "cursor": format!("{} {folder}", from + PAGE), "has_more": found.len() > from + PAGE }))
        };
        match &path[3..] {
            "users/get_current_account" => say(&json!({ "account_id": kept.account })),
            "users/get_space_usage" => say(&json!({ "used": 100, "allocation": { ".tag": "individual", "allocated": 1000 } })),
            "files/list_folder" if !kept.dropbox.keys().any(|path| path.starts_with(&format!("{}/", own(&with)))) => missing(),
            "files/list_folder" => page(kept, &own(&with), 0),
            "files/list_folder/continue" => {
                let (from, folder) = with["cursor"].as_str().unwrap().split_once(' ').unwrap();
                page(kept, folder, from.parse().unwrap())
            }
            "files/upload" => {
                kept.dropbox.insert(own(&with), self.body.to_vec());
                say(&json!({}))
            }
            "files/upload_session/start" => {
                kept.session = self.body.to_vec();
                say(&json!({ "session_id": "s1" }))
            }
            "files/upload_session/append_v2" | "files/upload_session/finish" => {
                assert_eq!(with["cursor"], json!({ "session_id": "s1", "offset": kept.session.len() }));
                kept.session.extend_from_slice(&self.body);
                if path.ends_with("finish") {
                    let all = std::mem::take(&mut kept.session);
                    kept.dropbox.insert(own(&with["commit"]), all);
                }
                say(&json!({}))
            }
            "files/download" => kept.dropbox.get(&own(&with)).map_or_else(missing, |bytes| Ok(bytes.clone().into_response())),
            "files/delete_v2" => kept.dropbox.remove(&own(&with)).map_or_else(missing, |_| say(&json!({}))),
            _ => no(404, "{}"),
        }
    }
}
