//! A folder in someone's Dropbox, inside the only one there that Paperboard may see.
use std::path::Path;

use backups::{News, Shelf, Slice};
use paper::problem::{Problem, Result};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    FOLDER, Hosts, Secrets, host,
    sign_in::Session,
    web::{Answer, Ask, Failed, Sends, Web},
    word,
};

/// Two thousand files each. Part of a list is worse than none: backups would look lost.
const PAGES: usize = 100;
/// The most it takes at once is 150 MB.
const PIECE: u64 = 64 << 20;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub client_id: String,
    /// Whose it is, so that signing in again doesn't change it.
    pub account_id: String,
}

pub struct Dropbox {
    web: Web,
    session: Session,
    api: String,
    files: String,
    piece: u64,
}

#[derive(Deserialize)]
struct Files {
    entries: Vec<File>,
    cursor: String,
    has_more: bool,
}

#[derive(Deserialize)]
struct File {
    #[serde(rename = ".tag")]
    tag: String,
    #[serde(default)]
    path_display: String,
    #[serde(default)]
    size: u64,
}

fn at(name: &str) -> String {
    format!("/{FOLDER}/{name}")
}

fn is_missing(failed: &Failed) -> bool {
    let Failed::Refused { status: 409, text, .. } = failed else { return false };
    let said: Value = serde_json::from_str(text).unwrap_or_default();
    said["error_summary"].as_str().is_some_and(|why| ["path/not_found", "path_lookup/not_found"].iter().any(|own| why.starts_with(own)))
}

/// JSON that can be a header, which has only plain letters.
fn plain(what: &Value) -> String {
    let mut units = [0; 2];
    let letter = |letter: char| {
        if letter.is_ascii() { letter.to_string() } else { letter.encode_utf16(&mut units).iter().map(|unit| format!("\\u{unit:04x}")).collect() }
    };
    what.to_string().chars().map(letter).collect()
}

impl Dropbox {
    pub fn new(name: String, account: Account, secrets: &Secrets, hosts: &Hosts) -> Result<Self> {
        let api = host(hosts, "dropbox-api")?;
        let session = Session::new(format!("{api}/oauth2/token"), account.client_id, secrets);
        Ok(Self { web: Web(name), session, api: format!("{api}/2"), files: format!("{}/2/files", host(hosts, "dropbox-files")?), piece: PIECE })
    }

    fn call(&self, what: &str, with: &Value) -> Result<Answer<'_>, Failed> {
        let mut ask = Ask { method: Method::POST, headers: vec![self.session.header(&self.web)?], ..Ask::get(format!("{}/{what}", self.api)) };
        if !with.is_null() {
            ask.headers.push(("content-type", "application/json".into()));
            ask.sends = Sends::Text(with.to_string());
        }
        self.web.ask(&ask, &mut |_| Ok(()))
    }

    /// About a file's bytes.
    fn file(&self, what: &str, with: &Value, from: Option<&Slice>, went: &mut News<'_>) -> Result<Answer<'_>, Failed> {
        let headers = vec![self.session.header(&self.web)?, ("content-type", "application/octet-stream".into()), ("dropbox-api-arg", plain(with))];
        self.web.ask(&Ask { method: Method::POST, url: format!("{}/{what}", self.files), headers, sends: from.map_or(Sends::Nothing, Sends::File) }, went)
    }

    pub fn account(&self) -> Result<String> {
        let who: Value = self.call("users/get_current_account", &Value::Null)?.json()?;
        who["account_id"].as_str().map(Into::into).ok_or_else(|| self.web.odd("no account"))
    }
}

impl Shelf for Dropbox {
    fn list(&self, start: &str) -> Result<Vec<(String, u64)>> {
        let folder = start.rsplit_once('/').map_or("", |(folder, _)| folder);
        let path = at(folder).trim_end_matches('/').to_string();
        let mut files = Vec::new();
        let mut page = self.call("files/list_folder", &json!({ "path": path, "recursive": true, "limit": 2000 }));
        for _ in 0..PAGES {
            let found: Files = match page {
                Err(failed) if is_missing(&failed) => return Ok(Vec::new()),
                page => page?.json()?,
            };
            // It may write the folder's name as someone else did
            let name = |file: &File| file.path_display.get(at("").len()..).filter(|name| name.starts_with(start)).map(str::to_string);
            files.extend(found.entries.iter().filter(|file| file.tag == "file").filter_map(|file| Some((name(file)?, file.size))));
            if !found.has_more {
                return Ok(files);
            }
            page = self.call("files/list_folder/continue", &json!({ "cursor": found.cursor }));
        }
        Err(word("tooMany").of(&self.web.0))
    }

    fn put(&self, name: &str, from: &Slice, went: &mut News<'_>) -> Result<()> {
        let commit = json!({ "path": at(name), "mode": "overwrite", "mute": true });
        let mut send = |what: &str, with: Value, sent: u64| {
            let piece = Slice { file: from.file.clone(), start: from.start + sent, size: self.piece.min(from.size - sent) };
            Ok::<_, Problem>(self.file(what, &with, Some(&piece), &mut |now| went(sent + now))?)
        };
        if from.size <= self.piece {
            send("upload", commit, 0)?;
            return Ok(());
        }
        let begun: Value = send("upload_session/start", json!({}), 0)?.json()?;
        let session = begun["session_id"].as_str().ok_or_else(|| self.web.odd("no upload"))?;
        let mut sent = self.piece;
        while from.size - sent > self.piece {
            send("upload_session/append_v2", json!({ "cursor": { "session_id": session, "offset": sent } }), sent)?;
            sent += self.piece;
        }
        send("upload_session/finish", json!({ "cursor": { "session_id": session, "offset": sent }, "commit": commit }), sent)?;
        Ok(())
    }

    fn get(&self, name: &str, into: &Path, most: u64, went: &mut News<'_>) -> Result<()> {
        match self.file("download", &json!({ "path": at(name) }), None, &mut |_| Ok(())) {
            Ok(answer) => answer.save(into, most, went),
            Err(failed) if is_missing(&failed) => Err(Problem::gone()),
            Err(failed) => Err(failed.into()),
        }
    }

    fn remove(&self, name: &str) -> Result<()> {
        match self.call("files/delete_v2", &json!({ "path": at(name) })) {
            Err(failed) if !is_missing(&failed) => Err(failed.into()),
            _ => Ok(()),
        }
    }

    fn free(&self) -> Result<Option<u64>> {
        let space: Value = self.call("users/get_space_usage", &Value::Null)?.json()?;
        let own = &space["allocation"];
        // A team shares what all of it has used
        let used = own["used"].as_u64().or(space["used"].as_u64()).unwrap_or_default();
        Ok(own["allocated"].as_u64().filter(|all| *all > 0).map(|all| all.saturating_sub(used)))
    }
}
