//! A folder in someone's Google Drive. Paperboard may only see the files that it made itself.
use std::{collections::BTreeMap, path::Path};

use backups::{News, Shelf, Slice, folder_of};
use paper::problem::{Problem, Result};
use reqwest::Method;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};

use crate::{
    FOLDER, Hosts, Secrets, host,
    sign_in::Session,
    web::{Answer, Ask, Failed, Sends, Web},
    word,
};

/// A thousand files each. Part of a list is worse than none: backups would look lost.
const PAGES: usize = 50;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub client_id: String,
    pub folder_id: String,
}

pub struct Google {
    web: Web,
    folder: String,
    session: Session,
    api: String,
    upload: String,
}

/// A file's name is all of its path. One from before v0.5 is a whole backup: an archive, with its record as
/// the description.
#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
#[derive(Default)]
struct File {
    id: String,
    name: String,
    #[serde(deserialize_with = "number")]
    size: u64,
    description: String,
    app_properties: BTreeMap<String, String>,
}

/// It writes numbers as texts.
fn number<'de, D: Deserializer<'de>>(from: D) -> Result<u64, D::Error> {
    let value = Value::deserialize(from)?;
    Ok(value.as_u64().or_else(|| value.as_str()?.parse().ok()).unwrap_or_default())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Files {
    #[serde(default)]
    files: Vec<File>,
    next_page_token: Option<String>,
}

impl File {
    /// The two files that a backup from before v0.5 would be anywhere else.
    fn old(&self) -> Option<[(String, u64); 2]> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Record {
            id: String,
            panel_id: String,
            target: Option<String>,
        }
        if self.app_properties.get("pbFormat").map(String::as_str) != Some("2") {
            return None;
        }
        let Record { id, panel_id, target } = serde_json::from_str(&self.description)
            .inspect_err(|error| eprintln!("{} in Google Drive is an old backup without a record: {error}", self.name))
            .ok()?;
        let name = format!("{}/{id}", folder_of(&panel_id, target.as_deref()));
        Some([(format!("{name}.json"), self.description.len() as u64), (format!("{name}.pbbackup"), self.size)])
    }

    fn is_old(&self) -> bool {
        self.app_properties.contains_key("pbFormat")
    }
}

fn quote(text: &str) -> String {
    format!("'{}'", text.replace('\\', "\\\\").replace('\'', "\\'"))
}

impl Google {
    pub fn new(name: String, folder: Folder, secrets: &Secrets, hosts: &Hosts) -> Result<Self> {
        let session = Session::new(format!("{}/token", host(hosts, "google-sign-in")?), folder.client_id, secrets);
        let drive = host(hosts, "google-drive")?;
        Ok(Self { web: Web(name), folder: folder.folder_id, session, api: format!("{drive}/drive/v3"), upload: format!("{drive}/upload/drive/v3") })
    }

    fn ask(&self, mut ask: Ask<'_>) -> Result<Answer<'_>, Failed> {
        ask.headers.push(self.session.header(&self.web)?);
        self.web.ask(&ask, &mut |_| Ok(()))
    }

    fn post(&self, url: String, what: &Value) -> Ask<'static> {
        let headers = vec![("content-type", "application/json; charset=UTF-8".to_string())];
        Ask { method: Method::POST, url, headers, sends: Sends::Text(what.to_string()) }
    }

    fn files(&self, which: Option<&str>) -> Result<Vec<File>> {
        let (mut files, mut next) = (Vec::new(), None);
        let own = format!("{} in parents and trashed = false", quote(&self.folder));
        let which = which.map_or(own.clone(), |which| format!("{own} and {which}"));
        for _ in 0..PAGES {
            let fields = "nextPageToken, files(id, name, size, description, appProperties)";
            let mut query = vec![("q", which.as_str()), ("fields", fields), ("pageSize", "1000"), ("spaces", "drive")];
            query.extend(next.as_deref().map(|next| ("pageToken", next)));
            let page: Files = self.ask(Ask::get(with(&format!("{}/files", self.api), &query)?))?.json()?;
            files.extend(page.files);
            next = page.next_page_token;
            if next.is_none() {
                return Ok(files);
            }
        }
        Err(word("tooMany").of(&self.web.0))
    }

    /// What there is of this name: one, or more after an upload whose answer never came.
    fn named(&self, name: &str) -> Result<Vec<File>> {
        let files = self.files(Some(&format!("name = {}", quote(name))))?;
        let id = name.rsplit('/').next().and_then(|file| file.strip_suffix(".json").or_else(|| file.strip_suffix(".pbbackup")));
        match id {
            Some(id) if files.is_empty() => {
                let own = quote(&format!("{id}.pbbackup"));
                self.files(Some(&format!("name = {own} and appProperties has {{ key='pbFormat' and value='2' }}")))
            }
            _ => Ok(files),
        }
    }

    /// The folder for backups. One from before is still there after someone took the place away.
    pub fn own_folder(&self) -> Result<String> {
        let kind = "application/vnd.google-apps.folder";
        let which = format!("name = {} and mimeType = '{kind}' and trashed = false", quote(FOLDER));
        let query = [("q", which.as_str()), ("fields", "files(id)"), ("orderBy", "createdTime desc"), ("pageSize", "1"), ("spaces", "drive")];
        let found: Files = self.ask(Ask::get(with(&format!("{}/files", self.api), &query)?))?.json()?;
        if let Some(folder) = found.files.into_iter().next() {
            return Ok(folder.id);
        }
        let what = json!({ "name": FOLDER, "mimeType": kind });
        let made: File = self.ask(self.post(format!("{}/files?fields=id", self.api), &what))?.json()?;
        if made.id.is_empty() { Err(self.web.odd("no folder")) } else { Ok(made.id) }
    }

    /// Whether the folder is there, for whoever is signed in.
    pub fn check(&self) -> Result<()> {
        #[derive(Deserialize)]
        struct Found {
            #[serde(default)]
            trashed: bool,
        }
        match self.ask(Ask::get(format!("{}/files/{}?fields=id,trashed", self.api, self.folder))) {
            Ok(answer) => match answer.json::<Found>()?.trashed {
                true => Err(word("trashed").of(&self.web.0).with("folder", FOLDER)),
                false => Ok(()),
            },
            // Of someone else, it's as if there were none
            Err(Failed::Refused { status: 404, .. }) => Err(word("otherAccount").of(&self.web.0)),
            Err(failed) => Err(failed.into()),
        }
    }
}

/// An address with a query.
fn with(url: &str, query: &[(&str, &str)]) -> Result<String> {
    reqwest::Url::parse_with_params(url, query).map(Into::into).map_err(Problem::system)
}

impl Shelf for Google {
    fn list(&self, start: &str) -> Result<Vec<(String, u64)>> {
        let mut found = BTreeMap::new();
        for file in self.files(None)? {
            match file.is_old() {
                true => found.extend(file.old().into_iter().flatten()),
                false => drop(found.insert(file.name, file.size)),
            }
        }
        found.retain(|name, _| name.starts_with(start));
        Ok(found.into_iter().collect())
    }

    fn put(&self, name: &str, from: &Slice, went: &mut News<'_>) -> Result<()> {
        let kind = "application/octet-stream";
        let mut begin = self.post(format!("{}/files?uploadType=resumable", self.upload), &json!({ "name": name, "parents": [self.folder], "mimeType": kind }));
        begin.headers.extend([("x-upload-content-type", kind.to_string()), ("x-upload-content-length", from.size.to_string())]);
        // The address it's sent to lets it in
        let url = self.ask(begin)?.header("location").ok_or_else(|| self.web.odd("no address to upload to"))?;
        if !url.parse().is_ok_and(|url| fetch::is_safe(&url)) {
            return Err(word("notSecure"));
        }
        self.web.ask(&Ask { method: Method::PUT, url, headers: vec![("content-type", kind.into())], sends: Sends::File(from) }, went)?;
        Ok(())
    }

    fn get(&self, name: &str, into: &Path, most: u64, went: &mut News<'_>) -> Result<()> {
        let file = self.named(name)?.into_iter().next().ok_or_else(Problem::gone)?;
        if file.is_old() && name.ends_with(".json") {
            return Ok(std::fs::write(into, file.description)?);
        }
        self.ask(Ask::get(format!("{}/files/{}?alt=media", self.api, file.id)))?.save(into, most, went)
    }

    fn remove(&self, name: &str) -> Result<()> {
        for file in self.named(name)? {
            match self.ask(Ask { method: Method::DELETE, ..Ask::get(format!("{}/files/{}", self.api, file.id)) }) {
                Ok(_) | Err(Failed::Refused { status: 404, .. }) => {}
                Err(failed) => return Err(failed.into()),
            }
        }
        Ok(())
    }

    fn free(&self) -> Result<Option<u64>> {
        let about: Value = self.ask(Ask::get(format!("{}/about?fields=storageQuota", self.api)))?.json()?;
        let amount = |name: &str| about["storageQuota"][name].as_str()?.parse::<u64>().ok();
        // Some have no limit
        Ok(amount("limit").map(|limit| limit.saturating_sub(amount("usage").unwrap_or_default())))
    }
}
